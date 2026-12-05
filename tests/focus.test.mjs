import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {FOCUS_SCHEMA} from '../src/focus-schema.mjs';
import {periodRange,splitByDay} from '../src/focus.mjs';

async function setup(t) {
  const app=await fixture(t),session=await app.login(),owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  async function call(method,route,body,{headers={},mode='1',origin=app.origin}={}) {
    const h={...headers};
    if(body!==undefined)Object.assign(h,{'Content-Type':'application/json',Origin:origin,'X-Public-Business':'1'});
    const r=await worker.fetch(new Request(app.origin+'/api/v1'+route,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)}),{...env,PUBLIC_BUSINESS_MODE:mode});
    return {status:r.status,...await r.json()};
  }
  return {app,owner,call};
}

test('migration 0032 matches the lazily created schema',async()=>{
  const sql=await readFile(new URL('../drizzle/0032_focus_widget_tags.sql',import.meta.url),'utf8');
  assert.deepEqual(sql.split('--> statement-breakpoint').map(s=>s.trim()),FOCUS_SCHEMA.map(s=>s.trim()));
});

test('Beijing day split and period ranges',()=>{
  assert.deepEqual(periodRange('week','2026-12-05'),{from:'2026-11-30',to:'2026-12-06'});
  assert.deepEqual(periodRange('month','2026-02-14'),{from:'2026-02-01',to:'2026-02-28'});
  // 北京时间 23:30 到次日 00:30：两天各 30 分钟
  const start=Date.parse('2026-12-04T15:30:00Z'),end=Date.parse('2026-12-04T16:30:00Z');
  const parts=splitByDay([[start,end]],end,0,Infinity);
  assert.deepEqual([...parts],[['2026-12-04',1800000],['2026-12-05',1800000]]);
});

test('focus sessions relay across devices and add up by day, label and todo',async t=>{
  const {call}=await setup(t);
  const empty=await call('GET','/focus/current');
  assert.equal(empty.status,200);assert.equal(empty.data.session,null);assert.equal(empty.data.today.total_seconds,0);
  assert.equal((await call('GET','/focus/current',undefined,{mode:'0'})).status,401);
  const todo=randomUUID(),sid=randomUUID();
  const body={id:sid,label:'工作',todo_id:todo,todo_text:'写周报',planned_minutes:25,device:'家里电脑'};
  assert.equal((await call('POST','/focus/sessions',body,{origin:'https://other.example'})).status,403);
  assert.equal((await call('POST','/focus/sessions',{...body,label:'全部'})).status,400);
  assert.equal((await call('POST','/focus/sessions',{...body,extra:1})).status,400);
  const started=await call('POST','/focus/sessions',body);
  assert.equal(started.status,200);assert.equal(started.data.status,'running');assert.equal(started.data.planned_seconds,1500);
  assert.equal(started.data.version,1);
  // 重发同一请求只算一次；另一台设备再开会被拦下
  assert.equal((await call('POST','/focus/sessions',body)).data.id,sid);
  assert.equal((await call('POST','/focus/sessions',{...body,id:randomUUID()})).error.code,'FOCUS_ACTIVE');
  // 公司电脑看到进行中的专注，暂停、继续
  const current=(await call('GET','/focus/current')).data.session;
  assert.equal(current.id,sid);assert.equal(current.device,'家里电脑');
  const paused=await call('POST','/focus/sessions/'+sid+'/pause',{version:1,device:'公司电脑'});
  assert.equal(paused.data.status,'paused');assert.equal(paused.data.device,'公司电脑');assert.equal(paused.data.running_since,null);
  assert.equal((await call('POST','/focus/sessions/'+sid+'/pause',{version:1})).data.version,2); // 重发
  assert.equal((await call('POST','/focus/sessions/'+sid+'/resume',{version:1})).error.code,'VERSION_CONFLICT');
  const resumed=await call('POST','/focus/sessions/'+sid+'/resume',{version:2});
  assert.equal(resumed.data.status,'running');assert.equal(resumed.data.segments.length,2);
  const finished=await call('POST','/focus/sessions/'+sid+'/finish',{version:3});
  assert.equal(finished.data.status,'finished');assert.ok(finished.data.ended_at);
  assert.equal((await call('POST','/focus/sessions/'+sid+'/resume',{version:4})).error.code,'FOCUS_FINISHED');
  assert.equal((await call('GET','/focus/current')).data.session,null);

  // 离线补交：今天 1 小时，生活
  const now=Date.now(),rid=randomUUID();
  const record={id:rid,label:'生活',started_at:new Date(now-3700000).toISOString(),ended_at:new Date(now-100000).toISOString(),focused_seconds:3600,device:'手机',todo_id:todo,todo_text:'写周报'};
  assert.equal((await call('POST','/focus/records',{...record,focused_seconds:99999})).status,400);
  assert.equal((await call('POST','/focus/records',record)).status,200);
  assert.equal((await call('POST','/focus/records',record)).status,200);
  const summary=(await call('GET','/focus/summary?period=day')).data;
  assert.ok(summary.total_seconds>=3600&&summary.total_seconds<3700);
  assert.equal(summary.session_count,2);
  assert.deepEqual(summary.labels.map(row=>row.label),['生活','工作']);
  assert.equal(summary.todos[0].todo_id,todo);
  const life=(await call('GET','/focus/summary?period=week&label='+encodeURIComponent('生活'))).data;
  assert.equal(life.total_seconds,3600);assert.equal(life.days.length,7);
  assert.equal((await call('GET','/focus/summary?period=month')).data.days.length>=28,true);
  assert.equal((await call('GET','/focus/summary?period=year')).status,400);
  const daily=(await call('GET','/focus/daily')).data;
  assert.equal(daily.days.length,30);assert.ok(daily.total_seconds>=3600);
  const todos=(await call('GET','/focus/todos?ids='+todo)).data.todos;
  assert.equal(todos.length,1);assert.equal(todos[0].sessions,2);assert.ok(todos[0].seconds>=3600);
  // 改标签、删除
  const edited=await call('PATCH','/focus/sessions/'+rid,{version:1,label:'工作'});
  assert.equal(edited.data.label,'工作');
  assert.equal((await call('DELETE','/focus/sessions/'+rid,{version:2})).data.deleted,true);
  assert.ok((await call('GET','/focus/summary')).data.total_seconds<100);
  assert.equal((await call('GET','/focus/sessions/'+rid)).status,404);
});

test('finish can be placed back at the planned end time',async t=>{
  const {call}=await setup(t),sid=randomUUID();
  const started=(await call('POST','/focus/sessions',{id:sid,planned_minutes:1})).data;
  const done=await call('POST','/focus/sessions/'+sid+'/finish',{version:1,end_at:new Date(Date.parse(started.started_at)-5000).toISOString()});
  assert.equal(done.data.focused_seconds,0);assert.equal(done.data.ended_at,started.started_at);
});

test('widget tags are chosen from note labels and ordered; todo tags use the same labels',async t=>{
  const {call,app,owner}=await setup(t);
  const initial=(await call('GET','/widget-settings')).data;
  assert.deepEqual(initial.tags,['全部','工作','生活']);assert.equal(initial.version,0);assert.equal(initial.is_default,true);
  await app.db.prepare('INSERT INTO matrix_note_labels(user_id,name,created_at) VALUES(?,?,?)').bind(owner,'读书',new Date().toISOString()).run();
  assert.deepEqual((await call('GET','/widget-settings')).data.available,['全部','工作','生活','读书']);
  assert.equal((await call('PUT','/widget-settings',{tags:['读书','不存在'],version:0})).status,400);
  assert.equal((await call('PUT','/widget-settings',{tags:['读书','读书'],version:0})).status,400);
  const saved=await call('PUT','/widget-settings',{tags:['生活','读书','全部'],version:0});
  assert.equal(saved.status,200);assert.deepEqual(saved.data.tags,['生活','读书','全部']);assert.equal(saved.data.version,1);
  assert.equal((await call('PUT','/widget-settings',{tags:['生活','读书','全部'],version:0})).status,200);
  assert.equal((await call('PUT','/widget-settings',{tags:['工作'],version:0})).error.code,'VERSION_CONFLICT');
  assert.deepEqual((await call('GET','/widget-settings')).data.tags,['生活','读书','全部']);

  const a=randomUUID(),b=randomUUID();
  assert.equal((await call('PUT','/todo-tags/'+a,{tag:'不存在'})).status,400);
  assert.equal((await call('PUT','/todo-tags/'+a,{tag:'全部'})).status,400);
  assert.deepEqual((await call('PUT','/todo-tags/'+a,{tag:'读书'})).data,{todo_id:a,tag:'读书'});
  await call('PUT','/todo-tags/'+b,{tag:'工作'});
  assert.deepEqual((await call('GET','/todo-tags?ids='+a+','+b)).data.tags,{[a]:'读书',[b]:'工作'});
  await call('PUT','/todo-tags/'+b,{tag:null});
  assert.deepEqual((await call('GET','/todo-tags?ids='+a+','+b)).data.tags,{[a]:'读书'});
});

test('a production database without 0032 gets only the three new tables on first use',async t=>{
  const app=await fixture(t,{migrationCount:32}),session=await app.login(),owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const tables=async()=>(await app.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'matrix_%' ORDER BY name").all()).results.map(r=>r.name);
  const before=await tables();
  assert.ok(!before.includes('matrix_focus_sessions'));
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  const r=await worker.fetch(new Request(app.origin+'/api/v1/focus/current'),env);
  assert.equal(r.status,200);
  assert.deepEqual((await tables()).filter(name=>!before.includes(name)).sort(),['matrix_focus_sessions','matrix_todo_tags','matrix_widget_settings']);
});
