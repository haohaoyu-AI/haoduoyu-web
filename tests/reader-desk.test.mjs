import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chatSite} from './buddy-chat-site.mjs';

test('书桌只对已开通的主人设备开放，签名接单、去重、回执和授权隔离',async t=>{
  const {device,desk,rows,app,env}=await chatSite(t);
  const one=await device({chat:true}),two=await device({chat:true}),other=await device();
  const get=d=>d.chat('GET','/reader?desk=1');
  const send=(d,cmd)=>d.chat('POST','/reader/desk',cmd);
  const pull=()=>desk({op:'cliPull',models:['cli-astra'],desk:true});
  assert.equal((await get(other)).status,403);
  assert.equal((await get(one)).data.available,false);
  assert.equal((await pull()).status,200);
  assert.equal((await get(one)).data.available,true);
  const id=randomUUID(),cmd={action:'refresh',id,base:''};
  const res=await send(one,cmd);assert.equal(res.status,200,res.text);
  assert.equal((await send(two,{...cmd,id:randomUUID()})).status,409);
  assert.deepEqual((await pull()).data.desk,{action:'refresh',id});
  const snapshot={actions:['pause','backfill'],state:'idle',notes:[{id:'deleted',version:1}]};
  const report={op:'deskReport',id,state:'done',snapshot};
  assert.equal((await desk(report)).status,200);
  assert.equal((await desk(report)).status,200);
  assert.deepEqual((await get(two)).data.snapshot,{...snapshot,notes:[]});
  assert.equal((await send(two,{base:id,id:randomUUID(),action:'backfill',from:'2026-01-01',to:'2026-02-01'})).status,400);
  const job={base:id,id:randomUUID(),action:'backfill',from:'2026-01-01',to:'2026-01-31'};
  assert.equal((await send(two,job)).status,200);
  assert.equal((await send(one,{...job,id:randomUUID()})).status,409);
  assert.equal((await desk(report)).status,409);
  assert.equal((await rows()).length,0);
  env.READING_ENABLED='0';
  assert.equal((await pull()).data.desk,undefined);
  env.READING_ENABLED='1';
  await app.db.prepare("UPDATE matrix_sessions SET expires_at='2000-01-01'").run();
  assert.equal((await pull()).data.desk,undefined);
});

