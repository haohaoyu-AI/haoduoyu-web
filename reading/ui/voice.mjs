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
/** onText 收到转好的原话。返回要放进页面的一小块：按钮和一句状态。pending() 说明还有没有没写成字的话。 */
export function speakButton({signal,csrf,check,onText}){
  const box=el('div',null,'speak'),hold=el('button','按住说话','line speak-hold'),status=el('span','','speak-state');
  hold.type='button';
  status.setAttribute('role','status');
  box.append(hold,status);
  // now：正按着的这一次。latest：最近按的一次，只有它能改提示。kept：录好了还没写成字的，按先后排着。
  // next：前一段还在转的时候又说完的，等那段转完接着转。
  let now=null,latest=null,busy=false;
  const kept=[],next=[],hint='按住不放，说完再松开';
  // 正在转就先不让再说。已经按住说着的不动它，免得把正说的这一段打断。
  const lock=()=>{hold.disabled=busy&&!now;};
  // 还有没转成的话时，不管提示什么，后面都留着「再试一次」。
  const tell=(text='')=>{
    if(signal.aborted)return;
    const again=kept.length&&!busy&&!now?el('button','再试一次','text-button'):'';
    if(again){again.type='button';again.onclick=()=>void send();}
    status.replaceChildren(text,...(again?[' ',again]:[]));
  };
  // 刚说的这段先转；以前没转成的留着，点「再试一次」才一起重来，不挡后面的话。
  async function send(list=[...kept]){
    if(signal.aborted)return;
    if(busy)next.push(...list);
    const waiting=busy;
    busy=true;lock();
    if(!now)tell('正在转成文字…');
    if(waiting)return;
    let last='';
    try{
      for(const part of list){
        // 刚从后台回来，登录正在重新确认：等几秒，不用本人再点一次。
        for(let n=0;n<30&&!csrf()&&!signal.aborted;n++)await new Promise(done=>setTimeout(done,200));
        const token=await check(signal)?csrf():null;
        if(!token)throw new Error('暂时无法确认登录，这段还没有发出');
        let text;
        try{text=await transcribe(part.blob,part.length,token,signal);}
        catch(error){if(signal.aborted||!error.friendly)throw error;last=error.message;continue;}      // 这一段没转成，接着转下一段
        if(signal.aborted)return;
        kept.splice(kept.indexOf(part),1);
        if(text)onText(text);
        else last||='没有听到说话，再说一次';
      }
    }catch(error){last=error.message;}
    finally{busy=false;lock();}
    if(next.length&&!signal.aborted)return send(next.splice(0));
    if(!now)tell(last||(kept.length?'前面有一段还没转成文字':''));
  }
  function rest(){hold.removeAttribute('data-on');hold.textContent='按住说话';}
  // 每次按下各管各的麦克风。松手、取消、切走、关掉、到时间都走 end：先停录，再马上关麦。
  // 松手时麦克风可能还没开好，那一次已经作废，等它开好就立刻关掉，不会录到下一次里。
  async function start(){
    if(now||busy||signal.aborted||document.hidden)return;
    const turn=now=latest={over:false,end(){
      if(turn.over)return;
      turn.over=true;
      if(now===turn){now=null;lock();}
      turn.finish?.();
    }};
    tell();
    const say=text=>{if(latest===turn)tell(text);};
    let stream;
    try{stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});}
    catch{turn.end();return say('没有拿到麦克风，请在浏览器里允许');}
    const off=()=>{for(const track of stream.getTracks())track.stop();};
    if(turn.over||signal.aborted||document.hidden){off();turn.end();return say(hint);}
    let recorder;
    const chunks=[],type=types.find(t=>MediaRecorder.isTypeSupported(t)),began=performance.now();
    try{
      recorder=new MediaRecorder(stream,{audioBitsPerSecond:32000,...(type?{mimeType:type}:{})});
      recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
      recorder.start(1000);
    }catch{off();turn.end();return say('这台设备录不了音，请直接打字');}
    let ended=0;
    const limit=setTimeout(()=>turn.end(),55000);
    turn.finish=()=>{
      ended=performance.now();
      clearTimeout(limit);
      if(recorder.state!=='inactive')recorder.stop();
      off();
      rest();
    };
    recorder.onstop=()=>{
      turn.end();                                                                  // 麦克风自己断了，也走同一条
      const length=Math.min(55000,ended-began);
      if(signal.aborted)return;
      if(length<600||!chunks.length)return say(hint);
      const part={blob:new Blob(chunks,{type:recorder.mimeType||type||'audio/webm'}),length};
      kept.push(part);
      void send([part]);
    };
    hold.dataset.on='';hold.textContent='松开就写成字';tell('正在听…');
  }
  const end=()=>now?.end();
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
  window.addEventListener('pagehide',end,{signal});
  signal.addEventListener('abort',end,{once:true});
  box.working=()=>!!now||busy;
  box.pending=()=>now||busy?'刚才说的还在转成文字':kept.length?'刚才说的还没有转成文字':'';
  return box;
}
