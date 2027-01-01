// 阅读页的定时。和工作台顶栏的「专注」是同一个计时、同一条记录：开始、暂停、结束都写到同一个接口，两边看到的一样。
// 剩多少由本机算。只在打开书、回到页面、点开面板、联网时问一次网站，平时不问。
import {el,button} from './common.mjs';
import {icon} from './art.mjs';
import {createFocusRead} from '../../web/core/focus-read.mjs';

export const lengths=[15,25,45,60,90,0];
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
  const {$,panel,signal}=ui,node=$('timer'),key='hdy-reading-timer:'+scope;
  // over：到点以后按钮上写着「到点」，点开看过就收起。
  let now=null,asked=0,ticket=0,busy=false,over=0,said='',tried=null,timer,sheet,face;
  const live=()=>now&&progress(now);
  async function call(path,body,marker){
    const response=await fetch('/api/v1/focus/'+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',signal,
      headers:{Accept:'application/json',...(body?{'Content-Type':'application/json','X-CSRF-Token':csrf()||'','X-Public-Business':'1'}:{'X-Focus-Check':marker})},
      ...(body?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>null);
    if(!response.ok)throw Object.assign(new Error(result?.error?.message||'没有保存，请重试'),{status:response.status,code:result?.error?.code});
    return result.data;
  }
  const read=createFocusRead(marker=>call('current',null,marker),()=>scope);
  function keep(session){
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
  async function start(minutes){
    try{localStorage.setItem('haoduoyu.focus.minutes',String(minutes));}catch{/* 下次不记得选过哪个 */}
    over=0;
    const row=await send('sessions',{id:crypto.randomUUID(),...(minutes?{planned_minutes:minutes}:{})});
    if(row&&sheet?.isConnected&&$('panel').open)$('panel').close();
  }
  async function act(action){
    if(!now)return;
    const row=await send('sessions/'+now.session.id+'/'+action,{version:now.session.version});
    if(row&&action==='finish'){said='这次 '+words(row.focused_seconds);paint();}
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
    const at=live(),paused=now?.session.status==='paused';
    const ended=over||at&&at.left!==null&&at.left<=0;
    const minutes=at&&(at.left===null?Math.floor(at.done/60):Math.ceil(at.left/60));
    const state=ended?'over':!at?'idle':paused?'paused':'running';
    const label=ended?'定时到了'+(over?'，读了 '+words(over):''):!at?'定时':
      (paused?'定时停着，':'定时，')+(at.left===null?'已经 '+words(at.done):'还剩 '+minutes+' 分钟');
    const text=ended?'到点':at?String(minutes):'';
    const next=state+'|'+label;
    if(next!==face){
      face=next;
      node.dataset.state=state;
      node.title=label;
      node.setAttribute('aria-label',label);
      if(state==='idle')node.innerHTML=icon('timer');
      else node.replaceChildren(el('span',text,'timer-ring'));
    }
    if(at)node.style.setProperty('--done',(at.left===null?0:100*at.done/now.session.planned_seconds)+'%');
  }
  function fill(){
    if(!sheet?.isConnected||!$('panel').open)return;
    const at=live(),shape=[!!at,now?.session.status,busy,said].join('|');
    if(at&&sheet.dataset.shape===shape){
      sheet.querySelector('.timer-clock').textContent=digits(at.left??at.done);
      sheet.querySelector('.timer-more').textContent=more(at);
      return;
    }
    sheet.dataset.shape=shape;
    const held=sheet.contains(sheet.getRootNode().activeElement);
    const parts=[];
    if(at){
      const paused=now.session.status==='paused';
      const row=el('div',null,'timer-acts');
      row.append(button(paused?'继续':'暂停',()=>act(paused?'resume':'pause'),'line'),button('结束',()=>act('finish'),'primary'));
      const face=el('p',digits(at.left??at.done),'timer-clock');
      if(paused)face.dataset.paused='';
      parts.push(face,el('p',more(at),'timer-more'));
      if(now.session.todo_text)parts.push(el('p',now.session.todo_text,'timer-todo'));
      parts.push(row);
    }else{
      const grid=el('div',null,'timer-lengths');
      let last;try{last=localStorage.getItem('haoduoyu.focus.minutes');}catch{/* 没记住 */}
      for(const n of lengths){
        const b=button(n?n+' 分钟':'不限时',()=>void start(n));
        if(String(n)===last)b.dataset.last='';
        grid.append(b);
      }
      parts.push(grid);
    }
    const line=el('p',said,'timer-said');
    line.setAttribute('role','status');
    parts.push(line);
    sheet.replaceChildren(...parts);
    for(const b of sheet.querySelectorAll('button'))b.disabled=busy;
    if(held)(sheet.querySelector('button:not(:disabled)')||$('close')).focus({preventScroll:true});
  }
  const more=at=>(now.session.status==='paused'?'停着 · ':'')+(at.left===null?'不限时':'共 '+words(now.session.planned_seconds)+' · 已过 '+words(at.done));
  // 只排一个闹钟：面板开着一秒一走，平时等到下一次分钟数要变，页面藏着只等到点。
  function paint(){
    clearTimeout(timer);
    if(signal.aborted)return;
    const at=live();
    mark();
    fill();
    if(!at||now.session.status!=='running')return;
    if(at.left!==null&&at.left<=0){
      if(!navigator.onLine)return;
      if(rest()>0){timer=setTimeout(paint,rest()+50);return;}
      return void finish();
    }
    const open=sheet?.isConnected&&$('panel').open;
    const step=at.left===null?60-at.done%60:at.left%60||60;
    timer=setTimeout(paint,1000*(document.hidden?at.left??3600:open?(at.left??at.done)%1||1:Math.min(step,at.left??step))+20);
  }
  const look=()=>{if(shown())void refresh();paint();};
  document.addEventListener('visibilitychange',look,{signal});
  window.addEventListener('focus',look,{signal});
  window.addEventListener('online',()=>{tried=null;if(shown())void refresh(true);else paint();},{signal});
  $('panel').addEventListener('close',()=>{sheet=null;said='';paint();},{signal});
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  node.onclick=()=>{
    said=over?'刚才读了 '+words(over):'';
    over=0;
    sheet=el('div',null,'timer-sheet');
    panel('定时',sheet);
    paint();
    void refresh();
  };
  node.hidden=false;
  paint();
  return {look};
}
