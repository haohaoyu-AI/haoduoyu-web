import {bodyFor,digest,fail} from './security.mjs';
import {consistentRead,mutate,storeFor} from './storage.mjs';
import {recordingTools} from './mcp-recording-tools.mjs';
import {changed,editionHistory,editionIds,editionState,historyEditionIds,historyIdentity,readEdition,recordingSource,writeEdition} from './recording-editions.mjs';
import {historyCard,historyContent,resultRows} from './history-recordings.mjs';
import {historyIndex,resultFields} from './history-results.mjs';
import {HISTORY_CATEGORY} from '../shared/history-recordings.mjs';
import {driveId} from '../shared/drive-archive.mjs';
import {visibleRecordingFolders} from './recording-links.mjs';
import {archiveAudioChunk,audioConfigs,playArchiveAudio} from './drive-archive-audio.mjs';
import {audioState} from './drive-archive.mjs';
import {requireAudioStore} from './recording-audio.mjs';
import {siteRecordingRows} from './recording-schema.mjs';
import {archiveVoiceSummaries} from './diary-voice.mjs';
import {limitNoteWrites} from './public-note-access.mjs';

const invalid=()=>fail(400,'INVALID_RECORDING_WORK','请核对录音来源、编号和参数');
const missing=()=>fail(404,'RECORDING_UNAVAILABLE','没有这条可读录音或这一段原声');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const siteId=new RegExp(uuid.source,'i');
const numeric=n=>Number.isSafeInteger(n)&&n>=0;
const dedao="kind='recording' AND source='dedao' AND visibility='public' AND coalesce(category,'')<>'03-历史录音'";
const hash=data=>digest(JSON.stringify(data));
const historyArgs=owner=>[HISTORY_CATEGORY,digest(owner)];
function validate(body,env) {
  const tool=recordingTools.find(t=>t.action===body.action);
  if(!tool||!['site','dedao','history'].includes(body.kind)||body.kind==='history'&&env.HISTORY_RECORDINGS!=='1')throw invalid();
  const {properties,required}=tool.inputSchema;
  if(required.some(key=>!Object.hasOwn(body,key)))throw invalid();
  for(const [key,value] of Object.entries(body)){
    if(key==='action')continue;
    if(!Object.hasOwn(properties,key))throw invalid();
    const rule=properties[key];
    if(rule.type==='integer'?!numeric(value):rule.type&&typeof value!==rule.type)throw invalid();
    if(rule.enum&&!rule.enum.includes(value)||rule.pattern&&!new RegExp(rule.pattern).test(value))throw invalid();
  }
  if(body.action!=='list'&&!(body.kind==='dedao'?driveId:body.kind==='site'?siteId:uuid).test(body.id))throw invalid();
  if(body.action==='save'&&(body.operation==='retranscribe')!==Object.hasOwn(body,'audio_hash'))throw invalid();
}
async function active(store,grant) {
  if(!await store.get('SELECT 1 FROM api_keys WHERE id=? AND permissions_json=? AND revoked_at IS NULL',grant.id,grant.permissions))
    throw fail(401,'UNAUTHORIZED','连接已撤销');
}

async function list(store,env,owner,{kind,offset=0,q='',mode}) {
  if(q.length>160||mode&&kind!=='site')throw invalid();
  let rows;
  if(kind==='site'){
    rows=await siteRecordingRows(store,`SELECT id,title,mode,business_day AS date,status,duration_ms FROM matrix_recordings
      WHERE user_id=? AND deleted_at IS NULL AND instr(lower(coalesce(title,'')),lower(?))>0 AND (?='' OR mode=?)
      ORDER BY business_day DESC,started_at DESC,id LIMIT 26 OFFSET ?`,owner,q,mode||'',mode||'',offset);
  }else if(kind==='dedao'){
    rows=await store.all(`SELECT id,title,category,date,duration_ms FROM matrix_drive_archive WHERE ${dedao}
      AND instr(lower(title),lower(?))>0 ORDER BY date DESC,id LIMIT 26 OFFSET ?`,q,offset);
  }else{
    const cards=await resultRows(store,historyArgs(owner),await historyIndex(env,owner));
    rows=cards.map(row=>{
      const {title,original_title,result_status}=resultFields(row);
      return {id:row.id.slice(8),identity:historyIdentity(row),title,original_title,result_status,date:row.date,duration_ms:row.duration_ms,status:row.status};
    }).filter(r=>[r.title,r.original_title].some(t=>t.toLowerCase().includes(q.toLowerCase()))).slice(offset,offset+26);
  }
  const page=rows.slice(0,25);
  const ids=kind==='history'?await historyEditionIds(store,owner,page.map(row=>row.identity)):
    await editionIds(store,owner,kind,page.map(row=>row.id));
  return {items:page.map(({identity,...row})=>({...row,kind,has_copy:kind==='history'?!!ids.get(identity):ids.has(row.id)})),
    next:rows.length>25?offset+25:null};
}

// 归档顺序不代表录制顺序。只按原分段表和文件名配对，旧档缺摘要可以回听，不能据此交完整重转写。
function siteArchive(row,original,inventory) {
  const count=original.length,parts=new Map(original.map(part=>[part.seq,part]));
  const names=new Map(),ids=new Set(),plays=new Set(),duplicates=new Set();
  let partial=!count||inventory.length!==count||original.some((part,i)=>part.seq!==i+1)||
    row.audio_bytes>0&&original.reduce((n,p)=>n+p.bytes,0)!==row.audio_bytes;
  for(const file of inventory) {
    const match=/^音频(?:-(\d+))?\.[a-z0-9]+$/i.exec(file.name);
    const seq=match&&(match[1]?Number(match[1]):count<=1?1:0);
    if(!Number.isSafeInteger(seq)||seq<1||count&&!parts.has(seq)){partial=true;continue;}
    if(names.has(seq))duplicates.add(seq);
    if(ids.has(file.id)||plays.has(file.playId)) {
      for(const [n,prior] of names)if(prior.id===file.id||prior.playId===file.playId)duplicates.add(n);
      duplicates.add(seq);
    }
    if(file.id)ids.add(file.id);
    if(file.playId)plays.add(file.playId);
    names.set(seq,file);
  }
  const files=[],segments=[];
  for(const [seq,file] of [...names].sort(([a],[b])=>a-b)) {
    if(duplicates.has(seq)||audioState(file)!=='approved'){partial=true;continue;}
    const part=parts.get(seq),key=row.id+':'+seq;
    if(part?.audio_key&&part.audio_key!==key&&part.audio_key!==key+':'+file.approvedSha256){partial=true;continue;}
    if(!part?.audio_key||part.audio_key===key||!part.bytes||part.status==='recording')partial=true;
    files.push(file);
    segments.push({segment:seq,sha256:file.approvedSha256,...(part?.bytes?{bytes:part.bytes}:{})});
  }
  return {files,segments,partial:partial||files.length!==count};
}
// 全部文件编号、目录、许可和摘要从站内业务记录反查。来源不得由调用者指定路径或文件。
async function resolve(store,env,owner,{kind,id},text=true,proof=null) {
  let row,archive,local=[],original=[],source,partial=false;
  if(kind==='site'){
    row=await store.get('SELECT * FROM matrix_recordings WHERE user_id=? AND id=? AND deleted_at IS NULL',owner,id);
    if(!row)throw missing();
    if(['buffer','r2','drive'].includes(row.audio_store))
      original=await store.all('SELECT seq,bytes,audio_key,status FROM matrix_recording_segments WHERE recording_id=? ORDER BY seq',id);
    if(['buffer','r2'].includes(row.audio_store)){
      local=original.filter(part=>{
        const key=id+':'+part.seq,checksum=part.audio_key?.split(':')[2];
        return part.bytes>0&&(part.audio_key===key||/^[a-f0-9]{64}$/.test(checksum)&&part.audio_key===key+':'+checksum);
      });
      partial=local.length!==original.length||local.some((part,i)=>part.seq!==i+1||part.status==='recording'||!part.audio_key.split(':')[2])||
        row.audio_bytes>0&&local.reduce((n,p)=>n+p.bytes,0)!==row.audio_bytes;
    }else if(row.audio_store==='drive'){
      const folder=(await visibleRecordingFolders(store,owner,[row],env)).get(id);
      if(folder)archive=await store.get("SELECT * FROM matrix_drive_archive WHERE id=? AND source='haoduoyu' AND visibility='public' AND kind='recording'",folder);
    }
  }else if(kind==='dedao'){
    row=archive=await store.get(`SELECT * FROM matrix_drive_archive WHERE ${dedao} AND id=?`,id);
    if(!row)throw missing();
  }else{
    const card=await historyCard(store,historyArgs(owner),id,proof);
    archive=card.row;
    row={...archive,id,file:JSON.parse(archive.audio)};
    if(text)Object.assign(row,(await historyContent(env,owner,archive)).content);
  }
  const available=archive&&audioConfigs(env).has(archive.source);
  const inventory=available&&kind!=='history'?JSON.parse(archive.audio_json):[];
  let files=available&&kind==='history'?[row.file]:inventory.filter(f=>audioState(f)==='approved');
  if(files.length<inventory.length)partial=true;
  let segments=files.length?files.map((file,i)=>({segment:i+1,sha256:file.approvedSha256})):
    local.map(seg=>({segment:seg.seq,bytes:seg.bytes,sha256:seg.audio_key.split(':')[2]||null}));
  if(kind==='site'&&row.audio_store==='drive')({files,segments,partial}=siteArchive(row,original,inventory));
  const audio_hash=hash([owner,kind,id,row.version,archive?.id,archive?.fingerprint,archive?.drive_path,files,original,partial]);
  if(text){
    const voice=(kind==='site'&&row.mode==='diary'||kind==='dedao'&&row.category==='01-语音速记')?
      (await archiveVoiceSummaries(store,[row])).get(id):null;
    source=recordingSource(kind,row,voice);
    if(kind==='site'&&row.mode==='note')source.noteId=row.note_entry_id;
    source.guard=hash([audio_hash,row.version,row.status,row.organized,row.title,row.business_day??row.date]);
  }
  return {row,archive,files,local,source,manifest:{kind,id,audio_hash,segments,partial,chunk_bytes:archiveAudioChunk}};
}

async function audio(store,env,owner,body,revision) {
  const {segment,offset=0,kind,id}=body;
  const proof=kind==='history'?[env.SITE_ORIGIN,env.DRIVE_ARCHIVE_SYNC_TOKEN,revision]:null;
  const {manifest,archive,files,local,row}=await resolve(store,env,owner,body,false,proof);
  if(segment===undefined){
    if(body.audio_hash||body.offset!==undefined||body.native)throw invalid();
    return manifest;
  }
  if(!segment||offset%archiveAudioChunk||body.native&&offset)throw invalid();
  if(body.audio_hash!==manifest.audio_hash)throw changed();
  const index=manifest.segments.findIndex(item=>item.segment===segment),entry=manifest.segments[index];
  if(!entry)throw missing();
  let bytes,total,mime;
  if(archive){
    const request=new Request(env.SITE_ORIGIN,{headers:{Range:'bytes='+offset+'-'+(offset+archiveAudioChunk-1)}});
    const response=await playArchiveAudio(request,env,archive,files[index]);
    if(response.status!==206)throw missing();
    mime=response.headers.get('Content-Type');
    total=Number(response.headers.get('Content-Range').split('/')[1]);
    bytes=Buffer.from(await response.arrayBuffer());
  }else{
    const seg=local[index];
    total=seg.bytes;
    if(offset>=total)throw missing();
    bytes=Buffer.from(await (await requireAudioStore(env)).slice(seg.audio_key,offset,Math.min(archiveAudioChunk,total-offset)));
    mime=row.audio_type||'application/octet-stream';
  }
  if(entry.bytes&&entry.bytes!==total||bytes.length!==Math.min(archiveAudioChunk,total-offset)||!bytes.length)throw missing();
  if(entry.sha256&&bytes.length===total&&digest(bytes)!==entry.sha256)throw changed();
  if(body.native&&total>bytes.length)throw fail(413,'AUDIO_CHUNKED','本段较长，请按块私密取齐后再交给可听音频的模型');
  // 下载期间撤销、删除、替换和重新放行都会令本次交付失效。
  const current=await resolve(store,env,owner,body,false,proof);
  if(current.manifest.audio_hash!==manifest.audio_hash)throw changed();
  return {kind,id,segment,offset,total,mime,sha256:entry.sha256,chunk_sha256:digest(bytes),audio_hash:manifest.audio_hash,
    next:offset+bytes.length<total?offset+bytes.length:null,base64:bytes.toString('base64')};
}

export async function recordingWork(db,request,env,grant) {
  const body=await bodyFor(request),owner=grant.userId;
  validate(body,env);
  const writing=body.action==='save'||body.action==='restore';
  if(writing)limitNoteWrites('recording-editions:'+owner,'notes');
  const operation=async (store,revision)=>{
    await active(store,grant);
    if(body.action==='list')return {data:await list(store,env,owner,body)};
    if(body.action==='audio')return {data:await audio(store,env,owner,body,revision)};
    const {row,source,manifest}=await resolve(store,env,owner,body);
    const state=await editionState(store,owner,source);
    if(body.action==='read')return {data:{kind:body.kind,id:body.id,title:row.title,status:row.status,
      ...await readEdition(store,owner,source,state,body)}};
    if(body.action==='history')return {data:await editionHistory(store,owner,source,state,body)};
    if(body.kind==='site'&&!['done','failed'].includes(row.status))throw changed();
    if(body.operation==='retranscribe'&&(!manifest.segments.length||manifest.partial||body.audio_hash!==manifest.audio_hash))throw changed();
    return writeEdition(store,grant,source,state,body);
  };
  const {data}=await (writing?mutate:consistentRead)(db,operation);
  await active(storeFor(db),grant);
  return Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
}
