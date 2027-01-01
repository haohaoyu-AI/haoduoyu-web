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

test('详情不能进共享摘要，只能由原设备领取一次，禁读使在途内容作废',async t=>{
  const {device,desk,app}=await chatSite(t);
  const a=await device({chat:true}),b=await device({chat:true});
  const get=d=>d.chat('GET','/reader?desk=1');
  const send=(d,cmd)=>d.chat('POST','/reader/desk',cmd);
  const pull=()=>desk({op:'cliPull',models:['cli-astra'],desk:true});
  const snapshot={actions:['journalDetails','forbid']},entry='2026-12-15';
  const run=async(action,base)=>{
    const id=randomUUID(),cmd={id,base,action,...(action==='refresh'?{}:{entry})};
    const r=await send(a,cmd);assert.equal(r.status,200,r.text);
    assert.equal((await pull()).data.desk.id,id);
    return {id,secret:r.data.secret,action:'claim'};
  };
  const report=(id,snapshot)=>desk({op:'deskReport',state:'done',id,snapshot});
  await pull();
  const start=await run('refresh','');
  await report(start.id,snapshot);
  const claim=await run('journalDetails',start.id);
  const details={date:entry,ideas:['合成资料保密示例']};
  const r=await report(claim.id,{...snapshot,details});
  assert.equal(r.status,200,r.text);
  assert.equal((await get(a)).data.snapshot.details,undefined);
  assert.equal((await get(b)).data.snapshot.details,undefined);
  assert.equal((await app.db.prepare("SELECT COUNT(*) AS n FROM matrix_buddy_chat WHERE meta_json LIKE '%合成资料保密示例%'").first()).n,0);
  assert.equal((await send(b,claim)).status,409);
  assert.deepEqual((await send(a,claim)).data.details,details);
  assert.equal((await send(a,claim)).status,409);
  const missing=await run('journalDetails',claim.id);
  await report(missing.id,{...snapshot,details:{...details,refs:[{id:'deleted',version:1}]}});
  assert.equal((await send(a,missing)).status,409);
  const later=await run('journalDetails',missing.id);
  assert.equal((await send(b,{action:'forbid',id:randomUUID(),base:later.id,entry})).status,200);
  assert.equal((await report(later.id,{...snapshot,details})).status,409);
});
test('书桌过滤无证据条目、复核时效，过期不能操作或交付',async t=>{
  const {device,desk,app}=await chatSite(t);
  const a=await device({chat:true}),b=await device({chat:true});
  const pull=()=>desk({op:'cliPull',models:['cli-astra'],desk:true});
  const send=(action,base,id=randomUUID())=>a.chat('POST','/reader/desk',{id,base,action});
  const get=(d,id)=>d.chat('GET','/reader?desk=1&receipt='+id);
  const stale=()=>app.db.prepare("UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.at',1) WHERE id LIKE 'reader-desk:%'").run();
  await pull();
  const id=randomUUID();
  await send('refresh','',id);
  const report={op:'deskReport',id,state:'done',snapshot:{actions:['other']}};
  assert.equal((await desk(report)).status,400);
  const date='2026-12-16';
  report.snapshot={actions:['pause'],notes:[null,{state:'read'},{id:'gone',version:1}],diary:[{id:'a'.repeat(32),date,state:'read'}],journal:[{date,read:['日记']}]};
  assert.equal((await desk(report)).status,200);
  assert.deepEqual((await get(b,id)).data.snapshot.journal,[]);
  const fresh=(await get(a,id)).data.snapshot;
  assert.deepEqual(fresh.notes,[]);
  assert.equal(fresh.diary.length,1);
  assert.equal(fresh.journal.length,1);
  assert.equal((await get(a,id)).data.snapshot.journal,undefined);
  await stale();
  assert.equal((await send('pause',id)).status,409);
  await pull();
  const next=randomUUID();
  assert.equal((await send('refresh',id,next)).status,200);
  await stale();
  assert.equal((await desk({...report,id:next})).status,409);
});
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
test('跨端刷新保留最近操作，补读只认对应任务的执行证据',async t=>{
  const {device,desk,app}=await chatSite(t);
  const a=await device({chat:true}),b=await device({chat:true});
  const get=async d=>(await d.chat('GET','/reader?desk=1')).data;
  await desk({op:'cliPull',models:['cli-sol'],desk:true});
  const actions=['pause','resume','backfill'];
  let base='',sender=a,task;
  async function send(action,more={},failure){
    const id=randomUUID();
    const range=action==='backfill'?{from:'2026-12-18',to:'2026-12-19'}:{};
    const r=await sender.chat('POST','/reader/desk',{base,id,action,...range});
    assert.equal(r.status,200,r.text);
    base=id;sender=sender===a?b:a;
    if(!task&&action==='backfill')task={id,action,state:'queued'};
    const output=await desk({op:'deskReport',id,...(failure?{state:'failed',why:failure}:
      {state:'done',snapshot:{state:'idle',actions,task,...more}})});
    assert.equal(output.status,200,output.text);
    return (await get(sender)).activity;
  }
  assert.deepEqual(await send('refresh'),[]);
  assert.equal((await send('pause',{state:'paused'}))[0].state,'paused');
  assert.equal((await send('refresh',{state:'paused'}))[0].state,'paused');
  assert.equal((await send('resume',{state:'paused'}))[0].state,'unknown');
  assert.equal((await send('resume'))[0].state,'resumed');
  assert.equal((await send('backfill'))[0].state,'queued');
  const repeated=await send('backfill',{duplicateOf:task.id});
  assert.equal(repeated.filter(x=>x.action==='backfill').length,1);
  assert.equal(repeated[0].duplicate,true);
  for(const state of ['running','partial','failed','complete','unknown']){
    task.state=state;
    const events=await send('refresh');
    assert.equal(events[0].state,state);
    assert.equal(events[0].action,'backfill');
    assert.equal(events.some(e=>e.action==='refresh'),false);
    assert.equal(JSON.stringify(events).includes(task.id),false);
  }
  assert.equal((await send('refresh',{task:{...task,id:randomUUID(),state:'complete'}}))[0].state,'unknown');
  assert.equal((await send('refresh',{task:{...task,action:'update',state:'complete'}}))[0].state,'unknown');
  await send('pause',{},'busy');
  const after=await send('refresh');
  assert.equal(after[0].state,'failed');assert.equal(after[0].why,'busy');
  const id=randomUUID();
  await a.chat('POST','/reader/desk',{action:'resume',id,base});
  await app.db.prepare("UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.at',1) WHERE id LIKE 'reader-desk:%'").run();
  assert.equal((await get(b)).activity[0].state,'unknown');
  base=id;
  assert.equal((await send('refresh'))[0].state,'unknown');
});
