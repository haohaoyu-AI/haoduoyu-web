import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { frontendSource } from './frontend-client.mjs';

// The App's own recorder is switched off on the website (NATIVE_RECORDING_ENABLED, 2026-12-08). These tests keep the
// dormant native path working for the day it is switched back on: nativeSwitch stands in for that switch.
async function voiceFixture(native, {nativeSwitch = true} = {}) {
  const disk = new Map(), timers = new Map();
  const messages = [], uploads = [], saved = [], notices = [], infos = [];
  let micRequests = 0, vibrations = 0;
  const window = new EventTarget();
  window.addEventListener('haoduoyu:native-record', event => messages.push(structuredClone(event.detail)));
  const context = vm.createContext({
    window, document: { addEventListener() {}, querySelector() { return null; } }, location: { href: 'http://localhost/' },
    setTimeout(fn, ms) { timers.set(ms, fn); return {fn, ms}; },
    clearTimeout(timer) { if (timer && timers.get(timer.ms) === timer.fn) timers.delete(timer.ms); }, crypto, Blob, atob, CustomEvent, DOMException, URLSearchParams, URL, clearInterval,
    navigator: { mediaDevices: { getUserMedia: async () => { micRequests++; throw Error('fixture'); } } },
    fetch: async (url, init) => {
      uploads.push({ url, init });
      return Response.json({ data: { text: '合成测试' } });
    },
    EventTarget, Event, queueMicrotask, AbortController, disk, saved, notices, vibrate: () => vibrations++,
    Response, console: { info: (...parts) => infos.push(parts.join(' ')), log() {}, warn() {}, error() {} },
  });
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  window.HaoduoyuApp = native === 'stream' ? { version: '5.2.6', nativeRecord: true, nativeRecordStream: true } : native ? { version: '5.2.5', nativeRecord: true } : { version: '5.2.4' };
  if (nativeSwitch) run('hasNativeRecording = nativeBridge;');
  run(`state.me = { id: 'owner', csrfToken: 'test' }; state.page = 'notes'; const originalVoicePaint = voicePaint; voicePaint = () => {};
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
  return { run, start, signal, disk, timers, messages, uploads, saved, notices, infos, mic: () => micRequests, buzz: () => vibrations };
}

test('native recording starts on callback and uploads the finished m4a once with session auth', async () => {
  const f = await voiceFixture(true);
  await f.start();
  const { id } = f.messages[0];
  assert.deepEqual(f.messages, [{ type: 'native-record', id, action: 'start', textOnly:true, maxMs: 600000 }]);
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
  await f.run('resumeNative().then(() => processNative([...recordings.keys()][0]))');
  assert.match(f.run('[...nativeFailures.values()][0]'), /检查网络/);
  assert.equal(f.messages.some(e => e.action === 'ack'), false);
  f.run("fetch = okFetch; const saveOK = saveRecordedNote; saveRecordedNote = () => { throw Error('保存失败'); }");
  await f.run('resumeNative().then(() => processNative([...recordings.keys()][0]))');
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
  const panel = f.run(`const voiceTestPanel = { children: [], append(...els) { this.children.push(...els); }, replaceChildren() { this.children = []; } };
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
  assert.equal(panel.children[2].textContent, '关闭');
  assert.match(panel.children[2].className, /app-voice-dismiss/);
});

async function streamFixture({rejectOffer = false, suspended = false, holdAttach = false, liveReply = null, signalStarted = true} = {}) {
  const f = await voiceFixture('stream');
  f.run(`let processor, channel, remoteTrack, contextsClosed = 0, fileFetch = fetch;
    const liveRequests = [];
    let testContext, resumeCalls = 0, attachNow;
    globalThis.AudioContext = class {
      constructor(options) {
        if (options.sampleRate !== 16000) throw Error('bad rate');
        testContext = this;
        this.state = ${suspended} ? 'suspended' : 'running';
        if (${holdAttach}) this.audioWorklet = { addModule: () => new Promise(resolve => { attachNow = resolve; }) };
      }
      async resume() { resumeCalls++; }
      changeState(state) { this.state = state; this.onstatechange?.(); }
      createMediaStreamDestination() {
        const track = {stop() {}};
        return {stream: {getAudioTracks: () => [track], getTracks: () => [track]}};
      }
      createScriptProcessor() { return processor = { connect() {}, disconnect() {} }; }
      async close() { contextsClosed++; }
    };
    globalThis.RTCPeerConnection = class extends EventTarget {
      addTrack(track) { remoteTrack = track; }
      createDataChannel() {
        channel = new EventTarget();
        channel.readyState = 'open'; channel.close = () => { channel.readyState = 'closed'; };
        channel.send = raw => {
          if (JSON.parse(raw).type !== 'input_audio_buffer.commit') return;
          // As OpenAI does: the commit is answered with input_audio_buffer.committed, then the item's transcript.
          emitServer({type:'input_audio_buffer.committed', item_id:'turn-1'});
          emitCaption('completed', {transcript:'最终文字'});
        };
        return channel;
      }
      async createOffer() { return {sdp:'test sdp'}; }
      async setLocalDescription() {} async setRemoteDescription() {} close() {}
    };
    function emitServer(fields) {
      const e = new Event('message');
      e.data = JSON.stringify(fields);
      channel.dispatchEvent(e);
    }
    function emitCaption(suffix, fields) {
      emitServer({type:'conversation.item.input_audio_transcription.'+suffix,item_id:'turn-1',...fields});
    }
    fetch = async (url, init) => {
      if (url !== '/api/v1/speech/realtime') return fileFetch(url, init);
      liveRequests.push(url);
      const reply = ${JSON.stringify(liveReply)};
      if (reply) return {ok:false, status:reply.status, headers:{get: () => null}, json: async () => reply.body};
      return {ok:true, headers:{get: name => name === 'X-Haoduoyu-Speech-Session' ? 'full' : null}, text: async () => 'answer'};
    };
    const timerStub = setTimeout;
    setTimeout = (fn, ms) => ms === 150 ? queueMicrotask(fn) : timerStub(fn, ms);`);
  if (rejectOffer) f.run("fetch = (url, init) => url.endsWith('/realtime') ? Promise.reject(Error('offline')) : fileFetch(url, init)");
  await f.start();
  await new Promise(resolve => setImmediate(resolve));
  if (signalStarted) await f.signal('started');
  await new Promise(resolve => setImmediate(resolve));
  return f;
}

function paintBox(f) {
  // Copied out of the vm realm so deepStrictEqual compares plain values.
  return {...f.run(`{
    const nodes = {}, box = {classList:{toggle() {}}, querySelector(name) {return nodes[name] ??= {};}};
    voiceOverlay = () => box; document.getElementById = () => null;
    originalVoicePaint();
    ({state: nodes['.app-voice-state'].textContent, text: nodes['.app-voice-text'].textContent,
      hintHidden: nodes['.app-voice-hint'].hidden});
  }`)};
}

test('5.2.6 streams native PCM through the live peer, displays deltas and saves a complete final once', async () => {
  const f = await streamFixture();
  assert.equal(f.messages[0].stream, true);
  assert.equal(f.mic(), 0);
  assert.equal(f.run('liveRequests.length'), 1);
  assert.ok(f.run('remoteTrack'));
  const bytes = Buffer.alloc(32000);
  bytes.writeInt16LE(-32768, 0); bytes.writeInt16LE(16384, 2);
  for (let seq = 0; seq < 10; seq++) {
    await f.signal('chunk', {seq, sampleRate:16000, pcm16:bytes.subarray(seq*3200, (seq+1)*3200).toString('base64')});
  }
  const samples = f.run('const audioOut = new Float32Array(16000); processor.onaudioprocess({outputBuffer:{getChannelData:()=>audioOut}}); audioOut');
  assert.deepEqual([...samples.slice(0, 2)], [-1, 0.5]);
  assert.equal(f.run("emitCaption('delta',{delta:'边说边出字'}); voiceSession.text()"), '边说边出字');
  await f.run('voiceSession.recordingAt -= 1000; voiceFinish(false)');
  await f.signal('finished', {base64:'AQID', durationMs:1000, totalSamples:16000, chunks:10});
  assert.deepEqual(f.saved, ['最终文字']);
  assert.equal(f.uploads.length, 0);
  assert.equal(f.messages.at(-1).action, 'ack');
  assert.equal(f.run('contextsClosed'), 1);
});

test('native live disconnection or a missing PCM chunk keeps the full m4a for transcription', async () => {
  for (const failure of ['disconnect','gap']) {
    const f = await streamFixture();
    f.run("emitCaption('delta',{delta:'只收到开头'})");
    if (failure === 'disconnect') f.run("channel.dispatchEvent(new Event('close'))");
    else await f.signal('chunk', {seq:1,sampleRate:16000,pcm16:'AAA='});
    assert.equal(f.run('voiceSession.failedLive'), true);
    await f.signal('finished', {base64:'AQID', durationMs:600000, reason:'max'});
    assert.deepEqual(f.saved, ['合成测试']);
    assert.equal(f.uploads[0].init.headers['X-Audio-Duration-Ms'], '600000');
    assert.equal(f.messages.at(-1).action, 'ack');
  }
});

test('a rejected realtime offer leaves native recording running and saves through the file endpoint', async () => {
  const f = await streamFixture({rejectOffer:true});
  assert.equal(f.run('voiceSession.failedLive && !!voiceSession.recordingAt'), true);
  assert.equal(f.mic(), 0);
  await f.signal('finished', {base64:'AQID', durationMs:4200});
  assert.deepEqual(f.saved, ['合成测试']);
  assert.equal(f.uploads[0].url, '/api/v1/speech/transcribe');
  assert.equal(f.messages.at(-1).action, 'ack');
});

function stateLabel(f) {
  return f.run(`{
    const nodes = {}, box = {classList:{toggle() {}}, querySelector(name) {return nodes[name] ??= {};}};
    voiceOverlay = () => box; document.getElementById = () => null;
    originalVoicePaint(); nodes['.app-voice-state'].textContent;
  }`);
}

test('suspended Web Audio never shows listening and falls back after one second without canceling capture', async () => {
  const f = await streamFixture({suspended:true});
  assert.equal(f.run('resumeCalls'), 1);
  assert.equal(f.run('voiceSession.connected'), true);
  assert.equal(stateLabel(f), '请说话，松手保存 · 上滑取消');
  f.timers.get(1000)();
  assert.equal(stateLabel(f), '字幕没连上（A2），松手保存并转成文字');
  f.run("testContext.changeState('running')");
  assert.equal(f.run('voiceSession.live'), false);
  // Android keeps the whole recording and only stops its caption microphone.
  assert.deepEqual(f.messages.map(m => m.action), ['start', 'stream-off']);
  await f.signal('finished', {base64:'AQID', durationMs:1000});
  assert.deepEqual(f.saved, ['合成测试']);
  assert.equal(f.messages.at(-1).action, 'ack');
});

test('the live offer starts while the worklet loads and listening waits for both audio and peer', async () => {
  const f = await streamFixture({suspended:true, holdAttach:true});
  assert.equal(f.run('liveRequests.length'), 1);
  assert.equal(stateLabel(f), '请说话，松手保存 · 上滑取消');
  f.run("testContext.changeState('running')");
  assert.equal(f.timers.has(1000), false);
  assert.equal(stateLabel(f), '请说话，松手保存 · 上滑取消');
  f.run('attachNow()');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stateLabel(f), '正在听，松手保存 · 上滑取消');
  f.run("testContext.changeState('suspended')");
  assert.equal(stateLabel(f), '字幕没连上（A5），松手保存并转成文字');
  await f.run('voiceFinish(true)');
});

async function nativeBlocks(f, count) {
  const pcm16 = Buffer.alloc(3200).toString('base64');
  for (let seq = 0; seq < count; seq++) await f.signal('chunk', {seq, sampleRate:16000, pcm16});
}

test('more than 1.5 seconds of queued audio releases realtime on button-up and uses the full file', async () => {
  const f = await streamFixture();
  await nativeBlocks(f, 16);
  await f.run('voiceSession.recordingAt -= 1600; voiceFinish(false)');
  assert.equal(f.run('contextsClosed'), 1);
  await f.signal('finished', {base64:'AQID', durationMs:1600, totalSamples:25600, chunks:16});
  assert.deepEqual(f.saved, ['合成测试']);
  assert.equal(f.messages.at(-1).action, 'ack');
});

test('small backlog uses its own estimated drain time plus a render margin', async () => {
  const f = await streamFixture();
  await nativeBlocks(f, 2);
  const finishing = f.signal('finished', {base64:'AQID', totalSamples:3200, chunks:2});
  assert.ok(f.timers.has(300));
  f.timers.get(300)();
  await finishing;
  assert.deepEqual(f.saved, ['合成测试']);
});

test('interrupted flag or a single missing sample or block rejects the live transcript', async () => {
  for (const fields of [{totalSamples:16001}, {chunks:11}, {streamInterrupted:true}]) {
    const f = await streamFixture();
    await nativeBlocks(f, 10);
    f.run("processor.onaudioprocess({outputBuffer:{getChannelData:()=>new Float32Array(16000)}}); emitCaption('delta',{delta:'开头'})");
    await f.signal('finished', {base64:'AQID', durationMs:1000, totalSamples:16000, chunks:10, ...fields});
    assert.deepEqual(f.saved, ['合成测试']);
    assert.equal(f.uploads.length, 1);
    assert.equal(f.messages.at(-1).action, 'ack');
  }
});

test('old finished events tolerate a 300 ms cold start and 350 ppm drift but reject a missing tail', async () => {
  const f = await streamFixture();
  const pcm = f.run('voiceSession.pcm');
  const block = Buffer.alloc(16000).toString('base64');
  const output = f.run('new Float32Array(8000)');
  const processor = f.run('processor');
  for (let seq = 0; seq < 1199; seq++) {
    pcm.push({seq, sampleRate:16000, pcm16:block});
    processor.onaudioprocess({outputBuffer:{getChannelData:()=>output}});
  }
  assert.equal(await pcm.complete({durationMs:600010}), true);
  assert.equal(await pcm.complete({durationMs:600100}), false);
  await f.run('voiceFinish(true)');
});

test('the box keeps one hint sentence; the line below shows only the words heard', async () => {
  const f = await streamFixture();
  let box = paintBox(f);
  assert.deepEqual(box, {state:'正在听，松手保存 · 上滑取消', text:'', hintHidden:true});
  f.run("emitCaption('delta',{delta:'今天下午'})");
  box = paintBox(f);
  assert.deepEqual(box, {state:'正在听，松手保存 · 上滑取消', text:'今天下午', hintHidden:true});
  f.run('voiceSession.tap = true');
  assert.equal(paintBox(f).state, '正在听，再点一下保存');
  await f.run('voiceFinish(true)');
  // App 5.2.5, or Android 8 and 9: the whole recording only.
  const g = await voiceFixture(true);
  await g.start();
  assert.deepEqual(paintBox(g), {state:'准备麦克风…', text:'', hintHidden:true});
  await g.signal('started');
  assert.deepEqual(paintBox(g), {state:'正在录音，松手保存并转成文字', text:'', hintHidden:true});
  g.run('voiceSession.tap = true');
  assert.equal(paintBox(g).state, '正在录音，再点一下保存并转成文字');
});

test('holding repaints without ever marking the box or the button as tap mode', async () => {
  const f = await streamFixture();
  const classes = f.run(`{
    const list = () => { const on = new Set(); return {on, remove(...names) { names.forEach(n => on.delete(n)); },
      toggle(name, force) { if (force === undefined ? !on.has(name) : force) on.add(name); else on.delete(name); }}; };
    const boxClasses = list(), buttonClasses = list(), nodes = {};
    const box = {classList:boxClasses, querySelector(name) {return nodes[name] ??= {};}};
    const button = {classList:buttonClasses, setAttribute() {}};
    voiceOverlay = () => box; document.getElementById = id => id === 'app-voice-button' ? button : null;
    originalVoicePaint();
    emitCaption('delta', {delta:'今天'});
    originalVoicePaint();
    originalVoicePaint();
    JSON.stringify({box:[...boxClasses.on].sort(), button:[...buttonClasses.on].sort()});
  }`);
  assert.deepEqual(JSON.parse(classes), {box:['is-ready'], button:['is-ready', 'is-recording']});
  await f.run('voiceFinish(true)');
});

test('the live connection starts at button-down, before Android answers', async () => {
  const f = await streamFixture({signalStarted:false});
  assert.equal(f.run('liveRequests.length'), 1);
  assert.equal(f.run('voiceSession.connected'), true);
  assert.equal(paintBox(f).state, '准备麦克风…');
  await f.signal('started');
  assert.equal(f.run('liveRequests.length'), 1);
  assert.equal(paintBox(f).state, '正在听，松手保存 · 上滑取消');
  assert.equal(f.run('window.__haoduoyuVoiceLive.outcome'), 'connected');
  assert.equal(f.run('window.__haoduoyuVoiceLive.session'), 'full');
  await f.run('voiceFinish(true)');
});

test('a failed handshake names the server reason code, or the HTTP status without one', async () => {
  for (const [reply, code] of [
    [{status:502, body:{error:{code:'SPEECH_UPSTREAM_FAILED', reason:'S400', stage:'secret', upstream:{status:400, code:'invalid_value'}}}}, 'S400'],
    [{status:503, body:{error:{code:'SPEECH_NOT_CONFIGURED'}}}, 'H503'],
    [{status:502, body:{error:{reason:'<b>x</b>'}}}, 'H502'],
  ]) {
    const f = await streamFixture({liveReply:reply});
    assert.equal(paintBox(f).state, `字幕没连上（${code}），松手保存并转成文字`);
    f.run('voiceSession.tap = true');
    assert.equal(paintBox(f).state, `字幕没连上（${code}），再点一下保存并转成文字`);
    const note = f.run('window.__haoduoyuVoiceLive');
    assert.equal(note.outcome, 'failed');
    assert.equal(note.reason, code);
    assert.equal(note.detail.status, reply.status);
    assert.deepEqual(f.messages.map(m => m.action), ['start', 'stream-off']);
    await f.signal('finished', {base64:'AQID', durationMs:1000});
    assert.deepEqual(f.saved, ['合成测试']);
    assert.equal(f.messages.at(-1).action, 'ack');
  }
});

test('captions that fail before Android answers tell it to skip the caption microphone', async () => {
  const f = await streamFixture({rejectOffer:true, signalStarted:false});
  assert.equal(f.run('voiceSession.liveReason'), 'N1');
  assert.deepEqual(f.messages.map(m => m.action), ['start']);
  await f.signal('started');
  assert.deepEqual(f.messages.map(m => m.action), ['start', 'stream-off']);
  assert.equal(paintBox(f).state, '字幕没连上（N1），松手保存并转成文字');
  await f.run('voiceFinish(true)');
});

test('an App caption-microphone error keeps recording, names it in the hint and transcribes the whole file', async () => {
  const f = await streamFixture();
  f.run("emitCaption('delta',{delta:'只收到开头'})");
  await f.signal('stream-error', {code:'M3'});
  assert.equal(f.run('voiceSession.failedLive && !!voiceSession.recordingAt'), true);
  assert.equal(paintBox(f).state, '字幕没连上（M3），松手保存并转成文字');
  assert.equal(paintBox(f).text, '只收到开头');
  assert.deepEqual(f.messages.map(m => m.action), ['start', 'stream-off']);
  await f.signal('stream-error', {code:'<script>'});
  assert.equal(f.run('window.__haoduoyuVoiceLive.reason'), 'M3');
  await f.run('voiceSession.recordingAt -= 1000; voiceFinish(false)');
  await f.signal('finished', {base64:'AQID', durationMs:1000, totalSamples:1600, chunks:1, streamInterrupted:true});
  assert.deepEqual(f.saved, ['合成测试']);
  assert.equal(f.uploads[0].url, '/api/v1/speech/transcribe');
  assert.equal(f.messages.at(-1).action, 'ack');
});

test('live text is replaced by the whole recording when the caption microphone began over half a second late', async () => {
  for (const [durationMs, expected] of [[1600, '合成测试'], [1500, '最终文字']]) {
    const f = await streamFixture();
    await nativeBlocks(f, 10);
    f.run("processor.onaudioprocess({outputBuffer:{getChannelData:()=>new Float32Array(16000)}})");
    await f.signal('finished', {base64:'AQID', durationMs, totalSamples:16000, chunks:10});
    assert.deepEqual(f.saved, [expected], String(durationMs));
  }
});

test('an empty whole-recording transcript keeps the words already shown live instead of 没有听清, and an empty one is let go', async () => {
  const f = await streamFixture();
  f.run("emitCaption('delta',{delta:'今天下午去公园'})");
  f.run("fileFetch = async () => ({ok:true, json: async () => ({data:{text:''}})})");
  f.run("channel.dispatchEvent(new Event('close'))");
  assert.equal(f.run('voiceSession.liveReason'), 'D2');
  await f.signal('finished', {base64:'AQID', durationMs:1000});
  assert.deepEqual(f.saved, ['今天下午去公园']);
  assert.equal(f.messages.at(-1).action, 'ack');
  const g = await streamFixture();
  g.run("fileFetch = async () => ({ok:true, json: async () => ({data:{text:''}})})");
  g.run("channel.dispatchEvent(new Event('close'))");
  await g.signal('finished', {base64:'AQID', durationMs:1000});
  assert.deepEqual(g.saved, []);
  assert.equal(g.run('nativeFailures.size'), 1);
  assert.ok(!g.messages.some(message => message.action === 'ack'));
  assert.ok([...g.disk.values()].some(row => row.blob));

});

// ===== 2026-12-08 (Claude): website switch off — the App records on the page again, and old App recordings are settled =====

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check, label) {
  for (let i = 0; i < 400; i++) { if (check()) return; await tick(); }
  assert.fail('timed out waiting for ' + label);
}
const plain = value => JSON.parse(JSON.stringify(value ?? null)); // copies values out of the vm realm

function mountPage(f) {
  f.run(`document.createElement = () => ({ setAttribute() {}, addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } });
    document.body = { append() {} }; document.documentElement = { classList: { add() {} } };
    mountAppVoiceButton();`);
}

async function webFixture({liveOnTime = true, transcript = '整段录音的文字'} = {}) {
  const f = await voiceFixture('stream', {nativeSwitch:false});
  f.run(`let channel, recorderOptions, webMics = 0, onCommit = null;
    const sentToOpenAI = [], webUploads = [], micTrack = { stop() {} };
    navigator.mediaDevices.getUserMedia = async () => { webMics++; return { getAudioTracks: () => [micTrack], getTracks: () => [micTrack] }; };
    globalThis.MediaRecorder = class extends EventTarget {
      static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
      constructor(stream, options) { super(); recorderOptions = options; this.mimeType = options.mimeType; this.state = 'inactive'; }
      start() { this.state = 'recording'; }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        const data = new Event('dataavailable'); data.data = new Blob(['webm-opus-bytes'], {type:this.mimeType});
        this.dispatchEvent(data); this.dispatchEvent(new Event('stop'));
      }
    };
    globalThis.RTCPeerConnection = class extends EventTarget {
      addTrack() {}
      createDataChannel() {
        channel = new EventTarget(); channel.readyState = 'open';
        channel.close = () => { channel.readyState = 'closed'; };
        channel.send = raw => { const event = JSON.parse(raw); sentToOpenAI.push(event); if (event.type === 'input_audio_buffer.commit') onCommit?.(event); };
        return channel;
      }
      async createOffer() { return {sdp:'v=0 offer'}; }
      async setLocalDescription() {} async setRemoteDescription() {} close() {}
    };
    function server(fields) { const e = new Event('message'); e.data = JSON.stringify(fields); channel.dispatchEvent(e); }
    const started = id => server({type:'input_audio_buffer.speech_started', item_id:id});
    const committed = id => server({type:'input_audio_buffer.committed', item_id:id});
    const words = (id, delta) => server({type:'conversation.item.input_audio_transcription.delta', item_id:id, delta});
    const finalText = (id, transcript) => server({type:'conversation.item.input_audio_transcription.completed', item_id:id, transcript});
    const emptyCommit = event => server({type:'error', event_id:'event_9', error:{type:'invalid_request_error',
      code:'input_audio_buffer_commit_empty', message:'Error committing input audio buffer: buffer too small.', event_id:event.event_id}});
    fetch = async (url, init) => {
      if (url === '/api/v1/speech/realtime') return new Response('v=0 answer', {status:201});
      webUploads.push({url, headers:init.headers, type:init.body.type});
      return Response.json({data:{text:${JSON.stringify(transcript)}}});
    };
    saveVoiceNote = async text => { saved.push(text); return 'saved'; };`);
  await f.run('voiceStart({clientY:250, pointerId:1})');
  await tick();
  // The captions connected right after the microphone opened, or late (then the whole recording is transcribed).
  f.run(`voiceSession.startedAt -= 5000; voiceSession.recordingAt -= 4000;
    voiceSession.liveAt = voiceSession.recordingAt + ${liveOnTime ? 100 : 2000};`);
  return f;
}

test('website switch off: App 5.2.6/5.2.7 record on the page (getUserMedia + live captions), never with the App recorder', async () => {
  const f = await webFixture();
  assert.equal(f.run('NATIVE_RECORDING_ENABLED'), false);
  assert.equal(f.run('webMics'), 1);
  assert.deepEqual(f.messages, [], 'no start command reaches the App recorder');
  assert.equal(f.run('voiceSession.live === true && !voiceSession.nativeId && !voiceSession.streamRequested'), true);
  assert.equal(f.run('recorderOptions.mimeType'), 'audio/webm;codecs=opus');
  await f.run('voiceFinish(true)');
  assert.equal(f.run('voiceSession'), null);
});

test('pauses split one recording into items: each keeps its words in speaking order, none replaces another', async () => {
  const f = await webFixture();
  const seen = () => f.run('voiceSession.text()');
  f.run(`started('a'); committed('a'); words('a', '今天')`);
  assert.equal(seen(), '今天');
  f.run(`started('b'); words('a', '天气很好，')`);
  assert.equal(seen(), '今天天气很好，');
  f.run(`committed('b'); words('b', '我们去')`);
  assert.equal(seen(), '今天天气很好，我们去');
  f.run(`finalText('a', '今天天气很好。'); words('b', '公园吧')`);
  assert.equal(seen(), '今天天气很好。我们去公园吧');
  // Release while b is still being transcribed and a third sentence has begun; this commit gives the audio a new id.
  f.run(`started('c'); onCommit = () => { committed('c2'); words('c2', '顺便买菜'); }`);
  const finishing = f.run('voiceFinish(false)');
  await tick();
  assert.deepEqual(f.saved, [], 'waits for b and for the item its own commit created');
  f.run(`finalText('b', '我们去公园吧。'); finalText('c2', '顺便买菜。')`);
  await finishing;
  assert.deepEqual(f.saved, ['今天天气很好。我们去公园吧。顺便买菜。']);
  assert.equal(f.run('webUploads.length'), 0, 'captions on time: their words are saved');
  // 连上时先请 OpenAI 换成边说边出字的模型，结束时仍只提交一次。
  assert.deepEqual(plain(f.run('sentToOpenAI')).map(event => [event.type, event.event_id]),
    [['session.update', 'haoduoyu_live_model'], ['input_audio_buffer.commit', 'haoduoyu_release_commit']]);
  assert.equal(f.notices.at(-1), '已存进碎碎念');
});

test('long captions keep the newest words in view; repaints without new words leave the scroll alone', async () => {
  // 2026-12-09: the box is at most 45vh tall; on a 67-second recording the newest words slipped below its edge.
  const f = await webFixture();
  f.run(`globalThis.scrollBox = (() => { const nodes = {}; return { nodes, scrollTop: 0, classList: { toggle() {} },
      querySelector(name) { return nodes[name] ??= {}; },
      get scrollHeight() { return 120 + 30 * String(nodes['.app-voice-text'].textContent || '').length; } }; })();
    voiceOverlay = () => scrollBox; document.getElementById = () => null;`);
  const paint = () => JSON.parse(f.run(`originalVoicePaint();
    JSON.stringify({ top: scrollBox.scrollTop, height: scrollBox.scrollHeight, text: scrollBox.nodes['.app-voice-text'].textContent })`));
  f.run(`started('a'); committed('a'); words('a', '今天上午先把周报写完')`);
  let box = paint();
  assert.equal(box.text, '今天上午先把周报写完');
  assert.equal(box.top, box.height, 'new words: the box shows its end');
  // Someone in tap mode scrolls up to reread; the clock repaints every second without new words.
  f.run('scrollBox.scrollTop = 0');
  assert.equal(paint().top, 0, 'no new words: the position stays where the reader left it');
  assert.equal(paint().top, 0);
  f.run(`words('a', '，然后整理一下这个月的账单。'); started('b'); committed('b'); words('b', '中午和同事一起吃饭')`);
  box = paint();
  assert.equal(box.text, '今天上午先把周报写完，然后整理一下这个月的账单。中午和同事一起吃饭', 'words still join in order');
  assert.equal(box.top, box.height, 'the next words bring the end back into view');
  await f.run('voiceFinish(true)');
});

test('a release commit refused as input_audio_buffer_commit_empty keeps the words, saves at once and reports nothing', async () => {
  const f = await webFixture();
  f.run(`committed('a'); finalText('a', '第一句。'); committed('b'); words('b', '第二'); finalText('b', '第二句。'); onCommit = emptyCommit`);
  await f.run('voiceFinish(false)');
  assert.deepEqual(f.saved, ['第一句。第二句。']);
  assert.deepEqual(f.notices, ['已存进碎碎念']);
  assert.equal(f.run('webUploads.length'), 0);
  // Unit level: the refusal answers the commit and changes nothing else.
  const state = plain(f.run(`{
    const s = voiceCreateSession(), say = e => voiceOnEvent(s, JSON.stringify(e));
    say({type:'input_audio_buffer.committed', item_id:'x'});
    say({type:'conversation.item.input_audio_transcription.completed', item_id:'x', transcript:'说过的话。'});
    s.commitSent = true;
    const before = voiceSettled(s);
    say({type:'error', error:{code:'input_audio_buffer_commit_empty', event_id:COMMIT_EVENT_ID}});
    ({before, after: voiceSettled(s), text: s.text(), failed: s.failedLive, live: s.live});
  }`));
  assert.deepEqual(state, {before:false, after:true, text:'说过的话。', failed:false, live:false});
  // Other errors are no answer to the commit: keep waiting (up to six seconds), keep the words.
  assert.equal(f.run(`{
    const s = voiceCreateSession(), say = e => voiceOnEvent(s, JSON.stringify(e));
    s.commitSent = true; say({type:'error', error:{code:'rate_limit_exceeded'}}); voiceSettled(s);
  }`), false);
});

test('a pause that committed everything just before release does not end the wait early: the last words still count', async () => {
  const f = await webFixture();
  f.run(`committed('a'); finalText('a', '第一句。'); onCommit = () => committed('b')`);
  const finishing = f.run('voiceFinish(false)');
  await tick();
  assert.deepEqual(f.saved, [], 'its own commit created b');
  f.run(`words('b', '第二句'); finalText('b', '第二句。')`);
  await finishing;
  assert.deepEqual(f.saved, ['第一句。第二句。']);
});

test('late captions: the whole webm recording is transcribed and reports its length (over 55 s goes to file transcription)', async () => {
  const f = await webFixture({liveOnTime:false});
  f.run(`voiceSession.recordingAt -= 66000; committed('a'); finalText('a', '只听到后半句。'); onCommit = emptyCommit`);
  await f.run('voiceFinish(false)');
  assert.deepEqual(f.saved, ['整段录音的文字']);
  const upload = f.run('webUploads[0]');
  assert.equal(upload.url, '/api/v1/speech/transcribe');
  assert.equal(upload.type, 'audio/webm;codecs=opus');
  assert.ok(Number(upload.headers['X-Audio-Duration-Ms']) >= 70000, upload.headers['X-Audio-Duration-Ms']);
  assert.equal(upload.headers['X-CSRF-Token'], 'test');
});

test('preconnected captions past 55s are replaced by the whole recording; a failed pass keeps the captions', async () => {
  const f = await webFixture({liveOnTime:true, transcript:'整段更准的文字'});
  // Captions began with the microphone, the way a warmed connection does. The take is still past 55 seconds.
  f.run(`voiceSession.recordingAt -= 62000; voiceSession.liveAt = voiceSession.recordingAt;
    committed('a'); finalText('a', '字幕略差一点。'); onCommit = emptyCommit`);
  await f.run('voiceFinish(false)');
  assert.deepEqual(f.saved, ['整段更准的文字']);
  const upload = f.run('webUploads[0]');
  assert.equal(upload.url, '/api/v1/speech/transcribe');
  assert.ok(Number(upload.headers['X-Audio-Duration-Ms']) > 55000, upload.headers['X-Audio-Duration-Ms']);

  const failed = await webFixture({liveOnTime:true});
  failed.run(`voiceSession.recordingAt -= 62000; voiceSession.liveAt = voiceSession.recordingAt;
    committed('a'); finalText('a', '字幕保底。'); onCommit = emptyCommit;
    fetch = async (url, init) => {
      if (url === '/api/v1/speech/realtime') return new Response('v=0 answer', {status:201});
      webUploads.push({url, headers:init.headers, type:init.body && init.body.type});
      return Response.json({error:{message:'语音识别失败，请稍后重试。'}}, {status:502});
    };`);
  await failed.run('voiceFinish(false)');
  assert.deepEqual(failed.saved, ['字幕保底。']);
  assert.equal(failed.notices.at(-1), '已存进碎碎念');
  assert.equal(failed.run('webUploads.length'), 1);

  const empty = await webFixture({liveOnTime:true, transcript:''});
  empty.run(`voiceSession.recordingAt -= 62000; voiceSession.liveAt = voiceSession.recordingAt;
    committed('a'); finalText('a', '字幕还在。'); onCommit = emptyCommit`);
  await empty.run('voiceFinish(false)');
  assert.deepEqual(empty.saved, ['字幕还在。']);
});

test('a long retranscription that never answers is aborted and the captions are saved', async () => {
  const f = await webFixture({liveOnTime:true});
  f.run(`voiceSession.recordingAt -= 62000; voiceSession.liveAt = voiceSession.recordingAt;
    committed('a'); finalText('a', '超时前的字幕。'); onCommit = emptyCommit;
    fetch = (url, init) => {
      if (url === '/api/v1/speech/realtime') return Promise.resolve(new Response('v=0 answer', {status:201}));
      webUploads.push({url, signal:init.signal});
      return new Promise((resolve, reject) => {
        const fail = () => reject(Object.assign(new Error('The operation was aborted'), {name:'AbortError'}));
        if (init.signal?.aborted) { fail(); return; }
        init.signal?.addEventListener('abort', fail);
      });
    };`);
  const finishing = f.run('voiceFinish(false)');
  await tick();
  assert.deepEqual(f.saved, [], 'the overlay stays on 正在保存 until the upload times out');
  const timeoutMs = f.run('VOICE_RETRANSCRIBE_TIMEOUT_MS');
  assert.ok(timeoutMs >= 60000 && timeoutMs <= 90000, timeoutMs);
  assert.equal(typeof f.timers.get(timeoutMs), 'function');
  f.timers.get(timeoutMs)();
  await finishing;
  assert.deepEqual(f.saved, ['超时前的字幕。']);
  assert.equal(f.run('webUploads[0].signal.aborted'), true);
  assert.equal(f.notices.at(-1), '已存进碎碎念');
});

test('captions survive a dropped live connection or a commit that throws, even when the file pass fails', async () => {
  const dropped = await webFixture({liveOnTime:true});
  dropped.run(`voiceSession.recordingAt -= 62000; voiceSession.liveAt = voiceSession.recordingAt;
    committed('a'); finalText('a', '断线前的字幕。');
    voiceSession.live = false; voiceSession.channel.readyState = 'closed';
    fetch = async (url, init) => {
      if (url === '/api/v1/speech/realtime') return new Response('v=0 answer', {status:201});
      webUploads.push({url, headers:init.headers});
      return Response.json({error:{message:'语音识别失败，请稍后重试。'}}, {status:502});
    };`);
  await dropped.run('voiceFinish(false)');
  assert.deepEqual(dropped.saved, ['断线前的字幕。']);
  assert.equal(dropped.run('webUploads.length'), 1, 'the file is still sent once');
  assert.equal(dropped.notices.at(-1), '已存进碎碎念');

  const thrown = await webFixture({liveOnTime:true});
  thrown.run(`voiceSession.recordingAt -= 62000; voiceSession.liveAt = voiceSession.recordingAt;
    committed('a'); finalText('a', '松手时的字幕。');
    voiceSession.channel.send = () => { throw new Error('channel gone'); };
    fetch = async (url, init) => {
      if (url === '/api/v1/speech/realtime') return new Response('v=0 answer', {status:201});
      webUploads.push({url, headers:init.headers});
      return Response.json({error:{message:'语音识别失败，请稍后重试。'}}, {status:502});
    };`);
  await thrown.run('voiceFinish(false)');
  assert.deepEqual(thrown.saved, ['松手时的字幕。']);
  assert.equal(thrown.run('webUploads.length'), 1, 'a failed commit still sends the file');
  assert.equal(thrown.notices.at(-1), '已存进碎碎念');
});

test('53 seconds stays on the captions when the last-word wait runs past 55, and a long pass has already hung up', async () => {
  const f = await webFixture({liveOnTime:true});
  f.run(`let skew = 0; const realNow = Date.now.bind(Date); Date.now = () => realNow() + skew;
    voiceSession.recordingAt = Date.now() - 53000; voiceSession.startedAt = voiceSession.recordingAt;
    voiceSession.liveAt = voiceSession.recordingAt;
    committed('a'); finalText('a', '五十三秒的字幕。');
    onCommit = () => { skew += 4000; };`);
  const finishing = f.run('voiceFinish(false)');
  await tick();
  assert.equal(f.run('Date.now() - voiceSession.recordingAt > 55000'), true, 'the wait itself has crossed 55 seconds');
  assert.deepEqual(f.saved, []);
  f.run(`committed('a')`);
  await finishing;
  assert.deepEqual(f.saved, ['五十三秒的字幕。']);
  assert.equal(f.run('webUploads.length'), 0, 'release length, not the wait, decides');

  const hung = await webFixture({liveOnTime:true, transcript:'整段更准的文字'});
  hung.run(`voiceSession.recordingAt -= 62000; voiceSession.liveAt = voiceSession.recordingAt;
    committed('a'); finalText('a', '字幕略差一点。'); onCommit = emptyCommit;
    micTrack.stop = function() { this.stopped = true; this.readyState = 'ended'; };
    voiceSession.peer.close = function() { this.closed = true; };
    fetch = async (url, init) => {
      if (url === '/api/v1/speech/realtime') return new Response('v=0 answer', {status:201});
      const before = voiceSession.text();
      voiceSession.channel.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({
        type:'conversation.item.input_audio_transcription.delta', item_id:'a', delta:'不该再出现' }) }));
      webUploads.push({url, headers:init.headers, release:{
        channel:voiceSession.channel.readyState, peer:voiceSession.peer.closed === true, mic:micTrack.stopped,
        grew:voiceSession.text() !== before }});
      return Response.json({data:{text:'整段更准的文字'}});
    };`);
  await hung.run('voiceFinish(false)');
  assert.deepEqual(hung.saved, ['整段更准的文字']);
  assert.deepEqual(JSON.parse(hung.run('JSON.stringify(webUploads[0].release)')), {channel:'closed', peer:true, mic:true, grew:false});
  assert.ok(Number(hung.run('webUploads[0].headers["X-Audio-Duration-Ms"]')) > 55000);
});

function stuckRecordings(f) {
  // What the owner's phone holds after 5.2.6/5.2.7: rows with audio, a saved receipt, and someone else's row.
  f.run(`const uploadsSeen = [];
    for (const [id, body] of [['r-empty', 'silence'], ['r-zero', ''], ['r-speech', 'speech'], ['r-offline', 'offline'], ['r-server', 'server']])
      disk.set(id, {id, owner:voiceOwner(), blob:new Blob(body ? [body] : [], {type:'audio/mp4'}), duration:4000});
    disk.set('r-saved', {id:'r-saved', owner:voiceOwner(), saved:true});
    disk.set('r-other', {id:'r-other', owner:'["someone",false]', blob:new Blob(['speech'], {type:'audio/mp4'}), duration:4000});
    fetch = async (url, init) => {
      const body = await init.body.text();
      uploadsSeen.push(body);
      if (body === 'offline') throw new TypeError('Failed to fetch');
      if (body === 'server') return Response.json({error:{code:'SPEECH_UPSTREAM_ERROR', message:'语音识别服务暂时不可用（HTTP 503）'}}, {status:502});
      return Response.json({data:{text: body === 'speech' ? '下午三点开会' : ''}});
    };`);
}

test('空结果和关闭失败提示保留临时音频，只有文字存好发 ack', async () => {
  const f = await voiceFixture('stream', {nativeSwitch:false});
  stuckRecordings(f);
  mountPage(f);
  assert.equal(f.run('typeof window.__haoduoyuNativeRecord'), 'function', 'the App receiver stays, so the App stops asking every second');
  await until(() => f.run('nativeFailures.size === 4'), 'the start-up pass');

  assert.deepEqual(plain(f.run('uploadsSeen')), ['silence', 'speech', 'offline', 'server'], 'a zero-byte file is not even sent');
  assert.deepEqual(f.saved, ['下午三点开会']);
  assert.deepEqual(f.messages.map(m => m.action + ' ' + m.id), ['ack r-speech']);
  const owner = f.run('voiceOwner()');
  for (const id of ['r-empty','r-zero']) assert.ok(f.disk.get(id).blob);

  assert.deepEqual(plain(f.disk.get('r-speech')), {id:'r-speech', owner, saved:true});
  for (const id of ['r-offline', 'r-server', 'r-other']) assert.ok(f.disk.get(id).blob, id + ' keeps its audio');
  assert.deepEqual(plain(f.run('[...nativeFailures].slice(-2)')), [['r-offline', '录音没传上去，请检查网络后重试。'],
    ['r-server', '语音识别服务暂时不可用（HTTP 503）']]);
  assert.ok(!f.notices.some(text => /没有听清/.test(text)), f.notices.join(' / '));
  // The card for kept recordings has 点这里重试 and 关闭; 关闭 lets each one go for good.
  const panel = f.run(`const startPanel = { children: [], append(...els) { this.children.push(...els); }, replaceChildren() { this.children = []; } };
    document.getElementById = () => startPanel; document.createElement = () => ({});
    paintNativeUploads = originalPaintNativeUploads; paintNativeUploads(); startPanel`);
  assert.equal(panel.hidden, false);
  for (let i=0;i<4;i++) {
    assert.equal(panel.children[1].textContent,'点这里重试');
    panel.children[2].onclick();
  }
  assert.equal(panel.hidden,true);
  assert.deepEqual(f.messages.map(m => m.id),['r-speech']);
  assert.ok(f.disk.get('r-offline').blob);

});

test('a 200 answer that is not this site\'s (a Wi-Fi sign-in page) keeps the recording: only a real empty transcript lets one go', async () => {
  const f = await voiceFixture('stream', {nativeSwitch:false});
  f.run(`let portal = true;
    disk.set('r-portal', {id:'r-portal', owner:voiceOwner(), blob:new Blob(['speech'], {type:'audio/mp4'}), duration:4000});
    fetch = async () => portal ? new Response('<html><body>请先登录 Wi-Fi</body></html>', {status:200, headers:{'Content-Type':'text/html'}})
      : Response.json({data:{text:''}});`);
  mountPage(f);
  await until(() => f.run('nativeFailures.has("r-portal") && nativeBusy.size === 0'), 'the start-up pass');
  assert.deepEqual(plain(f.run('[...nativeFailures]')), [['r-portal', '语音识别失败，请稍后重试。']]);
  assert.ok(f.disk.get('r-portal').blob, 'the audio stays for 点这里重试');
  assert.deepEqual(f.messages, [], 'no ack: the App keeps its copy too');
  assert.deepEqual(f.infos, []);
  // Unit level: answers without a text field fail; the site's own empty transcript is simply empty.
  for (const reply of ['new Response("<html></html>", {status:200})', 'Response.json({data:{}})', 'Response.json({data:{text:null}})']) {
    await assert.rejects(f.run(`fetch = async () => ${reply}; voiceUpload(new Blob(['x'], {type:'audio/webm'}))`),
      {message:'语音识别失败，请稍后重试。'}, reply);
  }
  assert.equal(await f.run(`fetch = async () => Response.json({data:{text:'  '}}); voiceUpload(new Blob(['x'], {type:'audio/webm'}))`), '');
});

test('原生重放只确认已保存项，关闭、空转写和未知编号不确认', async () => {
  const f = await voiceFixture('stream', {nativeSwitch:false});
  f.run(`let replyText = ''; const replayUploads = [];
    for (const row of [{id:'r-saved', saved:true}, {id:'r-closed', dismissed:true}, {id:'r-silent'}, {id:'r-words'}])
      disk.set(row.id, {...row, owner:voiceOwner()});
    fetch = async url => { replayUploads.push(url); return Response.json({data:{text:replyText}}); };`);
  mountPage(f);
  await until(() => f.run('nativeBusy.size === 0'), 'the start-up pass');
  const replay = id => f.run(`window.__haoduoyuNativeRecord({id:'${id}', event:'finished', mime:'audio/mp4', durationMs:4000, base64:'AQID'})`);
  await replay('r-saved');
  await replay('r-closed');
  assert.equal(f.run('replayUploads.length'), 0, 'confirmed again without another upload');
  assert.deepEqual(f.messages.map(m => m.action + ' ' + m.id), ['ack r-saved']);
  await replay('r-silent');
  assert.equal(f.run('replayUploads.length'), 1);
  assert.ok(!f.messages.some(m => m.id === 'r-silent'));
  assert.ok(f.disk.get('r-silent').blob);
  assert.equal(f.run('nativeFailures.size'),1);

  assert.ok(!f.notices.some(text => /没有听清/.test(text)), 'a replay never shows 没有听清');
  f.run(`replyText = '记得给妈妈打电话'`);
  await replay('r-words');
  assert.deepEqual(f.saved, ['记得给妈妈打电话']);
  assert.deepEqual(f.messages.at(-1), {type:'native-record', action:'ack', id:'r-words'});
  // One the page never knew stays with the App (no owner to save it for); the App drops it within 24 hours.
  await replay('r-unknown');
  assert.equal(f.messages.some(m => m.id === 'r-unknown'), false);
  assert.equal(f.run('replayUploads.length'), 2);
});

test('native path (switched back on): a refused release commit keeps the live words instead of closing the captions', async () => {
  const f = await streamFixture();
  await nativeBlocks(f, 10);
  f.run(`processor.onaudioprocess({outputBuffer:{getChannelData:()=>new Float32Array(16000)}});
    emitServer({type:'input_audio_buffer.committed', item_id:'turn-1'});
    emitCaption('delta', {delta:'先说一句'}); emitCaption('completed', {transcript:'先说一句。'});
    channel.send = raw => {
      const event = JSON.parse(raw);
      if (event.type === 'input_audio_buffer.commit')
        emitServer({type:'error', error:{type:'invalid_request_error', code:'input_audio_buffer_commit_empty', event_id:event.event_id}});
    };`);
  await f.signal('finished', {base64:'AQID', durationMs:1000, totalSamples:16000, chunks:10});
  assert.deepEqual(f.saved, ['先说一句。']);
  assert.equal(f.uploads.length, 0, 'no whole-recording upload needed');
  assert.equal(f.run('window.__haoduoyuVoiceLive.outcome'), 'connected', 'not a caption failure');
  assert.equal(f.messages.at(-1).action, 'ack');
});

test('原生能力晚到，空数组启用；只取当前账户待重试编号，重复回调只存一次', async () => {
  const f = await voiceFixture(true,{nativeSwitch:false});
  mountPage(f);
  f.run('registerAppVoiceButton(); window.__haoduoyuTextPending = []');
  assert.equal(f.run('hasNativeRecording()'),true);
  f.run(`window.__haoduoyuTextPending = ['one'];
    window.dispatchEvent(new Event('haoduoyu:text-pending'))`);
  await until(() => f.run("nativeFailures.has('one')"),'pending');
  assert.equal(f.uploads.length,0);
  f.run(`state.me.id = 'other'; retryNative(recordings.get('one'))`);
  assert.equal(f.messages.length,0);
  f.run(`state.me.id = 'owner'; retryNative(recordings.get('one')); retryNative(recordings.get('one'))`);
  assert.deepEqual(f.messages.map(m => [m.action,m.id]),[['retry','one']]);
  assert.equal(f.uploads.length,0);
  await Promise.all([f.signal('finished',{base64:'AQID'}),f.signal('finished',{base64:'AQID'})]);
  assert.deepEqual(f.saved,['合成测试']);
  assert.equal(f.uploads.length,1);
  assert.equal(f.messages.at(-1).action,'ack');
  assert.ok(f.disk.get('one').saved);
});

for (const committed of [true,false]) test('原生 textOnly 跨日保留同一编号和文字，仅明确拒绝旧日期才改日 '+committed,async()=>{
  const f=await voiceFixture(true);
  f.run(`dailyNotesToday=()=> '2026-12-16';
    recordings.set('cross',{id:'cross',textOnly:true,remote:true,owner:voiceOwner()});
    saveRecordedNote=async(id,text,date)=>{
      saved.push([id,text,date]);
      if(saved.length===1) throw new Error('无回执');
      if(!${committed} && date==='2026-12-16') throw Object.assign(new Error('仅今天'),{code:'NOTES_TODAY_ONLY'});
    };`);
  await f.run("processNative('cross',{base64:'AQID'})");
  assert.equal(f.disk.get('cross').date,'2026-12-16');
  assert.equal(f.messages.length,0);
  await f.run("recordings.clear();dailyNotesToday=()=> '2026-12-17'; processNative('cross')");
  assert.deepEqual([...f.saved[1]],['cross','合成测试','2026-12-16']);
  if (!committed) {
    assert.equal(f.messages.length,0);
    assert.ok(f.disk.get('cross').blob);
    assert.equal(f.disk.get('cross').date,undefined);
    await f.run("recordings.clear();processNative('cross')");
    assert.deepEqual([...f.saved[2]],['cross','合成测试','2026-12-17']);
  }
  assert.equal(f.uploads.length,1);
  assert.deepEqual(f.messages,[{type:'native-record',action:'ack',id:'cross'}]);
  assert.equal(f.disk.get('cross').saved,true);
});

test('原生短语音在回执信息无法落盘时不发 PUT，腾空间后保存遇到回执丢失，次日重开只重放原请求',async()=>{
  const f=await voiceFixture(true);
  f.run(`const writeNative=nativeRecordStorage;
    let full=true;
    nativeRecordStorage=async(method,value)=>{
      if(full && method==='put' && value.date) throw new Error('QuotaExceededError');
      return writeNative(method,value);
    };
    dailyNotesToday=()=> '2026-12-16';
    recordings.set('quota',{id:'quota',textOnly:true,remote:true,owner:voiceOwner()});
    saveRecordedNote=async(id,text,date)=>{
      saved.push([id,text,date]);
      if(saved.length===1) throw new Error('已写回执丢失');
    };`);
  await f.run("processNative('quota',{base64:'AQID'})");
  await f.run("processNative('quota')");
  assert.equal(f.saved.length,0);
  assert.match(f.run("nativeFailures.get('quota')"),/腾出空间/);
  assert.equal(f.disk.get('quota').blob.size,3);
  assert.equal(f.messages.length,0);
  await f.run("full=false;processNative('quota')");
  assert.equal(f.disk.get('quota').date,'2026-12-16');
  assert.equal(f.messages.length,0);
  await f.run("recordings.clear();dailyNotesToday=()=> '2026-12-17';processNative('quota')");
  assert.deepEqual(f.saved.map(row=>[...row]),Array(2).fill(['quota','合成测试','2026-12-16']));
  assert.equal(f.uploads.length,1);
  assert.deepEqual(f.messages,[{type:'native-record',action:'ack',id:'quota'}]);
  assert.equal(f.disk.get('quota').saved,true);
});
