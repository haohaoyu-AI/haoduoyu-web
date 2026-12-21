// 助理交来的文字归站主，沿用打字稿的备份范围。绝不登记到 Drive 同步清单。
// full-day: 保存当前副本，full-save: 保留不可变的提交摘要，full-source: 防止同一来源跨天重复。
import {bodyFor,digest,fail,now} from './security.mjs';
import {mutate} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {beijingDay} from './lib/time.mjs';
import {driveId,inputRisks,validDate,weekday} from '../shared/drive-archive.mjs';
import {touchCatalog} from './diary-catalog.mjs';

const actor=owner=>'diary-input:'+owner;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const conflict=message=>fail(409,'DIARY_CONFLICT',message+'，请重新读取核对，不要自动重试');
const invalid=()=>fail(400,'INVALID_BODY','请核对日期、来源文件编号、完整正文、版本和保存编号');
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
export const bodyEnabled=env=>env.DIARY_PAGE==='1'&&env.RECORDING_LIBRARY==='1'&&
  env.DRIVE_ARCHIVE_PRIVATE_READ==='1'&&env.DRIVE_ARCHIVE_SYNC_TOKEN?.length>=32;
export const bodyTool={name:'add_diary_body',path:'/assistant/diary-body',
  description:'只为没有正文的一天新增整篇日记。先用 read_diary_day 读完当天，确认 body_state 可写，带回 body_version。source_id 填本人 Drive 原文件 ID，text 填完整纯文字（最多 64 KiB）。网站不会核实或修改原件。冲突停止，超时先回读，原请求重发须保持同一 UUID。',
  inputSchema:{type:'object',additionalProperties:false,required:['date','source_id','text','body_version','save_id'],
    properties:Object.fromEntries(['date','source_id','text','body_version','save_id'].map(k=>[k,{type:'string'}]))}};

// 仅在登录日记读路径拼入副本。写入、撤下、录音和同步均只操作真实归档表。
export const diaryView=`WITH diary_rows AS (
  SELECT id,kind,source,date,weekday,title,score,body,category,duration_ms,transcript,organized,drive_path,audio_json,visibility,fingerprint
  FROM matrix_drive_archive WHERE kind='diary'
  UNION ALL
  SELECT 'local_'||json_extract(response_json,'$.save_id'),'diary','assistant',substr(key,10),
    json_extract(response_json,'$.weekday'),json_extract(response_json,'$.title'),NULL,json_extract(response_json,'$.text'),
    NULL,NULL,NULL,NULL,'','[]','public','local_'||request_hash
  FROM matrix_idempotency WHERE actor=? AND key>='full-day:' AND key<'full-day;' AND json_extract(response_json,'$.state')='submitted'
) `;
export function diaryReader(store,owner) {
  const read=method=>(sql,...args)=>sql.includes('FROM matrix_drive_archive')?
    store[method](diaryView+sql.replace('FROM matrix_drive_archive','FROM diary_rows'),actor(owner),...args):store[method](sql,...args);
  return {...store,get:read('get'),all:read('all')};
}

// 同一批读取，包含没有记录的日子。归档的隐藏内容只用于拒写，绝不返回正文。
// 全站提交序号也纳入版本，包含未投递的补记、录音、评分等在内的并发变化都让旧版本失效。
export const stateQuery=`WITH RECURSIVE days(d) AS (SELECT ? UNION ALL SELECT date(d,'+1 day') FROM days WHERE d<?)
  SELECT d AS date,revision,
  (SELECT response_json FROM matrix_idempotency WHERE actor=? AND key='full-day:'||d) AS local,
  (SELECT response_json FROM matrix_idempotency WHERE actor=? AND key=d) AS typed,
  (SELECT json_group_array(json_array(id,title,fingerprint,visibility,length(trim(body)))) FROM matrix_drive_archive
    WHERE kind='diary' AND date=d) AS originals,
  (SELECT json_array(title,version) FROM matrix_diary_titles WHERE user_id=? AND date=d) AS heading
  FROM days CROSS JOIN matrix_control WHERE matrix_control.id=1`;
export const stateArgs=(owner,from,to)=>[from,to,actor(owner),actor(owner),owner];
export function bodyState(owner,row) {
  const local=JSON.parse(row.local),originals=JSON.parse(row.originals);
  const occupied=originals.some(([,title,,visibility,size])=>visibility!=='public'||size&&!title.startsWith('补记 '))||
    !!JSON.parse(row.typed)?.text?.trim();
  return {body_version:digest(JSON.stringify([owner,row])),body_state:local?.state??(occupied?'occupied':'empty'),
    ...(local?{submission:{save_id:local.save_id,source_id:local.source_id,sha256:digest(local.text)}}:{})};
}
const get=(store,who,key)=>store.get('SELECT request_hash,response_json FROM idempotency WHERE actor=? AND key=?',who,key);
const insert='INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)';
export async function addBody(db,request,grant) {
  if(!grant.mcp||new URL(request.url).search)throw fail(403,'FORBIDDEN','仅限站主连接');
  const input=await bodyFor(request),{date,source_id,text,body_version,save_id}=input;
  if(Object.keys(input).length!==5||!validDate(date)||date>beijingDay(Date.now())||
    typeof source_id!=='string'||!driveId.test(source_id)||typeof save_id!=='string'||!uuid.test(save_id)||
    typeof body_version!=='string'||!/^[a-f0-9]{64}$/.test(body_version)||typeof text!=='string'||!text.isWellFormed()||
    !text.trim()||Buffer.byteLength(text)>65536||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|<!--/i.test(text)||inputRisks(text).length)throw invalid();
  const owner=grant.userId,who=actor(owner),hash=digest(JSON.stringify([date,source_id,text,body_version,save_id]));
  const result=await mutate(db,async store=>{
    const used=await get(store,who,'full-save:'+save_id);
    if(used) {
      if(used.request_hash!==hash)throw conflict('保存编号已用过');
      return {replayed:true};
    }
    const row=await store.get(stateQuery,...stateArgs(owner,date,date)),state=bodyState(owner,row);
    if(state.body_version!==body_version)throw conflict('读取后状态已变化');
    if(state.body_state!=='empty')throw conflict('这一天已有正文或受保护的记录');
    if(await get(store,who,'full-source:'+source_id)||await store.get('SELECT id FROM matrix_drive_archive WHERE id=?',source_id)||
      await store.get("SELECT key FROM idempotency WHERE actor='drive-archive-withdrawal' AND key=? AND response_json='true'",source_id))
      throw conflict('来源已登记或已撤下');
    const title=JSON.parse(row.heading)?.[0]??JSON.parse(row.originals).find(([,name])=>!name.startsWith('补记 '))?.[1]??'';
    const stamp=now(),entry=JSON.stringify({...input,title,weekday:weekday(date),state:'submitted'});
    store.queue(insert,who,'full-save:'+save_id,hash,'{}',stamp);
    store.queue(insert,who,'full-day:'+date,hash,entry,stamp);
    store.queue(insert,who,'full-source:'+source_id,hash,JSON.stringify({date}),stamp);
    await touchCatalog(store,['local_'+save_id]);
    return {actor:diaryActor(grant)};
  });
  return reply({date,save_id,sha256:digest(text),replayed:!!result.replayed,verified:false});
}

// 真归档优先。相同来源改期、同日不同来源和不同内容都保留待核对，不把助理的声明当作证明。
export async function reconcileBodies(store,owner,items,changed) {
  if(!owner||!items.length)return;
  const who=actor(owner),keys=items.flatMap(item=>['full-source:'+item.id,'full-day:'+item.date]);
  // 最多 20 个归档项，只增加一次批量读取和一次批量状态更新。
  const rows=await store.all(`SELECT key,response_json FROM idempotency WHERE actor=? AND key IN (
    SELECT 'full-day:'||json_extract(response_json,'$.date') FROM idempotency
    WHERE actor=? AND key IN (SELECT value FROM json_each(?)))`,who,who,JSON.stringify(keys));
  const updates=[];
  for(const row of rows) {
    const entry=JSON.parse(row.response_json),date=entry.date;
    const hits=items.filter(item=>item.id===entry.source_id||item.date===date&&item.body.trim()&&!item.title.startsWith('补记 '));
    if(!hits.length)continue;
    const same=hits.every(item=>item.id===entry.source_id&&item.date===date&&item.body===entry.text);
    const state=same&&entry.state!=='conflict'?'matched':'conflict';
    if(state===entry.state)continue;
    updates.push([row.key,state]);
    changed.push('local_'+entry.save_id);
  }
  if(updates.length)store.queue(`UPDATE idempotency SET response_json=json_set(response_json,'$.state',
    json_extract(?, '$."'||key||'"')) WHERE actor=? AND key IN (SELECT value FROM json_each(?))`,
    JSON.stringify(Object.fromEntries(updates)),who,JSON.stringify(updates.map(([key])=>key)));
}

// 仅本人网页可撤回副本。原提交与回执留存，旧请求重放不能复活它。
export async function withdrawBody(db,request,grant) {
  if(!grant.session)throw fail(403,'FORBIDDEN','仅限本人登录网站');
  const {date,save_id}=await bodyFor(request),who=actor(grant.userId);
  if(!validDate(date)||typeof save_id!=='string'||!uuid.test(save_id))throw invalid();
  await mutate(db,async store=>{
    const day=await get(store,who,'full-day:'+date),entry=day&&JSON.parse(day.response_json);
    if(entry?.save_id!==save_id||entry.state!=='submitted')throw conflict('副本已变化');
    store.queue("UPDATE idempotency SET key=? WHERE actor=? AND key=?", 'full-history:'+save_id,who,'full-day:'+date);
    store.queue("UPDATE idempotency SET key=? WHERE actor=? AND key=?", 'full-retired:'+save_id,who,'full-source:'+entry.source_id);
    await touchCatalog(store,['local_'+save_id]);
    return {actor:diaryActor(grant)};
  });
  return reply({withdrawn:true});
}

// 恢复前核对每篇正文、提交摘要和来源索引。撤回只改变索引键，不删除文字。
export function validateBodyBackup({users,idempotency}) {
  const owners=new Set(users.map(row=>actor(row.id))),records=new Map();
  const entries=[];
  try {
    for(const row of idempotency) {
      if(!row.actor?.startsWith('diary-input:')||!/^full-(day|source|save|history|retired):/.test(row.key))continue;
      const ref=row.actor+':'+row.key;
      if(!owners.has(row.actor)||records.has(ref)||row.status!==200)throw Error();
      records.set(ref,row);
      if(/^full-(day|history):/.test(row.key))entries.push(row);
    }
    for(const row of entries) {
      const {date,source_id,text,body_version,save_id,state,title,weekday:day}=JSON.parse(row.response_json);
      const past=row.key.startsWith('full-history:'),prefix=row.actor+':';
      const source=prefix+(past?'full-retired:'+save_id:'full-source:'+source_id),save=prefix+'full-save:'+save_id;
      if(row.key!==(past?'full-history:'+save_id:'full-day:'+date)||!validDate(date)||day!==weekday(date)||
        !driveId.test(source_id)||!uuid.test(save_id)||typeof title!=='string'||typeof text!=='string'||!text.trim()||
        !['submitted','matched','conflict'].includes(state)||row.request_hash!==digest(JSON.stringify([date,source_id,text,body_version,save_id]))||
        records.get(save)?.request_hash!==row.request_hash||records.get(source)?.request_hash!==row.request_hash||
        JSON.parse(records.get(source).response_json).date!==date)throw Error();
      for(const key of [prefix+row.key,save,source])if(!records.delete(key))throw Error();
    }
    if(records.size)throw Error();
  } catch {throw fail(400,'INVALID_BACKUP','助理日记正文、来源或保存编号不完整');}
}
