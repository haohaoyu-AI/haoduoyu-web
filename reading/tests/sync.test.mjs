import test from 'node:test';
import assert from 'node:assert/strict';
import {createSync,empty} from '../ui/store.mjs';
const id='lib-24264';
const row=(chapter,revision)=>({...empty(id),chapter,progress:chapter*2,revision,saved:true});
function make(remote,records=new Map()){
  const store={get:async()=>[...records.values()],put:async([[_,key,value]])=>records.set(key,structuredClone(value))};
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
  const store={get:async()=>[...records.values()],put:async([[_,key,value]])=>records.set(key,structuredClone(value))};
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
