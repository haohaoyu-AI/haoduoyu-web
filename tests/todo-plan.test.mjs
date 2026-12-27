import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './harness.mjs';
import worker from '../src/worker.mjs';
import {exportBackup} from '../src/backup.mjs';
import {storeFor} from '../src/storage.mjs';
import {resolveTodoLineage,carriedTodoId} from '../src/todo-lineage.mjs';
import {activeHabitIds} from '../src/todo-habits.mjs';
import {handleTodoPlan} from '../src/todo-plan.mjs';
import {beijingDay,shift} from '../src/lib/time.mjs';
import {digest} from '../src/security.mjs';

async function planFixture(t) {
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner};
  const today=beijingDay(Date.now()),path='/todos/plan';
  const call=async (route,body,expected=200,headers={},method=body?'POST':'GET',code)=>{
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+route,{method,
      headers:{Origin:app.origin,Cookie:session.cookie,'X-Public-Business':'1','X-Todo-Owner':digest('recording-owner:'+owner),
        'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined}),env);
    const value=await response.json();
    assert.equal(response.status,expected,route+' '+JSON.stringify(value.error));
    if(code)assert.equal(value.error.code,code);
    return value.data;
  };
  return {app,session,owner,env,today,path,call};
}
test('owner plan, carry lineage, scheduling, check-ins and undo share real Worker transactions',async t=>{
  const {app,owner,today,path,call}=await planFixture(t);
  await call(path,null,401,{Cookie:''});
  await call(path,null,403,{'X-Todo-Owner':'wrong'});
  await call(path+'/star',{},403,{'X-Public-Business':'0'});
  await call(path+'/star',{},403,{Origin:'http://example.invalid'});
  await call(path+'?month=2026-13',null,400);
  const root=randomUUID(),prior=await carriedTodoId(root),child=await carriedTodoId(prior);
  for(const [id,date] of [[root,shift(today,-2)],[prior,shift(today,-1)]])
    await call('/todos',{id,date,text:'取书'},201);
  const before=await resolveTodoLineage(storeFor(app.db),owner,[root]);
  assert.equal(before.get(root).id,prior);
  const carried=await call('/todo-carry',{});
  assert.deepEqual(carried.carried.map(x=>x.id),[child]);
  assert.deepEqual((await call('/todo-carry',{})).carried,[]);
  const info=(await call(path)).items.find(x=>x.id===child);
  assert.equal(info.root_id,root);assert.equal(info.original_date,shift(today,-2));
  const star={date:today,source:'manual',token:randomUUID(),changes:[{id:child,on:true,version:0}]};
  const stars=await call(path+'/star',star);
  assert.deepEqual(await call(path+'/star',star),stars);
  await call(path+'/star',{...star,token:randomUUID()},409);
  await call(path+'/star',{...star,source:'undo',changes:[{id:child,on:false,version:1}]},409);
  await call('/todos/'+child,{completed:true,version:1},200,{},'PATCH');
  const links=await resolveTodoLineage(storeFor(app.db),owner,[root,prior,child]);
  for(const id of [root,prior,child]) {
    assert.equal(links.get(id).id,child);assert.equal(links.get(id).completed,true);assert.equal(links.get(id).root_id,root);
  }
  assert.equal((await resolveTodoLineage(storeFor(app.db),randomUUID(),[root])).size,0);
  assert.equal((await call('/todos?date='+shift(today,-2))).items[0].completed,false);
  for(const [index,todo_id] of [root,prior,child].entries()) {
    const start=Date.now()-3600000+index*120000;
    await call('/focus/records',{id:randomUUID(),todo_id,todo_text:'取书',focused_seconds:60,
      started_at:new Date(start).toISOString(),ended_at:new Date(start+60000).toISOString()});
  }
  assert.equal((await call('/focus/todos?ids='+child)).todos[0].seconds,60,'original per-id API is unchanged');
  const total=await call('/focus/todos?ids='+child,null,200,{'X-Todo-Lineage':'1'});
  assert.equal(total.todos[0].seconds,180,'a carried copy shows focus from every previous date');
  const id=randomUUID(),due=shift(today,3),tomorrow=shift(today,1);
  // Legacy copies have no audit link. Recover one using the old algorithm before
  // moving beyond that seven-day window, and keep the deadline through a return.
  const legacy=randomUUID(),copy=await carriedTodoId(legacy),later=shift(today,14);
  await call('/unscheduled-todos',{id:legacy,text:'旧的安排'},201);
  await call('/unscheduled-todos/'+legacy+'/period',{version:1,period:null,due_date:due},200,{},'PATCH');
  await call('/unscheduled-todos/'+legacy+'/move',{version:2,date:shift(today,-1)});
  await call('/todos',{id:copy,date:today,text:'旧的安排'},201);
  await call(path+'/schedule',{id:copy,version:1,date:today,to:later});
  const plannedCopy=(await call(path)).items.find(row=>row.id===copy);
  assert.equal(plannedCopy.root_id,legacy);
  assert.equal(plannedCopy.due_date,due);
  assert.equal((await call(path+'?id='+legacy)).row.id,copy);
  await call(path+'/star',{...star,token:randomUUID(),changes:[{id:copy,on:true,version:0}]});
  const returned=await call(path+'/schedule',{id:copy,date:later,version:2,to:null});
  assert.equal(returned.source.due_date,due);
  const progress=(await call(path+'?id='+legacy)).row;
  assert.equal(progress.id,copy);assert.equal(progress.root_id,legacy);assert.equal(progress.kind,'future');
  await call('/unscheduled-todos/'+copy+'/move',{date:tomorrow,version:1});
  assert.equal((await call(path+'?id='+legacy)).row.date,tomorrow);
  await call(path+'/schedule',{id:legacy,date:shift(today,-1),version:1,to:tomorrow},409);
  await call('/unscheduled-todos',{id,text:'交稿'},201);
  await call('/unscheduled-todos/'+id+'/period',{version:1,period:null,due_date:due},200,{},'PATCH');
  await call('/todos/'+id+'/note',{version:2,note:'附件'},200,{},'PATCH');
  const moved=await call('/unscheduled-todos/'+id+'/move',{date:tomorrow,version:3});
  assert.equal(moved.todo.note,'附件');
  const item=async ()=>(await call(path)).items.find(row=>row.id===id);
  assert.equal((await item()).due_date,due);assert.equal((await item()).date,tomorrow);
  const change={id,date:tomorrow,version:1,to:shift(today,2)};
  const receipt=version=>path+'?id='+id+'&schedule_version='+version;
  assert.deepEqual(await call(receipt(1)),{confirmed:false});
  await call(receipt(1),null,403,{'X-Todo-Owner':'wrong'});
  await call(receipt('1.5'),null,400);
  const result=await call(path+'/schedule',change);
  assert.deepEqual(await call(path+'/schedule',change),result);
  assert.deepEqual(await call(receipt(1)),{...result,confirmed:true,date:tomorrow,to:change.to});
  assert.equal((await item()).due_date,due);
  await call(path+'/schedule',{...change,to:null},409);
  const back=await call(path+'/schedule',{id,date:change.to,version:2,to:null});
  await call(receipt(1),null,409);
  assert.deepEqual(await call(receipt(2)),{...back,confirmed:true,date:change.to,to:null});
  assert.equal(back.source.due_date,due);assert.equal(back.source.note,'附件');
  assert.equal((await resolveTodoLineage(storeFor(app.db),owner,[id])).get(id).kind,'future');
  await call('/todos/'+id+'/text',{version:back.source.version,text:'交第二稿'},200,{},'PATCH');
  await call(receipt(2),null,409);
  await call('/unscheduled-todos/'+id+'/move',{date:tomorrow,version:back.source.version+1});
  assert.equal((await item()).due_date,due);assert.equal((await item()).text,'交第二稿');
  const goal={id:randomUUID(),date:today,text:'读书',period:'week',unit:'days',target:3,active:true,item_version:0,version:0,token:randomUUID()};
  await call(path+'/goal',goal);
  await call(path+'/goal',goal);
  await call(path+'/goal',{...goal,id:randomUUID(),token:randomUUID(),unit:'times'});
  await call(path+'/goal',{...goal,id:randomUUID(),target:8},400);
  const log={id:goal.id,date:today,version:0,goal_version:1,token:randomUUID(),undo:null};
  await call(path+'/log',log);await call(path+'/log',log);
  await call(path+'/log',{...log,token:randomUUID()},409);
  for(let version=1;version<=3;version++)await call(path+'/log',{...log,version,token:randomUUID()});
  const undo={...log,version:4,undo:log.token,token:randomUUID()};
  await call(path+'/log',undo);await call(path+'/log',undo);
  await call(path+'/log',{...undo,token:randomUUID(),version:5},409);
  const snapshot=await call(path+'?month='+today.slice(0,7));
  assert.equal(snapshot.habits.length,2);
  assert.equal(snapshot.habits.find(h=>h.id===goal.id).records.filter(r=>!r.undone).length,3);
  assert.equal(snapshot.habits.find(h=>h.id!==goal.id).records.length,0);
  assert.ok(!snapshot.items.some(row=>row.text==='读书'));
  const accept={date:today,source:'suggestion',changes:[{id:goal.id,on:true,version:0}],token:randomUUID()};
  await call(path+'/star',accept);
  await call(path+'/star',{...accept,source:'undo',changes:[{id:goal.id,on:false,version:1}]});
  const final=await call(path);
  assert.ok(final.stars.find(row=>row.id===child).on);
  assert.ok(!final.stars.find(row=>row.id===goal.id).on);
  assert.equal((await call(path+'?id='+root)).row.id,child);
  assert.equal((await call(path+'?id='+goal.id)).habit.log_versions[today],5);
  const {tables}=(await exportBackup(app.db,{todoUserId:owner,workspaceOwner:true})).data;
  const plans=tables.audit.filter(row=>row.id.startsWith('todo-'));
  assert.ok(['carry','star','schedule','goal','log'].every(name=>plans.some(row=>row.action==='todo.'+name)));
  assert.ok(plans.every(row=>row.actor==='user:'+owner&&!/取书|交稿|附件|读书/.test(row.detail_json)));
  await app.db.prepare('DELETE FROM matrix_sessions WHERE user_id=?').bind(owner).run();
  await call(path,null,401);
});

test('an active habit cannot be moved, ticked, scheduled or deleted as a task and an old accidental tick can be cleared or stopped',async t=>{
  const {app,owner,today,path,call,env,session}=await planFixture(t);
  const id=randomUUID(),other=randomUUID(),base='/unscheduled-todos/'+id,store=storeFor(app.db);
  await call('/unscheduled-todos',{id,text:'合成阅读'},201);
  await call('/unscheduled-todos',{id:other,text:'合成阅读'},201);
  const goal={id,text:'合成阅读',date:today,period:'week',unit:'days',target:3,active:true,token:randomUUID(),version:0,item_version:1};
  await call(path+'/goal',goal);
  const active=()=>activeHabitIds(store,owner,[id,other,id]);
  assert.deepEqual(await active(),new Set([id]));
  assert.equal((await activeHabitIds(store,randomUUID(),[id])).size,0);
  for(const [method,route,body] of [
    ['PATCH',base,{completed:true,version:1}],['DELETE',base,{version:1}],
    ['PATCH',base+'/period',{version:1,period:null,due_date:today}],
    ['POST',base+'/move',{date:today,version:1}],['POST',base+'/complete-today',{date:today,version:1}],
    ['POST','/todos',{id,date:today,text:goal.text}]
  ])await call(route,body,409,{},method,'HABIT_ACTIVE');
  assert.equal((await call(base)).version,1);
  assert.equal((await call('/todos?date='+today)).items.length,0);
  await call('/unscheduled-todos/'+other,{completed:true,version:1},200,{},'PATCH');
  const legacyTick=()=>app.db.prepare('UPDATE matrix_unscheduled_todos SET completed=1,version=version+1 WHERE user_id=? AND id=?').bind(owner,id).run();
  await legacyTick();
  assert.deepEqual(await active(),new Set([id]));
  assert.equal((await call(path)).habits[0].completed,true);
  await call(base,{completed:false,version:2},200,{},'PATCH');
  await call(path+'/log',{id,date:today,undo:null,goal_version:1,token:randomUUID(),version:0});
  await legacyTick();
  const stop={...goal,token:randomUUID(),version:1,item_version:4,active:false};
  await call(path+'/goal',stop);await call(path+'/goal',stop);
  assert.equal((await active()).size,0);
  assert.equal((await call(path)).habits[0].records.length,1);
  await call(base,{completed:false,version:4},200,{},'PATCH');
  assert.equal((await call(base+'/move',{date:today,version:5})).todo.id,id);
  const pending={...goal,id:randomUUID(),item_version:0,token:randomUUID()};
  const db={prepare:app.db.prepare.bind(app.db),batch:async statements=>{
    await app.db.prepare('DELETE FROM matrix_sessions WHERE user_id=?').bind(owner).run();
    return app.db.batch(statements);
  }};
  const request=new Request(app.origin+'/api/v1'+path+'/goal',{method:'POST',headers:{'Content-Type':'application/json',Origin:app.origin,
    'X-Public-Business':'1','X-Todo-Owner':digest('recording-owner:'+owner)},body:JSON.stringify(pending)});
  await assert.rejects(handleTodoPlan(db,request,path+'/goal',{...env,verifiedLoginUserId:owner},app.origin,
    {userId:owner,hash:digest(session.cookie.split('=')[1])}),error=>error.status===401&&error.code==='UNAUTHORIZED');
  assert.equal((await activeHabitIds(store,owner,[pending.id])).size,0);
  assert.equal(await store.get('SELECT id FROM matrix_unscheduled_todos WHERE user_id=? AND id=?',owner,pending.id),null);
});
