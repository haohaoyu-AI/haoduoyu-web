import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chatSite} from './buddy-chat-site.mjs';

test('预读按文件匹配，只有授权设备可读，普通取件保留，换进程清空',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),id='local-'+'a'.repeat(64);
  const poll={op:'cliPull',models:['cli-sol'],agents:{},instance:randomUUID(),know:'',wait:1};
  const read=async key=>(await me.chat('GET','/reader?study='+key)).data.study;
  const value={state:'complete',read:3,total:3};
  assert.equal((await s.desk({...poll,study:{[id]:{...value,read:2}}})).status,400);
  assert.equal((await s.desk({...poll,study:{[id]:{...value,title:'合成'}}})).status,400);
  assert.equal((await s.desk({...poll,study:{[id]:value}})).status,200);
  assert.deepEqual(await read(id),value);
  assert.equal((await read('local-'+'b'.repeat(64))).state,'unknown');
  assert.equal((await (await s.device()).chat('GET','/reader?study='+id)).status,403);
  await s.desk(poll);
  assert.deepEqual(await read(id),value);
  await s.desk({...poll,instance:randomUUID()});
  assert.equal((await read(id)).state,'unknown');
});
