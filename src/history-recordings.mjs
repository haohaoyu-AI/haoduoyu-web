import {createHmac} from 'node:crypto';
import {bodyFor,digest,equalSecret,fail} from './security.mjs';
import {consistentRead,mutate,storeFor} from './storage.mjs';
import {audioConfigs,playArchiveAudio} from './drive-archive-audio.mjs';
import {HISTORY_CATEGORY,normalizeManifestItems,detectSuspectedDuplicate,titleFeatures} from '../shared/history-recordings.mjs';
import {validDate} from '../shared/drive-archive.mjs';

const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const missing=()=>fail(404,'NOT_FOUND','历史录音未开放或不存在');
const actor='history-youdao-link-v1';
const sourceKey=(owner,id)=>digest(JSON.stringify(['youdao_note',owner,id]));
// 冒号不属于普通归档目录 ID。hidden 保证即使回退网站，历史条目也不会混入普通录音列表。
const historyWhere=`kind='recording' AND source='haoduoyu' AND category=? AND visibility='hidden'
  AND id GLOB 'history:*' AND json_extract(body,'$.owner')=?`;

async function plan(store,items,owner,apply) {
  const scope=digest(owner);
  const archives=await store.all(`SELECT id,title,date,duration_ms,audio_json,category,
    CASE WHEN category=? THEN body END AS meta FROM matrix_drive_archive WHERE kind='recording'`,HISTORY_CATEGORY);
  const local=await store.all(`SELECT r.id,r.title,r.business_day AS date,r.duration_ms,
    group_concat(s.audio_key) AS keys FROM matrix_recordings r
    LEFT JOIN matrix_recording_segments s ON s.recording_id=r.id
    WHERE r.user_id=? GROUP BY r.id`,owner);
  const links=await store.all('SELECT key,request_hash FROM idempotency WHERE actor=?',actor);
  const known=new Map(links.map(link=>[link.key,link.request_hash]));
  const hashes=new Map(),byTitle=new Map(),results=[];
  function add(row,target,checksums) {
    for(const hash of checksums)if(hash&&!hashes.has(hash))hashes.set(hash,target);
    const feat=titleFeatures(row.title);
    if(!byTitle.has(feat.base))byTitle.set(feat.base,[]);
    byTitle.get(feat.base).push({id:target,title:row.title,date:row.date,duration_ms:row.duration_ms,_feat:feat});
  }
  for(const row of archives) {
    const files=JSON.parse(row.audio_json);
    if(row.category===HISTORY_CATEGORY) {
      const meta=JSON.parse(row.meta);
      if(meta.owner!==scope)continue;
      known.set(meta.key,files[0]?.approvedSha256??'');
    }
    add(row,row.id,files.map(file=>file.approvedSha256));
  }
  for(const row of local)add(row,'site:'+row.id,(row.keys||'').split(',').map(key=>key.split(':')[2]));
  let pending=0,written=0,linked=0;
  for(const [index,item] of items.entries()) {
    const key=sourceKey(owner,item.source_id),sha=item.sha256??'';
    const prior=known.get(key),match=hashes.get(sha);
    const result={index,status:item.status,date_status:item.date_status};
    results.push(result);
    if(prior!==undefined) {
      result.action=prior===sha?'existing':'conflict';
      continue;
    }
    if(match) {
      result.action='link';
      if(++pending<=25&&apply) {
        store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at)
          VALUES(?,?,?,?,200,?)`,actor,key,sha,JSON.stringify(match),new Date().toISOString());
        linked++;
      }
      continue;
    }
    if(sha&&!item.drive_file_id) {
      result.action='need_file_id';
      continue;
    }
    const suspicion=detectSuspectedDuplicate(item,byTitle.get(titleFeatures(item.title).base)??[]);
    result.action='create';
    result.review=suspicion?.reason??null;
    const playId=apply&&pending<25?crypto.randomUUID():null,id=playId?'history:'+playId:'row:'+index;
    add({...item,date:item.recorded_date},id,[sha]);
    if(++pending>25||!apply)continue;
    const meta={key,owner:scope,status:item.status,review:result.review,raw_date_hint:item.raw_date_hint,
      note:item.note,related:item.duplicate_of?sourceKey(owner,item.duplicate_of):suspicion?.target?.id??null};
    const files=sha?[{id:item.drive_file_id,name:item.audio_name,folders:item.drive_folders,
      approvedSha256:sha,playId}]:[];
    store.queue(`INSERT INTO matrix_drive_archive
      (id,kind,source,category,title,date,duration_ms,drive_path,body,audio_json,visibility,fingerprint)
      VALUES(?,'recording','haoduoyu',?,?,?,?,?,?,?,'hidden',?)`,id,HISTORY_CATEGORY,item.title,
      item.recorded_date,item.duration_ms,item.drive_path,JSON.stringify(meta),JSON.stringify(files),digest(JSON.stringify(item)));
    written++;
  }
  const blocked=results.some(r=>['conflict','need_file_id'].includes(r.action));
  if(apply&&blocked)throw fail(409,'HISTORY_CONFLICT','请先处理来源冲突或补齐云盘文件编号');
  return apply?{written,linked,remaining:pending-written-linked,replayed:!pending}:{results,blocked};
}

async function importManifest(db,request,route,env,verifyOwner) {
  const secret=env.HISTORY_RECORDINGS_IMPORT_TOKEN;
  if(typeof secret!=='string'||secret.length<32||request.method!=='POST'||
    request.headers.has('cookie')||request.headers.has('origin')||
    request.headers.get('x-history-import-version')!=='1'||
    !equalSecret(request.headers.get('authorization'),'Bearer '+secret))missing();
  const owner=await verifyOwner(db,env);
  const body=await bodyFor(request);
  const items=normalizeManifestItems(body.items);
  if(items.length>500)throw fail(400,'MANIFEST_LIMIT','一次最多预览 500 条');
  const ticket=createHmac('sha256',secret).update(JSON.stringify([owner,items])).digest('hex');
  if(route==='/history-recordings/import/preview') {
    const preview=await consistentRead(db,store=>plan(store,items,owner,false));
    return json({...preview,...(preview.blocked?{}:{ticket})});
  }
  if(route!=='/history-recordings/import/apply'||env.HISTORY_RECORDINGS_APPLY!=='1')missing();
  if(!equalSecret(ticket,body.ticket))throw fail(409,'PREVIEW_REQUIRED','请先预览同一份清单');
  return json(await mutate(db,store=>plan(store,items,owner,true)));
}

export async function handleHistory(db,request,route,env,session,verifyOwner) {
  if(env.LOGIN_REQUIRED!=='1'||env.RECORDING_LIBRARY!=='1'||env.DIARY_PAGE!=='1'||
    env.DRIVE_ARCHIVE_PRIVATE_READ!=='1'||env.HISTORY_RECORDINGS!=='1'||
    typeof env.DRIVE_ARCHIVE_SYNC_TOKEN!=='string'||env.DRIVE_ARCHIVE_SYNC_TOKEN.length<32)missing();
  if(route.startsWith('/history-recordings/import/'))return importManifest(db,request,route,env,verifyOwner);
  const owner=await verifyOwner(db,env);
  if(request.method!=='GET'||!session?.userId||session.userId!==owner||
     request.headers.has('X-Diary-Owner')&&request.headers.get('X-Diary-Owner')!==digest('recording-owner:'+owner))
    throw fail(403,'FORBIDDEN','请由主人登录');
  const store=storeFor(db),args=[HISTORY_CATEGORY,digest(owner)];
  const match=/^\/history-recordings\/audio\/([a-f0-9-]{36})$/.exec(route);
  if(match) {
    const query=`SELECT id,drive_path,category,source,audio_json FROM matrix_drive_archive
      WHERE id='history:'||? AND ${historyWhere} AND json_extract(audio_json,'$[0].playId')=?`;
    const row=await store.get(query,match[1],...args,match[1]);
    if(!row)missing();
    const response=await playArchiveAudio(request,env,row,JSON.parse(row.audio_json)[0]);
    if(response.ok&&(await store.get(query,match[1],...args,match[1]))?.audio_json!==row.audio_json)missing();
    return response;
  }
  if(route!=='/history-recordings')missing();
  const params=new URL(request.url).searchParams;
  const q=params.get('q')?.trim()||'',offset=Number(params.get('offset')||0);
  if(q.length>200||!Number.isSafeInteger(offset)||offset<0)throw fail(400,'INVALID_QUERY','请核对查询条件');
  const where=[historyWhere,'instr(lower(title),lower(?))>0'];
  args.push(q);
  for(const [key,comparison] of [['from','>='],['to','<=']])if(params.has(key)){
    if(!validDate(params.get(key)))throw fail(400,'INVALID_DATE','日期无效');
    where.push('date '+comparison+' ?');
    args.push(params.get(key));
  }
  if(params.get('pending')==='1')where.push('date IS NULL');
  const rows=await store.all(`SELECT title,date,duration_ms,body,audio_json FROM matrix_drive_archive
    WHERE ${where.join(' AND ')} ORDER BY date DESC,id DESC LIMIT 26 OFFSET ?`,...args,offset);
  const enabled=audioConfigs(env).has('haoduoyu');
  const items=rows.slice(0,25).map(({body,audio_json,...row})=>{
    const {status,review,raw_date_hint}=JSON.parse(body),[file]=JSON.parse(audio_json);
    return {...row,status,review,raw_date_hint,...(enabled&&file?{play:file.playId,extension:file.name.slice(file.name.lastIndexOf('.'))}:{})};
  });
  return json({items,next:rows.length>25?offset+25:null});
}
