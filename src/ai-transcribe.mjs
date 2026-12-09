import {withKeys,checkedFetch} from './ai-keys.mjs';
import {fail} from './security.mjs';

export const audioFiles={'audio/mpeg':'recording.mp3','audio/mp4':'recording.m4a','audio/webm':'recording.webm','audio/ogg':'recording.ogg','audio/wav':'recording.wav'};
export async function transcribeAudio(db,env,audio,fetcher,startMinute) {
  const prompt='中文语音速记，按原话顺序转写，保留应答、否定、自我纠正和数字，听不清标注。'+
    (startMinute===undefined?'':'请按分:秒标注时间，整段起点为 '+startMinute+':00。');
  return withKeys(db,env,'audio',async ({type,key})=>{
    const init={method:'POST',signal:AbortSignal.timeout(180000)};
    let model,response,text;
    if(type==='openai'){
      model=env.OPENAI_TRANSCRIBE_MODEL||'gpt-4o-transcribe';
      const form=new FormData();form.set('file',audio,audioFiles[audio.type]);form.set('model',model);form.set('language','zh');form.set('prompt',prompt);
      response=await checkedFetch(fetcher,'https://api.openai.com/v1/audio/transcriptions',{...init,headers:{Authorization:'Bearer '+key},body:form});
      if(response.ok)text=(await response.json()).text;
    }else{
      model=env.GEMINI_FLASH_MODEL||'gemini-3.1-flash-lite';
      response=await checkedFetch(fetcher,'https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':generateContent',
        {...init,headers:{'x-goog-api-key':key,'Content-Type':'application/json'},body:JSON.stringify({contents:[{parts:[{text:prompt+'只返回转写正文。'},
          {inline_data:{mime_type:audio.type,data:Buffer.from(await audio.arrayBuffer()).toString('base64')}}]}],generationConfig:{maxOutputTokens:8192}})});
      if(response.ok){
        const first=(await response.json()).candidates?.[0];
        if(first?.finishReason==='STOP')text=first.content?.parts?.filter(p=>!p.thought).map(p=>p.text||'').join('');
      }
    }
    if(typeof text!=='string'||text.includes(key))throw fail(502,'SPEECH_UPSTREAM_ERROR','长录音识别失败，请稍后再试。');
    return {text:text.trim(),model};
  });
}
