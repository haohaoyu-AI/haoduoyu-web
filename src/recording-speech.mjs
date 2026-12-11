// 保存原始分段，较长的文件只为识别临时拆包。每个窗口都是可独立解码的音频。
import {recognizeGoogleSpeech} from './speech-transcribe.mjs';
import {fail} from './security.mjs';
import {NO_SPEECH} from '../shared/recording-level.mjs';

export const UNCLEAR='没听清，点重试';
const provider='google-long';
const MAX_REQUEST_BYTES=7_000_000;
const MIN_CONFIDENCE=0.75;

// 两个声学模型在同一段音频上互证。重复、很短和很轻都不是拒收条件。
function comparable(text) {return Array.from(text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,''));}
function agrees(first,second) {
  const a=comparable(first),b=comparable(second);
  if(!a.length||!b.length)return false;
  if(Math.min(a.length,b.length)<=2)return a.join('')===b.join('');
  const pairs=xs=>xs.slice(1).map((x,i)=>xs[i]+x);
  const counts=new Map();
  for(const pair of pairs(a))counts.set(pair,(counts.get(pair)||0)+1);
  let shared=0;
  for(const pair of pairs(b))if(counts.get(pair)>0){shared++;counts.set(pair,counts.get(pair)-1);}
  return 2*shared/(a.length+b.length-2)>=0.65;
}
async function alternatives(env,bytes,model,confidence) {
  const {data}=await recognizeGoogleSpeech(bytes,env,env.SPEECH_FETCH||fetch,{
    model,features:confidence?{enableWordConfidence:true,enableWordTimeOffsets:true}:{},splitLong:true,
  });
  if(!data||typeof data!=='object'||(!Array.isArray(data.results)&&!data.metadata))
    throw fail(502,'SPEECH_UPSTREAM_ERROR','语音识别返回结果无法解析');
  const items=[];
  for(const result of data.results||[]) {
    const best=result?.alternatives?.[0];
    if(result?.languageCode&&(!best||typeof best==='object'&&!Object.keys(best).length))continue;
    if(typeof best?.transcript!=='string')throw fail(502,'SPEECH_UPSTREAM_ERROR','语音识别返回结果无法解析');
    if(best.transcript.trim())items.push(best);
  }
  return items;
}
async function recognizeWindow(env,bytes,offset=0) {
  const audio=Buffer.from(bytes);
  const items=await alternatives(env,audio,'long',true);
  const confirmed=await alternatives(env,audio,'chirp_3',false);
  if(!items.length&&!confirmed.length)return {model:provider+':empty',error:NO_SPEECH};
  const uncertain={model:provider+':uncertain',error:UNCLEAR};
  if(items.some(item=>!Number.isFinite(item.confidence)||item.confidence<MIN_CONFIDENCE))return uncertain;
  const transcript=items.map(item=>item.transcript.trim()).join('');
  if(!agrees(transcript,confirmed.map(item=>item.transcript).join('')))return uncertain;
  const toMs=value=>Math.round(parseFloat(value)*1000)||0;
  const passages=items.filter(item=>item.words?.length).map(item=>{
    const start=toMs(item.words[0].startOffset),end=toMs(item.words.at(-1).endOffset);
    return {transcript:item.transcript,start_ms:offset+start,duration_ms:Math.max(0,end-start)};
  });
  return {model:provider+':speech',transcript,passages:passages.length===items.length?passages:[]};
}

export async function assessRecordingSpeech(env,bytes,renew) {
  const {longerThanSync,recognitionWindows}=await import('./recording-media.mjs');
  if(bytes.length<=MAX_REQUEST_BYTES&&!await longerThanSync(bytes)) {
    try {return await recognizeWindow(env,bytes);}
    catch(error) {if(error.code!=='SPEECH_NEEDS_SPLIT')throw error;}
  }
  const texts=[],passages=[];
  for await(const window of recognitionWindows(bytes,MAX_REQUEST_BYTES)) {
    await renew();
    const result=await recognizeWindow(env,window.bytes,window.startMs);
    if(result.error===UNCLEAR)return result;
    if(result.transcript) {
      texts.push(result.transcript);
      passages.push(...(result.passages.length?result.passages:[{transcript:result.transcript,start_ms:window.startMs,duration_ms:0}]));
    }
  }
  return texts.length?{model:provider+':speech',transcript:texts.join(''),passages}:{model:provider+':empty',error:NO_SPEECH};
}
