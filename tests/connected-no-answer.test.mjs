// 网络显示连着、但网站一直不回应：页面先用手机里存的，排队的写入不丢、不重复，恢复后再传。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendBundle} from '../scripts/frontend-build.mjs';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createOfflineRuntime} from '../web/offline/runtime.mjs';

const scope='a'.repeat(64),stamp='2026-12-16T01:00:00Z',date='2026-12-16';
const settle=async(times=8)=>{for(let i=0;i<times;i++)await new Promise(resolve=>setImmediate(resolve));};

function runtimeFixture(t) {
  const db=createMemoryDB(),state={silent:false,posts:[],time:Date.parse(stamp)},held=[];
  const me={id:'public',username:'公开编辑',publicBusiness:true};
  const request=async(path,opts={})=>{
    if(state.silent)return new Promise((resolve,reject)=>{held.push(reject);});
    if(path==='/auth/me')return me;
    if(path.startsWith('/workbench-snapshot/scope'))return {scope_id:scope,complete:true,projection:'current'};
    if(opts.method==='POST'&&path==='/todos'){
      state.posts.push(opts.body);
      return {...opts.body,completed:false,version:1,created_at:stamp,updated_at:stamp,deleted_at:null};
    }
    throw Object.assign(new Error('这里不提供'),{code:'NETWORK_UNAVAILABLE'});
  };
  const open=()=>{
    const app=createOfflineRuntime({db,request,now:()=>state.time,online:()=>true,windowedSnapshot:true,scopeProbe:true,scopeReuseMs:30000,
      features:{todos:true,notes:false,memos:false}});
    t.after(()=>app.stop());
    return app;
  };
  return {db,state,open,held,me};
}

test('身份还没核实就加的待办：马上记进手机，核实前一条不发，恢复后只发一次',async t=>{
  const f=runtimeFixture(t),first=f.open();
  await first.call('/auth/me');first.stop();
  f.state.silent=true;
  const app=f.open(),verifying=app.call('/auth/me');verifying.catch(()=>{});
  assert.equal(await app.useSavedIdentity('别人'),false,'不是同一个人就不借用');
  assert.equal(await app.useSavedIdentity('public'),true);
  assert.equal(app.state.verifiedScope,null);
  const row=await app.call('/todos',{method:'POST',body:{date,text:'合成待办'}});
  assert.equal((await app.queue()).operations.length,1);
  assert.equal(f.state.posts.length,0);
  app.stop();

  // 没等核实完就关掉页面，重新打开后补传。
  f.state.silent=false;
  const again=f.open();
  await again.call('/auth/me');
  await again.sync({rerun:true});
  await again.sync({rerun:true});
  assert.deepEqual(f.state.posts.map(body=>body.id),[row.id]);
  assert.equal((await again.queue()).operations.length,0);
});

test('一直没回应之后恢复：不用等下一轮定时，收到联网通知就传，正好一条',async t=>{
  const f=runtimeFixture(t),first=f.open();
  await first.call('/auth/me');first.stop();
  const app=f.open(),page=new EventTarget();
  f.state.silent=true;
  app.start({window:page,document:null,BroadcastChannel:null});
  await app.useSavedIdentity('public');
  await app.call('/todos',{method:'POST',body:{date,text:'合成待办'}});
  await settle();
  for(const reject of f.held.splice(0))reject(Object.assign(new Error('没回应'),{code:'NETWORK_UNAVAILABLE'}));
  await settle();
  assert.equal(f.state.posts.length,0);
  f.state.silent=false;
  page.dispatchEvent(new Event('online'));
  for(let i=0;i<40&&!f.state.posts.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  await settle(20);
  assert.equal(f.state.posts.length,1);
  assert.equal((await app.queue()).operations.length,0);
});

// 用打包后的真页面代码跑一遍启动，只把网络和画页面换成替身。
const source=Buffer.from(await frontendBundle()).toString('utf8').replace(/init\(\);\s*$/,'');
function page({saved,href='http://localhost/?page=diary'}) {
  const store=new Map(saved?[['haoduoyu.session.v1',JSON.stringify(saved)]]:[]),timers=[];
  const node=()=>({innerHTML:'',dataset:{},style:{},isConnected:true,querySelector(){return null;},querySelectorAll(){return [];},contains(){return false;},
    setAttribute(){},removeAttribute(){},focus(){},addEventListener(){}});
  const nodes=new Map(['#app','#overlay','#page-content'].map(key=>[key,node()])),body=node();
  const context=vm.createContext({location:{href,search:new URL(href).search},history:{pushState(){},replaceState(){}},
    document:{body,activeElement:body,visibilityState:'visible',querySelector:key=>nodes.get(key)||null,querySelectorAll:()=>[],addEventListener(){}},
    localStorage:{getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)},
    window:{addEventListener(){},removeEventListener(){},dispatchEvent(){},scrollTo(){},setInterval:()=>1,clearInterval(){}},
    fetch:async()=>{throw new Error('不该真的联网');},Response,Headers,AbortController,AbortSignal,DOMException,Event,URL,URLSearchParams,Intl,console,
    structuredClone,crypto:{randomUUID:()=>'synthetic-id'},requestAnimationFrame(){},
    setTimeout:(run,ms)=>{const timer={run,ms};timers.push(timer);return timer;},clearTimeout:timer=>{if(timer)timer.run=null;}});
  new vm.Script(source).runInContext(context);
  context.painted=[];context.errors=[];context.ready=[];context.logins=[];
  const run=code=>vm.runInContext(code,context);
  run(`resetSessionIndexes=()=>{};readRoute=()=>{};updateRoute=()=>{};renderShell=()=>painted.push(state.me?.id);
    renderLogin=()=>logins.push(1);renderInitializationError=message=>errors.push(message);diarySessionReady=()=>ready.push(1);
    startFocusClock=openFocusFromRoute=()=>{};`);
  return {context,run,store,fire(ms){const due=timers.filter(timer=>timer.run&&timer.ms===ms);due.forEach(timer=>{const work=timer.run;timer.run=null;work();});return due.length;}};
}
const me={id:'public',username:'公开编辑',publicBusiness:true};
const saved={me,accounts:[{id:'one',platform:'zhihu',name:'存下的',active:1}],diaryPage:true};

test('账号列表一直不回应：日记页照样先出来，身份一核实就放行，10 秒后用存下的账号',async()=>{
  const app=page({saved});let aborted=false,started=0;
  app.context.fakeApi=async(path,{signal}={})=>{
    if(path==='/auth/me'){await new Promise(resolve=>setImmediate(resolve));return me;}
    if(path==='/recordings/enabled')return {enabled:true,diaryPage:true};
    started++;signal.addEventListener('abort',()=>{aborted=true;});
    return new Promise(()=>{});
  };
  app.run('api=fakeApi');
  const booting=app.run('init()');
  assert.deepEqual([...app.context.painted],['public'],'还没联网就画出来了');
  assert.ok(app.run('runtime.booting'));
  await settle();
  assert.equal(app.run('runtime.booting'),null,'排队的读写不等账号列表');
  assert.equal(app.context.ready.length,1);
  assert.equal(started,1);
  assert.equal(app.fire(10000)>0,true);
  await booting;
  assert.equal(aborted,true);
  assert.equal(app.run('state.accounts[0].name'),'存下的');
  assert.deepEqual([app.context.painted.length,app.context.errors.length],[1,0],'页面没有重画，也没变成打不开');
});

// 用得到账号列表的页（设置）；内容复盘 2026-12-17 起不等账号列表，见下面「账号列表报错」。
test('从没存过账号的新手机照旧等，不会 10 秒就报打不开',async()=>{
  const app=page({href:'http://localhost/?page=settings'});let answer;
  app.context.fakeApi=async path=>path==='/auth/me'?me:path==='/recordings/enabled'?{enabled:true,diaryPage:true}:
    new Promise(resolve=>{answer=resolve;});
  app.run('api=fakeApi');
  const booting=app.run('init()');
  await settle();app.fire(10000);await settle();
  assert.deepEqual([app.context.painted.length,app.context.errors.length],[0,0]);
  answer([{id:'one',platform:'zhihu'}]);await booting;
  assert.equal(app.context.painted.length,1);
  assert.equal(JSON.parse(app.store.get('haoduoyu.session.v1')).accounts.length,1);
});

test('核实出来换了人就重画；登录失效就忘掉存下的身份；刚登录不用旧的',async()=>{
  const other={id:'owner',username:'站长'};
  for(const [answer,check] of [[async()=>other,app=>assert.deepEqual([...app.context.painted],['public','owner'])],
    [async()=>{throw Object.assign(new Error('失效'),{status:401});},app=>{
      assert.equal(app.context.logins.length,1);assert.equal(app.store.get('haoduoyu.session.v1'),'');}]]) {
    const app=page({saved});
    app.context.fakeApi=async path=>path==='/auth/me'?answer():path==='/recordings/enabled'?{enabled:true,diaryPage:true}:[];
    app.run('api=fakeApi');await app.run('init()');check(app);
    assert.equal(app.run('runtime.booting'),null);
  }
  const app=page({saved});
  app.context.fakeApi=async path=>path==='/auth/me'?me:path==='/recordings/enabled'?{enabled:true,diaryPage:true}:[];
  app.run('api=fakeApi');
  const booting=app.run('init({freshLogin:true})');
  assert.equal(app.context.painted.length,0);await booting;assert.equal(app.context.painted.length,1);
});

test('核实前：公开内容直接读，别的先排队，核实完自动继续',async()=>{
  const app=page({saved});const sent=[];
  app.context.sent=sent;
  app.run(`offlineRequest=async path=>{sent.push(path);return path;};canQueueEarly=async path=>path==='/todos';
    let open;runtime.booting=new Promise(resolve=>{open=resolve;});state.me={id:'public'};release=()=>{runtime.booting=null;open();};`);
  const read=app.run("api('/drive-archive/diaries/catalog',{beforeSession:true})"),write=app.run("api('/diary-titles/2026-12-16',{method:'PUT'})");
  const todo=app.run("api('/todos',{method:'POST'})");
  await read;await todo;await settle();
  assert.deepEqual([...sent],['/drive-archive/diaries/catalog','/todos']);
  app.run('release()');await write;
  assert.deepEqual([...sent],['/drive-archive/diaries/catalog','/todos','/diary-titles/2026-12-16']);
});

const flagOn=async()=>({enabled:true,diaryPage:true});
const refused=status=>Object.assign(new Error('暂时不行'),{status});
test('账号列表报错：身份已核实就留着当前页面，正在打的字不会被报错页换掉；没核实过的，用得到账号列表的页面照旧报打不开',async()=>{
  for(const accounts of [saved.accounts,[]]) {
    const app=page({saved:{...saved,accounts}});
    app.context.fakeApi=async path=>{
      if(path==='/auth/me')return me;
      if(path==='/recordings/enabled')return flagOn();
      throw refused(503);
    };
    app.run('api=fakeApi;useSavedOfflineIdentity=async()=>true');await app.run('init()');
    assert.deepEqual([app.context.painted.length,app.context.errors.length],[1,0]);
    assert.equal(app.run('state.accounts.length'),accounts.length);
  }
  // 内容复盘也用不到账号列表（2026-12-17 起第一次打开不等它）；用得到它的页面（比如设置）照旧报打不开。
  for(const [opened,result] of [['settings',[0,1]],['review',[1,0]],['todos',[1,0]],['notes',[1,0]]]) {
    const fresh=page({href:'http://localhost/?page='+opened});
    fresh.context.fakeApi=async path=>{if(path==='/auth/me')return me;if(path==='/recordings/enabled')return flagOn();throw refused(503);};
    fresh.run('api=fakeApi');await fresh.run('init()');
    assert.deepEqual([fresh.context.painted.length,fresh.context.errors.length],result,opened+'：待办、碎碎念、内容复盘用不到账号列表，不等它');
  }
  const out=page({saved});
  out.context.fakeApi=async path=>{if(path==='/auth/me')return me;if(path==='/recordings/enabled')return flagOn();throw refused(401);};
  out.run('api=fakeApi;useSavedOfflineIdentity=async()=>true');await out.run('init()');
  assert.equal(out.context.logins.length,1,'登录失效还是要重新登录');
});

test('网站一时出错，核实不了身份：手机里认得这个人就接着用，不认得才报打不开',async()=>{
  for(const [known,errors] of [[true,0],[false,1]]) {
    const app=page({saved});app.context.known=known;
    app.context.fakeApi=async path=>{if(path==='/recordings/enabled')return flagOn();throw refused(503);};
    app.run('api=fakeApi;useSavedOfflineIdentity=async()=>known');await app.run('init()');
    assert.equal(app.context.errors.length,errors);
    assert.equal(app.run('runtime.booting'),null);
    if(known)assert.equal(app.run('state.me.id'),'public');
  }
});

test('核实前就切到碎碎念：一开始就认下身份的不用重读，本机没存过身份的核实后补读一次，页面不重画',async()=>{
  for(const [before,reads] of [['a',0],['',1]]) {
    const app=page({saved});app.context.phone={state:{scope:before}};app.context.reads=[];
    app.context.fakeApi=async path=>{
      if(path==='/auth/me'){app.run("state.page='notes'");await settle(2);app.context.phone.state.scope='a';return me;}
      return path==='/recordings/enabled'?flagOn():saved.accounts;
    };
    app.run(`api=fakeApi;useSavedOfflineIdentity=async()=>false;getOfflineRuntime=()=>phone;renderedScope=phone.state.scope;loadDailyNotes=async()=>{reads.push(1);};paintDailyNotesPage=()=>{};`);
    await app.run('init()');await settle();
    assert.deepEqual([app.context.reads.length,app.context.painted.length],[reads,1]);
  }
  const app=page({saved});
  const key=scopeId=>JSON.stringify([1,'public',true,scopeId]);
  app.context.keys=[key(''),key('a'),JSON.stringify([2,'public',true,'a'])];
  assert.equal(app.run('onlyScopeArrived(keys[0],keys[1])'),true);
  assert.equal(app.run('onlyScopeArrived(keys[1],keys[2])'),false);
  assert.equal(app.run("onlyScopeArrived('',keys[1])"),false);
});

test('手机里存的是另一个人的：忘掉那份重新打开，排着队的旧请求不会用新身份发出去',async()=>{
  const app=page({saved}),asked=[];let first=true;
  app.context.fakeApi=async path=>{
    asked.push(path);
    if(path==='/auth/me'){
      if(!first)return {id:'owner',username:'站长'};
      first=false;throw Object.assign(new Error('换了人'),{code:'OFFLINE_SCOPE_CHANGED'});
    }
    return path==='/recordings/enabled'?flagOn():[];
  };
  app.run('api=fakeApi;useSavedOfflineIdentity=async()=>true');await app.run('init()');
  assert.deepEqual([[...app.context.painted],app.context.errors.length],[['public','owner'],0]);
  assert.equal(JSON.parse(app.store.get('haoduoyu.session.v1')).me.id,'owner');

  const waiting=page({saved});waiting.context.sent=[];
  waiting.run(`offlineRequest=async path=>{sent.push(path);};canQueueEarly=async()=>false;let open;
    runtime.booting=new Promise(resolve=>{open=resolve;});state.me={id:'public'};change=()=>{state.me={id:'owner'};runtime.booting=null;open();};`);
  const write=waiting.run("api('/daily-scores/2026-12-16',{method:'PUT'})");
  await settle();waiting.run('change()');
  await assert.rejects(write,error=>error.name==='AbortError');
  assert.deepEqual([...waiting.context.sent],[]);
});

test('录音开关第一次没问到：点「接着说」时再问一次，正在问就等那一次',async()=>{
  const app=page({saved});let asks=0,up=false;
  app.context.fakeApi=async path=>{
    if(path!=='/recordings/enabled')return path==='/auth/me'?me:saved.accounts;
    asks++;
    if(!up)throw Object.assign(new Error('没连上'),{code:'NETWORK_UNAVAILABLE'});
    await settle(2);return flagOn();
  };
  app.run('api=fakeApi;useSavedOfflineIdentity=async()=>true');await app.run('init()');await settle();
  assert.equal(app.run('state.recordingLibrary'),null);
  up=true;await app.run('Promise.all([runtime.askRecordings(),runtime.askRecordings()])');
  assert.deepEqual([asks,app.run('state.recordingLibrary')],[2,true]);
});

test('身份请求收到代理的错误页：什么格式都和网站一时出错一样，页面和字留着；手机里不认得的照旧报打不开',async()=>{
  for(const [status,kept] of [[502,502],[503,503],[403,undefined],[200,undefined]])for(const known of [true,false]) {
    const app=page({saved});app.context.known=known;
    app.context.fetch=async()=>new Response('<h1>Bad Gateway</h1>',{status,headers:{'content-type':'text/html'}});
    app.context.fakeApi=path=>path==='/recordings/enabled'?flagOn():app.run('sendToSite')(path);
    app.run('api=fakeApi;useSavedOfflineIdentity=async()=>known');
    const error=await app.run("apiNetwork('/auth/me')").catch(value=>value);
    assert.deepEqual([error.status,error.notFromSite],[kept,true]);
    await app.run('init()');
    assert.deepEqual([app.context.errors.length,app.context.logins.length],[known?0:1,0]);
  }
});

test('后台才发现换了人或登录失效：马上通知页面，原来排队的留在原来那个人名下；一时出错、没权限不算',async t=>{
  const deny=status=>{throw Object.assign(new Error('不行'),{status});};
  for(const [answer,lost] of [[path=>path==='/auth/me'?{id:'other',username:'另一个人',publicBusiness:true}:{scope_id:'b'.repeat(64),complete:true,projection:'current'},1],
    [()=>deny(401),1],[path=>path==='/auth/me'?undefined:deny(401),0],[()=>deny(403),0],[()=>deny(503),0]]) {
    const db=createMemoryDB(),owner={id:'public',username:'公开编辑',publicBusiness:true};let reply=null,told=0;
    const request=async path=>reply?.(path)??(path==='/auth/me'?owner:{scope_id:scope,complete:true,projection:'current'});
    const open=()=>{const app=createOfflineRuntime({db,request,online:()=>true,scopeProbe:true,onIdentityLost:()=>{told++;},
      features:{todos:true,notes:false,memos:false}});t.after(()=>app.stop());return app;};
    const first=open();await first.call('/auth/me');first.stop();
    const app=open();assert.equal(await app.useSavedIdentity('public'),true);
    await app.call('/todos',{method:'POST',body:{date,text:'合成待办'}});
    reply=answer;await app.sync({rerun:true}).catch(()=>{});await settle();
    assert.equal(told,lost);
    const rows=await db.transaction(['outbox'],'readonly',tx=>tx.getAll('outbox'));
    assert.deepEqual(rows.map(row=>row.scope),[scope]);
    if(lost)await assert.rejects(app.call('/todos',{method:'POST',body:{date,text:'旧页面再写'}}),{code:'OFFLINE_SCOPE_REQUIRED'});
  }
});

test('页面收到换人的通知：忘掉上次的身份，旧页面的写入不再发，重开一次；还没打开好时不插手',async()=>{
  const app=page({saved});let reloads=0;app.context.location.reload=()=>{reloads++;};
  app.context.fakeApi=async path=>path==='/auth/me'?me:path==='/recordings/enabled'?flagOn():saved.accounts;
  app.run('realApi=api;api=fakeApi;useSavedOfflineIdentity=async()=>true');
  const opening=app.run('init()');assert.equal(app.run('runtime.identityLost'),null);await opening;
  app.context.sent=[];
  app.run(`offlineRequest=async(path,options,request,onIdentity,active)=>{await Promise.resolve();active();sent.push(path);}`);
  const write=app.run("realApi('/todos',{method:'POST',body:{}})");
  app.run('runtime.identityLost();runtime.identityLost?.()');
  await assert.rejects(write,error=>error.name==='AbortError');
  assert.deepEqual([reloads,app.context.sent.length,app.run('state.me'),app.store.get('haoduoyu.session.v1')],[1,0,null,'']);
});

test('同一个人刚知道数据归哪一份：未来待办里没提交的字留着，碎碎念选好的月份和标签也不动；真换了人才清',()=>{
  const app=page({saved});app.context.phone={state:{scope:''}};
  app.run("getOfflineRuntime=()=>phone;state.me={id:'public',publicBusiness:true};phone.state.scope=null;current().draft='没提交的字';");
  const key=app.run('current().owner');
  app.run("ensureDailyNotesStore();notesView='history';historyMonth='2026-11';notesSelectedLabel='读书';phone.state.scope='a';ensureDailyNotesStore('life',false)");
  assert.deepEqual([app.run('current().draft'),app.run('current().owner')],['没提交的字',key]);
  assert.deepEqual([...app.run('[notesView,historyMonth,notesSelectedLabel]')],['history','2026-11','读书']);
  for(const change of ["phone.state.scope='b'","state.me={id:'other'}"]) {
    app.run("current().draft='又写了字'");app.run(change);
    app.run("ensureDailyNotesStore('life',false)");
    assert.deepEqual([app.run('current().draft'),app.run('historyMonth')],['','']);
  }
});
