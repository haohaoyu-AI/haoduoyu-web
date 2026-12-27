import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './harness.mjs';
import worker from '../src/worker.mjs';
import {storeFor} from '../src/storage.mjs';
import {resolveTodoLineage,carriedTodoId} from '../src/todo-lineage.mjs';
import {beijingDay,shift} from '../src/lib/time.mjs';
import {digest} from '../src/security.mjs';

test('owner plan, carry lineage, scheduling, check-ins and undo share real Worker transactions',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner};
  const today=beijingDay(Date.now()),path='/todos/plan';
  const call=async (route,body,expected=200,headers={},method=body?'POST':'GET')=>{
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+route,{method,
      headers:{Origin:app.origin,Cookie:session.cookie,'X-Public-Business':'1','X-Todo-Owner':digest('recording-owner:'+owner),
        'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined}),env);
    const value=await response.json();
    assert.equal(response.status,expected,route+' '+JSON.stringify(value.error));
    return value.data;
  };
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
  const id=randomUUID(),due=shift(today,3),tomorrow=shift(today,1);
  await call('/unscheduled-todos',{id,text:'交稿'},201);
  await call('/unscheduled-todos/'+id+'/period',{version:1,period:null,due_date:due},200,{},'PATCH');
  await call('/todos/'+id+'/note',{version:2,note:'附件'},200,{},'PATCH');
  const moved=await call('/unscheduled-todos/'+id+'/move',{date:tomorrow,version:3});
  assert.equal(moved.todo.note,'附件');
  const item=async ()=>(await call(path)).items.find(row=>row.id===id);
  assert.equal((await item()).due_date,due);assert.equal((await item()).date,tomorrow);
  const change={id,date:tomorrow,version:1,to:shift(today,2)};
  const result=await call(path+'/schedule',change);
  assert.deepEqual(await call(path+'/schedule',change),result);
  assert.equal((await item()).due_date,due);
  await call(path+'/schedule',{...change,to:null},409);
  const back=await call(path+'/schedule',{id,date:change.to,version:2,to:null});
  assert.equal(back.source.due_date,due);assert.equal(back.source.note,'附件');
  assert.equal((await resolveTodoLineage(storeFor(app.db),owner,[id])).get(id).kind,'future');
  await call('/todos/'+id+'/text',{version:back.source.version,text:'交第二稿'},200,{},'PATCH');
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
});
