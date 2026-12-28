// 问书童的收发。只走鱼搭子「模型直连」，每一次提问都由本人点出来，结果不明时只查原回执，绝不重投。
import {readingQuestion} from '../question.mjs';

export const names={
  'cli-sonnet':'Claude · Sonnet','cli-neon':'反重力 · Gemini Neon','cli-opus':'Claude · Opus',
  'cli-sol':'Codex · GPT-6.2 Sol','cli-astra':'Codex · GPT-6.3 Astra','cli-carbon':'反重力 · Gemini Carbon'
};
const errors={
  VALIDATION_ERROR:'这段文字里有不支持的隐藏字符，换一段再试',
  CHAT_DEVICE:'这台设备还没开通鱼搭子聊天。回工作台点「鱼搭子」开通一次，就能问了',
  CHAT_GRANT:'设备授权有变化，请再点一次',
  CHAT_OFFLINE:'这个模型现在不在线，换一个再问',CHAT_BUSY:'上一句还在回答，等它答完再问',
  CHAT_TOO_LONG:'这段太长了，少选一点再问',BUDDY_CHAT_CLOSED:'鱼搭子聊天还没开启'
};
// 只解释服务端明确返回的原因，其余一律说没有答成，不猜。
const failures={
  'cli-quota':'这个模型的额度用完了，换一个再问','cli-login':'这个模型需要重新登录，先换一个再问',
  'cli-unavailable':'这个模型暂时用不了，换一个或稍后再问','cli-long':'回答太长没能送回来，问小一点再试',
  timeout:'等太久没有等到回答，可以再问一次，也可以换一个模型'
};
const fault=(message,more)=>Object.assign(new Error(message),{friendly:true,...more});

async function request(signal,grant,id,body){
  const controller=new AbortController(),abort=()=>controller.abort();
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
      throw fault(errors[code]||'暂时问不了，请稍后再试',{code,rejected:response.status>=400&&response.status<500&&!!code});
    }
    return result.data;
  }finally{
    clearTimeout(timer);
    signal.removeEventListener('abort',abort);
  }
}

// 答过的内容留在本机，同一段同一个问题直接拿来用，不再花额度。单独一个库，不动笔记库的版本。
export function openAnswers(scope){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('hdy-answers-'+scope,1);
    req.onupgradeneeded=()=>req.result.createObjectStore('answers',{keyPath:'key'});
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
async function answers(scope,change){
  const db=await openAnswers(scope);
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('answers',change.put?'readwrite':'readonly'),store=tx.objectStore('answers');
      const req=change.put?store.put(change.put):store.get(change.key);
      tx.oncomplete=()=>resolve(req.result);
      tx.onabort=()=>reject(tx.error);
    });
  }finally{db.close();}
}
export async function hash(text){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}

// 书里偶尔夹着看不见的控制符和方向符，服务端不收。发送前去掉，看得见的字一个不动。
export const plain=text=>text.toWellFormed().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'');

export function createChat({scope,check,signal}){
  const preference='hdy-companion-model-'+scope,receipts='hdy-reading-ask-'+scope+'-';
  let grant='',models=[],preferred='',queue=Promise.resolve(),loading;
  try{preferred=localStorage.getItem(preference)||'';}catch{/* 只在本次选择 */}
  // 回执只记编号、模型和时间，不存原文和问题。
  const receipt={
    read(key){try{return JSON.parse(localStorage.getItem(receipts+key)||'null');}catch{return null;}},
    write(key,value){localStorage.setItem(receipts+key,JSON.stringify(value));},
    drop(key){try{localStorage.removeItem(receipts+key);}catch{/* 下次只会再核对一遍 */}}
  };
  async function load(){
    loading??=request(signal).then(data=>{
      grant=data.grant;
      models=Object.keys(names).filter(key=>data.models.includes(key));
    }).finally(()=>{loading=null;});
    await loading;
    return models;
  }
  const model=()=>models.includes(preferred)?preferred:models[0]||'';
  function choose(key){
    preferred=key;
    try{localStorage.setItem(preference,key);}catch{/* 只在本次生效 */}
  }
  const wait=(ms,stop)=>new Promise((resolve,reject)=>{
    const events=[[document,'visibilitychange'],[window,'online'],[window,'pageshow']];
    let timer;
    const end=()=>{clearTimeout(timer);stop.removeEventListener('abort',fail);for(const [node,name] of events)node.removeEventListener(name,wake);};
    const done=()=>{end();resolve();},fail=()=>{end();reject(new DOMException('已停止','AbortError'));};
    // 放到后台就不查，回到前台或网络恢复时马上接着查。
    const wake=()=>{clearTimeout(timer);if(!document.hidden)timer=setTimeout(done,300);};
    if(stop.aborted)return fail();
    stop.addEventListener('abort',fail,{once:true});
    for(const [node,name] of events)node.addEventListener(name,wake);
    if(!document.hidden)timer=setTimeout(done,ms);
  });
  // 只查原回执，查到明确结果为止。前四分钟两秒半一次，之后放慢到半分钟一次。
  async function follow(entry,key,tell,stop){
    let pause=2500;
    for(;;){
      let result;
      try{
        if(!grant)await load();
        result=await request(stop,grant,entry.id);
      }catch(error){
        if(stop.aborted)throw error;
        if(error.rejected)throw error;
        tell('网络不稳，正在查原来的回答…');
      }
      const age=Date.now()-entry.start;
      if(result){
        if(result.id!==entry.id)throw fault('没有对上原来的回答，请稍后再看');
        if(result.found===false&&age>=240000){
          // 从来没被收到过，才允许本人再问一次。
          if(entry.grant===grant&&!entry.received){receipt.drop(key);throw fault('没有送到，请再点一次',{again:true});}
          throw fault('查不到原来的回答，不会自动重发',{lost:true,forget:()=>receipt.drop(key)});
        }
        if(result.found){
          if(!entry.received){entry.received=true;try{receipt.write(key,entry);}catch{/* 仍按原编号查 */}}
          if(result.state==='done'&&result.answer){
            const answer={key,text:result.answer,model:result.model,at:result.at||new Date().toISOString()};
            await answers(scope,{put:answer}).catch(()=>{});
            receipt.drop(key);
            return answer;
          }
          if(['failed','cancelled'].includes(result.state)){
            receipt.drop(key);
            throw fault(failures[result.why]||'这次没有答成，可以再问一次',{again:true,why:result.why});
          }
          tell(names[entry.model]+' 正在读…');
        }
      }
      await wait(pause,stop);
      if(age>=245000)pause=Math.min(pause*2,30000);
    }
  }
  async function send(fields,text,key,tell,stop){
    let entry=receipt.read(key);
    if(!entry){
      tell('正在连接…');
      await load();
      const engine=model();
      if(!engine)throw fault('模型直连都不在线，稍后再问',{again:true});
      if(!await check(stop)||stop.aborted)throw fault('暂时无法确认登录，这次没有发送',{again:true});
      entry={id:crypto.randomUUID(),model:engine,start:Date.now(),grant};
      try{receipt.write(key,entry);}catch{throw fault('本机存储不可用，没有发送');}
      tell('已交给 '+names[engine]+'，通常要等十几秒…');
      try{
        const sent=await request(stop,grant,null,{id:entry.id,model:engine,...fields});
        if(sent?.message?.id===entry.id){entry.received=true;receipt.write(key,entry);}
      }catch(error){
        if(error.rejected){receipt.drop(key);throw Object.assign(error,{again:true});}
        if(stop.aborted)throw error;
        tell('结果还不确定，正在核对，不会重发…');
      }
    }else tell('正在取回刚才的回答…');
    return follow(entry,key,tell,stop);
  }
  // fields：书名、章节、摘录、问题。再问同一句时优先用答过的；fresh 只在本人点「重新回答」时用。
  async function ask(raw,{stop=signal,tell=()=>{},fresh=false}={}){
    const fields=Object.fromEntries(Object.entries(raw).map(([name,value])=>[name,plain(value)]));
    const text=readingQuestion(fields);
    if(!text)throw fault('这段太长了，少选一点再问');
    const key=await hash(text);
    if(!fresh){
      const old=await answers(scope,{key}).catch(()=>null);
      if(old)return {...old,cached:true};
    }
    // 服务端同一时间只接一句，本页先排好队。取消这一句不影响后面的。
    const turn=queue.catch(()=>{}).then(()=>{stop.throwIfAborted();return send(fields,text,key,tell,stop);});
    if(!receipt.read(key))tell('排队中…');
    queue=turn;
    return turn;
  }
  // 旧版留在笔记和草稿里的未取回的回答，只按原编号查。
  async function recover(old,{stop=signal,tell=()=>{}}={}){
    await load();
    const key='old-'+old.id,entry={id:old.id,model:old.model,start:old.start,grant:old.grant,received:old.received};
    return follow(entry,key,tell,stop);
  }
  return {ask,recover,load,choose,model,models:()=>models,name:key=>names[key]||key};
}
