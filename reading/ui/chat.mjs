// 问书童的收发。只走鱼搭子「模型直连」，每一次提问都由本人点出来，结果不明时只查原回执，绝不重投。
import {readingQuestion} from '../question.mjs';

export const names={
  'cli-sonnet':'Claude · Sonnet','cli-neon':'反重力 · Gemini Neon','cli-opus':'Claude · Opus',
  'cli-sol':'Codex · GPT-6.2 Sol','cli-astra':'Codex · GPT-6.3 Astra','cli-carbon':'反重力 · Gemini Carbon'
};
const errors={
  VALIDATION_ERROR:'这段文字里有不支持的隐藏字符，换一段再试',
  CHAT_DEVICE:'这台设备还没开通鱼搭子聊天。回工作台点「鱼搭子」开通一次，就能问了',
  DESK_DISABLED:'这项功能已在小书童的书桌关闭',CHAT_GRANT:'设备授权有变化，请再点一次',
  CHAT_OFFLINE:'这个模型现在不在线，换一个再问',CHAT_BUSY:'上一句还在回答，等它答完再问',
  CHAT_TOO_LONG:'这段太长了，少选一点再问',BUDDY_CHAT_CLOSED:'鱼搭子聊天还没开启'
};
// 只解释服务端明确返回的原因，其余一律说没有答成，不猜。
const failures={
  'cli-quota':'这个模型的额度用完了，换一个再问','cli-login':'这个模型需要重新登录，先换一个再问',
  'cli-unavailable':'这个模型暂时用不了，换一个或稍后再问','cli-long':'回答太长没能送回来，问小一点再试',
  timeout:'等太久没有等到回答，可以再问一次，也可以换一个模型',stopped:'已停下'
};
const fault=(message,more)=>Object.assign(new Error(message),{friendly:true,...more});

// path 接在书房这个口后面：查一条带 ?id=，另有 /ready 和 /cancel。带 seen 的查询服务端会等几秒，所以多给些时间。
export {request as readerRequest};
async function request(signal,grant,path='',body){
  const controller=new AbortController(),abort=()=>controller.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,path.includes('seen=')?20000:12000);
  try{
    const headers={'X-Buddy-Chat':'1','X-Public-Business':'1'};
    if(grant)headers['X-Buddy-Grant']=grant;
    if(body)headers['Content-Type']='application/json';
    const response=await fetch('/api/v1/buddy/chat/reader'+path,{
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

// 问出去、还没取回来的，按人和问题各记一条。answer-store.mjs 也用它认哪句还在写。
export const receiptsOf=scope=>'hdy-reading-ask-'+scope+'-';

export function createChat({scope,check,signal}){
  const preference='hdy-companion-model-'+scope,receipts=receiptsOf(scope);
  let grant='',models=[],preferred='',queue=Promise.resolve(),loading;
  // live：网站认得边写边出的那几样。老网站不认，就照原来的办法问。loaded、warmed 是上次核对和上次报到的时间。
  // near：上次报到时已经开着书。
  let live=false,loaded=0,warmed=0,near=false;
  // 这一页问出去还没答完的：编号对应 {key,entry,watched}。watched 为假就是没人在看了。
  const running=new Map();
  // 正排着队要接着取的，别当成没人看的停掉。
  const wanted=new Set();
  try{preferred=localStorage.getItem(preference)||'';}catch{/* 只在本次选择 */}
  // 旧版选过的 Claude 在订阅停用后不再作为启动模型。设置里仍能手工切换。
  if(['cli-sonnet','cli-opus'].includes(preferred))preferred='';
  // 回执只记编号、模型和时间，不存原文和问题。
  const receipt={
    read(key){try{return JSON.parse(localStorage.getItem(receipts+key)||'null');}catch{return null;}},
    write(key,value){localStorage.setItem(receipts+key,JSON.stringify(value));},
    drop(key){try{localStorage.removeItem(receipts+key);}catch{/* 下次只会再核对一遍 */}},
    keys(){try{return Object.keys(localStorage).filter(name=>name.startsWith(receipts)).map(name=>name.slice(receipts.length));}catch{return [];}}
  };
  function adopt(data){
    grant=data.grant;
    live=data.stream===true;
    models=Object.keys(names).filter(key=>data.models.includes(key));
    loaded=Date.now();
  }
  async function load(){
    loading??=request(signal).then(adopt).finally(()=>{loading=null;});
    await loading;
    return models;
  }
  const model=()=>models.includes(preferred)?preferred:models.includes('cli-astra')?'cli-astra':models[0]||'';
  function choose(key){
    preferred=key;
    try{localStorage.setItem(preference,key);}catch{/* 只在本次生效 */}
    void warm({now:true});
  }
  // 主人在书房里，告诉网站一声。shelf 是看着书架，那边只是醒着等；开着书、可能要问，就先把选中的模型备好。
  // 半分钟说一次，书一打开马上说。不发书名和内容，失败了也不打扰。
  async function warm({shelf=false,now=false}={}){
    const at=Date.now(),opened=!shelf&&!near&&warmed<=at;
    if(document.hidden||signal.aborted||!now&&!opened&&at-warmed<28000)return;
    warmed=at;near=!shelf;
    try{
      if(!live||!grant||!models.length)await load();
      // 核对的工夫书已经打开，由打开书的那一次去说。
      if(shelf&&near)return;
      if(live&&model())return adopt(await request(signal,grant,'/ready',shelf?{shelf}:{model:model()}));
      // 模型这会儿都不在线，过几秒再看。
      if(live)warmed-=20000;
      // 老网站没有这个口，十分钟后再看。
      else warmed=at+600000;
    }catch(error){
      if(error.code==='CHAT_GRANT')grant='';
      // 没开通、没登录、网站不收，都用不上，也是十分钟。只是断了网，过一会儿再说。
      warmed=error.rejected?at+600000:at-13000;
    }
  }
  const cancelling=new Map(),abandoned=new Set();
  async function cancel(id,key,force=false){
    if(!force&&cancelling.has(id))return cancelling.get(id);
    const job=(async()=>{
      // 停下的不再取回，马上再点同一句就是重新问。其实已经写完、或没停成的，把回执放回去，再打开那一句还能看到；已放弃的讲书回执绝不放回。
      const held=receipt.read(key),mine=held?.id===id;
      let cancelled=false;
      if(mine)receipt.drop(key);
      try{
        ({cancelled}=await request(signal,grant,'/cancel',{id}));
        if(!running.get(id)?.watched)running.delete(id);
      }catch{/* 没停成，下一次再停 */}
      if(!cancelled&&mine&&!abandoned.has(id)&&!receipt.read(key))try{receipt.write(key,held);}catch{/* 大不了重新问 */}
      return cancelled;
    })();
    cancelling.set(id,job);
    try{return await job;}finally{if(cancelling.get(id)===job)cancelling.delete(id);}
  }
  // 没人看的先停。这一页关掉的，和同一个浏览器里以前的页面留下、十几秒没人看过的，都算。
  async function clear(){
    if(!live)return false;
    const left=[...running].filter(([,one])=>!one.watched&&!wanted.has(one.key)).map(([id,one])=>[id,one.key]);
    for(const key of receipt.keys()){
      const entry=receipt.read(key);
      if(entry&&!running.has(entry.id)&&!wanted.has(key)&&Date.now()-entry.start<240000&&Date.now()-(entry.seen??entry.start)>12000)left.push([entry.id,key]);
    }
    return (await Promise.all(left.map(([id,key])=>cancel(id,key)))).some(Boolean);
  }
  // 停下：先停没人看的；都有人看，就停正在写的那一句，等着它的 ask 会收到「已停下」。
  async function halt(){
    if([...running.values()].some(one=>!one.watched))return clear();
    const [current]=running;
    return !!current&&live&&cancel(current[0],current[1].key);
  }
  window.addEventListener('pagehide',()=>{
    for(const {key,entry} of running.values())if(receipt.read(key))try{receipt.write(key,{...entry,seen:0});}catch{/* 只影响下次能不能早点停 */}
  },{signal});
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
  // 只查原回执，查到明确结果为止。网站认得边写边出时由它等着，有新字马上回，这里接着再问。
  // 老网站前四分钟两秒半一次，之后放慢到半分钟一次。
  async function follow(entry,key,tell,stop,grow,privateAnswer=false){
    let pause=2500,text='',said='',state='',shaky=false;
    const say=message=>{if(message!==said)tell(said=message);};
    for(;;){
      let result,fresh=false;
      const from=Date.now();
      try{
        if(!grant)await load();
        result=await request(stop,grant,'?id='+encodeURIComponent(entry.id)+(live&&!shaky?'&seen='+text.length:''));
        shaky=false;
      }catch(error){
        if(stop.aborted)throw error;
        // 网站刚退回旧版，不认 seen。换回原来的问法接着查。
        if(live&&error.code==='VALIDATION_ERROR'){live=false;continue;}
        if(error.rejected)throw error;
        // 断过一次，下一次先不让网站等，早点知道写到哪了。
        shaky=true;
        say('网络不稳，正在查原来的回答…');
      }
      const age=Date.now()-entry.start;
      if(result){
        if(result.id!==entry.id)throw fault('没有对上原来的回答，请稍后再看');
        // 从来没被收到过的，发送早就断开了，网站也说没有，不用陪着等满四分钟。仍由本人再点，不自动重发。
        if(result.found===false&&age>=30000&&entry.grant===grant&&!entry.received){
          receipt.drop(key);
          throw fault('没有送到，请再点一次',{again:true});
        }
        if(result.found===false&&age>=240000){
          throw fault('查不到原来的回答，不会自动重发',{lost:true,forget:()=>receipt.drop(key)});
        }
        if(result.found){
          entry.received=true;entry.seen=Date.now();
          try{receipt.write(key,entry);}catch{/* 仍按原编号查 */}
          if(result.state==='done'&&result.answer){
            const answer={key,text:result.answer,model:result.model,at:result.at||new Date().toISOString()};
            if(!privateAnswer)await answers(scope,{put:answer}).catch(()=>{});
            receipt.drop(key);
            return answer;
          }
          if(['failed','cancelled'].includes(result.state)){
            receipt.drop(key);
            throw fault(failures[result.why]||'这次没有答成，可以再问一次',{again:true,why:result.why});
          }
          fresh=!!result.partial&&result.partial!==text;
          if(fresh)grow(text=result.partial);
          else if(result.state!==state)fresh=true;
          state=result.state;
          say(names[entry.model]+(text?' 正在写…':' 正在读…'));
        }
      }
      // 网站等过了，或者刚拿到新字，马上接着问。切到后台时照旧停住，回来再查。
      if(live&&result?.found&&(fresh||Date.now()-from>1500)){if(document.hidden)await wait(300,stop);continue;}
      await wait(pause,stop);
      if(age>=245000)pause=Math.min(pause*2,30000);
    }
  }
  async function send(fields,text,key,{tell,stop,grow,pace,only,privateAnswer,consent,webQuery,cancelOnAbort=false}){
    let entry=receipt.read(key);
    // 只是接着取的，轮到时回执已经没有了，就由本人决定，不替他再问。
    if(!entry&&only){
      const old=await answers(scope,{key}).catch(()=>null);
      if(old)return {...old,cached:true};
      throw fault('上次没有等到回答',{again:true});
    }
    const watch=()=>{
      const one={key,entry,watched:true};
      running.set(entry.id,one);
      stop.addEventListener('abort',()=>{
        one.watched=false;
        if(cancelOnAbort){
          abandoned.add(entry.id);
          if(receipt.read(key)?.id===entry.id)receipt.drop(key);
          if(live&&running.has(entry.id))void cancel(entry.id,key);
        }
      },{once:true});
    };
    try{
      if(!entry){
        tell('正在连接…');
        // 刚核对过模型和授权就不再问一遍，发送时网站还会再核。登录每次都查。没人看的旧问题同时停掉。
        const recent=grant&&models.length&&Date.now()-loaded<60000;
        const [allowed]=await Promise.all([check(stop,consent?.versions),recent?null:load(),clear()]);
        const engine=model();
        if(webQuery&&!['cli-astra','cli-sol'].includes(engine))throw fault('联网请先选择 Astra 或 Sol，再重新输入公开关键词');
        if(consent&&!['cli-astra','cli-sol'].includes(engine))throw fault('带个人记忆的提问请选 Codex，或在「性格与记忆」暂停个人记忆',{again:true});
        if(!engine)throw fault('模型直连都不在线，稍后再问',{again:true});
        if(!allowed||stop.aborted)throw fault(navigator.onLine===false?'没有连上网，这次没有发送':'暂时无法确认登录，这次没有发送',{again:true});
        if(allowed==='changed'||consent&&!consent.valid())throw fault('记忆已更新，这次没有发送。请再问一次。',{again:true});
        entry={id:crypto.randomUUID(),model:engine,start:Date.now(),grant};
        try{receipt.write(key,entry);}catch{throw fault('本机存储不可用，没有发送');}
        watch();
        tell('已交给 '+names[engine]+(live?'…':'，通常要等十几秒…'));
        const put=()=>request(stop,grant,'',{id:entry.id,model:engine,...fields,...(webQuery?{webOnce:true,webQuery}:{}),...(consent?{memory:JSON.stringify(consent.versions)}:{}),...(live?{pace}:{})});
        try{
          const sent=await put().catch(async error=>{
            // 明确没收下的才会走到这里再交一次，编号不变，不会问两遍。
            if(!live||stop.aborted)throw error;
            if(error.code==='CHAT_BUSY'&&await clear())return put();
            if(error.code==='VALIDATION_ERROR'){await load();if(!live)return put();}
            throw error;
          });
          if(sent?.message?.id===entry.id){
            if(abandoned.has(entry.id)){
              if(receipt.read(key)?.id===entry.id)receipt.drop(key);
              if(live)void cancel(entry.id,key,true);
            }else{entry.received=true;receipt.write(key,entry);warmed=Date.now();near=true;}
          }
        }catch(error){
          if(error.rejected){receipt.drop(key);loaded=0;throw Object.assign(error,{again:true});}
          if(stop.aborted)throw error;
          tell('结果还不确定，正在核对，不会重发…');
        }
      }else{watch();tell('正在取回刚才的回答…');}
      return await follow(entry,key,tell,stop,grow,privateAnswer);
    }finally{
      // 看着看着关掉的留在这里，再问别的时停掉；其余的都有了结果。
      if(entry&&!stop.aborted)running.delete(entry.id);
    }
  }
  // fields：书名、章节、摘录、问题。再问同一句时优先用答过的；fresh 只在本人点「重新回答」时用。
  // grow(目前全文)：还没写完时反复调用。pace：quick 短问快答，deep 想深一点。
  async function ask(raw,{stop=signal,tell=()=>{},fresh=false,grow=()=>{},pace='quick',only=false,privateAnswer=false,consent=null,webQuery=false,cancelOnAbort=false}={}){
    const fields=Object.fromEntries(Object.entries(raw).map(([name,value])=>[name,plain(value)]));
    const text=readingQuestion(fields);
    if(!text)throw fault('这段太长了，少选一点再问');
    const key=await hash(text);
    if(!webQuery&&!fresh&&!privateAnswer){
      const old=await answers(scope,{key}).catch(()=>null);
      if(old)return {...old,cached:true};
    }
    // 服务端同一时间只接一句，本页先排好队。取消这一句不影响后面的。
    const turn=queue.catch(()=>{}).then(()=>{stop.throwIfAborted();return send(fields,text,key,{tell,stop,grow,only,privateAnswer,consent,webQuery:!only&&!fresh?webQuery:'',cancelOnAbort,pace:pace==='deep'?'deep':'quick'});});
    if(!receipt.read(key))tell('排队中…');
    else{
      const leave=()=>wanted.delete(key);
      wanted.add(key);
      stop.addEventListener('abort',leave,{once:true});
      turn.then(leave,leave);
    }
    queue=turn;
    // 排着队时停下，马上就算停，不等前面那句写完。
    return Promise.race([turn,new Promise((_,stopped)=>{
      const quit=()=>stopped(new DOMException('已停止','AbortError'));
      if(stop.aborted)quit();else stop.addEventListener('abort',quit,{once:true});
    })]);
  }
  // 旧版留在笔记和草稿里的未取回的回答，只按原编号查。
  async function recover(old,{stop=signal,tell=()=>{},grow=()=>{}}={}){
    await load();
    const key='old-'+old.id,entry={id:old.id,model:old.model,start:old.start,grant:old.grant,received:old.received};
    return follow(entry,key,tell,stop,grow);
  }
  return {ask,recover,warm,halt,load:()=>load().then(found=>{void warm();return found;}),choose,model,models:()=>models,name:key=>names[key]||key};
}

// 每次开书只查一次。只认这份文件，网络失败或旧网站都不推断为未开始。
export async function showStudy(label,id,count,signal){
  function status(full,brief,done=false){
    label.textContent=full;
    label.title=full;
    label.dataset.brief=brief;
    label.toggleAttribute('data-complete',done);
  }
  status('小书童预读状态未知','状态未知');
  if(!/^local-[a-f0-9]{64}$/.test(id))return;
  try{
    const {study}=await request(signal,'','?study='+id);
    if(signal.aborted||!study)return;
    const {state,read,total}=study;
    if(state==='waiting'){status('小书童尚未开始预读','尚未预读');return;}
    if(!Number.isInteger(total)||total<=0||total!==count||!Number.isInteger(read)||read<0)return;
    if(state==='complete'&&read===total)status('小书童已读完整本书','书童已读',true);
    if(state==='partial'&&read<total)status('小书童已预读 '+read+'/'+total+' 章','已读部分');
  }catch{/* 保留未知 */}
}
