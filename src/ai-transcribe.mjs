import {answerError,withKeys,checkedFetch,turnedDown} from './ai-keys.mjs';
import {speechWords,wordsLine} from './speech-extras.mjs';

export const audioFiles={'audio/mpeg':'recording.mp3','audio/mp4':'recording.m4a','audio/webm':'recording.webm','audio/ogg':'recording.ogg','audio/wav':'recording.wav'};

const recordingInstructions='只转写实际听到的人说的话，保留短句和轻声。没有人说话时返回空文本，不写声音描述。';
const timeInstructions='请按分:秒标注时间，整段起点为 ';
const outputInstructions='只返回转写正文。';

const normalize=value=>value.replace(/\d{1,3}[:：]\d{2}(?:[:：]\d{2})?/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
// 转写服务曾把整句或前半句提示词当成原话。忽略时间码、标点和少量错字，但保留短应答。
function promptEcho(text,instructions) {
  const words=normalize(text);
  if(words.length<6)return false;
  const source=normalize(instructions);
  let misses=0;
  for(let i=1;i<words.length;i++) {
    if(!source.includes(words.slice(i-1,i+1))&&++misses>(words.length-1)*0.2)return false;
  }
  return true;
}
// 带了常用词时：本人可能真的只说了一两个常用词，不能当成照抄丢掉。照抄了说明，或把大半个词表念了一遍才算。
function hintEcho(text,source,words) {
  if(!promptEcho(text,source))return false;
  if(!words.length)return true;
  let rest=text,heard=0;
  for(const word of [...words].sort((a,b)=>b.length-a.length))if(rest.includes(word)){heard++;rest=rest.replaceAll(word,' ');}
  return normalize(rest).length>=6||heard>=3&&heard*2>=words.length;
}
// 没人说话时，文件模型常返回整句片尾词。
export function stockOutro(text) {
  const words=text.replace(/\[\d{1,3}:\d{2}(?::\d{2})?\]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
  return /^(?:谢谢观看|请不吝点赞订阅(?:转发打赏支持明镜与点点栏目)?|字幕由.{1,32}提供)$/u.test(words);
}
export function cleanRecordingTranscript(text) {
  return promptEcho(text,recordingInstructions+timeInstructions+outputInstructions)?'':text.trim();
}
// 不知道多长时，按很低的码率（每秒 3000 字节）从文件大小往长里估，只用来估价：宁可多算，不当成没花钱。
const guessedSeconds=audio=>(audio.byteLength??audio.size)/3000;
export async function transcribeAudio(db,env,audio,fetcher,startMinute,{recordingType,maxAttempts=recordingType?1:2,timeoutMs=180000,seconds,singleAttempt=false}={}) {
  const words=await speechWords(db,env),hint=wordsLine(words);
  const instructions=(recordingType?recordingInstructions:'中文语音速记，按原话顺序转写，保留应答、否定、自我纠正和数字，听不清标注。')+
    (startMinute===undefined?'':timeInstructions+startMinute+':00。');
  // 只许试一把的请求有总时限：换到下一家时只用剩下的时间。
  const endsAt=Date.now()+timeoutMs;
  return withKeys(db,env,'audio',async ({type,key},chosen)=>{
    const init={method:'POST',signal:AbortSignal.timeout(maxAttempts===1?Math.max(1,Math.min(timeoutMs,endsAt-Date.now())):timeoutMs)};
    let model,response,text,used={seconds,guess_seconds:guessedSeconds(audio)};
    if(type==='openai'){
      model=chosen||env.OPENAI_TRANSCRIBE_MODEL||'gpt-4o-transcribe';
      let body,headers={Authorization:'Bearer '+key};
      if(recordingType) {
        // 直接发送已校验的字节，避免再复制整段音频。
        const boundary='recording-'+crypto.randomUUID(), line='--'+boundary+'\r\nContent-Disposition: form-data; name="';
        const field=(name,value)=>line+name+'"\r\n\r\n'+value+'\r\n';
        const prefix=field('model',model)+field('language','zh')+(hint?field('prompt',hint):'')+line+'file"; filename="'+audioFiles[recordingType]+'"\r\nContent-Type: '+recordingType+'\r\n\r\n';
        body=new ReadableStream({start(controller) {
          const encode=new TextEncoder();
          controller.enqueue(encode.encode(prefix));
          controller.enqueue(audio);
          controller.enqueue(encode.encode('\r\n--'+boundary+'--\r\n'));
          controller.close();
        }});
        headers['Content-Type']='multipart/form-data; boundary='+boundary;
      } else {
        body=new FormData();body.set('file',audio,audioFiles[audio.type]);body.set('model',model);body.set('language','zh');
        body.set('prompt',instructions+hint);
      }
      response=await checkedFetch(fetcher,'https://api.openai.com/v1/audio/transcriptions',{...init,headers,body});
      if(response.ok) {
        const data=await response.json();
        text=data.text;
        const {usage}=data;
        if(usage?.type==='duration'&&usage.seconds>0)used={seconds:usage.seconds};
        else if(usage?.type==='tokens')used={...used,input_tokens:usage.input_tokens,output_tokens:usage.output_tokens,
          audio_tokens:usage.input_token_details?.audio_tokens};
      }
    }else{
      model=chosen||env.GEMINI_FLASH_MODEL||'gemini-3.1-flash-lite';
      response=await checkedFetch(fetcher,'https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':generateContent',
        {...init,headers:{'x-goog-api-key':key,'Content-Type':'application/json'},body:JSON.stringify({contents:[{parts:[{text:instructions+hint+outputInstructions},
          {inline_data:{mime_type:recordingType||audio.type,data:(recordingType?Buffer.from(audio.buffer,audio.byteOffset,audio.byteLength):Buffer.from(await audio.arrayBuffer())).toString('base64')}}]}],generationConfig:{maxOutputTokens:8192}})});
      if(response.ok){
        const data=await response.json(),first=data.candidates?.[0],usage=data.usageMetadata;
        used={seconds,input_tokens:usage?.promptTokenCount,output_tokens:(usage?.candidatesTokenCount||0)+(usage?.thoughtsTokenCount||0),
          audio_tokens:usage?.promptTokensDetails?.find(part=>part.modality==='AUDIO')?.tokenCount};
        if(first?.finishReason==='STOP')text=first.content?.parts?.filter(p=>!p.thought).map(p=>p.text||'').join('');
      }
    }
    // 当场拒绝的没花钱；答了却用不上的照样记账。
    if(typeof text!=='string'||text.includes(key))throw answerError('SPEECH_UPSTREAM_ERROR','长录音识别失败，请稍后再试。',
      response.ok?{aiUsage:{model,...used}}:turnedDown(response.status));
    // 没人说话时，服务有时会把常用词照抄一遍。
    return {text:!recordingType&&hintEcho(text,instructions+hint+outputInstructions,words)||hint&&hintEcho(text,hint,words)?'':text.trim(),model,
      aiUsage:{model,...used}};
  },'openai',maxAttempts,{feature:'transcribe',singleAttempt});
}
