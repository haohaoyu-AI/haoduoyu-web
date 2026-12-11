// 录音库。开关 RECORDING_LIBRARY=1 才挂上这些接口（/recordings/enabled 除外）。
// 音频不进这张表，走 recording-audio 那一层。随手记若已经带了转写，这里不再转第二次。
import {NO_SPEECH,SILENCE_RMS} from '../shared/recording-level.mjs';
import {createHash} from 'node:crypto';
import {limitNoteWrites,noteEditor} from './public-note-access.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {audioFiles,transcribeAudio} from './ai-transcribe.mjs';
import {askOpenAi,runReviewAi} from './review-ai.mjs';
import {bodyFor,fail} from './security.mjs';
import {consistentRead,mutate,storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';
import {ensureRecordingSchema} from './recording-schema.mjs';
import {audioStoreFor,cacheCeiling,requireAudioStore} from './recording-audio.mjs';
import {ORGANIZE_SYSTEM,organizedMarkdown,parseOrganized,stampTranscript} from './recording-organize.mjs';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const DAY_MS=86_400_000,KEEP_MS=30*DAY_MS,NOTE_AUDIO_MS=7*DAY_MS,RETRY_GAP_MS=10*60*1000,SEGMENT_MS=5*60*1000,MAX_SEGMENT=12*1024*1024;
const LIMITS={note:10*60*1000,diary:30*60*1000,long:60*60*1000};
const MODES=new Set(['note','diary','long']),SOURCES=new Set(['web','app','desktop']);
const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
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
// 桌面端报来的日记一开始就存好了 Drive（drive_state 是 done），不能拿它当「已进日记」。
// 第二天 06:13 生成日记之后才算进了；06:13 以后才补的「昨天」，等每小时那一轮（约一小时）。
function desktopDiaryIn(row,now) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(row.business_day||''))return false;
  const generated=Date.parse(shiftDay(row.business_day,1)+'T06:13:00+08:00');
  return Number.isFinite(generated)&&now>=Math.max(generated,(Number(row.created_at)||0)+3600_000);
}
export function recordingStatusLabel(row,segmentCount=0,now=Date.now()) {
  if(row.deleted_at)return '在最近删除里，30 天内能找回';
  if(row.status==='recording')return '正在录';
  if(row.status==='organizing')return '正在整理';
  if(row.status==='failed'&&row.error===NO_SPEECH)return NO_SPEECH;
  if(row.status==='failed')return row.audio_bytes>0||row.audio_store==='buffer'||row.audio_store==='drive'?'没转成文字，音频已存好':'还没传上去';
  if(row.mode==='note'&&row.status==='done')return row.note_entry_id?'已存进碎碎念':'已转成文字';
  if(row.mode==='diary'&&row.status==='done'){
    const day=monthDay(row.business_day);
    const inDiary=row.source==='desktop'?desktopDiaryIn(row,now):row.drive_state==='done';
    return inDiary?'已进 '+day+' 日记':'明早 6 点整理进 '+day+' 日记';
  }
  if(row.mode==='long'&&(row.status==='transcribing'||row.status==='recording'))return '正在转文字 '+segmentCount+' 段';
  if(row.mode==='long'&&row.status==='done')return 'AI 整理好了';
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
  return {owner,actor};
}
async function segmentsOf(db,id) {
  return (await db.prepare('SELECT seq,start_ms,duration_ms,audio_key,bytes,status,transcript,model,attempts,error,updated_at FROM matrix_recording_segments WHERE recording_id=? ORDER BY seq').bind(id).all()).results;
}
function view(row,segments,detail) {
  let organized=null;
  if(detail&&row.organized) {try {organized=JSON.parse(row.organized);} catch {organized=null;}}
  const item={
    id:row.id,mode:row.mode,source:row.source,title:row.title||'',started_at:row.started_at,duration_ms:row.duration_ms||0,
    business_day:row.business_day,day_basis:row.day_basis,status:row.status,error:row.error||'',attempts:row.attempts||0,
    note_entry_id:row.note_entry_id||null,audio_store:row.audio_store||'none',audio_type:row.audio_type||null,
    audio_bytes:row.audio_bytes||0,drive_state:row.drive_state||'none',drive_path:row.drive_path||null,
    version:row.version,created_at:row.created_at,updated_at:row.updated_at,deleted_at:row.deleted_at,
    status_label:recordingStatusLabel(row,segments.length),segment_count:segments.length,
    preview:String(row.transcript||'').replace(/\s+/g,' ').slice(0,80),
  };
  if(!detail)return item;
  return {...item,transcript:row.transcript||'',organized,markdown:markdownOf(organized),
    segments:segments.map(seg=>({seq:seg.seq,start_ms:seg.start_ms||0,duration_ms:seg.duration_ms||0,status:seg.status,transcript:seg.transcript||'',error:seg.error||''}))};
}
async function load(db,owner,id) {
  const row=await db.prepare('SELECT * FROM matrix_recordings WHERE id=? AND user_id=?').bind(id,owner).first();
  if(!row)throw fail(404,'NOT_FOUND','没有这条录音');
  return {row,segments:await segmentsOf(db,id)};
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
async function refreshAudioBytes(store,id,owner,now,extraSql,extraArgs) {
  store.queue('UPDATE matrix_recordings SET audio_bytes=(SELECT coalesce(sum(bytes),0) FROM matrix_recording_segments WHERE recording_id=?),updated_at=?'+extraSql+' WHERE id=? AND user_id=?',
    id,now,...extraArgs,id,owner);
  store.expectChange();
}
async function putSegment(db,request,env,origin,owner,row,seq) {
  if(!Number.isInteger(seq)||seq<1||seq>24)throw fail(400,'VALIDATION_ERROR','分段序号无效');
  if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
  const type=audioType(request);
  const bytes=await readBytes(request,MAX_SEGMENT);
  const start=Number(request.headers.get('x-segment-start-ms'));
  const duration=Number(request.headers.get('x-segment-duration-ms'));
  const startMs=Number.isSafeInteger(start)&&start>=0?start:(seq-1)*SEGMENT_MS;
  const durationMs=Number.isSafeInteger(duration)&&duration>0?duration:SEGMENT_MS;
  if((row.duration_ms||0)>LIMITS[row.mode]||startMs>LIMITS[row.mode])throw fail(400,'TOO_LONG','这段录音超过了这个模式的时长');
  const skip=row.mode==='note'&&Boolean(row.transcript);
  const level=request.headers.get('x-segment-max-rms');
  const rms=Number(level);
  if(level!==null&&(!level.trim()||!Number.isFinite(rms)||rms<0||rms>1))
    throw fail(400,'VALIDATION_ERROR','分段音量无效');
  const noSpeech=row.mode==='note'&&request.headers.get('x-segment-speech-result')==='empty';
  const silent=noSpeech||level!==null&&rms<SILENCE_RMS;
  if(!silent&&!skip)limitRecordingWrites(owner);
  const audio=await requireAudioStore(env);
  const used=await audio.bytesUsed();
  if(row.mode==='long'&&used+bytes.byteLength>cacheCeiling(env))throw fail(409,'AUDIO_CACHE_FULL','临时音频已经快满了，先等旧录音搬走再录长的');
  const key=row.id+':'+seq,now=Date.now();
  await audio.put(key,bytes);
  if(silent) {
    // 静音段已完整收到，空原文是最终结果。和录音状态一起落库，补传或重试不会送去转写。
    await writeRow(db,request,env,origin,store=>{
      store.queue(`INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,error,updated_at)
        VALUES(?,?,?,?,?,?,'done',?,?) ON CONFLICT(recording_id,seq) DO UPDATE SET start_ms=excluded.start_ms,
        duration_ms=excluded.duration_ms,audio_key=excluded.audio_key,bytes=excluded.bytes,status='done',
        transcript=NULL,model=NULL,error=excluded.error,updated_at=excluded.updated_at`,
        row.id,seq,startMs,durationMs,key,bytes.byteLength,NO_SPEECH,now);
      const long=row.mode==='long';
      refreshAudioBytes(store,row.id,owner,now,",status=?,error=?,transcript=NULL,organized=NULL,audio_store='buffer',audio_type=?,duration_ms=max(coalesce(duration_ms,0),?)",
        [long?'transcribing':'failed',long?null:NO_SPEECH,type,startMs+durationMs]);
    });
    return load(db,owner,row.id);
  }
  await writeRow(db,request,env,origin,store=>{
    store.queue('INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,attempts,updated_at) VALUES(?,?,?,?,?,?,?,0,?) ON CONFLICT(recording_id,seq) DO UPDATE SET start_ms=excluded.start_ms,duration_ms=excluded.duration_ms,audio_key=excluded.audio_key,bytes=excluded.bytes,status=excluded.status,updated_at=excluded.updated_at',
      row.id,seq,startMs,durationMs,key,bytes.byteLength,'transcribing',now);
    refreshAudioBytes(store,row.id,owner,now,",status='transcribing',audio_store='buffer',audio_type=?",[type]);
  });
  let transcript='',model='',error='';
  if(skip)transcript=row.transcript;
  else {
    // 先占住这一次尝试。请求在模型返回前断开时，次数也已经加上，不会无限重转。
    await db.prepare('UPDATE matrix_recording_segments SET attempts=attempts+1,updated_at=? WHERE recording_id=? AND seq=?').bind(Date.now(),row.id,seq).run();
    try {
      const minute=row.mode==='long'?Math.floor(startMs/60000):undefined;
      const result=await transcribeAudio(db,env,new Blob([bytes],{type}),env.REVIEW_AI_FETCH||fetch,minute);
      const text=typeof result.text==='string'?result.text:'';
      transcript=text&&row.mode==='long'?stampTranscript([{transcript:text,start_ms:startMs,duration_ms:durationMs}]):text;
      model=result.model||'';
      if(!transcript)error='没有转出文字';
    } catch(caught) {error=caught?.status?caught.message:'转写失败';}
  }
  const status=transcript?'done':'failed';
  await writeRow(db,request,env,origin,async store=>{
    store.queue('UPDATE matrix_recording_segments SET status=?,transcript=?,model=?,error=?,updated_at=? WHERE recording_id=? AND seq=?',
      status,transcript||null,model||null,error||null,Date.now(),row.id,seq);
    const failed=!transcript;
    const recordingStatus=row.mode==='long'?(failed?'failed':'transcribing'):(failed?'failed':'done');
    const joined=recordingStatus==='done'?[...(await segmentsOf(db,row.id)).filter(seg=>seg.seq!==seq).map(seg=>seg.transcript).filter(Boolean),transcript].join('\n'):null;
    store.queue('UPDATE matrix_recordings SET status=?,error=?,transcript=coalesce(?,transcript),attempts=CASE WHEN ? THEN attempts+1 ELSE attempts END,duration_ms=max(coalesce(duration_ms,0),?),updated_at=? WHERE id=? AND user_id=?',
      recordingStatus,error||null,joined,failed?1:0,startMs+durationMs,Date.now(),row.id,owner);
    store.expectChange();
  });
  return load(db,owner,row.id);
}
async function organize(db,env,owner,row) {
  const segments=await segmentsOf(db,row.id);
  const transcript=segments.map(seg=>seg.transcript).filter(Boolean).join('\n')||row.transcript||'';
  if(!transcript)return {ok:false,error:'没有文字可以整理'};
  try {
    const result=await runReviewAi(db,owner,env,'recording',{},choice=>askOpenAi({env,baseUrl:choice.baseUrl,key:choice.key,model:choice.model,effort:choice.effort,
      system:ORGANIZE_SYSTEM,user:transcript.slice(0,60000),maxTokens:4000}));
    const parsed=parseOrganized(result.text,transcript);
    if(!parsed)return {ok:false,error:'整理结果无法读取'};
    return {ok:true,parsed,transcript};
  } catch(caught) {
    return {ok:false,error:caught?.status?caught.message:'整理没有完成'};
  }
}
async function finishRecording(db,request,env,origin,owner,row) {
  if(request.headers.get('content-length')&&request.headers.get('content-length')!=='0')throw fail(400,'VALIDATION_ERROR','结束录音不需要正文');
  if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
  if(row.status==='done')return load(db,owner,row.id);
  const segments=await segmentsOf(db,row.id);
  if((row.duration_ms||0)>LIMITS[row.mode])throw fail(400,'TOO_LONG','这段录音超过了这个模式的时长');
  const heard=segments.reduce((sum,seg)=>Math.max(sum,(seg.start_ms||0)+(seg.duration_ms||0)),row.duration_ms||0);
  if(segments.length&&segments.every(seg=>seg.error===NO_SPEECH)) {
    await writeRow(db,request,env,origin,store=>{
      store.queue("UPDATE matrix_recordings SET status='failed',error=?,transcript=NULL,organized=NULL,updated_at=? WHERE id=? AND user_id=?",NO_SPEECH,Date.now(),row.id,owner);
      store.expectChange();
    });
    return load(db,owner,row.id);
  }
  if(row.mode!=='long') {
    const transcript=segments.map(seg=>seg.transcript).filter(Boolean).join('\n')||row.transcript||'';
    const failed=segments.some(seg=>seg.status==='failed')||!transcript&&row.mode!=='note';
    await writeRow(db,request,env,origin,store=>{
      store.queue('UPDATE matrix_recordings SET status=?,transcript=?,error=?,duration_ms=?,updated_at=? WHERE id=? AND user_id=?',
        failed?'failed':'done',transcript||row.transcript||null,failed?'没转成文字':null,heard,Date.now(),row.id,owner);
      store.expectChange();
    });
    return load(db,owner,row.id);
  }
  if(segments.some(seg=>seg.status!=='done')) {
    await writeRow(db,request,env,origin,store=>{
      store.queue("UPDATE matrix_recordings SET status='failed',error=?,updated_at=? WHERE id=? AND user_id=?",'有一段没转成文字',Date.now(),row.id,owner);
      store.expectChange();
    });
    return load(db,owner,row.id);
  }
  await writeRow(db,request,env,origin,store=>{
    store.queue("UPDATE matrix_recordings SET status='organizing',updated_at=? WHERE id=? AND user_id=?",Date.now(),row.id,owner);
    store.expectChange();
  });
  const result=await organize(db,env,owner,row);
  await writeRow(db,request,env,origin,store=>{
    if(!result.ok)store.queue("UPDATE matrix_recordings SET status='failed',error=?,duration_ms=?,updated_at=? WHERE id=? AND user_id=?",result.error,heard,Date.now(),row.id,owner);
    else store.queue("UPDATE matrix_recordings SET status='done',error=NULL,transcript=?,organized=?,duration_ms=?,title=CASE WHEN title IS NULL OR title='' THEN ? ELSE title END,updated_at=? WHERE id=? AND user_id=?",
      result.transcript,JSON.stringify(result.parsed),heard,result.parsed.title||null,Date.now(),row.id,owner);
    store.expectChange();
  });
  return load(db,owner,row.id);
}
function changed(result) {
  return Number(result?.meta?.changes)===1;
}
async function claimSegment(db,recordingId,seq,{manual=false}={}) {
  const now=Date.now();
  // 自动重试到 3 次就停。手动重试把次数重置成 1，换好钥匙后还能再转，也不会被自动次数卡死。
  const sql=manual
    ?"UPDATE matrix_recording_segments SET attempts=1,status='transcribing',error=NULL,updated_at=? WHERE recording_id=? AND seq=? AND status='failed'"
    :"UPDATE matrix_recording_segments SET attempts=attempts+1,status='transcribing',error=NULL,updated_at=? WHERE recording_id=? AND seq=? AND status='failed' AND attempts<3";
  const result=await db.prepare(sql).bind(now,recordingId,seq).run();
  return changed(result);
}
async function retryRecording(db,request,env,origin,owner,row,{one=false}={}) {
  if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
  const segments=await segmentsOf(db,row.id);
  if(segments.length&&segments.every(seg=>seg.error===NO_SPEECH))return finishRecording(db,request,env,origin,owner,row);
  const failed=segments.filter(seg=>seg.status!=='done');
  if(row.mode==='long'&&row.status==='failed'&&segments.length&&!failed.length) {
    const result=await organize(db,env,owner,row);
    await writeRow(db,request,env,origin,store=>{
      store.queue('UPDATE matrix_recordings SET attempts=attempts+1,status=?,error=?,organized=?,transcript=coalesce(?,transcript),title=CASE WHEN ? IS NOT NULL AND (title IS NULL OR title=\'\') THEN ? ELSE title END,updated_at=? WHERE id=? AND user_id=?',
        result.ok?'done':'failed',result.ok?null:result.error,result.ok?JSON.stringify(result.parsed):row.organized,result.transcript||null,
        result.ok?result.parsed.title:null,result.ok?result.parsed.title:null,Date.now(),row.id,owner);
      store.expectChange();
    });
    return load(db,owner,row.id);
  }
  if(!failed.length)throw fail(409,'NOT_FAILED','这条录音没有要重试的部分');
  const audio=audioStoreFor(env);
  if(!audio)throw fail(503,'AUDIO_STORE_UNAVAILABLE','临时音频库还没接上，这段先留在设备里');
  const queue=one?failed.slice(0,1):failed;
  if(queue.length)limitRecordingWrites(owner);
  let anyFailed=false,lastError='';
  for(const seg of queue) {
    if(!await claimSegment(db,row.id,seg.seq,{manual:!one}))continue;
    const bytes=seg.audio_key?await audio.get(seg.audio_key):new Uint8Array();
    const type=row.audio_type||'audio/webm';
    let transcript='',model='',error='';
    if(!bytes.byteLength)error='音频还没传上来';
    else {
      try {
        const minute=row.mode==='long'?Math.floor((seg.start_ms||0)/60000):undefined;
        const result=await transcribeAudio(db,env,new Blob([bytes],{type}),env.REVIEW_AI_FETCH||fetch,minute);
        const text=typeof result.text==='string'?result.text:'';
        transcript=text&&row.mode==='long'?stampTranscript([{transcript:text,start_ms:seg.start_ms||0,duration_ms:seg.duration_ms||0}]):text;
        model=result.model||'';
        if(!transcript)error='没有转出文字';
      } catch(caught) {error=caught?.status?caught.message:'转写失败';}
    }
    if(!transcript){anyFailed=true;lastError=error;}
    await writeRow(db,request,env,origin,store=>{
      store.queue('UPDATE matrix_recording_segments SET status=?,transcript=?,model=?,error=?,updated_at=? WHERE recording_id=? AND seq=?',
        transcript?'done':'failed',transcript||null,model||null,error||null,Date.now(),row.id,seg.seq);
      store.expectChange();
    });
  }
  const latest=await segmentsOf(db,row.id);
  const transcript=latest.map(seg=>seg.transcript).filter(Boolean).join('\n');
  const status=anyFailed||latest.some(seg=>seg.status!=='done')?'failed':row.mode==='long'?'transcribing':'done';
  await writeRow(db,request,env,origin,store=>{
    store.queue('UPDATE matrix_recordings SET status=?,error=?,transcript=?,updated_at=? WHERE id=? AND user_id=?',
      status,anyFailed?lastError:null,transcript||null,Date.now(),row.id,owner);
    store.expectChange();
  });
  if(status==='transcribing')return finishRecording(db,request,env,origin,owner,(await load(db,owner,row.id)).row);
  return load(db,owner,row.id);
}
async function dropAudio(env,id) {
  const audio=audioStoreFor(env);
  if(!audio)return true;
  try {await audio.removePrefix(id+':');return true;}
  catch {return false;}
}
async function purgeOld(db,env,owner) {
  const cutoff=Date.now()-KEEP_MS;
  const rows=(await db.prepare('SELECT id FROM matrix_recordings WHERE user_id=? AND deleted_at IS NOT NULL AND deleted_at<? ORDER BY deleted_at LIMIT 10').bind(owner,cutoff).all()).results;
  for(const row of rows) {
    if(!await dropAudio(env,row.id))continue;
    try {
      await mutate(db,async store=>{
        store.queue('DELETE FROM matrix_recording_segments WHERE recording_id=?',row.id);
        store.queue('DELETE FROM matrix_recordings WHERE id=? AND user_id=? AND deleted_at IS NOT NULL',row.id,owner);
        store.expectChange();
        return {actor:null,response:null};
      });
    } catch {/* 下一轮再删 */}
  }
}
async function expireNoteAudio(db,env,owner) {
  const cutoff=Date.now()-NOTE_AUDIO_MS;
  const rows=(await db.prepare("SELECT id FROM matrix_recordings WHERE user_id=? AND mode='note' AND audio_store IN ('buffer','r2') AND started_at<? ORDER BY started_at LIMIT 10").bind(owner,cutoff).all()).results;
  const now=Date.now();
  for(const row of rows) {
    if(!await dropAudio(env,row.id))continue;
    try {
      await mutate(db,async store=>{
        store.queue("UPDATE matrix_recordings SET audio_store='none',audio_bytes=0,audio_type=NULL,updated_at=? WHERE id=? AND user_id=? AND mode='note' AND audio_store IN ('buffer','r2')",now,row.id,owner);
        store.expectChange();
        return {actor:null,response:null};
      });
    } catch {/* 音频还在，不能标成已经删掉 */}
  }
}
async function listRecordings(db,request,env,origin,owner) {
  await purgeOld(db,env,owner);
  await expireNoteAudio(db,env,owner);
  const url=new URL(request.url);
  const mode=url.searchParams.get('mode')||'';
  const q=(url.searchParams.get('q')||'').trim();
  const before=url.searchParams.get('before')||'';
  const deleted=url.searchParams.get('deleted')==='1';
  if(mode&&!MODES.has(mode))throw fail(400,'VALIDATION_ERROR','没有这种录音');
  if(q.length>40)throw fail(400,'VALIDATION_ERROR','搜索词太长');
  if(before&&!/^\d{4}-\d{2}-\d{2}$/.test(before))throw fail(400,'VALIDATION_ERROR','翻页日期无效');
  // 自动重试必须发生在列表查询之前，否则这次响应还是旧的失败状态。
  // 只有带了 CSRF 或公开写入头才转写：普通跨站 GET 不能拿着 cookie 去花钥匙的钱。
  const staleAt=Date.now()-RETRY_GAP_MS;
  await db.prepare("UPDATE matrix_recording_segments SET status='failed',error='转写没有完成',updated_at=? WHERE status='transcribing' AND updated_at<? AND recording_id IN (SELECT id FROM matrix_recordings WHERE user_id=?)").bind(Date.now(),staleAt,owner).run();
  const sideEffect=request.headers.get('x-csrf-token')||request.headers.get('x-public-business')==='1';
  if(sideEffect) {
    const due=await db.prepare("SELECT id FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND status='failed' AND updated_at<? AND EXISTS (SELECT 1 FROM matrix_recording_segments WHERE recording_id=matrix_recordings.id AND status='failed' AND attempts<3) ORDER BY updated_at LIMIT 1").bind(owner,staleAt).first();
    if(due) {
      // 同源 GET 通常不带 Origin。自定义头已经挡住跨站请求，缺 Origin 时补上站点来源，校验才过得去。
      const headers=new Headers(request.headers);
      if(!headers.get('origin'))headers.set('origin',origin);
      const retryReq=new Request(request.url,{method:request.method,headers});
      try {await retryRecording(db,retryReq,env,origin,owner,(await load(db,owner,due.id)).row,{one:true});} catch {/* 列表照样返回，下一轮再试 */}
    }
  }
  const today=beijingDay(Date.now());
  const end=before?shiftDay(before,-1):today;
  const start=shiftDay(end,-29);
  const like='%'+q.replace(/[\\%_]/g,ch=>'\\'+ch)+'%';
  let sql='SELECT * FROM matrix_recordings WHERE user_id=?';
  const args=[owner];
  if(deleted){sql+=' AND deleted_at IS NOT NULL AND deleted_at>=?';args.push(Date.now()-KEEP_MS);}
  else {sql+=' AND deleted_at IS NULL AND business_day>=? AND business_day<=?';args.push(start,end);}
  if(mode){sql+=' AND mode=?';args.push(mode);}
  if(q){sql+=" AND (ifnull(title,'') LIKE ? ESCAPE '\\' OR ifnull(transcript,'') LIKE ? ESCAPE '\\')";args.push(like,like);}
  sql+=' ORDER BY business_day DESC, started_at DESC LIMIT 200';
  const rows=(await db.prepare(sql).bind(...args).all()).results;
  const counts=new Map();
  if(rows.length) {
    const marks=rows.map(()=>'?').join(',');
    for(const seg of (await db.prepare('SELECT recording_id,count(*) AS n FROM matrix_recording_segments WHERE recording_id IN ('+marks+') GROUP BY recording_id').bind(...rows.map(row=>row.id)).all()).results)
      counts.set(seg.recording_id,seg.n);
  }
  const days=[];
  for(const row of rows) {
    let group=days.find(item=>item.day===row.business_day);
    if(!group){group={day:row.business_day,label:dayGroupLabel(row.business_day,today),items:[]};days.push(group);}
    group.items.push(view(row,Array.from({length:counts.get(row.id)||0}),false));
  }
  const failed=(await db.prepare("SELECT count(*) AS n FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND status='failed'").bind(owner).first()).n;
  const more=!deleted&&(await db.prepare('SELECT id FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND business_day<? LIMIT 1').bind(owner,start).first());
  return json({days,failed_count:Number(failed)||0,more:Boolean(more),before:start});
}
async function createRecording(db,request,env,origin,owner) {
  const input=await bodyFor(request);
  keysOf(input,['id','mode','source','started_at','duration_ms','business_day','day_basis','title','transcript','note_entry_id','organize_md','drive_path']);
  if(typeof input.id!=='string'||!uuid.test(input.id)||!MODES.has(input.mode))throw fail(400,'VALIDATION_ERROR','请提供有效的录音编号和模式');
  const source=input.source||'web';
  if(!SOURCES.has(source))throw fail(400,'VALIDATION_ERROR','请提供有效的来源');
  if(!Number.isSafeInteger(input.started_at)||input.started_at<Date.UTC(2020,0,1)||input.started_at>Date.now()+5*60*1000)
    throw fail(400,'VALIDATION_ERROR','开录时间无效');
  const duration=input.duration_ms==null?0:input.duration_ms;
  if(!Number.isSafeInteger(duration)||duration<0||duration>LIMITS[input.mode])throw fail(400,'TOO_LONG','这段录音超过了这个模式的时长');
  const {day,basis}=dayChoice(input.started_at,input.business_day||null,input.day_basis||null);
  const report=desktopReport(input,source);
  const named=text(input.title,40,true);
  const transcript=report?report.transcript:input.mode==='note'?text(input.transcript,200000,true):null;
  if(!report&&input.mode!=='note'&&input.transcript)throw fail(400,'VALIDATION_ERROR','只有随手记可以自带转写');
  const noteId=input.note_entry_id||null;
  if(noteId&&(input.mode!=='note'||!uuid.test(noteId)))throw fail(400,'VALIDATION_ERROR','碎碎念编号无效');
  const existing=await db.prepare('SELECT * FROM matrix_recordings WHERE id=?').bind(input.id).first();
  if(existing) {
    if(existing.user_id!==owner)throw fail(404,'NOT_FOUND','没有这条录音');
    if(existing.mode!==input.mode||existing.started_at!==input.started_at)throw fail(409,'IDEMPOTENCY_CONFLICT','这条录音已经存在，内容不一致');
    return json(view(existing,await segmentsOf(db,existing.id),true));
  }
  // 桌面端报来的长录音音频在 Drive 里，不占临时音频库，缓存满了也照收。
  if(input.mode==='long'&&!report) {
    const audio=audioStoreFor(env);
    if(audio&&await audio.bytesUsed()>=cacheCeiling(env))throw fail(409,'AUDIO_CACHE_FULL','临时音频已经快满了，先等旧录音搬走再录长的');
  }
  const organized=report?desktopOrganized(report.markdown,named):null;
  const title=named||organized?.title||null;
  const now=Date.now();
  const status=transcript?'done':'recording';
  const drive=report?'done':input.mode==='note'?'none':'pending';
  await writeRow(db,request,env,origin,store=>{
    store.queue('INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,error,attempts,transcript,organized,note_entry_id,audio_store,audio_type,audio_bytes,drive_state,drive_path,version,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,NULL,0,?,?,?,?,?,0,?,?,1,?,?,NULL)',
      input.id,owner,input.mode,source,title,input.started_at,duration,day,basis,status,transcript,organized?JSON.stringify(organized):null,noteId,
      report?'drive':'none',report?'audio/mpeg':null,drive,report?report.drivePath:null,now,now);
    store.expectChange();
  });
  return json(view((await load(db,owner,input.id)).row,[],true));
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
    const bytes=await audio.get(seg.audio_key);
    if(bytes.byteLength)found.push({seg,bytes});
  }
  return found;
}
async function segmentAudioResponse(db,env,row,seq,header) {
  if(row.audio_store==='drive')throw fail(404,'AUDIO_ARCHIVED','音频已经搬到 Drive');
  if(!row.audio_store||row.audio_store==='none')throw fail(404,'AUDIO_MISSING','音频还没传上来');
  const seg=(await segmentsOf(db,row.id)).find(item=>item.seq===seq);
  const found=seg?await storedSegments(env,[seg]):[];
  if(!found.length)throw fail(404,'AUDIO_MISSING','音频还没传上来');
  return rangeResponse(found[0].bytes,row.audio_type||'application/octet-stream',header);
}
async function audioResponse(db,env,row,header) {
  if(row.audio_store==='drive')throw fail(404,'AUDIO_ARCHIVED','音频已经搬到 Drive');
  if(!row.audio_store||row.audio_store==='none')throw fail(404,'AUDIO_MISSING','音频还没传上来');
  const found=await storedSegments(env,await segmentsOf(db,row.id));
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
function syncItem(row,segments=[]) {
  const organized=organizedOf(row);
  const mine=segments.filter(seg=>seg.recording_id===row.id);
  const count=mine.length;
  const named=mine.map(seg=>({seq:seg.seq,start_ms:seg.start_ms||0,duration_ms:seg.duration_ms||0,bytes:Number(seg.bytes)||0,filename:audioName(row.audio_type,seg.seq,count)}));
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
function hashList(body) {
  if(body.segments==null)return null;
  if(!Array.isArray(body.segments)||body.segments.length<1||body.segments.length>24)throw fail(400,'VALIDATION_ERROR','分段校验和无效');
  const seen=new Set();
  for(const item of body.segments) {
    if(!item||typeof item!=='object'||Array.isArray(item)||!Number.isInteger(item.seq)||item.seq<1||seen.has(item.seq))
      throw fail(400,'VALIDATION_ERROR','分段校验和无效');
    if(typeof item.sha256!=='string'||!/^[a-f0-9]{64}$/.test(item.sha256))throw fail(400,'VALIDATION_ERROR','音频校验和无效');
    seen.add(item.seq);
  }
  return body.segments;
}
async function markArchived(db,owner,id,drivePath) {
  await mutate(db,async store=>{
    store.queue("UPDATE matrix_recordings SET drive_state='done',drive_path=?,audio_store='drive',updated_at=? WHERE id=? AND user_id=? AND status='done' AND deleted_at IS NULL",
      drivePath,Date.now(),id,owner);
    store.expectChange();
    return {actor:null,response:null};
  });
}
async function confirmArchived(db,env,owner,row,body) {
  const path=drivePathOf(body.drive_path);
  if(row.drive_state==='done'&&row.drive_path===path) {
    if(!await dropAudio(env,row.id))throw fail(500,'AUDIO_CLEANUP_FAILED','归档已记下，缓存还没删干净，请再确认一次');
    return json({id:row.id,drive_state:'done',drive_path:path,audio_store:'drive'});
  }
  if(row.drive_state==='done')throw fail(409,'DRIVE_PATH_CONFLICT','这条录音已经记过另一条 Drive 路径');
  if(row.deleted_at)throw fail(409,'DELETED','这条录音在最近删除里');
  if(row.status!=='done')throw fail(409,'NOT_READY','还没整理完，不能确认归档');
  const listed=hashList(body);
  if(!listed&&(typeof body.sha256!=='string'||!/^[a-f0-9]{64}$/.test(body.sha256)))throw fail(400,'VALIDATION_ERROR','音频校验和无效');
  const found=await storedSegments(env,await segmentsOf(db,row.id));
  if(!found.length)throw fail(409,'AUDIO_MISSING','缓存里已经没有这段音频');
  const hashes=found.map(item=>({seq:item.seg.seq,sha256:createHash('sha256').update(item.bytes).digest('hex')}));
  if(listed) {
    const got=new Map(listed.map(item=>[item.seq,item.sha256]));
    if(listed.length!==hashes.length||hashes.some(item=>got.get(item.seq)!==item.sha256))
      throw fail(409,'AUDIO_HASH_MISMATCH','音频校验和与缓存不一致');
  } else if(hashes.length!==1||hashes[0].sha256!==body.sha256) {
    throw hashes.length>1?fail(409,'AUDIO_SEGMENTED','多段录音要按段提交校验和'):fail(409,'AUDIO_HASH_MISMATCH','音频校验和与缓存不一致');
  }
  await markArchived(db,owner,row.id,path);
  if(!await dropAudio(env,row.id))throw fail(500,'AUDIO_CLEANUP_FAILED','归档已记下，缓存还没删干净，请再确认一次');
  return json({id:row.id,drive_state:'done',drive_path:path,audio_store:'drive'});
}
async function handleSync(db,request,route,env,origin) {
  const owner=dailyNotesOwner(env);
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
  await ensureRecordingSchema(db);
  await expireNoteAudio(db,env,owner);
  if(pending||diary) {
    const columns='id,mode,source,business_day,day_basis,title,duration_ms,audio_bytes,audio_type,drive_state,drive_path,started_at,transcript,organized';
    const sql=pending
      ?`SELECT ${columns} FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND mode IN ('diary','long') AND status='done' AND drive_state IN ('pending','failed') ORDER BY started_at`
      :`SELECT ${columns} FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND mode='diary' AND business_day=? AND status='done' ORDER BY started_at`;
    const rows=(await db.prepare(sql).bind(...(pending?[owner]:[owner,diary[1]])).all()).results;
    const ids=rows.map(item=>item.id);
    const segs=ids.length?(await db.prepare('SELECT recording_id,seq,start_ms,duration_ms,bytes FROM matrix_recording_segments WHERE recording_id IN ('+ids.map(()=>'?').join(',')+') ORDER BY seq').bind(...ids).all()).results:[];
    return json({items:rows.map(item=>syncItem(item,segs))});
  }
  const {row}=await load(db,owner,(syncAudio||audio||archived)[1]);
  if(row.mode==='note')throw fail(404,'NOT_FOUND','随手记不进 Drive');
  if(syncAudio)return segmentAudioResponse(db,env,row,Number(syncAudio[2]),request.headers.get('range'));
  if(audio)return audioResponse(db,env,row,request.headers.get('range'));
  let body;
  try {body=JSON.parse(new TextDecoder().decode(raw));} catch {throw fail(400,'VALIDATION_ERROR','归档回执无法读取');}
  keysOf(body,['drive_path','sha256','segments']);
  return confirmArchived(db,env,owner,row,body);
}
export async function handleRecordings(db,request,route,env,origin) {
  if(route.startsWith('/recording-sync'))return handleSync(db,request,route,env,origin);
  await ensureRecordingSchema(db);
  const {owner}=await editor(db,request,env,origin,!['GET','HEAD'].includes(request.method));
  if(route==='/recordings'&&request.method==='GET')return listRecordings(db,request,env,origin,owner);
  if(route==='/recordings'&&request.method==='POST')return createRecording(db,request,env,origin,owner);
  const one=/^\/recordings\/([0-9a-f-]{36})$/i.exec(route);
  const segmentAudio=/^\/recordings\/([0-9a-f-]{36})\/segments\/(\d+)\/audio$/i.exec(route);
  const segment=/^\/recordings\/([0-9a-f-]{36})\/segments\/(\d+)$/i.exec(route);
  const action=/^\/recordings\/([0-9a-f-]{36})\/(finish|retry|restore|audio)$/i.exec(route);
  const id=(one||segmentAudio||segment||action)?.[1];
  if(!id)throw fail(404,'NOT_FOUND','录音接口不存在');
  if(new URL(request.url).search&&!(one&&request.method==='GET'))throw fail(400,'VALIDATION_ERROR','不接受查询参数');
  const loaded=await load(db,owner,id);
  if(segmentAudio) {
    if(request.method!=='GET')throw fail(404,'NOT_FOUND','录音接口不存在');
    return segmentAudioResponse(db,env,loaded.row,Number(segmentAudio[2]),request.headers.get('range'));
  }
  if(segment) {
    if(request.method!=='PUT')throw fail(404,'NOT_FOUND','录音接口不存在');
    const saved=await putSegment(db,request,env,origin,owner,loaded.row,Number(segment[2]));
    return json(view(saved.row,saved.segments,true));
  }
  if(action?.[2]==='audio'&&request.method==='GET')return audioResponse(db,env,loaded.row,request.headers.get('range'));
  if(action?.[2]==='finish'&&request.method==='POST') {
    const saved=await finishRecording(db,request,env,origin,owner,loaded.row);
    return json(view(saved.row,saved.segments,true));
  }
  if(action?.[2]==='retry'&&request.method==='POST') {
    const saved=await retryRecording(db,request,env,origin,owner,loaded.row);
    return json(view(saved.row,saved.segments,true));
  }
  if(action?.[2]==='restore'&&request.method==='POST') {
    if(!loaded.row.deleted_at)throw fail(409,'NOT_DELETED','这条录音不在最近删除里');
    if(Date.now()-loaded.row.deleted_at>KEEP_MS)throw fail(410,'EXPIRED','已经超过 30 天，找不回来了');
    await writeRow(db,request,env,origin,store=>{
      store.queue('UPDATE matrix_recordings SET deleted_at=NULL,version=version+1,updated_at=? WHERE id=? AND user_id=? AND deleted_at IS NOT NULL',Date.now(),id,owner);
      store.expectChange();
    });
    const saved=await load(db,owner,id);
    return json(view(saved.row,saved.segments,true));
  }
  if(one&&request.method==='GET')return json(view(loaded.row,loaded.segments,true));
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
    });
    const saved=await load(db,owner,id);
    return json(view(saved.row,saved.segments,true));
  }
  if(one&&request.method==='DELETE') {
    const input=await bodyFor(request);
    keysOf(input,['version']);
    if(!Number.isSafeInteger(input.version)||input.version!==loaded.row.version)throw fail(409,'VERSION_CONFLICT','录音已更新，请刷新后再改');
    const now=Date.now();
    await writeRow(db,request,env,origin,store=>{
      store.queue('UPDATE matrix_recordings SET deleted_at=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=? AND deleted_at IS NULL',now,now,id,owner,input.version);
      store.expectChange();
    });
    const saved=await load(db,owner,id);
    return json(view(saved.row,saved.segments,true));
  }
  throw fail(404,'NOT_FOUND','录音接口不存在');
}
