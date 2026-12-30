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

test('离开那一刻数据库没写完：另记的那份下次合回去；数据库里更新的不动',async()=>{
  const kept=new Map();
  globalThis.localStorage={getItem:k=>kept.get(k)??null,setItem:(k,v)=>kept.set(k,v),removeItem:k=>kept.delete(k)};
  try{
    const records=new Map(),start=(store=disk(records))=>createSync({cloud:false,scope:'甲',store,remote:assert.fail,notify:()=>{},redraw:()=>{}});
    // 数据库一直没写进去。
    const lost=start({get:async()=>[],put:async()=>{},swap:async()=>{}});
    await lost.init();lost.reading('书');lost.change('书',{chapter:2,offset:.4,progress:30});lost.hold();
    const next=start();
    await next.init();
    assert.deepEqual([next.read('书').chapter,next.read('书').offset,next.read('书').saved],[2,.4,true]);
    assert.equal(kept.size,0,'合完就清掉');
    // 换个人登录看不到；数据库里更新的不被盖。
    next.reading('书');next.hold();
    const other=createSync({cloud:false,scope:'乙',store:disk(new Map()),remote:assert.fail,notify:()=>{},redraw:()=>{}});
    await other.init();
    assert.equal(other.read('书').updatedAt,0);
    records.set('书',{...next.read('书'),chapter:5,updatedAt:next.read('书').updatedAt+1000});
    const last=start();
    await last.init();
    assert.equal(last.read('书').chapter,5);
  }finally{delete globalThis.localStorage;}
});
