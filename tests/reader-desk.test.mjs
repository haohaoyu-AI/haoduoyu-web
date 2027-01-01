import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {guideQuestion} from '../reading/ui/reading-guide.mjs';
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
    if(kind==='guide'){
      for(let mask=1;mask<8;mask++){
        const chosen=['逐句翻译','段落讲解','知识拓展'].filter((_,i)=>mask&(1<<i));
        const question=guideQuestion({mode:'自选',chosen});
        const reply=await b.chat('POST','/reader',{id:randomUUID(),model,title:'',chapterTitle:'',quote:'雪止。',question});
        assert.equal(reply.code,'DESK_DISABLED');
      }
    }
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
test('碎碎念逐条核验，只允许原设备在有效期内查看当前版本一次',async t=>{
  const {app,owner,device,desk}=await chatSite(t),db=app.db;
  const a=await device({chat:true});
  const deviceId=(await a.web('GET','/auth/buddy-chat-devices')).data.devices[0].id;
  const b=await device({chat:true});
  const get=async d=>(await d.chat('GET','/reader?desk=1')).data;
  const post=(d,body)=>d.chat('POST','/reader/desk',body);
  const pull=()=>desk({op:'cliPull',models:['cli-sol'],desk:true});
  const entry=randomUUID(),version=1,created_at='2026-12-20T08:12:00.000Z',date='2026-12-20';
  const text='河堤上的白鸟。'+'舟'.repeat(180);
  await db.prepare("INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at) VALUES(?,?,'life',?,?,1,1,?,?)")
    .bind(owner,entry,date,text,created_at,created_at).run();
  const journalDate='2026-12-21';
  const snapshot={state:'idle',settings:{notes:true},actions:['noteDetails','pause'],notes:[
    {id:entry,version,state:'read',journalDate,memory:['不得放进摘要'],text},{id:randomUUID(),version,state:'organized'}]};
  const report=(id,extra={})=>desk({op:'deskReport',state:'done',id,snapshot:{...snapshot,...extra}});
  const details={refs:[{id:entry,version}],ideas:['合成关联记忆'],questions:['还记得它吗？']};
  await pull();
  let base='';
  async function start(action='noteDetails'){
    const cmd={id:randomUUID(),base,action,...(action==='refresh'?{}:{entry,version})};
    const sent=await post(a,cmd);
    assert.equal(sent.status,200,sent.text);
    base=cmd.id;
    assert.equal((await pull()).data.desk.id,base);
    return {id:base,secret:sent.data.secret,action:'claim'};
  }
  await start('refresh');await report(base);
  const summary=await get(b);
  const expected={id:entry,version,date,created_at,category:'life',state:'read'};
  assert.deepEqual(summary.snapshot.notes,[{...expected,journalDate}]);
  assert.deepEqual((await get(b)).snapshot.notes,summary.snapshot.notes);
  for(const item of [{},{journalDate:'2026-02-29'},{journalDate:date+'T00:00Z'}]){
    await start('refresh');
    assert.equal((await report(base,{notes:[{id:entry,version,state:'read',...item}]})).status,200);
    assert.deepEqual((await get(b)).snapshot.notes,[expected]);
  }
  await start('refresh');await report(base,{settings:{notes:false}});
  assert.deepEqual((await get(b)).snapshot.notes,[]);
  await start('refresh');await report(base);
  assert.deepEqual((await get(b)).snapshot.notes,summary.snapshot.notes);
  const send=over=>post(a,{action:'noteDetails',id:randomUUID(),base,entry,version,...over});
  assert.equal((await send({version:2})).status,409);
  assert.equal((await send({entry:randomUUID()})).status,409);
  assert.equal((await send({text})).status,400);
  const claim=await start();
  assert.equal((await report(base,{details:{...details,refs:[{id:randomUUID(),version}]}})).status,400);
  assert.equal((await report(base,{details})).status,200);
  assert.equal((await post(b,claim)).status,409);
  const stored=await db.prepare("SELECT meta_json FROM matrix_buddy_chat WHERE id=?").bind('reader-desk:'+owner).first();
  assert.doesNotMatch(stored.meta_json,/合成关联记忆|河堤|不得放进摘要/);
  const hit=await post(a,claim);
  assert.equal(hit.status,200,hit.text);
  assert.equal(hit.data.details.preview,text.slice(0,160)+'…');
  assert.deepEqual(hit.data.details.ideas,details.ideas);
  assert.equal((await post(a,claim)).status,409);
  const late=await start();
  await report(base,{details});
  await db.prepare("UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.at',CAST(? AS INTEGER)) WHERE id=?").bind(Date.now()-31000,'reader-desk:'+owner).run();
  assert.equal((await post(a,late)).status,409);
  const edited=await start();await report(base,{details});
  await db.prepare('UPDATE matrix_note_entries SET version=2 WHERE user_id=? AND id=?').bind(owner,entry).run();
  assert.deepEqual((await get(a)).snapshot.notes,[]);
  assert.equal((await post(a,edited)).status,409);
  assert.equal((await send({})).status,409);
  await db.prepare('UPDATE matrix_note_entries SET version=1 WHERE user_id=? AND id=?').bind(owner,entry).run();
  const removed=await start();await report(base,{details});
  await db.prepare('UPDATE matrix_note_entries SET deleted_at=? WHERE user_id=? AND id=?').bind(created_at,owner,entry).run();
  assert.equal((await post(a,removed)).status,409);
  assert.deepEqual((await get(b)).snapshot.notes,[]);
  await db.prepare('UPDATE matrix_note_entries SET deleted_at=NULL WHERE user_id=? AND id=?').bind(owner,entry).run();
  await start('refresh');
  await report(base,{notes:[{id:entry,version,state:'unverified',journalDate}]});
  assert.deepEqual((await get(a)).snapshot.notes,[{...expected,state:'unknown'}]);
  assert.equal((await send({})).status,409);
  await start('refresh');await report(base);
  const revoked=await start();await report(base,{details});
  assert.equal((await a.web('POST','/auth/buddy-chat-devices/revoke',{id:deviceId})).status,200);
  assert.equal((await post(a,revoked)).status,403);
  assert.equal((await a.chat('GET','/reader?desk=1')).status,403);
  assert.equal((await post(b,revoked)).status,409);
});

test('自选三项经书房接单、完成和回执，完整保留提示与同号三类内容',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});
  const model='cli-sol',id=randomUUID(),turn=randomUUID(),question=guideQuestion({
    mode:'自选',chosen:['逐句翻译','段落讲解','知识拓展']});
  await s.desk({op:'cliPull',models:[model]});
  const sent=await me.chat('POST','/reader',{id,model,title:'试录',chapterTitle:'选才',
    quote:'段首 【1】初令州试，及诏下，乃改由礼部会试。（段末）',question});
  assert.equal(sent.status,200,sent.text);
  const taken=await s.desk({op:'cliTake',id,model,turn});
  assert.ok(taken.data.text.endsWith(question));
  assert.deepEqual(taken.data.history,[]);
  const answer='【1】译 后来改由礼部主持会试。｜解 诏令改变了原先的安排。｜拓 会试由各地举人参加。';
  assert.equal((await s.desk({op:'cliFinish',id,model,turn,answer})).status,200);
  assert.equal((await me.chat('GET','/reader?id='+id)).data.answer,answer);
});
