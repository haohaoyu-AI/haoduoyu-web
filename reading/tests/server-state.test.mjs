import test from 'node:test';
import assert from 'node:assert/strict';
import {openReadingDB} from './server-db.mjs';
import {handleReading} from '../server/index.mjs';

const base = 'https://fixture.invalid/api/reading/';
const initial = {saved: true, chapter: 2, offset: 0.375, progress: 12.25, revision: 0};

function fixture(t) {
  const env = {READING_DB: openReadingDB()};
  t.after(() => env.READING_DB.close());
  return async (path, body, ownerId = 'first', options = {}) => {
    const request = new Request(base + path, body === undefined ? options : {
      method: 'PUT', headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: JSON.stringify(body), ...options
    });
    const response = await handleReading(request, env, {ownerId});
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    return {status: response.status, data: await response.json()};
  };
}

test('身份只能由上游传入，缺失或空白时不访问任何绑定', async () => {
  let accessed = false;
  const bindings = new Proxy({}, {get() { accessed = true; }});
  for (const path of ['state', 'drive', 'state/local-id', 'drive/drive-id']) {
    const request = new Request(base + path, {headers: {'x-owner-id': 'first'}});
    for (const context of [undefined, null, {}, {ownerId: ''}, {ownerId: ' \t'}, {ownerId: 1}]) {
      const reply = await handleReading(request, bindings, context);
      assert.equal(reply.status, 403);
      assert.equal(reply.headers.get('cache-control'), 'private, no-store');
    }
  }
  assert.equal(accessed, false);
});

test('只同步书架与位置，撤下后保留位置和版本，各账号互不可见', async t => {
  const call = fixture(t);
  assert.deepEqual(await call('state'), {status: 200, data: {items: []}});
  const path = 'state/lib-fixture';
  const first = await call(path, initial);
  assert.equal(first.status, 200);
  const {updatedAt} = first.data.item;
  assert.equal(Number.isSafeInteger(updatedAt) && updatedAt > 0, true);
  assert.deepEqual(first.data, {item: {id: 'lib-fixture', ...initial, revision: 1, updatedAt}});
  assert.deepEqual((await call('state')).data.items, [first.data.item]);
  assert.deepEqual((await call('state', undefined, 'second')).data.items, []);
  assert.equal((await call(path, initial, 'second')).status, 200);
  const off = await call(path, {...initial, saved: false, revision: 1});
  assert.equal(off.status, 200);
  assert.ok(off.data.item.updatedAt > updatedAt);
  assert.deepEqual(off.data.item, {...first.data.item, saved: false, revision: 2, updatedAt: off.data.item.updatedAt});
  assert.deepEqual((await call('state')).data.items, [off.data.item]);
  assert.equal((await call('state', undefined, 'second')).data.items[0].saved, true);
  assert.equal((await call('state/local-a', {...initial, chapter: 0, offset: 0, progress: 0})).status, 200);
  assert.equal((await call('state/drive-' + '0'.repeat(64), {...initial, offset: 1, progress: 100})).status, 200);
  const rows = (await call('state')).data.items;
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row, index) => !index || rows[index - 1].updatedAt >= row.updatedAt));
});

test('初次写入、并发更新和过期重试都受 revision 保护', async t => {
  const call = fixture(t);
  const path = 'state/local-test';
  assert.deepEqual(await call(path, {...initial, revision: 5}), {status: 409, data: {item:
    {id: 'local-test', revision: 0, updatedAt: 0, chapter: 0, offset: 0, progress: 0, saved: false}
  }});
  assert.deepEqual((await call('state')).data.items, []);
  for (let revision = 0; revision < 4; revision++) {
    const writes = await Promise.all(Array.from({length: 6}, (_, chapter) =>
      call(path, {...initial, chapter, revision})));
    const accepted = writes.filter(w => w.status === 200);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].data.item.revision, revision + 1);
    for (const stale of writes.filter(w => w !== accepted[0])) {
      assert.equal(stale.status, 409);
      assert.deepEqual(stale.data, accepted[0].data);
    }
    assert.deepEqual((await call('state')).data.items, [accepted[0].data.item]);
  }
  assert.equal((await call(path, initial)).status, 409);
});

test('只接收限定路径及五项 JSON 数据，拒绝私有标题、正文和无效数值', async t => {
  const call = fixture(t);
  const path = 'state/lib-id';
  for (const bad of [
    {saved: 1}, {saved: 'true'}, {chapter: -1}, {chapter: 1.2}, {chapter: 1e30},
    {offset: -1}, {offset: 1.1}, {offset: '0.5'}, {progress: null}, {progress: 101},
    {revision: -1}, {revision: '0'}, {revision: 0.1}, {revision: Number.MAX_SAFE_INTEGER},
    {ownerId: 'second'}, {title: 'private'}, {body: 'private'}, {updatedAt: 1}, {progress: undefined}
  ]) {
    const reply = await call(path, {...initial, ...bad});
    assert.equal(reply.status, 400);
    assert.ok(!JSON.stringify(reply.data).includes('private'));
  }
  for (const id of ['notes-123', 'lib-', 'lib-id?owner=first', 'lib-1/2', 'lib-A', 'lib-1_2', 'lib-' + 'x'.repeat(87)])
    assert.equal((await call('state/' + id, initial)).status, 404);
  assert.equal((await call('state', initial)).status, 405);
  assert.equal((await call(path)).status, 405);
  assert.equal((await call(path, initial, 'first', {headers: {'Content-Type': 'text/plain'}})).status, 415);
  assert.equal((await call(path, initial, 'first', {body: '{'})).status, 400);
  assert.equal((await call(path, initial, 'first', {body: ' '.repeat(4097)})).status, 413);
  assert.equal((await call(path, initial, 'first', {headers: {
    'Content-Type': 'application/json', 'Content-Length': '5000'
  }})).status, 413);
  assert.deepEqual((await call('state')).data.items, []);
  assert.equal((await call('state/lib-' + 'x'.repeat(86), initial)).status, 200);
});

test('无独立库或数据库异常不回显内部信息，不回落到主库', async () => {
  let used = false;
  const main = {prepare() { used = true; }};
  const unavailable = {prepare() { throw new Error('fixture private database detail'); }};
  for (const READING_DB of [undefined, unavailable]) {
    const response = await handleReading(new Request(base + 'state'), {READING_DB, DB: main}, {ownerId: 'first'});
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {error: 'STATE_UNAVAILABLE'});
  }
  assert.equal(used, false);
});

test('接收请求体期间中断时，即使已读到完整 JSON 也不写入', async t => {
  const call = fixture(t);
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({
    start(source) { source.enqueue(new TextEncoder().encode(JSON.stringify(initial))); },
    cancel() { cancelled = true; }
  });
  const pending = call('state/local-id', initial, 'first', {body, duplex: 'half', signal: controller.signal});
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  assert.equal((await pending).status, 408);
  assert.equal(cancelled, true);
  assert.deepEqual((await call('state')).data.items, []);
});
