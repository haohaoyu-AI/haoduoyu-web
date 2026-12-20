import {bodyFor,digest,equalSecret,fail} from './security.mjs';
import {consistentRead,mutate,storeFor} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {syncItem} from './recordings.mjs';
import {requireAudioStore} from './recording-audio.mjs';
import {insertDiaryPair,visibleRecordingFolders} from './recording-links.mjs';
import {audioState,handleDriveArchive} from './drive-archive.mjs';
import {verifyDiaryUpload} from './drive-archive-audio.mjs';
import {driveId,inputRisks,sensitiveTypes,validDate,weekday} from '../shared/drive-archive.mjs';
import {createHmac} from 'node:crypto';
import {diaryOwner} from './site-login.mjs';
import {transferEnabled} from './mcp-transfer-tools.mjs';
import {limitNoteWrites} from './public-note-access.mjs';

// 每块独立鉴权。块边界按字节，段边界按独立的媒体容器。
const chunk=512*1024;
const uuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validId=id=>typeof id==='string'&&driveId.test(id);
const check=value=>{if(!value)throw fail(409,'DIARY_TRANSFER_CONFLICT','记录、原声或来源未通过核对，请重新读取，不要覆盖原件');};
const keys=(body,names)=>Object.keys(body).sort().join(',')===names;
function ordinary(...parts){
  const value=parts.join('\n');
  if(sensitiveTypes(value).length||inputRisks(value).length||/课堂|录课|上课录音|敏感|\bhdys?_[a-f0-9]{64}|<!--/iu.test(value))
    throw fail(403,'DIARY_AUDIO_RESTRICTED','可能含课堂或敏感资料，请跳过，不要反复重试');
}
async function active(store,grant){
  const key=await store.get('SELECT token_hash FROM api_keys WHERE id=? AND permissions_json=? AND revoked_at IS NULL',grant.id,grant.permissions);
  if(!key)throw fail(401,'UNAUTHORIZED','连接已失效');
  return key.token_hash;
}
async function recording(store,env,grant,body){
  const row=await store.get(`SELECT * FROM matrix_recordings WHERE id=? AND user_id=? AND version=? AND mode='diary'
    AND status='done' AND deleted_at IS NULL`,body.id,grant.userId,body.version);
  check(row&&validDate(row.business_day)&&row.transcript?.trim());
  ordinary(row.title,row.transcript,row.organized,row.drive_path);
  if(row.audio_store==='drive'){
    const folder=(await visibleRecordingFolders(store,grant.userId,[row],env)).get(row.id);
    check(validId(folder));
    const archive=await store.get('SELECT * FROM matrix_drive_archive WHERE id=?',folder);
    ordinary(archive.title,archive.transcript,archive.organized,archive.drive_path);
    const files=JSON.parse(archive.audio_json);
    check(files.length>0&&files.length<=100&&files.every(file=>audioState(file)==='approved')&&
      new Set(files.map(file=>file.playId)).size===files.length&&new Set(files.map(file=>file.id)).size===files.length);
    return {row,folder,files,parts:files.map((file,index)=>({seq:index+1,name:file.name,sha256:file.approvedSha256}))};
  }
  check(row.audio_store==='buffer'&&['pending','failed','none'].includes(row.drive_state));
  const segments=await store.all('SELECT * FROM matrix_recording_segments WHERE recording_id=? ORDER BY seq',row.id);
  check(segments.length>0&&segments.length<=100&&segments.reduce((sum,s)=>sum+s.bytes,0)===row.audio_bytes);
  const {bundle}=syncItem(row,segments);
  const parts=segments.map((seg,index)=>{
    const sha256=seg.audio_key?.split(':')[2];
    check(seg.seq===index+1&&seg.status==='done'&&seg.bytes>0&&seg.bytes<=12*1024*1024&&
      /^[0-9a-f]{64}$/.test(sha256)&&seg.audio_key===row.id+':'+seg.seq+':'+sha256);
    ordinary(seg.transcript);
    return {seq:seg.seq,name:bundle.segments[index].filename,bytes:seg.bytes,sha256};
  });
  // 同步程序靠这份说明确认站内编号。严禁从助理传入的说明取身份。
  const sidecar=JSON.stringify({...bundle.description,files:parts.map(p=>({path:p.name,role:'audio',size:p.bytes,sha256:p.sha256}))});
  return {row,parts,dir:bundle.dir,sidecar};
}
async function link(db,env,grant,body){
  const {folder_id:folder,id,version}=body;
  check(keys(body,'folder_id,id,version')&&validId(folder));
  const snapshot=await recording(storeFor(db),env,grant,body);
  if(snapshot.folder){
    check(snapshot.folder===folder);
    return {id,version,linked:true,replayed:true};
  }
  const {dir,sidecar,parts}=snapshot;
  check(dir.length<=300&&!dir.includes('..')&&!snapshot.row.drive_path);
  limitNoteWrites(grant.userId,'diary-link');
  const expected=[...parts,{name:'本条说明.md',bytes:Buffer.byteLength(sidecar),sha256:digest(sidecar)}];
  const files=await verifyDiaryUpload(env,dir,folder,expected);
  const result=await mutate(db,async store=>{
    const current=await recording(store,env,grant,body);
    if(current.folder){check(current.folder===folder);return {replayed:true};}
    check(current.dir===dir&&current.sidecar===sidecar);
    check(!await store.get(`SELECT 1 FROM matrix_drive_archive WHERE id=? OR drive_path=? OR
      EXISTS(SELECT 1 FROM json_each(audio_json) f WHERE json_extract(f.value,'$.id') IN (SELECT value FROM json_each(?))) LIMIT 1`,
      folder,dir,JSON.stringify(files.map(file=>file.id))));
    check(!await store.get("SELECT 1 FROM idempotency WHERE key=? AND actor IN ('drive-archive-withdrawal','recording-archive-folder')",folder));
    const audio=files.slice(0,-1).map((file,i)=>({...file,state:'approved',approvedSha256:parts[i].sha256,playId:crypto.randomUUID()}));
    audio[0].reviewVersion=crypto.randomUUID();
    const sorted=[...files].sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true}));
    const fingerprint=digest(JSON.stringify([1,'haoduoyu',dir.slice('好多鱼录音/'.length),sorted.map(f=>[f.name,f.id,f.md5])]));
    const row=current.row;
    store.queue(`INSERT INTO matrix_drive_archive(id,kind,source,date,weekday,title,category,duration_ms,drive_path,audio_json,fingerprint)
      VALUES(?,'recording','haoduoyu',?,?,?,'01-语音速记',?,?,?,?)`,
      folder,row.business_day,weekday(row.business_day),row.title||'日记',row.duration_ms,dir,JSON.stringify(audio),fingerprint);
    await insertDiaryPair(store,row,folder);
    store.queue(`UPDATE matrix_recordings SET drive_state='done',drive_path=?,audio_store='drive',updated_at=?
      WHERE id=? AND version=? AND user_id=? AND audio_store='buffer' AND deleted_at IS NULL AND status='done'`,
      dir,Date.now(),id,version,grant.userId);
    store.expectChange();
    return {actor:diaryActor(grant)};
  });
  return {id,version,linked:true,replayed:Boolean(result.replayed)};
}

// 票据只出现在请求头。签名绑定站点、原授权、录音版本、段清单及放行编号。
// 签发不写库，不创建登录会话。撤钥匙、迁移、换段和重新放行都会令旧票据失效。
const scopeOf=({parts,folder,files})=>digest(JSON.stringify([parts,folder,files?.map(file=>file.playId)]));
const sign=(env,tokenHash,permissions,claims)=>createHmac('sha256',env.DRIVE_ARCHIVE_SYNC_TOKEN)
  .update(JSON.stringify(['diary-audio-v1',env.SITE_ORIGIN,env.DAILY_NOTES_OWNER_ID,tokenHash,permissions,claims])).digest('base64url');
const denied=()=>fail(401,'DOWNLOAD_DENIED','下载凭证失效，请重新核对授权');
export async function diaryTransfer(db,request,env,grant){
  const body=await bodyFor(request),store=storeFor(db);
  const tokenHash=await active(store,grant);
  const {id,version,download}=body;
  check(typeof id==='string'&&uuid.test(id)&&Number.isSafeInteger(version)&&version>=1);
  let data;
  if(grant.route==='/assistant/diary-audio-link')data=await link(db,env,grant,body);
  else{
    check(grant.route==='/assistant/diary-audio'&&(keys(body,'id,version')||
      keys(body,'download,id,version')&&typeof download==='boolean'));
    const snapshot=await consistentRead(db,view=>recording(view,env,grant,body));
    const {folder,parts,dir,sidecar}=snapshot;
    data={id,version,parts,storage:folder?'drive':'buffer',dir,sidecar};
    if(download){
      const expires=Date.now()+600000;
      const claims=[grant.id,id,version,expires,scopeOf(snapshot)].join('.');
      data.download={ticket:claims+'.'+sign(env,tokenHash,grant.permissions,claims),
        expires_at:new Date(expires).toISOString(),chunk_bytes:chunk,path:'/mcp/diary-audio'};
    }
  }
  if(await active(store,grant)!==tokenHash)denied();
  return Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
}

export async function downloadDiaryAudio(request,env){
  const url=new URL(request.url),headers=request.headers,db=env.DB;
  if(!transferEnabled(env)||!db||url.origin!==env.SITE_ORIGIN||url.search||request.method!=='GET'||
    headers.has('cookie')||headers.has('origin'))denied();
  const match=/^Bearer ([a-f0-9-]{36})\.([a-f0-9-]{36})\.([1-9]\d{0,14})\.(\d{13})\.([a-f0-9]{64})\.([A-Za-z0-9_-]{43})$/.exec(headers.get('authorization'));
  if(!match)denied();
  const [,keyId,id,v,until,scope,mac]=match,expires=Number(until),version=Number(v);
  if(expires<=Date.now()||expires>Date.now()+600000||!uuid.test(id)||!uuid.test(keyId))denied();
  const store=storeFor(db);
  const key=await store.get('SELECT token_hash,permissions_json FROM api_keys WHERE id=? AND revoked_at IS NULL',keyId);
  if(!key||!equalSecret(mac,sign(env,key.token_hash,key.permissions_json,match.slice(1,6).join('.'))))denied();
  const grant={id:keyId,userId:await diaryOwner(db,env),permissions:key.permissions_json};
  const range=/^bytes=(0|[1-9]\d{0,10})-$/.exec(headers.get('range')),segment=headers.get('x-audio-segment');
  if(!range||!/^[1-9]\d{0,2}$/.test(segment)||Number(range[1])%chunk)throw fail(416,'INVALID_RANGE','请按下载清单请求分段');
  const offset=Number(range[1]),seq=Number(segment);
  const workspace={...env,PUBLIC_BUSINESS_MODE:'1'};
  const result=await consistentRead(db,async view=>{
    const snapshot=await recording(view,workspace,grant,{id,version});
    const {folder,files,parts}=snapshot,part=parts[seq-1];
    if(!part||scopeOf(snapshot)!==scope)denied();
    if(folder){
      const route='/drive-archive/recordings/'+folder+'/audio/'+files[seq-1].playId;
      const audioRequest=new Request(env.SITE_ORIGIN+'/api/v1'+route,{headers:{Range:'bytes='+offset+'-'+(offset+chunk-1)}});
      return handleDriveArchive(db,audioRequest,route,workspace);
    }
    if(offset>=part.bytes)throw fail(416,'INVALID_RANGE','超出录音范围');
    const count=Math.min(chunk,part.bytes-offset);
    const bytes=await (await requireAudioStore(env)).slice(id+':'+seq+':'+part.sha256,offset,count);
    check(bytes.length===count);
    return new Response(bytes,{status:206,headers:{'Content-Range':'bytes '+offset+'-'+(offset+count-1)+'/'+part.bytes}});
  });
  if(await active(store,grant)!==key.token_hash||Date.now()>=expires)denied();
  result.headers.set('Content-Type','application/octet-stream');
  result.headers.set('Content-Disposition','attachment');
  result.headers.set('Cache-Control','private, no-store');
  return result;
}
