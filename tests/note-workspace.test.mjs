import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './harness.mjs';
import worker from '../dist/server/index.js';
import {beijingDay,shift} from '../src/lib/time.mjs';
import {recommendTopics} from '../shared/note-topics.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';

const today=beijingDay(Date.now()),route='/ideas/organize';
async function setup(t,old=null) {
  const app=await fixture(t,{bootstrap:!old});
  if(old)await restoreIntoEmptyDatabase(app.db,old,{allowEmptyRestore:true});
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,
    PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',DIARY_PAGE:'1',RECORDING_LIBRARY:'1'};
  const session=await app.login();
  async function call(path,body,{cookie=true,header=true,settings=env,method=body?'POST':'GET',status=[200,201]}={}){
    const headers={Origin:app.origin,'X-Note-Labels-Version':'3',...(cookie?{Cookie:session.cookie}:{}),
      ...(header?{'X-Public-Business':'1'}:{}),...(body?{'Content-Type':'application/json'}:{})};
    const res=await worker.fetch(new Request(app.origin+'/api/v1'+path,{headers,method,body:body?JSON.stringify(body):undefined}),settings);
    const result=await res.json();
    assert.ok(status.includes(res.status),path+' → '+res.status+' '+JSON.stringify(result?.error||{}));
    return result.data;
  }
  const note=async(text,labels=['生活'],id=randomUUID(),version=0)=>{
    await call('/note-entries/'+id,{date:today,category:'life',version,save_id:randomUUID(),text,labels},{method:'PUT'});
    return id;
  };
  const save=(id,choices,opts={})=>({id,version:1,request_id:randomUUID(),choices,...opts});
  const source=id=>call(route+'?note='+id);
  return {...app,owner,env,call,note,save,source};
}

test('ordinary notes create multiple dated and undated tasks, record a single original, replay and guard edits',async t=>{
  const {call,db,env,save,note,source}=await setup(t);
  const text='读书看见好句子。明天买花。约好打球。';
  const id=await note(text);
  const choices=[{kind:'book',start:0,end:8},{kind:'writing',start:0,end:8},
    {kind:'todo',start:8,end:13,date:today,text:'买花'},{kind:'todo',start:13,end:text.length,text:'打球',date:null,due_date:shift(today,3)}];
  const body=save(id,choices,{labels:['书摘']});
  await call(route,body,{cookie:false,status:[401]});
  await call(route,body,{header:false,status:[403]});
  await call(route+'?note='+id,null,{settings:{...env,DAILY_NOTES_OWNER_ID:randomUUID()},status:[401,403]});
  await call(route+'?note='+id,null,{cookie:false,settings:{...env,PUBLIC_BUSINESS_MODE:'1',LOGIN_REQUIRED:'0'},status:[403]});
  const first=await call(route,body);
  assert.deepEqual(await call(route,body),first);
  await call(route,{...body,choices:choices.slice(0,1)},{status:[409]});
  assert.equal(first.tasks.length,2);
  assert.equal(first.refs.length,2);
  assert.deepEqual(first.labels,['书摘']);
  assert.equal((await call(route,save(id,choices,{version:2}))).skipped,4);
  const view=await source(id);
  assert.equal(view.note.version,2);
  assert.deepEqual(view.note.labels.sort(),['书摘','生活'].sort());
  assert.equal(view.note.text,text);
  assert.deepEqual(view.tasks.map(r=>r.text),['买花','打球']);
  assert.equal(text.slice(view.tasks[0].start,view.tasks[0].end),'明天买花。');
  assert.ok(!('proof' in view.tasks[0]));
  const inline=await call(route+'?tasks='+id);
  assert.deepEqual(Object.keys(inline),['tasks']);
  assert.deepEqual(inline.tasks.map(t=>t.text),['买花','打球']);
  assert.deepEqual(Object.keys(inline.tasks[0]).sort(),['completed','date','id','kind','text','version']);
  assert.equal((await call('/unscheduled-todos')).items[0].due_date,shift(today,3));
  const links=await call(route+'?todos='+first.tasks.join(','));
  assert.equal(links.items.length,2);
  assert.ok(links.items.every(r=>r.source===id));
  const a=await call(route+'?shelf=book');
  assert.equal(a.items[0].text,'读书看见好句子。');
  assert.equal((await call(route+'?shelf=writing')).items[0].source,id);
  assert.equal((await call(route+'?shelf=diary')).items.length,0);
  const records=await db.prepare("SELECT detail_json FROM matrix_audit WHERE action IN ('note.reference','note.accept','idea.todo')").all();
  assert.ok(records.results.length>0);
  assert.doesNotMatch(JSON.stringify(records.results),/看见好句子|买花|打球/);
  await call('/todos/'+first.tasks[0],{completed:true,version:1},{method:'PATCH'});
  const status=async()=> (await call(route+'?notes='+id)).items[0];
  assert.deepEqual(await status(),{id,version:2,total:2,done:1,refs:2});
  await call('/todos/'+first.tasks[0],{completed:false,version:2},{method:'PATCH'});
  assert.equal((await status()).done,0);
  await call('/todos/'+first.tasks[0],{date:today,version:3},{method:'DELETE'});
  assert.equal((await status()).total,1);
  assert.equal((await source(id)).note.text,text);
  await note('自己重新写的片段。保留后面的口述。',['生活','书摘'],id,2);
  await call(route,save(id,choices,{version:2}),{status:[409]});
  const changed=(await call(route+'?shelf=book')).items[0];
  assert.equal(changed.changed,true);
  assert.equal(changed.text,'');
  await call('/note-entries/'+id,{version:3,save_id:randomUUID()},{method:'DELETE'});
  assert.deepEqual((await call(route+'?shelf=writing')).items,[]);
  assert.deepEqual((await call(route+'?todos='+first.tasks[1])).items,[]);
  await call(route+'?note='+id,null,{status:[404]});
});

test('a completed step needs the owner to land or pause an idea; references point both ways and survive backup',async t=>{
  const {call,note,save,source,db}=await setup(t);
  const id=await note('想法池的第一条。其余是私事。');
  const ref=await note('第二条只关联前半句。余下是别的。');
  const created=await call(route,save(id,[{kind:'idea',start:0,end:8},{kind:'todo',start:0,end:8,date:today,text:'第一步'}]));
  await call(route,save(ref,[{kind:'idea',start:0,end:10,idea:id}]));
  const idea=async()=> (await call(route+'?pool=1')).items[0];
  let value=await idea();
  assert.equal(value.status,'todo');
  assert.equal(value.pieces.length,2);
  assert.doesNotMatch(JSON.stringify(value),/其余是私事|余下是别的/);
  assert.equal((await source(ref)).references[0].idea,id);
  await call('/todos/'+created.tasks[0],{completed:true,version:1},{method:'PATCH'});
  const stage=(v,s)=>({id,version:1,stage:s,token:v.token,request_id:randomUUID()});
  await call(route,stage(value,'landed'),{status:[409]});
  value=await idea();
  assert.equal(value.status,'step');
  const parked=stage(value,'parked');
  await call(route,parked);
  assert.equal((await idea()).status,'parked');
  assert.equal((await call(route,parked)).revision,1);
  await call(route,stage(value,'active'),{status:[409]});
  await call(route,stage(await idea(),'active'));
  assert.equal((await idea()).status,'todo');
  await call('/todos/'+created.tasks[0],{completed:false,version:2},{method:'PATCH'});
  await call('/todos/'+created.tasks[0],{completed:true,version:3},{method:'PATCH'});
  assert.equal((await idea()).status,'step');
  await call(route,stage(await idea(),'landed'));
  assert.equal((await idea()).status,'landed');
  assert.equal((await source(id)).note.text,'想法池的第一条。其余是私事。');
  const {call:restored}=await setup(t,await exportBackup(db));
  const restoredIdea=(await restored(route+'?pool=1')).items[0];
  assert.equal(restoredIdea.status,'landed');
  assert.equal(restoredIdea.pieces.length,2);
  assert.equal(restoredIdea.todos[0].completed,true);
});

test('linked tasks follow a carry without changing the original day, malformed selections leave no partial write',async t=>{
  const {call,note,save,source}=await setup(t);
  const id=await note('过两天去取书。还有别的想法。');
  const choice={kind:'todo',text:'取书',date:shift(today,-1),start:0,end:7};
  await call(route,save(id,[choice,{kind:'book',start:0,end:200}]),{status:[400]});
  assert.equal((await source(id)).tasks.length,0);
  await call(route,save(id,[choice,{kind:'idea',idea:randomUUID(),start:0,end:7}]),{status:[409]});
  const submitted=await call(route,save(id,[choice,choice]));
  assert.equal(submitted.tasks.length,1);
  const copy=(await call('/todo-carry',{})).carried[0];
  assert.equal((await source(id)).tasks[0].id,copy.id);
  assert.equal((await call(route,save(id,[choice]))).skipped,1);
  await call('/todos/'+copy.id,{completed:true,version:1},{method:'PATCH'});
  assert.equal((await source(id)).tasks[0].completed,true);
  assert.equal((await call('/todos?date='+choice.date)).items[0].completed,false);
});

test('same title on different days, different ranges and different months stays separate on retries',async t=>{
  const {note,call,save,source}=await setup(t);
  const id=await note('今天寄书。明天寄书。');
  const first={kind:'todo',text:'寄书',date:today,start:0,end:5};
  const later={...first,date:shift(today,1),start:5,end:10};
  const repeat={...first,date:null,recurrence:'month',period:today.slice(0,7)};
  const month=shift(today.slice(0,7)+'-01',32).slice(0,7);
  const choices=[first,later,{...first,date:later.date},repeat,{...repeat,period:month},{...later,text:' 寄书 '}];
  const body=save(id,choices);
  const result=await call(route,body);
  assert.equal(result.tasks.length,5);
  assert.equal(result.skipped,1);
  assert.deepEqual(await call(route,body),result);
  const rows=(await source(id)).tasks;
  assert.deepEqual(rows.map(t=>[t.date,t.start]),[[today,0],[later.date,5],[later.date,0],[null,0],[null,0]]);
  const done=await call('/unscheduled-todos/'+rows[3].id+'/complete-today',{date:today,version:1});
  assert.equal(done.todo.date,today);
  assert.equal(done.next.period,month);
  assert.equal((await source(id)).tasks.find(t=>t.id===rows[3].id).completed,true);
  assert.equal((await call(route,save(id,choices))).skipped,6);
  assert.equal((await source(id)).tasks.length,5);
});

test('recommendations prefer existing tags and count distinct previous notes for a new subject',()=>{
  assert.deepEqual(recommendTopics('今天练习了一次书法',['爱好/书法'],[],['书法','书法']),[{name:'爱好/书法',fresh:false}]);
  assert.deepEqual(recommendTopics('我在练习书法',[],[],['书法书法书法']),[]);
  assert.equal(recommendTopics('又在练习书法',[],[],['练习书法','书法很好'])[0].name,'书法');
  assert.deepEqual(recommendTopics('摄影',[],['摄影'],['摄影','摄影']),[]);
});
