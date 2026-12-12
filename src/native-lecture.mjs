// Only the opt-in Android protocol gets the higher limits and the free-only model path.
// Keep this marker across retries from old pages, which send no Android headers.
import {fail} from './security.mjs';
import {ORGANIZE_SYSTEM} from './recording-organize.mjs';

export const LECTURE_MS=180*60000, LECTURE_FILES=64;
export const FREE_WAIT='原声已保留，等待免费额度';
export const LECTURE_DDL=`CREATE TABLE IF NOT EXISTS matrix_recording_lectures (
  recording_id TEXT PRIMARY KEY REFERENCES matrix_recordings(id) ON DELETE CASCADE,
  final_count INTEGER
)`;
export const lectureCapable=env=>env.RECORDING_LIBRARY==='1'&&Boolean(env.RECORDING_AUDIO)&&env.ANDROID_LONG_RECORDING!=='0';
export const lectureJoin=' LEFT JOIN matrix_recording_lectures l ON l.recording_id=r.id ';
export const lectureColumns='l.recording_id AS lecture,l.final_count';
export const fileLimit=row=>row.lecture?LECTURE_FILES:24;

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
async function freeRun(env,model,input) {
  if(env.RECORDING_AI_HARD_FREE==='1'&&env.RECORDING_FREE_AI?.run) {
    try {
      const result=await env.RECORDING_FREE_AI.run(model,input);
      if(result&&!result.error)return result;
    } catch { /* Rate limits and provider errors leave the original in storage. */ }
  }
  throw fail(429,'FREE_WAIT',FREE_WAIT);
}
export async function transcribeLecture(env,bytes) {
  const model='@cf/openai/whisper-large-v3-turbo';
  const result=await freeRun(env,model,{audio:Buffer.from(bytes).toString('base64'),language:'zh',vad_filter:true});
  if(typeof result.text!=='string')throw fail(503,'FREE_WAIT',FREE_WAIT);
  return {text:result.text,model};
}
export async function organizeLecture(env,source) {
  const result=await freeRun(env,'@cf/meta/llama-3.3-70b-instruct-fp8-fast',{
    messages:[{role:'system',content:ORGANIZE_SYSTEM},{role:'user',content:source}],max_tokens:4000,
  });
  return {text:result.response};
}
