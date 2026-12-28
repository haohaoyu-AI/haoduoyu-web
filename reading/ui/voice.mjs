// 按住说话，松开变成字。走站内已有的转写接口，登录校验和用量保护都在那边；这里不另开通道。
// 只在按住时开麦，一次最多 55 秒。没转成时原声留在这个窗口里，可以再试，不重复录。
import {el} from './common.mjs';

const types=['audio/webm;codecs=opus','audio/webm','audio/mp4','audio/ogg;codecs=opus'];
export const canSpeak=()=>typeof MediaRecorder==='function'&&!!navigator.mediaDevices?.getUserMedia;
async function transcribe(blob,length,csrf,signal){
  const controller=new AbortController(),stop=()=>controller.abort();
  signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,95000);
  try{
    const response=await fetch('/api/v1/speech/transcribe',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,body:blob,
      headers:{Accept:'application/json','Content-Type':blob.type.split(';')[0],'X-Audio-Duration-Ms':String(Math.round(length)),'X-CSRF-Token':csrf}});
    const result=await response.json().catch(()=>null);
    const text=result?.data?.text;
    if(response.ok&&typeof text==='string')return text.trim();
    const reason=result?.error?.message;
    throw Object.assign(new Error(typeof reason==='string'&&/[㐀-鿿]/u.test(reason)?reason:'这次没有转成文字'),{friendly:true});
  }catch(error){
    if(signal.aborted||error.friendly)throw error;
    throw new Error(controller.signal.aborted?'转文字太久没有回来':'没有传上去，请检查网络');
  }finally{clearTimeout(timer);signal.removeEventListener('abort',stop);}
}
/** onText 收到转好的原话。返回要放进页面的一小块：按钮和一句状态。 */
export function speakButton({signal,csrf,check,onText}){
  const box=el('div',null,'speak'),hold=el('button','按住说话','line speak-hold'),status=el('span','','speak-state');
  hold.type='button';
  status.setAttribute('role','status');
  box.append(hold,status);
  let down=false,busy=false,kept=null;
  const say=text=>{status.replaceChildren(text);};
  async function send(){
    busy=true;hold.disabled=true;say('正在转成文字…');
    try{
      const token=await check(signal)?csrf():null;
      if(!token)throw new Error('暂时无法确认登录，这段还没有发出');
      const text=await transcribe(kept.blob,kept.length,token,signal);
      if(signal.aborted)return;
      kept=null;
      if(text)onText(text);
      say(text?'':'没有听到说话，再说一次');
    }catch(error){
      if(signal.aborted)return;
      const again=el('button','再试一次','text-button');
      again.type='button';
      again.onclick=()=>void send();
      status.replaceChildren(error.message+' ',again);
    }finally{busy=false;hold.disabled=false;}
  }
  async function start(){
    if(down||busy||signal.aborted)return;
    down=true;kept=null;say('');
    let stream;
    try{stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});}
    catch{down=false;return say('没有拿到麦克风，请在浏览器里允许');}
    const off=()=>{for(const track of stream.getTracks())track.stop();};
    if(!down||signal.aborted){off();return say(signal.aborted?'':'按住不放，说完再松开');}
    const type=types.find(t=>MediaRecorder.isTypeSupported(t)),recorder=new MediaRecorder(stream,{audioBitsPerSecond:32000,...(type?{mimeType:type}:{})});
    const chunks=[],began=performance.now();
    let ended=0;
    const limit=setTimeout(()=>finish(),55000);
    recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
    recorder.onstop=()=>{
      clearTimeout(limit);off();hold.removeAttribute('data-on');hold.textContent='按住说话';
      const length=Math.min(55000,(ended||performance.now())-began);
      if(signal.aborted)return;
      if(length<600||!chunks.length)return say('按住不放，说完再松开');
      kept={blob:new Blob(chunks,{type:recorder.mimeType||type||'audio/webm'}),length};
      void send();
    };
    finish=()=>{down=false;ended||=performance.now();if(recorder.state!=='inactive')recorder.stop();};
    signal.addEventListener('abort',finish,{once:true});
    recorder.start(1000);
    hold.dataset.on='';hold.textContent='松开就写成字';say('正在听…');
  }
  let finish=()=>{down=false;};
  const end=()=>{if(down)finish();};
  hold.addEventListener('pointerdown',event=>{
    if(event.button||busy)return;
    event.preventDefault();
    try{hold.setPointerCapture(event.pointerId);}catch{/* 移出按钮也照常听 */}
    void start();
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture'])hold.addEventListener(name,end);
  // 长按时不弹系统菜单。键盘：按住空格或回车说，松开结束。
  hold.addEventListener('contextmenu',event=>event.preventDefault());
  hold.addEventListener('keydown',event=>{if([' ','Enter'].includes(event.key)){event.preventDefault();if(!event.repeat)void start();}});
  hold.addEventListener('keyup',event=>{if([' ','Enter'].includes(event.key)){event.preventDefault();end();}});
  hold.addEventListener('blur',end);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)end();},{signal});
  return box;
}
