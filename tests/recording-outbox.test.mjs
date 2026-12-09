import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendSource} from './frontend-client.mjs';

function memoryDb() {
  const rows = new Map();
  const indexedDB = {
    open() {
      const request = { result: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      const db = {
        close() {},
        createObjectStore() {},
        transaction() {
          const tx = {
            oncomplete: null,
            onerror: null,
            objectStore() {
              return {
                put(row) { rows.set(row.id, row); },
                delete(id) { rows.delete(id); },
                getAll() {
                  const req = { result: [...rows.values()], onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess && req.onsuccess());
                  return req;
                },
              };
            },
          };
          queueMicrotask(() => tx.oncomplete && tx.oncomplete());
          return tx;
        },
      };
      request.result = db;
      queueMicrotask(() => {
        request.onupgradeneeded && request.onupgradeneeded();
        request.onsuccess && request.onsuccess();
      });
      return request;
    },
  };
  return { rows, indexedDB };
}

async function client() {
  const store = memoryDb();
  const shared = { calls: [] };
  const context = vm.createContext({
    window: new EventTarget(), document: { hidden: false, visibilityState: 'visible', addEventListener() {}, documentElement: { classList: { add() {} } } },
    location: { href: 'http://localhost/' },
    setTimeout(fn) { return { fn }; }, clearTimeout() {}, clearInterval() {},
    crypto, Blob, CustomEvent, EventTarget, Event, queueMicrotask, AbortController,
    URL, URLSearchParams, Response, Headers, structuredClone, indexedDB: store.indexedDB, shared,
    navigator: {}, console: { info() {}, log() {}, warn() {}, error() {} },
  });
  vm.runInContext(await frontendSource(), context);
  const run = code => vm.runInContext(code, context);
  run(`state.me = { id: 'owner', csrfToken: 'test' };
    api = async (path, options) => { shared.calls.push({ path, method: options && options.method || 'GET' }); return { id: 'rec' }; };
    fetch = async (url, init) => {
      shared.calls.push({ path: String(url), method: init && init.method || 'GET' });
      if (shared.failUpload) return Response.json({ error: { message: 'offline' } }, { status: 502 });
      return Response.json({ data: { status: 'done' } });
    };`);
  return { run, shared, rows: store.rows };
}

test('offline reupload posts finish only after every segment is stored', async () => {
  const app = await client();
  const blob = new Blob(['webm'], { type: 'audio/webm' });
  app.rows.set('rec:1', { id: 'rec:1', recordingId: 'rec', seq: 1, blob, startMs: 0, durationMs: 1000, localOnly: false });
  app.rows.set('rec:finish', { id: 'rec:finish', recordingId: 'rec', finish: true, localOnly: false });
  app.shared.failUpload = true;
  await app.run('flushOutbox()');
  assert.deepEqual(app.shared.calls.map(call => call.path), ['/api/v1/recordings/rec/segments/1']);
  assert.equal(app.rows.has('rec:finish'), true, 'a failed segment keeps the finish marker');
  assert.equal(app.rows.has('rec:1'), true);

  app.shared.calls.length = 0;
  app.shared.failUpload = false;
  await app.run('flushOutbox()');
  assert.deepEqual(app.shared.calls.map(call => call.method + ' ' + call.path), [
    'PUT /api/v1/recordings/rec/segments/1',
    'POST /recordings/rec/finish',
  ]);
  assert.equal(app.rows.size, 0);
});
