import {applyCorrection,checkCorrection} from './muse-corrections.mjs';
import {diaryTitleText} from './diary-titles.mjs';
import {bodyFor,digest,fail,now} from './security.mjs';
import {mutate} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';
import {diaryDrive,driveBinding,diaryActor} from './muse.mjs';
import {limitNoteWrites} from './public-note-access.mjs';
import {driveId,sensitiveTypes,inputRisks,validDate} from '../shared/drive-archive.mjs';

const scope='https://www.googleapis.com/auth/drive.file';
const root='https://www.googleapis.com/drive/v3/files';
const unavailable=()=>fail(503,'DIARY_DRIVE_UNAVAILABLE','未确认 Drive 补记，稍后请用原保存编号和原文重试');
const conflict=()=>fail(409,'DIARY_CONFLICT','保存编号已使用或 Drive 文件已变化，请人工核对');
// drive.file supports permissions.list. Never infer an approved reader from a
// service-account suffix or from the very ACL we are supposed to verify.
async function checkAccess(google,headers,file,reader) {
  if(file.ownedByMe!==true||file.trashed!==false)throw unavailable();
  const acl=await google(root+'/'+file.id+
    '/permissions?pageSize=100&fields=nextPageToken,permissions(type,role,emailAddress,deleted,pendingOwner,expirationTime)',{headers});
  const rows=acl.permissions;
  if(acl.nextPageToken||!Array.isArray(rows)||![1,2].includes(rows.length)||file.shared!==(rows.length===2)||
    rows.some(row=>row.type!=='user'||row.deleted||row.pendingOwner||row.expirationTime||
      typeof row.emailAddress!=='string'||!row.emailAddress.includes('@'))||
    rows.filter(row=>row.role==='owner').length!==1||
    rows.some(row=>row.role!=='owner'&&(row.role!=='reader'||row.emailAddress!==reader)))
    throw unavailable();
}
const fields='id,name,mimeType,ownedByMe,shared,trashed,parents,sha256Checksum';

// Preallocate a Google ID before upload. A lost response, concurrent retry, or a second
// save_id with identical wording must never create a second copy. Store no diary text here.
async function reserve(db,grant,save,hash,generate) {
  const actor='diary-input:'+grant.userId;
  save='muse-save:'+save;
  return (await mutate(db,async store=>{
    const receipt=await store.get('SELECT request_hash,response_json FROM idempotency WHERE actor=? AND key=?',actor,save);
    if(receipt&&receipt.request_hash!==hash)throw conflict();
    if(receipt)return {replayed:true,id:JSON.parse(receipt.response_json).id};
    const existing=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actor,'muse-hash:'+hash);
    const id=existing?JSON.parse(existing.response_json).id:await generate();
    if(typeof id!=='string'||!driveId.test(id))throw unavailable();
    for(const key of existing?[save]:[save,'muse-hash:'+hash])
      store.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)',
        actor,key,hash,JSON.stringify({id}),now());
    return {id,actor:{...diaryActor(grant),reservation:true}};
  })).id;
}

export async function addDiary(db,request,env,grant) {
  if(!grant||env.DRIVE_ARCHIVE_PRIVATE_READ!=='1'||!(env.DRIVE_ARCHIVE_SYNC_TOKEN?.length>=32)||new URL(request.url).search)
    throw fail(403,'FORBIDDEN','未开放日记补记');
  const config=diaryDrive(env,grant.userId);
  if(!config)throw fail(503,'DIARY_DRIVE_DISABLED','未单独开通 Drive 补记，未保存');
  if(grant.binding!==driveBinding(env,grant.userId))throw fail(403,'DRIVE_RECONSENT','请由主人重新确认 Drive 补记授权');
  const body=await bodyFor(request);
  const {date,text,save_id,correction}=validateAddition(body);
  if(correction)await checkCorrection(db,env,grant,body);
  limitNoteWrites('muse-diary:'+grant.userId,'notes');
  const send=env.MUSE_DIARY_FETCH||fetch;
  async function google(url,init={},retry=false) {
    try {
      const result=await send(url,{...init,redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(12000)});
      if(retry&&result.status===409)return null;
      if(result.ok)return await result.json();
    }catch{}
    throw unavailable();
  }
  const {client_id,client_secret,refresh_token,folder}=config;
  const auth=await google('https://oauth2.googleapis.com/token',{method:'POST',
    body:new URLSearchParams({client_id,client_secret,refresh_token,grant_type:'refresh_token'})});
  if(auth.scope!==scope||!auth.access_token)throw unavailable();
  const headers={Authorization:'Bearer '+auth.access_token};
  const metadata=id=>google(root+'/'+id+'?fields='+fields,{headers});
  const parent=await metadata(folder);
  if(parent.id!==folder||parent.mimeType!=='application/vnd.google-apps.folder'||parent.name!=='日记')
    throw unavailable();
  await checkAccess(google,headers,parent,config.reader_email);
  const content=correction?
    ['## 工作台 归档更正','原篇编号 '+body.source_id,'原版 '+body.expected_hash,'日期 '+date,'标题 '+body.title,''].join('\n'):
    '## 工作台 补记\n\n'+text+'\n';
  const hash=digest(JSON.stringify([folder,date,content]));
  const id=await reserve(db,grant,save_id,hash,async()=>(
    await google(root+'/generateIds?count=1&space=drive',{headers})).ids?.[0]);
  const name=correction?'工作台 更正 '+id+'.md':date+' 工作台 补记 '+id+'.md';
  const boundary=crypto.randomUUID();
  const meta=JSON.stringify({id,name,mimeType:'text/markdown',parents:[folder]});
  const upload='--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+meta+
    '\r\n--'+boundary+'\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n'+content+'\r\n--'+boundary+'--\r\n';
  const active=grant.session?
    await db.prepare('SELECT user_id FROM matrix_sessions WHERE token_hash=? AND user_id=? AND expires_at>?')
      .bind(grant.session,grant.userId,now()).first():
    await db.prepare('SELECT id FROM matrix_api_keys WHERE id=? AND revoked_at IS NULL AND permissions_json=?')
      .bind(grant.id,grant.permissions).first();
  if(!active||grant.expires&&Date.now()>=grant.expires)throw fail(401,'UNAUTHORIZED','授权已撤销或过期');
  // Only files.create, never update, move or delete. A duplicate ID is verified, never overwritten.
  const created=await google('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields='+fields,
    {method:'POST',headers:{...headers,'Content-Type':'multipart/related; boundary='+boundary},body:upload},true);
  const file=created??await metadata(id);
  if(file.id!==id||file.name!==name||file.parents?.length!==1||file.parents[0]!==folder||
    file.sha256Checksum!==digest(content))throw conflict();
  await checkAccess(google,headers,file,config.reader_email);
  if(correction) {
    await applyCorrection(db,env,grant,body,id);
    return Response.json({data:{id,date,stored:'drive',source_id:body.source_id,title:body.title}},{status:created?201:200});
  }
  if(!grant.session&&created)await mutate(db,async()=>({actor:diaryActor(grant)}));
  return Response.json({data:{id,date,stored:'drive',archive:'check_after_sync'}},{status:created?201:200});
}

export function validateAddition(body) {
  const {date,text,save_id}=body;
  const correction=Object.hasOwn(body,'source_id');
  const keys=correction?'date,expected_hash,save_id,source_id,title':'date,save_id,text';
  const value=correction?body.title:text;
  if(Object.keys(body).sort().join(',')!==keys||!validDate(date)||date>beijingDay(Date.now())||
    typeof save_id!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(save_id)||
    typeof value!=='string'||!value.trim()||!value.isWellFormed()||Buffer.byteLength(value)>65536||
    /[\0-\x08\x0b\x0c\x0e-\x1f]|<!--|\bhdys?_[a-f0-9]{64}/i.test(value)||sensitiveTypes(value).length||inputRisks(value).length||
    correction&&(diaryTitleText(value)!==value||typeof body.source_id!=='string'||!driveId.test(body.source_id)||
      typeof body.expected_hash!=='string'||!/^[a-f0-9]{64}$/.test(body.expected_hash)))
    throw fail(400,'INVALID_DIARY','请核对日期、保存编号、敏感内容和正文');
  return {date,text,save_id,correction};
}
