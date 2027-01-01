import test from 'node:test';
import assert from 'node:assert/strict';
import {createSync,empty} from '../ui/store.mjs';
const id='lib-24264';
const row=(chapter,revision)=>({...empty(id),chapter,progress:chapter*2,revision,saved:true});
const disk=records=>({get:async()=>structuredClone([...records.values()]),put:async([[_,key,value]])=>records.set(key,structuredClone(value)),
  swap:async(_,key,make)=>records.set(key,structuredClone(make(structuredClone(records.get(key)))))});
function make(remote,records=new Map()){
  const store=disk(records);
  return createSync({remote,store,notify:()=>{},redraw:()=>{}});
}
test('书架刷新在开书后返回，后续滚动不会借用新版本覆盖另一端',async()=>{
  const late=Promise.withResolvers();
  let puts=0;
  const sync=make(async(_path,options)=>{
    if(options)puts++;
    return late.promise;
  },new Map([[id,row(1,1)]]));
  const refresh=sync.refresh();
  sync.reading(id);
  late.resolve({items:[row(7,2)]});
  await refresh;
  assert.equal(sync.change(id,{chapter:1}),false);
  assert.equal(sync.change(id,{saved:false}),false);
  assert.equal(puts,0);
  assert.equal(sync.read(id).chapter,7);
  sync.choose(id,false);
  assert.equal(sync.read(id).recovery,undefined);
});
test('服务端写入后回包中断，重开时以未确认的版本恢复并继续保存新进度',async()=>{
  const records=new Map();
  const sent=[];
  const deferred=Promise.withResolvers();
  let server=empty(id);
  const remote=async(_,options)=>{
    if(!options)return {items:[server]};
    const body=JSON.parse(options.body);
    sent.push(body.chapter);
    if(server.revision!==body.revision)return {conflict:true,item:server};
    server={id,...body,revision:body.revision+1};
    if(server.revision===1)return deferred.promise;
    return {item:server};
  };
  const one=make(remote,records);
  one.change(id,{chapter:2});
  one.change(id,{chapter:3});
  deferred.reject(new Error('合成中断'));
  await one.flush(id);
  assert.equal(server.chapter,2);
  const two=make(remote,records);
  await two.init();
  await two.flush(id);
  assert.deepEqual(sent,[2,2,3]);
  assert.equal(server.chapter,3);
  assert.equal(two.read(id).pending,undefined);
  assert.equal(server.revision,2);
});
test('真正的冲突保留两份进度，只有明确选本机才会提交新版本',async()=>{
  const remoteItem=row(8,2);
  let puts=0;
  const sync=make(async(_,options)=>{
    puts++;
    if(puts===1)return {conflict:true,item:remoteItem};
    const req=JSON.parse(options.body);
    assert.equal(req.revision,2);
    return {item:{id,...req,revision:3}};
  });
  sync.change(id,{chapter:5});
  await sync.flush(id);
  assert.equal(sync.read(id).recovery.chapter,5);
  assert.equal(sync.read(id).chapter,8);
  assert.equal(puts,1);
  sync.choose(id,true);
  await sync.flush(id);
  assert.equal(sync.read(id).chapter,5);
  assert.equal(sync.read(id).saved,true);
  assert.equal(puts,2);
});
test('仅本机书架在关闭重开后保留进度，且不向未接入的同步库读写',async()=>{
  const records=new Map();
  const store=disk(records);
  let requests=0;
  const start=()=>createSync({store,cloud:false,remote:async()=>{requests++;},notify:assert.fail,redraw:()=>{}});
  const a=start();
  await a.init();
  a.change(id,{chapter:8,offset:.42,progress:7,saved:true});
  await a.flush(id);
  a.stop();
  const b=start();
  await b.init();
  await b.refresh();
  b.retry();
  assert.equal(b.read(id).chapter,8);
  assert.equal(b.read(id).offset,.42);
  assert.equal(b.read(id).saved,true);
  assert.equal(requests,0);
});
test('正在读的书不挪位置，但记下另一台读到哪、最远处和读过的段落；选掉过的不塞回来',async()=>{
  const sync=createSync({cloud:false,store:disk(new Map()),remote:assert.fail,notify:assert.fail,redraw:()=>{}});
  sync.change(id,{chapter:2,offset:0,seen:'2:0-3'});
  sync.reading(id);
  const other={chapter:6,offset:0,progress:60,at:9,stamp:'stamp-bb'},place={chapter:2,offset:0,progress:20,updatedAt:9,other,reach:{chapter:6,offset:0},seen:'6:0-5'};
  assert.equal(sync.adopt(id,place,true),false);
  const now=sync.read(id);
  assert.deepEqual([now.chapter,now.other.chapter,now.reach.chapter,now.seen],[2,6,6,'2:0-3;6:0-5']);
  sync.change(id,{other:null});
  sync.adopt(id,place,false);
  assert.equal(sync.read(id).other,null);
  sync.reading(null);
  assert.equal(sync.adopt(id,{...place,chapter:5},true),true);
  assert.equal(sync.read(id).chapter,2,'旧回包不能覆盖刚翻的位置');
  sync.adopt(id,{...place,chapter:5,updatedAt:Date.now()+1000},true);
  assert.equal(sync.read(id).chapter,5);
});
// 同一个浏览器的两个窗口：旧窗口开着书停在第 2 章，新窗口收下另一台读到的第 6 章。
async function twoWindows(at=Date.now()){
  const records=new Map(),start=()=>createSync({cloud:false,store:disk(records),remote:assert.fail,notify:assert.fail,redraw:()=>{}});
  const old=start();
  await old.init();
  old.change(id,{chapter:2,offset:0,progress:20,saved:true});
  old.reading(id);
  const fresh=start();
  await fresh.init();
  assert.equal(fresh.adopt(id,{chapter:6,offset:0,progress:60,updatedAt:at+1000,from:'stamp-66',seen:'6:0-5'}),true);
  return {old,fresh,records};
}
test('两个窗口：旧窗口停着没翻页，不拿旧位置盖掉另一台读到的',async()=>{
  const {old,records}=await twoWindows();
  assert.equal((await old.latest())[0].chapter,6,'同步时用新的');
  old.keep(id,{seen:'2:0-3'});
  await 0;
  assert.deepEqual([records.get(id).chapter,records.get(id).seen],[6,'2:0-3;6:0-5']);
  assert.equal(old.read(id).chapter,2,'眼前的不跳');
});
test('两个窗口：旧窗口又翻一页，另一台的位置记在旁边，只记一次',async()=>{
  const {old,records}=await twoWindows(Date.now()+600000);   // 那一台的钟快十分钟
  old.change(id,{chapter:2,offset:.5,progress:25});
  await 0;
  const saved=records.get(id);
  assert.deepEqual([saved.chapter,saved.offset,saved.other.chapter,saved.other.stamp],[2,.5,6,'stamp-66']);
  assert.equal((await old.latest())[0].offset,.5,'后翻的算数');
  old.change(id,{other:null});
  old.change(id,{chapter:3,offset:0});
  await 0;
  assert.deepEqual([records.get(id).chapter,records.get(id).other],[3,null],'选过就不再问');
});

// 浏览器的本机小抽屉，几页共用。
function drawer(){
  const kept=new Map();
  globalThis.localStorage={getItem:k=>kept.get(k)??null,setItem:(k,v)=>kept.set(k,v),removeItem:k=>kept.delete(k),key:i=>[...kept.keys()][i]??null,get length(){return kept.size;}};
  return kept;
}
const page=(store,scope='甲')=>createSync({cloud:false,scope,store,remote:assert.fail,notify:()=>{},redraw:()=>{}});
// 读得到、写不完的数据库，就像关页那一刻。
const stuck=records=>({...disk(records),put:()=>new Promise(()=>{}),swap:()=>new Promise(()=>{})});
test('离开那一刻数据库没写完：另记的那份下次合回去；数据库里更新的不动',async()=>{
  const kept=drawer();
  try{
    const records=new Map(),lost=page(stuck(records));
    await lost.init();lost.reading('书');lost.change('书',{chapter:2,offset:.4,progress:30});lost.hold();
    // 换个人登录看不到，也不清掉。
    const other=page(disk(new Map()),'乙');
    await other.init();
    assert.equal(other.read('书').updatedAt,0);
    const next=page(disk(records));
    await next.init();
    assert.deepEqual([next.read('书').chapter,next.read('书').offset,next.read('书').saved],[2,.4,true]);
    assert.equal(records.get('书').offset,.4);
    assert.equal(kept.size,0,'写进数据库了才清掉');
    lost.hold();
    records.set('书',{...next.read('书'),chapter:5,updatedAt:next.read('书').updatedAt+1000});
    const last=page(disk(records));
    await last.init();
    assert.deepEqual([last.read('书').chapter,records.get('书').chapter,kept.size],[5,5,0]);
  }finally{delete globalThis.localStorage;}
});
test('两页开同一本书：停着没动的那页后关掉，不把刚读到的 0.8 盖回 0.2',async()=>{
  const kept=drawer();
  try{
    const records=new Map(),idle=page(disk(records));
    await idle.init();idle.reading('书');idle.change('书',{chapter:0,offset:.2,progress:20,reach:{chapter:0,offset:.2}});
    await new Promise(setImmediate);
    // 另一页接着读到 0.8，关得太快，数据库没写完。
    const busy=page(stuck(records));
    await busy.init();busy.reading('书');busy.change('书',{offset:.8,progress:80,reach:{chapter:0,offset:.8}});busy.hold();
    idle.hold();idle.stop();
    const next=page(disk(records));
    await next.init();
    assert.deepEqual([next.read('书').offset,next.read('书').reach.offset,records.get('书').offset],[.8,.8,.8]);
    // 反过来先关闲着的那页，也一样。
    const again=page(disk(records)),fast=page(stuck(records));
    await again.init();again.reading('书');await fast.init();fast.reading('书');
    again.hold();fast.change('书',{offset:.9,progress:90});fast.hold();again.hold();
    const end=page(disk(records));
    await end.init();
    assert.equal(end.read('书').offset,.9);
    assert.equal(kept.size,0);
  }finally{delete globalThis.localStorage;}
});
test('两页读不同的书，都没写完就关：两本的进度都留下；写不进数据库时另记的那份不清',async()=>{
  const kept=drawer();
  try{
    const records=new Map(),one=page(stuck(records)),two=page(stuck(records));
    await one.init();one.reading('甲书');one.change('甲书',{chapter:3});
    await two.init();two.reading('乙书');two.change('乙书',{chapter:4});
    one.hold();two.hold();
    // 这一页又从甲书翻到乙书，两本都没写完。
    one.reading('丙书');one.change('丙书',{chapter:7});one.hold();
    const full=page({...disk(records),swap:async()=>{throw new Error('空间不足');}});
    await full.init();
    assert.equal(kept.size,3);
    const next=page(disk(records));
    await next.init();
    assert.deepEqual(['甲书','乙书','丙书'].map(id=>records.get(id).chapter),[3,4,7]);
    assert.equal(kept.size,0);
  }finally{delete globalThis.localStorage;}
});
test('正读着的这页停着：收下别的设备的位置时，不把另一页刚写的进度盖掉',async()=>{
  const {old,fresh,records}=await twoWindows();
  fresh.change(id,{chapter:8,offset:.8,progress:88});
  await 0;
  const other={chapter:4,offset:0,progress:40,at:9,stamp:'stamp-cc'};
  assert.equal(old.adopt(id,{chapter:8,offset:.8,progress:88,updatedAt:9,other,reach:{chapter:9,offset:0}},true),false);
  await 0;
  const saved=records.get(id);
  assert.deepEqual([saved.chapter,saved.offset,saved.reach.chapter,saved.other.stamp],[8,.8,9,'stamp-cc']);
  assert.equal(old.read(id).chapter,2,'眼前的不跳');
});
test('等云盘回话时又翻了几页：云端那份不盖本机，记在旁边由本人选',async()=>{
  const place={chapter:6,offset:0,progress:60,updatedAt:Date.now()+600000,from:'stamp-66',seen:'6:0-5'};
  for(const here of [true,false]){
    const records=new Map(),store=disk(records),one=page(store,''),two=page(store,'');
    await one.init();one.change(id,{chapter:2,offset:0,seen:'2:0-3'});
    await two.init();
    const at=one.read(id).updatedAt;
    (here?one:two).change(id,{chapter:3,offset:.5,progress:35});   // 这一页或另一页
    await 0;
    one.adopt(id,place,false,at);
    await 0;
    const saved=records.get(id);
    assert.deepEqual([saved.chapter,saved.offset,saved.other?.chapter,saved.other?.stamp,saved.seen],[3,.5,6,'stamp-66','2:0-3;6:0-5']);
    await one.look(id);
    assert.equal(one.read(id).chapter,3);
  }
});
test('书架上再打开时先看一眼本机：另一页刚读到的算数',async()=>{
  const records=new Map(),one=page(disk(records),''),two=page(disk(records),'');
  await one.init();one.change(id,{chapter:2});
  await 0;
  await two.init();two.change(id,{chapter:8});
  await 0;
  await one.look(id);
  assert.equal(one.read(id).chapter,8);
  two.change(id,{chapter:9});await 0;
  one.reading(id);await one.look(id);
  assert.equal(one.read(id).chapter,8,'正读着的不跳');
});

import {latestReading} from '../ui/store.mjs';
import {fold} from '../merge.mjs';
const dec=Date.parse('2026-12-28T18:19:00+08:00'),jan=Date.parse('2027-01-01T13:36:00+08:00');
test('跨年离线回放，两端顺序相反，回读也按实际时间，保留另一处和阅读证据',t=>{
  t.mock.timers.enable({apis:['Date'],now:jan+1000});
  const event=(chapter,at)=>({id:'p:'+id,stamp:'stamp-'+chapter,past:[],at,
    data:{chapter,offset:.2,progress:chapter,seen:chapter+':1-4',reach:{chapter,offset:.2}}});
  for(const [first,last] of [[70,78],[78,70]]){
    const a=event(first,dec),b=event(last,jan);
    for(const [one,two] of [[a,b],[b,a]]){
      let {record}=fold(one,two);
      for(let n=0;n<90;n++)({record}=fold(record,a));
      const saved={...record.data,updatedAt:record.at};
      assert.equal(latestReading(saved).chapter,last);
      assert.equal(saved.other.chapter,first);
      assert.equal(saved.reach.chapter,78);
      assert.equal(saved.seen,'70:1-4;78:1-4');
      assert.equal(latestReading({...saved,updatedAt:dec,other:{...saved.other,at:jan}}).chapter,first);
    }
  }
});
test('同刻、缺失、未来及仅有服务器写入时间，不代选或丢弃待同步进度',t=>{
  t.mock.timers.enable({apis:['Date'],now:jan});
  for(const at of [jan,undefined,NaN,0,jan+1,'2026-12-28']){
    assert.equal(latestReading({updatedAt:jan,other:{at}}),null);
  }
  const pending={chapter:78,updatedAt:jan,recovery:{chapter:70,readAt:dec}};
  assert.equal(latestReading(pending),null);
  assert.equal(latestReading({...pending,readAt:jan}).chapter,78);
  assert.equal(latestReading({...pending,readAt:dec-1}),pending.recovery);
});

test('早滚动的窗口晚落盘，不拿旧快照盖掉新窗口，也不把旧进度发回服务端',async()=>{
  const records=new Map(),sent=[];
  const remote=async(_,options)=>{
    const data=JSON.parse(options.body);
    sent.push(data.chapter);
    return {item:{...data,id,revision:data.revision+1}};
  };
  const old=make(remote,records),fresh=make(remote,records);
  const anchor={paragraph:18,start:6,gap:42};
  fresh.change(id,{chapter:5,anchor},200);
  await new Promise(done=>setImmediate(done));
  old.change(id,{chapter:2},100);
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(sent,[5]);
  assert.equal(records.get(id).chapter,5);
  assert.deepEqual(old.read(id).anchor,anchor);
});
