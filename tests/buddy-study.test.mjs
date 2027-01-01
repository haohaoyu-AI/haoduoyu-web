import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chatSite} from './buddy-chat-site.mjs';

test('预读按文件匹配，只有授权设备可读，复核同一快照保留，换进程清空',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),id='local-'+'a'.repeat(64);
  const poll={op:'cliPull',models:['cli-sol'],agents:{},instance:randomUUID(),know:'',wait:1};
  const read=async key=>(await me.chat('GET','/reader?study='+key)).data.study;
  const proof={studyRef:randomUUID(),studyAt:Date.now()};
  const value={state:'complete',read:3,total:3};
  assert.equal((await s.desk({...poll,study:{[id]:{...value,read:2}}})).status,400);
  assert.equal((await s.desk({...poll,study:{[id]:{...value,title:'合成'}}})).status,400);
  assert.equal((await s.desk({...poll,...proof,study:{[id]:value}})).status,200);
  assert.deepEqual(await read(id),value);
  assert.equal((await read('local-'+'b'.repeat(64))).state,'unknown');
  assert.equal((await (await s.device()).chat('GET','/reader?study='+id)).status,403);
  await s.desk({...poll,...proof,studyAt:Date.now()});
  const desk=await s.app.db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind('cli:desk:'+s.owner).first();
  const meta=JSON.parse(desk.meta_json);
  const {studyMap}=await import('../src/buddy-cli.mjs');
  const now=meta.studyAt+465000;
  assert.deepEqual(studyMap({...desk,updated_at:new Date(now).toISOString()},{generation:meta.generation},now),{});
  assert.deepEqual(await read(id),value);
  await s.desk(poll);
  assert.equal((await read(id)).state,'unknown');
  await s.desk({...poll,...proof,study:{[id]:value}});
  const changed=await s.desk({...poll,...proof,instance:randomUUID()});
  assert.equal(changed.data.studyReset,true);
  assert.equal((await read(id)).state,'unknown');
});

test('501 项被拒后，普通取件不能续期旧的已读完整本书',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});
  const poll={op:'cliPull',models:['cli-sol'],agents:{},instance:randomUUID(),know:'',wait:1};
  const id='local-'+'a'.repeat(64),value={state:'complete',read:3,total:3};
  const read=async()=>(await me.chat('GET','/reader?study='+id)).data.study.state;
  const proof={studyRef:randomUUID(),studyAt:Date.now()};
  assert.equal((await s.desk({...poll,...proof,study:{[id]:value}})).status,200);
  assert.equal(await read(),'complete');
  const study=Object.fromEntries(Array.from({length:501},(_,i)=>['local-'+String(i).padStart(64,'0'),value]));
  assert.equal((await s.desk({...poll,study,studyRef:randomUUID(),studyAt:Date.now()})).status,400);
  assert.equal(await read(),'unknown');
  await s.app.db.prepare('UPDATE matrix_buddy_chat SET updated_at=? WHERE id=?')
    .bind(new Date(Date.now()-465000).toISOString(),'cli:desk:'+s.owner).run();
  assert.equal((await s.desk(poll)).status,200);
  assert.equal(await read(),'unknown');
});
