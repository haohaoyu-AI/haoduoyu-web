import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {database} from '../reading/tests/d1.mjs';
import {fixture} from './harness.mjs';
import {countingDb} from './counting-d1.mjs';
import {commit,storeFor,revision} from '../src/storage.mjs';
import {notePageChange,pageRevision} from '../src/page-revision.mjs';
import {createFocusRead} from '../web/core/focus-read.mjs';
import {flushReads,measure,measureQuery,sampleId,sampleView} from '../src/read-meter.mjs';
import worker from '../dist/server/index.js';

test('only continuous unrelated commits can be skipped; conflicts, gaps and old clients keep the global fence',async()=>{
  const db=database(),save=async kind=>{
    const store=storeFor(db);
    if(kind)notePageChange(store,kind);
    await commit(db,await revision(db),store);
  };
  async function check(global,workbench,review) {
    assert.equal(await revision(db),global);
    for(const [scope,marker] of [['workbench',workbench],['review',review]]) {
      assert.deepEqual(await pageRevision(db,scope,global),{revision:global,page_revision:marker});
    }
    for(const header of [null,'other'])assert.deepEqual(await pageRevision(db,header,global),{revision:global});
  }
  await check(1,1,1);
  await save('reading');await save('delivery-pulse');await check(3,1,1);
  await save('focus');await save('reading');await check(5,4,1);
  await save();await check(6,6,6);
  await save('reading');await save('reading');await check(8,6,6);
  // A workbench write followed by an unrelated one before the client checks.
  await save();await save('focus');await check(10,10,9);
  const losing=storeFor(db);notePageChange(losing,'reading');
  await assert.rejects(commit(db,8,losing));await check(10,10,9);
  assert.equal(db.raw.prepare('SELECT count(*) n FROM matrix_audit').get().n,1);
  db.raw.exec("UPDATE matrix_audit SET detail_json='broken'");
  await check(10,10,10);await save('reading');await check(11,10,10);
  assert.deepEqual(await pageRevision(db,'review',12),{revision:12,page_revision:12});
});

test('toolbar and Windows bridge share an in-flight read but never reuse another owner or unconfirmed results',async()=>{
  let owner=1,seen=[],pending=[];
  const read=createFocusRead(marker=>new Promise(resolve=>{seen.push(marker);pending.push(resolve);}),()=>owner);
  const get=async(data,force=false)=>{const p=read(force);pending.shift()(data);return p;};
  const empty={marker:'one',session:null,today:{total_seconds:4}};
  const first=read();assert.equal(first,read());pending.shift()(empty);
  (await first).today.total_seconds=999;
  const next=await get({same:true,marker:'one',server_time:'later'});
  assert.equal(next.today.total_seconds,4);assert.equal(next.server_time,'later');
  await get({session:{id:1}});await get(empty);await get(empty,true);
  assert.deepEqual(seen,['check','one','one','check','check']);
  const old=read();owner=2;
  const current=read();pending.shift()(empty);pending.shift()(empty);
  await assert.rejects(old);await current;assert.equal(seen.at(-1),'check');
  await assert.rejects(get({same:true,marker:'wrong'}));
});

test('only allowlisted D1 receipt counts in deferred aggregates; no change to sync, no cumulative roll-over or extra reads',async()=>{
  const db=database(),now=Date.parse('2026-12-01T00:00:00Z'),day=86400000,jobs=[];
  const defer=p=>jobs.push(p);
  const counts=at=>sampleView(db.raw.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').get(sampleId(at)),at);
  const result=rows_read=>({meta:{rows_read},results:[{text:'private-input'}]});
  measure(db,'other',result(8000),now);measure(db,'review',result(-4),now);
  measure(db,'reading',result(3),now);flushReads(db,defer,now);
  assert.equal(jobs.length,0);
  flushReads(db,defer,now+600000);await Promise.all(jobs);assert.deepEqual(counts(now),{reading:3});
  for(const key of ['focus','buddy','review']) {
    measure(db,key,result(4001),now);flushReads(db,defer,now);flushReads(db,defer,now);
  }
  await Promise.all(jobs);assert.equal(jobs.length,4);
  assert.deepEqual(counts(now),{reading:3,focus:4001,buddy:4001,review:4001});
  assert.equal(counts(now+day),null);assert.equal(counts(now+2*day),null);
  for(const at of [now+day,now+2*day,now]) {
    measure(db,'buddy',result(5000),at);flushReads(db,defer,at);await Promise.all(jobs);
  }
  assert.equal(counts(now),null);assert.deepEqual(counts(now+2*day),{buddy:5000});
  const rows=db.raw.prepare('SELECT * FROM matrix_audit').all();
  assert.equal(rows.length,2);assert.ok(!JSON.stringify(rows).includes('private-input'));
  assert.equal(await revision(db),1);
  const bad={prepare(){throw new Error('offline');}};
  measureQuery(bad,'SELECT id FROM matrix_review_articles',null,result(9000));flushReads(bad,defer);
  await Promise.all(jobs);
});

test('idle version saves the entire focus lookup across 1000 historical rows; login, Beijing midnight and new writes invalidate it',async t=>{
  const app=await fixture(t),owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const db=countingDb(app.db);
  const env={DB:db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  const api=(route,init={},extra={})=>worker.fetch(new Request(app.origin+'/api/v1/'+route,init),{...env,...extra});
  const headers=marker=>marker?{'X-Focus-Check':marker}:{};
  const ask=async marker=>{
    db.entries.length=0;
    const r=await api('focus/current',{headers:headers(marker)});
    assert.equal(r.status,200);
    const q=db.entries.filter(e=>e.sql.includes('FROM matrix_focus_sessions'));
    return {data:(await r.json()).data,n:q.length,rows:q.reduce((n,e)=>n+e.rows_read,0)};
  };
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-02T15:59:59Z')});
  await ask();
  await app.db.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<1000)
    INSERT INTO matrix_focus_sessions(user_id,id,status,segments_json,started_at,ended_at,version,created_at,updated_at)
    SELECT ?,CAST(x AS TEXT),'finished','[]','2026-11-01','2026-11-02',1,'2026-11-01','2026-11-02' FROM n`).bind(owner).run();
  const cold=await ask('check'),idle=await ask(cold.data.marker);
  assert.equal(cold.n,1);assert.deepEqual([idle.data.same,idle.n,idle.rows],[true,0,0]);
  t.diagnostic('1000 historical sessions, first read '+cold.rows+' rows, unchanged idle read '+idle.rows);
  for(const kind of ['reading','delivery-pulse']) {
    const store=storeFor(app.db);
    notePageChange(store,kind);
    await commit(app.db,await revision(app.db),store);
    const checked=await ask(cold.data.marker);
    assert.deepEqual([checked.data.same,checked.n,checked.rows],[true,0,0]);
  }
  await commit(app.db,await revision(app.db),storeFor(app.db));
  assert.equal((await ask(cold.data.marker)).n,1);
  const legacy=await ask();assert.equal(legacy.data.session,null);assert.equal('marker' in legacy.data,false);
  assert.deepEqual(legacy.data.today,cold.data.today);
  assert.equal((await api('focus/current',{headers:headers(cold.data.marker)},{PUBLIC_BUSINESS_MODE:'0'})).status,403);
  t.mock.timers.tick(2000);
  const tomorrow=await ask(cold.data.marker);assert.equal(tomorrow.data.today.date,'2026-12-03');
  assert.notEqual(tomorrow.data.marker,cold.data.marker);
  const id=randomUUID();
  const started=await api('focus/sessions',{method:'POST',headers:{Origin:app.origin,'Content-Type':'application/json','X-Public-Business':'1'},
    body:JSON.stringify({id,device:'synthetic',planned_minutes:5})});
  assert.equal(started.status,200);
  let queried;
  const read=createFocusRead(async marker=>{const r=await ask(marker);queried=r.rows;return r.data;},()=>owner);
  const active=await read();assert.equal(active.session.id,id);
  active.session.segments.length=0; // a view must not alter the reusable snapshot
  for(const step of [875,875,1250,864000]) {
    t.mock.timers.tick(step);
    const same=await read();assert.equal(queried,0);assert.deepEqual(same,(await ask()).data);
  }
  assert.equal((await api('sync-marker',{headers:{'X-Page-Sync':'review'}},{PUBLIC_BUSINESS_MODE:'0'})).status,401);
  const mark=(await (await api('sync-marker',{headers:{'X-Page-Sync':'review'}})).json()).data;
  assert.equal(mark.revision,mark.page_revision+1);
  const pause=await api('focus/sessions/'+id+'/pause',{method:'POST',headers:{Origin:app.origin,'Content-Type':'application/json','X-Public-Business':'1'},
    body:JSON.stringify({version:1,device:'desktop'})});
  assert.equal(pause.status,200);
  // A later unrelated save must not hide the pause from another device.
  const pulse=storeFor(app.db);
  notePageChange(pulse,'delivery-pulse');
  await commit(app.db,await revision(app.db),pulse);
  assert.equal((await read()).session.status,'paused');assert.ok(queried>0);
  t.mock.timers.tick(6200);assert.deepEqual(await read(),(await ask()).data);assert.equal(queried,0);
  t.mock.timers.tick(86400000);assert.deepEqual(await read(),(await ask()).data);assert.ok(queried>0);
});

test('本人首页、待办、录音库与后台空轮询的读取预算，保留取单、状态更新和文章账号校验',async t=>{
  const {queuedLong,QUEUED}=await import('../src/long-transcription.mjs');
  const {digest}=await import('../src/security.mjs');
  const app=await fixture(t),session=await app.login(),source=app.db,db=countingDb(source);
  const owner=(await source.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:db,SITE_ORIGIN:app.origin,PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',
    DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,LOGIN_REQUIRED:'1',RECORDING_LIBRARY:'1',DIARY_PAGE:'1'};
  const key=digest('recording-owner:'+owner);
  async function get(route,headers={}) {
    db.entries.length=0;
    const response=await worker.fetch(new Request(app.origin+'/api/v1/'+route,
      {headers:{Cookie:session.cookie,Origin:app.origin,'X-Public-Business':'1',...headers}}),env);
    assert.equal(response.status,200,route);
    return (await response.json()).data;
  }
  const reads=()=>db.entries.reduce((n,row)=>n+row.rows_read,0);
  const date=new Date(Date.now()+28800000).toISOString().slice(0,10);
  const nums='WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<220) ';
  const id="printf('%08x-0000-4000-8000-%012x',i,i)";
  await source.prepare(nums+`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at)
    SELECT 'sample-'||i,?,'sample','x','{}',? FROM nums`).bind(owner,date).run();
  await source.prepare(nums+`INSERT INTO matrix_todos(user_id,id,date,text,created_at,updated_at)
    SELECT ?,${id},'2025-01-01','synthetic',?,? FROM nums`).bind(owner,date,date).run();
  await source.prepare(nums+`INSERT INTO matrix_recordings(user_id,id,mode,source,status,started_at,business_day,day_basis,version,
    created_at,updated_at,audio_store,drive_state) SELECT ?,${id},'long','web','done',1,'2025-01-01','recording',1,1,1,'drive','done' FROM nums`).bind(owner).run();
  for(const path of ['auth/me','todos?date='+date,'todo-preferences','todos/plan']) {
    await get(path,path==='todos/plan'?{'X-Todo-Owner':key}:{});
    assert.ok(reads()<80,path+' '+reads());
    assert.ok(!db.entries.some(row=>row.sql.includes('SELECT action,entity_id FROM matrix_audit')));
  }
  await get('accounts');
  assert.ok(db.entries.some(row=>row.sql.includes('SELECT action,entity_id FROM matrix_audit')));
  await get('recordings',{'X-Recording-Owner':key});
  const library=await get('recordings',{'X-Recording-Owner':key});
  assert.equal(library.failed_count,0);assert.equal(library.more,true);assert.ok(reads()<650,String(reads()));
  await get('buddy');await get('buddy');
  assert.ok(!db.entries.some(row=>row.sql.includes('FROM matrix_note_entries')));
  await source.prepare('UPDATE matrix_control SET revision=revision+1 WHERE id=1').run();
  await get('buddy');
  assert.ok(db.entries.some(row=>row.sql.includes('FROM matrix_note_entries')));
  db.entries.length=0;
  assert.deepEqual(await queuedLong(db,owner,3),{items:[]});assert.ok(reads()>=220);
  db.entries.length=0;
  assert.deepEqual(await queuedLong(db,owner,3),{items:[]});assert.equal(reads(),0);
  await queuedLong(db,randomUUID(),3);assert.ok(db.entries.length>0);
  await queuedLong(db,owner,3);
  const first=(await source.prepare('SELECT id FROM matrix_recordings ORDER BY id LIMIT 1').first()).id;
  await source.prepare("UPDATE matrix_recordings SET audio_store='buffer',drive_state='pending',status='transcribing',audio_bytes=600,error=? WHERE id=?")
    .bind(QUEUED,first).run();
  assert.deepEqual((await queuedLong(db,owner,4)).items,[]); // 候选缺分段时不能记为空队列。
  await source.prepare("INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,error) VALUES (?,1,0,1000,?,600,'done',?)")
    .bind(first,first+':1:'+'a'.repeat(64),QUEUED).run();
  for(const version of [4,4,undefined])assert.equal((await queuedLong(db,owner,version)).items[0].id,first);
});

test('每五分钟查一次长录音，空队列跨两轮可复用，满十五分钟、时钟回退和修改号变化都重查',async t=>{
  const {queuedLong}=await import('../src/long-transcription.mjs');
  let now=2000000000,scans=0;
  t.mock.method(Date,'now',()=>now);
  const db={prepare(){return this;},bind(){return this;},async all(){scans++;return {results:[]};}};
  const probe=async(minutes,n,revision=1)=>{
    now=2000000000+minutes*60000;
    assert.deepEqual(await queuedLong(db,'test-owner',revision),{items:[]});
    assert.equal(scans,n);
  };
  await probe(0,1);await probe(5,1);await probe(10,1);await probe(15,2);
  await probe(14,3);await probe(15,4,2);await probe(16,5,null);
});

test('review article list reuses account articles before pagination',async t=>{
  const app=await fixture(t),db=countingDb(app.db);
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  await app.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<220)
    INSERT INTO matrix_review_articles(user_id,id,account,title,created_at,updated_at)
    SELECT ?,printf('%08x-0000-4000-8000-%012x',i,i),'demo','synthetic','2026-01-01','2026-01-01' FROM n`).bind(owner).run();
  for(const filter of ['','&account=demo']) {
    db.entries.length=0;
    const response=await worker.fetch(new Request(app.origin+'/api/v1/review/articles?page=3'+filter,
      {headers:{Origin:app.origin,'X-Public-Business':'1'}}),env);
    assert.equal(response.status,200);
    const {data}=await response.json();
    assert.equal(data.total,220);
    assert.equal(data.items.length,20);
    const lists=db.entries.filter(e=>e.sql.includes('SELECT a.*')&&e.sql.includes('FROM matrix_review_articles a'));
    t.diagnostic('article list rows '+lists.map(e=>e.rows_read).join('+'));
    assert.equal(lists.length,1);
  }
});
