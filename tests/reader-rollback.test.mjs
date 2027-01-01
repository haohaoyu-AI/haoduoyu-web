import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chatSite} from './buddy-chat-site.mjs';

test('书房和鱼搭子共用开关，提交后另一端关闭，重新打开也不能重放',async t=>{
  const s=await chatSite(t),a=await s.device({chat:true}),b=await s.device({chat:true});
  const model='cli-sol',agent='agent-shutong',instance=randomUUID(),words='我与地坛 创作背景';
  const poll=()=>s.desk({op:'cliPull',models:[model],wait:1,know:'',instance,agents:{[agent]:{[model]:['low']}}});
  await poll();
  let stamp='';
  async function change(web,guide){
    const base=stamp;
    stamp=randomUUID();
    const {preferences}=await import('../reading/server/preferences.mjs');
    const req=new Request(s.origin+'/api/reading/preferences',{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({changes:[{key:'deskControls',value:{web,guide},base,stamp}]})});
    const r=await preferences(req,s.env,s.owner);
    assert.equal(r.status,200,await r.text());
  }
  for(const kind of ['web','agent','guide']){
    const reader=kind!=='agent',online=kind!=='guide',id=randomUUID(),question=online?'联网查 '+words:'随文陪读。综合书名';
    const ask=(d,id)=>d.chat('POST',reader?'/reader':'/'+agent,{id,model,...(online?{webQuery:words}:{}),...(reader?
      {title:'',chapterTitle:'',quote:'',question,...(online?{webOnce:true}:{})}:{text:question,epoch:0,effort:'low'})});
    const take=()=>s.desk({op:reader?'cliTake':'agentTake',id,turn:randomUUID(),model:reader?model:agent,...(reader?{}:{instance}),...(online?{webProtocol:1}:{})});
    const start=await ask(a,id);assert.equal(start.status,200,start.text);
    await change(!online,online);
    assert.equal((await ask(b,randomUUID())).code,'DESK_DISABLED');
    if(kind!=='agent')assert.equal((await take()).status,409);
    await change(true,true);
    assert.equal((await take()).status,409);
  }
});

test('回退后旧书桌无法发令或查看，前台继续上报预读',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),id='local-'+'a'.repeat(64);
  const value={state:'complete',read:2,total:2};
  const poll=await s.desk({op:'cliPull',models:['cli-sol'],agents:{},instance:randomUUID(),know:'',wait:1,
    desk:true,studyRef:randomUUID(),studyAt:Date.now(),study:{[id]:value}});
  assert.equal(poll.status,200,poll.text);
  assert.equal(poll.data.desk,undefined);
  assert.deepEqual((await me.chat('GET','/reader?study='+id)).data.study,value);
  assert.ok((await me.chat('GET','/reader?desk=1')).status>=400);
  assert.ok((await me.chat('POST','/reader/desk',{id:randomUUID(),action:'resume'})).status>=400);
});
