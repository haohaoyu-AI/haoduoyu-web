import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare} from 'miniflare';
import {audioStoreFor} from '../src/recording-audio.mjs';

function arrayDb(rows) {
  const batches = [];
  const db = {
    batches,
    prepare(sql) {
      const stmt = {
        sql, args: [],
        bind(...args) { stmt.args = args; return stmt; },
        async run() { return {meta:{changes:1}}; },
        async all() { return {results:rows}; },
        async first() { return null; },
      };
      return stmt;
    },
    async batch(statements) {
      batches.push(statements.map(stmt => ({sql:stmt.sql, args:stmt.args || []})));
      return statements.map(() => ({meta:{changes:1}}));
    },
  };
  return db;
}

test('real local D1 round-trips recording audio bytes', async t => {
  const runtime = JSON.parse(await readFile(new URL('../runtime.json', import.meta.url), 'utf8'));
  const mf = new Miniflare({
    modules: true, cf: false,
    script: 'export default { fetch(){ return new Response("ok"); } }',
    compatibilityDate: runtime.compatibility_date,
    compatibilityFlags: runtime.compatibility_flags,
    d1Databases: ['RECORDING_AUDIO'], d1Persist: false,
    outboundService: () => new Response(null, {status:502}),
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('RECORDING_AUDIO');
  const store = audioStoreFor({RECORDING_AUDIO: db});
  const payload = Uint8Array.from({length: 3000}, (_, i) => i % 251);
  assert.equal(await store.put('rec:1', payload), payload.byteLength);
  const got = await store.get('rec:1');
  assert.ok(got instanceof Uint8Array);
  assert.equal(got.byteLength, payload.byteLength);
  assert.deepEqual(got, payload);
  const raw = await db.prepare('SELECT bytes FROM recording_audio WHERE audio_key=?').bind('rec:1').all();
  assert.ok(raw.results.length >= 1);
  assert.ok(raw.results[0].bytes != null);
});

test('a plain number array or ArrayBuffer from D1 is read as those bytes', async () => {
  const numbers = audioStoreFor({RECORDING_AUDIO: arrayDb([{bytes:[1, 2, 3, 255]}])});
  assert.deepEqual(await numbers.get('rec:1'), Uint8Array.from([1, 2, 3, 255]));
  const buffer = new Uint8Array([4, 5, 6]).buffer;
  const views = audioStoreFor({RECORDING_AUDIO: arrayDb([{bytes: buffer}])});
  assert.deepEqual(await views.get('rec:2'), Uint8Array.from([4, 5, 6]));
});

test('put deletes and inserts the audio in one batch', async () => {
  const db = arrayDb([]);
  const store = audioStoreFor({RECORDING_AUDIO: db});
  assert.equal(await store.put('rec:9', Uint8Array.from([9, 8, 7])), 3);
  const writes = db.batches.filter(batch => batch.some(stmt => stmt.sql.startsWith('DELETE FROM recording_audio')));
  assert.equal(writes.length, 1);
  assert.match(writes[0][0].sql, /^DELETE FROM recording_audio/);
  assert.equal(writes[0].length, 2);
  assert.match(writes[0][1].sql, /^INSERT INTO recording_audio/);
});
