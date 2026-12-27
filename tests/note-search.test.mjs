import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {countingDb} from './counting-d1.mjs';
import {adjacentNoteMonths} from '../src/note-month.mjs';

async function setup(t) {
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,
    PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  const headers={Origin:app.origin,'Content-Type':'application/json','X-Public-Business':'1',Cookie:session.cookie};
  async function call(body,{path='/note-entries/search',extra={},settings=env}={}) {
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{headers:{...headers,...extra},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})}),settings);
    return {status:response.status,cache:response.headers.get('cache-control'),...await response.json()};
  }
  const insert=(table,row)=>app.db.prepare('INSERT INTO matrix_'+table+'('+Object.keys(row)+') VALUES('+
    Object.keys(row).map(()=>'?')+')').bind(...Object.values(row)).run();
  async function add(date,text,extra={},table='note_entries') {
    const stamp=date+'T06:00:00.000Z',id=randomUUID();
    await insert(table,{user_id:owner,...(table==='note_entries'?{id,category:'life'}:{}),date,text,
      version:1,change_seq:1,created_at:stamp,updated_at:stamp,...extra});
    return id;
  }
  return {...app,env,owner,call,insert,add};
}
test('按本人四个来源跳过长空档，方向正确，旧月接口响应不变',async t=>{
  const {call,add,db,owner}=await setup(t);
  await add('2016-04-01','合成旧记录',{},'daily_work_notes');
  await add('2017-02-01','',{ },'daily_notes');
  await add('2022-03-01','已删',{deleted_at:'2022-03-02T00:00:00Z'});
  await add('2025-05-01','合成新记录',{category:'work'});
  const month=(m,extra={})=>call(null,{path:'/note-entries/month?month='+m,extra});
  assert.equal((await month('2024-01')).data.neighbors,undefined);
  const extra={'X-Note-Neighbors':'1'};
  assert.deepEqual((await month('2024-01',extra)).data.neighbors,{previous:'2016-04',next:'2025-05'});
  assert.equal((await month('2016-04',extra)).data.neighbors.previous,null);
  assert.equal((await month('2025-05',extra)).data.neighbors.next,null);
  const [sql,...params]=adjacentNoteMonths(owner,'2024-01-01','2024-01-31');
  const plan=(await db.prepare('EXPLAIN QUERY PLAN '+sql).bind(...params).all()).results.map(row=>row.detail);
  assert.equal(plan.filter(row=>row.includes('SEARCH matrix_')&&row.includes('user_id=?')&&/date[<>]\?/.test(row)).length,8,plan.join('\n'));
});

test('日期、父标签、文字同一条才命中，沿用三代标签和逐日记录规则',async t=>{
  const {call,add,insert,owner}=await setup(t);
  const date='2024-02-29',q={start:date,end:date,label:'旅途',words:'春天 abc'};
  const id=await add(date,'前'.repeat(500)+'春天 ABC <img> 50%'+ '后'.repeat(1000));
  await insert('note_entry_label_sets',{user_id:owner,entry_id:id,labels_json:'["旅途/江南","旅途/江北"]'});
  const old=await add(date,'春天 abc 旧');
  await insert('note_entry_label_overrides',{user_id:owner,entry_id:old,labels_json:'["旅途"]'});
  const work=await add(date,'春天 abc 工作',{category:'work'});
  await insert('note_entry_label_sets',{user_id:owner,entry_id:work,labels_json:'["旅途周边"]'});
  const withdrawn=await add(date,'春天 abc 覆盖');
  await insert('note_labels',{user_id:owner,name:'旅途',created_at:date});
  await insert('note_entry_labels',{user_id:owner,entry_id:withdrawn,label:'旅途'});
  await insert('note_entry_label_overrides',{user_id:owner,entry_id:withdrawn,labels_json:'[]'});
  await add(date,'春天 abc 旧工作',{},'daily_work_notes');
  await add('2024-03-01','春天 abc 跨月');
  await add(date,'春天 abc 已删',{deleted_at:date});
  const other=randomUUID();
  await insert('users',{id:other,username:'other',password_hash:'x',created_at:date});
  await add(date,'春天 abc 其他',{user_id:other});
  const result=await call(q);
  assert.equal(result.status,200,JSON.stringify(result));
  assert.equal(result.cache,'private, no-store');
  assert.deepEqual(result.data.items.map(x=>x.id).sort(),[id,old].sort());
  const hit=result.data.items.find(x=>x.id===id);
  assert.ok(hit.cut&&hit.text.length<=220&&hit.text.includes('春天 ABC'));
  assert.deepEqual((await call({...q,label:'工作'})).data.items.map(x=>x.source),['legacyWork']);
  assert.deepEqual((await call({...q,label:'旅途/江北',words:'50%'})).data.items.map(x=>x.id),[id]);
  const all=(await call({...q,label:''})).data.items;
  assert.equal(all.length,5);
  assert.doesNotMatch(JSON.stringify(all),/已删|跨月|其他|user_id/);
});

test('从早到晚跨页找第一条，不重复翻全表，不因一页没有命中而停止',async t=>{
  const {db,env,owner,call}=await setup(t);
  await db.prepare(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<2499)
    INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at)
    SELECT ?,printf('00000000-0000-4000-8000-%012d',i),'life',date('2021-01-01','+'||(i/10)||' days'),
      CASE WHEN i>=535 AND i<572 THEN '合成目标 '||i ELSE '其他' END,1,1,'2021-01-01T03:00:00Z','2021-01-01T05:00:00Z' FROM n`).bind(owner).run();
  const counted=countingDb(db),settings={...env,DB:counted},q={first:true,words:'目标'};
  const a=await call(q,{settings});assert.deepEqual(a.data.items,[]);assert.ok(a.data.next.life);
  assert.ok(counted.entries.every(row=>!row.write&&row.rows_read<2000));
  const b=await call({...q,before:a.data.next},{settings}),c=await call({...q,before:b.data.next},{settings});
  assert.equal(b.data.items.length,30);
  assert.deepEqual([...b.data.items,...c.data.items].map(x=>x.text),Array.from({length:37},(_,i)=>'合成目标 '+(535+i)));
  assert.ok(counted.entries.every(row=>!row.write&&row.rows_read<2000));
});

test('组合查询拒绝公开、跨站、非本人、地址带字及无效条件',async t=>{
  const {call,env}=await setup(t),q={label:'工作'};
  assert.equal((await call(q,{extra:{Cookie:''}})).status,401);
  assert.equal((await call(q,{extra:{Origin:'https://elsewhere.invalid'}})).status,403);
  assert.equal((await call(q,{extra:{'X-Public-Business':'0'}})).status,403);
  assert.notEqual((await call(q,{settings:{...env,DAILY_NOTES_OWNER_ID:randomUUID()}})).status,200);
  assert.equal((await call(q,{settings:{...env,LOGIN_REQUIRED:'0',PUBLIC_BUSINESS_MODE:'1'}})).status,403);
  assert.equal((await call(q,{path:'/note-entries/search?q=abc'})).status,400);
  for(const body of [{},{words:'abc'},{label:' '},{start:'2023-02-29',end:'2023-03-01'},{...q,before:{todo:['2022-02-01']}},{...q,owner:'x'}])
    assert.equal((await call(body)).status,400);
});
