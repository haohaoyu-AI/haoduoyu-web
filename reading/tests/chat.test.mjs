// 真的 chat.mjs 跑在 node 里，只补浏览器给的几样：本机存储、IndexedDB、可见性。网站用走查那套假通道，规矩和线上一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {simulatedTutor} from './sample-shelf.mjs';

const events=()=>{const map=new Map();return {
  addEventListener(name,run,options){(map.get(name)||map.set(name,new Set()).get(name)).add(run);options?.signal?.addEventListener('abort',()=>map.get(name).delete(run));},
  removeEventListener(name,run){map.get(name)?.delete(run);},
  fire(name){for(const run of [...(map.get(name)||[])])run({type:name});}};};
const store=new Map(),books=new Map();
globalThis.localStorage=new Proxy({getItem:key=>store.get(key)??null,setItem:(key,value)=>{store.set(key,String(value));},removeItem:key=>{store.delete(key);}},
  {ownKeys:()=>[...store.keys()],getOwnPropertyDescriptor:(target,key)=>store.has(key)?{enumerable:true,configurable:true,value:store.get(key)}:undefined});
globalThis.window=events();
globalThis.document=Object.assign(events(),{hidden:false});
globalThis.indexedDB={open(name){
  const req={},rows=books.get(name)||books.set(name,new Map()).get(name);
  queueMicrotask(()=>{
    req.result={createObjectStore(){},close(){},transaction(){
      const tx={objectStore:()=>({get:key=>(queueMicrotask(()=>tx.oncomplete()),{result:rows.get(key)}),put:value=>{rows.set(value.key,value);queueMicrotask(()=>tx.oncomplete());return {};}})};
      return tx;
    }};
    req.onsuccess();
  });
  return req;
}};
const {createChat}=await import('../ui/chat.mjs');

const LONG='现编的回答，一段一段写出来。'.repeat(8);
let round=0;
function rig(t,change={}) {
  store.clear();document.hidden=false;
  const tutor=Object.assign(simulatedTutor(()=>LONG),{first:100,wait:500},change),calls=[],scope='t'+ ++round,lives=[];
  let down=()=>false;
  globalThis.fetch=async(url,init={})=>{
    const at=new URL(url,'https://unit.invalid'),[,action='']=/^\/api\/v1\/buddy\/chat\/reader(?:\/(\w+))?$/.exec(at.pathname);
    const body=init.body?JSON.parse(init.body):null,call={action,method:init.method,query:at.search,body};
    calls.push(call);
    if(down(call))throw new TypeError('Failed to fetch');
    const {status,data}=await tutor.reply(init.method,at.searchParams,body,action);
    init.signal?.throwIfAborted();
    if(down(call,true))throw new TypeError('Failed to fetch');
    return Response.json(data,{status});
  };
  // 每开一页就是一个新的 createChat，本机存储和答过的内容留着。
  const open=()=>{const life=new AbortController();lives.push(life);return Object.assign(createChat({scope,check:async()=>true,signal:life.signal}),{leave(){window.fire('pagehide');life.abort();}});};
  t.after(()=>{for(const life of lives)life.abort();});
  return {tutor,calls,open,
    /** 往后的问题答多久。以前问过的都算早就答完了。 */
    pace(wait){for(const one of tutor.asked)one.at=0;tutor.wait=wait;},cut(rule){down=rule;},posts:()=>calls.filter(c=>c.method==='POST'&&!c.action)};
}
const fields=(quote='春風')=>({title:'春日',chapterTitle:'第二章',quote,question:'怎么读？'});

test('新网站：先报到，一点点写出来，写完以最终内容为准，再点同一句不再问',async t=>{
  const r=rig(t),chat=r.open();
  await chat.load();
  await delay(5);
  assert.deepEqual(r.tutor.warmed.map(w=>w.model),['cli-sonnet']);
  chat.warm();chat.warm();await delay(5);
  assert.equal(r.tutor.warmed.length,1,'半分钟内只报一次');
  const seen=[],said=[];
  const got=await chat.ask(fields(),{grow:text=>seen.push(text),tell:text=>said.push(text)});
  assert.equal(got.text,LONG);
  assert.ok(seen.length>=3&&seen.every((text,i)=>LONG.startsWith(text)&&(!i||text.length>seen[i-1].length)),String(seen.length));
  assert.ok(said.some(text=>text.includes('正在写'))&&!said.some(text=>text.includes('十几秒')));
  assert.equal(r.posts()[0].body.pace,'quick');
  assert.equal(r.calls.filter(c=>c.method==='GET'&&!c.query).length,1,'刚核对过模型，发问前不再核对一遍');
  assert.equal((await chat.ask(fields())).cached,true);
  assert.equal(r.posts().length,1);
  await chat.ask(fields(),{fresh:true,pace:'deep'});
  assert.deepEqual([r.posts().length,r.posts()[1].body.pace],[2,'deep']);
  assert.ok(![...store.keys()].some(key=>key.includes('ask')),'答完不留回执');
  assert.ok(!JSON.stringify([...store]).includes('春風'));
});

test('书架只叫醒，书一开马上报；半分钟内不重复，藏起来、断网、没开通、老网站都不乱报',async t=>{
  const r=rig(t),chat=r.open(),said=()=>[r.tutor.woken.length,r.tutor.warmed.length],real=Date.now;
  t.after(()=>{Date.now=real;});
  let skip=0;
  Date.now=()=>real()+skip;
  const shelf=async()=>{await chat.warm({shelf:true});return said();},book=async()=>{await chat.warm();return said();};
  document.hidden=true;
  assert.deepEqual([await shelf(),r.calls.length],[[0,0],0],'页面藏着，一个请求都不发');
  document.hidden=false;
  assert.deepEqual(await shelf(),[1,0]);
  assert.deepEqual(await shelf(),[1,0]);
  assert.deepEqual(await book(),[1,1],'书一打开不等半分钟');
  assert.deepEqual(await book(),[1,1]);assert.deepEqual(await shelf(),[1,1]);
  skip+=29000;assert.deepEqual(await book(),[1,2]);
  skip+=29000;assert.deepEqual(await shelf(),[2,2],'回到书架，到时候了才说');
  assert.deepEqual(await book(),[2,3]);
  assert.equal(r.calls.filter(c=>c.action==='ready'&&JSON.stringify(c.body).length>25).length,0,'只有模型名或「在书架」，没有书名');
  assert.equal(r.tutor.asked.length,0,'报到不是提问');
  // 核对授权的工夫就把书点开了：只说开着书。
  const quick=r.open();
  await Promise.all([quick.warm({shelf:true}),quick.warm()]);
  assert.deepEqual(said(),[2,4]);
  // 断了网，过一会儿再试，不连着试。
  let n=r.calls.length;
  r.cut(()=>true);skip+=29000;await shelf();await shelf();
  assert.equal(r.calls.length-n,1);
  r.cut(()=>false);skip+=16000;assert.deepEqual(await shelf(),[3,4]);
  // 没开通、登录过期、网站退回老版：十分钟里一个请求都不发，打开书也一样。
  const reply=r.tutor.reply;
  for(const refuse of [()=>({status:403,data:{error:{code:'CHAT_DEVICE'}}}),()=>({status:401,data:{error:{code:'UNAUTHENTICATED'}}}),(method,query,body,action)=>action?{status:404,data:{error:{code:'NOT_FOUND'}}}:{status:200,data:{data:{grant:'g1',models:['cli-sonnet']}}}]){
    const page=r.open();r.tutor.reply=async(...args)=>refuse(...args);
    await page.warm({shelf:true});n=r.calls.length;assert.ok(n);
    skip+=300000;await page.warm({shelf:true});await page.warm();
    assert.equal(r.calls.length,n);
    skip+=301000;await page.warm();assert.ok(r.calls.length>n);
    r.tutor.reply=reply;
  }
  // 模型都不在线，没有谁可叫醒，过几秒再看。
  r.tutor.offline=true;const away=r.open(),before=said();
  await away.warm({shelf:true});assert.deepEqual(said(),before);
  r.tutor.offline=false;skip+=9000;await away.warm({shelf:true});assert.deepEqual(said(),[before[0]+1,before[1]]);
});

test('老网站：不带 pace 和 seen，不报到，没有停下，照原来的办法答完',async t=>{
  const r=rig(t,{stream:false}),chat=r.open(),seen=[];
  await chat.load();await chat.warm();
  const got=await chat.ask(fields(),{grow:text=>seen.push(text),pace:'deep'});
  assert.equal(got.text,LONG);assert.deepEqual(seen,[]);
  assert.deepEqual(Object.keys(r.posts()[0].body).sort(),['chapterTitle','id','model','question','quote','title']);
  assert.ok(r.calls.every(c=>!c.action&&!c.query.includes('seen')));
  assert.equal(await chat.halt(),false);
});

test('关掉小书童又问别的：没人看的先停，马上能问；一直开着的那句不会被别人停掉',async t=>{
  const r=rig(t,{wait:4000}),chat=r.open(),stop=new AbortController();
  await chat.load();
  const first=chat.ask(fields('甲'),{stop:stop.signal}).catch(error=>error);
  await delay(250);stop.abort();
  assert.equal((await first).name,'AbortError');
  r.tutor.wait=600;
  const from=Date.now(),seen=[];
  await chat.ask(fields('乙'),{grow:text=>seen.push(text)});
  assert.ok(Date.now()-from<1500);assert.ok(seen.length);
  assert.deepEqual(r.tutor.stopped,[r.tutor.asked[0].body.id]);
  assert.deepEqual(r.tutor.asked.map(a=>a.body.quote),['甲','乙']);
  // 两句都有人看：后一句排队，不去停前一句。
  r.tutor.wait=500;
  const both=await Promise.all([chat.ask(fields('丙')),chat.ask(fields('丁'))]);
  assert.deepEqual(both.map(a=>a.text),[LONG,LONG]);
  assert.equal(r.tutor.stopped.length,1);
  // 停掉的那一句还能重新问。
  assert.equal((await chat.ask(fields('甲'))).text,LONG);
});

test('停下：正在看的那句收到「已停下」，再点就是重新问',async t=>{
  const r=rig(t,{wait:4000}),chat=r.open();
  await chat.load();
  assert.equal(await chat.halt(),false,'没在答的时候什么也不做');
  const seen=[],asking=chat.ask(fields(),{grow:text=>seen.push(text)}).catch(error=>error);
  await delay(300);
  assert.equal(await chat.halt(),true);
  const error=await asking;
  assert.deepEqual([error.message,error.why,error.again],['已停下','stopped',true]);
  assert.ok(seen.length);
  r.tutor.wait=300;
  assert.equal((await chat.ask(fields())).text,LONG);
  assert.equal(r.posts().length,2);assert.notEqual(r.posts()[0].body.id,r.posts()[1].body.id);
});

test('断线、刷新页面：按原编号接着看，已写出的还在，绝不重发',async t=>{
  const r=rig(t,{wait:1500}),chat=r.open(),seen=[];
  await chat.load();
  // 提交以后回应丢了：结果不明，只按编号核对。
  r.cut((call,after)=>after&&call.method==='POST'&&!call.action);
  const lost=chat.ask(fields('甲'),{grow:text=>seen.push(text)});
  assert.equal((await lost).text,LONG);
  assert.equal(r.posts().length,1);assert.ok(seen.length);
  // 写到一半断网两秒半，再连上。
  r.cut(()=>false);
  r.pace(3500);
  const parts=[],said=[],broken=chat.ask(fields('乙'),{grow:text=>parts.push(text),tell:text=>said.push(text)});
  await delay(700);const before=parts.at(-1);
  r.cut(()=>true);await delay(400);r.cut(()=>false);
  assert.equal((await broken).text,LONG);
  assert.ok(before&&parts.at(-1).startsWith(before));assert.ok(said.some(text=>text.includes('网络不稳')));
  assert.equal(r.tutor.asked.length,2);
  // 写到一半刷新页面：新的一页点同一句，接着原来的看。
  r.pace(2500);
  const stop=new AbortController(),old=chat.ask(fields('丙'),{stop:stop.signal}).catch(()=>{});
  await delay(400);chat.leave();stop.abort();await old;
  const next=r.open(),again=[];
  assert.equal((await next.ask(fields('丙'),{grow:text=>again.push(text)})).text,LONG);
  assert.ok(again[0].length>5,'一打开就看得到已写出的部分');
  assert.equal(r.tutor.asked.length,3);assert.deepEqual(r.tutor.stopped,[]);
  // 刷新以后问的是别的：以前那页留下的没人看，先停掉。
  r.pace(30000);
  const gone=new AbortController(),left=next.ask(fields('丁'),{stop:gone.signal}).catch(()=>{});
  await delay(300);next.leave();gone.abort();await left;
  const last=r.open();await last.load();
  const asking=last.ask(fields('戊')).catch(error=>error);
  await delay(300);
  assert.deepEqual(r.tutor.asked.map(a=>a.body.quote),['甲','乙','丙','丁','戊']);
  assert.deepEqual(r.tutor.stopped,[r.tutor.asked[3].body.id]);
  await last.halt();assert.equal((await asking).why,'stopped');
});

test('别的窗口正看着的那句不去停，照旧说明上一句还在回答',async t=>{
  const r=rig(t,{wait:2500}),one=r.open(),two=r.open();
  await one.load();await two.load();
  const first=one.ask(fields('甲'));
  await delay(200);
  const error=await two.ask(fields('乙')).catch(error=>error);
  assert.deepEqual([error.code,error.again],['CHAT_BUSY',true]);
  assert.deepEqual(r.tutor.stopped,[]);
  assert.equal((await first).text,LONG);
  assert.equal((await two.ask(fields('乙'))).text,LONG);
});

test('用着用着网站退回老版：提交和查询都改回老办法，不多问',async t=>{
  const r=rig(t),chat=r.open();
  await chat.load();r.tutor.stream=false;
  assert.equal((await chat.ask(fields('甲'))).text,LONG);
  assert.equal(r.tutor.asked.length,1);assert.ok(!('pace' in r.tutor.asked[0].body));
  r.tutor.stream=true;await chat.load();r.pace(900);
  const seen=[],asking=chat.ask(fields('乙'),{grow:text=>seen.push(text)});
  await delay(300);r.tutor.stream=false;
  assert.equal((await asking).text,LONG);
  assert.equal(r.tutor.asked.length,2);
});

test('没答成时说清原因；切到后台不查，回来马上接着看',async t=>{
  const r=rig(t,{why:'cli-quota',wait:200}),chat=r.open();
  await chat.load();
  assert.equal((await chat.ask(fields('甲')).catch(error=>error)).message,'这个模型的额度用完了，换一个再问');
  r.pace(1200);r.tutor.why=null;
  const asking=chat.ask(fields('乙'));
  await delay(200);document.hidden=true;await delay(500);
  const n=r.calls.length;await delay(500);
  assert.ok(r.calls.length-n<=1);
  document.hidden=false;document.fire('visibilitychange');
  assert.equal((await asking).text,LONG);
  r.tutor.offline=true;
  assert.equal((await chat.ask(fields('丙')).catch(error=>error)).code,'CHAT_OFFLINE');
  // 换了模型马上报到，好让那边换着备。
  r.tutor.offline=false;await chat.load();
  chat.choose('cli-sol');await delay(5);
  assert.equal(r.tutor.warmed.at(-1).model,'cli-sol');
});

test('携带记忆必须选择订阅，切换到 Sol 送出版本，暂停后普通问题不携带版本',async t=>{
  const r=rig(t),chat=r.open(),versions=[['tutor','version-1']];
  const opts={privateAnswer:true,consent:{versions,valid:()=>true}};
  await chat.load();
  await assert.rejects(chat.ask(fields('合成偏好'),opts),/Codex/);
  assert.equal(r.posts().length,0);
  chat.choose('cli-sol');await chat.ask(fields('合成偏好'),opts);
  assert.equal(r.posts()[0].body.memory,JSON.stringify(versions));
  assert.equal(r.posts()[0].body.model,'cli-sol');
  await chat.ask(fields('普通问题'));
  assert.equal(r.posts()[1].body.memory,undefined);
});
