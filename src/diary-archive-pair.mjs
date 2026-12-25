// 归档服务搬进 Drive 的普通日记录音，补上「站内录音 ↔ 归档目录」的配对和播放许可，日记页才有回听。
// 助理的 link_diary_audio、归档服务回执之后、它每小时来取待搬清单时，走的都是这里同一套核对：
// 目录只认网站在归档回执时记下的路径，由网站用只读身份从根目录一层层找；原声逐段比对网站收声时记下的大小和 SHA-256。
// 调用方传不进路径、文件编号或摘要。任何一项对不上就不写，留给人工。
import {digest,fail} from './security.mjs';
import {commit,consistentRead,isRevisionConflict,mutate,revision,storeFor} from './storage.mjs';
import {syncItem} from './recordings.mjs';
import {insertDiaryPair,pairingOn,unboundRecording,visibleRecordingFolders} from './recording-links.mjs';
import {audioConfigs,verifyArchivedDiary} from './drive-archive-audio.mjs';
import {driveId,inputRisks,recordingFolder,roots,sensitiveTypes,validDate,weekday} from '../shared/drive-archive.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {transferEnabled} from './mcp-transfer-tools.mjs';
import {beijingDay,shift} from './lib/time.mjs';
import {pairProbe} from './diary-pair-probe.mjs';

export const transferCheck=value=>{if(!value)throw fail(409,'DIARY_TRANSFER_CONFLICT','记录、原声或来源未通过核对，请重新读取，不要覆盖原件');};
export function ordinaryDiary(...parts){
  const value=parts.join('\n');
  if(sensitiveTypes(value).length||inputRisks(value).length||/课堂|录课|上课录音|敏感|\bhdys?_[a-f0-9]{64}|<!--/iu.test(value))
    throw fail(403,'DIARY_AUDIO_RESTRICTED','可能含课堂或敏感资料，请跳过，不要反复重试');
}

// 网站自己存的分段清单：段号连续、都已转完、键里带着收声时算的 SHA-256，大小合计等于整条。
export function diaryParts(row,segments,limit){
  transferCheck(segments.length>0&&segments.length<=limit&&segments.reduce((sum,s)=>sum+s.bytes,0)===row.audio_bytes);
  const {bundle}=syncItem(row,segments);
  const parts=segments.map((seg,index)=>{
    const sha256=seg.audio_key?.split(':')[2];
    transferCheck(seg.seq===index+1&&seg.status==='done'&&seg.bytes>0&&seg.bytes<=12*1024*1024&&
      /^[0-9a-f]{64}$/.test(sha256)&&seg.audio_key===row.id+':'+seg.seq+':'+sha256);
    ordinaryDiary(seg.transcript);
    return {seq:seg.seq,name:bundle.segments[index].filename,bytes:seg.bytes,sha256};
  });
  return {bundle,parts};
}

// 已经搬进 Drive、还没配对的日记录音。先把库里就能判断的都判断完，过了才值得去问 Drive。
export async function archivedDiary(store,row,env){
  transferCheck(pairingOn(env)&&row.mode==='diary'&&row.status==='done'&&row.deleted_at===null&&
    row.audio_store==='drive'&&row.drive_state==='done');
  const dir=row.drive_path,home=roots.haoduoyu+'/';
  // 归档服务用的目录名是「日期_标题_站内号后六位」。路径不合规矩、不是这条录音的，一律不碰。
  transferCheck(typeof dir==='string'&&dir.length<=300&&dir.startsWith(home+'01-语音速记/')&&
    recordingFolder(dir.slice(home.length))&&dir.endsWith('_'+row.id.slice(-6)));
  // 站内回执已经指向某个目录（撤下过、配对不完整、等验收）：不重配。
  transferCheck(await unboundRecording(store,row));
  const segments=await store.all('SELECT * FROM matrix_recording_segments WHERE recording_id=? ORDER BY seq',row.id);
  return {row,dir,parts:diaryParts(row,segments,22).parts,unlinked:true};
}

export async function pairSnapshot(store,env,owner,id,version){
  const row=await store.get(`SELECT * FROM matrix_recordings WHERE id=? AND user_id=? AND mode='diary'
    AND status='done' AND deleted_at IS NULL`,id,owner);
  transferCheck(row&&(version===undefined||row.version===version)&&validDate(row.business_day)&&row.transcript?.trim());
  ordinaryDiary(row.title,row.transcript,row.organized,row.drive_path);
  transferCheck(row.audio_store==='drive');
  const folder=(await visibleRecordingFolders(store,owner,[row],env)).get(row.id);
  if(folder){transferCheck(driveId.test(folder));return {row,folder};}
  return archivedDiary(store,row,env);
}

// 首次绑定的写入：归档行、双向回执和播放许可一起写。必须在 mutate/commit 的同一笔事务里调用。
export async function writeArchivedPair(store,now,found){
  // 这个目录、这条路径、这些文件，只要有一样已经登记在别的归档行上（包括撤下、隐藏的），就不是首次绑定。
  transferCheck(!await store.get(`SELECT 1 FROM matrix_drive_archive WHERE id=? OR drive_path=? OR
    EXISTS(SELECT 1 FROM json_each(audio_json) f WHERE json_extract(f.value,'$.id') IN (SELECT value FROM json_each(?))) LIMIT 1`,
    found.folder,now.dir,JSON.stringify(found.files.map(file=>file.id))));
  transferCheck(!await store.get("SELECT 1 FROM idempotency WHERE key=? AND actor IN ('drive-archive-withdrawal','recording-archive-folder')",found.folder));
  const audio=found.audio.map((file,i)=>({...file,state:'approved',approvedSha256:now.parts[i].sha256,playId:crypto.randomUUID()}));
  audio[0].reviewVersion=crypto.randomUUID();
  // 和归档同步工具同一种指纹（目录里认得的文件按名字排），以后它扫到这个目录不会当成新的重写。
  const sorted=[...found.files].sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true}));
  const fingerprint=digest(JSON.stringify([1,'haoduoyu',now.dir.slice(roots.haoduoyu.length+1),sorted.map(f=>[f.name,f.id,f.md5])]));
  const row=now.row;
  store.queue(`INSERT INTO matrix_drive_archive(id,kind,source,date,weekday,title,category,duration_ms,drive_path,audio_json,fingerprint)
    VALUES(?,'recording','haoduoyu',?,?,?,'01-语音速记',?,?,?,?)`,
    found.folder,row.business_day,weekday(row.business_day),row.title||'日记',row.duration_ms,now.dir,JSON.stringify(audio),fingerprint);
  await insertDiaryPair(store,row,found.folder,true);
}

/** 核对 Drive 上的普通归档目录，全过才写归档行、双向回执和播放许可。folder 是助理用来确认的目录编号，只比对，不拿去查找。 */
export async function pairArchivedDiary(db,env,owner,{id,version,folder,actor=null,onVerify,probe,once}){
  const snapshot=store=>pairSnapshot(store,env,owner,id,version);
  probe?.at('select');
  // 单次核验不复用失败的读集，也不重试提交。并发改动由同一个版本条件拦下。
  const expected=once?await revision(db):null;
  const before=once?await snapshot(storeFor(db)):await consistentRead(db,snapshot);
  once?.check(before);
  if(before.folder){transferCheck(folder===undefined||before.folder===folder);return {folder:before.folder,replayed:true};}
  onVerify?.();
  const found=await verifyArchivedDiary(env,before.dir,before.parts,undefined,probe,once?.scope);
  probe?.at('check');
  transferCheck(driveId.test(found.folder)&&(folder===undefined||found.folder===folder));
  probe?.at('write');
  const write=async store=>{
    const now=await snapshot(store);
    once?.check(now);
    if(now.folder){transferCheck(now.folder===found.folder);return {replayed:true};}
    transferCheck(now.row.version===before.row.version&&now.dir===before.dir&&JSON.stringify(now.parts)===JSON.stringify(before.parts));
    await writeArchivedPair(store,now,found);
    if(once)await once.finish(store);
    return {actor};
  };
  if(once){
    const store=storeFor(db);
    await write(store);
    try{await commit(db,expected,store);}
    catch(error){if(isRevisionConflict(error))throw fail(409,'PAIR_CONFLICT','核验期间有更新，已停止');throw error;}
    return {folder:found.folder,replayed:false};
  }
  const result=await mutate(db,write);
  return {folder:found.folder,replayed:Boolean(result.replayed)};
}

// 最近 30 天已归档、还没配上的日记录音，新的在前，每小时换一个起点：哪条一直接不上（比如命中敏感字样），也不会挡住别的。
async function unpairedDiaries(db,env,owner){
  const store=storeFor(db);
  const rows=await store.all(`SELECT id,user_id,mode,source,status,drive_state,audio_store,version,deleted_at FROM matrix_recordings
    WHERE user_id=? AND mode='diary' AND deleted_at IS NULL AND status='done' AND drive_state='done' AND audio_store='drive'
    AND business_day>=? ORDER BY business_day DESC,started_at DESC LIMIT 200`,owner,shift(beijingDay(Date.now()),-30));
  if(!rows.length)return {ids:[],start:0};
  const paired=await visibleRecordingFolders(store,owner,rows,env);
  const open=rows.filter(row=>!paired.has(row.id)).map(row=>row.id);
  const start=open.length?Math.floor(Date.now()/3600000)%open.length:0;
  return {ids:[...open.slice(start),...open.slice(0,start)],start};
}

/** 自动接回。归档服务刚回执的那一条马上试；它每小时来取待搬清单时，再从没配上的里试一条（上次没成的、以前落下的都靠这一步）。
 *  在回完归档服务的话以后才做。哪一步不成都只是这次没接上：不影响归档回执、转写和下一轮，也不留半截数据。
 *  一次请求最多去 Drive 核对一条；头一条在库里就判断出不合格的，再多看一条（免费规格一次请求只有 50 次查库）。 */
export async function autoPairArchived(db,env,route,method){
  try{
    if(!transferEnabled(env)||!pairingOn(env)||!audioConfigs(env).has('haoduoyu'))return null;
    const owner=dailyNotesOwner(env);
    const archived=method==='POST'&&/^\/recording-sync\/([0-9a-f-]{36})\/archived$/.exec(route);
    if(!archived&&!(method==='GET'&&route==='/recording-sync/pending'))return null;
    // 刚回执时 Drive 的目录清单可能还差一两秒才列得全。只在能放到回话以后做的时候等。
    if(archived&&env.aiDefer)await new Promise(resolve=>setTimeout(resolve,1500));
    const {ids,start}=archived?{ids:[archived[1]],start:0}:await unpairedDiaries(db,env,owner);
    let asked=false;
    for(const [index,id] of ids.slice(0,2).entries()){
      // 诊断：每试一条，把停在哪一步写进固定行（只有阶段和数字，见 diary-pair-probe.mjs）。写不成不影响下面的事。
      const probe=archived?pairProbe('receipt'):pairProbe('hourly',{open:ids.length,pick:(start+index)%ids.length});
      let paired;
      try{paired=await pairArchivedDiary(db,env,owner,{id,onVerify:()=>{asked=true;},probe});}
      // 归档回执每种录音都会来（长录音也走这里），库里就挡下的不写：不让它盖掉上一条日记真正停在 Drive 哪一步。
      catch(error){if(!archived||asked)await probe.save(db,error);if(asked)return null;continue;}
      if(!paired.replayed)await probe.save(db,'paired'); // 早就接上的（重发的回执）没有新情况，不写
      return {id,...paired};
    }
  }catch{/* 下一轮再试 */}
  return null;
}
