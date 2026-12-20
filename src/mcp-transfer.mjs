import {bodyFor,digest,fail} from './security.mjs';
import {consistentRead,mutate,storeFor} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {syncItem} from './recordings.mjs';
import {requireAudioStore} from './recording-audio.mjs';
import {insertDiaryPair,visibleRecordingFolders} from './recording-links.mjs';
import {audioState,handleDriveArchive} from './drive-archive.mjs';
import {verifyDiaryUpload} from './drive-archive-audio.mjs';
import {driveId,inputRisks,sensitiveTypes,validDate,weekday} from '../shared/drive-archive.mjs';
import {beijingDay} from './lib/time.mjs';
import {limitNoteWrites} from './public-note-access.mjs';

// 每块独立鉴权。块边界按字节，段边界按独立的媒体容器。
const chunk=48*1024;
const uuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validId=id=>typeof id==='string'&&driveId.test(id);
const check=value=>{if(!value)throw fail(409,'DIARY_TRANSFER_CONFLICT','记录、原声或来源未通过核对，请重新读取，不要覆盖原件');};
const keys=(body,names)=>Object.keys(body).sort().join(',')===names;
function ordinary(...parts){
  const value=parts.join('\n');
  check(!sensitiveTypes(value).length&&!inputRisks(value).length&&!/课堂|录课|上课录音|敏感|\bhdys?_[a-f0-9]{64}|<!--/iu.test(value));
}
async function active(store,grant){
  check(await store.get('SELECT 1 FROM api_keys WHERE id=? AND permissions_json=? AND revoked_at IS NULL',grant.id,grant.permissions));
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
async function audio(db,store,env,grant,body){
  const {row,folder,files,parts,dir,sidecar}=await recording(store,env,grant,body);
  const {id,version,seq,offset}=body;
  if(keys(body,'id,version'))return {id,version,parts,storage:folder?'drive':'buffer',dir,sidecar,chunk_bytes:chunk};
  check(keys(body,'id,offset,seq,version')&&Number.isSafeInteger(seq)&&seq>=1&&seq<=parts.length&&
    Number.isSafeInteger(offset)&&offset>=0&&offset<=Number.MAX_SAFE_INTEGER-chunk);
  const part=parts[seq-1];
  let bytes,total;
  if(folder){
    const route='/drive-archive/recordings/'+folder+'/audio/'+files[seq-1].playId;
    const request=new Request(env.SITE_ORIGIN+'/api/v1'+route,{headers:{Range:'bytes='+offset+'-'+(offset+chunk-1)}});
    const response=await handleDriveArchive(db,request,route,env);
    check(response.status===206);
    total=Number(response.headers.get('Content-Range')?.split('/')[1]);
    bytes=Buffer.from(await response.arrayBuffer());
  }else{
    total=part.bytes;
    check(offset<total);
    const original=await (await requireAudioStore(env)).get(id+':'+seq+':'+part.sha256,total);
    check(original.byteLength===total&&digest(original)===part.sha256);
    bytes=Buffer.from(original.subarray(offset,offset+chunk));
  }
  check(Number.isSafeInteger(total)&&bytes.length>0&&bytes.length===Math.min(total-offset,chunk));
  return {id,version,seq,offset,total,sha256:part.sha256,chunk_sha256:digest(bytes),base64:bytes.toString('base64'),
    next_offset:offset+bytes.length<total?offset+bytes.length:null};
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
    insertDiaryPair(store,row,folder);
    store.queue(`UPDATE matrix_recordings SET drive_state='done',drive_path=?,audio_store='drive',updated_at=?
      WHERE id=? AND version=? AND user_id=? AND audio_store='buffer' AND deleted_at IS NULL AND status='done'`,
      dir,Date.now(),id,version,grant.userId);
    store.expectChange();
    return {actor:diaryActor(grant)};
  });
  return {id,version,linked:true,replayed:Boolean(result.replayed)};
}

// 来源编号是助理的声明，不是访问 Drive 的权限。可信同步永远拥有独立的原件行。
async function copy(db,grant,body){
  const {source_id:id,date,text,sha256,expected_hash:expected}=body;
  const preview=keys(body,'date,source_id');
  check(validId(id)&&validDate(date)&&date<=beijingDay(Date.now())&&
    (preview||keys(body,'date,expected_hash,sha256,source_id,text')));
  const actor='diary-input:'+grant.userId,key='copy-source:'+id;
  if(!preview){
    check(typeof text==='string'&&text.trim()&&text.isWellFormed()&&Buffer.byteLength(text)<=65536&&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)&&digest(text)===sha256);
    ordinary(text);
    limitNoteWrites(grant.userId,'diary-copy');
  }
  const result=await mutate(db,async store=>{
    const source=await store.get('SELECT kind,source,visibility,date,body FROM matrix_drive_archive WHERE id=?',id);
    check(!await store.get("SELECT 1 FROM idempotency WHERE actor='drive-archive-withdrawal' AND key=?",id));
    check(!source||source.kind==='diary'&&source.source==='obsidian'&&source.visibility==='public');
    const prior=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actor,key);
    const entry=prior&&JSON.parse(prior.response_json);
    const token=digest(JSON.stringify([grant.userId,id,date,'absent']));
    if(entry){
      check(entry.date===date&&(preview||expected===token&&entry.sha256===sha256&&entry.text===text));
      return {replayed:true,data:{date,sha256:entry.sha256,status:!source?'assistant_copy':
        source.date===date&&source.body===entry.text?'matched':'conflict'}};
    }
    if(preview)return {replayed:true,data:source?{status:'already_archived'}:{status:'absent',expected_hash:token}};
    check(!source&&expected===token);
    const stamp=new Date().toISOString(),hash=digest(JSON.stringify([date,id,sha256]));
    const insert='INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)';
    store.queue(insert,actor,key,hash,JSON.stringify({date,text,sha256}),stamp);
    store.queue(insert,actor,'copy-day:'+date+':'+id,hash,JSON.stringify(id),stamp);
    return {actor:diaryActor(grant),data:{date,status:'assistant_copy',sha256}};
  });
  return result.data;
}
export async function diaryTransfer(db,request,env,grant){
  const body=await bodyFor(request),store=storeFor(db);
  await active(store,grant);
  let data;
  if(grant.route==='/assistant/diary-copy')data=await copy(db,grant,body);
  else{
    check(typeof body.id==='string'&&uuid.test(body.id)&&Number.isSafeInteger(body.version)&&body.version>=1);
    if(grant.route==='/assistant/diary-audio-link')data=await link(db,env,grant,body);
    else{
      check(grant.route==='/assistant/diary-audio');
      data=await consistentRead(db,view=>audio(db,view,env,grant,body));
    }
  }
  await active(store,grant);
  return Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
}
