// 公开模式关着（2026-12-17 主人止血）：碎碎念（连同老的 daily-notes、标签、按月、日期列表）、备忘录、每日打分、工作提醒
// 不登录不能读；主人登录照常读写；编的 cookie、不认识的钥匙、老 API 凭证、别的登录身份都读不到。公开模式开着时和以前一样。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import worker from '../dist/server/index.js';
import {exportBackup} from '../src/backup.mjs';
import {fixture} from './harness.mjs';
import {digest,csrfFor} from '../src/security.mjs';
import {beijingDay} from '../src/lib/time.mjs';

async function setup(t) {
  const app=await fixture(t),session=await app.login(),owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const open={DB:app.db,SITE_ORIGIN:app.origin,PUBLIC_BUSINESS_MODE:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,
    PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  const {PUBLIC_BUSINESS_MODE,...closed}=open;
  async function call(path,{method='GET',body,headers={},owned=false,env=closed}={}) {
    const h=new Headers(headers);
    if(method!=='GET'&&method!=='HEAD'){h.set('Origin',h.get('Origin')||app.origin);if(!h.has('X-Public-Business'))h.set('X-Public-Business','1');}
    if(body!==undefined)h.set('Content-Type','application/json');
    if(owned){h.set('Cookie',session.cookie);h.set('X-CSRF-Token',session.csrfToken);}
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,
      body:body===undefined?undefined:JSON.stringify(body)}),env);
    const text=method==='HEAD'?'':await response.text();
    let json=null;try{json=JSON.parse(text);}catch{}
    return {status:response.status,json,text};
  }
  return {...app,owner,session,open,closed,call};
}
// 碎碎念只能新增北京时间当天的，按今天算。
const DAY=beijingDay(Date.now());
const READS=['/daily-notes','/daily-notes?date=2026-12-16','/note-entries?date='+DAY+'&category=life','/note-entries/month?month=2026-12',
  '/note-entries/dates','/note-entries/labels','/memos','/work-reminders?date=2026-12-16','/daily-scores?date=2026-12-16',
  '/daily-scores?month=2026-12'];
const SECRET='只给主人看的合成内容';
const marker=(version=0)=>({version,save_id:randomUUID()});

// 主人先写几条（公开模式关着，用自己的登录写）。
async function seed(app) {
  const id=randomUUID();
  const note=await app.call('/note-entries/'+id,{method:'PUT',owned:true,headers:{'X-Note-Labels-Version':'3'},
    body:{category:'life',date:DAY,text:SECRET,version:0,save_id:randomUUID()}});
  assert.equal(note.status,200,note.text);
  const memo=await app.call('/memos/groups/'+randomUUID(),{method:'PUT',owned:true,body:{...marker(),title:SECRET,position:0}});
  assert.equal(memo.status,200,memo.text);
  const old=await app.call('/daily-notes/2026-12-16',{method:'PUT',owned:true,body:{...marker(),text:SECRET}});
  assert.equal(old.status,200,old.text);
}

test('with public mode off, the four kinds cannot be read without the owner\'s login',async t=>{
  const app=await setup(t);
  await seed(app);
  const fakeSession=randomBytes(32).toString('hex');
  for(const path of READS) {
    for(const [label,headers] of [['没登录',{}],['编的 cookie',{Cookie:'matrix_session='+fakeSession}],
      ['不认识的钥匙',{Authorization:'Bearer hdy_'+'a'.repeat(64)}],['乱写的凭证',{Authorization:'Bearer nonsense'}]]) {
      const result=await app.call(path,{headers});
      assert.equal(result.status,401,label+' '+path+' '+result.text);
      assert.doesNotMatch(result.text,new RegExp(SECRET),label+' '+path);
    }
    assert.equal((await app.call(path,{method:'HEAD'})).status,401,'HEAD '+path);
  }
});

test('with public mode off, old API keys and other signed-in people get 403 and see nothing',async t=>{
  const app=await setup(t);
  await seed(app);
  const key=(await app.request('/api/v1/api-keys',{method:'POST',session:app.session,
    body:{name:'synthetic-key',account_ids:['toutiao-haoduoyu'],permissions:['read','write']}})).data.token;
  const {headers:other}=await otherLogin(app);
  assert.equal((await app.call('/backup',{headers:{Authorization:'Bearer '+key}})).status,403);
  for(const path of READS) {
    for(const [label,headers] of [['老 API 凭证',{Authorization:'Bearer '+key}],
      ['别的登录身份',other]]) {
      const result=await app.call(path,{headers});
      assert.equal(result.status,403,label+' '+path+' '+result.text);
      assert.doesNotMatch(result.text,new RegExp(SECRET),label+' '+path);
    }
  }
});

test('with public mode off, the owner signed in reads and writes all four kinds as before',async t=>{
  const app=await setup(t);
  await seed(app);
  for(const path of READS) {
    const result=await app.call(path,{owned:true,headers:{'X-Note-Labels-Version':'3'}});
    assert.equal(result.status,200,path+' '+result.text);
  }
  const notes=await app.call('/note-entries?date='+DAY+'&category=life',{owned:true,headers:{'X-Note-Labels-Version':'3'}});
  assert.equal(notes.json.data.can_edit,true);assert.ok(notes.json.data.entries.some(row=>row.text===SECRET));
  assert.ok((await app.call('/memos',{owned:true})).text.includes(SECRET));
  assert.equal((await app.call('/daily-notes?date=2026-12-16',{owned:true})).json.data.text,SECRET);
  const reminder=await app.call('/work-reminders/'+randomUUID(),{method:'PUT',owned:true,
    body:{date:'2026-12-16',source_key:'tencent-work:morning',summary:'合成提醒',version:0,save_id:randomUUID()}});
  assert.ok([200,201].includes(reminder.status),reminder.text);
  const score=await app.call('/daily-scores/2026-12-16',{method:'PUT',owned:true,body:{score:4,version:0,save_id:randomUUID()}});
  assert.ok([200,201].includes(score.status),score.text);
  assert.equal((await app.call('/daily-scores?date=2026-12-16',{owned:true})).json.data.score,4);
  assert.ok((await app.call('/work-reminders?date=2026-12-16',{owned:true})).text.includes('合成提醒'));
  // 没登录的写照旧被拒。
  assert.equal((await app.call('/daily-notes/2026-12-16',{method:'PUT',body:{...marker(1),text:'外人'}})).status,401);
  assert.equal((await app.call('/note-entries/'+randomUUID(),{method:'PUT',headers:{'X-Note-Labels-Version':'3'},
    body:{category:'life',date:DAY,text:'外人',version:0,save_id:randomUUID()}})).status,401);
});

test('with public mode on, nothing changes: visitors still read and write the open workspace',async t=>{
  const app=await setup(t);
  await seed(app);
  for(const path of READS) assert.equal((await app.call(path,{env:app.open,headers:{'X-Note-Labels-Version':'3'}})).status,200,path);
  const notes=await app.call('/note-entries?date='+DAY+'&category=life',{env:app.open,headers:{'X-Note-Labels-Version':'3'}});
  assert.equal(notes.json.data.can_edit,true);
  const write=await app.call('/daily-notes/2026-12-17',{method:'PUT',env:app.open,body:{...marker(),text:'公开写入'}});
  assert.equal(write.status,200,write.text);
});

async function otherLogin(app) {
  const foreign=randomUUID(),token=randomBytes(32).toString('hex');
  await app.db.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) SELECT ?,?,password_hash,created_at FROM matrix_users LIMIT 1')
    .bind(foreign,'synthetic-other-'+foreign).run();
  await app.db.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
    .bind(digest(token),foreign,new Date(Date.now()+86400000).toISOString()).run();
  return {foreign,headers:{Cookie:'matrix_session='+token,'X-CSRF-Token':csrfFor(token)}};
}

test('HTTP backup isolates score receipts and rejects unverifiable actors while preserving owner and operations backups',async t=>{
  const app=await setup(t),{foreign,headers}=await otherLogin(app);
  await seed(app);
  for(const owned of [true,false]) {
    const result=await app.call('/daily-scores/'+(owned?'2026-12-15':'2026-12-16'),{
      method:'PUT',owned,env:owned?app.closed:app.open,body:{...marker(),score:4}});
    assert.equal(result.status,200);
  }
  const markers=['ai-reports-tombstone:','review-tombstones:','memo-purged:'];
  const ownActors=['user:'+foreign,...markers.map(prefix=>prefix+foreign)];
  for(const actor of ['legacy','unknown:'+foreign,'key:'+foreign,'user:'+app.owner+':'+foreign,
    'user:'+foreign+':extra','recording-archive-folder',
    ...markers.flatMap(prefix=>[prefix+app.owner,prefix+app.owner+':'+foreign]),...ownActors]) {
    await app.db.prepare('INSERT INTO matrix_idempotency VALUES(?,?,?,?,200,?)')
      .bind(actor,'synthetic:'+foreign,digest('synthetic'),JSON.stringify({user_id:foreign}),new Date().toISOString()).run();
  }
  for(const h of [{},{Cookie:'matrix_session='+randomBytes(32).toString('hex')}])
    assert.equal((await app.call('/backup',{headers:h})).status,401);
  for(const env of [app.closed,app.open,{...app.closed,MEMOS_OWNER_ID:foreign},{...app.closed,DAILY_NOTES_OWNER_ID:undefined}]) {
    const other=await app.call('/backup',{headers,env});
    assert.equal(other.status,200);
    const tables=other.json.data.data.tables;
    assert.deepEqual(tables.daily_scores,[]);
    assert.deepEqual(tables.idempotency.map(row=>row.actor),ownActors);
    assert.ok(!other.text.includes(SECRET));
  }
  const owner=await app.call('/backup',{owned:true});
  assert.equal(owner.status,200);
  const receipts=owner.json.data.data.tables.idempotency;
  assert.equal(receipts.filter(row=>row.key.startsWith('daily-scores:')).length,2);
  const full=(await exportBackup(app.db)).data.tables.idempotency;
  assert.deepEqual(receipts,full.filter(row=>row.actor!=='recording-archive-folder'));
  assert.deepEqual(full,(await app.db.prepare('SELECT * FROM matrix_idempotency ORDER BY rowid').all()).results);
});
