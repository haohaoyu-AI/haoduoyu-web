// Only the opt-in Android protocol gets the higher limits and the free-only model path.
// Keep this marker across retries from old pages, which send no Android headers.
import {fail} from './security.mjs';
import {ORGANIZE_SYSTEM,parseOrganized} from './recording-organize.mjs';

export const LECTURE_MS=180*60000, LECTURE_FILES=64;
export const FREE_WAIT='原声已保留，等待免费额度';
export const LECTURE_DDL=`CREATE TABLE IF NOT EXISTS matrix_recording_lectures (
  recording_id TEXT PRIMARY KEY REFERENCES matrix_recordings(id) ON DELETE CASCADE,
  final_count INTEGER
)`;
export const lectureCapable=env=>env.RECORDING_LIBRARY==='1'&&Boolean(env.RECORDING_AUDIO)&&env.ANDROID_LONG_RECORDING!=='0';
export const lectureJoin=' LEFT JOIN matrix_recording_lectures l ON l.recording_id=r.id ';
export const lectureColumns='l.recording_id AS lecture,l.final_count';
// 回退包：新版网页长录音 2 分钟一段（3 小时 86 段），手机里还没传完的段照收，所以网页录音也收到 96 段。
export const WEB_FILES=96;
export const fileLimit=row=>row.lecture?LECTURE_FILES:WEB_FILES;

export function checkLectureFiles(row,segments,count) {
  if(!Number.isInteger(count)||count<1||count>LECTURE_FILES||count!==segments.length||
    row.final_count!=null&&row.final_count!==count)throw fail(409,'AUDIO_INCOMPLETE','请等录音上传完');
  let end=0;
  for(const [i,seg] of segments.entries()) {
    if(seg.seq!==i+1||seg.start_ms!==end||seg.status==='recording'||seg.status==='transcribing')
      throw fail(409,'AUDIO_INCOMPLETE','请等录音上传完');
    end+=seg.duration_ms;
  }
  if(end>LECTURE_MS)throw fail(400,'TOO_LONG','录音已满 3 小时');
}

// Dedicated Workers AI binding, enabled ONLY on a verified hard-capped Free account.
// No use of the site's paid key list on failure, including manual and automatic retries.
export const LECTURE_TRANSCRIBE_RETRY='原声已保留，转文字未完成，请稍后重试';
export const LECTURE_SUMMARY_RETRY='原文已保留，整理未完成，请稍后重试';

async function freeRun(env,model,input,retry) {
  if(env.RECORDING_AI_HARD_FREE!=='1'||typeof env.RECORDING_FREE_AI?.run!=='function')
    throw fail(429,'FREE_WAIT',FREE_WAIT);
  try {
    const result=await env.RECORDING_FREE_AI.run(model,input);
    if(result&&!result.error)return result;
    throw result?.error;
  } catch(error) {
    // Do not keep reporting a permanent input/format failure as a depleted allowance.
    if(Number(error?.status)===429||[3036,3040].includes(Number(error?.code))||
      /\b(3036|3040|429)\b|free allocation|rate limit/i.test(error?.message||String(error)))
      throw fail(429,'FREE_WAIT',FREE_WAIT);
    throw fail(503,'LECTURE_MODEL_ERROR',retry);
  }
}

export async function transcribeLecture(env,bytes) {
  const model='@cf/openai/whisper-large-v3-turbo';
  const result=await freeRun(env,model,{audio:Buffer.from(bytes).toString('base64'),language:'zh',vad_filter:true},LECTURE_TRANSCRIBE_RETRY);
  if(typeof result.text!=='string')throw fail(503,'LECTURE_MODEL_ERROR',LECTURE_TRANSCRIBE_RETRY);
  return {text:result.text,model};
}

// GLM-4.7-Flash has 131072 tokens of context. Bound input by UTF-8 BYTES, even for
// English or unusual Unicode. Reserve the rest for chat framing, instructions and output.
// The normal source is already one short, timestamped phrase per line.
const INPUT_BYTES=116000;
function batches(source) {
  if(Buffer.byteLength(source)<=INPUT_BYTES)return [source];
  const groups=[];
  let current='',size=0;
  function add(unit) {
    const bytes=Buffer.byteLength(unit);
    if(size+bytes>INPUT_BYTES) {groups.push(current);current='';size=0;}
    current+=unit;size+=bytes;
  }
  for(const line of source.split(/(?<=\n)/u)) {
    if(Buffer.byteLength(line)>INPUT_BYTES) {for(const char of line)add(char);}
    else add(line);
  }
  if(current)groups.push(current);
  return groups;
}

async function lectureSummary(env,source,partial) {
  const result=await freeRun(env,'@cf/zai-org/glm-4.7-flash',{
    messages:[{role:'system',content:ORGANIZE_SYSTEM+(partial?'只总结本批，供全课整理。one_line 最多40字，points 最多4条，outline 最多6条，逐条不超过36字，保留原时间和末尾要点。quotes 用空数组。务必写完 JSON。':'请覆盖整堂课，包括最后的内容。')},
      {role:'user',content:source}],
    max_completion_tokens:partial?1400:4000,chat_template_kwargs:{enable_thinking:false},
    response_format:{type:'json_object'},temperature:0.2,
  },LECTURE_SUMMARY_RETRY);
  // Workers AI serves this model using the chat completions schema. Some bindings also
  // return a direct response, or an already decoded JSON object when JSON mode is used.
  const choice=result.choices?.[0];
  const content=choice?.message?.content??result.response;
  const parsed=parseOrganized(typeof content==='string'?content:JSON.stringify(content),source);
  if(choice?.finish_reason==='length'||result.finish_reason==='length'||!parsed||!(parsed.one_line||parsed.points.length||parsed.outline.length))
    throw fail(503,'LECTURE_MODEL_ERROR',LECTURE_SUMMARY_RETRY);
  return parsed;
}

export async function organizeLecture(env,source) {
  let groups=batches(source);
  while(groups.length>1) {
    const notes=[];
    for(const group of groups) {
      const part=await lectureSummary(env,group,true);
      // Only feed bounded, validated fields to the next level. Keep original times for seeking.
      notes.push([part.title,part.one_line,...part.points,...part.outline.map(o=>'['+o.at+'] '+o.text),...part.quotes].join('\n'));
    }
    groups=batches(notes.join('\n\n'));
  }
  // The authoritative transcript is never replaced by these intermediate notes.
  return {text:JSON.stringify(await lectureSummary(env,groups[0],false))};
}
