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
    window, document: { addEventListener() {}, querySelector() { return null; } }, location: { href: 'http://localhost/' },
    setTimeout(fn, ms) { timers.set(ms, fn); return {fn, ms}; },
    clearTimeout(timer) { if (timer && timers.get(timer.ms) === timer.fn) timers.delete(timer.ms); }, crypto, Blob, atob, CustomEvent, DOMException, URLSearchParams, URL, clearInterval,
    navigator: { mediaDevices: { getUserMedia: async () => { micRequests++; throw Error('fixture'); } } },
    fetch: async (url, init) => {
      uploads.push({ url, init });
      return Response.json({ data: { text: '合成测试' } });
    },
    EventTarget, Event, queueMicrotask, AbortController, disk, saved, notices, vibrate: () => vibrations++,
  });
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  window.HaoduoyuApp = native === 'stream' ? { version: '5.2.6', nativeRecord: true, nativeRecordStream: true } : native ? { version: '5.2.5', nativeRecord: true } : { version: '5.2.4' };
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

async function streamFixture({rejectOffer = false, suspended = false, holdAttach = false} = {}) {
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
          if (JSON.parse(raw).type === 'input_audio_buffer.commit')
            emitCaption('completed', {transcript:'最终文字'});
        };
        return channel;
      }
      async createOffer() { return {sdp:'test sdp'}; }
      async setLocalDescription() {} async setRemoteDescription() {} close() {}
    };
    function emitCaption(suffix, fields) {
      const e = new Event('message');
      e.data = JSON.stringify({type:'conversation.item.input_audio_transcription.'+suffix,item_id:'turn-1',...fields});
      channel.dispatchEvent(e);
    }
    fetch = async (url, init) => {
      if (url !== '/api/v1/speech/realtime') return fileFetch(url, init);
      liveRequests.push(url);
      return {ok:true, text: async () => 'answer'};
    };
    const timerStub = setTimeout;
    setTimeout = (fn, ms) => ms === 150 ? queueMicrotask(fn) : timerStub(fn, ms);`);
  if (rejectOffer) f.run("fetch = (url, init) => url.endsWith('/realtime') ? Promise.reject(Error('offline')) : fileFetch(url, init)");
  await f.start();
  await f.signal('started');
  await new Promise(resolve => setImmediate(resolve));
  return f;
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
  await f.signal('finished', {base64:'AQID', durationMs:3000, totalSamples:16000, chunks:10});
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
  assert.equal(stateLabel(f), '正在录音…');
  f.timers.get(1000)();
  assert.equal(stateLabel(f), '正在录音，录完再出字');
  f.run("testContext.changeState('running')");
  assert.equal(f.run('voiceSession.live'), false);
  assert.deepEqual(f.messages.map(m => m.action), ['start']);
  await f.signal('finished', {base64:'AQID', durationMs:1000});
  assert.deepEqual(f.saved, ['合成测试']);
  assert.equal(f.messages.at(-1).action, 'ack');
});

test('the live offer starts while the worklet loads and listening waits for both audio and peer', async () => {
  const f = await streamFixture({suspended:true, holdAttach:true});
  assert.equal(f.run('liveRequests.length'), 1);
  assert.equal(stateLabel(f), '正在录音…');
  f.run("testContext.changeState('running')");
  assert.equal(f.timers.has(1000), false);
  assert.equal(stateLabel(f), '正在录音…');
  f.run('attachNow()');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stateLabel(f), '正在听…');
  f.run("testContext.changeState('suspended')");
  assert.equal(stateLabel(f), '正在录音，录完再出字');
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
