// 东京每天接回新录的日记回听。独立钥匙 service:replay，只有这两个入口，看不到备份、转写和别的录音。
// GET  /diary-replay      只列生效时刻以后新录、已归档、还没接上的普通口述日记，给核对云盘用的清单，不给正文。
// POST /diary-replay/:id  东京核完云盘后交回编号。版本、未删、未撤、未绑、分段摘要和写入在同一笔事务里。
import {bodyFor,digest,fail,stable} from './security.mjs';
import {mutate,consistentRead} from './storage.mjs';
import {ordinaryDiary,pairSnapshot,transferCheck as check,writeArchivedPair} from './diary-archive-pair.mjs';
import {archivedTranscript} from './text-replace.mjs';
import {pairingOn} from './recording-links.mjs';
import {audioConfigs,verifyArchivedDiary} from './drive-archive-audio.mjs';
import {audioFiles} from './ai-transcribe.mjs';
import {syncItem} from './recordings.mjs';
import {beijingDay,shift} from './lib/time.mjs';
import {driveId,roots} from '../shared/drive-archive.mjs';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const json=(data,status=200)=>Response.json({data},{status,headers:{'Cache-Control':'private, no-store'}});
const receipts='diary-replay-v1';
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const seal=v=>digest(JSON.stringify(stable(v)));
const same=(v,names)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join()===names;
const page=4;
// 下限单独由可信私有配置提供。日常策略允许推迟生效，不能提前，双方必须核准同一下限和起点。
function instant(value){
  const ms=typeof value==='string'?Date.parse(value):NaN;
  if(!Number.isSafeInteger(ms)||ms<=0||new Date(ms).toISOString()!==value)throw fail(404,'NOT_FOUND','接口不存在');
  return ms;
}
function policy(request,env,owner){
  const minimum=instant(env.DIARY_REPLAY_MINIMUM),after=instant(env.DIARY_REPLAY_AFTER);
  const root=audioConfigs(env).get('haoduoyu')?.haoduoyu;
  if(!pairingOn(env)||!root||after<minimum||after>Date.now())throw fail(404,'NOT_FOUND','接口不存在');
  const scope=seal([owner,root,after]);
  // 保持原提交回执的范围不变。旧调用没有核准下限，不允许降级。
  if(request.headers.get('X-Replay-Scope')!==seal(['replay-v2',scope,minimum]))throw fail(403,'FORBIDDEN','回听范围不符');
  return {owner,after,scope};
}
// 云盘上文字文件和说明应有的大小和摘要。只给摘要，不给内容。
function texts(row,parts) {
  const {bundle}=syncItem(row,[]),home=row.drive_path.slice(roots.haoduoyu.length+1)+'/';
  const files=parts.map(p=>({path:home+p.name,sha256:p.sha256,size:p.bytes,role:'audio'})),out=[];
  const add=(name,body,role)=>{
    const one={name,bytes:Buffer.byteLength(body),sha256:digest(body)};
    out.push(one);if(role)files.push({path:home+name,sha256:one.sha256,size:one.bytes,role});
  };
  if(bundle.transcript_md)add('语音转文字.md',bundle.transcript_md,'transcript');
  if(bundle.organize_md)add('AI整理.md',bundle.organize_md,'ai');
  add('本条说明.md','# 本条说明\n\n```json\n'+JSON.stringify({...bundle.description,files},null,2)+'\n```\n');
  return out;
}

// 归档以后主人还会改标题、改归属日期，云盘上的目录和说明却停在归档那一刻。
// 核对云盘要用当时的样子：日期和标题从归档路径倒推，推出来的目录必须和路径一字不差，否则返回 null。
function asArchived(r,dir){
  const [,day,name]=/^(\d{4}-\d{2}-\d{2})_(.+)_[a-f0-9]{6}$/.exec(dir.split('/').at(-1))||[];
  const recorded=beijingDay(r.started_at);
  if(!name||![recorded,shift(recorded,-1)].includes(day))return null;
  // 现在的标题对得上就用现在的；当时还没有标题的，目录名是「日记」；再不然就是目录名里写的那个。
  for(const title of [r.title,null,name]){
    const was={...r,title,business_day:day,day_basis:day===recorded?'recording':'manual'};
    if(syncItem(was,[]).bundle.dir===dir)return was;
  }
  return null;
}

async function active(store,actor){
  if(!await store.get("SELECT 1 FROM api_keys WHERE id=? AND token_hash=? AND account_ids_json='[]' AND permissions_json=? AND revoked_at IS NULL",
    actor.id,actor.tokenHash,actor.permissionsJson))throw fail(401,'UNAUTHORIZED','授权失效');
}
async function candidate(store,env,{owner,after},id,version){
  const now=await pairSnapshot(store,env,owner,id,version),r=now.row,was=now.folder?null:asArchived(r,now.dir);
  check(was&&uuid.test(id)&&r.user_id===owner&&['app','web'].includes(r.source)&&
    [r.started_at,r.created_at,r.updated_at].every(t=>Number.isSafeInteger(t)&&t>after&&t<=Date.now())&&
    r.business_day>=beijingDay(after)&&['manual','recording'].includes(r.day_basis)&&
    r.business_day===shift(beijingDay(r.started_at),r.day_basis==='manual'?-1:0)&&
    r.updated_at>=r.created_at&&Object.hasOwn(audioFiles,r.audio_type)&&
    r.error===null&&r.note_entry_id===null&&Number.isSafeInteger(r.duration_ms)&&r.duration_ms>0&&
    Number.isSafeInteger(r.version)&&r.version>=1&&
    new Set(now.parts.map(p=>p.sha256)).size===now.parts.length);
  // 连找回后的空回执也不接。已有目录、同路径多条、重复文件另由归档事务拦住。
  check(!await store.get(`SELECT 1 FROM idempotency WHERE actor='recording-archive-site' AND key=?
    UNION ALL SELECT 1 FROM idempotency WHERE actor='recording-archive-folder' AND request_hash=?
    UNION ALL SELECT 1 FROM matrix_recordings WHERE drive_path=? AND id<>?
    UNION ALL SELECT 1 FROM matrix_recording_lectures WHERE recording_id=?
    UNION ALL SELECT 1 FROM matrix_recording_segments WHERE recording_id=? AND (error IS NOT NULL OR transcript IS NULL)
    LIMIT 1`,digest('recording:'+id),digest('recording:'+id),now.dir,id,id,id));
  const archived=await archivedTranscript(store,owner,id);
  if(archived!==null)ordinaryDiary(archived);
  return {now,item:{id,version:r.version,dir:now.dir,parts:now.parts,texts:texts(archived!==null?{...was,transcript:archived}:was,now.parts)}};
}

// 按固定的四行窗口分页，不以录音编号定位，不返回行号或原始编号的编码。
// 多看一条。如第五条落在新窗口中，该窗口的所有记录都留到下一页，空窗口一次跨过。
// 不使用 OFFSET。上一页即使删除或完成登记，也不会挤掉下一页的首项。
async function list(store,env,p,after){
  const window=after===null?0:Number(after);
  check((after===null||/^[1-9]\d{0,15}$/.test(after))&&Number.isSafeInteger(window*page));
  // 首次从业务日索引排除旧档，续页直接从行号边界向前，不重复扫描已过的窗口。
  const access=window?'NOT INDEXED':'INDEXED BY matrix_recordings_user_day';
  const rows=await store.all(`SELECT rowid AS position,id,version FROM matrix_recordings ${access}
    WHERE user_id=? AND rowid>? AND business_day>=?
    AND mode='diary' AND source IN ('app','web') AND status='done' AND deleted_at IS NULL
    AND drive_state='done' AND audio_store='drive' AND started_at>? AND created_at>?
    ORDER BY rowid LIMIT ?`,p.owner,window*page,beijingDay(p.after),p.after,p.after,page+1);
  check(rows.every(r=>Number.isSafeInteger(r.position)&&r.position>window*page));
  const next=rows.length>page?Math.floor((rows[page].position-1)/page):null;
  check(next===null||next>window);
  const items=[],restricted=[],blocked=[];
  for(const {id,version,position} of rows){
    if(next!==null&&position>next*page)break;
    if(await store.get("SELECT 1 FROM idempotency WHERE actor='recording-archive-site' AND key=?",digest('recording:'+id)))continue;
    try{items.push((await candidate(store,env,p,id,version)).item);}
    catch(e){
      if(e.code!=='DIARY_AUDIO_RESTRICTED'&&e.code!=='DIARY_TRANSFER_CONFLICT')throw e;
      (e.status===403?restricted:blocked).push(seal([p.scope,id,version,e.code]));
    }
  }
  return {items,restricted,blocked,next};
}

function evidence(records,count){
  check(Array.isArray(records)&&records.length===count&&count<=29&&records.every(r=>
    same(r,'hash,permissions')&&hash(r.hash)&&Array.isArray(r.permissions)&&r.permissions.length>=1&&r.permissions.length<=3));
  const map=new Map(records.map(r=>[r.hash,r.permissions]));
  check(map.size===count);
  return map;
}

export async function handleDiaryReplay(db,request,route,env,{userId,actor}){
  const p=policy(request,env,userId),query=new URL(request.url).searchParams;
  // 同一请求的截止时刻和正文承诺一起进入回执键。服务端只用数据库时钟判断能否写入和能否解锁。
  const receiptKey=ticket=>seal(['attempt-v2',p.scope,ticket]);
  async function status(store,ticket){
    // 旧回执无期限，只能确认已成功，不能推断已失败。
    const old=hash(ticket);
    check(old||/^[a-f0-9]{64}\.[1-9]\d{12}$/.test(ticket));
    const until=old?null:Number(ticket.slice(65)),key=old?ticket:receiptKey(ticket);
    const row=await store.get(`SELECT unixepoch('subsec')*1000 AS clock,
      EXISTS(SELECT 1 FROM idempotency WHERE actor=? AND key=? AND request_hash=? AND status=200) AS written`,
      receipts,key,p.scope);
    check(Number.isFinite(row?.clock)&&[0,1].includes(row.written));
    // 已提交优先。未找到时还须越过最后写入界限及额外一分钟，不能把在途请求当失败。
    return {key,committed:row.written===1,closed:!old&&row.written===0&&row.clock>=until+60000,clock:row.clock};
  }
  // 回执只确认曾经提交过，之后撤下或删除，回查也不重新授权。
  if(route==='/diary-replay'){
    check(query.size===0||query.size===1&&(query.has('after')||query.has('receipt')));
    return json(await consistentRead(db,async store=>{
      await active(store,actor);
      if(query.has('receipt')){
        const {key,committed,closed}=await status(store,query.get('receipt'));
        return {key,committed,closed};
      }
      return list(store,env,p,query.get('after'));
    }));
  }
  const id=route.slice('/diary-replay/'.length),body=await bodyFor(request);
  const {version,folder,manifest,records,until}=body;
  check(!query.size&&uuid.test(id)&&same(body,'folder,manifest,records,until,version')&&hash(manifest)&&
    Number.isSafeInteger(until)&&/^[1-9]\d{12}$/.test(String(until))&&
    Number.isSafeInteger(version)&&version>0&&typeof folder==='string'&&driveId.test(folder));
  const ticket=seal([p.scope,id,{version,folder,manifest,records}])+'.'+until,key=receiptKey(ticket);
  const snapshot=async store=>{
    await active(store,actor);
    const state=await status(store,ticket);
    if(state.committed)return null;
    check(state.clock<until&&until<=state.clock+90000);
    const pair=await candidate(store,env,p,id,version);
    check(seal(pair.item)===manifest);
    return pair;
  };
  const before=await consistentRead(db,snapshot);
  if(!before)return json({linked:true,replayed:true});
  // 目录由网站自己的根和回执路径查出。逐项交叉检查东京提供的元数据版本和权限。
  const {parts,texts,dir}=before.item;
  const deadline=AbortSignal.timeout(30000);
  const scope={evidence:evidence(records,4+parts.length+texts.length),texts,calls:0,denied:0,signal:deadline};
  let missing,found;
  // 仅此入口允许只读端完全看不到 permissionIds。东京只接受两个布尔值的 409 回执。
  scope.dailyReplay={onMissingFields:fields=>{missing=fields;}};
  try{found=await verifyArchivedDiary(env,dir,parts,undefined,undefined,scope);}
  catch(e){
    if(missing&&e.code==='AUDIO_NOT_FOUND')return json(missing,409);
    throw e;
  }
  check(found.folder===folder);
  const result=await mutate(db,async store=>{
    const current=await snapshot(store);
    if(!current)return {replayed:true};
    deadline.throwIfAborted();
    const row=current.now.row;
    // 除全局 revision 和凭据守卫，批内再次要求原录音仍是本人这个版本、分段仍全在。
    store.queue(`UPDATE matrix_control SET auth_guard=CASE WHEN EXISTS(
      SELECT 1 FROM matrix_recordings WHERE id=? AND user_id=? AND version=? AND mode='diary'
      AND source=? AND business_day=? AND started_at=? AND created_at=? AND updated_at=?
      AND drive_path=? AND status='done' AND deleted_at IS NULL AND audio_store='drive' AND drive_state='done'
      AND title IS ? AND day_basis=? AND audio_bytes=? AND audio_type=? AND duration_ms=?
      AND error IS NULL AND note_entry_id IS NULL
      AND EXISTS(SELECT 1 FROM users WHERE id=?)
      AND (SELECT count(*) FROM audit WHERE action='auth.bootstrap')=1
      AND EXISTS(SELECT 1 FROM audit WHERE action='auth.bootstrap' AND entity_id=? AND actor='user:'||?)
      AND NOT EXISTS(SELECT 1 FROM matrix_recording_lectures WHERE recording_id=?)
      AND NOT EXISTS(SELECT 1 FROM idempotency WHERE actor='recording-archive-site' AND key=?)
      AND NOT EXISTS(SELECT 1 FROM idempotency WHERE actor IN ('drive-archive-withdrawal','recording-archive-folder') AND key=?)
      AND (SELECT count(*) FROM matrix_recording_segments WHERE recording_id=?)=?
      AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN matrix_recording_segments s
        ON s.recording_id=? AND s.seq=json_extract(j.value,'$.seq') AND s.status='done' AND s.error IS NULL AND s.transcript IS NOT NULL
        AND s.audio_key=?||':'||s.seq||':'||json_extract(j.value,'$.sha256')
        AND s.bytes=json_extract(j.value,'$.bytes') WHERE s.seq IS NULL)
      ) THEN 1 ELSE 0 END WHERE id=1`,id,userId,version,row.source,row.business_day,row.started_at,row.created_at,row.updated_at,
      dir,row.title,row.day_basis,row.audio_bytes,row.audio_type,row.duration_ms,userId,userId,userId,
      id,digest('recording:'+id),folder,
      id,parts.length,JSON.stringify(parts),id,id);
    await writeArchivedPair(store,current.now,found);
    store.queue("INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,'null',200,?)",
      receipts,key,p.scope,new Date().toISOString());
    // 批次最后一步仍必须在有效期内，否则连同登记、许可和回执全部回滚。
    store.queue("UPDATE matrix_control SET auth_guard=CASE WHEN unixepoch('subsec')*1000<? THEN 1 ELSE 0 END WHERE id=1",until);
    return {actor};
  });
  return json({linked:true,replayed:!!result.replayed});
}
