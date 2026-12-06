import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { csrfFor, digest } from '../src/security.mjs';
import { realtimeTranscriptionSession } from '../src/speech-realtime.mjs';
import worker from '../dist/server/index.js';

function createDb(t) {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON');
  t.after(() => sql.close());
  for (const name of readdirSync(new URL('../drizzle/', import.meta.url)).filter(n => n.endsWith('.sql')).sort()) {
    for (const stmt of readFileSync(new URL('../drizzle/' + name, import.meta.url), 'utf8')
      .split('--> statement-breakpoint')
      .map(s => s.trim())
      .filter(Boolean)) {
      sql.exec(stmt);
    }
  }
  const db = {
    prepare(text) {
      let values = [];
      return {
        bind(...v) { values = v; return this; },
        async first() { return sql.prepare(text).get(...values) || null; },
        async all() { return { results: sql.prepare(text).all(...values) }; },
        async run() { return { meta: { changes: Number(sql.prepare(text).run(...values).changes) } }; },
      };
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const out = [];
        for (const s of statements) out.push(await s.run());
        sql.exec('COMMIT');
        return out;
      } catch (e) {
        sql.exec('ROLLBACK');
        throw e;
      }
    },
  };
  const owner = randomUUID();
  const stamp = new Date().toISOString();
  sql.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(owner, 'synthetic', 'hash', stamp);
  const sessionToken = randomBytes(32).toString('hex');
  sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
    .run(digest(sessionToken), owner, new Date(Date.now() + 86400000).toISOString());
  const apiKey = 'hdy_' + randomBytes(32).toString('hex');
  sql.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .run(randomUUID(), 'synthetic-key', digest(apiKey), '["toutiao-haoduoyu"]', '["read","write"]', stamp);
  sql.exec('INSERT INTO matrix_control(id,revision,initialized) VALUES(1,1,1)');
  return { db, owner, sessionToken, csrfToken: csrfFor(sessionToken), apiKey };
}


const OFFER = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';
const ANSWER = 'v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';
const KEY = 'sk-synthetic-' + 'x'.repeat(30);

test('speech realtime: session is transcription-only, Chinese, gpt-live-transcribe by default', () => {
  const session = realtimeTranscriptionSession({});
  assert.equal(session.type, 'transcription');
  assert.deepEqual(session.audio.input.transcription, { model: 'gpt-live-transcribe', languages: ['zh'] });
  assert.equal(session.audio.input.turn_detection, undefined);
  assert.equal(realtimeTranscriptionSession({ OPENAI_REALTIME_TRANSCRIBE_MODEL: 'bad model!' }).audio.input.transcription.model, 'gpt-live-transcribe');
});

test('speech realtime: forwards the SDP offer with the server key and returns the answer; checks access like transcribe', async t => {
  const { db, owner, sessionToken, csrfToken } = createDb(t);
  const origin = 'http://localhost';
  const calls = [];
  const env = { DB: db, SITE_ORIGIN: origin, OPENAI_API_KEY: KEY, PUBLIC_BUSINESS_MODE: '1', PUBLIC_BUSINESS_USER_ID: 'owner',
    DAILY_NOTES_OWNER_ID: owner, SPEECH_FETCH: async (url, init) => { calls.push({ url, init }); return new Response(ANSWER, { status: 201 }); } };
  const post = (headers, body = OFFER, extra = {}) => worker.fetch(new Request(origin + '/api/v1/speech/realtime', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/sdp', ...headers }, body }), { ...env, ...extra });

  assert.equal((await post({})).status, 403);
  assert.equal((await post({ Origin: 'https://evil.example', 'X-Public-Business': '1' })).status, 403);
  assert.equal((await post({ 'X-Public-Business': '1', 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post({ 'X-Public-Business': '1' }, 'not sdp')).status, 400);
  assert.equal((await post({ 'X-Public-Business': '1' }, OFFER, { OPENAI_API_KEY: '' })).status, 503);
  assert.equal(calls.length, 0);

  const ok = await post({ Cookie: `matrix_session=${sessionToken}`, 'X-CSRF-Token': csrfToken });
  assert.equal(ok.status, 201);
  assert.equal(await ok.text(), ANSWER);
  assert.equal(ok.headers.get('content-type'), 'application/sdp');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/realtime/calls');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].init.body.get('sdp'), OFFER);
  assert.equal(JSON.parse(calls[0].init.body.get('session')).type, 'transcription');

  const failing = await post({ 'X-Public-Business': '1' }, OFFER, { SPEECH_FETCH: async () => new Response('no', { status: 401 }) });
  assert.equal(failing.status, 502);
  assert.doesNotMatch(await failing.text(), /sk-synthetic/);
});
