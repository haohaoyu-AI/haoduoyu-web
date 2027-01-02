import {measure} from './read-meter.mjs';
import {editionIds,linkNoteEdition,recordingSource,websiteEdition} from './recording-editions.mjs';
import {QUEUED,queuedLong,completeLong} from './long-transcription.mjs';
import {museGrant} from './muse.mjs';
import {diaryOwner,loginRequired} from './site-login.mjs';
// 录音库。开关 RECORDING_LIBRARY=1 才挂上这些接口（/recordings/enabled 除外）。
// 音频不进这张表，走 recording-audio 那一层。随手记若已经带了转写，这里不再转第二次。
import {NO_SPEECH,RECORDING_PART_BYTES,SILENCE_RMS} from '../shared/recording-level.mjs';
import {NOTE_ENTRY_LIMITS,noteEntryInput} from './note-entry-validation.mjs';
import {diaryInput,handleDiaryInput} from './diary-inputs.mjs';
import {createHash} from 'node:crypto';
import {LECTURE_MS,LECTURE_FILES,FREE_WAIT,lectureCapable,lectureJoin,lectureColumns,fileLimit,
  checkLectureFiles,transcribeLecture,organizeLecture,LECTURE_TRANSCRIBE_RETRY,LECTURE_SUMMARY_RETRY} from './native-lecture.mjs';
import {limitNoteWrites,noteEditor,noteDraftScope} from './public-note-access.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {recognizeGoogleAudio} from './speech-transcribe.mjs';
import {countTranscribed,speechWords} from './speech-extras.mjs';
import {audioFiles,cleanRecordingTranscript,stockOutro,transcribeAudio} from './ai-transcribe.mjs';
import {askOpenAi,runReviewAi} from './review-ai.mjs';
import {bodyFor,fail} from './security.mjs';
import {consistentRead,mutate,storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';
import {ensureRecordingSchema} from './recording-schema.mjs';
import {confirmRecording,markRecording,mayBeArchived,pairingOn,preventRecordingReplay,visibleRecordingFolders} from './recording-links.mjs';
import {audioStoreFor,requireAudioStore} from './recording-audio.mjs';
import {hasRoom,holdable,playsHeld,sweepHeld} from './recording-held.mjs';
import {ORGANIZE_SYSTEM,organizedMarkdown,parseOrganized,stampTranscript} from './recording-organize.mjs';
import {autoOrganizeOn,handleOrganize,organizeJobId,organizeView,serverOrganizeQueue,serverOrganizeState,serverOrganizeStep} from './recording-organizer.mjs';
import {recordingVoiceSummary} from './diary-voice.mjs';
import {originalTextHash} from './text-replace.mjs';
import {handleRecordingLabels,markImportedRecording,recordingLabelsId} from './recording-labels.mjs';
import {handleLabelSuggestions} from './recording-tag-suggestions.mjs';
import {handleRecordingIndex} from './recording-index.mjs';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const DAY_MS=86_400_000,KEEP_MS=30*DAY_MS,NOTE_AUDIO_MS=7*DAY_MS,RETRY_GAP_MS=10*60*1000,SEGMENT_MS=5*60*1000,MAX_SEGMENT=12*1024*1024;
// 日记、长录音一次能录满一节课（2026-12-16 点一下就录）：3 小时。随手记仍是一段、最长 10 分钟。
const LIMITS={note:10*60*1000,diary:180*60*1000,long:180*60*1000};
const SAVE_NOTE='点「存进碎碎念」后保存', SPARSE='可能没录到说话', PARTIAL='可能没转全', READY='等待整理';
const MODES=new Set(['note','diary','long']),SOURCES=new Set(['web','app','desktop']);
const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
// 日记收过尾（/finish、重试、确认）时还有段在转：整条记成「正在转文字」，文字栏一定不留空值（一个字都没有就存空串）。
// 「正在转文字」加文字栏非空值，就是「手机已经把各段交完」的记号：之后各段都有了结果，网站自己合稿收尾，不再等手机回来。
// 没收过尾的日记在「正在转文字」时文字栏一律是空值，两种不会混。
const closingDiary=row=>row.mode==='diary'&&row.status==='transcribing'&&row.transcript!=null;
// 日记的「失败」只有收尾才会写。各段后来都转好了、整条却还是「失败」（补转写好了分段，没来得及写整条）：合稿里缺着那一段。
// 等本人确认的三种（没录到说话、可能没转全、没听到说话）不算，那是要人拿主意的。
const unmergedDiary=(row,segments)=>row.mode==='diary'&&row.status==='failed'&&![SPARSE,PARTIAL,NO_SPEECH].includes(row.error)&&
  segments.length>0&&segments.every(seg=>seg.status==='done');
const settling=seg=>['recording','transcribing'].includes(seg.status);
const systemWrite=(db,apply)=>mutate(db,async store=>{await apply(store);return {actor:null,response:null};});
// 计数仍走公开笔记的同一套限额。错误码和文案在这里改，不改被钉住的那个文件。
export function limitRecordingWrites(owner,time) {
  try {limitNoteWrites(owner,'recordings',time);}
  catch(error) {
    if(error.status!==429)throw error;
    error.code='RECORDINGS_RATE_LIMIT';
    error.message='转写过于频繁，请稍后再试';
    throw error;
  }
}
const shiftDay=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*DAY_MS).toISOString().slice(0,10);
const WEEK=['周日','周一','周二','周三','周四','周五','周六'];
export function monthDay(day) {
  const match=/^\d{4}-(\d{2})-(\d{2})$/.exec(day||'');
  return match?Number(match[1])+'月'+Number(match[2])+'日':day||'';
}
export function dayGroupLabel(day,today) {
  const week=WEEK[new Date(day+'T00:00:00Z').getUTCDay()]||'';
  const md=monthDay(day);
  if(day===today)return '今天 · '+md+' '+week;
  if(day===shiftDay(today,-1))return '昨天 · '+md+' '+week;
  return md+' '+week;
}
export function recordingStatusLabel(row,segmentCount=0) {
  if(row.deleted_at)return '在最近删除里，30 天内能找回';
  if(row.status==='recording')return '正在录';
  if(row.status==='organizing')return '正在整理';
  if(row.status==='transcribing')return row.error===QUEUED?QUEUED:'正在转文字';
  if(row.status==='failed'&&[FREE_WAIT,LECTURE_TRANSCRIBE_RETRY,LECTURE_SUMMARY_RETRY].includes(row.error))return row.error;
  if(row.status==='failed'&&[NO_SPEECH,SPARSE,PARTIAL,SAVE_NOTE].includes(row.error))return row.error;
  if(row.status==='failed')return row.audio_bytes>0||row.audio_store==='buffer'||row.audio_store==='drive'?'没转成文字，音频已存好':'还没传上去';
  if(row.mode==='note'&&row.status==='done')return row.note_entry_id?'已存进碎碎念':'已转成文字';
  if(row.mode==='diary'&&row.status==='done'){
    const day=monthDay(row.business_day);
    return '已存好，之后整理进 '+day+' 日记';
  }
  if(row.mode==='long'&&(row.status==='transcribing'||row.status==='recording'))return '正在转文字';
  if(row.mode==='long'&&row.status==='done')return row.organized===null&&row.source!=='desktop'?'已转成文字':'AI 整理好了';
  return row.status==='done'?'已完成':'';
}
function text(value,max,empty) {
  if(value==null||value==='')return empty?null:null;
  if(typeof value!=='string'||!value.isWellFormed()||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)||[...value.trim()].length>max)
    throw fail(400,'VALIDATION_ERROR','文字太长或含有无法保存的符号');
  return value.trim();
}
function keysOf(input,allowed) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!allowed.includes(key)))
    throw fail(400,'VALIDATION_ERROR','请求里有不能识别的字段');
}
function drivePathOf(path) {
  if(typeof path!=='string'||path.length<1||path.length>300||/[\u0000-\u001f]/.test(path)||path.includes('..'))
    throw fail(400,'VALIDATION_ERROR','Drive 路径无效');
  return path;
}
const clipText=(value,max)=>[...value].length>max?[...value].slice(0,max).join(''):value;
// 桌面端的 AI 整理是 Markdown：第一行是标题，下面按段落写（长的每 8 分钟一份，接在一起）。
// 录音库网页显示「一句话 · 要点」，这里拆成同样的字段；原文整份放在 markdown 里，复制和归档用它。
export function desktopOrganized(markdown,title) {
  if(!markdown)return null;
  const blocks=markdown.split(/\n[ \t]*\n/).map(block=>block.split('\n').map(line=>line.replace(/\*\*|__/g,'').replace(/^[#>*\-\s]+|[*\s]+$/g,'')).filter(Boolean).join(' ')).filter(Boolean);
  const heading=clipText(blocks[0]||'',40);
  const paragraphs=blocks.slice(1);
  return {
    title:title||heading,
    one_line:clipText(paragraphs[0]||heading,120),
    points:paragraphs.slice(1,13).map(item=>clipText(item,200)),
    outline:[],quotes:[],
    markdown,
  };
}
function markdownOf(organized) {
  return typeof organized?.markdown==='string'?organized.markdown:organizedMarkdown(organized);
}
// 桌面端自己转写、整理，四件套写进 Drive 以后才来报。带了 drive_path 就直接记成已归档：
// 不进待搬列表，不碰临时音频，也不再花钥匙的钱。不带这几个字段时，桌面端仍可以走分段上传那一套。
function desktopReport(input,source) {
  const extra=input.organize_md!=null||input.drive_path!=null;
  if(source!=='desktop') {
    if(extra)throw fail(400,'VALIDATION_ERROR','只有桌面端能报已经存进 Drive 的录音');
    return null;
  }
  if(!extra&&(input.mode==='note'||input.transcript==null||input.transcript===''))return null;
  const transcript=text(input.transcript,200000,true);
  if(!transcript)throw fail(400,'VALIDATION_ERROR','桌面端要带上转写全文');
  const drivePath=drivePathOf(input.drive_path);
  const markdown=input.organize_md==null?null:text(input.organize_md,60000,true);
  return {transcript,drivePath,markdown};
}
async function editor(db,request,env,origin,write) {
  const owner=dailyNotesOwner(env);
  const actor=await noteEditor(storeFor(db),request,owner,env,'recordings',origin,{write});
  if(!actor) {
    const credentials=request.headers.has('authorization')||/(?:^|;\s*)matrix_session=/.test(request.headers.get('cookie')||'');
    throw credentials?fail(403,'FORBIDDEN','录音库只给网站主人用'):fail(401,'UNAUTHORIZED','请先登录');
  }
  if(!write&&actor.kind==='public'&&env.LOGIN_REQUIRED!=='1')throw fail(401,'UNAUTHORIZED','请先登录');
  return {owner,actor};
}
export async function recordingFlag(db,request,env,origin) {
  const flag={enabled:env.RECORDING_LIBRARY==='1'};
  // 只有本次登录和建站记录、三项归属一致时，才显示日记。
  if(flag.enabled&&env.LOGIN_REQUIRED==='1'&&env.DIARY_PAGE==='1'&&env.verifiedDiaryScope)
    Object.assign(flag,{diaryPage:true,diaryScope:env.verifiedDiaryScope,diaryArchive:env.DRIVE_ARCHIVE_PRIVATE_READ==='1'&&
      typeof env.DRIVE_ARCHIVE_SYNC_TOKEN==='string'&&env.DRIVE_ARCHIVE_SYNC_TOKEN.length>=32});
  // 历史录音开关默认关；仅在总闸、录音库、私有归档读取与历史录音开关全开且主人归属核实时才下发。
  if(flag.enabled&&env.LOGIN_REQUIRED==='1'&&env.HISTORY_RECORDINGS==='1'&&env.DRIVE_ARCHIVE_PRIVATE_READ==='1'&&
    typeof env.DRIVE_ARCHIVE_SYNC_TOKEN==='string'&&env.DRIVE_ARCHIVE_SYNC_TOKEN.length>=32&&env.verifiedDiaryScope)
    flag.historyRecordings=true;
  // 打开了「长录音录完自动整理」才多这一项，网页看到才去问有没有要整理的。
  if(flag.enabled&&await autoOrganizeOn(db,request,env,env.verifiedLoginUserId).catch(()=>false))flag.auto_organize=true;
  if(request.headers.get('x-recording-client')==='android-v1') {
    if(!lectureCapable(env))return json({...flag,lecture:null});
    const {owner,actor}=await editor(db,request,env,origin,false);
    flag.lecture={max_ms:LECTURE_MS,max_files:LECTURE_FILES,scope:noteDraftScope(owner),public:actor.kind==='public'};
    if(loginRequired(env)&&env.verifiedLoginUserId===owner&&!museGrant(request))flag.lecture.caption_draft=true;
  }
  return json(flag);
}
async function segmentsOf(db,id) {
  return (await db.prepare('SELECT seq,start_ms,duration_ms,audio_key,bytes,status,transcript,model,attempts,error,updated_at FROM matrix_recording_segments WHERE recording_id=? ORDER BY seq').bind(id).all()).results;
}
const appLecture=row=>row.source==='app'&&row.mode==='long';
const protectedDelete=row=>row.deleted_at&&(mayBeArchived(row)||appLecture(row));
function view(row,segments,detail,folders) {
  if(protectedDelete(row))return {
    id:row.id,mode:row.mode,source:row.source,business_day:row.business_day,started_at:row.started_at,
    deleted_at:row.deleted_at,version:row.version,status:row.status,status_label:recordingStatusLabel(row,0),
  };
  // 旧网页会把 done 且没有关联编号的随手记自动写入。只向它展示待确认态。
  if(row.mode==='note'&&row.status==='done'&&!row.note_entry_id&&row.transcript)row={...row,status:'failed',error:SAVE_NOTE};
  let organized=null;
  if(detail&&row.organized) {try {organized=JSON.parse(row.organized);} catch {organized=null;}}
  const item={
    id:row.id,mode:row.mode,source:row.source,title:row.title||'',started_at:row.started_at,duration_ms:row.duration_ms||0,
    business_day:row.business_day,day_basis:row.day_basis,status:row.status,error:row.error||'',attempts:row.attempts||0,
    confirmation:row.error===SAVE_NOTE?'save-note':row.error===SPARSE?'content':row.error===PARTIAL?'partial':null,
    note_entry_id:row.note_entry_id||null,audio_store:row.audio_store||'none',audio_type:row.audio_type||null,
    audio_bytes:row.audio_bytes||0,drive_state:row.drive_state||'none',drive_path:row.drive_path||null,
    version:row.version,created_at:row.created_at,updated_at:row.updated_at,deleted_at:row.deleted_at,
    status_label:recordingStatusLabel(row,segments.length),segment_count:segments.length,
    preview:String(row.transcript||'').replace(/\s+/g,' ').slice(0,80),
  };
  if(folders?.has(row.id))item.archive_id=folders.get(row.id);
  if(!detail)return item;
  return {...item,transcript:row.transcript||'',organized,markdown:markdownOf(organized),
    segments:segments.map(seg=>({seq:seg.seq,start_ms:seg.start_ms||0,duration_ms:seg.duration_ms||0,status:seg.status,transcript:seg.transcript||'',error:seg.error||''}))};
}
// 给已归档的录音附上归档目录编号。原生录课按 drive_path 验收，不需要它，也不为它多查。
async function recordingFolders(db,request,owner,rows,env) {
  if(request.headers.get('x-recording-client')==='android-v1')return;
  // 归档这一查失败时只是少一个编号，站内内容照样给，已提交的改名或找回也不报成失败。
  try{return await visibleRecordingFolders(storeFor(db),owner,rows,env);}
  catch{return undefined;}
}
// Android 5.3.6 的上传器只接受 done/failed 才能停止补传。done 只表示网站接收完原声，
// 列表和普通详情仍显示后台转写，未获得 Drive 回执前不改变归档状态。
function uploadReceipt(request,item) {
  if(request?.headers.get('x-recording-client')==='android-v1'&&item.status==='transcribing'&&item.error===QUEUED)
    return {...item,status:'done',transcription_status:'transcribing',error:''};
  return item;
}
async function linkedDetail(db,request,owner,env,{row,segments}) {
  const item=view(row,segments,true,await recordingFolders(db,request,owner,[row],env));
  // 只读详情复用已取出的收尾回执、长度和摘要。分段行数本身不能证明已经传完。
  if(request.method==='GET'&&!row.deleted_at&&item.segments) {
    item.audio_complete=row.lecture?row.final_count!=null:
      closingDiary(row)||['done','organizing','failed'].includes(row.status)||row.status==='transcribing'&&row.error===QUEUED;
    if(row.lecture)item.final_count=row.final_count;
    for(const [i,seg] of segments.entries()) {
      item.segments[i].bytes=seg.bytes;
      if(hashedKey(seg))item.segments[i].sha256=seg.audio_key.split(':')[2];
    }
  }
  // 归档了、回听还没接好，网站这份原声还在：照没归档时那样回，页面就从网站放。查不成按已归档回。
  if(request.headers.get('x-recording-client')!=='android-v1'&&await playsHeld(db,env,owner,row,segments).catch(()=>false)){
    item.audio_store='buffer';
    delete item.archive_id;
  }
  // 日记录音整理好的小标题和要点（按现在的原文对上的才带）。这一查失败也只是少了整理版，原文照给。
  if(loginRequired(env)&&row.lecture&&appLecture(row)&&!row.deleted_at&&!row.transcript&&row.status!=='done'&&
    request.headers.get('x-recording-client')!=='android-v1') {
    const preview=await db.prepare(`SELECT p.draft FROM matrix_lecture_previews p
      JOIN matrix_recordings r ON r.id=p.recording_id WHERE r.id=? AND r.user_id=? AND r.deleted_at IS NULL
      AND r.transcript IS NULL AND r.status!='done'`).bind(row.id,owner).first();
    if(preview)item.caption_draft=preview.draft;
  }
  const voice=await recordingVoiceSummary(db,row).catch(()=>null);
  // 能不能「AI 整理」、上次做到哪。没读到就是少一个按钮。
  const organize=await organizeView(db,request,env,owner,row).catch(()=>null);
  if(organize)item.organize=organize;
  if(row.status==='done'&&!row.deleted_at&&typeof row.transcript==='string'&&row.business_day)
    item.content_hash=originalTextHash('recording',row.id,row.business_day,row.transcript);
  if(env.verifiedLoginUserId===owner&&!row.deleted_at&&['done','failed'].includes(row.status)){
    Object.assign(item,await websiteEdition(storeFor(db),owner,recordingSource('site',row,voice)));
  }
  return json(uploadReceipt(request,voice?{...item,voice_summary:voice}:item));
}
async function load(db,owner,id,seq) {
  const [recording,segments]=await db.batch([
    db.prepare('SELECT r.*,'+lectureColumns+' FROM matrix_recordings r'+lectureJoin+'WHERE r.id=? AND r.user_id=?').bind(id,owner),
    db.prepare('SELECT seq,start_ms,duration_ms,audio_key,bytes,status,transcript,model,attempts,error,updated_at FROM matrix_recording_segments WHERE recording_id=?'+(seq===undefined?' ORDER BY seq':' AND seq=?')).bind(...(seq===undefined?[id]:[id,seq])),
  ]);
  const row=recording.results[0];
  if(!row)throw fail(404,'NOT_FOUND','没有这条录音');
  return {row,segments:segments.results};
}
function dayChoice(startedAt,businessDay,basis) {
  const recorded=beijingDay(startedAt),previous=shiftDay(recorded,-1);
  const day=businessDay||(basis==='manual'?previous:recorded);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||day!==recorded&&day!==previous)
    throw fail(400,'VALIDATION_ERROR','只能记在开录那天，或前一天');
  const resolved=day===previous?'manual':'recording';
  if(basis&&basis!==resolved)throw fail(400,'VALIDATION_ERROR','只能记在开录那天，或前一天');
  return {day,basis:resolved};
}
async function readBytes(request,limit) {
  const length=request.headers.get('content-length');
  if(length!==null&&/^\d+$/.test(length)) {
    if(Number(length)>limit)throw fail(413,'AUDIO_TOO_LARGE','这一段录音太大');
    const body=new Uint8Array(await request.arrayBuffer());
    if(!body.length||body.length!==Number(length))throw fail(400,'EMPTY_AUDIO','录音内容不完整');
    return body;
  }
  const reader=request.body?.getReader?.();
  if(!reader)throw fail(400,'EMPTY_AUDIO','未收到录音内容');
  const chunks=[];let total=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>limit){await reader.cancel().catch(()=>{});throw fail(413,'AUDIO_TOO_LARGE','这一段录音太大');}
      if(value.byteLength)chunks.push(value);
    }
  } finally {reader.releaseLock?.();}
  if(!total)throw fail(400,'EMPTY_AUDIO','未收到录音内容');
  const out=new Uint8Array(total);let offset=0;
  for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.byteLength;}
  return out;
}
function audioType(request) {
  const type=(request.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  if(!Object.hasOwn(audioFiles,type))throw fail(415,'UNSUPPORTED_AUDIO_TYPE','不支持这种录音格式');
  return type;
}
async function writeRow(db,request,env,origin,apply) {
  return (await mutate(db,async store=>{
    const {actor}=await editor(db,request,env,origin,true);
    await apply(store,actor);
    return {actor,response:null};
  })).response;
}
// 登录和写入权限在请求进来时已核过，投递前又查过同一会话。只让服务器收尾这次已完成的整理，
// 退出后不再拿旧 Cookie 发起网页写入。录音归属、原文、删除状态等仍由对应保存语句检查。
function saveOrganized(db,request,env,origin,owner,apply) {
  if(env.aiLoginSession?.userId===owner)return systemWrite(db,apply);
  return writeRow(db,request,env,origin,apply);
}
function refreshAudioBytes(store,id,owner,now,extraSql,extraArgs) {
  store.queue('UPDATE matrix_recordings SET audio_bytes=(SELECT coalesce(sum(bytes),0) FROM matrix_recording_segments WHERE recording_id=?),updated_at=?'+extraSql+' WHERE id=? AND user_id=?',
    id,now,...extraArgs,id,owner);
  store.expectChange();
}
function segmentTiming(request,row,seq) {
  const start=Number(request.headers.get('x-segment-start-ms'));
  const duration=Number(request.headers.get('x-segment-duration-ms'));
  const startMs=Number.isSafeInteger(start)&&start>=0?start:(seq-1)*SEGMENT_MS;
  const durationMs=Number.isSafeInteger(duration)&&duration>0?duration:SEGMENT_MS;
  if(row.lecture&&(!request.headers.has('x-segment-start-ms')||!Number.isSafeInteger(start)||start<0||
    !Number.isSafeInteger(duration)||duration<1||duration>SEGMENT_MS))
    throw fail(400,'VALIDATION_ERROR','录音时长无效');
  if(startMs+durationMs>(row.lecture?LECTURE_MS:LIMITS[row.mode]))throw fail(400,'TOO_LONG','这段录音超过了这个模式的时长');
  return {startMs,durationMs};
}
async function checkLectureUpload(db,request,row,id,seq,seg,type) {
  if(!row.lecture)return;
  if(type!=='audio/mp4')throw fail(415,'UNSUPPORTED_AUDIO_TYPE','请上传手机原声');
  const {startMs,durationMs}=segmentTiming(request,row,seq);
  if(seg) {
    if(seg.start_ms!==startMs||seg.duration_ms!==durationMs)throw fail(409,'SEGMENT_CONFLICT','录音时间和原声不一致');
    return;
  }
  if(row.final_count!=null)throw fail(409,'RECORDING_CLOSED','录音已经结束');
  const prev=seq===1?null:await db.prepare('SELECT start_ms,duration_ms,status FROM matrix_recording_segments WHERE recording_id=? AND seq=?').bind(id,seq-1).first();
  if(seq===1?startMs!==0:!prev||prev.status==='recording'||startMs!==prev.start_ms+prev.duration_ms)
    throw fail(409,'AUDIO_INCOMPLETE','请按录音时间上传');
}
async function stagePart(db,request,env,owner,id,seq,index) {
  const hash=request.headers.get('x-audio-sha256')||'',size=Number(request.headers.get('x-audio-bytes')),type=audioType(request);
  if(seq<1||seq>LECTURE_FILES||!Number.isInteger(size)||size<1||size>MAX_SEGMENT||!/^[0-9a-f]{64}$/.test(hash)||
      index<0||index>=Math.ceil(size/RECORDING_PART_BYTES))throw fail(400,'VALIDATION_ERROR','原声分块无效');
  const row=await db.prepare(`SELECT ${lectureColumns},r.mode,r.status,r.note_entry_id,r.audio_store,r.deleted_at,
    s.audio_key,s.bytes,s.status AS segment_status,s.start_ms,s.duration_ms FROM matrix_recordings r ${lectureJoin}
    LEFT JOIN matrix_recording_segments s ON s.recording_id=r.id AND s.seq=? WHERE r.id=? AND r.user_id=?`).bind(seq,id,owner).first();
  if(!row||row.deleted_at)throw fail(404,'NOT_FOUND','没有这条录音');
  const key=id+':'+seq+':'+hash, audio=await requireAudioStore(env);
  const find=db.prepare('SELECT audio_key,bytes,status,start_ms,duration_ms FROM matrix_recording_segments WHERE recording_id=? AND seq=?').bind(id,seq);
  let seg=row.audio_key?{audio_key:row.audio_key,bytes:row.bytes,status:row.segment_status,start_ms:row.start_ms,duration_ms:row.duration_ms}:null;
  if(seq>fileLimit(row))throw fail(400,'VALIDATION_ERROR','录音序号无效');
  await checkLectureUpload(db,request,row,id,seq,seg,type);
  if(!seg) {
    if(index!==0||row.audio_store==='drive'||row.status==='organizing'||row.status==='done'&&!(row.mode==='note'&&row.note_entry_id&&seq===1))throw fail(409,'RECORDING_CLOSED','请从第一块开始补传');
    const {startMs,durationMs}=segmentTiming(request,row,seq);
    if(row.mode==='long'&&!await hasRoom(db,env,owner,audio,size))throw fail(409,'AUDIO_CACHE_FULL','临时音频已经快满了');
    seg=await db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,attempts,updated_at)
      VALUES(?,?,?,?,?,?,'recording',0,?) ON CONFLICT(recording_id,seq) DO NOTHING RETURNING *`)
      .bind(id,seq,startMs,durationMs,key,size,Date.now()).first()||await find.first();
  }
  if(seg.audio_key!==key||seg.bytes!==size)throw fail(409,'SEGMENT_CONFLICT','同一分段已经保存了另一份音频');
  if(seg.status==='recording') {
    const bytes=await readBytes(request,RECORDING_PART_BYTES);
    if(bytes.length!==Math.min(RECORDING_PART_BYTES,size-index*RECORDING_PART_BYTES))throw fail(400,'INVALID_AUDIO_PART','原声分块不完整');
    await audio.putPart(key,index,bytes);
    if(index===Math.ceil(size/RECORDING_PART_BYTES)-1) {
      await db.prepare(`UPDATE matrix_recordings SET audio_store='buffer',audio_type=?,duration_ms=max(coalesce(duration_ms,0),?),
        audio_bytes=(SELECT sum(bytes) FROM matrix_recording_segments WHERE recording_id=?),updated_at=?,
        status=CASE WHEN mode<>'note' AND status='recording' THEN 'transcribing' ELSE status END WHERE id=? AND user_id=? AND deleted_at IS NULL`)
        .bind(type,seg.start_ms+seg.duration_ms,id,Date.now(),id,owner).run();
    }
  }
  return json({stored:true});
}
async function putSegment(db,request,env,origin,owner,row,seq,existing) {
  if(!Number.isInteger(seq)||seq<1||seq>fileLimit(row))throw fail(400,'VALIDATION_ERROR','分段序号无效');
  if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
  const type=audioType(request);
  await checkLectureUpload(db,request,row,row.id,seq,existing,type);
  const staged=request.headers.get('x-audio-staged')==='1';
  if(staged&&!existing)throw fail(409,'AUDIO_INCOMPLETE','原声分块还没传齐');
  const bytes=await readBytes(request,MAX_SEGMENT);
  const {startMs,durationMs}=segmentTiming(request,row,seq);
  const activity=row.mode==='diary'&&durationMs<=55000?diaryActivity(request,durationMs):null;
  const level=request.headers.get('x-segment-max-rms');
  const rms=Number(level);
  if(level!==null&&(!level.trim()||!Number.isFinite(rms)||rms<0||rms>1))throw fail(400,'VALIDATION_ERROR','分段音量无效');
  const audio=await requireAudioStore(env);
  const key=staged&&!row.lecture?existing.audio_key:row.id+':'+seq+':'+createHash('sha256').update(bytes).digest('hex');
  const select=db.prepare('SELECT * FROM matrix_recording_segments WHERE recording_id=? AND seq=?').bind(row.id,seq);
  let seg=existing;
  if(!seg) {
    if(row.audio_store==='drive'||row.status==='organizing'||row.status==='done'&&!(row.mode==='note'&&row.note_entry_id&&seq===1))throw fail(409,'RECORDING_CLOSED','这条录音已经归档');
    if(row.mode==='long'&&!await hasRoom(db,env,owner,audio,bytes.length))
      throw fail(409,'AUDIO_CACHE_FULL','临时音频已经快满了，先等旧录音搬走再录长的');
    seg=await db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,attempts,updated_at)
      VALUES(?,?,?,?,?,?,'recording',0,?) ON CONFLICT(recording_id,seq) DO NOTHING RETURNING *`).bind(row.id,seq,startMs,durationMs,key,bytes.length,Date.now()).first()||await select.first();
  }
  if(seg.audio_key!==key) {
    // 老分段的键没有摘要。仍然不能用另一个文件覆盖它的判定。
    const old=seg.audio_key===row.id+':'+seq?await audio.get(seg.audio_key):null;
    if(!old||!Buffer.from(old).equals(bytes))throw fail(409,'SEGMENT_CONFLICT','同一分段已经保存了另一份音频');
  }
  // 转写请求半路退出，这段会一直停在「正在识别」。同一段再传上来时已经超时，就收回：
  // 原生课堂留给手机免费重试；网页日记、长录音、随手记在下面接着重转，不用等谁去读录音列表。
  // 已被列表收回成「失败」的也一样：手机只有没拿到回执才会再传同一段。最多转三次。
  const stale=seg.status==='transcribing'&&seg.updated_at<Date.now()-RETRY_GAP_MS,redo=!row.lecture&&(stale||seg.status==='failed');
  if(stale) {
    // The verified upload survived even if the model call was interrupted.
    await db.prepare(`UPDATE matrix_recording_segments SET status='failed',error=?,updated_at=?
      WHERE recording_id=? AND seq=? AND status='transcribing' AND updated_at=?`)
      .bind(row.lecture?FREE_WAIT:'转写没有完成',Date.now(),row.id,seq,seg.updated_at).run();
  }
  if(row.lecture&&seg.bytes!==bytes.length)throw fail(409,'SEGMENT_CONFLICT','录音长度不一致');
  if(seg.status==='recording') {
    if(staged) {
      if(bytes.length!==seg.bytes||!await audio.partsMatch(key,bytes))throw fail(409,'AUDIO_INCOMPLETE','原声分块还没传齐');
    } else {
      await audio.put(key,bytes);
      await writeRow(db,request,env,origin,store=>{
        refreshAudioBytes(store,row.id,owner,Date.now(),",status=CASE WHEN mode<>'note' AND status='recording' THEN 'transcribing' ELSE status END,audio_store='buffer',audio_type=?,duration_ms=max(coalesce(duration_ms,0),?)",
          [type,startMs+durationMs]);
      });
    }
    const claim=await claimSegment(db,row.id,seq,{initial:true});
    if(claim) {
      seg.claimedAttempts=claim;
      const settled=await settleSegment(db,env,owner,row,seg,bytes,type,{
        activity,googleEmpty:request.headers.get('x-segment-speech-result')==='empty',silent:level!==null&&rms<SILENCE_RMS,
      });
      if(!settled)return load(db,owner,row.id);
      if(staged&&row.mode!=='note')return {row,segments:[{...seg,...settled}]};
    }
  }
  if(redo&&!await retranscribe(db,env,owner,row,seg,type,{
    activity,googleEmpty:request.headers.get('x-segment-speech-result')==='empty',silent:level!==null&&rms<SILENCE_RMS,
  }))return load(db,owner,row.id);
  const saved=await load(db,owner,row.id);
  if(saved.segments.some(item=>item.seq===seq&&['recording','transcribing'].includes(item.status)))
    throw fail(409,'SEGMENT_BUSY','这一段正在识别');
  // 旧版日记上传的是整条。新版明确标记分段，等 /finish 才进入日记。
  const needsFinish=row.mode==='long'||row.mode==='diary'&&(staged||request.headers.get('x-recording-continues')==='1');
  if(saved.row.status==='done'||needsFinish||saved.row.error===SAVE_NOTE)return saved;
  return summarizeSegments(db,request,env,origin,owner,saved.row,false,{segments:saved.segments});
}

// 有声音的总时长用于核对字数，最后有声音的位置用于核对 Google 的末词时间。
function diaryActivity(request,duration) {
  const voiced=request.headers.get('x-segment-voiced-ms'),end=request.headers.get('x-segment-voice-end-ms');
  if(voiced===null||end===null)return null;
  const voicedMs=Number(voiced),endMs=Number(end);
  if(![voicedMs,endMs].every(Number.isSafeInteger)||voicedMs<0||endMs<voicedMs||endMs>duration+1000)
    throw fail(400,'VALIDATION_ERROR','分段有声时长无效');
  return {voicedMs,endMs};
}
async function transcribeRecordingSegment(db,env,row,seg,bytes,type) {
  if(row.lecture)return transcribeLecture(env,bytes);
  if(row.mode==='diary'&&seg.duration_ms<=55000&&bytes.length<=5*1024*1024&&env.GCP_SPEECH_SERVICE_ACCOUNT) {
    try {
      const result=await recognizeGoogleAudio(bytes,env,env.SPEECH_FETCH||fetch,{wordTimes:true,words:await speechWords(db,env)});
      await countTranscribed(db,seg.duration_ms);
      return result;
    }
    catch { /* Google 不可用时，整份原声再交给原有的文件识别。 */ }
  }
  const minute=row.mode==='long'?Math.floor(seg.start_ms/60000):undefined;
  const result=await transcribeAudio(db,env,bytes,env.REVIEW_AI_FETCH||fetch,minute,{recordingType:type,seconds:seg.duration_ms/1000});
  await countTranscribed(db,seg.duration_ms);
  return result;
}
function incompleteDiary(transcript,activity,endMs,duration) {
  if(duration>55000)return false;
  const characters=speechCharacters(transcript,150);
  // 旧页面缺少窗内音量。十多秒只剩开头几个字时请本人确认，保留一两个字的简短应答。
  if(!activity)return duration>=12000&&characters>=3&&characters<=10&&characters*1000<duration;
  if(activity.voicedMs<4000)return false;
  return characters*1000 < 1.5*activity.voicedMs ||
    Number.isFinite(endMs)&&endMs>0&&activity.endMs-endMs>2500;
}

// 用网站已存的那份原声重转。和别的请求抢时只有一个能领到；三次都没转成就停在「失败」，卡片上能点重试。
async function retranscribe(db,env,owner,row,seg,type,options) {
  const claim=await claimSegment(db,row.id,seg.seq);
  if(!claim)return true;
  const audio=await requireAudioStore(env);
  return settleSegment(db,env,owner,row,{...seg,claimedAttempts:claim},()=>audio.get(seg.audio_key,seg.bytes),row.audio_type||type,options);
}
// 所有上传、补传和重试都先占住分段。Google 已有原话或明确判空时不用再转。
async function settleSegment(db,env,owner,row,seg,bytes,type,{manual=false,googleEmpty=false,silent=false,activity=null}={}) {
  // 登录站长录音只交给私有转写机。上传成功后保留分段，收尾前不对外派发。
  if(row.mode==='long'&&loginRequired(env)&&!seg.transcript) {
    const result=await db.prepare(`UPDATE matrix_recording_segments SET status='done',error=?,updated_at=?
      WHERE recording_id=? AND seq=? AND status='transcribing' AND attempts=? AND coalesce(transcript,'')=''`)
      .bind(QUEUED,Date.now(),row.id,seg.seq,seg.claimedAttempts).run();
    return result.meta.changes?{status:'done',error:QUEUED,transcript:null}:null;
  }
  let transcript='',model=null,error=null,endMs=null;
  try {
    if(typeof bytes==='function')bytes=await bytes();
    if(!bytes?.length)throw fail(409,'AUDIO_MISSING','音频还没传上来');
    // 只有新随手记自带的首段原文来自实时识别。重试或后续段不能重用已经汇总的文字。
    if(!manual&&row.mode==='note'&&seg.seq===1&&row.transcript&&!googleEmpty&&
      (row.note_entry_id||row.status==='recording'&&seg.claimedAttempts===1)) {
      transcript=row.transcript;model=row.note_entry_id?'linked-note':'google';
    } else if(!manual&&(silent||row.mode==='note'&&googleEmpty)) {
      error=NO_SPEECH;model=googleEmpty?'google:empty':'silence';
    } else {
      limitRecordingWrites(owner);
      if(row.mode==='diary'&&seg.duration_ms<=55000) {
        const audio=await requireAudioStore(env),key=seg.audio_key+':activity';
        if(activity)await audio.put(key,new TextEncoder().encode(JSON.stringify(activity)));
        else if(seg.claimedAttempts>1) {
          const saved=await audio.get(key);
          if(saved.length)activity=JSON.parse(new TextDecoder().decode(saved));
        }
      }
      const result=await transcribeRecordingSegment(db,env,row,seg,bytes,type);
      transcript=result.text;model=result.model;endMs=result.endMs;
    }
    if(transcript&&!row.note_entry_id)transcript=cleanRecordingTranscript(transcript);
    if(!speechCharacters(transcript,1)){transcript='';error=NO_SPEECH;}
    else if(!row.note_entry_id&&!(row.mode==='note'&&model==='google')&&!hasChineseSpeech(transcript)) {
      transcript='';
      error=row.mode==='diary'?SPARSE:NO_SPEECH;
    } else if(row.mode==='long')transcript=stampTranscript([{...seg,transcript}]);
    if(transcript&&row.mode==='diary'&&incompleteDiary(transcript,activity,endMs,seg.duration_ms))error=PARTIAL;
  } catch(caught) {error=caught?.status?caught.message:'转写失败，请重试';}
  // 重试超时或返回空时，已有的待确认原文仍可回听、重试或确认。
  if(seg.error===PARTIAL&&!transcript){transcript=seg.transcript;model=seg.model;error=PARTIAL;}
  if(manual&&row.mode==='diary'&&row.error===SPARSE&&!transcript) {
    transcript=seg.transcript;model=seg.model;error=seg.error;
  }
  // 手动重试出的文字只作预览；旧页面看到的录音状态也不是 done。
  if(manual&&row.mode==='note')model='manual:'+(model||'retry');
  const status=transcript||error===NO_SPEECH||error===SPARSE?'done':'failed';
  const saved=await db.prepare(`UPDATE matrix_recording_segments SET status=?,transcript=?,model=?,error=?,updated_at=?
    WHERE recording_id=? AND seq=? AND status='transcribing' AND attempts=?`)
    .bind(status,transcript||null,model,error,Date.now(),row.id,seg.seq,seg.claimedAttempts).run();
  // 旧转写结果没有写进分段（已经有更新的一次接手）：不能拿它去汇总整条，原生课堂和网页都一样。
  if(saved.meta.changes===0)return null;
  return {status,transcript,model,error};
}
// 一个汉字或一个外语单词算一份。至少一个汉字，且占三分之一；不计数字、标点和时间戳。
function hasChineseSpeech(text) {
  const han=/\p{Script=Han}/gu;
  const chinese=text.match(han)?.length||0;
  if(!chinese)return false;
  const foreign=text.replace(han,' ').match(/\p{L}[\p{L}\p{M}]*/gu)?.length||0;
  return chinese*2>=foreign;
}
function speechCharacters(value,limit=41) {
  let count=0;
  const tokens=/\[\d{1,3}:\d{2}(?::\d{2})?\]|^\s*\d{1,3}[:：]\d{2}(?::\d{2})?\s*$|([\p{L}\p{N}])/gmu;
  for(const match of (value||'').matchAll(tokens))if(match[1]&&++count>=limit)break;
  return count;
}
// 仅文件模型返回整句常见片尾词时留给本人确认，保留真实原声和文字。
function unconfirmedOutro(segments,transcript) {
  if(transcript.length>100||!segments.some(seg=>seg.transcript&&seg.model!=='google'&&seg.model!=='linked-note'&&!seg.model?.startsWith('chirp')))return false;
  return stockOutro(transcript);
}
// 录完再选的随手记能不能不经确认直接进碎碎念：音量没测到或低于静音线、每分钟不到 8 个字（10 秒以上）、
// 整句是常见片尾套话（谢谢观看、谢谢大家……），都算拿不准。按住说话的老规则不走这里。
// 片尾常用字词：整条字去掉标点、再去掉这些，什么都不剩的（「感谢大家的观看」「谢谢观看，我们下期再见」）多半是没说话时转出来的片尾话，等本人确认。
const DIRECT_OUTRO_PIECES=/字幕由.{1,32}?提供|请?(?:不吝)?点赞订阅.*|谢谢|感谢|多谢|大家|各位|朋友们|你们|我们|的|了|观看|收看|收听|观赏|下期|下次|再见|拜拜|订阅|点赞|关注|转发|分享|支持|欢迎|本期|节目|视频|频道/gu;
function directNoteDoubt(request,transcript,heard) {
  const level=request?.headers?.get('x-segment-max-rms'),rms=Number(level);
  if(level===null||level===undefined||!Number.isFinite(rms)||rms<SILENCE_RMS)return true;
  const words=transcript.replace(/\[\d{1,3}:\d{2}(?::\d{2})?\]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
  if(words&&!words.replace(DIRECT_OUTRO_PIECES,''))return true;
  const chars=speechCharacters(transcript,1000);
  return heard>=10_000&&chars*60_000<8*heard;
}
function sparseRecording(transcript,duration) {
  const chars=speechCharacters(transcript);
  return duration>=60_000&&chars>0&&chars<=40&&chars*60_000<8*duration;
}

async function attachRecordedNote(store,owner,row,transcript,now) {
  if(row.note_entry_id)return row.note_entry_id;
  // 同一天重试、另一设备并发、碎碎念被编辑或软删，都不能重建或覆盖。
  if(await store.get('SELECT id FROM matrix_note_entries WHERE user_id=? AND id=?',owner,row.id))return row.id;
  const day=beijingDay(now),time=new Date(now).toISOString();
  const clock=new Date(row.started_at+8*3600000).toISOString().slice(11,16);
  const prefix=row.business_day===day?'':monthDay(row.business_day)+' '+clock+' 的录音\n';
  const input=noteEntryInput({category:'life',date:day,text:prefix+transcript,save_id:row.id,version:0},'PUT');
  const count=await store.get("SELECT count(*) AS n FROM matrix_note_entries WHERE user_id=? AND category='life' AND date=? AND deleted_at IS NULL",owner,day);
  if(count.n>=NOTE_ENTRY_LIMITS.per_day)throw fail(409,'NOTES_LIMIT','当天碎碎念已满，原声和转写已保留');
  store.queue(`INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at)
    VALUES(?,?,'life',?,?,1,(SELECT revision FROM matrix_control WHERE id=1),?,?)`,owner,row.id,day,input.text,time,time);
  store.queue("INSERT INTO matrix_note_entry_label_sets(user_id,entry_id,labels_json) VALUES(?,?,'[]')",owner,row.id);
  return row.id;
}

async function organize(db,env,owner,transcript,lecture) {
  if(!transcript)return {ok:false,error:'没有文字可以整理'};
  try {
    const result=lecture?await organizeLecture(env,transcript):await runReviewAi(db,owner,env,'recording',{},
      choice=>askOpenAi({env,beforeSend:choice.beforeSend,type:choice.type,baseUrl:choice.baseUrl,key:choice.key,model:choice.model,effort:choice.effort,
      system:ORGANIZE_SYSTEM,user:transcript.slice(0,60000),maxTokens:4000}));
    const parsed=parseOrganized(result.text,transcript);
    if(!parsed)return {ok:false,error:'整理结果无法读取'};
    if(!lecture&&transcript.length>60000)parsed.one_line='仅整理了前 6 万字符，完整内容请看原文。'+parsed.one_line;
    return {ok:true,parsed,transcript};
  } catch(caught) {
    return {ok:false,error:caught?.status?caught.message:'整理没有完成'};
  }
}
async function finishRecording(db,request,env,origin,owner,loaded) {
  const {row,segments}=loaded;
  if(request.headers.get('content-length')&&request.headers.get('content-length')!=='0')throw fail(400,'VALIDATION_ERROR','结束录音不需要正文');
  if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
  if(row.lecture) {
    const count=request.headers.has('x-recording-files')?Number(request.headers.get('x-recording-files')):row.final_count;
    checkLectureFiles(row,segments,count);
    await db.prepare('UPDATE matrix_recording_lectures SET final_count=? WHERE recording_id=? AND final_count IS NULL').bind(count,row.id).run();
    row.final_count=count;
  } else if(segments.some(seg=>seg.status==='transcribing'&&seg.updated_at<Date.now()-RETRY_GAP_MS)) {
    // 手机说传完了，有段的转写却早就没人写回：先标成失败，这条结束成「失败」，能点重试，列表也会自动补转。
    await db.prepare("UPDATE matrix_recording_segments SET status='failed',error='转写没有完成',updated_at=? WHERE recording_id=? AND status='transcribing' AND updated_at<?")
      .bind(Date.now(),row.id,Date.now()-RETRY_GAP_MS).run();
    return summarizeSegments(db,request,env,origin,owner,row,true,{segments:await segmentsOf(db,row.id)});
  }
  return summarizeSegments(db,request,env,origin,owner,row,true,{segments});
}
function finishReceipt({row,segments},detail,request) {
  if(detail)return json(uploadReceipt(request,view(row,segments,true)));
  return json(uploadReceipt(request,{id:row.id,status:row.status,status_label:recordingStatusLabel(row,segments.length),error:row.error||''}));
}
async function summarizeSegments(db,request,env,origin,owner,row,finish,{confirm=false,segments,system=false}={}) {
  if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
  if(row.status==='done'&&!(confirm&&row.mode==='note'&&!row.note_entry_id))return {row,segments:segments??await segmentsOf(db,row.id)};
  segments??=await segmentsOf(db,row.id);
  const heard=segments.reduce((max,seg)=>Math.max(max,seg.start_ms+seg.duration_ms),row.duration_ms||0);
  if(row.lecture)checkLectureFiles(row,segments,row.final_count);
  if(heard>(row.lecture?LECTURE_MS:LIMITS[row.mode]))throw fail(400,'TOO_LONG','这段录音超过了这个模式的时长');
  if(finish&&loginRequired(env)&&row.mode==='long'&&!row.transcript&&segments.length&&
      segments.every(s=>!s.transcript&&(s.status==='done'&&s.error===QUEUED||s.status==='failed'&&s.error===FREE_WAIT))) {
    if(row.error!==QUEUED)await writeRow(db,request,env,origin,store=>{
      store.queue(`UPDATE matrix_recordings SET status='transcribing',error=?,duration_ms=?,updated_at=?
        WHERE id=? AND user_id=? AND deleted_at IS NULL AND status NOT IN ('done','organizing')
        AND coalesce(transcript,'')='' AND audio_store='buffer'`,QUEUED,heard,Date.now(),row.id,owner);
      store.expectChange();
    });
    return load(db,owner,row.id);
  }
  const transcript=segments.filter(seg=>seg.status==='done').map(seg=>seg.transcript).filter(Boolean).join('\n')||(confirm?row.transcript||'':'');
  const pending=segments.some(seg=>['recording','transcribing'].includes(seg.status));
  const failed=segments.find(seg=>seg.status==='failed');
  let error=failed?.error||null;
  if(!error&&!pending&&!transcript) {
    // 外语段已经去掉。本人听过并确认时，日记只接收保留下来的原声。
    if(row.mode==='diary'&&segments.some(seg=>seg.error===SPARSE))error=confirm?null:SPARSE;
    else error=NO_SPEECH;
  }
  if(!error&&!pending&&!confirm) {
    if(row.mode==='note') {
      const fileText=segments.some(seg=>seg.transcript&&seg.model!=='google'&&seg.model!=='linked-note');
      const noiseLabel=/^[（(【\[]?(?:咳嗽声?|咳{2,}|键盘声|关门声|敲击声)[）)】\]。！.!]?$/u.test(transcript.trim());
      // 「录完再选」的随手记（上传时带 X-Note-Direct）：头一次就出字、测得到声音、字数正常的直接进碎碎念。
      // 重试出来的、静音却出字、长时间只出一两个字、像片尾套话的，不管字是谁转的，都等本人点「存进碎碎念」。
      const askedDirect=request?.headers?.get('x-note-direct')==='1';
      const direct=askedDirect&&segments.every(seg=>(seg.attempts||0)<=1)&&!directNoteDoubt(request,transcript,heard);
      if(fileText&&!direct||askedDirect&&!direct||noiseLabel||!hasChineseSpeech(transcript))error=SAVE_NOTE;
    }
    if(unconfirmedOutro(segments,transcript))error=row.mode==='note'?SAVE_NOTE:SPARSE;
    if(segments.some(seg=>seg.error===PARTIAL))error=PARTIAL;
    else if(row.mode!=='note'&&sparseRecording(transcript,heard))error=SPARSE;
  }
  if(row.mode!=='long'||!finish||error||pending) {
    const write=system?apply=>systemWrite(db,apply):apply=>writeRow(db,request,env,origin,apply);
    await write(async store=>{
      const latest=await store.get('SELECT status,deleted_at,note_entry_id FROM matrix_recordings WHERE id=?',row.id);
      if(latest.deleted_at||latest.status==='done'&&!(confirm&&row.mode==='note'&&!latest.note_entry_id))return;
      // 网站自己收尾：读分段到写整条之间又有段开始转（有人点了重试），这一次就不写，等它转完。
      if(system&&await store.get("SELECT 1 AS busy FROM matrix_recording_segments WHERE recording_id=? AND status IN ('recording','transcribing')",row.id))return;
      const now=Date.now();
      let status=pending?'transcribing':error?'failed':'done',reason=error,noteId=latest.note_entry_id;
      if(status==='done'&&row.mode==='note') {
        try {noteId=await attachRecordedNote(store,owner,{...row,note_entry_id:noteId},transcript,now);}
        catch(caught) {if(!caught.status)throw caught;status='failed';reason=caught.message;}
      }
      const automaticTitle=status==='done'&&row.mode==='note'?clipText(transcript,40):null;
      store.queue(`UPDATE matrix_recordings SET status=?,error=?,transcript=?,note_entry_id=?,duration_ms=?,updated_at=?,
        title=CASE WHEN coalesce(title,'') IN ('','随手记') THEN coalesce(?,title) ELSE title END WHERE id=? AND user_id=?`,
        status,reason,status==='transcribing'&&row.mode==='diary'?(finish||row.transcript!=null?transcript:null):transcript||null,
        noteId,heard,now,automaticTitle,row.id,owner);
      store.expectChange();
      // 日记录音转好了：够长的记一笔「待整理」，回完请求后在后台整理成小标题和要点。
    });
    if(system)return {row,segments};
    return pending?load(db,owner,row.id):afterFinish(db,request,owner,row.id,segments);
  }
  if(request.headers.get('prefer')==='respond-async') {
    // 先封存核对过的原文。若设备此时离线，下一次 /finish 从这里继续。
    await db.prepare(`UPDATE matrix_recordings SET status='organizing',error=?,duration_ms=?,transcript=?,updated_at=?
      WHERE id=? AND user_id=? AND deleted_at IS NULL AND status NOT IN ('done','organizing')`)
      .bind(READY,heard,transcript,Date.now(),row.id,owner).run();
    return afterFinish(db,request,owner,row.id,segments);
  }
  return finishLong(db,request,env,origin,owner,row,segments,transcript,heard,false);
}
async function finishLong(db,request,env,origin,owner,row,segments,transcript,heard,prepared) {
  // 补转最后一段会从 /retry 直接整理。先把本次完整原文和处理次数一起写入，断开后 /finish 才能接着用。
  const snapshot=row.lecture&&!prepared;
  const claim=await db.prepare(`UPDATE matrix_recordings SET status='organizing',error=NULL,updated_at=?
    ${snapshot?',transcript=?':''}${row.lecture?',attempts=coalesce(attempts,0)+1':''}
    WHERE id=? AND user_id=? AND deleted_at IS NULL
    AND status<>'done' AND (status<>'organizing' OR error=? OR updated_at<?) RETURNING attempts`)
    .bind(Date.now(),...(snapshot?[transcript]:[]),row.id,owner,READY,Date.now()-RETRY_GAP_MS).first();
  if(!claim)return afterFinish(db,request,owner,row.id,segments);
  const result=await organize(db,env,owner,transcript,row.lecture);
  const save=result.ok&&!row.lecture?apply=>saveOrganized(db,request,env,origin,owner,apply):
    apply=>writeRow(db,request,env,origin,apply);
  await save(store=>{
    // 超过等待期可能已有新请求接手。旧请求迟到时只读当前结果，不覆盖它。
    const guard=row.lecture?" AND status='organizing' AND deleted_at IS NULL AND attempts=?":result.ok?" AND status='organizing' AND deleted_at IS NULL":'';
    const target=row.lecture?[row.id,owner,claim.attempts]:[row.id,owner];
    if(!result.ok)store.queue("UPDATE matrix_recordings SET status='failed',error=?,duration_ms=?,updated_at=? WHERE id=? AND user_id=?"+guard,result.error,heard,Date.now(),...target);
    else {
      const params=prepared||snapshot?[]:[transcript];
      store.queue(`UPDATE matrix_recordings SET status='done',error=NULL,${params.length?'transcript=?,':''}organized=?,duration_ms=?,
        title=CASE WHEN title IS NULL OR title='' THEN ? ELSE title END,updated_at=? WHERE id=? AND user_id=?`+guard,
        ...params,JSON.stringify(result.parsed),heard,result.parsed.title||null,Date.now(),...target);
    }
    if(!row.lecture)store.expectChange();
  });
  return afterFinish(db,request,owner,row.id,segments);
}
async function afterFinish(db,request,owner,id,segments) {
  // 结束按钮只显示状态。整篇原文和分段已写好，打开详情时再读取。
  const columns=['return=minimal','respond-async'].includes(request.headers.get('prefer'))
    ?'id,mode,status,error,source,note_entry_id,drive_state,business_day,deleted_at,audio_bytes,audio_store':'*';
  const row=await db.prepare('SELECT '+columns+' FROM matrix_recordings WHERE id=? AND user_id=?').bind(id,owner).first();
  return {row,segments};
}
async function claimSegment(db,id,seq,{initial=false,manual=false,doneError=null,done=false}={}) {
  const result=await db.prepare(`UPDATE matrix_recording_segments SET attempts=attempts+1,status='transcribing',updated_at=?
    WHERE recording_id=? AND seq=? AND status=? AND (? OR attempts<3) AND (?=0 OR error IS ?) RETURNING attempts`)
    .bind(Date.now(),id,seq,initial?'recording':done?'done':'failed',manual||initial?1:0,done?1:0,doneError).first();
  return result?.attempts;
}
async function retryRecording(db,request,env,origin,owner,row,{one=false,seq=null,segments}={}) {
  if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
  // 仅日记页点选原声重试时，允许重新识别「没听到说话」和文字过少的录音。自动补传仍跳过。
  const diaryRetry=!one&&seq!==null&&row.mode==='diary'&&row.status==='failed'&&env.DIARY_PAGE==='1'&&env.PUBLIC_BUSINESS_MODE==='1';
  if(row.status==='done'||row.error===SAVE_NOTE||row.error===SPARSE&&!diaryRetry)return load(db,owner,row.id);
  segments??=await segmentsOf(db,row.id);
  if(row.lecture&&!row.final_count)throw fail(409,'AUDIO_INCOMPLETE','请先在手机上结束录音');
  // 网页日记、长录音还没收尾（手机没调 /finish）：只重转这一段，整条留给手机收尾。
  // 收过尾的日记（closingDiary）不算：手机已经交完，这一段转好就接着合稿收尾。
  const open=!row.lecture&&row.mode!=='note'&&['recording','transcribing'].includes(row.status)&&!closingDiary(row);
  // 手机后台重试不一定会打开列表。只回收本课已超时的转写，迟到写入仍按分段次数隔离。
  const staleAt=Date.now()-RETRY_GAP_MS;
  if(row.lecture&&segments.some(seg=>seg.status==='transcribing'&&seg.updated_at<staleAt)) {
    await db.prepare("UPDATE matrix_recording_segments SET status='failed',error=?,updated_at=? WHERE recording_id=? AND status='transcribing' AND updated_at<?")
      .bind(FREE_WAIT,Date.now(),row.id,staleAt).run();
    segments=await segmentsOf(db,row.id);
  }
  // 整理重试无需再次识别课间静音。保留指定分段和整课无字时的手动重转。
  if(row.mode==='long'&&loginRequired(env)) {
    if(row.error===QUEUED)return load(db,owner,row.id);
    if(!one&&row.error===NO_SPEECH&&!row.transcript&&segments.length&&
        segments.every(s=>s.model==='sensevoice-local'&&s.status==='done'&&!s.transcript)) {
      await writeRow(db,request,env,origin,store=>{
        store.queue(`UPDATE matrix_recordings SET status='transcribing',error=?,updated_at=?,version=version+1
          WHERE id=? AND user_id=? AND version=? AND deleted_at IS NULL AND status='failed' AND error=?
          AND coalesce(transcript,'')='' AND audio_store='buffer'`,QUEUED,Date.now(),row.id,owner,row.version,NO_SPEECH);
        store.expectChange();
        store.queue("UPDATE matrix_recording_segments SET error=? WHERE recording_id=? AND model='sensevoice-local' AND coalesce(transcript,'')=''",QUEUED,row.id);
      });
      return load(db,owner,row.id);
    }
  }
  const retrySilence=row.mode==='note'||row.lecture&&(seq!==null||row.error===NO_SPEECH&&!row.transcript);
  // 一次请求最多重转一段。网页逐段推进，补传和打开列表不会消耗已完成段的次数。
  const seg=segments.find(item=>(seq===null||item.seq===seq)&&(item.status==='failed'||
    !one&&item.status==='done'&&(item.error===PARTIAL||retrySilence&&item.error===NO_SPEECH||
      diaryRetry&&(row.error===SPARSE||item.error===NO_SPEECH))));
  if(seg) {
    const claim=await claimSegment(db,row.id,seg.seq,{manual:!one,done:seg.status==='done',doneError:seg.error});
    if(claim) {
      const audio=await requireAudioStore(env);
      const settled=await settleSegment(db,env,owner,row,{...seg,claimedAttempts:claim},()=>audio.get(seg.audio_key,seg.bytes),row.audio_type,{manual:!one});
      if(!settled)return load(db,owner,row.id);
      Object.assign(seg,settled,{attempts:claim});
    } else return load(db,owner,row.id);
  }
  if(open)return load(db,owner,row.id);
  return summarizeSegments(db,request,env,origin,owner,row,true,{segments});
}
async function dropAudio(env,id) {
  const audio=audioStoreFor(env);
  if(!audio)return true;
  try {await audio.removePrefix(id+':');return true;}
  catch {return false;}
}
async function purgeOld(db,env,owner) {
  const cutoff=Date.now()-KEEP_MS;
  const rows=measure(db,'recordings',await db.prepare('SELECT id,user_id,source,mode,status,drive_state FROM matrix_recordings WHERE user_id=? AND deleted_at IS NOT NULL AND deleted_at<? ORDER BY deleted_at LIMIT 10').bind(owner,cutoff).all()).results;
  for(const row of rows) {
    if(!await dropAudio(env,row.id))continue;
    try {
      await mutate(db,async store=>{
        store.queue('DELETE FROM audit WHERE id IN (?,?)',organizeJobId(row.id),recordingLabelsId(row.id));
        markRecording(store,row,true); // 兼顾升级前已经放进最近删除的记录。
        store.queue('DELETE FROM matrix_recording_segments WHERE recording_id=?',row.id);
        store.queue('DELETE FROM matrix_recordings WHERE id=? AND user_id=? AND deleted_at<?',row.id,owner,cutoff);
        store.expectChange();
        return {actor:null,response:null};
      });
    } catch {/* 下一轮再删 */}
  }
}
async function expireNoteAudio(db,env,owner) {
  const cutoff=Date.now()-NOTE_AUDIO_MS;
  // 客户端可以自带碎碎念编号。清原声前核对文字确实已存，或已有 Drive 归档回执。
  const archived="drive_state='done' AND trim(drive_path)<>''";
  const eligible=`user_id=? AND mode='note' AND audio_store IN ('buffer','r2') AND started_at<?
    AND ((${archived}) OR (status='done' AND note_entry_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM matrix_note_entries n WHERE n.user_id=matrix_recordings.user_id
        AND n.id=matrix_recordings.note_entry_id AND n.deleted_at IS NULL AND trim(n.text)<>''
    )))`;
  const rows=measure(db,'recordings',await db.prepare(`SELECT id FROM matrix_recordings WHERE ${eligible} ORDER BY started_at LIMIT 10`).bind(owner,cutoff).all()).results;
  const now=Date.now();
  for(const row of rows) {
    if(!await dropAudio(env,row.id))continue;
    try {
      await mutate(db,async store=>{
        store.queue(`UPDATE matrix_recordings SET audio_store=CASE WHEN ${archived} THEN 'drive' ELSE 'none' END,
          audio_bytes=0,audio_type=NULL,updated_at=? WHERE id=? AND ${eligible}`,now,row.id,owner,cutoff);
        store.expectChange();
        return {actor:null,response:null};
      });
    } catch {/* 音频还在，不能标成已经删掉 */}
  }
}
// 网站自己给日记收尾，只拼已有的分段文字，不花转写的钱。两种：
// 一、收过尾（closingDiary）、已经没有段在转，却还停在「正在转文字」。手机这时多半不会再来（它早先拿到过「失败」，
//    或者没再打开），等它就永远停住，声音也进不了 Drive。还有失败段的也收：整条记成「失败」，卡片上能点重试，读列表满十分钟会自动补转。
// 二、整条是「失败」、各段却都转好了（unmergedDiary）：合稿缺段，补转和上面那种都不会再管它。
// 读列表、归档服务来取待搬清单时各看一眼，一次最多两条，剩下的下次再收。没收过尾的（手机可能还拿着后面几段）、
// 已删除的、等本人确认的、还有段在转的都不碰。
async function closeSettledDiaries(db,env,origin,owner) {
  const busy="SELECT 1 FROM matrix_recording_segments WHERE recording_id=matrix_recordings.id AND ";
  const {results}=measure(db,'recordings',await db.prepare(`SELECT id FROM matrix_recordings WHERE user_id=? AND mode='diary' AND deleted_at IS NULL AND (
    status='transcribing' AND transcript IS NOT NULL AND NOT EXISTS (${busy}status IN ('recording','transcribing'))
    OR status='failed' AND coalesce(error,'') NOT IN (?,?,?) AND EXISTS (${busy}status='done')
      AND NOT EXISTS (${busy}coalesce(status,'')<>'done')) ORDER BY updated_at LIMIT 2`).bind(owner,SPARSE,PARTIAL,NO_SPEECH).all());
  for(const {id} of results) {
    try {
      const {row,segments}=await load(db,owner,id);
      if(closingDiary(row)&&!segments.some(settling)||unmergedDiary(row,segments))
        await summarizeSegments(db,null,env,origin,owner,row,true,{segments,system:true});
    } catch {/* 这一条下一轮再收，别的照常 */}
  }
}
async function maintainRecordings(db,request,env,origin,owner) {
  // 一次取候选标记，真正处理时仍按原条件逐条核对，不能凭标记清理文件或重试。
  const now=Date.now();
  const [work]=measure(db,'recordings',await db.prepare(`SELECT
    MAX(deleted_at IS NOT NULL AND deleted_at<?) AS purge,
    MAX(mode='note' AND audio_store IN ('buffer','r2') AND started_at<?) AS expire,
    MAX(status IN ('recording','transcribing')) AS active,
    MAX(status='failed' AND mode<>'note' AND deleted_at IS NULL) AS retry,
    MAX(mode='diary' AND deleted_at IS NULL AND status IN ('failed','transcribing')) AS settle
    FROM matrix_recordings WHERE user_id=?`).bind(now-KEEP_MS,now-NOTE_AUDIO_MS,owner).all()).results;
  if(work.purge)await purgeOld(db,env,owner);
  if(work.expire)await expireNoteAudio(db,env,owner);
  // 自动重试必须发生在列表查询之前，否则这次响应还是旧的失败状态。
  // 只有带了 CSRF 或公开写入头才转写：普通跨站 GET 不能拿着 cookie 去花钥匙的钱。
  const staleAt=Date.now()-RETRY_GAP_MS;
  // 列表可能先于手机回收超时转写。仅原生课堂需要保留手机识别的免费重试提示。
  measure(db,'recordings',await db.prepare(`UPDATE matrix_recording_segments SET status='failed',
    error=CASE WHEN recording_id IN (SELECT recording_id FROM matrix_recording_lectures) THEN ? ELSE '转写没有完成' END,updated_at=?
    WHERE status='transcribing' AND updated_at<? AND EXISTS (SELECT 1 FROM matrix_recordings r WHERE r.id=matrix_recording_segments.recording_id AND r.user_id=?)`)
    .bind(FREE_WAIT,Date.now(),staleAt,owner).run());
  // 整条标成失败只给已经收尾的：随手记一段就是整条，原生课堂看 final_count。网页日记、长录音只有手机自己调 /finish 才算完，
  // 手机可能还拿着后面几段（比如在等限流），列表不能替它收尾。
  if(work.active)measure(db,'recordings',await db.prepare(`UPDATE matrix_recordings SET status='failed',error='转写没有完成' WHERE user_id=? AND status IN ('recording','transcribing')
    AND updated_at<? AND (mode='note' OR id IN (SELECT recording_id FROM matrix_recording_lectures WHERE final_count IS NOT NULL)) AND EXISTS (SELECT 1 FROM matrix_recording_segments WHERE recording_id=matrix_recordings.id AND status='failed')`).bind(owner,staleAt).run());
  const sideEffect=request.headers.get('x-csrf-token')||request.headers.get('x-public-business')==='1';
  if(sideEffect&&(work.active||work.retry)) {
    const [due]=measure(db,'recordings',await db.prepare("SELECT id FROM matrix_recordings WHERE user_id=? AND mode<>'note' AND deleted_at IS NULL AND (status='failed' OR status IN ('recording','transcribing') AND id NOT IN (SELECT recording_id FROM matrix_recording_lectures)) AND updated_at<? AND id NOT IN (SELECT recording_id FROM matrix_recording_lectures WHERE final_count IS NULL) AND EXISTS (SELECT 1 FROM matrix_recording_segments WHERE recording_id=matrix_recordings.id AND status='failed' AND attempts<3) ORDER BY id IN (SELECT recording_id FROM matrix_recording_lectures),updated_at LIMIT 1").bind(owner,staleAt).all()).results;
    if(due) {
      // 同源 GET 通常不带 Origin。自定义头已经挡住跨站请求，缺 Origin 时补上站点来源，校验才过得去。
      const headers=new Headers(request.headers);
      if(!headers.get('origin'))headers.set('origin',origin);
      const retryReq=new Request(request.url,{method:request.method,headers});
      try {await retryRecording(db,retryReq,env,origin,owner,(await load(db,owner,due.id)).row,{one:true});} catch {/* 列表照样返回，下一轮再试 */}
    }
  }
  if(work.settle)await closeSettledDiaries(db,env,origin,owner).catch(()=>{});
}
async function listRecordings(db,request,env,origin,owner) {
  if(!museGrant(request))await maintainRecordings(db,request,env,origin,owner);
  const url=new URL(request.url);
  const mode=url.searchParams.get('mode')||'';
  const q=(url.searchParams.get('q')||'').trim();
  const before=url.searchParams.get('before')||'';
  const deleted=url.searchParams.get('deleted')==='1';
  if(mode&&!MODES.has(mode))throw fail(400,'VALIDATION_ERROR','没有这种录音');
  if(q.length>40)throw fail(400,'VALIDATION_ERROR','搜索词太长');
  if(before&&!/^\d{4}-\d{2}-\d{2}$/.test(before))throw fail(400,'VALIDATION_ERROR','翻页日期无效');
  const today=beijingDay(Date.now());
  const end=before?shiftDay(before,-1):today;
  const start=shiftDay(end,-29);
  const like='%'+q.replace(/[\\%_]/g,ch=>'\\'+ch)+'%';
  // 按录音编号直接统计分段，避免把全部编号传进同一条查询。
  let sql=`SELECT r.*,(SELECT count(*) FROM matrix_recording_segments WHERE recording_id=r.id) AS segment_count
    FROM matrix_recordings r WHERE user_id=?`;
  const args=[owner];
  if(deleted){sql+=' AND deleted_at IS NOT NULL AND deleted_at>=?';args.push(Date.now()-KEEP_MS);}
  else {sql+=' AND deleted_at IS NULL AND business_day>=? AND business_day<=?';args.push(start,end);}
  if(mode){sql+=' AND mode=?';args.push(mode);}
  if(deleted&&q)sql+=` AND coalesce(drive_state,'')<>'done' AND NOT (source='app' AND mode='long')
    AND NOT (status='done' AND mode IN ('diary','long') AND coalesce(drive_state,'') IN ('pending','failed'))`;
  if(q){sql+=" AND (ifnull(title,'') LIKE ? ESCAPE '\\' OR ifnull(transcript,'') LIKE ? ESCAPE '\\')";args.push(like,like);}
  sql+=' ORDER BY business_day DESC, started_at DESC LIMIT 1000';
  const rows=measure(db,'recordings',await db.prepare(sql).bind(...args).all()).results;
  const folders=await recordingFolders(db,request,owner,rows,env);
  const copies=env.verifiedLoginUserId===owner&&!deleted&&!museGrant(request)?
    await editionIds(storeFor(db),owner,'site',rows.filter(r=>r.mode==='note'&&r.note_entry_id&&r.status==='done').map(r=>r.id)):null;
  const days=[];
  for(const row of rows) {
    let group=days.find(item=>item.day===row.business_day);
    if(!group){group={day:row.business_day,label:dayGroupLabel(row.business_day,today),items:[]};days.push(group);}
    const item=view(row,Array.from({length:row.segment_count}),false,folders);
    if(copies?.has(row.id))item.has_recording_copy=true;
    group.items.push(item);
  }
  const failed=measure(db,'recordings',await db.prepare("SELECT count(*) AS n FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND status='failed'").bind(owner).all()).results[0].n;
  const more=!deleted&&(await db.prepare('SELECT id FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND business_day<? LIMIT 1').bind(owner,start).first());
  const auto=!deleted&&!before&&await autoOrganizeOn(db,request,env,owner).catch(()=>false);
  return json({days,failed_count:Number(failed)||0,more:Boolean(more),before:start,...(auto?{auto_organize:true}:{})});
}
async function createRecording(db,request,env,origin,owner) {
  const input=await bodyFor(request);
  keysOf(input,['id','mode','source','started_at','duration_ms','business_day','day_basis','title','transcript','note_entry_id','organize_md','drive_path','native_lecture','caption_draft']);
  if(typeof input.id!=='string'||!uuid.test(input.id)||!MODES.has(input.mode))throw fail(400,'VALIDATION_ERROR','请提供有效的录音编号和模式');
  const source=input.source||'web';
  if(!SOURCES.has(source))throw fail(400,'VALIDATION_ERROR','请提供有效的来源');
  if(!Number.isSafeInteger(input.started_at)||input.started_at<Date.UTC(2020,0,1)||input.started_at>Date.now()+5*60*1000)
    throw fail(400,'VALIDATION_ERROR','开录时间无效');
  const lecture=input.native_lecture===true;
  if(input.caption_draft!=null&&(!lecture||env.verifiedLoginUserId!==owner||!loginRequired(env)||museGrant(request)||
      request.headers.get('x-recording-client')!=='android-v1'))throw fail(403,'FORBIDDEN','仅登录的手机长录音可提交初稿');
  const draft=text(input.caption_draft,41000,true);
  if(lecture&&(source!=='app'||input.mode!=='long'||!lectureCapable(env)))throw fail(400,'VALIDATION_ERROR','手机长录音暂不可用');
  const duration=input.duration_ms==null?0:input.duration_ms;
  if(!Number.isSafeInteger(duration)||duration<0||duration>(lecture?LECTURE_MS:LIMITS[input.mode]))throw fail(400,'TOO_LONG','这段录音超过了这个模式的时长');
  const {day,basis}=dayChoice(input.started_at,input.business_day||null,input.day_basis||null);
  const report=desktopReport(input,source);
  const named=text(input.title,40,true);
  const transcript=report?report.transcript:input.mode==='note'?text(input.transcript,200000,true):null;
  if(!report&&input.mode!=='note'&&input.transcript)throw fail(400,'VALIDATION_ERROR','只有随手记可以自带转写');
  const noteId=input.note_entry_id||null;
  if(noteId&&(input.mode!=='note'||!uuid.test(noteId)))throw fail(400,'VALIDATION_ERROR','碎碎念编号无效');
  const existing=await db.prepare('SELECT r.*,'+lectureColumns+' FROM matrix_recordings r'+lectureJoin+'WHERE r.id=?').bind(input.id).first();
  if(existing) {
    if(existing.user_id!==owner)throw fail(404,'NOT_FOUND','没有这条录音');
    if(Boolean(existing.lecture)!==lecture||existing.mode!==input.mode||existing.started_at!==input.started_at)throw fail(409,'IDEMPOTENCY_CONFLICT','这条录音已经存在，内容不一致');
    return json(view(existing,await segmentsOf(db,existing.id),true));
  }
  // 桌面端报来的长录音音频在 Drive 里，不占临时音频库，缓存满了也照收。
  if(input.mode==='long'&&!report) {
    const audio=audioStoreFor(env);
    if(audio&&!await hasRoom(db,env,owner,audio,1))throw fail(409,'AUDIO_CACHE_FULL','临时音频已经快满了，先等旧录音搬走再录长的');
  }
  const organized=report?desktopOrganized(report.markdown,named):null;
  const oldAutomaticTitle=input.mode==='note'&&!noteId&&typeof input.transcript==='string'&&named===clipText(input.transcript.trim(),40);
  const title=oldAutomaticTitle?null:named||organized?.title||null;
  const now=Date.now();
  const status=report||noteId&&transcript?'done':'recording';
  const drive=report?'done':input.mode==='note'?'none':'pending';
  await writeRow(db,request,env,origin,async store=>{
    await preventRecordingReplay(store,input.id);
    store.queue('INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,error,attempts,transcript,organized,note_entry_id,audio_store,audio_type,audio_bytes,drive_state,drive_path,version,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,NULL,0,?,?,?,?,?,0,?,?,1,?,?,NULL)',
      input.id,owner,input.mode,source,title,input.started_at,duration,day,basis,status,transcript,organized?JSON.stringify(organized):null,noteId,
      report?'drive':'none',report?'audio/mpeg':null,drive,report?report.drivePath:null,now,now);
    store.expectChange();
    if(lecture)store.queue('INSERT INTO matrix_recording_lectures(recording_id) VALUES(?)',input.id);
    if(draft)store.queue('INSERT INTO matrix_lecture_previews(recording_id,draft) VALUES(?,?)',input.id,draft);
    markImportedRecording(store,request,owner,input,source,lecture);
  });
  return json(view({id:input.id,mode:input.mode,source,title,started_at:input.started_at,duration_ms:duration,
    business_day:day,day_basis:basis,status,transcript,note_entry_id:noteId,organized:organized?JSON.stringify(organized):null,
    audio_store:report?'drive':'none',audio_type:report?'audio/mpeg':null,drive_state:drive,drive_path:report?.drivePath,
    version:1,created_at:now,updated_at:now},[],true));
}
function rangeResponse(bytes,type,header) {
  const total=bytes.byteLength;
  const headers={'Content-Type':type,'Accept-Ranges':'bytes','Cache-Control':'private, no-store'};
  if(!header)return new Response(bytes,{status:200,headers:{...headers,'Content-Length':String(total)}});
  const match=/^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if(!match||match[1]===''&&match[2]==='')throw fail(416,'RANGE_NOT_SATISFIABLE','无法按这个范围读取音频');
  let start,end;
  if(match[1]===''){const suffix=Number(match[2]);start=Math.max(0,total-suffix);end=total-1;}
  else {start=Number(match[1]);end=match[2]===''?total-1:Number(match[2]);}
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=total||end<start)
    throw fail(416,'RANGE_NOT_SATISFIABLE','无法按这个范围读取音频');
  end=Math.min(end,total-1);
  const slice=bytes.subarray(start,end+1);
  return new Response(slice,{status:206,headers:{...headers,'Content-Length':String(slice.byteLength),'Content-Range':'bytes '+start+'-'+end+'/'+total}});
}
async function storedSegments(env,segments) {
  const audio=await requireAudioStore(env);
  const found=[];
  for(const seg of segments) {
    if(!seg.audio_key)continue;
    const bytes=await audio.get(seg.audio_key,seg.bytes);
    if(bytes.byteLength)found.push({seg,bytes});
  }
  return found;
}
// 主人回听时，已归档但原声还留着的照样给（held）。归档服务来取的照旧说已经搬走。
async function segmentAudioResponse(env,row,seg,header,held=false) {
  if(row.audio_store==='drive'&&!(held&&holdable(row)))throw fail(404,'AUDIO_ARCHIVED','音频已经搬到 Drive');
  if(!row.audio_store||row.audio_store==='none')throw fail(404,'AUDIO_MISSING','音频还没传上来');
  const found=seg?await storedSegments(env,[seg]):[];
  if(!found.length&&row.audio_store==='drive')throw fail(404,'AUDIO_ARCHIVED','音频已经搬到 Drive');
  if(!found.length)throw fail(404,'AUDIO_MISSING','音频还没传上来');
  return rangeResponse(found[0].bytes,row.audio_type||'application/octet-stream',header);
}
async function audioResponse(db,env,row,header) {
  if(row.audio_store==='drive')throw fail(404,'AUDIO_ARCHIVED','音频已经搬到 Drive');
  if(!row.audio_store||row.audio_store==='none')throw fail(404,'AUDIO_MISSING','音频还没传上来');
  const segments=await segmentsOf(db,row.id);
  if(segments.length>1)throw fail(409,'AUDIO_SEGMENTED','请在录音库连续播放');
  const found=await storedSegments(env,segments);
  if(!found.length)throw fail(404,'AUDIO_MISSING','音频还没传上来');
  // 每一段都是完整的 WebM/MP4。拼字节会做出多段文件头，播放到第一段就断。
  if(found.length!==1)throw fail(409,'AUDIO_SEGMENTED','这段录音有多段，请按段读取');
  return rangeResponse(found[0].bytes,row.audio_type||'application/octet-stream',header);
}
const ARCHIVE_KEYS=Object.freeze({
  'haoduoyu-archive-vm-20261126':new Uint8Array([
    75,58,246,146,227,110,17,130,18,67,96,170,66,32,121,233,
    193,198,112,24,155,201,25,1,116,125,199,19,145,193,74,180,
  ]),
});
function decodeB64(value) {
  try {return Uint8Array.from(atob(value),c=>c.charCodeAt(0));} catch {return null;}
}
function archiveKey(env,keyid) {
  if(typeof env?.DIARY_TITLE_ARCHIVE_KEYS==='string') {
    let parsed=null;
    try {parsed=JSON.parse(env.DIARY_TITLE_ARCHIVE_KEYS);} catch {return null;}
    const raw=parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&typeof parsed[keyid]==='string'?decodeB64(parsed[keyid]):null;
    return raw&&raw.length===32?raw:null;
  }
  return Object.hasOwn(ARCHIVE_KEYS,keyid)?ARCHIVE_KEYS[keyid]:null;
}
async function verifySync(db,request,env,origin,route,{post=false,raw=null}={}) {
  const nowSec=Math.floor(Date.now()/1000);
  const url=new URL(request.url);
  if(url.search||url.origin!==origin)throw fail(401,'UNAUTHORIZED','请求来源与签名目标不一致');
  const pattern=post
    ?/^recording=\("@method" "@target-uri" "content-digest"\);created=(\d{1,12});expires=(\d{1,12});nonce="([A-Za-z0-9_-]{22})";keyid="([A-Za-z0-9._-]{1,64})";alg="ed25519";tag="recording-sync-v1"$/
    :/^recording=\("@method" "@target-uri"\);created=(\d{1,12});expires=(\d{1,12});nonce="([A-Za-z0-9_-]{22})";keyid="([A-Za-z0-9._-]{1,64})";alg="ed25519";tag="recording-sync-v1"$/;
  const input=pattern.exec(request.headers.get('signature-input')||'');
  const sig=/^recording=:([A-Za-z0-9+/]{86}==):$/.exec(request.headers.get('signature')||'');
  if(!input||!sig)throw fail(401,'UNAUTHORIZED','签名头格式无效');
  const created=Number(input[1]),expires=Number(input[2]),nonce=input[3],keyid=input[4];
  const sigBytes=decodeB64(sig[1]),pub=archiveKey(env,keyid);
  if(!Number.isSafeInteger(created)||!Number.isSafeInteger(expires)||created>nowSec+5||expires<=nowSec||expires-created>60)
    throw fail(401,'UNAUTHORIZED','签名时间窗无效或已过期');
  if(!pub||!sigBytes||sigBytes.length!==64)throw fail(401,'UNAUTHORIZED','未知或已撤销的归档服务密钥');
  const params=input[0].slice('recording='.length);
  const lines=['"@method": '+(post?'POST':'GET'),'"@target-uri": '+origin+'/api/v1'+route];
  if(post) {
    const digest=request.headers.get('content-digest')||'';
    const expected='sha-256=:'+Buffer.from(createHash('sha256').update(raw).digest()).toString('base64')+':';
    if(digest!==expected)throw fail(401,'UNAUTHORIZED','内容摘要和正文对不上');
    lines.push('"content-digest": '+digest);
  }
  lines.push('"@signature-params": '+params);
  let valid=false;
  try {
    const key=await crypto.subtle.importKey('raw',pub,{name:'Ed25519'},false,['verify']);
    valid=await crypto.subtle.verify('Ed25519',key,sigBytes,new TextEncoder().encode(lines.join('\n')));
  } catch {valid=false;}
  if(!valid)throw fail(401,'UNAUTHORIZED','签名验真失败');
  const bucket='recording_nonce:'+keyid+':'+nonce;
  let batch;
  try {
    batch=await db.batch([
      db.prepare("DELETE FROM matrix_login_attempts WHERE bucket LIKE 'recording_nonce:%' AND window_start<?").bind(Date.now()),
      db.prepare('INSERT INTO matrix_login_attempts(bucket,attempts,window_start) VALUES(?,1,?) ON CONFLICT(bucket) DO NOTHING').bind(bucket,(expires+5)*1000),
    ]);
  } catch {throw fail(503,'REPLAY_STORE_UNAVAILABLE','鉴权防重放状态暂时不可用');}
  if(batch?.[1]?.meta?.changes!==1)throw fail(409,'REPLAY_DETECTED','请求签名已使用，请生成新 nonce 重试');
}
function bundleTitle(row) {
  const cleaned=String(row.title||'').replace(/\.\.+/g,'.').replace(/[\\/:*?"<>|\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().replace(/^\.+|\.+$/g,'').trim();
  return [...cleaned].slice(0,40).join('')||(row.mode==='long'?'长录音':'日记');
}
function audioExt(type) {
  const name=audioFiles[type]||'recording.webm';
  const dot=name.lastIndexOf('.');
  return dot<0?'.webm':name.slice(dot);
}
function audioName(type,seq,count) {
  const ext=audioExt(type);
  return count>1?'音频-'+String(seq).padStart(2,'0')+ext:'音频'+ext;
}
function bundleDir(row) {
  const month=String(row.business_day||'0000-00').slice(0,7);
  const folder=row.mode==='long'?'02-长录音':'01-语音速记';
  return '好多鱼录音/'+folder+'/'+month+'/'+row.business_day+'_'+bundleTitle(row)+'_'+String(row.id||'').slice(-6);
}
function organizedOf(row) {
  if(!row.organized)return null;
  try {
    const parsed=JSON.parse(row.organized);
    return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:null;
  } catch {return null;}
}
export function syncItem(row,segments=[]) {
  const organized=organizedOf(row);
  const count=segments.length;
  const named=segments.map(seg=>({seq:seg.seq,start_ms:seg.start_ms||0,duration_ms:seg.duration_ms||0,bytes:Number(seg.bytes)||0,filename:audioName(row.audio_type,seg.seq,count)}));
  const single=audioName(row.audio_type,named[0]?.seq||1,count>1?count:1);
  const transcript=row.transcript||'';
  const organizeMd=markdownOf(organized);
  const bytes=text=>new TextEncoder().encode(text).byteLength;
  const audioFilesList=named.length
    ?named.map(seg=>({path:seg.filename,sha256:null,size:seg.bytes,role:'audio'}))
    :[{path:single,sha256:null,size:Number(row.audio_bytes)||0,role:'audio'}];
  const description={
    note_id:row.id,
    note_type:row.mode==='diary'?'audio':'local_audio',
    classification:row.mode==='long'?'02-长录音':'01-语音速记',
    created_at:new Date(Number(row.started_at)||0).toISOString(),
    transcript_complete:Boolean(String(transcript).trim()),
    content_complete:row.mode!=='long'||Boolean(organized),
    files:[
      ...audioFilesList,
      {path:'语音转文字.md',sha256:null,size:bytes(transcript),role:'transcript'},
      {path:'AI整理.md',sha256:null,size:bytes(organizeMd),role:'ai'},
      {path:'本条说明.md',sha256:null,size:null,role:'sidecar'},
    ],
    mode:row.mode,business_day:row.business_day,day_basis:row.day_basis||null,source:row.source,title:row.title||'',duration_ms:Number(row.duration_ms)||0,
  };
  return {
    id:row.id,mode:row.mode,source:row.source,business_day:row.business_day,day_basis:row.day_basis||null,title:row.title||'',
    duration_ms:Number(row.duration_ms)||0,audio_bytes:Number(row.audio_bytes)||0,audio_type:row.audio_type||null,
    drive_state:row.drive_state||'none',drive_path:row.drive_path||null,started_at:row.started_at,
    transcript,organized,
    bundle:{dir:bundleDir(row),audio:count>1?null:single,segments:named,transcript_md:transcript,organize_md:organizeMd,description},
  };
}
function hashList(body,row) {
  if(body.segments==null)return null;
  if(!Array.isArray(body.segments)||body.segments.length<1||body.segments.length>fileLimit(row))throw fail(400,'VALIDATION_ERROR','分段校验和无效');
  const seen=new Set();
  for(const item of body.segments) {
    if(!item||typeof item!=='object'||Array.isArray(item)||!Number.isInteger(item.seq)||item.seq<1||seen.has(item.seq))
      throw fail(400,'VALIDATION_ERROR','分段校验和无效');
    if(typeof item.sha256!=='string'||!/^[a-f0-9]{64}$/.test(item.sha256))throw fail(400,'VALIDATION_ERROR','音频校验和无效');
    seen.add(item.seq);
  }
  return body.segments;
}
async function markArchived(db,owner,row,drivePath) {
  await mutate(db,async store=>{
    store.queue("UPDATE matrix_recordings SET drive_state='done',drive_path=?,audio_store='drive',updated_at=? WHERE id=? AND user_id=? AND status='done' AND deleted_at IS NULL",
      drivePath,Date.now(),row.id,owner);
    store.expectChange();
    confirmRecording(store,row);
    return {actor:null,response:null};
  });
}
// 导入的录音一条能有一两百 MB，全部读进来核对会超过 Worker 的内存，回执永远成不了，原声就一直占着临时音频库。
// 超过这个大小的不读原声：每段的块都在、大小对得上，再拿归档那边算出的摘要和上传时记在键里的比，对不上就不算归档。
const ARCHIVE_READ_MAX=32*1024*1024;
const hashedKey=seg=>/^[a-f0-9]{64}$/.test(seg.audio_key?.split(':')[2]||'');
async function confirmArchived(db,env,owner,row,body) {
  const path=drivePathOf(body.drive_path);
  // 回听要等归档目录和这条录音对上号才有。对上以前先不清，见 recording-held.mjs；归档服务每小时来时再清接好的。
  const keep=pairingOn(env)&&holdable(row);
  if(row.drive_state==='done'&&row.drive_path===path) {
    if(!keep&&!await dropAudio(env,row.id))throw fail(500,'AUDIO_CLEANUP_FAILED','归档已记下，缓存还没删干净，请再确认一次');
    return json({id:row.id,drive_state:'done',drive_path:path,audio_store:'drive'});
  }
  if(row.drive_state==='done')throw fail(409,'DRIVE_PATH_CONFLICT','这条录音已经记过另一条 Drive 路径');
  if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
  if(row.status!=='done')throw fail(409,'NOT_READY','还没整理完，不能确认归档');
  const listed=hashList(body,row);
  if(!listed&&(typeof body.sha256!=='string'||!/^[a-f0-9]{64}$/.test(body.sha256)))throw fail(400,'VALIDATION_ERROR','音频校验和无效');
  const segments=await segmentsOf(db,row.id);
  const inPlace=row.lecture||Number(row.audio_bytes)>ARCHIVE_READ_MAX&&segments.length>0&&segments.every(hashedKey);
  const found=inPlace?[]:await storedSegments(env,segments);
  if(!inPlace&&!found.length)throw fail(409,'AUDIO_MISSING','缓存里已经没有这段音频');
  const hashes=found.map(item=>({seq:item.seg.seq,sha256:createHash('sha256').update(item.bytes).digest('hex')}));
  if(inPlace) {
    // A native file can leave 'recording' only after the whole body matches the
    // key's SHA-256 and the stored block hashes. Check sizes without decoding audio.
    if(row.lecture)checkLectureFiles(row,segments,row.final_count);
    if(segments.reduce((total,seg)=>total+seg.bytes,0)!==row.audio_bytes)
      throw fail(409,'AUDIO_MISSING','原声大小不一致');
    const inventory=await (await requireAudioStore(env)).inventory(row.id);
    for(const seg of segments) {
      const meta=inventory.get(seg.audio_key),hash=seg.audio_key?.split(':')[2];
      // 导入的那种：有一段没转成、主人点了「确实就这些」的也要能归档，所以只看原声是不是完整。
      const settled=row.lecture?seg.status==='done'&&meta?.n===Math.ceil(seg.bytes/RECORDING_PART_BYTES):seg.status!=='recording';
      if(!meta||!settled||!hash||meta.size!==seg.bytes||meta.first!==0||meta.last!==meta.n-1)
        throw fail(409,'AUDIO_MISSING','原声不完整');
      hashes.push({seq:seg.seq,sha256:hash});
    }
  }
  if(listed) {
    const got=new Map(listed.map(item=>[item.seq,item.sha256]));
    if(listed.length!==hashes.length||hashes.some(item=>got.get(item.seq)!==item.sha256))
      throw fail(409,'AUDIO_HASH_MISMATCH','音频校验和与缓存不一致');
  } else if(hashes.length!==1||hashes[0].sha256!==body.sha256) {
    throw hashes.length>1?fail(409,'AUDIO_SEGMENTED','多段录音要按段提交校验和'):fail(409,'AUDIO_HASH_MISMATCH','音频校验和与缓存不一致');
  }
  await markArchived(db,owner,row,path);
  if(!keep&&!await dropAudio(env,row.id))throw fail(500,'AUDIO_CLEANUP_FAILED','归档已记下，缓存还没删干净，请再确认一次');
  return json({id:row.id,drive_state:'done',drive_path:path,audio_store:'drive'});
}
async function handleSync(db,request,route,env,origin,revision) {
  const owner=dailyNotesOwner(env);
  const queue=route==='/recording-sync/long-queue'&&request.method==='GET';
  const result=request.method==='POST'&&/^\/recording-sync\/([0-9a-f-]{36})\/long-result$/.exec(route);
  if(queue||result) {
    if(!loginRequired(env))throw fail(404,'NOT_FOUND','未开放');
    const raw=result?await readBytes(request,450000):null;
    await verifySync(db,request,env,origin,route,{post:Boolean(result),raw});
    await diaryOwner(db,env);
    await ensureRecordingSchema(db);
    return json(queue?await queuedLong(db,owner,revision):await completeLong(db,owner,result[1],raw));
  }
  // 自动整理由归档服务来推：转完文字顺带问一声、一步步做完。和上面一样只认签名，不走用户会话。
  const organizeQueue=route==='/recording-sync/organize-queue'&&request.method==='GET';
  const organizeOne=['GET','POST'].includes(request.method)&&/^\/recording-sync\/([0-9a-f-]{36})\/organize$/.exec(route);
  if(organizeQueue||organizeOne) {
    if(!loginRequired(env))throw fail(404,'NOT_FOUND','未开放');
    const post=request.method==='POST',raw=post?await readBytes(request,1024):null;
    await verifySync(db,request,env,origin,route,{post,raw});
    await diaryOwner(db,env);
    await ensureRecordingSchema(db);
    if(organizeQueue)return json(await serverOrganizeQueue(db,env,owner));
    if(!post)return json(await serverOrganizeState(db,owner,organizeOne[1]));
    return json(await serverOrganizeStep(db,env,owner,organizeOne[1],raw,
      apply=>mutate(db,async store=>{await apply(store);return {actor:null,response:null};})));
  }
  const pending=route==='/recording-sync/pending'&&request.method==='GET';
  const diary=/^\/recording-sync\/diary\/(\d{4}-\d{2}-\d{2})$/.exec(route);
  const syncAudio=/^\/recording-sync\/([0-9a-f-]{36})\/segments\/(\d+)\/audio$/i.exec(route);
  const audio=/^\/recording-sync\/([0-9a-f-]{36})\/audio$/i.exec(route);
  const archived=/^\/recording-sync\/([0-9a-f-]{36})\/archived$/i.exec(route);
  if(!pending&&!diary&&!audio&&!syncAudio&&!archived)throw fail(404,'NOT_FOUND','归档接口不存在');
  if((pending||diary||audio||syncAudio)&&request.method!=='GET'||archived&&request.method!=='POST')throw fail(404,'NOT_FOUND','归档接口不存在');
  let raw=null;
  if(archived)raw=await readBytes(request,8192);
  await verifySync(db,request,env,origin,route,{post:Boolean(archived),raw});
  if(loginRequired(env))await diaryOwner(db,env);
  await ensureRecordingSchema(db);
  await expireNoteAudio(db,env,owner);
  if(pending||diary) {
    // 先把该收尾的日记收掉，这一趟就能搬走，不用等主人去打开录音库。
    await closeSettledDiaries(db,env,origin,owner).catch(()=>{});
    if(pending)await sweepHeld(db,env,owner);
    const columns='id,mode,source,business_day,day_basis,title,duration_ms,audio_bytes,audio_type,drive_state,drive_path,started_at,transcript,organized';
    const sql=pending
      ?`SELECT ${columns} FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND mode IN ('diary','long') AND status='done' AND drive_state IN ('pending','failed') ORDER BY started_at,id`
      :`SELECT ${columns} FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND mode='diary' AND business_day=? AND status='done' ORDER BY started_at,id`;
    const rows=(await db.prepare(sql).bind(...(pending?[owner]:[owner,diary[1]])).all()).results;
    // 搬运端用整份清单核对回执。编号只占一个参数，避免触发 D1 的 100 个参数上限。
    const ids=rows.map(item=>item.id);
    const {results:segs}=await db.prepare(`SELECT recording_id,seq,start_ms,duration_ms,bytes FROM matrix_recording_segments
      WHERE recording_id IN (SELECT value FROM json_each(?)) ORDER BY recording_id,seq`).bind(JSON.stringify(ids)).all();
    const byRecording=Map.groupBy(segs,seg=>seg.recording_id);
    const input=diary?await diaryInput(storeFor(db),owner,diary[1]):null;
    return json({items:rows.map(item=>syncItem(item,byRecording.get(item.id))),...(input?.text.trim()?{input}:{})});
  }
  const {row,segments}=await load(db,owner,(syncAudio||audio||archived)[1],syncAudio?Number(syncAudio[2]):undefined);
  if(row.mode==='note')throw fail(404,'NOT_FOUND','随手记不进 Drive');
  if((audio||syncAudio)&&row.deleted_at)throw fail(404,'NOT_FOUND','没有这条录音');
  if(syncAudio)return segmentAudioResponse(env,row,segments[0],request.headers.get('range'));
  if(audio)return audioResponse(db,env,row,request.headers.get('range'));
  let body;
  try {body=JSON.parse(new TextDecoder().decode(raw));} catch {throw fail(400,'VALIDATION_ERROR','归档回执无法读取');}
  keysOf(body,['drive_path','sha256','segments']);
  return confirmArchived(db,env,owner,row,body);
}
export async function handleRecordings(db,request,route,env,origin,revision) {
  if(route.startsWith('/recording-sync'))return handleSync(db,request,route,env,origin,revision);
  await ensureRecordingSchema(db);
  if(route.endsWith('/transcript'))return handleDiaryInput(db,request,route,env,origin,view);
  const {owner}=await editor(db,request,env,origin,!['GET','HEAD'].includes(request.method));
  if(route==='/recordings/auto-organize'||/^\/recordings\/[0-9a-f-]{36}\/organize$/i.test(route)) {
    if(new URL(request.url).search)throw fail(400,'VALIDATION_ERROR','不接受查询参数');
    return handleOrganize(db,request,route,env,owner,apply=>saveOrganized(db,request,env,origin,owner,apply));
  }
  if(route==='/recordings/labels')return handleRecordingLabels(db,request,env,owner,apply=>writeRow(db,request,env,origin,apply));
  if(route==='/recordings/label-suggestions'||route.startsWith('/recordings/label-suggestions/'))
    return handleLabelSuggestions(db,request,route,env,owner,apply=>writeRow(db,request,env,origin,apply));
  if(route==='/recordings/index')return handleRecordingIndex(db,request,env,owner,recordingStatusLabel);
  if(route==='/recordings'&&request.method==='GET')return listRecordings(db,request,env,origin,owner);
  if(route==='/recordings'&&request.method==='POST')return createRecording(db,request,env,origin,owner);
  const part=/^\/recordings\/([0-9a-f-]{36})\/segments\/(\d+)\/parts\/(\d+)$/i.exec(route);
  if(part&&new URL(request.url).search)throw fail(400,'VALIDATION_ERROR','不接受查询参数');
  if(part&&request.method==='PUT')return stagePart(db,request,env,owner,part[1],Number(part[2]),Number(part[3]));
  const one=/^\/recordings\/([0-9a-f-]{36})$/i.exec(route);
  const segmentAudio=/^\/recordings\/([0-9a-f-]{36})\/segments\/(\d+)\/audio$/i.exec(route);
  const segment=/^\/recordings\/([0-9a-f-]{36})\/segments\/(\d+)$/i.exec(route);
  const action=/^\/recordings\/([0-9a-f-]{36})\/(finish|retry|confirm|restore|audio)(?:\/([1-9]\d?))?$/i.exec(route);
  if(action?.[3]&&action[2]!=='retry')throw fail(404,'NOT_FOUND','录音接口不存在');
  const id=(one||segmentAudio||segment||action)?.[1];
  if(!id)throw fail(404,'NOT_FOUND','录音接口不存在');
  if(new URL(request.url).search&&!(one&&request.method==='GET'))throw fail(400,'VALIDATION_ERROR','不接受查询参数');
  if(action?.[2]==='finish'&&request.method==='POST'&&request.headers.get('prefer')==='return=minimal') {
    const row=await db.prepare("SELECT r.*,"+lectureColumns+" FROM matrix_recordings r"+lectureJoin+"WHERE r.id=? AND r.user_id=? AND mode='long' AND status='organizing' AND transcript IS NOT NULL").bind(id,owner).first();
    if(row) {
      if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
      if(request.headers.get('content-length')&&request.headers.get('content-length')!=='0')throw fail(400,'VALIDATION_ERROR','结束录音不需要正文');
      const saved=await finishLong(db,request,env,origin,owner,row,[],row.transcript,row.duration_ms,true);
      return finishReceipt(saved,false);
    }
  }
  const selected=segment||segmentAudio;
  const loaded=await load(db,owner,id,selected?Number(selected[2]):undefined);
  const grant=museGrant(request);
  if(grant&&loaded.row.deleted_at&&!(grant.mcp&&action?.[2]==='restore'&&request.method==='POST'))throw fail(404,'NOT_FOUND','没有这条录音');
  if(protectedDelete(loaded.row)&&action?.[2]!=='restore') {
    // editor 已授权，load 已限定站内归属。安卓补传先核对开录时间，再检查删除标志。
    if(one&&request.method==='GET'&&appLecture(loaded.row)&&request.headers.get('origin')===origin&&
       request.headers.get('x-recording-client')==='android-v1') {
      const {id,started_at,deleted_at}=loaded.row;
      return json({id,started_at,deleted_at});
    }
    throw fail(404,'NOT_FOUND','没有这条录音');
  }
  if(segmentAudio) {
    if(request.method!=='GET')throw fail(404,'NOT_FOUND','录音接口不存在');
    return segmentAudioResponse(env,loaded.row,loaded.segments[0],request.headers.get('range'),true);
  }
  if(segment) {
    if(request.method!=='PUT')throw fail(404,'NOT_FOUND','录音接口不存在');
    const saved=await putSegment(db,request,env,origin,owner,loaded.row,Number(segment[2]),loaded.segments.find(seg=>seg.seq===Number(segment[2])));
    return json(view(saved.row,saved.segments,true));
  }
  if(action?.[2]==='audio'&&request.method==='GET')return audioResponse(db,env,loaded.row,request.headers.get('range'));
  if(action?.[2]==='finish'&&request.method==='POST') {
    const saved=await finishRecording(db,request,env,origin,owner,loaded);
    const detail=!['return=minimal','respond-async'].includes(request.headers.get('prefer'));
    return finishReceipt(saved,detail,request);
  }
  if(action?.[2]==='retry'&&request.method==='POST') {
    if(loaded.row.status==='done')return json(view(loaded.row,loaded.segments,true));
    const saved=await retryRecording(db,request,env,origin,owner,loaded.row,{seq:action[3]?Number(action[3]):null,segments:loaded.segments});
    return json(uploadReceipt(request,view(saved.row,saved.segments,true)));
  }
  if(action?.[2]==='confirm'&&request.method==='POST') {
    const {row}=loaded;
    if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
    const legacy=row.mode==='note'&&row.status==='done'&&!row.note_entry_id&&row.transcript;
    if(row.status==='done'&&!legacy)return json(view(row,loaded.segments,true));
    if(!legacy&&![SAVE_NOTE,SPARSE,PARTIAL].includes(row.error))throw fail(409,'NOT_READY','这条录音没有待确认的文字');
    const saved=await summarizeSegments(db,request,env,origin,owner,row,true,{confirm:true});
    return json(view(saved.row,saved.segments,true));
  }
  if(action?.[2]==='restore'&&request.method==='POST') {
    if(!loaded.row.deleted_at)throw fail(409,'NOT_DELETED','这条录音不在最近删除里');
    if(Date.now()-loaded.row.deleted_at>KEEP_MS)throw fail(410,'EXPIRED','已经超过 30 天，找不回来了');
    await writeRow(db,request,env,origin,store=>{
      const now=Date.now();
      store.queue('UPDATE matrix_recordings SET deleted_at=NULL,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=? AND deleted_at=? AND deleted_at>=?',
        now,id,owner,loaded.row.version,loaded.row.deleted_at,now-KEEP_MS);
      store.expectChange();
      markRecording(store,loaded.row,false);
    });
    const saved=await load(db,owner,id);
    return linkedDetail(db,request,owner,env,saved);
  }
  if(one&&request.method==='GET')return linkedDetail(db,request,owner,env,loaded);
  if(one&&request.method==='PATCH') {
    const input=await bodyFor(request);
    keysOf(input,['version','title','business_day','note_entry_id']);
    if(!Number.isSafeInteger(input.version)||input.version!==loaded.row.version)throw fail(409,'VERSION_CONFLICT','录音已更新，请刷新后再改');
    const title=Object.hasOwn(input,'title')?text(input.title,40,true):loaded.row.title;
    let day=loaded.row.business_day,basis=loaded.row.day_basis;
    if(Object.hasOwn(input,'business_day')){const choice=dayChoice(loaded.row.started_at,input.business_day,null);day=choice.day;basis=choice.basis;}
    let noteId=loaded.row.note_entry_id;
    if(Object.hasOwn(input,'note_entry_id')) {
      if(loaded.row.mode!=='note')throw fail(400,'VALIDATION_ERROR','只有随手记能记到碎碎念');
      if(input.note_entry_id!=null&&!uuid.test(input.note_entry_id))throw fail(400,'VALIDATION_ERROR','碎碎念编号无效');
      noteId=input.note_entry_id;
    }
    await writeRow(db,request,env,origin,store=>{
      store.queue('UPDATE matrix_recordings SET title=?,business_day=?,day_basis=?,note_entry_id=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=?',
        title,day,basis,noteId,Date.now(),id,owner,input.version);
      store.expectChange();
      if(noteId!==loaded.row.note_entry_id)linkNoteEdition(store,owner,id,noteId);
    });
    const saved=await load(db,owner,id);
    return linkedDetail(db,request,owner,env,saved);
  }
  if(one&&request.method==='DELETE') {
    const input=await bodyFor(request);
    keysOf(input,['version']);
    if(!Number.isSafeInteger(input.version)||input.version!==loaded.row.version)throw fail(409,'VERSION_CONFLICT','录音已更新，请刷新后再改');
    const now=Date.now();
    await writeRow(db,request,env,origin,async store=>{
      // 搬运确认可能已把 drive_state 改为 done，但不会推进录音版本。按本次写事务重新读。
      const row=await store.get('SELECT id,user_id,mode,source,status,drive_state,deleted_at,version FROM matrix_recordings WHERE id=? AND user_id=?',id,owner);
      if(!row||row.deleted_at||row.version!==input.version)throw fail(409,'VERSION_CONFLICT','录音已更新，请刷新后再改');
      store.queue('UPDATE matrix_recordings SET deleted_at=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=? AND deleted_at IS NULL',now,now,id,owner,input.version);
      store.expectChange();
      markRecording(store,row,true);
    });
    const saved=await load(db,owner,id);
    return json(view(saved.row,saved.segments,true));
  }
  throw fail(404,'NOT_FOUND','录音接口不存在');
}
