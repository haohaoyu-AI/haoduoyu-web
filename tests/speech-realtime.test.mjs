import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { csrfFor, digest } from '../src/security.mjs';
import { realtimeTranscriptionSession, REALTIME_TRANSCRIBE_PROMPT } from '../src/speech-realtime.mjs';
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

const SECRET = 'ek_synthetic_' + 'y'.repeat(20);
const SECRETS_URL = 'https://api.openai.com/v1/realtime/client_secrets';
const CALLS_URL = 'https://api.openai.com/v1/realtime/calls';

test('speech realtime: session is transcription-only, Chinese, 4o mini transcribes pauses by default', () => {
  const session = realtimeTranscriptionSession({});
  assert.equal(session.type, 'transcription');
  assert.deepEqual(session.audio.input.transcription,
    { model: 'gpt-4o-mini-transcribe', language: 'zh', prompt: REALTIME_TRANSCRIBE_PROMPT });
  assert.deepEqual(session.audio.input.turn_detection, { type: 'server_vad' });
  const live = realtimeTranscriptionSession({ OPENAI_REALTIME_TRANSCRIBE_MODEL: 'gpt-live-transcribe' });
  assert.deepEqual(live.audio.input.transcription, { model: 'gpt-live-transcribe', languages: ['zh-cn'] });
  assert.equal(live.audio.input.turn_detection, null);
  assert.equal(realtimeTranscriptionSession({ OPENAI_REALTIME_TRANSCRIBE_MODEL: 'bad model!' }).audio.input.transcription.model, 'gpt-4o-mini-transcribe');
  // The documented minimum used for one retry: model only.
  assert.deepEqual(realtimeTranscriptionSession({}, { minimal: true }),
    { type: 'transcription', audio: { input: { transcription: { model: 'gpt-4o-mini-transcribe' } } } });
});

function realtimeEnv(t, upstream) {
  const { db, owner, sessionToken, csrfToken } = createDb(t);
  const origin = 'http://localhost';
  const calls = [];
  const env = { DB: db, SITE_ORIGIN: origin, OPENAI_API_KEY: KEY, PUBLIC_BUSINESS_MODE: '1', PUBLIC_BUSINESS_USER_ID: 'owner',
    DAILY_NOTES_OWNER_ID: owner, SPEECH_FETCH: async (url, init) => { calls.push({ url, init }); return upstream(url, init, calls.length); } };
  const post = (headers, body = OFFER, extra = {}) => worker.fetch(new Request(origin + '/api/v1/speech/realtime', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/sdp', ...headers }, body }), { ...env, ...extra });
  return { calls, post, sessionToken, csrfToken };
}

const twoStep = (url) => url === SECRETS_URL
  ? Response.json({ value: SECRET, expires_at: 1767225600, session: { type: 'transcription' } })
  : new Response(ANSWER, { status: 201, headers: { 'Content-Type': 'application/sdp' } });

test('speech realtime: captions ask for simplified Chinese, in simplified characters, without changing the retry minimum', () => {
  // 2026-12-09: language 'zh' alone gave traditional characters (天氣, 一個小時) in 7 of 24 caption pieces on production.
  assert.match(REALTIME_TRANSCRIBE_PROMPT, /简体中文/);
  assert.match(REALTIME_TRANSCRIBE_PROMPT, /简体字/);
  assert.doesNotMatch(REALTIME_TRANSCRIBE_PROMPT, /[體門個時會說話這們還開關後鐘園問麼樣經沒別氣]/, 'written in simplified characters itself');
  assert.ok(REALTIME_TRANSCRIBE_PROMPT.length <= 80, 'short enough not to crowd out the audio context');
  assert.equal(realtimeTranscriptionSession({}).audio.input.transcription.language, 'zh', 'ISO-639-1 code kept as before');
  // gpt-live-transcribe keeps its own zh-cn languages list; the one retry stays at the documented minimum (model only).
  assert.equal('prompt' in realtimeTranscriptionSession({ OPENAI_REALTIME_TRANSCRIBE_MODEL: 'gpt-live-transcribe' }).audio.input.transcription, false);
  assert.equal('prompt' in realtimeTranscriptionSession({}, { minimal: true }).audio.input.transcription, false);
});

test('speech realtime: creates a transcription key, then connects the offer with it; checks access like transcribe', async t => {
  const { calls, post, sessionToken, csrfToken } = realtimeEnv(t, twoStep);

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
  assert.equal(ok.headers.get('x-haoduoyu-speech-session'), 'full');
  // 网站这边各段花了多少毫秒，只有数字，给手机上的计时记录用。
  assert.match(ok.headers.get('x-haoduoyu-speech-timing'), /^auth;dur=\d+, keys;dur=\d+, secret;dur=\d+, call;dur=\d+$/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, SECRETS_URL);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), { session: realtimeTranscriptionSession({}) });
  assert.equal(JSON.parse(calls[0].init.body).session.audio.input.transcription.prompt, REALTIME_TRANSCRIBE_PROMPT,
    'the simplified-Chinese prompt reaches OpenAI with the session');
  assert.equal(calls[1].url, CALLS_URL);
  // The server key never goes to the call step; only the short-lived transcription key does.
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(calls[1].init.headers['Content-Type'], 'application/sdp');
  assert.equal(calls[1].init.body, OFFER);
  for (const call of calls) assert.equal(call.init.redirect, 'manual');

  const publicOk = await post({ 'X-Public-Business': '1' });
  assert.equal(publicOk.status, 201);
  assert.equal(calls.length, 4);
});

test('speech realtime: a rejected session description is retried once with the documented minimum', async t => {
  const rejected = { error: { type: 'invalid_request_error', code: 'invalid_value', param: 'session.audio.input.transcription.languages',
    message: 'Invalid value. Incorrect API key provided: sk-synth****xxxx' } };
  const { calls, post } = realtimeEnv(t, (url, init, n) => n === 1 ? Response.json(rejected, { status: 400 }) : twoStep(url));
  const ok = await post({ 'X-Public-Business': '1' });
  assert.equal(ok.status, 201);
  assert.equal(ok.headers.get('x-haoduoyu-speech-session'), 'minimal');
  assert.deepEqual(calls.map(c => c.url), [SECRETS_URL, SECRETS_URL, CALLS_URL]);
  assert.deepEqual(JSON.parse(calls[1].init.body), { session: realtimeTranscriptionSession({}, { minimal: true }) });
});

test('speech realtime: failures name the step and OpenAI status, with a sanitized excerpt', async t => {
  const rejected = { error: { type: 'invalid_request_error', code: 'invalid_value', param: 'session.audio.input.transcription.languages[0]',
    message: 'Incorrect API key provided: sk-synthetic-xxxx' } };
  const cases = [
    { name: 'key step rejected twice', respond: () => Response.json(rejected, { status: 400, headers: { 'x-request-id': 'req_abc123' } }),
      reason: 'S400', stage: 'secret', calls: 2,
      detail: { status: 400, body: '[redacted]', request_id: 'req_abc123', type: 'invalid_request_error', code: 'invalid_value',
        param: 'session.audio.input.transcription.languages[0]' } },
    { name: 'key step unauthorized is not retried', respond: () => new Response('nope', { status: 401 }),
      reason: 'S401', stage: 'secret', calls: 1, detail: { status: 401, body: 'nope' } },
    { name: 'key step unreachable', respond: () => { throw new TypeError('network'); }, reason: 'S0', stage: 'secret', calls: 1,
      detail: { status: 0 } },
    { name: 'key step without a key', respond: () => Response.json({ value: '' }), reason: 'S1', stage: 'secret', calls: 1,
      detail: { status: 200 } },
    { name: 'call step forbidden', respond: (url) => url === SECRETS_URL ? twoStep(url) :
      Response.json({ error: { type: 'invalid_request_error', code: 'unsupported_country_region_territory', message: 'x' } }, { status: 403 }),
      reason: 'C403', stage: 'call', calls: 2,
      detail: { status: 403, body: 'x', type: 'invalid_request_error', code: 'unsupported_country_region_territory' } },
    { name: 'call step answers without SDP', respond: (url) => url === SECRETS_URL ? twoStep(url) : new Response('<html>', { status: 200 }),
      reason: 'C1', stage: 'call', calls: 2, detail: { status: 200 } },
    { name: 'call step unreachable', respond: (url) => { if (url === SECRETS_URL) return twoStep(url); throw new TypeError('reset'); },
      reason: 'C0', stage: 'call', calls: 2, detail: { status: 0 } },
  ];
  for (const item of cases) {
    const { calls, post } = realtimeEnv(t, item.respond);
    const res = await post({ 'X-Public-Business': '1' });
    const text = await res.text();
    assert.equal(res.status, 502, item.name);
    assert.equal(res.headers.get('cache-control'), 'no-store', item.name);
    assert.doesNotMatch(text, /sk-synthetic|ek_synthetic|Incorrect|network|reset|<html>/, item.name);
    const { error } = JSON.parse(text);
    assert.equal(error.code, 'SPEECH_UPSTREAM_FAILED', item.name);
    assert.equal(error.message, '实时转写暂时连不上，请稍后再试', item.name);
    assert.equal(error.reason, item.reason, item.name);
    assert.equal(error.stage, item.stage, item.name);
    assert.deepEqual(error.upstream, item.detail, item.name);
    assert.ok(Number.isInteger(error.elapsed_ms) && error.elapsed_ms >= 0, item.name);
    assert.equal(calls.length, item.calls, item.name);
  }
});

test('speech realtime: error excerpt removes SDP and secrets before clipping', async t => {
  const message = ['Call failed.', 'Authorization: Bearer private', OFFER, SECRET, 'a=ice-pwd:privateIce',
    'echo privateIce', 'more '.repeat(120)].join('\n');
  const { post } = realtimeEnv(t, url => url === SECRETS_URL ? twoStep(url) :
    new Response(message, { status: 500, headers: { 'x-request-id': 'cf-abc:123' } }));
  const response = await post({ 'X-Public-Business': '1' }, OFFER + 'a=ice-pwd:privateIce\r\n');
  const { upstream } = (await response.json()).error;
  assert.equal(upstream.request_id, 'cf-abc:123');
  assert.equal(upstream.body.length, 500);
  assert.match(upstream.body, /^Call failed\. /);
  assert.doesNotMatch(upstream.body, /Bearer|private|ek_|v=0|127\.0\.0\.1/);
});
