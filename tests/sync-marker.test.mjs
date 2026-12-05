import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './harness.mjs';
import {countingDb} from './counting-d1.mjs';

const marker=(app,session)=>app.request('/api/v1/sync-marker',{session});

test('the change marker is one number every save advances and reads leave alone', async t => {
  const app=await fixture(t);
  assert.equal((await marker(app)).status,401,'private mode: signed-in only');
  const phone=await app.login(),desk=await app.login();
  const first=await marker(app,desk);
  assert.equal(first.status,200);
  assert.ok(Number.isSafeInteger(first.data.revision));
  assert.equal(first.headers.get('cache-control'),'no-store');
  // Reading pages (and the marker itself) never moves it, so an idle window never re-reads anything.
  await app.request('/api/v1/todos?date=2026-12-05',{session:desk});
  await app.request('/api/v1/unscheduled-todos',{session:desk});
  assert.equal((await marker(app,desk)).data.revision,first.data.revision);
  // Two devices: the phone saves a to-do; the desk's next check sees a new number and its re-read has the row.
  const id=randomUUID();
  assert.equal((await app.request('/api/v1/todos',{method:'POST',session:phone,body:{id,date:'2026-12-05',text:'手机上加的'}})).status,201);
  const second=(await marker(app,desk)).data.revision;
  assert.ok(second>first.data.revision);
  assert.ok((await app.request('/api/v1/todos?date=2026-12-05',{session:desk})).data.items.some(item=>item.id===id));
  // 未来待办 saves move it too.
  assert.equal((await app.request('/api/v1/unscheduled-todos',{method:'POST',session:phone,body:{id:randomUUID(),text:'以后再做'}})).status,201);
  assert.ok((await marker(app,desk)).data.revision>second);
});

test('one marker check is one D1 query in public mode (two when a session is checked), never a write', async t => {
  const app=await fixture(t);
  const session=await app.login();
  const {default:worker}=await import('../dist/server/index.js');
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  for(const [mode,headers,reads] of [['1',{},1],['0',{Cookie:session.cookie},2]]) {
    const db=countingDb(app.db);
    const response=await worker.fetch(new Request(app.origin+'/api/v1/sync-marker',{headers}),
      {DB:db,SITE_ORIGIN:app.origin,PUBLIC_BUSINESS_MODE:mode,PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'});
    assert.equal(response.status,200,'mode '+mode);
    assert.equal(db.entries.length,reads,'mode '+mode+': control row'+(reads>1?' + session check':''));
    assert.ok(db.entries.every(row=>!row.write));
  }
});
