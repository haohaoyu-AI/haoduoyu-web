import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendBundle} from '../scripts/frontend-build.mjs';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createOfflineRuntime} from '../web/offline/runtime.mjs';

// Exercise the real bundled init flow while controlling the transport and UI.
const source = Buffer.from(await frontendBundle()).toString('utf8').replace(/init\(\);\s*$/, '');
function client() {
  const nodes = new Map();
  const node = () => ({innerHTML:'',dataset:{},style:{},attributes:{},isConnected:true,events:{},
    querySelector(){return null;},querySelectorAll(){return [];},contains(){return false;},
    setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];},focus(){},
    addEventListener(name,handler){this.events[name]=handler;}});
  for (const key of ['#app','#overlay','#page-content','#init-retry']) nodes.set(key,node());
  const body=node(), document={body,activeElement:body,visibilityState:'visible',
    querySelector:key=>nodes.get(key)||null,querySelectorAll:()=>[],addEventListener(){}};
  const location={href:'http://localhost/?page=review',search:'?page=review'};
  const context=vm.createContext({document,location,history:{pushState(){},replaceState(){}},
    localStorage:{getItem(){return null;},setItem(){}},window:{addEventListener(){},dispatchEvent(){},scrollTo(){},setInterval:()=>1,clearInterval(){}},
    fetch:async()=>{throw new Error('unexpected real transport');},Response,Headers,AbortController,AbortSignal,Event,
    DOMException,URL,URLSearchParams,Intl,console,structuredClone,crypto:{randomUUID:()=> 'synthetic-id'},
    setTimeout(){return 1;},clearTimeout(){},requestAnimationFrame(){}});
  new vm.Script(source).runInContext(context);
  vm.runInContext('resetSessionIndexes=()=>{};readRoute=()=>{};updateRoute=()=>{};',context);
  return {context,nodes,run:code=>vm.runInContext(code,context)};
}

test('network failure never masquerades as login; retry rechecks identity and accounts',async()=>{
  const app=client(), calls=[]; let fail=true, retry, login=0, shown='', shell=0;
  app.context.fakeApi=async path=>{calls.push(path);if(fail)throw Object.assign(new Error('network down'),{code:'NETWORK_UNAVAILABLE'});
    return path==='/auth/me'?{id:'public',username:'public',publicBusiness:true}:[];};
  app.context.fakeLogin=()=>login++;
  app.context.fakeError=(message,callback)=>{shown=message;retry=callback;};
  app.context.fakeShell=()=>shell++;
  app.run('api=fakeApi;renderLogin=fakeLogin;renderInitializationError=fakeError;renderShell=fakeShell');
  await app.run('init()');
  assert.equal(login,0);assert.equal(shown,'network down');assert.equal(typeof retry,'function');assert.equal(shell,0);
  fail=false;retry();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['/auth/me','/auth/me','/recordings/enabled','/accounts']);assert.equal(shell,1);assert.equal(login,0);
});

test('手机里什么都没存、直接开内容复盘：核实身份的同时就去读资料；开别的页、或手机里认得这个人时不这样先读',async()=>{
  const app=client(),sent=[];let me;
  app.context.fakeApi=path=>path==='/auth/me'?new Promise(resolve=>{me=resolve;}):Promise.resolve([]);
  app.context.fakeNetwork=(path,options)=>{sent.push([path,options.beforeSession===true&&options.suppressAuthRedirect===true]);return new Promise(()=>{});};
  app.run('api=fakeApi;apiNetwork=fakeNetwork;renderLogin=renderShell=renderInitializationError=()=>{}');
  const opening=app.run('init()');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent.map(([path])=>path.replace(/resources=.*,/,'resources=…,')),
    ['/review/bundle?account=V%E5%AD%97&resources=…,prompts/current','/review/bundle?account=V%E5%AD%97&resources=playbooks'],'sent before the identity answer');
  assert.ok(sent.every(([,quiet])=>quiet),'a 401 there never signs anyone out');
  me({id:'public',username:'public',publicBusiness:true});await opening;
  const other=client(),seen=[];
  Object.assign(other.context.location,{href:'http://localhost/?page=settings',search:'?page=settings'});
  other.context.fakeApi=async path=>path==='/auth/me'?{id:'public',username:'public',publicBusiness:true}:[];
  other.context.fakeNetwork=path=>{seen.push(path);return new Promise(()=>{});};
  other.run('api=fakeApi;apiNetwork=fakeNetwork;renderLogin=renderShell=renderInitializationError=()=>{}');
  await other.run('init()');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(seen,[]);
  // 认得这个人：页面马上按手机里的开出来，内容复盘自己去读，不用先读。
  const known=client(),seenKnown=[];
  known.context.fakeApi=async path=>path==='/auth/me'?{id:'public',username:'public',publicBusiness:true}:[];
  known.context.fakeNetwork=path=>{seenKnown.push(path);return new Promise(()=>{});};
  known.run('api=fakeApi;apiNetwork=fakeNetwork;renderLogin=renderShell=renderInitializationError=()=>{};useSavedOfflineIdentity=async()=>true;'+
    "savedSession=()=>({me:{id:'public',username:'public'},accounts:[],diaryPage:false})");
  await known.run('init()');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(seenKnown,[]);
});

test('a hanging recordings flag does not block the first shell',async()=>{
  const app=client();let shell=0;
  app.context.fakeApi=async path=>{
    if(path==='/recordings/enabled')await new Promise(()=>{});
    return path==='/auth/me'?{id:'public',username:'public',publicBusiness:true}:[];
  };
  app.context.fakeLogin=()=>{};
  app.context.fakeShell=()=>shell++;
  app.run('api=fakeApi;renderLogin=fakeLogin;renderShell=fakeShell;renderInitializationError=()=>{}');
  await app.run('init()');
  assert.equal(shell,1);
  assert.equal(app.run('state.recordingLibrary'),null,'还没问到，录好的原声先留着');
});

test('没问到录音库开关时记成未知，联网后再问一次；明确关着才算关',async()=>{
  for(const enabled of [true,false]) {
    const app=client(),online=[];let offline=true,asked=0;
    app.context.sent=[];await app.run('installRecordingLibrary()');app.run('recordingLibraryHooks().flushVoices=()=>sent.push(1)');
    app.context.window.addEventListener=(name,handler)=>{if(name==='online')online.push(handler);};
    app.context.fakeApi=async path=>{
      if(path==='/recordings/enabled'){asked++;if(offline)throw new Error('断网');return {enabled};}
      return path==='/auth/me'?{id:'public',username:'public',publicBusiness:true}:[];
    };
    app.run('api=fakeApi;renderLogin=renderShell=renderInitializationError=()=>{}');
    await app.run('init()');
    assert.equal(app.run('state.recordingLibrary'),null);
    offline=false;for(const handler of online)handler();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(asked,2);assert.equal(app.run('state.recordingLibrary'),enabled);
    assert.equal(app.context.sent.length,enabled?1:0,'不在碎碎念页，问到开着也马上补传');
  }
});

for(const verified of [true,false])test('直接打开日记地址等核验再画首屏，主人匹配 '+verified,async()=>{
  const app=client(),seen=[];let release;
  Object.assign(app.context.location,{href:'http://localhost/?page=diary',search:'?page=diary'});
  app.context.fakeApi=async path=>{
    if(path==='/recordings/enabled'){await new Promise(resolve=>{release=resolve;});return {enabled:true,diaryPage:true,diaryScope:(verified?'a':'b').repeat(64)};}
    return path==='/auth/me'?{id:'public',username:'public',publicBusiness:true,login:true,recordingScope:'a'.repeat(64)}:[];
  };
  app.context.fakeShell=()=>seen.push(app.run('state.diaryPage'));
  app.run('api=fakeApi;renderLogin=renderInitializationError=()=>{};renderShell=fakeShell');
  const started=app.run('init()');
  for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(seen,[],'开关没回来之前不画首屏，免得日记地址先落到内容复盘');
  release();await started;
  assert.deepEqual(seen,[verified]);
});

test('retry screen escapes an error message and wires the actual retry control',()=>{
  const app=client();let clicked=0;app.context.retryCallback=()=>clicked++;
  app.run('stopPageEntry=()=>{};closePopover=()=>{};renderInitializationError("<img src=x onerror=alert(1)>",retryCallback)');
  const html=app.nodes.get('#app').innerHTML;
  assert.doesNotMatch(html,/<img/);assert.match(html,/&lt;img/);assert.doesNotMatch(html,/id="login-form"/);
  app.nodes.get('#init-retry').events.click();assert.equal(clicked,1);
});

test('actual 401 remains a login boundary; other errors remain retryable',async()=>{
  for (const [status,expectLogin] of [[401,true],[403,false],[503,false]]) {
    const app=client();let login=0,retry=0;
    app.context.fakeApi=async()=>{throw Object.assign(new Error('request failed'),{status});};
    app.context.fakeLogin=()=>login++;
    app.context.fakeError=(_message,callback)=>{if(typeof callback==='function')retry++;};
    app.run('api=fakeApi;renderLogin=fakeLogin;renderInitializationError=fakeError');
    await app.run('init()');
    assert.equal(login,expectLogin?1:0,`status ${status}`);
    assert.equal(retry,expectLogin?0:1,`status ${status}`);
  }
});

test('a public identity with an unauthorized scope probe shows retry, not login; retry revalidates identity',async t=>{
  const app=client(), calls=[], early=[];let rejectScope=true, login=0, shell=0;
  app.context.fetch=async (url,options={})=>{
    const path=new URL(url,'http://localhost').pathname;
    // 直接开内容复盘、手机里什么都没存：核实身份的同时先读资料（这里不答，页面自己会再读）。
    if(path.startsWith('/api/v1/review/')){early.push(path);return new Promise(()=>{});}
    calls.push(path);
    if(path==='/api/v1/auth/me')return Response.json({data:{id:'public',username:'public',publicBusiness:true}});
    if(path==='/api/v1/workbench-snapshot/scope') {
      if(rejectScope)return Response.json({error:{code:'UNAUTHORIZED',message:'scope unavailable'}},{status:401});
      return Response.json({data:{scope_id:'a'.repeat(64),complete:true,projection:'current'}});
    }
    if(path==='/api/v1/accounts')return Response.json({data:[]});
    if(path==='/api/v1/recordings/enabled')return Response.json({data:{enabled:false}});
    throw new Error('unexpected request '+path);
  };
  app.context.fakeLogin=()=>login++;app.context.fakeShell=()=>shell++;
  app.run('renderLogin=fakeLogin;renderShell=fakeShell;stopPageEntry=()=>{};closePopover=()=>{};closeModal=()=>{}');
  const offline=createOfflineRuntime({db:createMemoryDB(),request:app.run('apiNetwork'),scopeProbe:true,online:()=>true});
  t.after(()=>offline.stop());app.context.offlineCall=(path,options)=>offline.call(path,options);
  app.run('api=offlineCall');
  await app.run('init()');
  assert.equal(login,0);assert.equal(shell,0);assert.equal(offline.state.verifiedScope,null);
  assert.match(app.nodes.get('#app').innerHTML,/id="init-retry"/);
  rejectScope=false;app.nodes.get('#init-retry').events.click();
  for(let i=0;i<20&&shell===0;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(shell,1);assert.equal(login,0);assert.equal(offline.state.verifiedScope,'a'.repeat(64));
  assert.deepEqual(calls,['/api/v1/auth/me','/api/v1/workbench-snapshot/scope',
    '/api/v1/auth/me','/api/v1/workbench-snapshot/scope','/api/v1/recordings/enabled','/api/v1/workbench-snapshot/scope','/api/v1/accounts']);
  assert.deepEqual(early,Array(4).fill('/api/v1/review/bundle'),'two reads alongside each identity check');
});

test('a genuine auth/me 401 invokes the login boundary through the real transport',async t=>{
  const app=client();let login=0;
  app.context.fetch=async ()=>Response.json({error:{code:'UNAUTHORIZED',message:'login required'}},{status:401});
  app.context.fakeLogin=()=>login++;
  app.run('renderLogin=fakeLogin;closeModal=()=>{}');
  const offline=createOfflineRuntime({db:createMemoryDB(),request:app.run('apiNetwork'),scopeProbe:true,online:()=>true});
  t.after(()=>offline.stop());app.context.offlineCall=(path,options)=>offline.call(path,options);app.run('api=offlineCall');
  await app.run('init()');assert.ok(login>=1);assert.equal(offline.state.verifiedScope,null);
  assert.doesNotMatch(app.nodes.get('#app').innerHTML,/id="init-retry"/);
});

test('public 429 during initialization preserves the rate-limit message without a login or automatic retry',async t=>{
  // 内容复盘 2026-12-17 起不等账号列表：账号列表限流的那一种放在用得到它的设置页上看。
  for (const [limitedPath,opened] of [['/auth/me','review'],['/workbench-snapshot/scope','review'],['/accounts','settings']]) {
    const app=client(), calls=[];let limited=true, login=0, shell=0, clock=1700000000000;
    Object.assign(app.context.location,{href:'http://localhost/?page='+opened,search:'?page='+opened});
    app.context.Date=class extends Date {static now(){return clock;}};
    app.context.fetch=async url=>{
      const path=new URL(url,'http://localhost').pathname.replace('/api/v1','');calls.push(path);
      if(path===limitedPath&&limited)return Response.json({error:{code:'RATE_LIMITED',message:'公开操作较多，请稍后重试'}},{status:429,headers:{'Retry-After':'900'}});
      if(path==='/auth/me')return Response.json({data:{id:'public',username:'public',publicBusiness:true}});
      if(path==='/workbench-snapshot/scope')return Response.json({data:{scope_id:'a'.repeat(64),complete:true,projection:'current'}});
      if(path==='/accounts')return Response.json({data:[]});
      throw new Error('unexpected request '+path);
    };
    app.context.fakeLogin=()=>login++;app.context.fakeShell=()=>shell++;
    app.run('renderLogin=fakeLogin;renderShell=fakeShell;stopPageEntry=()=>{};closePopover=()=>{};closeModal=()=>{}');
    const offline=createOfflineRuntime({db:createMemoryDB(),request:app.run('apiNetwork'),scopeProbe:true,online:()=>true,now:()=>clock});
    t.after(()=>offline.stop());app.context.offlineCall=(path,options)=>offline.call(path,options);app.run('api=offlineCall');
    await app.run('init()');
    assert.equal(login,0,limitedPath);assert.equal(shell,0,limitedPath);
    assert.match(app.nodes.get('#app').innerHTML,/公开操作较多，请稍后重试/);
    assert.match(app.nodes.get('#app').innerHTML,/id="init-retry"/);
    const before=calls.length;await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.length,before,'no automatic retry');
    limited=false;clock+=899999;app.nodes.get('#init-retry').events.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls.length,before,'retry before Retry-After must not send a request');
    assert.equal(shell,0,limitedPath);
    clock+=1;app.nodes.get('#init-retry').events.click();
    for(let i=0;i<20&&shell===0;i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(shell,1,limitedPath);assert.equal(login,0,limitedPath);
    assert.equal(calls[before],'/auth/me','retry starts with identity');
  }
});

test('a scope authorization failure does not erase queued offline work',async t=>{
  const app=client(), db=createMemoryDB();let online=true,rejectScope=false,login=0;
  app.context.fetch=async url=>{
    const path=new URL(url,'http://localhost').pathname;
    if(path==='/api/v1/auth/me')return Response.json({data:{id:'public',username:'public',publicBusiness:true}});
    if(path==='/api/v1/workbench-snapshot/scope')return rejectScope
      ? Response.json({error:{code:'UNAUTHORIZED',message:'scope unavailable'}},{status:401})
      : Response.json({data:{scope_id:'a'.repeat(64),complete:true,projection:'current'}});
    throw new Error('unexpected request '+path);
  };
  app.context.fakeLogin=()=>login++;app.run('renderLogin=fakeLogin;closeModal=()=>{}');
  const offline=createOfflineRuntime({db,request:app.run('apiNetwork'),scopeProbe:true,online:()=>online});t.after(()=>offline.stop());
  await offline.call('/auth/me');online=false;
  const id='12345678-1234-4234-8234-123456789abc';
  await offline.call('/todos',{method:'POST',body:{id,date:'2026-11-04',text:'Synthetic retained work'}});
  online=true;rejectScope=true;
  await assert.rejects(offline.call('/auth/me'),error=>error.status===401&&error.offlineScopeFailure===true);
  const queued=await db.transaction(['outbox'],'readonly',tx=>tx.getAll('outbox'));
  assert.equal(login,0);assert.equal(offline.state.verifiedScope,null);assert.equal(queued.length,1);
  assert.equal(queued[0].body.text,'Synthetic retained work');
});

function lectureClient() {
  const app=client(),cache=new Map(),events=new Map(),jobs=new Map(),posted=[];
  const flag={enabled:true,lecture:{scope:'11111111-2222-3333-4444-555555555555',max_ms:10800000,max_files:64,public:false}};
  const key='haoduoyu:lecture:original';
  app.context.navigator={onLine:true};
  Object.assign(app.context.window,{
    HaoduoyuApp:{nativeLecture:true},HaoduoyuVoicePort:{postMessage:raw=>{const msg=JSON.parse(raw);if(msg.type==='lecture'&&msg.action!=='snapshot')posted.push(msg);}},
    addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:(name,fn)=>{if(events.get(name)===fn)events.delete(name);},
    dispatchEvent(){}});
  Object.assign(app.context,{Event,setTimeout:(fn,ms)=>{jobs.set(ms,fn);return ms;},clearTimeout:ms=>jobs.delete(ms),
    localStorage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)}});
  app.run("state.me={id:'original'};state.page='todos'");
  const probe=fn=>{app.context.transport=fn;app.run('api=transport;loadRecordingFlag(runtime.sessionEpoch)');};
  cache.set(key,JSON.stringify(flag.lecture));
  return {app,cache,key,events,jobs,posted,flag,probe};
}
const settleProbe=()=>new Promise(resolve=>setImmediate(resolve));
test('Android immediately restores the current grant and keeps it across a five-second timeout with Wi-Fi up',async()=>{
  const {app,cache,key,events,jobs,posted,flag,probe}=lectureClient();
  let count=0;
  probe(async(path,{signal})=>{
    if(++count>1)return flag;
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('timeout','AbortError'))));
  });
  assert.equal(app.run('state.lectureScope'),flag.lecture.scope);
  assert.equal(posted.at(-1).offline,true);
  jobs.get(5000)();
  await settleProbe();
  assert.ok(cache.has(key));assert.equal(app.run('state.recordingLibrary'),true);
  assert.equal(app.run('state.lectureScope'),flag.lecture.scope);
  assert.ok(events.has('online'));
  jobs.get(10000)();
  await settleProbe();
  assert.equal(count,2);assert.equal(posted.at(-1).offline,false);assert.ok(!events.has('online'));
});
test('Android can reopen offline, then verifies the same grant on reconnection',async()=>{
  const {app,posted,flag,probe,events,jobs}=lectureClient();
  app.context.navigator.onLine=false;
  probe(async()=>{if(!app.context.navigator.onLine)throw Error('unreachable');return flag;});
  await settleProbe();
  assert.equal(app.run('state.lectureScope'),flag.lecture.scope);
  assert.equal(posted.at(-1).offline,true);assert.equal(jobs.size,0);
  app.context.navigator.onLine=true;await events.get('online')();
  assert.equal(posted.at(-1).offline,false);assert.equal(posted.at(-1).scope,flag.lecture.scope);
});
test('unreachable and malformed responses retain grants, explicit off and access denial revoke them',async()=>{
  const {app,key,cache,posted,flag,probe}=lectureClient();
  for(const value of [null,{}, {enabled:true},{enabled:true,lecture:{}},429,500,'network']) {
    probe(async()=>{if(typeof value!=='object')throw Object.assign(Error(),{status:value});return value;});
    await settleProbe();
    assert.ok(cache.has(key));assert.equal(app.run('state.lectureScope'),flag.lecture.scope);
    assert.equal(app.run('state.recordingLibrary'),true);
  }
  for(const value of [{enabled:false},{enabled:true,lecture:null},401,403]) {
    cache.set(key,JSON.stringify(flag.lecture));
    probe(async()=>{if(typeof value==='number')throw Object.assign(Error(),{status:value});return value;});
    await settleProbe();
    assert.ok(!cache.has(key));assert.equal(app.run('state.lectureScope'),'');
    assert.equal(app.run('state.recordingLibrary'),value.enabled===true);
  }
  assert.equal(posted.at(-1).action,'logout');
});
test('offline grants never move across accounts or public/private mode, late replies cannot bind a different account',async()=>{
  const {app,key,flag,probe,cache}=lectureClient();
  let answer;
  probe(()=>new Promise(resolve=>{answer=resolve;}));
  app.run("state.me={id:'other'}");answer(flag);await settleProbe();
  assert.ok(!cache.has('haoduoyu:lecture:other'));
  for(const me of [{id:'other'},{id:'original',publicBusiness:true}]) {
    app.context.me=me;app.run('state.me=me');
    probe(async()=>{throw Error('offline');});await settleProbe();
    assert.equal(app.run('state.lectureScope'),'');
  }
  app.run("state.me={id:'original'};bindLecture(null,true);state.me=null;unbindLecture()");
  assert.ok(!cache.has(key));
});
