// 搬进 Drive 以后，回听还没接好的录音：网站这份临时原声先留着，照样能听；接好了再清。
// 「接好」要看两样：归档目录认得是这条录音，每一段都放行了，而且放行的 SHA-256 和网站收声时记下的一样。
// 留着的不许挡住新录音：总量有上限，临时库快满时先清它们（Drive 里已有核对过的原件），接好的先清，再从最早的清起。
import {storeFor} from './storage.mjs';
import {visibleRecordingFolders} from './recording-links.mjs';
import {audioStoreFor,cacheCeiling} from './recording-audio.mjs';
import {audioState} from './drive-archive.mjs';

export const HELD_BYTES=200*1024*1024;
const SWEEP=20;
// 只管手机和网页录的日记、长录音。桌面端的原声不经过这里，随手记不进 Drive。
export const holdable=row=>['app','web'].includes(row.source)&&['diary','long'].includes(row.mode);
const hashOf=key=>/^[^:]+:\d+:([a-f0-9]{64})$/.exec(key||'')?.[1];

/** 这几条里哪些的回听已经接好，返回编号。 */
async function replayable(store,owner,rows,env) {
  const folders=await visibleRecordingFolders(store,owner,rows.filter(row=>row.deleted_at===null),env),ready=new Set();
  if(!folders.size)return ready;
  const archives=await store.all('SELECT id,audio_json FROM matrix_drive_archive WHERE id IN (SELECT value FROM json_each(?))',
    JSON.stringify([...folders.values()]));
  const segments=await store.all('SELECT recording_id,audio_key FROM matrix_recording_segments WHERE recording_id IN (SELECT value FROM json_each(?))',
    JSON.stringify([...folders.keys()]));
  const files=new Map(archives.map(row=>[row.id,JSON.parse(row.audio_json)])),parts=Map.groupBy(segments,seg=>seg.recording_id);
  for(const [id,folder] of folders) {
    const own=parts.get(id)||[],approved=new Set((files.get(folder)||[]).filter(file=>audioState(file)==='approved').map(file=>file.approvedSha256));
    if(own.length&&own.every(seg=>approved.has(hashOf(seg.audio_key))))ready.add(id);
  }
  return ready;
}

/** 已归档、回听没接好，而网站这份原声一段不缺：返回 true，页面照没归档时那样放。 */
export async function playsHeld(db,env,owner,row,segments) {
  if(row.audio_store!=='drive'||row.deleted_at||!holdable(row)||!segments.length)return false;
  const audio=audioStoreFor(env);
  if(!audio)return false;
  const inventory=await audio.inventory(row.id);
  if(!segments.every(({audio_key,bytes})=>{
    const one=inventory.get(audio_key);
    return one&&one.size===bytes&&one.first===0&&one.last===one.n-1;
  }))return false;
  return !(await replayable(storeFor(db),owner,[row],env)).has(row.id);
}

// 留着的有哪些，按该清的先后排：回听接好的、删掉的，剩下的从最早录的起。
async function heldAudio(db,env,owner,audio) {
  const sizes=new Map((await audio.owners()).map(row=>[row.id,row.bytes]));
  if(!sizes.size)return [];
  const store=storeFor(db);
  const rows=(await store.all(`SELECT id,user_id,mode,source,status,drive_state,audio_store,version,deleted_at,started_at FROM matrix_recordings
    WHERE user_id=? AND audio_store='drive' AND drive_state='done' AND id IN (SELECT value FROM json_each(?))`,owner,JSON.stringify([...sizes.keys()]))).filter(holdable);
  if(!rows.length)return [];
  const ready=await replayable(store,owner,rows,env),rank=row=>ready.has(row.id)?0:row.deleted_at===null?2:1;
  return rows.sort((a,b)=>rank(a)-rank(b)||a.started_at-b.started_at).map(row=>({id:row.id,bytes:sizes.get(row.id),ready:ready.has(row.id)}));
}

/** 归档服务每小时来一次：接好的清掉，还没接好的留着；留得太多，从最早的清起。哪一步不成下次再来。 */
export async function sweepHeld(db,env,owner) {
  try {
    const audio=audioStoreFor(env);
    if(!audio)return;
    const held=await heldAudio(db,env,owner,audio);
    let total=held.reduce((sum,one)=>sum+one.bytes,0);
    for(const one of held.slice(0,SWEEP)) {
      if(!one.ready&&total<=HELD_BYTES)break;
      await audio.removePrefix(one.id+':');
      total-=one.bytes;
    }
  } catch {/* 下一轮再清 */}
}

/** 临时库还放不放得下 need 字节。放不下就先清留着的，再不够才算真满。 */
export async function hasRoom(db,env,owner,audio,need) {
  let over=await audio.bytesUsed()+need-cacheCeiling(env);
  if(over<=0)return true;
  try {
    const held=await heldAudio(db,env,owner,audio);
    // 全清了也放不下，就一条都不动。
    if(held.reduce((sum,one)=>sum+one.bytes,0)<over)return false;
    for(const one of held) {
      await audio.removePrefix(one.id+':');
      over-=one.bytes;
      if(over<=0)return true;
    }
  } catch {/* 清不动，照旧说满了 */}
  return false;
}
