// 阅读页的定时。和工作台顶栏的「专注」是同一个计时、同一条记录：开始、结束都写到同一个接口，两边看到的一样。
// 剩多少由本机算。只在打开书、回到页面、联网时问一次网站，平时不问。
import {el} from './common.mjs';
import {icon} from './art.mjs';
import {createFocusRead} from '../../web/core/focus-read.mjs';


const day=86400;
export const words=seconds=>{
  const m=Math.floor(Math.max(0,seconds)/60),h=Math.floor(m/60);
  return seconds<60?'不到 1 分钟':h?h+' 小时'+(m%60?' '+m%60+' 分':''):m+' 分钟';
};
export const digits=seconds=>{
  const s=Math.max(0,Math.ceil(seconds)),h=Math.floor(s/3600),two=n=>String(n).padStart(2,'0');
  return (h?h+':':'')+two(Math.floor(s%3600/60))+':'+two(s%60);
};
/** 上次问到的那一条，过了一会儿现在是多少秒。at 是当时的本机时间；本机时钟往回拨了就按没走算。 */
export function progress({session,at},now=Date.now()){
  const limit=session.planned_seconds||day,ran=session.status==='running'?Math.max(0,(now-at)/1000):0;
  const done=Math.min(limit,session.focused_seconds+ran);
  return {done,left:session.planned_seconds?session.planned_seconds-done:null};
}
const usable=s=>s&&typeof s.id==='string'&&Number.isFinite(s.focused_seconds)&&(s.status==='running'||s.status==='paused')?
  {id:s.id,status:s.status,version:s.version,planned_seconds:s.planned_seconds||null,focused_seconds:s.focused_seconds,todo_text:s.todo_text||''}:null;
const device=()=>/Android/i.test(navigator.userAgent)?'安卓手机':/iPhone|iPad/i.test(navigator.userAgent)?'苹果手机':window.chrome?.webview?'桌面端':'网页';
const recent=1000,again=60000;

export function createTimer({ui,scope,csrf,embedded,due,shown}){
  const {$,notify,signal}=ui,node=$('timer'),key='hdy-reading-timer:'+scope;
  // 工作台已有的倒计时仍能显示，但阅读页只发起正计时。
  let now=null,asked=0,ticket=0,busy=false,over=0,said='',tried=null,timer,face,owned,starting,stopping;
  const live=()=>now&&progress(now);
  async function call(path,body,marker){
    const response=await fetch('/api/v1/focus/'+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',...(body?{keepalive:true,signal:AbortSignal.timeout(8000)}:{signal}),
      headers:{Accept:'application/json',...(body?{'Content-Type':'application/json','X-CSRF-Token':csrf()||'','X-Public-Business':'1'}:{'X-Focus-Check':marker})},
      ...(body?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>null);
    if(!response.ok)throw Object.assign(new Error(result?.error?.message||'没有保存，请重试'),{status:response.status,code:result?.error?.code});
    return result.data;
  }
  const read=createFocusRead(marker=>call('current',null,marker),()=>scope);
  function keep(session){
    if(owned&&(session?.id!==owned.id||session.version!==owned.version))owned=null;
    now=session&&{session,at:Date.now()};
    try{if(now)localStorage.setItem(key,JSON.stringify({...now,session:{...now.session,todo_text:''}}));else localStorage.removeItem(key);}catch{/* 存不下只是断网刷新后接不上 */}
  }
  // 刷新时先用本机记着的那一条接着走，断网也不断。
  try{
    const old=JSON.parse(localStorage.getItem(key)),session=usable(old?.session);
    if(session&&Number.isFinite(old.at))now={session,at:old.at};
  }catch{/* 没有就等网站 */}

  // 早就过了点（比如昨天开着的、今天才回来），悄悄收尾就好，不再说「到点」。
  const fresh=from=>from&&(Date.now()-from.at)/1000-(from.session.planned_seconds-from.session.focused_seconds)<600;
  function ring(seconds){
    over=Math.max(1,seconds);
    due(words(seconds));
  }
  /** 问网站现在是哪一条。看见了才问；刚刚问过就不再问。 */
  async function refresh(force=false){
    if(signal.aborted||document.hidden||busy||!force&&Date.now()-asked<recent)return;
    asked=Date.now();
    const mine=++ticket,before=now;
    try{
      const current=await read(force);
      if(mine!==ticket||busy||signal.aborted)return;
      const session=usable(current?.session);
      if(session&&before?.session.id===session.id&&session.version<before.session.version)return;
      node.hidden=false;
      // 到点那一下别处先收了尾，这边照样说一声。中途在别处结束的不出声。
      const was=before&&!session&&progress(before);
      keep(session);
      if(was&&was.left!==null&&was.left<=0){if(fresh(before))ring(was.done);}
      else if(session)over=0;
    }catch(error){
      // 不是主人的登录、网站没有这个功能：不摆一个用不了的按钮。断网时留着，本机接着走。
      if(!signal.aborted&&(error.status===403||error.status===404)){keep(null);node.hidden=true;}
    }
    paint();
  }
  async function send(path,body){
    if(busy)return null;
    if(!navigator.onLine){said='现在没有网，联网后再试';paint();return null;}
    busy=true;said='';++ticket;paint();
    try{
      const row=await call(path,{...body,device:device()});
      asked=Date.now();
      keep(usable(row));
      try{window.chrome?.webview?.postMessage('focus-changed');}catch{/* 没有外壳 */}
      // 嵌在工作台里时，顶栏那块表听到「回到页面」就会马上对一次。
      if(embedded)window.dispatchEvent(new Event('focus'));
      return row;
    }catch(error){
      if(signal.aborted)return null;
      said=error instanceof TypeError?'没有连上网站，请重试':error.message;
      if(error.status===409){
        busy=false;
        await refresh(true);
        said=error.code==='FOCUS_ACTIVE'?'别处已经开着一个定时，就用它':'这个定时在别处动过，已经对上';
      }
      return null;
    }finally{busy=false;if(!signal.aborted)paint();}
  }
  // 只自动结束这个页面自己启动的那一条。关窗和切书可以同时到达。
  async function start(){
    over=0;
    const row=await send('sessions',{id:crypto.randomUUID()});
    if(row)owned={id:row.id,version:row.version};
    else if(said)notify(said);
  }
  // 先记结束时刻，再发送。关窗收不到回执时，只能补交原会话的原版本。
  const pendingKey=key+':finish';
  function pending(){
    try{
      const value=JSON.parse(localStorage.getItem(pendingKey));
      if(value&&/^[a-f0-9-]{36}$/i.test(value.id)&&Number.isInteger(value.version)&&Number.isFinite(Date.parse(value.end_at)))return value;
    }catch{/* 本机存储不可用 */}
  }
  function clearPending(id){
    if(pending()?.id===id)localStorage.removeItem(pendingKey);
  }
  async function submit(record,manual){
    const {id,version,end_at}=record;
    const row=await send('sessions/'+id+'/finish',{version,end_at});
    if(row?.id===id&&row.status==='finished'){
      clearPending(id);
      if(owned?.id===id)owned=null;
      if(manual)notify('本次阅读 '+words(row.focused_seconds));
      return 'finished';
    }
    if(now?.session.id===id&&now.session.version!==version){
      clearPending(id);
      owned=null;
      paint();
    }
    if(said&&!signal.aborted)notify(said);
    return 'pending';
  }
  async function end(manual){
    const end_at=new Date().toISOString();
    if(starting)await starting;
    if(!now||!manual&&owned?.id!==now.session.id)return 'idle';
    const {id,version}=now.session;
    const prior=pending();
    const record=prior?.id===id&&prior.version===version?prior:{id,version,end_at};
    try{localStorage.setItem(pendingKey,JSON.stringify(record));}catch{/* 仍尝试立即保存 */}
    // 与其他页恢复时共用一把锁，避免旧页还在保存、新页又补发一次。
    if(navigator.locks&&!document.hidden&&!signal.aborted){
      return navigator.locks.request(pendingKey,()=>submit(record,manual));
    }
    return submit(record,manual);
  }
  function stop(manual=false){
    return stopping??=end(manual).finally(()=>{stopping=null;});
  }
  async function recover(){
    if(!pending()||stopping||!navigator.onLine)return;
    const retry=async()=>{
      const record=pending();
      if(!record||signal.aborted||stopping)return;
      try{
        const receipt=await read(true);
        if(!receipt||!Object.hasOwn(receipt,'session')||signal.aborted||busy||stopping)return;
        const active=usable(receipt.session);
        keep(active);
        if(!active||active.id!==record.id){clearPending(record.id);return;}
        if(active.version!==record.version){clearPending(record.id);owned=null;notify('计时已在其他设备更改，请重新确认');return;}
        stopping=submit(record,false).finally(()=>{stopping=null;});
        await stopping;
      }catch{/* 下次回到书房或联网再核对 */}
    };
    if(navigator.locks)await navigator.locks.request(pendingKey,retry);
    else await retry();
  }
  const rest=()=>tried&&tried.id===now?.session.id?again-(Date.now()-tried.at):0;
  async function finish(){
    if(busy||!now||rest()>0)return;
    const from=now,{done}=live(),{id,version}=now.session;
    // 先记下试过了。没成的话一分钟里不再试，免得一直发。
    tried={id,at:Date.now()};
    // 结束时间由网站按计划算，晚一点收尾也不会多记。
    const row=await send('sessions/'+id+'/finish',{version});
    said='';
    if(row&&fresh(from))ring(row.focused_seconds??done);
    paint();
  }

  function mark(){
    const waiting=pending()?.id===now?.session.id&&!!now;
    const at=live(),paused=now?.session.status==='paused';
    const ended=over||at&&at.left!==null&&at.left<=0;
    const minutes=at&&(at.left===null?Math.floor(at.done/60):Math.ceil(at.left/60));
    const state=ended?'over':!at?'idle':paused?'paused':'running';
    const label=ended?'定时到了'+(over?'，读了 '+words(over):''):!at?'定时':
      (paused?'定时停着，':'定时，')+(at.left===null?'已经 '+words(at.done):'还剩 '+minutes+' 分钟');
    const text=waiting?'待保存':at?digits(at.left??Math.floor(at.done)):'';
    const next=state+'|'+text;
    if(next===face)return;
    face=next;
    node.dataset.state=state;
    node.title=waiting?'阅读计时待保存':at?label+'，点击结束':'开始阅读计时';
    node.setAttribute('aria-label',node.title);
    node.innerHTML=icon('timer');
    node.append(el('span',text||'计时','timer-label'));
    const output=$('reading-time');
    if(output)output.textContent=waiting?'待保存':at?text+' · '+(paused?'已暂停':'计时中'):'尚未开始计时';
  }
  function paint(){
    clearTimeout(timer);
    if(signal.aborted)return;
    const at=live();
    mark();

    if(!at||now.session.status!=='running'||pending()?.id===now.session.id)return;
    if(at.left!==null&&at.left<=0){
      if(!navigator.onLine)return;
      if(rest()>0){timer=setTimeout(paint,rest()+50);return;}
      return void finish();
    }
    timer=setTimeout(paint,document.hidden?1000*(at.left??3600)+20:1000);
  }
  const look=()=>{if(pending())void recover().then(paint);else if(shown())void refresh();paint();};
  document.addEventListener('visibilitychange',look,{signal});
  window.addEventListener('focus',look,{signal});
  window.addEventListener('online',()=>{tried=null;asked=0;look();},{signal});
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  node.onclick=()=>{
    if(busy||stopping||starting)return;
    if(pending())void recover().then(paint);
    else if(now)void stop(true);
    else starting=start().finally(()=>{starting=null;});
  };
  node.hidden=false;
  paint();
  if(pending())void recover().then(paint);
  return {look,stop,status:()=>pending()?.id===now?.session.id&&now?'待保存':now?digits(live().left??Math.floor(live().done))+' · '+(now.session.status==='paused'?'已暂停':'计时中'):'尚未开始计时'};
}
