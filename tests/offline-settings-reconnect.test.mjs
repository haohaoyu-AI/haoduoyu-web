// 设置页断网再连上：拉数据的 15 分钟间隔没到，也要马上核实身份、放开页面（web/offline/reconnect.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createOfflineRuntime} from '../web/offline/runtime.mjs';
import {createReconnect,RECONNECT_WAITS_MS} from '../web/offline/reconnect.mjs';

const owner='a'.repeat(64),other='b'.repeat(64),IDENTITY=['/auth/me','/workbench-snapshot/scope'];
const settle=(ms=15)=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture() {
  const site={network:true,scope:owner,id:'synthetic',fail:null,gate:null,calls:[],lost:0},events=new Map();
  const request=async(path,options={})=>{
    site.calls.push((options.method?options.method+' ':'')+path);
    if(site.gate)await site.gate;
    if(site.fail)throw site.fail;
    if(path==='/auth/me')return {id:site.id,username:'测试',publicBusiness:true};
    if(path==='/workbench-snapshot/scope')return {scope_id:site.scope,complete:true,projection:'current'};
    throw Object.assign(new Error('维护'),{status:503});
  };
  const app=createOfflineRuntime({db:createMemoryDB(),request,online:()=>site.network,onIdentityLost:()=>{site.lost++;},
    scopeProbe:true,scopeReuseMs:30000,windowedSnapshot:true});
  const document={visibilityState:'visible',addEventListener(){},removeEventListener(){}};
  const window={addEventListener:(name,fn)=>events.set(name,fn),removeEventListener(){}};
  await app.call('/auth/me');
  app.start({window,document,BroadcastChannel:null});await settle();
  const fire=async(name,network)=>{if(network!==undefined)site.network=network;events.get(name)();await settle();};
  const goOffline=async()=>{await fire('offline',false);assert.equal(app.state.online,false);site.calls.length=0;};
  return {app,site,document,fire,goOffline};
}

test('设置页挡着时，网络一回来只问身份两样，不拉数据，马上算连上',async t=>{
  const f=await fixture();t.after(()=>f.app.stop());await f.goOffline();
  f.app.blockedOffline(true);await settle();assert.deepEqual(f.site.calls,[],'没网时一趟也不发');
  await f.fire('online',true);
  assert.deepEqual(f.site.calls,IDENTITY);assert.equal(f.app.state.online,true);assert.equal(f.app.state.verifiedScope,owner);
  f.app.blockedOffline(false);await f.fire('focus');assert.deepEqual(f.site.calls,IDENTITY,'连上以后不再问');
});
test('别的页没挡着：网络回来、变化号答上来都照旧，不多问',async t=>{
  const f=await fixture();t.after(()=>f.app.stop());await f.goOffline();
  await f.fire('online',true);f.app.siteAnswered();await settle();assert.deepEqual(f.site.calls,[]);
});
test('没有网络事件时，变化号答上来、或者刚换到设置页，也去核实',async t=>{
  const f=await fixture();t.after(()=>f.app.stop());await f.goOffline();f.site.network=true;
  f.app.blockedOffline(true);await settle();assert.equal(f.app.state.online,true);
  f.app.blockedOffline(false);await f.goOffline();f.app.blockedOffline(true);f.site.network=true;
  f.app.siteAnswered();await settle();assert.deepEqual(f.site.calls,IDENTITY);assert.equal(f.app.state.online,true);
});
test('页面放在后台不问，回到前面再问',async t=>{
  const f=await fixture();t.after(()=>f.app.stop());await f.goOffline();f.app.blockedOffline(true);
  f.document.visibilityState='hidden';await f.fire('online',true);assert.deepEqual(f.site.calls,[]);
  f.document.visibilityState='visible';await f.fire('focus');assert.equal(f.app.state.online,true);
});
test('网站答 5xx、连不通都不算连上，还是挡着',async t=>{
  for(const error of [Object.assign(new Error('维护'),{status:503}),Object.assign(new Error('断'),{code:'NETWORK_UNAVAILABLE'})]) {
    const f=await fixture();t.after(()=>f.app.stop());await f.goOffline();f.app.blockedOffline(true);f.site.fail=error;
    await f.fire('online',true);assert.deepEqual(f.site.calls,IDENTITY);
    assert.equal(f.app.state.online,false);assert.equal(f.app.state.verifiedScope,null);assert.equal(f.app.state.scope,owner);
    f.site.fail=null;f.app.siteAnswered();await settle();assert.equal(f.app.state.online,true);
  }
});
test('断网时登录没了、换了人：不算连上，走原来的重新登录，没传完的不发出去',async t=>{
  for(const change of [site=>{site.fail=Object.assign(new Error('请先登录'),{status:401,code:'LOGIN_REQUIRED'});},
    site=>{site.scope=other;},site=>{site.id='someone-else';}]) {
    const f=await fixture();t.after(()=>f.app.stop());await f.goOffline();
    await f.app.call('/unscheduled-todos',{method:'POST',body:{id:randomUUID(),text:'没传完的'}});
    assert.equal(f.app.state.pending,1);f.app.blockedOffline(true);change(f.site);
    await f.fire('online',true);await settle(150);
    assert.equal(f.app.state.verifiedScope,null);assert.ok(f.site.lost>=1);
    assert.equal(f.site.calls.some(call=>call.startsWith('POST')),false);
  }
});
test('核实途中又断了网：答案回来也不算连上；再连上照样恢复',async t=>{
  const f=await fixture();t.after(()=>f.app.stop());await f.goOffline();f.app.blockedOffline(true);
  let release;f.site.gate=new Promise(resolve=>{release=resolve;});
  await f.fire('online',true);await f.fire('offline',false);release();f.site.gate=null;await settle();
  assert.equal(f.app.state.online,false);
  await f.fire('online',true);assert.equal(f.app.state.online,true);
});
test('一直没答上来：补两趟就停，没有不断的轮询',async()=>{
  const timers=[];let asked=0;
  const context={state:{online:false,scope:owner},stopped:false,online:()=>true,visible:()=>true,
    verify:async()=>{asked++;throw new Error('断');},refresh:async()=>{}};
  const reconnect=createReconnect(context,{setTimer:(run,ms)=>{timers.push({run,ms});return {};},clearTimer(){}});
  reconnect.block(true);reconnect.wake();await settle(5);assert.equal(asked,1,'同时来的只问一趟');
  for(const ms of RECONNECT_WAITS_MS){const next=timers.pop();assert.equal(next.ms,ms);next.run();await settle(5);}
  assert.equal(asked,3);assert.equal(timers.length,0);
  context.state.online=true;reconnect.wake();await settle(5);assert.equal(asked,3);
});
