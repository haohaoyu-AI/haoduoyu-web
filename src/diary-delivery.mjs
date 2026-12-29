import {notePageChange} from './page-revision.mjs';
import {bodyFor,digest,equalSecret,fail,now} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {validateAddition} from './muse-diary.mjs';
import {checkCorrection,queueCorrection} from './muse-corrections.mjs';
import {beijingDay} from './lib/time.mjs';
import {limitNoteWrites} from './public-note-access.mjs';
import {driveId,validDate} from '../shared/drive-archive.mjs';

const scope=id=>'diary-input:'+id;
const live='delivery:heartbeat', waiting='outbox:', receipt=(date,id)=>'delivery-day:'+date+':'+id;
const denied=()=>fail(403,'FORBIDDEN','未开放代存');
const mismatch=()=>fail(409,'DELIVERY_CHANGED','保存编号或原篇已变化，请重新核对');
const available=env=>env.DIARY_PAGE==='1'&&env.DRIVE_ARCHIVE_PRIVATE_READ==='1'&&env.DRIVE_ARCHIVE_SYNC_TOKEN?.length>=32;
const get=(store,actor,key)=>store.get('SELECT request_hash,response_json,created_at FROM idempotency WHERE actor=? AND key=?',actor,key);
function insert(store,actor,key,id,data) {
  store.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)',
    actor,key,id,JSON.stringify(data),now());
}
const recent=row=>row&&Date.parse(row.created_at)>Date.now()-30*60000;
const render=body=>body.source_id?
  ['## 工作台 归档更正','原篇编号 '+body.source_id,'原版 '+body.expected_hash,'日期 '+body.date,'标题 '+body.title,''].join('\n'):
  '## 工作台 补记\n\n'+body.text+'\n';

export async function enqueueDiary(db,request,env,grant) {
  // 主人登录，或连接器里带「生活助理」范围的授权。
  if(!grant?.session&&!grant?.mcp||!available(env)||new URL(request.url).search)throw denied();
  const body=await bodyFor(request);
  const {date,correction,save_id}=validateAddition(body);
  if(date>=beijingDay(Date.now()))throw fail(400,'BAD_DATE','请选择今天之前的日期');
  const actor=scope(grant.userId),alias='delivery-save:'+save_id;
  const id=digest(JSON.stringify([grant.userId,date,render(body)])),key=receipt(date,id);
  limitNoteWrites('muse-diary:'+grant.userId,'notes');
  const result=await mutate(db,async store=>{
    const previous=await get(store,actor,alias);
    if(previous&&previous.request_hash!==id)throw mismatch();
    const old=await get(store,actor,key);
    if(previous&&!old)throw mismatch();
    const status=old?JSON.parse(old.response_json).status:'pending';
    if(previous)return {replayed:true,status};
    if(!old) {
      if(!recent(await get(store,actor,live)))throw fail(503,'DELIVERY_OFFLINE','代存服务尚未就绪，未提交');
      if(correction)await checkCorrection(db,env,grant,body);
      insert(store,actor,waiting+id,id,body);
      insert(store,actor,key,id,{status,correction});
    }
    insert(store,actor,alias,id,{date});
    return {actor:diaryActor(grant),status};
  });
  return Response.json({data:{date,status:result.status}},{status:result.status==='pending'?202:200});
}

// Count all corrections, including earlier releases. Retrying the same day
// must never silently select a different correction as the queue changes.
async function releaseCorrection(store,db,env,userId,input) {
  const {date}=input,actor=scope(userId);
  if(Object.keys(input).sort().join(',')!=='action,date,reader'||!validDate(date))throw denied();
  const rows=await store.all(`SELECT key,request_hash,response_json FROM idempotency
    WHERE actor=? AND key>=? AND key<? AND json_extract(response_json,'$.correction')=1 LIMIT 2`,
    actor,receipt(date,''),'delivery-day:'+date+';');
  if(rows.length!==1)throw mismatch();
  const [{key,request_hash:id,response_json}]=rows,info=JSON.parse(response_json);
  if(!/^[0-9a-f]{64}$/.test(id)||key!==receipt(date,id)||info.correction!==true)throw mismatch();
  const heldKey='delivery-held:'+id,held=await get(store,actor,heldKey),pending=await get(store,actor,waiting+id);
  if(info.status==='pending'&&info.released===true&&!held&&pending?.request_hash===id)
    return {replayed:true,data:{status:'already-pending'}};
  if(info.status!=='held'||info.released||pending||held?.request_hash!==id)throw mismatch();
  const body=JSON.parse(held.response_json);
  if(body.date!==date||!validateAddition(body).correction||digest(JSON.stringify([userId,date,render(body)]))!==id)throw mismatch();
  const alias=await get(store,actor,'delivery-save:'+body.save_id);
  if(alias?.request_hash!==id||JSON.parse(alias.response_json).date!==date)throw mismatch();
  await checkCorrection(db,env,{userId},body);
  insert(store,actor,waiting+id,id,body);
  store.queue('UPDATE idempotency SET response_json=? WHERE actor=? AND key=?',
    JSON.stringify({...info,status:'pending',released:true}),actor,key);
  store.expectChange();
  store.queue('DELETE FROM idempotency WHERE actor=? AND key=?',actor,heldKey);
  store.expectChange();
  return {data:{status:'pending'}};
}

// Only the existing archive writer AND the dedicated diary reader together can collect a job.
// Never accept a caller-supplied owner, URL, folder, or filename.
export async function dispatchDiary(db,request,env,ownerFor) {
  if(!available(env)||request.headers.get('X-Diary-Delivery')!=='1'||request.headers.has('Origin')||
    request.headers.has('Cookie')||new URL(request.url).search||
    !equalSecret(request.headers.get('Authorization'),'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN))throw denied();
  const input=await bodyFor(request),{reader,action,id,date,file,sha256}=input;
  if(typeof reader!=='string'||!/^hdys_[0-9a-f]{64}$/.test(reader))throw denied();
  const tokenHash=digest(reader);
  const verify=async store=>{
    const key=await store.get('SELECT id,permissions_json FROM api_keys WHERE token_hash=? AND revoked_at IS NULL',tokenHash);
    if(key?.permissions_json!=='["service:diary"]')throw denied();
  };
  await verify(storeFor(db));
  const userId=await ownerFor(db,env),actor=scope(userId);
  if(!userId)throw denied();
  const result=await mutate(db,async store=>{
    await verify(store);
    if(action==='delivery-release-correction')return releaseCorrection(store,db,env,userId,input);
    if(action==='delivery-pull') {
      const row=await store.get("SELECT request_hash,response_json FROM idempotency WHERE actor=? AND key>=? AND key<? ORDER BY key LIMIT 1",
        actor,waiting,'outbox;');
      const heartbeat=await get(store,actor,live),replayed=!!heartbeat&&Date.parse(heartbeat.created_at)>Date.now()-10*60000;
      if(!replayed) {
        store.queue('DELETE FROM idempotency WHERE actor=? AND key=?',actor,live);
        insert(store,actor,live,'',{});
        notePageChange(store,'delivery-pulse');
      }
      if(!row)return {replayed,data:null};
      const body=JSON.parse(row.response_json),content=render(body);
      return {replayed,data:{id:row.request_hash,date:body.date,correction:!!body.source_id,content,sha256:digest(content)}};
    }
    if(!['delivery-ack','delivery-hold'].includes(action)||typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id)||!validDate(date))throw denied();
    const key=receipt(date,id),old=await get(store,actor,key),pending=await get(store,actor,waiting+id);
    if(!old||old.request_hash!==id)throw mismatch();
    const info=JSON.parse(old.response_json);
    if(info.status==='stored'&&info.file===file&&info.sha256===sha256)return {replayed:true,data:{status:'stored'}};
    if(!pending||info.status!=='pending')throw mismatch();
    const body=JSON.parse(pending.response_json);
    if(body.date!==date||digest(render(body))!==sha256)throw mismatch();
    if(action==='delivery-ack') {
      if(typeof file!=='string'||!driveId.test(file))throw mismatch();
      if(info.correction)await queueCorrection(store,env,{userId},body,file);
      Object.assign(info,{status:'stored',file,sha256});
    }else{
      info.status='held';
      insert(store,actor,'delivery-held:'+id,id,body);
    }
    store.queue('UPDATE idempotency SET response_json=? WHERE actor=? AND key=?',JSON.stringify(info),actor,key);
    store.expectChange();
    store.queue('DELETE FROM idempotency WHERE actor=? AND key=?',actor,waiting+id);
    store.expectChange();
    return {data:{status:info.status}};
  });
  return Response.json({data:result.data},{headers:{'Cache-Control':'no-store'}});
}
