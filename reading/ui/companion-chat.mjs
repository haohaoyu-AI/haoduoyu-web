import {el,button} from './common.mjs';
import {readingQuestion} from '../question.mjs';

const names={
  'cli-astra':'Codex · GPT-6.3 Astra','cli-sol':'Codex · GPT-6.2 Sol',
  'cli-opus':'Claude · Opus','cli-sonnet':'Claude · Sonnet',
  'cli-neon':'反重力 · Gemini Neon','cli-carbon':'反重力 · Gemini Carbon'
};
const errors={
  VALIDATION_ERROR:'书名、章节、摘录或问题含有不支持的隐藏字符，请检查内容',
  CHAT_DEVICE:'请先在这台设备开通鱼搭子聊天',CHAT_GRANT:'设备授权已变化，请重新打开',
  CHAT_OFFLINE:'所选模型已离线，问题已保留',CHAT_BUSY:'上一条还在处理或额度已达上限',
  BUDDY_CHAT_CLOSED:'模型直连尚未开启'
};
// 只解释服务端明确返回的原因，其余一律说没有答成，不猜。
const failures={
  'cli-quota':'这个模型额度用完了，换一个再试',
  'cli-login':'这个模型需要重新登录，先换一个再试',
  'cli-unavailable':'这个模型暂时用不了，换一个或稍后再试',
  'cli-long':'回答太长，没能送回来，把问题问小一点再试',
  timeout:'等太久没有等到回答，可以再发一次，也可以换一个模型'
};

async function request(signal,grant,id,body){
  const controller=new AbortController();
  const abort=()=>controller.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,12000);
  try{
    const headers={'X-Buddy-Chat':'1','X-Public-Business':'1'};
    if(grant)headers['X-Buddy-Grant']=grant;
    if(body)headers['Content-Type']='application/json';
    const response=await fetch('/api/v1/buddy/chat/reader'+(id?'?id='+encodeURIComponent(id):''),{
      headers,credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,
      method:body?'POST':'GET',body:body?JSON.stringify(body):undefined
    });
    const result=await response.json();
    if(!response.ok){
      const code=result?.error?.code;
      throw Object.assign(new Error(errors[code]||'暂时无法使用模型直连，问题已保留'),{
        rejected:response.status>=400&&response.status<500&&!!code
      });
    }
    return result.data;
  }finally{
    clearTimeout(timer);
    signal.removeEventListener('abort',abort);
  }
}

// 只记未决编号和本次问题的摘要，不把原文、问题或回答存到回执中。
async function receiptKey(scope,text){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return 'hdy-reading-receipt-'+scope+'-'+Array.from(new Uint8Array(bytes)).join('.');
}
// 触屏上点进输入框或键盘让面板变矮后，把输入框和它的按钮都留在可见处。
// 只在焦点仍在框里时动。本人滑动过就不再抢，直到再次点进来。
export function keepVisible(input,action,signal){
  const coarse=matchMedia('(pointer:coarse)'),dialog=input.closest('dialog');
  const visible=()=>window.visualViewport?.height??innerHeight;
  let tapped=false,held=false,moved=false,wanted=false,timer,height=visible();
  // 手指离开满 350 毫秒再滚，免得双击选字时第二下落到发送按钮上。
  function show(){
    clearTimeout(timer);
    wanted=coarse.matches||tapped;
    if(!wanted||held)return;
    timer=setTimeout(()=>{
      wanted=false;
      if(signal.aborted||moved||!input.isConnected||input.getRootNode().activeElement!==input)return;
      // 放不下两样时，后一句保证先看到正在写的字。
      for(const node of [action,input])node.scrollIntoView({block:'nearest'});
    },350);
  }
  const options={signal,passive:true};
  // 屏幕兼收手写笔的手机可能不报粗指针，所以还要看这次点按是不是鼠标。
  dialog.addEventListener('pointerdown',e=>{
    tapped=e.pointerType!=='mouse';
    held=true;
    clearTimeout(timer);
  },options);
  for(const type of ['pointerup','pointercancel'])window.addEventListener(type,()=>{
    held=false;
    if(wanted)show();
  },options);
  input.addEventListener('focus',()=>{moved=false;show();},options);
  // 收起键盘后焦点还在，再点一次只会弹键盘，不会重新触发 focus。
  input.addEventListener('click',()=>{moved=false;},options);
  for(const type of ['touchmove','wheel'])dialog.addEventListener(type,()=>{moved=true;},options);
  // 收键盘时不滚，免得把正在看的回答带走。
  for(const target of [window,window.visualViewport])target?.addEventListener('resize',()=>{
    const now=visible();
    if(now<height)show();
    height=now;
  },options);
}
export function connectChat({box,source,quote,note,persist,excerpt,question,lookup,signal,scope,check,answer}){
  const select=el('select');
  select.setAttribute('aria-label','直连模型');
  const preference='hdy-companion-model-'+scope;
  let preferred='';
  try{preferred=localStorage.getItem(preference)||'';}catch{/* 仍可手动选择 */}
  select.onchange=()=>{
    preferred=select.value;
    status.textContent='';
    try{localStorage.setItem(preference,preferred);}catch{/* 只在本次生效 */}
    update();
  };
  const preview=el('p');
  const details=el('details',null,'companion-preview');
  const summary=el('summary');
  details.append(summary,preview);
  const status=el('p',null,'companion-status');
  status.setAttribute('role','status');
  const send=button('发送问题',submit,'primary');
  const refresh=button('刷新模型',load,'line');
  const controls=el('div',null,'companion-row');
  controls.append(select,refresh);
  box.append(controls,send,details,status);
  const original=quote.readOnly;
  let grant='',pending=note.pendingChat,timer,wait=2500,busy=false,loading=false,finished=note.answeredText||'';
  const active=()=>!signal.aborted&&box.isConnected;
  const fields=()=>({title:source.title,chapterTitle:source.chapterTitle,quote:excerpt(),question:question.value});
  function update(){
    const input=fields();
    const text=readingQuestion(input);
    summary.textContent=!input.quote?'将发送：书名、章节和这个问题':
      '将发送：'+(input.quote===quote.value?'所选原文':'所在句子')+'和这个问题';
    preview.textContent=pending?.text||text||(question.value.trim()?'内容太长，请缩短摘录或问题':'填写问题后可预览发送内容');
    send.textContent=pending?'查询回答':'发送问题';
    send.disabled=loading||busy||(!pending&&(!text||!select.value||!grant||text===finished));
    select.disabled=refresh.disabled=loading||busy||!!pending;
    lookup.disabled=question.readOnly=busy||!!pending;
    quote.readOnly=original||question.readOnly;
  }
  async function load(){
    if(loading||busy||!active())return;
    const prior=pending?.model||preferred||select.value;
    loading=true;
    update();
    status.textContent='正在确认设备和模型…';
    try{
      const data=await request(signal);
      if(!active())return;
      const available=data.models.filter(key=>Object.hasOwn(names,key));
      select.replaceChildren(...available.map(key=>new Option(names[key],key)));
      grant=data.grant;
      if(pending&&!available.includes(prior))select.append(new Option(names[prior],prior));
      if(pending||available.includes(prior))select.value=prior;
      if(pending){
        status.textContent='正在取回原问题的回答…';
        resume();
        return;
      }
      status.textContent=!available.length?'模型直连离线，问题已保留':
        prior&&prior!==select.value?'上次的模型已离线，当前选择 '+names[select.value]:'';
    }catch(error){
      grant='';
      if(!active())return;
      status.textContent=error.rejected?error.message:pending?'网络还没恢复，会继续查询原问题的回答':'无法连接，请稍后刷新模型';
      if(!error.rejected)later();
    }finally{loading=false;update();}
  }
  function clearReceipt(saved=false){
    clearTimeout(timer);
    const key=pending.key;
    pending=null;
    delete note.pendingChat;
    if(!saved)persist();
    try{sessionStorage.removeItem(key);}catch{/* 未能移除也只会再次核对 */}
  }
  // 只查原回执，查到明确结果为止。过了服务端四分钟期限仍没确认，逐次放慢到半分钟一次。
  function later(){
    clearTimeout(timer);
    if(!pending||!active()||document.hidden||box.hidden)return;
    timer=setTimeout(submit,wait);
    if(Date.now()-pending.start>=245000)wait=Math.min(wait*2,30000);
  }
  function resume(){
    wait=2500;
    if(pending&&active()&&!document.hidden&&!box.hidden){
      clearTimeout(timer);
      timer=setTimeout(submit,300);
    }
  }
  document.addEventListener('visibilitychange',resume,{signal});
  window.addEventListener('online',resume,{signal});
  window.addEventListener('pageshow',resume,{signal});
  async function submit(event){
    // 定时器只允许查回执。唯一的 POST 必须从本人的发送按钮进入。
    if(loading||busy||!active()||(!pending&&!event))return;
    clearTimeout(timer);
    if(pending&&!grant){await load();return;}
    const input=fields(),text=readingQuestion(input),model=select.value;
    if(!pending&&(!text||text!==preview.textContent||text===finished||!grant||!model))return;
    busy=true;
    update();
    try{
      if(!pending){
        const key=await receiptKey(scope,text);
        if(!active())return;
        const old=JSON.parse(sessionStorage.getItem(key)||'null');
        if(old){pending=note.pendingChat={...old,key,text};persist();}
        else{
          status.textContent='正在确认登录…';
          if(!await check(signal)||!active()||box.hidden||document.hidden||box.closest('[hidden]')||
            readingQuestion(fields())!==text||select.value!==model){
            if(active())status.textContent='请重新核对登录和发送内容，本次没有发送';
            return;
          }
          const entry={id:crypto.randomUUID(),model,start:Date.now(),grant};
          sessionStorage.setItem(key,JSON.stringify(entry));
          pending=note.pendingChat={...entry,key,text};
          if(!persist()){
            clearReceipt();
            status.textContent='无法记录回执，没有发送';
            return;
          }
          status.textContent='正在发送…';
          try{
            const sent=await request(signal,grant,null,{id:entry.id,model,...input});
            if(!active())return;
            if(sent?.message?.id===entry.id){pending.received=true;persist();}
          }catch(error){
            if(!active())return;
            if(error.rejected){
              clearReceipt();
              status.textContent=error.message;
              return;
            }
          }
        }
      }
      if(!active()||document.hidden)return;
      const {id,model:engine}=pending;
      const result=await request(signal,grant,id);
      if(!active())return;
      if(result.id!==id)throw new Error();
      if(result.found===false&&Date.now()-pending.start>=240000){
        if(pending.grant===grant&&!pending.received){
          clearReceipt();
          status.textContent='没有送到，请重新点发送';
        }else status.textContent='查不到原来的回执，不会自动重发。可稍后再点「查询回答」';
        return;
      }
      if(!result.found||result.model!==engine)throw new Error();
      if(!pending.received){pending.received=true;persist();}
      if(result.state==='done'&&result.answer&&Number.isFinite(Date.parse(result.at))){
        if(!await check(signal)||!active()){
          if(active()){status.textContent='回答已到，正在等待确认登录…';later();}
          return;
        }
        finished=note.answeredText=pending.text||text;
        delete note.pendingChat;
        const stored=answer(names[engine],result.at,result.answer);
        status.textContent=stored?'':'回答未能存入草稿，请先复制';
        if(stored)clearReceipt(true);
        else pending=null;
      }else if(['failed','cancelled'].includes(result.state)){
        // 模型明确没答成，不算已有回答。本人再点一次是新的提问。
        clearReceipt();
        status.textContent=failures[result.why]||'这次没有答成，问题已保留，可以再发一次';
      }else{
        status.textContent='等待 '+names[engine]+' 回答…';
        later();
      }
    }catch(error){
      if(!active())return;
      if(!error.rejected)later();
      status.textContent=error.rejected?error.message:pending?'结果未确认，只查询原回执，不会重发':'无法记录回执，没有发送';
    }finally{busy=false;update();}
  }
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  question.oninput=quote.oninput=update;
  keepVisible(question,send,signal);
  update();
  return function show(focus){
    box.hidden=false;
    if(!grant)void load();
    else if(pending)later();
    if(focus)question.focus();
    else{
      question.blur();
      requestAnimationFrame(()=>{
        if(active())send.scrollIntoView({block:'nearest'});
      });
    }
  };
}
