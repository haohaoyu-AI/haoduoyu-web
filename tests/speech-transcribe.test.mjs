import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createPublicKey, createVerify, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleSpeechTranscribe, clearSpeechTokenCache } from '../src/speech-transcribe.mjs';
import { csrfFor, digest } from '../src/security.mjs';
import { insertVoiceText, pickVoiceMimeType } from '../web/core/voice-input.mjs';
import { frontendSource } from './frontend-client.mjs';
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

function createRuntimeServiceAccount() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return {
    publicKeyPem: publicKey,
    serviceAccountJson: JSON.stringify({
      type: 'service_account',
      project_id: 'synthetic-stt-project',
      private_key_id: 'kid-' + randomBytes(4).toString('hex'),
      private_key: privateKey.replace(/\n/g, '\\n'),
      client_email: 'stt-test@synthetic-stt-project.iam.gserviceaccount.com',
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
  };
}

test('speech transcribe: public no-login mode is allowed same-origin; rejects API key, missing CSRF, cross-site, wrong method, query params', async t => {
  clearSpeechTokenCache();
  const { db, owner, sessionToken, csrfToken, apiKey } = createDb(t);
  const { serviceAccountJson } = createRuntimeServiceAccount();
  const origin = 'http://localhost';
  const env = { DB: db, SITE_ORIGIN: origin, GCP_SPEECH_SERVICE_ACCOUNT: serviceAccountJson, PUBLIC_BUSINESS_MODE: '1', PUBLIC_BUSINESS_USER_ID: 'owner', DAILY_NOTES_OWNER_ID: owner };

  const wrongMethod = await worker.fetch(new Request(origin + '/api/v1/speech/transcribe', {
    method: 'GET',
    headers: { Cookie: `matrix_session=${sessionToken}` },
  }), env);
  assert.equal(wrongMethod.status, 404);

  const withQuery = await worker.fetch(new Request(origin + '/api/v1/speech/transcribe?x=1', {
    method: 'POST',
    headers: { Origin: origin, Cookie: `matrix_session=${sessionToken}`, 'X-CSRF-Token': csrfToken, 'Content-Type': 'audio/webm' },
    body: new Uint8Array([1, 2, 3]),
  }), env);
  assert.equal(withQuery.status, 400);

  const guestRes = await worker.fetch(new Request(origin + '/api/v1/speech/transcribe', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'audio/webm' },
    body: new Uint8Array([1, 2, 3]),
  }), env);
  assert.equal(guestRes.status, 403);

  // No-login mode: same-origin request with the public header passes auth (415 proves it reached audio checks).
  const publicBusinessRes = await worker.fetch(new Request(origin + '/api/v1/speech/transcribe', {
    method: 'POST',
    headers: { Origin: origin, 'X-Public-Business': '1', 'Content-Type': 'text/plain' },
    body: 'x',
  }), env);
  assert.equal(publicBusinessRes.status, 415);

  const crossSite = await worker.fetch(new Request(origin + '/api/v1/speech/transcribe', {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'X-Public-Business': '1', 'Content-Type': 'audio/webm' },
    body: new Uint8Array([1, 2, 3]),
  }), env);
  assert.equal(crossSite.status, 403);

  const privateGuest = await worker.fetch(new Request(origin + '/api/v1/speech/transcribe', {
    method: 'POST',
    headers: { Origin: origin, 'X-Public-Business': '1', 'Content-Type': 'audio/webm' },
    body: new Uint8Array([1, 2, 3]),
  }), { ...env, PUBLIC_BUSINESS_MODE: '0' });
  assert.equal(privateGuest.status, 401);

  const keyRes = await worker.fetch(new Request(origin + '/api/v1/speech/transcribe', {
    method: 'POST',
    headers: { Origin: origin, Authorization: `Bearer ${apiKey}`, 'Content-Type': 'audio/webm' },
    body: new Uint8Array([1, 2, 3]),
  }), env);
  assert.equal(keyRes.status, 403);

  const noCsrf = await worker.fetch(new Request(origin + '/api/v1/speech/transcribe', {
    method: 'POST',
    headers: { Origin: origin, Cookie: `matrix_session=${sessionToken}`, 'Content-Type': 'audio/webm' },
    body: new Uint8Array([1, 2, 3]),
  }), env);
  assert.equal(noCsrf.status, 403);
});

test('speech transcribe validates configuration, audio MIME type, empty body, and 5MB cap', async t => {
  clearSpeechTokenCache();
  const { db, owner, sessionToken, csrfToken } = createDb(t);
  const { serviceAccountJson } = createRuntimeServiceAccount();
  const origin = 'http://localhost';
  const authHeaders = { Origin: origin, Cookie: `matrix_session=${sessionToken}`, 'X-CSRF-Token': csrfToken };

  await assert.rejects(
    handleSpeechTranscribe(db, new Request(origin + '/speech/transcribe', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'audio/webm' },
      body: new Uint8Array([1, 2, 3]),
    }), { DAILY_NOTES_OWNER_ID: owner }, origin),
    err => err.status === 503 && err.code === 'SPEECH_NOT_CONFIGURED'
  );

  const env = { DAILY_NOTES_OWNER_ID: owner, GCP_SPEECH_SERVICE_ACCOUNT: serviceAccountJson };
  await assert.rejects(
    handleSpeechTranscribe(db, new Request(origin + '/speech/transcribe', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: '{"a":1}',
    }), env, origin),
    err => err.status === 415 && err.code === 'UNSUPPORTED_AUDIO_TYPE'
  );

  await assert.rejects(
    handleSpeechTranscribe(db, new Request(origin + '/speech/transcribe', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'audio/webm;codecs=opus' },
      body: new Uint8Array(0),
    }), env, origin),
    err => err.status === 400 && err.code === 'EMPTY_AUDIO'
  );

  await assert.rejects(
    handleSpeechTranscribe(db, new Request(origin + '/speech/transcribe', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'audio/webm' },
      body: new Uint8Array(5 * 1024 * 1024 + 1),
    }), env, origin),
    err => err.status === 413 && err.code === 'AUDIO_TOO_LARGE'
  );
});

test('long mp4 accepts 12 MiB and rejects one byte more with a Chinese size hint', async t => {
  const { db, owner, sessionToken, csrfToken } = createDb(t);
  const origin = 'http://localhost';
  const env = { DAILY_NOTES_OWNER_ID: owner, OPENAI_API_KEY: 'synthetic-transcription-key',
    SPEECH_FETCH: async (_url, { body }) => {
      assert.equal(body.get('file').size, 12 * 1024 * 1024);
      return Response.json({ text: '长录音' });
    } };
  const request = size => new Request(origin + '/speech/transcribe', {
    method: 'POST', body: new Uint8Array(size), headers: {
      Origin: origin, Cookie: `matrix_session=${sessionToken}`, 'X-CSRF-Token': csrfToken,
      'Content-Type': 'audio/mp4', 'X-Audio-Duration-Ms': '600000',
    },
  });
  assert.equal((await handleSpeechTranscribe(db, request(12 * 1024 * 1024), env, origin)).status, 200);
  await assert.rejects(handleSpeechTranscribe(db, request(12 * 1024 * 1024 + 1), env, origin),
    err => err.status === 413 && err.message === '录音太大了，请分段录');
});

test('speech transcribe signs RS256 JWT, caches token across calls, and sends Chirp 3 V2 request', async t => {
  clearSpeechTokenCache();
  const { db, owner, sessionToken, csrfToken } = createDb(t);
  const { publicKeyPem, serviceAccountJson } = createRuntimeServiceAccount();
  const origin = 'http://localhost';
  const tokenCalls = [];
  const speechCalls = [];

  const env = {
    DAILY_NOTES_OWNER_ID: owner,
    GCP_SPEECH_SERVICE_ACCOUNT: serviceAccountJson,
    SPEECH_FETCH: async (url, init) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        const params = new URLSearchParams(init.body);
        const assertion = params.get('assertion');
        const parts = assertion.split('.');
        assert.equal(parts.length, 3);
        const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        assert.equal(header.alg, 'RS256');
        assert.equal(claims.iss, 'stt-test@synthetic-stt-project.iam.gserviceaccount.com');
        assert.equal(claims.scope, 'https://www.googleapis.com/auth/cloud-platform');
        const verifier = createVerify('RSA-SHA256');
        verifier.update(`${parts[0]}.${parts[1]}`);
        assert.equal(verifier.verify(createPublicKey(publicKeyPem), Buffer.from(parts[2], 'base64url')), true);
        tokenCalls.push(assertion);
        return Response.json({ access_token: 'synthetic-access-token', expires_in: 3600 });
      }
      speechCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return Response.json({
        results: [
          { alternatives: [{ transcript: '今天下午三点，' }] },
          { alternatives: [{ transcript: '记得整理碎碎念。' }] },
        ],
      });
    },
  };

  const audio = Buffer.from('fake-webm-opus-audio-bytes');
  const headers = {
    Origin: origin,
    Cookie: `matrix_session=${sessionToken}`,
    'X-CSRF-Token': csrfToken,
    'Content-Type': 'audio/webm;codecs=opus',
  };

  const res1 = await handleSpeechTranscribe(db, new Request(origin + '/speech/transcribe', { method: 'POST', headers, body: audio }), env, origin);
  assert.equal(res1.status, 200);
  const json1 = await res1.json();
  assert.deepEqual(json1.data, {
    text: '今天下午三点，记得整理碎碎念。',
    model: 'chirp_3',
    location: 'eu',
  });

  const res2 = await handleSpeechTranscribe(db, new Request(origin + '/speech/transcribe', { method: 'POST', headers: { ...headers, 'Content-Type': 'audio/mp4', 'X-Audio-Duration-Ms': '55000' }, body: audio }), env, origin);
  assert.equal(res2.status, 200);
  assert.equal(tokenCalls.length, 1, 'OAuth access token should be cached across consecutive requests');
  assert.equal(speechCalls.length, 2);
  assert.equal(
    speechCalls[0].url,
    'https://eu-speech.googleapis.com/v2/projects/synthetic-stt-project/locations/eu/recognizers/_:recognize'
  );
  assert.equal(speechCalls[0].headers.Authorization, 'Bearer synthetic-access-token');
  assert.deepEqual(speechCalls[0].body, {
    config: {
      autoDecodingConfig: {},
      model: 'chirp_3',
      languageCodes: ['cmn-Hans-CN'],
      features: { enableAutomaticPunctuation: true },
    },
    content: audio.toString('base64'),
  });
});

test('long and unknown-duration native m4a use file transcription with the existing key', async t => {
  const { db, owner, sessionToken, csrfToken } = createDb(t);
  const origin = 'http://localhost';
  const prompt = '中文语音速记，按原话顺序转写，保留应答、否定、自我纠正和数字，听不清标注。';
  let upstreamText = '长录音';
  const env = {
    DAILY_NOTES_OWNER_ID: owner, OPENAI_API_KEY: 'synthetic-transcription-key',
    SPEECH_FETCH: async (url, init) => {
      assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
      assert.equal(init.headers.Authorization, 'Bearer synthetic-transcription-key');
      assert.equal(init.body.get('prompt'), prompt);
      assert.equal(init.body.get('file').name, 'recording.m4a');
      assert.equal(await init.body.get('file').text(), 'synthetic audio');
      return Response.json({ text: upstreamText });
    },
  };
  const request = duration => new Request(origin + '/speech/transcribe', {
    method: 'POST', body: 'synthetic audio', headers: {
      Origin: origin, Cookie: `matrix_session=${sessionToken}`, 'X-CSRF-Token': csrfToken,
      'Content-Type': 'audio/mp4', 'X-Audio-Duration-Ms': duration,
    },
  });
  for (const duration of ['55001', '600000', 'unknown']) {
    const response = await handleSpeechTranscribe(db, request(duration), env, origin);
    assert.equal((await response.json()).data.text, '长录音');
  }
  upstreamText = prompt;
  const echo = await handleSpeechTranscribe(db, request('600000'), env, origin);
  assert.equal((await echo.json()).data.text, '');
  await assert.rejects(handleSpeechTranscribe(db, request('600000'), { ...env, OPENAI_API_KEY: '' }, origin),
    /长录音转文字尚未开通/);
});

// 2026-12-08: App 5.2.5–5.2.7 record through the page again (webm/opus from MediaRecorder). The page now reports the
// duration too, so a recording over 55 seconds reaches file transcription instead of Google's one-minute limit.
test('long App web recordings (webm/opus) use file transcription too; 55 s or less and old clients keep Google', async t => {
  clearSpeechTokenCache();
  const { db, owner, sessionToken, csrfToken } = createDb(t);
  const { serviceAccountJson } = createRuntimeServiceAccount();
  const origin = 'http://localhost';
  const openai = [], google = [];
  const env = {
    DAILY_NOTES_OWNER_ID: owner, OPENAI_API_KEY: 'synthetic-transcription-key', GCP_SPEECH_SERVICE_ACCOUNT: serviceAccountJson,
    SPEECH_FETCH: async (url, init) => {
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'synthetic-access-token', expires_in: 3600 });
      if (url.startsWith('https://eu-speech.googleapis.com/')) {
        google.push(JSON.parse(init.body).content);
        return Response.json({ results: [{ alternatives: [{ transcript: '短录音' }] }] });
      }
      assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
      assert.equal(init.headers.Authorization, 'Bearer synthetic-transcription-key');
      const file = init.body.get('file');
      openai.push({ name: file.name, type: file.type, model: init.body.get('model'), language: init.body.get('language'),
        bytes: await file.text() });
      return Response.json({ text: '两分钟的碎碎念' });
    },
  };
  const request = (type, duration) => new Request(origin + '/speech/transcribe', {
    method: 'POST', body: 'synthetic webm audio', headers: {
      Origin: origin, Cookie: `matrix_session=${sessionToken}`, 'X-CSRF-Token': csrfToken, 'Content-Type': type,
      ...(duration === undefined ? {} : { 'X-Audio-Duration-Ms': duration }),
    },
  });
  for (const [type, duration] of [['audio/webm;codecs=opus', '55001'], ['audio/webm', '120000'], ['audio/webm;codecs=opus', '600000']]) {
    const response = await handleSpeechTranscribe(db, request(type, duration), env, origin);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { text: '两分钟的碎碎念', model: 'gpt-4o-transcribe' });
  }
  assert.deepEqual(openai, Array(3).fill({ name: 'recording.webm', type: 'audio/webm', model: 'gpt-4o-transcribe', language: 'zh',
    bytes: 'synthetic webm audio' }));
  // Up to 55 seconds, and the small voice inputs that send no duration, stay with Google's recognizer.
  for (const duration of ['55000', '3000', undefined]) {
    const response = await handleSpeechTranscribe(db, request('audio/webm;codecs=opus', duration), env, origin);
    assert.equal((await response.json()).data.text, '短录音');
  }
  assert.equal(google.length, 3);
  assert.equal(openai.length, 3);
});

test('speech transcribe maps upstream errors and clears cached token on 403', async t => {
  clearSpeechTokenCache();
  const { db, owner, sessionToken, csrfToken } = createDb(t);
  const { serviceAccountJson } = createRuntimeServiceAccount();
  const origin = 'http://localhost';
  let statusToReturn = 403;
  let tokenCount = 0;

  const env = {
    DAILY_NOTES_OWNER_ID: owner,
    GCP_SPEECH_SERVICE_ACCOUNT: serviceAccountJson,
    SPEECH_FETCH: async url => {
      if (url === 'https://oauth2.googleapis.com/token') {
        tokenCount++;
        return Response.json({ access_token: 'tok-' + tokenCount, expires_in: 3600 });
      }
      return Response.json({ error: { code: statusToReturn, message: 'upstream' } }, { status: statusToReturn });
    },
  };
  const makeReq = () => new Request(origin + '/speech/transcribe', {
    method: 'POST',
    headers: { Origin: origin, Cookie: `matrix_session=${sessionToken}`, 'X-CSRF-Token': csrfToken, 'Content-Type': 'audio/mp4' },
    body: new Uint8Array([1, 2, 3, 4]),
  });

  await assert.rejects(handleSpeechTranscribe(db, makeReq(), env, origin), err => err.status === 502 && err.code === 'SPEECH_UPSTREAM_ERROR');
  statusToReturn = 429;
  await assert.rejects(handleSpeechTranscribe(db, makeReq(), env, origin), err => err.status === 502 && err.code === 'SPEECH_UPSTREAM_ERROR');
  assert.equal(tokenCount, 2, '403 upstream failure should evict cached token');
  statusToReturn = 400;
  await assert.rejects(handleSpeechTranscribe(db, makeReq(), env, origin), err => err.status === 400 && err.code === 'SPEECH_AUDIO_REJECTED');
});

test('worker Permissions-Policy allows microphone=(self); the small 待办/碎碎念 voice buttons are gone (App 大按钮代替)', async () => {
  const res = await worker.fetch(new Request('http://localhost/'), {});
  assert.equal(res.headers.get('Permissions-Policy'), 'camera=(), microphone=(self), geolocation=()');
  await res.text();

  const source = await frontendSource();
  const context = vm.createContext({
    AbortController, AbortSignal, DOMException, Headers, URL, URLSearchParams, Intl,
    document: { querySelector() { return null; }, querySelectorAll() { return []; }, addEventListener() {}, body: { style: {} } },
    window: { addEventListener() {}, setInterval() { return 0; }, clearInterval() {} },
    localStorage: { getItem() {}, setItem() {} },
    location: { href: 'http://localhost/', search: '' },
    setTimeout, clearTimeout, requestAnimationFrame() {},
  });
  new vm.Script(source).runInContext(context);
  // 2026-12-08 站长：手机 App 已有语音大按钮，待办和碎碎念里的小喇叭删掉。
  vm.runInContext(`state.me = { id: 'u1', username: 'owner', csrfToken: 't1' };`, context);
  assert.doesNotMatch(vm.runInContext('renderTodos()', context), /data-action="voice-toggle"/);
  vm.runInContext(`state.me = { id: 'public-business', username: '公开编辑', publicBusiness: true };`, context);
  assert.doesNotMatch(vm.runInContext('renderTodos()', context), /data-action="voice-toggle"/);
  assert.doesNotMatch(vm.runInContext('entryControlsMarkup()', context), /data-action="voice-toggle"/);
});

test('insertVoiceText handles cursor, ASCII spacing, todo trailing period, maxlength, and pickVoiceMimeType order', () => {
  assert.deepEqual(insertVoiceText('', '今天去超市。', { isTodo: true }), {
    value: '今天去超市',
    cursor: 5,
    empty: false,
  });
  assert.deepEqual(insertVoiceText('买牛奶', '和鸡蛋。', { isTodo: true }), {
    value: '买牛奶和鸡蛋',
    cursor: 6,
    empty: false,
  });
  assert.deepEqual(insertVoiceText('第一句。', '第二句。', { isTodo: false }), {
    value: '第一句。第二句。',
    cursor: 8,
    empty: false,
  });
  assert.deepEqual(insertVoiceText('hello', 'world', { selectionStart: 5, selectionEnd: 5 }), {
    value: 'hello world',
    cursor: 11,
    empty: false,
  });
  assert.deepEqual(insertVoiceText('abcd', '123456', { isTodo: true, maxLength: 7 }), {
    value: 'abcd 12',
    cursor: 7,
    empty: false,
  });
  assert.deepEqual(insertVoiceText('原文', '   ', { isTodo: true }), {
    value: '原文',
    cursor: 2,
    empty: true,
  });
  const mime = pickVoiceMimeType({ isTypeSupported: t => t === 'audio/mp4' || t === 'audio/ogg;codecs=opus' });
  assert.equal(mime, 'audio/mp4');
});

test('网站回退后，旧窗口的聊天语音不能进入普通转写', async t => {
  const { db, owner, sessionToken, csrfToken } = createDb(t);
  const origin = 'http://localhost';
  let requests = 0;
  const env = { DB: db, SITE_ORIGIN: origin, DAILY_NOTES_OWNER_ID: owner,
    GCP_SPEECH_SERVICE_ACCOUNT: createRuntimeServiceAccount().serviceAccountJson,
    SPEECH_FETCH: async () => { requests++; return new Response('{}', {status: 500}); } };
  const result = await worker.fetch(new Request(origin + '/api/v1/speech/transcribe', {
    method: 'POST', body: new Uint8Array(4000),
    headers: { Origin: origin, Cookie: 'matrix_session=' + sessionToken, 'X-CSRF-Token': csrfToken,
      'X-Public-Business': '1', 'Content-Type': 'audio/webm', 'X-Audio-Duration-Ms': '2000', 'X-Buddy-Chat': '1' },
  }), env);
  assert.equal(requests, 0);
  assert.equal(result.status, 403);
  assert.equal((await result.json()).error.code, 'CHAT_DEVICE');
});
