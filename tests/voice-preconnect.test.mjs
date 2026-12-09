import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { frontendSource } from './frontend-client.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check, label) {
  for (let i = 0; i < 400; i++) { if (check()) return; await tick(); }
  assert.fail('timed out waiting for ' + label);
}

async function preconnectFixture({ flag = true, failFirst = false, bridge = false } = {}) {
  const timers = new Map();
  const shared = { buzzes: 0, nativeBuzz: 0, mics: 0, stops: 0, recorders: 0, posts: [], sent: [], added: [], peers: [], notices: [], failFirst };
  const window = new EventTarget();
  const document = {
    hidden: false, visibilityState: 'visible', addEventListener() {},
    documentElement: { classList: { add() {} } },
  };
  const context = vm.createContext({
    window, document, location: { href: 'http://localhost/' },
    setTimeout(fn, ms) { timers.set(ms, fn); return { fn, ms }; },
    clearTimeout(timer) { if (timer && timers.get(timer.ms) === timer.fn) timers.delete(timer.ms); },
    clearInterval() {}, crypto, Blob, CustomEvent, EventTarget, Event, queueMicrotask, AbortController,
    URL, URLSearchParams, Response, shared,
    navigator: {},
    console: { info() {}, log() {}, warn() {}, error() {} },
  });
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  window.HaoduoyuApp = { version: '5.2.7' };
  if (bridge) window.HaoduoyuApp.vibrate = () => { shared.nativeBuzz++; };
  run(`state.me = { id: 'owner', csrfToken: 'test' }; state.page = 'notes';
    globalThis.originalVoicePaint = voicePaint; voicePaint = () => {};
    haptic = () => { shared.buzzes++; };
    toast = msg => shared.notices.push(msg);
    loadFloatingNotes = newFloatingNote = sendFloatingNote = () => {};
    const nodes = {};
    document.createElement = () => ({ classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, addEventListener() {}, append() {} });
    document.body = { append(node) { if (node.id) nodes[node.id] = node; } };
    document.getElementById = id => nodes[id] || null;
    navigator.permissions = { query: async () => ({ state: 'granted' }) };
    navigator.mediaDevices = { getUserMedia: async () => {
      shared.mics++;
      const track = { kind: 'audio', readyState: 'live', stop() { track.readyState = 'ended'; shared.stops++; } };
      const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
      shared.mic = track; shared.micStream = stream;
      return stream;
    } };
    window.AudioContext = globalThis.AudioContext = class {
      createMediaStreamDestination() {
        const track = { kind: 'audio', readyState: 'live', enabled: true, stop() { track.readyState = 'ended'; } };
        return { stream: { getAudioTracks: () => [track], getTracks: () => [track] } };
      }
      close() {}
    };
    globalThis.MediaRecorder = class extends EventTarget {
      static isTypeSupported() { return true; }
      constructor() { super(); shared.recorders++; this.state = 'inactive'; this.mimeType = 'audio/webm'; }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
      addEventListener(...args) { super.addEventListener(...args); }
    };
    globalThis.RTCPeerConnection = class extends EventTarget {
      constructor() {
        super();
        this.connectionState = 'connected';
        this.senders = [];
        shared.peers.push(this);
      }
      addTrack(track) {
        shared.added.push(track);
        const sender = { track, async replaceTrack(next) { this.track = next; } };
        this.senders.push(sender);
        return sender;
      }
      getSenders() { return this.senders; }
      createDataChannel() {
        const channel = new EventTarget();
        channel.readyState = 'open';
        channel.close = () => { channel.readyState = 'closed'; channel.dispatchEvent(new Event('close')); };
        channel.send = raw => { shared.sent.push(JSON.parse(raw)); };
        this.channel = channel;
        return channel;
      }
      async createOffer() { return { sdp: 'v=0 offer' }; }
      async setLocalDescription() {}
      async setRemoteDescription() {}
      close() { this.connectionState = 'closed'; this.dispatchEvent(new Event('connectionstatechange')); }
    };
    fetch = async (url, init) => {
      if (url !== '/api/v1/speech/realtime') return Response.json({ data: { text: '' } });
      shared.posts.push(String(init && init.body || ''));
      if (shared.failFirst && shared.posts.length === 1) {
        return new Response(JSON.stringify({ error: { reason: 'S0' } }), { status: 502, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('v=0 answer', { status: 201, headers: { 'X-Haoduoyu-Speech-Session': 'full' } });
    };`);
  if (!flag) run('VOICE_PRECONNECT_ENABLED = false');
  run('mountAppVoiceButton()');
  return { run, timers, shared, window, document };
}

function painted(f) {
  return f.run(`(() => {
    const nodes = {};
    const box = { classList: { toggle() {} }, querySelector(name) { return nodes[name] ??= {}; } };
    const prevOverlay = voiceOverlay, prevGet = document.getElementById;
    voiceOverlay = () => box;
    document.getElementById = () => null;
    originalVoicePaint();
    voiceOverlay = prevOverlay;
    document.getElementById = prevGet;
    return (nodes['.app-voice-state'].textContent || '') + '|' + (nodes['.app-voice-text'].textContent || '');
  })()`);
}

test('预连成功：按下直接用现成连接，马上开始收音，空闲不送音频', async () => {
  const f = await preconnectFixture();
  await until(() => f.shared.posts.length === 1 && f.run('voiceWarm && voiceWarm.holder.ready'), 'warm connection');
  assert.equal(f.shared.mics, 1, 'permission already granted: the microphone is opened before the press');
  assert.equal(f.shared.recorders, 0, 'nothing is recorded while the connection sits idle');
  assert.equal(f.shared.sent.length, 0, 'no commit and no audio events are sent while idle');
  assert.equal(f.shared.stops, 0, 'the held microphone stays open until a press or an idle timeout');
  assert.equal(f.shared.peers[0].getSenders()[0].track, null, 'the handshake track is removed, so idle sends no audio');
  assert.notEqual(f.shared.added[0], f.shared.mic);
  assert.match(f.shared.posts[0], /^v=0/);
  await f.run('voiceStart({clientY: 80, pointerId: 1})');
  const delay = f.run('voiceSession.recordingAt - voiceSession.startedAt');
  assert.ok(delay >= 0 && delay < 500, 'press to capture was ' + delay + 'ms');
  assert.equal(f.shared.posts.length, 1, 'the press does not open a second realtime connection');
  assert.equal(f.shared.mics, 1, 'the press reuses the microphone already held');
  assert.equal(f.shared.recorders, 1);
  assert.equal(f.shared.peers[0].getSenders()[0].track, f.shared.mic);
  assert.equal(f.shared.buzzes, 1, 'one vibration when capture actually starts');
  assert.equal(painted(f), '可以说了|');
  f.run(`voiceSession.channel.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({
    type: 'conversation.item.input_audio_transcription.delta', item_id: 't1', delta: '今天下午去公园' }) }))`);
  assert.equal(painted(f), '可以说了|今天下午去公园');
  assert.equal(f.shared.notices.length, 0);
  assert.equal(f.shared.peers[0].channel.readyState, 'open');
});

test('预连时手机有震动桥就用它，不再走页面的 vibrate', async () => {
  const f = await preconnectFixture({ bridge: true });
  await until(() => f.shared.posts.length === 1 && f.run('!!voiceWarm'), 'warm connection');
  await f.run('voiceStart({clientY: 80, pointerId: 1})');
  assert.equal(f.shared.nativeBuzz, 1);
  assert.equal(f.shared.buzzes, 0);
  assert.equal(painted(f).split('|')[0], '可以说了');
});

test('预连失败或连接已经断开：按下照旧现建，不报错', async () => {
  const failed = await preconnectFixture({ failFirst: true });
  await until(() => failed.shared.posts.length === 1 && failed.run('voiceWarming === false && !voiceWarm'), 'failed warm settled');
  assert.deepEqual(failed.shared.notices, []);
  await failed.run('voiceStart({clientY: 80, pointerId: 1})');
  await until(() => failed.shared.posts.length === 2 && failed.run('!!(voiceSession && voiceSession.live)'), 'fresh connection after a failed warm');
  assert.equal(failed.shared.posts.length, 2, 'the press opens its own connection');
  assert.equal(failed.run('voiceSession.live'), true);
  assert.equal(painted(failed).split('|')[0], '可以说了');
  assert.deepEqual(failed.shared.notices, []);

  const expired = await preconnectFixture();
  await until(() => expired.shared.posts.length === 1 && expired.run('!!voiceWarm'), 'warm connection');
  expired.run('voiceWarm.channel.readyState = "closed"');
  await expired.run('voiceStart({clientY: 80, pointerId: 1})');
  await until(() => expired.shared.posts.length === 2 && expired.run('!!(voiceSession && voiceSession.live)'), 'fresh connection after an expired warm');
  assert.equal(expired.shared.posts.length, 2);
  assert.equal(expired.run('voiceSession.live'), true);
  assert.equal(painted(expired).split('|')[0], '可以说了');
  assert.deepEqual(expired.shared.notices, []);
  assert.equal(expired.run('voiceSession.recordingAt - voiceSession.startedAt < 500'), true);
});

test('开关关掉：不预连，提示和按下后才建连接都和现在一样', async () => {
  const f = await preconnectFixture({ flag: false });
  await tick(); await tick(); await tick();
  assert.equal(f.shared.posts.length, 0);
  assert.equal(f.shared.mics, 0);
  assert.equal(f.run('VOICE_PRECONNECT_ENABLED'), false);
  await f.run('voiceStart({clientY: 80, pointerId: 1})');
  await until(() => f.run('!!(voiceSession && voiceSession.live)'), 'the press builds the live connection');
  assert.equal(f.shared.posts.length, 1, 'the connection is created on the press');
  assert.equal(f.shared.mics, 1);
  assert.equal(painted(f), '正在听，松手保存 · 上滑取消|');
  assert.equal(f.shared.buzzes, 2, 'the press still vibrates when it starts and again when the microphone opens');
  assert.equal(f.run(`voiceHint({cancelling:false, saving:false, failedLive:false, nativeId:'native', streamRequested:true, live:true}, true, false)`),
    '正在听，松手保存 · 上滑取消');
});

test('空闲两分钟没按就断开，不继续送音频；回到前台才再连', async () => {
  const f = await preconnectFixture();
  await until(() => f.shared.posts.length === 1 && f.run('!!voiceWarm'), 'warm connection');
  assert.equal(typeof f.timers.get(120000), 'function');
  f.timers.get(120000)();
  assert.equal(f.run('voiceWarm'), null);
  assert.equal(f.run('voiceWarmHold'), true);
  assert.equal(f.shared.peers[0].connectionState, 'closed');
  assert.equal(f.shared.mic.readyState, 'ended');
  assert.equal(f.shared.sent.length, 0);
  assert.equal(f.shared.recorders, 0);
  f.run('voiceScheduleWarm()');
  await tick(); await tick();
  assert.equal(f.shared.posts.length, 1, 'while the page stays open, an idle disconnect does not reconnect by itself');
  f.document.hidden = true;
  f.run('voiceOnHidden()');
  f.document.hidden = false;
  f.document.visibilityState = 'visible';
  f.run('voiceOnHidden()');
  await until(() => f.shared.posts.length === 2, 'reconnect after returning to the foreground');
  assert.equal(f.run('voiceWarmHold'), false);
  assert.equal(f.shared.recorders, 0, 'the new connection is still idle');
});
