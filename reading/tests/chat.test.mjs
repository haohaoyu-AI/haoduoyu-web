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
