// 长录音的云端字幕（主人在「API 管理」里打开才有，默认关）。录音的还是手机自己那一份；手机把同一份声音也交给页面，页面经 WebRTC 直接
// 发给 OpenAI。网站只做三件事：开关和上限没拦才给连、发一张连接凭据、把真正连着的时长记进用量。
// 时长由页面报：同一次连接报的是「到现在一共几秒」，重发、乱序都不会多算；一分钟报一次，关掉时再报一次。
import {randomUUID} from 'node:crypto';
import {bodyFor,fail} from './security.mjs';
import {storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {limitNoteWrites,noteEditor} from './public-note-access.mjs';
import {readProviderSettings} from './ai-provider-settings.mjs';
import {cappedAccounts,recordUsage,usageKey} from './ai-usage.mjs';
import {connectSpeech,realtimeTranscriptionSession,speechOffer} from './speech-realtime.mjs';

export const CAPTION_MODEL='gpt-live-transcribe';
// 官方文档：一次实时会话最长 60 分钟。页面 50 分钟就换一条；报上来的时长也按这个封顶。
const SESSION_MAX_S=3600,GRACE_S=5;
const PREFIX='ai-captions:',SESSION=/^(\d{4}-\d{2})\.[0-9a-f-]{36}$/;
const json=data=>Response.json({data},{headers:{'Cache-Control':'no-store'}});
const monthRow=now=>PREFIX+beijingDay(now).slice(0,7);
/** 这个月（北京时间）云端字幕连着的总秒数。 */
export async function captionSeconds(store,now=Date.now()) {
  const row=await store.get("SELECT json_extract(detail_json,'$.sec') sec FROM audit WHERE id=?",monthRow(now));
  return Number(row?.sec)||0;
}
/** 现在能不能用。stop：off 开关关着，minutes 到了每月小时数，cap 到了 OpenAI 的每月花费上限；能用是 null。 */
async function captionState(db,now=Date.now()) {
  const settings=await readProviderSettings(db),{on,hours}=settings.cloud_captions;
  if(!on)return {on:false,stop:'off',remaining_seconds:0};
  const [used,capped]=await Promise.all([captionSeconds(storeFor(db),now),cappedAccounts(db,settings,now)]);
  const left=Math.max(0,Math.round(hours*3600-used)),stop=!left?'minutes':capped.has('openai')?'cap':null;
  return {on:true,stop,remaining_seconds:stop?0:left};
}
/** 直接建成 gpt-live-transcribe：边说边出字，不带停顿检测，页面自己在停顿处提交。写法不收就一级级退：不带常用词、只写模型名、
 *  最后按按住说话那条一直在用的写法建（basic），页面连上后再请它换模型。 */
function captionSessions(words) {
  const live=more=>realtimeTranscriptionSession({OPENAI_REALTIME_TRANSCRIBE_MODEL:CAPTION_MODEL},more),full=live();
  if(words.length)full.audio.input.transcription.keywords=words;
  return [{kind:'full',session:full},...(words.length?[{kind:'plain',session:live()}]:[]),{kind:'minimal',session:live({minimal:true})},
    {kind:'basic',session:realtimeTranscriptionSession()}];
}
async function openSession(db,entry,now=Date.now()) {
  const id=monthRow(now),session=id.slice(PREFIX.length)+'.'+randomUUID(),mine={k:usageKey(entry.id),at:now,s:0};
  await db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    detail_json=json_set(matrix_audit.detail_json,?,json(?))`).bind(id,'ai-settings','ai-captions.month',id,
    JSON.stringify({sec:0,live:{[session]:mine}}),new Date(now).toISOString(),`$.live."${session}"`,JSON.stringify(mine)).run();
  return session;
}
/** 记下这条连接到现在一共多少秒，只加上次以后多出来的。上个月开始的连接，时长算在上个月。 */
async function reportSeconds(db,session,seconds,now=Date.now()) {
  const month=SESSION.exec(session)?.[1],id=PREFIX+month,path=`$.live."${session}"`;
  // 每分钟报的和关掉时报的可能同时到，只有一份改得动；另一份重新读一遍，把多出来的那几秒补上，不能丢。
  for(let tries=0;tries<5;tries++) {
    const row=month&&await storeFor(db).get('SELECT json_extract(detail_json,?) live FROM audit WHERE id=?',path,id);
    if(!row?.live)throw fail(404,'NOT_FOUND','没有这次字幕');
    const {k,at,s:before}=JSON.parse(row.live),total=Math.min(seconds,SESSION_MAX_S,Math.ceil((now-at)/1000)+GRACE_S);
    if(total<=before)return;
    const saved=await db.prepare(`UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.sec',coalesce(json_extract(detail_json,'$.sec'),0)+?,?,?)
      WHERE id=? AND json_extract(detail_json,?)=?`).bind(total-before,path+'.s',total,id,path+'.s',before).run();
    if(!saved.meta.changes)continue;
    await recordUsage(db,{type:'openai',id:k},{model:CAPTION_MODEL,seconds:total-before,calls:before?0:1},now);
    return;
  }
  throw fail(503,'BUSY','时长没记上，请再报一次'); // 页面会留着这个数，下次再报
}
export async function handleSpeechCaptions(db,request,route,env,origin) {
  if(new URL(request.url).search)throw fail(400,'VALIDATION_ERROR','不接受查询参数');
  const {method}=request,owner=dailyNotesOwner(env);
  if(route==='/speech/captions'&&method==='POST') {
    const arrivedAt=Date.now(),sdp=await speechOffer(db,request,env,origin),state=await captionState(db);
    if(state.stop)throw fail(409,'CAPTIONS_'+state.stop.toUpperCase(),{off:'云端字幕没打开',minutes:'本月云端字幕已用满',cap:'OpenAI 到了每月上限'}[state.stop]);
    limitNoteWrites(owner,'speech-captions');
    return connectSpeech(db,env,sdp,arrivedAt,captionSessions,async entry=>({headers:{'X-Haoduoyu-Caption-Session':await openSession(db,entry),
      'X-Haoduoyu-Caption-Remaining':String(state.remaining_seconds)}}));
  }
  const read=route==='/speech/captions'&&method==='GET';
  if(!read&&!(route==='/speech/captions/usage'&&method==='POST'))throw fail(404,'NOT_FOUND','接口不存在');
  if(!await noteEditor(storeFor(db),request,owner,env,'speech',origin,{write:!read}))throw fail(401,'UNAUTHORIZED','请先登录');
  if(!read) {
    const {session,seconds,...more}=await bodyFor(request);
    if(Object.keys(more).length||typeof session!=='string'||!Number.isInteger(seconds)||seconds<0||seconds>86400)throw fail(400,'VALIDATION_ERROR','请求内容无效');
    await reportSeconds(db,session,seconds);
  }
  return json(await captionState(db));
}
