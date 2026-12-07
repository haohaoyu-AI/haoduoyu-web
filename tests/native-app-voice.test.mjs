import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { frontendSource } from './frontend-client.mjs';

async function voiceFixture(native) {
  const messages = [], uploads = [], saved = [], notices = [];
  let micRequests = 0, vibrations = 0;
  const window = new EventTarget();
  window.addEventListener('haoduoyu:native-record', event => messages.push(structuredClone(event.detail)));
  const context = vm.createContext({
    window, document: { addEventListener() {} }, location: { href: 'http://localhost/' },
    setTimeout() {}, crypto, Blob, atob, CustomEvent, DOMException, URLSearchParams, URL, clearInterval, clearTimeout,
    navigator: { mediaDevices: { getUserMedia: async () => { micRequests++; throw Error('fixture'); } } },
    fetch: async (url, init) => {
      uploads.push({ url, init });
      return Response.json({ data: { text: '合成测试' } });
    },
    saved, notices, vibrate: () => vibrations++,
  });
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  window.HaoduoyuApp = native ? { version: '5.2.5', nativeRecord: true } : { version: '5.2.4' };
  run(`state.me = { csrfToken: 'test' }; state.page = 'notes'; voicePaint = () => {};
    haptic = vibrate; toast = msg => notices.push(msg); loadFloatingNotes = newFloatingNote = sendFloatingNote = () => {};
    editFloatingNote = text => saved.push(text);`);
  const start = () => run('voiceStart({clientY: 250, pointerId: 1})');
  const signal = (event, data = {}) => window.__haoduoyuNativeRecord({ id: messages.at(-1).id, event, ...data });
  return { run, start, signal, messages, uploads, saved, notices, mic: () => micRequests, buzz: () => vibrations };
}

test('native recording starts on callback and uploads the finished m4a once with session auth', async () => {
  const f = await voiceFixture(true);
  await f.start();
  const { id } = f.messages[0];
  assert.deepEqual(f.messages, [{ type: 'native-record', id, action: 'start', maxMs: 600000 }]);
  assert.equal(f.mic(), 0);
  assert.equal(f.buzz(), 0);
  await f.signal('started', { id: 'old-session' });
  assert.equal(f.buzz(), 0);
  await f.signal('started');
  assert.equal(f.buzz(), 1);
  await f.run('voiceFinish(false)');
  assert.deepEqual(f.messages[1], { type: 'native-record', id, action: 'stop' });
  await f.signal('finished', { base64: 'AQID', durationMs: 600000, reason: 'stop' });
  await f.signal('finished', { base64: 'AQID' });
  assert.deepEqual(f.saved, ['合成测试']);
  assert.equal(f.uploads.length, 1);
  const { url, init } = f.uploads[0];
  assert.equal(url, '/api/v1/speech/transcribe');
  assert.equal(init.headers['X-CSRF-Token'], 'test');
  assert.equal(init.headers['X-Audio-Duration-Ms'], '600000');
  assert.equal(init.credentials, 'same-origin');
  assert.equal(init.body.type, 'audio/mp4');
  assert.deepEqual([...new Uint8Array(await init.body.arrayBuffer())], [1, 2, 3]);
});

test('native cancel and permission errors release the button, including while preparing', async () => {
  const f = await voiceFixture(true);
  await f.start();
  await f.run('voiceFinish(true)');
  assert.deepEqual(f.messages[1], { type: 'native-record', id: f.messages[0].id, action: 'cancel' });
  await f.signal('canceled');
  assert.equal(f.run('voiceSession'), null);
  await f.start();
  await f.signal('error', { code: 'permission' });
  assert.match(f.notices.at(-1), /允许.*麦克风/);
  assert.equal(f.run('voiceSession'), null);
  assert.equal(f.uploads.length, 0);
});

test('old App requests the browser microphone without sending native messages', async () => {
  const f = await voiceFixture(false);
  await f.start();
  assert.equal(f.mic(), 1);
  assert.deepEqual(f.messages, []);
});
