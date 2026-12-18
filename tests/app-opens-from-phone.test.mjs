// 打开 App：待办和碎碎念先显示手机里存的，身份和新内容在后台核对。写入不丢、不重复，正在输入的字不动，身份失效就清掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendBundle} from '../scripts/frontend-build.mjs';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createOfflineRuntime} from '../web/offline/runtime.mjs';
import {withSchedule} from '../web/offline/cache.mjs';
import {createNoteEntriesStore} from '../web/core/note-entries-state.mjs';
import {createDiaryTitleController} from '../web/diary-title-controller.mjs';
import {keepDayHead, keepNotesAnswer, savedDayHead, withKeptLabels} from '../web/notes-phone-copy.mjs';
import {localCopies, withinTime} from '../web/core/local-first.mjs';
import {isPhoneAnswer, markPageBehind, onPageReads, pageReadState} from '../web/core/page-reads.mjs';

const scope='a'.repeat(64),stamp='2026-12-16T01:00:00.000Z',date='2026-12-16';
const settle=async(times=8)=>{for(let i=0;i<times;i++)await new Promise(resolve=>setImmediate(resolve));};
const todo=(id,text,more={})=>({id:`00000000-0000-4000-8000-00000000000${id}`,date,text,completed:false,version:1,created_at:stamp,updated_at:stamp,
  deleted_at:null,...more});
const offlineError=()=>Object.assign(new Error('没回应'),{code:'NETWORK_UNAVAILABLE'});

function phone(t) {
  const db=createMemoryDB(),net={asked:[],posts:[],time:Date.parse(stamp),items:[todo(1,'合成待办')],answer:null};
  const me={id:'public',username:'公开编辑',publicBusiness:true};
  const request=async(path,opts={})=>{
    net.asked.push(path);
    const special=net.answer?.(path,opts);if(special!==undefined)return special;
    if(path==='/auth/me')return me;
    if(path.startsWith('/workbench-snapshot/scope'))return {scope_id:scope,complete:true,projection:'current'};
    if(path==='/todos'&&opts.method==='POST'){net.posts.push(opts.body);return todo(1,'',{...opts.body});}
    if(path.startsWith('/todos?'))return {date,today:date,completed_mode:'strike',preferences_version:1,items:net.items};
    throw offlineError();
  };
  const open=()=>{
    const app=createOfflineRuntime({db,request,now:()=>net.time,online:()=>true,scopeProbe:true,scopeReuseMs:30000,
      features:{todos:true,notes:false,memos:false}});
    t.after(()=>app.stop());return app;
  };
  return {db,net,open};
}
const all=(db,store)=>db.transaction([store],'readonly',tx=>tx.getAll(store));

test('核实身份时两个问题一起问，不一个等一个；身份那个先出门',async t=>{
  const f=phone(t),app=f.open();let answer;
  f.net.answer=path=>path==='/auth/me'?new Promise(resolve=>{answer=resolve;}):undefined;
  const asking=app.call('/auth/me');await settle();
  assert.deepEqual(f.net.asked,['/auth/me','/workbench-snapshot/scope'].map(path=>f.net.asked.find(sent=>sent.startsWith(path))));
  answer({id:'public',username:'公开编辑',publicBusiness:true});await asking;
  assert.equal(app.state.verifiedScope,scope);
});

test('身份失效：手机里随时能重读的清掉，没传完的修改留着，恢复后只传一次',async t=>{
  const f=phone(t),app=f.open();
  await app.call('/auth/me');await app.call('/todos?date='+date);await localCopies.put('notes/day/life',{scope,date,entries:[]});
  assert.equal((await all(f.db,'entities')).length,1);
  f.net.answer=()=>{throw offlineError();};
  await app.call('/todos',{method:'POST',body:{id:todo(2).id,date,text:'没传完的'}});app.stop();
  f.net.answer=()=>{throw Object.assign(new Error('失效'),{status:401});};
  const refused=f.open();await refused.useSavedIdentity('public');
  f.net.answer=path=>{if(path.startsWith('/todos?'))throw Object.assign(new Error('只有本人能用'),{status:401});};
  await assert.rejects(refused.call('/todos?date='+date),{status:401});refused.stop();
  assert.equal((await all(f.db,'entities')).length,2,'某个接口不让用，不等于身份失效');
  f.net.answer=()=>{throw Object.assign(new Error('失效'),{status:401});};
  const closed=f.open();await assert.rejects(closed.call('/auth/me'),{status:401});
  assert.equal(await closed.useSavedIdentity('public'),false,'下次打开不再借用');
  assert.deepEqual((await all(f.db,'entities')).map(row=>row.dirty),[true]);
  assert.equal((await all(f.db,'outbox')).length,1);
  assert.equal((await all(f.db,'meta')).some(row=>/get:|snapshot/.test(row.key)),false);
  assert.equal(await localCopies.get('notes/day/life'),undefined);
  closed.stop();f.net.answer=null;
  const back=f.open();await back.call('/auth/me');await back.sync({rerun:true});await back.sync({rerun:true});
  assert.deepEqual(f.net.posts.map(body=>body.text),['没传完的']);
});

test('核实身份迟迟没回应：10 秒后先用手机里的，手机里没有的陪它等到底；一答上来就通知补核对，不重复问',async t=>{
  const f=phone(t),first=f.open(),told=[];await first.call('/auth/me');await first.call('/todos?date='+date);first.stop();
  markPageBehind(false);onPageReads(event=>told.push(event));t.after(()=>{onPageReads(()=>{});markPageBehind(false);});
  t.mock.timers.enable({apis:['setTimeout']});
  const app=f.open(),waiting=[];await app.useSavedIdentity('public');
  f.net.answer=path=>path==='/auth/me'||path.startsWith('/workbench-snapshot/scope')?new Promise(resolve=>waiting.push(()=>resolve(
    path==='/auth/me'?{id:'public',username:'公开编辑',publicBusiness:true}:{scope_id:scope,complete:true,projection:'current'}))):
    path.endsWith('2026-12-01')?{date:'2026-12-01',today:date,completed_mode:'strike',preferences_version:1,items:[]}:undefined;
  const asking=app.call('/auth/me');await settle();
  f.net.time+=10000;t.mock.timers.tick(10000);
  assert.equal((await asking).offlineIdentity,true);
  f.net.asked=[];f.net.items=[todo(1,'合成待办'),todo(3,'新来的')];
  const day=app.call('/todos?date='+date);await settle();t.mock.timers.tick(0);
  assert.equal((await day).items.length,1);
  assert.equal(isPhoneAnswer(await day),true);
  assert.deepEqual([pageReadState().behind,told.includes('behind'),told.includes('answered')],[true,true,false]);
  let other=null;const missing=app.call('/todos?date=2026-12-01').then(value=>{other=value;});
  await settle();t.mock.timers.tick(0);await settle();
  assert.equal(other,null,'手机里没有这一天，不能说没有，接着等');
  assert.deepEqual(f.net.asked,[],'还在等同一次核实，没有另外再问');
  for(const answer of waiting)answer();await missing;
  assert.deepEqual([other.items.length,isPhoneAnswer(other),told.includes('answered')],[0,false,true]);
  assert.equal((await app.call('/todos?date='+date)).items.length,2);
});

test('只有手机里真有能顶上的，读取才带上「10 秒收手」；保存前先读的、补核对的、只认网站的都不带',async t=>{
  const f=phone(t),app=f.open(),sent=[];await app.call('/auth/me');await app.call('/todos?date='+date);
  f.net.answer=(path,opts)=>{if(path.startsWith('/todos?'))sent.push(opts.stocked);};
  for(const options of [{},{patient:true},{requireNetwork:true}])await app.call('/todos?date='+date,options);
  assert.deepEqual(sent.map(Boolean),[true,false,false]);assert.equal(await sent[0](),true);
  sent.length=0;f.net.answer=(path,opts)=>{if(!path.startsWith('/todos?'))return;sent.push(opts.stocked);return sent[0]().then(stock=>{
    assert.equal(stock,false,'这一天手机里没有');return {date:'2026-12-02',today:date,completed_mode:'strike',preferences_version:1,items:[]};});};
  await app.call('/todos?date=2026-12-02');assert.equal(sent.length,1);
});

test('普通读取：一直没动静才掐断；慢但一直在下的不掐',async()=>{
  const slow=await withinTime(async(signal,alive)=>{for(let i=0;i<5;i++){await new Promise(resolve=>setTimeout(resolve,30));alive();}return signal.aborted;},80);
  assert.equal(slow,false);
  let stopped=false;
  await assert.rejects(withinTime(signal=>new Promise(()=>signal.addEventListener('abort',()=>{stopped=true;})),30),{code:'NETWORK_UNAVAILABLE'});
  assert.equal(stopped,true);
  let asked=0;const late=new Promise(resolve=>setTimeout(resolve,90,'到了'));
  assert.equal(await withinTime(()=>late,30,undefined,{stocked:async()=>{asked++;return false;},patient:2000}),'到了');
  await assert.rejects(withinTime(()=>new Promise(()=>{}),30,undefined,{stocked:async()=>true,patient:2000}),{code:'NETWORK_UNAVAILABLE'});
  assert.equal(asked,1);
});

const note=(id,text,labels,more={})=>({id:`00000000-0000-4000-8000-00000000001${id}`,category:'life',date,text,label:labels[0]||null,labels,labels_version:3,version:1,
  deleted:false,can_edit:true,created_at:stamp,updated_at:stamp,content_hash:'b'.repeat(64),...more});
const day=(entries,version=3)=>({category:'life',date,entries,can_edit:true,labels_version:version});
const oneLabel=row=>{const {labels,...rest}=row;return {...rest,labels_version:1};};
function notes(load) {
  return createNoteEntriesStore({category:'life',load,loadEntry:async()=>{throw offlineError();},loadOperation:async()=>{},put:async()=>{throw offlineError();},
    remove:async()=>{},restore:async()=>{},setTimer:()=>1,clearTimer(){},onChange(){},onSaved(){}});
}

test('碎碎念：手机里的先摆出来，网站的到了就换上，标签跟着补全；网站的先到就不再摆旧的',async()=>{
  let answer;const store=notes(()=>new Promise(resolve=>{answer=resolve;})),row=note(1,'合成一条',['读书','电影']);
  const reading=store.read(date);
  assert.equal(store.showSaved(date,day([oneLabel(row)],1)),true);
  assert.deepEqual(store.entry(row.id).labels,['读书']);
  answer(day([row,note(2,'别处新写的',[])]));await reading;
  assert.deepEqual(store.entry(row.id).labels,['读书','电影']);
  assert.equal(store.page(date).ids.length,2);
  assert.equal(store.showSaved(date,day([])),false);
  assert.equal(store.page(date).ids.length,2);
  store.dispose();
});

test('碎碎念：手机里的刚摆出来就动手改，网站的到了也不盖掉正在打的字',async()=>{
  let answer;const store=notes(()=>new Promise(resolve=>{answer=resolve;})),row=note(1,'合成一条',['读书']);
  const reading=store.read(date);store.showSaved(date,day([row]));
  store.edit(row.id,'正在改的字');
  answer(day([note(1,'别处改过的',['读书'],{version:2})]));await reading;
  assert.equal(store.entry(row.id).draft,'正在改的字');assert.equal(store.entry(row.id).dirty,true);
  store.dispose();
});

test('手机里那份按上次的完整答复补全标签，改过的、换了人的都不拿来补',async()=>{
  const row=note(1,'合成一条',['读书','电影']),list=day([oneLabel(row)],1);
  keepNotesAnswer(scope,'life',date,day([row]));await settle();
  assert.deepEqual((await withKeptLabels(scope,'life',date,list)).entries[0].labels,['读书','电影']);
  for(const other of [await withKeptLabels('c'.repeat(64),'life',date,list),await withKeptLabels(scope,'life','2026-12-15',list),
    await withKeptLabels(scope,'life',date,day([oneLabel({...row,text:'改过'})],1))]) assert.equal(other.entries[0].labels,undefined);
  keepDayHead(scope,'score',date,8);await settle();
  assert.equal(await savedDayHead(scope,'score',date),8);assert.equal(await savedDayHead(scope,'score','2026-12-17'),null);
});

test('小标题：先摆上次的，读到网站的以前不能改，也不会存回去',async()=>{
  let answer;const sent=[];
  const title=createDiaryTitleController({identity:()=>'one',date:()=>date,visible:()=>false,isGuest:()=>false,root:()=>null,
    request:(path,options)=>{sent.push(options.method||'GET');return new Promise(resolve=>{answer=resolve;});}});
  const loading=title.load(date);title.showSaved(date,'上次的');
  title.edit('抢着改');await title.save();
  assert.deepEqual(sent,['GET']);
  answer({date,title:'网站的',version:3});await loading;
  title.showSaved(date,'上次的');title.edit('网站的');await title.save();
  assert.deepEqual(sent,['GET'],'旧的没有盖回来，也没有多存一次');
});

test('整份快照不带截止日：同一版上次读到过的补上，版本变了、没读到过的就不补',()=>{
  const row=id=>({id,text:'合成未来',completed:false,version:1}),cached={data:{items:[{...row('a'),due_date:date,note:'备注'},{...row('b'),due_date:date}]}};
  const value=withSchedule({saved_at:1,data:{items:[{...row('a'),completed:true},{...row('b'),version:2},row('c')],snapshot_complete:true}},cached);
  assert.deepEqual(value.data.items,[{...row('a'),completed:true,due_date:date,note:'备注'},{...row('b'),version:2},row('c')]);
  assert.deepEqual(withSchedule({data:{items:[row('a')]}},undefined).data.items,[row('a')]);
});

// 用打包后的真页面代码跑一遍启动，只把网络和画页面换成替身。
const source=Buffer.from(await frontendBundle()).toString('utf8').replace(/init\(\);\s*$/,'');
function page(href,saved) {
  const store=new Map(saved?[['haoduoyu.session.v1',JSON.stringify(saved)]]:[]);
  const node=()=>({innerHTML:'',dataset:{},style:{},isConnected:true,querySelector(){return null;},querySelectorAll(){return [];},contains(){return false;},
    setAttribute(){},removeAttribute(){},focus(){},addEventListener(){}});
  const nodes=new Map(['#app','#overlay','#page-content'].map(key=>[key,node()])),body=node();
  const context=vm.createContext({location:{href,search:new URL(href).search},history:{pushState(){},replaceState(){}},
    document:{body,activeElement:body,visibilityState:'visible',querySelector:key=>nodes.get(key)||null,querySelectorAll:()=>[],addEventListener(){}},
    localStorage:{getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)},
    window:{addEventListener(){},removeEventListener(){},dispatchEvent(){},scrollTo(){},setInterval:()=>1,clearInterval(){}},
    fetch:async()=>{throw new Error('不该真的联网');},Response,Headers,AbortController,AbortSignal,DOMException,Event,URL,URLSearchParams,Intl,console,TextDecoder,
    structuredClone,crypto:{randomUUID:()=>'synthetic-id'},requestAnimationFrame(){},setTimeout:(run,ms)=>{const timer={run,ms};context.timers.push(timer);return timer;},clearTimeout:timer=>{if(timer)timer.run=null;},timers:[],Blob});
  new vm.Script(source).runInContext(context);
  Object.assign(context,{painted:[],errors:[],logins:[],me:{id:'public',username:'公开编辑',publicBusiness:true}});
  const run=code=>vm.runInContext(code,context);
  run(`resetSessionIndexes=()=>{};updateRoute=()=>{};renderShell=()=>painted.push([state.page,state.me?.id].join());
    renderLogin=()=>logins.push(1);renderInitializationError=message=>errors.push(message);startFocusClock=openFocusFromRoute=()=>{};`);
  return {context,run,store};
}
const saved={me:{id:'public',username:'公开编辑',publicBusiness:true},accounts:[],diaryPage:true};

test('打开待办、碎碎念：手机里认得这个人就先画，不等网站；不认得就等核实完再画，只画一次',async()=>{
  for(const [name,drawn] of [['todos','todos'],['focus','todos'],['notes','notes']])for(const known of [true,false]) {
    const app=page('http://localhost/?page='+name,saved);let answer;
    app.context.known=known;app.context.fakeApi=path=>path==='/auth/me'?new Promise(resolve=>{answer=resolve;}):
      path==='/recordings/enabled'?Promise.resolve({enabled:true,diaryPage:true}):new Promise(()=>{});
    app.run('api=fakeApi;useSavedOfflineIdentity=async()=>known');
    void app.run('init()');await settle();
    assert.deepEqual([...app.context.painted],known?[drawn+',public']:[]);
    assert.ok(app.run('runtime.booting'),'身份没核实完，写入和别的读取先排队');
    answer(app.context.me);await settle();
    assert.deepEqual([...app.context.painted],[drawn+',public'],'账号列表没回来也已经能用，没有画第二遍');
    assert.equal(app.run('runtime.booting'),null);
  }
});

test('登录失效：忘掉存下的身份和日记，回登录页',async()=>{
  const app=page('http://localhost/?page=todos',saved);let forgot=0;app.context.forgot=()=>{forgot++;};
  app.context.fakeApi=async()=>{throw Object.assign(new Error('失效'),{status:401});};
  app.run('api=fakeApi;useSavedOfflineIdentity=async()=>true;forgetBook=async()=>forgot();');await app.run('init()');
  assert.deepEqual([app.context.logins.length,app.store.get('haoduoyu.session.v1'),forgot],[1,'',1]);
});

test('手机里真有的读取等 10 秒，没有存货的、发碎碎念前的检查等足一分钟，写入和上传不设上限',async()=>{
  const app=page('http://localhost/?page=todos');
  app.run("fetch=()=>new Promise(()=>{});state.me={id:'public'};has=async()=>true;none=async()=>false;");
  const fire=ms=>{const due=app.context.timers.filter(timer=>timer.run&&timer.ms===ms);due.forEach(timer=>{const work=timer.run;timer.run=null;work();});};
  for(const [path,options,first,then] of [['/todos?date='+date,'{stocked:has}',10000,'断'],['/todos?date='+date,'{stocked:none}',10000,50000],
    ['/note-entries?category=life&date='+date,"{headers:{'X-Note-Labels-Version':'3'}}",60000,'断'],['/diary-titles/'+date,'{}',60000,'断'],
    ['/todos',"{method:'POST',body:{}}",null],['/ai-reviews/run',"{method:'POST',body:{}}",null]]) {
    app.context.timers.length=0;app.context.path=path;let end='';
    void app.run(`sendToSite(path,${options})`).catch(error=>{end=error.code;});await settle(2);
    const long=()=>app.context.timers.filter(timer=>timer.run&&timer.ms>=10000).map(timer=>timer.ms);
    assert.deepEqual(long(),first?[first]:[],path);
    if(!first)continue;
    fire(first);await settle(3);
    if(then==='断')assert.equal(end,'NETWORK_UNAVAILABLE');
    else {assert.deepEqual([end,long()],['',[then]]);fire(then);await settle(3);assert.equal(end,'NETWORK_UNAVAILABLE');}
  }
});

test('发碎碎念前还在等网站：随时能取消，字和标签留着；晚到的答复不会再发出去，再点一次发送才发、只发一条',async()=>{
  for(const late of ['答复到了','一直没连上']) {
    const app=page('http://localhost/?page=notes');Object.assign(app.context,{TextEncoder,row:note(1,'',['读书'])});
    app.run(`state.me={id:'public',publicBusiness:true};var asks=[],sent=[],held=[];
      apiNetwork=(path,options={})=>{
        if(options.method==='PUT'){sent.push(options.body.text);return new Promise(resolve=>{held.put=()=>resolve({...row,...options.body,version:1,labels_version:3});});}
        return new Promise((resolve,reject)=>{asks.push({ok:()=>resolve({category:'life',date:'${date}',entries:[],can_edit:true,labels_version:3}),
          no:()=>reject(Object.assign(new Error('没连上'),{code:'NETWORK_UNAVAILABLE'}))});});};
      api=async(path,options={})=>{if(options.method)sent.push('排队:'+options.body.text);return {};};
      var way=dailyNotesTransport('life',notesIdentityNow(),()=>{});
      var store=createNoteEntriesStore({category:'life',manualSave:true,multiLabels:true,load:async()=>({}),loadEntry:async()=>({}),loadOperation:async()=>({}),
        put:(id,body,options)=>way.noteWrite('/note-entries/'+id,{...options,method:'PUT',body}),remove:async()=>{},restore:async()=>{},
        uuid:()=>row.id,setTimer:()=>1,clearTimer(){},onChange(){},onSaved(){}});
      store.page('${date}').loaded=store.page('${date}').canEdit=true;dailyNotesToday=()=>'${date}';
      var item=store.start('${date}',{labels:['读书']});store.edit(item.id,'合成的字');`);
    void app.run('store.save(item.id)');await settle(2);
    assert.deepEqual([app.run('noteSendWaiting(item)'),app.run('asks.length'),app.run('sent.length')],[true,1,0],'还在等，什么都没发');
    assert.equal(app.run('store.cancelWaiting(item.id)'),true);
    assert.deepEqual(JSON.parse(app.run('JSON.stringify([item.draft,item.labels,item.dirty,item.pending,item.phase])')),['合成的字',['读书'],true,null,'dirty']);
    app.run(late==='答复到了'?'asks[0].ok()':'asks[0].no()');await settle();
    assert.equal(app.run('sent.length'),0,late+'：取消过的不发、也不排队');

    void app.run('store.save(item.id)');await settle(2);app.run('asks[1].ok()');await settle();
    assert.deepEqual([...app.run('sent')],['合成的字']);
    assert.deepEqual([app.run('noteSendWaiting(item)'),app.run('store.cancelWaiting(item.id)')],[false,false],'写请求出了门就不能再取消');
    app.run('held.put()');await settle();
    assert.deepEqual([app.run('item.phase'),app.run('sent.length')],['saved',1]);
  }
});

test('等网站时取消，再从底栏写一条：是全新空白的一条，不带上一条的字、不盖掉那条草稿；两条都发完各写一次',async()=>{
  const app=page('http://localhost/?page=notes');Object.assign(app.context,{TextEncoder,row:note(1,'',[])});
  app.run(`state.me={id:'public',publicBusiness:true};var asks=[],puts=[],n=0;
    apiNetwork=(path,options={})=>{
      if(options.method==='PUT'){puts.push([path.split('/').pop(),options.body.text,options.body.version]);return Promise.resolve({...row,...options.body,id:path.split('/').pop(),version:1,labels_version:3});}
      return new Promise(resolve=>{asks.push(()=>resolve({category:'life',date:'${date}',entries:[],can_edit:true,labels_version:3}));});};
    api=async()=>({});
    var way=dailyNotesTransport('life',notesIdentityNow(),()=>{});
    var store=createNoteEntriesStore({category:'life',manualSave:true,multiLabels:true,load:async()=>({}),loadEntry:async()=>({}),loadOperation:async()=>({}),
      put:(id,body,options)=>way.noteWrite('/note-entries/'+id,{...options,method:'PUT',body}),remove:async()=>{},restore:async()=>{},
      uuid:()=>'00000000-0000-4000-8000-0000000002'+String(++n).padStart(2,'0'),setTimer:()=>1,clearTimer(){},onChange(){},onSaved(){}});
    store.page('${date}').loaded=store.page('${date}').canEdit=true;dailyNotesToday=()=>'${date}';
    var first=store.start('${date}');store.edit(first.id,'第一条');`);
  void app.run('store.save(first.id)');await settle(2);
  assert.equal(app.run('store.cancelWaiting(first.id)'),true);
  app.run(`var second=store.start('${date}')`);
  assert.notEqual(app.run('second.id'),app.run('first.id'),'新写的一条有自己的编号');
  assert.deepEqual([app.run('second.draft'),app.run('first.draft')],['','第一条'],'新的一条是空的，上一条的字留在草稿里');
  app.run('store.edit(second.id,\'第二条\')');
  app.run('asks[0]()');await settle();
  assert.equal(app.run('puts.length'),0,'取消过的不发');
  void app.run('store.save(second.id)');await settle(2);app.run('asks[1]()');await settle();
  void app.run('store.save(first.id)');await settle(2);app.run('asks[2]()');await settle();
  assert.deepEqual(JSON.parse(app.run('JSON.stringify(puts)')),[[app.run('second.id'),'第二条',0],[app.run('first.id'),'第一条',0]],'两条各发一次，编号不同');
  assert.deepEqual([app.run('first.phase'),app.run('second.phase'),app.run('first.draft'),app.run('second.draft')],['saved','saved','第一条','第二条']);
  app.run(`var third=store.start('${date}')`);
  assert.ok(![app.run('first.id'),app.run('second.id')].includes(app.run('third.id')),'都发完了，再写还是新的一条');
});

test('刚打开、身份还没核实完：录音开关按待确认算，说的话先在手机里留原声；核实后照网站的来',async()=>{
  for(const where of ['notes','diary','todos']) {
    const app=page('http://localhost/?page='+where,{...saved,diaryPage:true});let answer;
    app.context.fakeApi=async path=>path==='/auth/me'?new Promise(resolve=>{answer=()=>resolve(app.context.me);}):path==='/recordings/enabled'?{enabled:false,diaryPage:false}:saved.accounts;
    app.run('api=fakeApi;useSavedOfflineIdentity=async()=>true;kept=[];recordingLibraryHooks=()=>({holdVoice:async held=>{kept.push(held.blob.size);return "合成编号";}})');
    assert.equal(app.run('state.recordingLibrary'),false);
    const opening=app.run('init()');await settle(2);
    assert.equal(app.run('state.recordingLibrary'),null,where);
    if(where==='diary')assert.equal(app.run('state.me'),null,'日记未核验时不认上次身份');
    const held=await app.run("voiceHoldAudio({chunks:[new Blob(['合成声音'])],identity:notesIdentityNow(),owner:voiceOwner(me),startedAt:1},2,Promise.resolve())");
    assert.equal(held.id,'合成编号');assert.equal(app.run('kept.length'),1);
    answer();await opening;await settle();
    assert.equal(app.run('state.recordingLibrary'),false,'网站明确说关着才算关');
  }
});

test('待办：手机里的先摆，网站的先到或已经动手改了就不摆',async()=>{
  const app=page('http://localhost/?page=todos');
  app.context.item=todo(1,'手机里的');
  app.run(`state.me=me;state.page='todos';paintTodos=()=>painted.push(1);let give;phoneCopy=()=>new Promise(resolve=>{give=resolve;});
    answer=()=>give({items:[item],completed_mode:'strike',preferences_version:1});`);
  for(const [change,shown] of [['',true],['day.loaded=true',false],['day.revision++',false]]) {
    app.context.painted.length=0;
    app.run(`day=todoDay();day.items=[];day.loaded=false;showing=showSavedTodos(day,todoOwner());${change};answer()`);await app.run('showing');
    assert.equal(app.run('day.items.length'),shown?1:0);assert.equal(app.context.painted.length,shown?1:0);
  }
});
