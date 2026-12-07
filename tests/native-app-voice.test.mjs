import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { frontendSource } from './frontend-client.mjs';

async function voiceFixture(native) {
  const disk = new Map(), timers = new Map();
  const messages = [], uploads = [], saved = [], notices = [];
  let micRequests = 0, vibrations = 0;
  const window = new EventTarget();
  window.addEventListener('haoduoyu:native-record', event => messages.push(structuredClone(event.detail)));
  const context = vm.createContext({
    window, document: { addEventListener() {} }, location: { href: 'http://localhost/' },
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; }, crypto, Blob, atob, CustomEvent, DOMException, URLSearchParams, URL, clearInterval, clearTimeout,
    navigator: { mediaDevices: { getUserMedia: async () => { micRequests++; throw Error('fixture'); } } },
    fetch: async (url, init) => {
      uploads.push({ url, init });
      return Response.json({ data: { text: '合成测试' } });
    },
    disk, saved, notices, vibrate: () => vibrations++,
  });
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  window.HaoduoyuApp = native ? { version: '5.2.5', nativeRecord: true } : { version: '5.2.4' };
  run(`state.me = { id: 'owner', csrfToken: 'test' }; state.page = 'notes'; voicePaint = () => {};
    haptic = vibrate; toast = msg => notices.push(msg); loadFloatingNotes = newFloatingNote = sendFloatingNote = () => {};
    const originalPaintNativeUploads = paintNativeUploads; paintNativeUploads = () => {};
    saveRecordedNote = (id, text) => saved.push(text);
    nativeRecordStorage = async (method, value) => {
      if (method === 'list') return [...disk.values()].filter(row => row.owner === value);
      if (method === 'put') return disk.set(value.id, {...value});
      return disk[method](value);
    };`);
  const start = () => run('voiceStart({clientY: 250, pointerId: 1})');
  const signal = (event, data = {}) => window.__haoduoyuNativeRecord({ id: messages.at(-1).id, event, ...data });
  return { run, start, signal, disk, timers, messages, uploads, saved, notices, mic: () => micRequests, buzz: () => vibrations };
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
  await f.run('voiceSession.recordingAt -= 700; voiceFinish(false)');
  assert.deepEqual(f.messages[1], { type: 'native-record', id, action: 'stop' });
  await f.signal('finished', { base64: 'AQID', durationMs: 600000, reason: 'stop' });
  await f.signal('finished', { base64: 'AQID' });
  assert.deepEqual(f.saved, ['合成测试']);
  assert.equal(f.uploads.length, 1);
  assert.deepEqual(f.messages.at(-1), { type: 'native-record', id, action: 'ack' });
  assert.deepEqual(Object.keys(f.disk.get(id)).sort(), ['id', 'owner', 'saved']);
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

test('unanswered start releases the button after two seconds and cancels even a late start', async () => {
  const f = await voiceFixture(true);
  await f.start();
  f.timers.get(2000)();
  assert.equal(f.messages.at(-1).action, 'cancel');
  assert.match(f.notices.at(-1), /再按一次/);
  await f.signal('started');
  assert.equal(f.run('voiceSession'), null);
  await f.start();
  assert.equal(f.messages.at(-1).action, 'start');
});

test('release within 600 ms of started and Android short error both show a short recording hint', async () => {
  const f = await voiceFixture(true);
  await f.start();
  await f.signal('started');
  await f.run('voiceFinish(false)');
  assert.equal(f.messages.at(-1).action, 'cancel');
  assert.match(f.notices.at(-1), /说得太短/);
  await f.start();
  await f.signal('error', { code: 'short' });
  assert.match(f.notices.at(-1), /说得太短/);
  assert.equal(f.run('voiceSession'), null);
});

test('background delivery, failed upload and reload retain the audio until a confirmed note save', async () => {
  const f = await voiceFixture(true);
  await f.start();
  const { id } = f.messages[0];
  await f.signal('started');
  f.run('document.hidden = true');
  await f.signal('finished', { base64: 'AQID', reason: 'background' });
  assert.equal(f.uploads.length, 0);
  assert.equal(f.disk.get(id).blob.size, 3);
  f.run("recordings.clear(); document.hidden = false; const okFetch = fetch; fetch = async () => { throw Error('Failed to fetch'); }");
  await f.run('resumeNative()');
  assert.match(f.run('[...nativeFailures.values()][0]'), /检查网络/);
  assert.equal(f.messages.some(e => e.action === 'ack'), false);
  f.run("fetch = okFetch; const saveOK = saveRecordedNote; saveRecordedNote = () => { throw Error('保存失败'); }");
  await f.run('resumeNative()');
  assert.equal(f.messages.some(e => e.action === 'ack'), false);
  assert.equal(f.disk.get(id).text, '合成测试');
  f.run('recordings.clear(); saveRecordedNote = saveOK');
  await Promise.all([f.run('resumeNative()'), f.signal('finished', { base64: 'AQID' })]);
  assert.equal(f.messages.at(-1).action, 'ack');
  assert.deepEqual(f.saved, ['合成测试']);
  assert.equal(f.uploads.length, 1);
  assert.equal(f.disk.get(id).blob, undefined);
});

test('native progress covers handoff, duration threshold and a single retry action', async () => {
  const f = await voiceFixture(true);
  await f.start();
  await f.signal('started');
  await f.run('voiceSession.recordingAt -= 700; voiceFinish(false)');
  const { id } = f.messages.at(-1);
  assert.equal(f.run(`recordings.get('${id}').awaitingAudio`), true);
  const panel = f.run(`const voiceTestPanel = { children: [], append(el) { this.children.push(el); }, replaceChildren() { this.children = []; } };
    document.getElementById = () => voiceTestPanel; document.createElement = () => ({});
    originalPaintNativeUploads(); voiceTestPanel`);
  assert.equal(panel.hidden, false);
  assert.equal(panel.children[0].textContent, '正在保存录音…');
  await f.signal('error', { code: 'io' });
  f.run("originalPaintNativeUploads()");
  assert.equal(panel.hidden, true);
  for (const [ms, expected] of [[55000, '说完一两秒后出字'], [55001, '录音较长，转文字要稍等一会儿']]) {
    f.run(`recordings.set('clip', { id:'clip', owner:voiceOwner(), blob:new Blob(), duration:${ms} }); originalPaintNativeUploads()`);
    assert.equal(panel.children[0].textContent, expected);
  }
  f.run("nativeFailures.set('clip', '录音没传上去，请检查网络后重试。'); originalPaintNativeUploads()");
  assert.equal(panel.children.map(el => el.textContent).join('').split('没传上去').length, 2);
  assert.equal(panel.children[1].textContent, '点这里重试');
  assert.match(panel.children[1].className, /primary/);
});
