import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { frontendSource } from './frontend-client.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check, label) {
  for (let i = 0; i < 400; i++) { if (check()) return; await tick(); }
  assert.fail('timed out waiting for ' + label);
}

async function preconnectFixture({ flag = true, failFirst = false, bridge = false, holdOpen = false, statusReason = '' } = {}) {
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
    setInterval() {}, clearInterval() {}, crypto, Blob, CustomEvent, EventTarget, Event, queueMicrotask, AbortController,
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
    document.createElement = () => ({
      classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, append() {}, listeners: {},
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      setPointerCapture() {},
    });
    document.body = { append(node) { if (node.id) nodes[node.id] = node; } };
    document.getElementById = id => nodes[id] || null;
    navigator.mediaDevices = { getUserMedia: async () => {
      shared.mics++;
      if (shared.rejectMic) throw new Error('denied');
      const track = { kind: 'audio', readyState: 'live', stop() { track.readyState = 'ended'; shared.stops++; } };
      const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
      shared.mic = track; shared.micStream = stream;
      return stream;
    } };
    globalThis.IntersectionObserver = class {
      constructor(cb) { shared.observer = { cb }; }
      observe() {}
    };
    window.AudioContext = globalThis.AudioContext = class {
      constructor() { shared.contexts = (shared.contexts || 0) + 1; }
      createMediaStreamDestination() {
        const track = { kind: 'audio', readyState: 'live', enabled: true, stop() { track.readyState = 'ended'; } };
        return { stream: { getAudioTracks: () => [track], getTracks: () => [track] } };
      }
      close() { this.closed = true; shared.contextCloses = (shared.contextCloses || 0) + 1; }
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
        channel.readyState = shared.holdOpen ? 'connecting' : 'open';
        channel.close = () => {
          channel.readyState = 'closed';
          shared.channelCloses = (shared.channelCloses || 0) + 1;
          channel.dispatchEvent(new Event('close'));
        };
        channel.send = raw => { shared.sent.push(JSON.parse(raw)); };
        this.channel = channel;
        if (shared.holdOpen) shared.openChannel = () => {
          if (channel.readyState === 'closed') return;
          channel.readyState = 'open';
          channel.dispatchEvent(new Event('open'));
        };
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
      if (shared.statusReason || (shared.failFirst && shared.posts.length === 1)) {
        const reason = shared.statusReason || 'S0';
        if (!shared.statusReason) shared.failFirst = false;
        return new Response(JSON.stringify({ error: { reason } }), { status: 502, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('v=0 answer', { status: 201, headers: { 'X-Haoduoyu-Speech-Session': 'full' } });
    };`);
  shared.holdOpen = holdOpen;
  shared.statusReason = statusReason;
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
  assert.equal(f.shared.mics, 0, 'an idle preconnect does not open the microphone');
  assert.equal(f.shared.recorders, 0, 'nothing is recorded while the connection sits idle');
  assert.equal(f.shared.sent.length, 0, 'no commit and no audio events are sent while idle');
  assert.equal(f.shared.mic, undefined);
  assert.equal(f.shared.peers[0].getSenders()[0].track, null, 'the silent handshake track is removed, so idle sends no audio');
  assert.match(f.shared.posts[0], /^v=0/);
  await f.run('voiceStart({clientY: 80, pointerId: 1})');
  const delay = f.run('voiceSession.recordingAt - voiceSession.startedAt');
  assert.ok(delay >= 0 && delay < 500, 'press to capture was ' + delay + 'ms');
  assert.equal(f.shared.posts.length, 1, 'the press does not open a second realtime connection');
  assert.equal(f.shared.mics, 1, 'the microphone opens when the button is pressed');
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

test('麦克风接上时请 OpenAI 换成边说边出字的模型：预连空等不发，被拒不算字幕失败，开关关掉不发', async () => {
  const update = { type: 'session.update', event_id: 'haoduoyu_live_model', session: { type: 'transcription', audio: { input: {
    transcription: { model: 'gpt-live-transcribe', languages: ['zh-cn'] }, turn_detection: null } } } };
  const sent = f => JSON.parse(JSON.stringify(f.shared.sent));
  const hear = (f, event) => f.run(`voiceSession.channel.dispatchEvent(Object.assign(new Event('message'), { data: ${
    JSON.stringify(JSON.stringify(event))} }))`);
  const words = { type: 'conversation.item.input_audio_transcription.delta', item_id: 't1', delta: '今天下午去公园' };

  const warm = await preconnectFixture();
  await until(() => warm.shared.posts.length === 1 && warm.run('voiceWarm && voiceWarm.holder.ready'), 'warm connection');
  assert.equal(warm.shared.sent.length, 0, '预连空等时不换模型，也不发别的');
  await warm.run('voiceStart({clientY: 80, pointerId: 1})');
  assert.deepEqual(sent(warm), [update], '按下、麦克风接上时只发这一条');
  hear(warm, { type: 'session.updated' });
  hear(warm, words);
  assert.equal(painted(warm), '可以说了|今天下午去公园');
  hear(warm, { type: 'error', error: { code: 'something_else' } });
  assert.equal(warm.run('voiceSession.failedLive'), true, '换成之后再来的报错，照旧算字幕失败');

  // OpenAI 不认识这个模型时，报错里不带我们的编号。留在原来的会话，字照旧出。
  const refused = await preconnectFixture();
  await until(() => refused.shared.posts.length === 1 && refused.run('voiceWarm && voiceWarm.holder.ready'), 'warm connection');
  await refused.run('voiceStart({clientY: 80, pointerId: 1})');
  hear(refused, { type: 'error', error: { type: 'invalid_request_error', code: 'model_not_found' } });
  assert.equal(refused.run('voiceSession.failedLive === false && voiceSession.live === true'), true, '被拒不算字幕失败');
  hear(refused, words);
  assert.equal(painted(refused), '可以说了|今天下午去公园');
  hear(refused, { type: 'error', error: { code: 'something_else' } });
  assert.equal(refused.run('voiceSession.failedLive'), true, '只放过答复换模型的那一条报错');

  // 参数被拒时报错带编号，来得再晚也认得出。
  const late = await preconnectFixture();
  await until(() => late.shared.posts.length === 1 && late.run('voiceWarm && voiceWarm.holder.ready'), 'warm connection');
  await late.run('voiceStart({clientY: 80, pointerId: 1})');
  hear(late, words);
  hear(late, { type: 'error', error: { type: 'invalid_request_error', code: 'invalid_value', event_id: 'haoduoyu_live_model' } });
  assert.equal(late.run('voiceSession.failedLive === false && voiceSession.live === true'), true);

  // 没有预连、按下才建连接：连上后同样发一次。
  const fresh = await preconnectFixture({ flag: false });
  await fresh.run('voiceStart({clientY: 80, pointerId: 1})');
  await until(() => fresh.run('!!(voiceSession && voiceSession.live)'), 'fresh live connection');
  assert.deepEqual(sent(fresh), [update]);

  const off = await preconnectFixture();
  off.run('VOICE_LIVE_MODEL_ENABLED = false');
  await until(() => off.shared.posts.length === 1 && off.run('voiceWarm && voiceWarm.holder.ready'), 'warm connection');
  await off.run('voiceStart({clientY: 80, pointerId: 1})');
  assert.equal(off.shared.sent.length, 0, '开关关掉：和原来一样，一条也不发');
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
  const idleMs = [...f.timers.keys()].find(ms => ms >= 100000);
  assert.equal(typeof f.timers.get(idleMs), 'function');
  f.timers.get(idleMs)();
  assert.equal(f.run('voiceWarm'), null);
  assert.equal(f.run('voiceWarmHold'), true);
  assert.equal(f.shared.peers[0].connectionState, 'closed');
  assert.equal(f.shared.mics, 0, 'idle disconnect still never opened the microphone');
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
  assert.equal(f.shared.mics, 0);
});

test('预连还在等数据通道时被取消：连接和音频上下文马上关掉，不会叠第二条', async () => {
  const hidden = await preconnectFixture({ holdOpen: true });
  await until(() => hidden.shared.posts.length === 1 && hidden.shared.peers.length === 1, 'handshake waiting for the channel');
  assert.equal(hidden.run('voiceWarming'), true);
  assert.equal(hidden.run('voiceWarm'), null);
  assert.equal(hidden.shared.mics, 0);
  hidden.document.hidden = true;
  hidden.run('voiceOnHidden()');
  assert.equal(hidden.shared.peers[0].connectionState, 'closed');
  assert.equal(hidden.shared.peers[0].channel.readyState, 'closed');
  assert.ok(hidden.shared.contextCloses >= 1, 'the silent AudioContext is closed');
  await until(() => hidden.run('voiceWarming === false'), 'the cancelled preconnect finished');
  assert.equal(hidden.shared.peers.length, 1, 'no second connection is opened while cancelling');
  assert.equal(hidden.shared.posts.length, 1);

  const covered = await preconnectFixture({ holdOpen: true });
  await until(() => covered.shared.posts.length === 1 && covered.shared.observer, 'observer installed');
  // 「话筒看不见也预连」的开关关着时，话筒一看不见就拆掉预连。（开着时不拆，见后面那一条。）
  covered.run('VOICE_WARM_BUTTON_HIDDEN = false');
  covered.shared.observer.cb([{ isIntersecting: false, intersectionRatio: 0 }]);
  assert.equal(covered.shared.peers[0].connectionState, 'closed');
  assert.ok(covered.shared.contextCloses >= 1);
  await until(() => covered.run('voiceWarming === false'), 'hidden button cancelled the preconnect');
  assert.equal(covered.shared.peers.length, 1);

  const pressed = await preconnectFixture({ holdOpen: true });
  await until(() => pressed.shared.posts.length === 1, 'handshake waiting before the press');
  pressed.shared.holdOpen = false;
  await pressed.run('voiceStart({clientY: 80, pointerId: 1})');
  await until(() => pressed.shared.posts.length === 2 && pressed.run('!!(voiceSession && voiceSession.live)'), 'fresh captions after cancelling an in-flight preconnect');
  assert.equal(pressed.shared.peers[0].connectionState, 'closed');
  assert.equal(pressed.shared.mics, 1, 'the press opens the microphone once');
  assert.equal(pressed.shared.peers.filter(peer => peer.connectionState !== 'closed').length, 1);
  assert.equal(painted(pressed).split('|')[0], '可以说了');
});

test('空闲连接自己断了不会马上重连，补一次失败就停；报错会立刻放开', async () => {
  const dropped = await preconnectFixture();
  await until(() => dropped.shared.posts.length === 1 && dropped.run('!!voiceWarm'), 'warm connection');
  dropped.run(`voiceWarm.peer.connectionState = 'disconnected'; voiceWarm.peer.dispatchEvent(new Event('connectionstatechange'))`);
  await tick(); await tick();
  assert.equal(dropped.run('voiceWarm'), null);
  assert.equal(dropped.shared.posts.length, 1, 'a dead idle connection does not reconnect immediately');
  assert.equal(typeof dropped.timers.get(15000), 'function');
  dropped.timers.get(15000)();
  await until(() => dropped.shared.posts.length === 2 && dropped.run('!!voiceWarm'), 'one delayed retry');
  dropped.run(`voiceWarm.peer.connectionState = 'failed'; voiceWarm.peer.dispatchEvent(new Event('connectionstatechange'))`);
  await tick(); await tick();
  assert.equal(dropped.run('voiceWarm'), null);
  assert.equal(dropped.run('voiceWarmPaused'), true);
  assert.equal(dropped.shared.posts.length, 2, 'the retry budget is one, then it waits');
  dropped.timers.get(15000)?.();
  await tick(); await tick();
  assert.equal(dropped.shared.posts.length, 2);
  dropped.run('voiceScheduleWarm()');
  await tick();
  assert.equal(dropped.shared.posts.length, 2, 'staying on the page does not start another preconnect');

  const errored = await preconnectFixture();
  await until(() => errored.shared.posts.length === 1 && errored.run('!!voiceWarm'), 'warm connection');
  errored.run(`voiceWarm.channel.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({ type: 'error', error: { code: 'server_error' } }) }))`);
  assert.equal(errored.run('voiceWarm'), null, 'an OpenAI error releases the idle connection immediately');
  await tick(); await tick();
  assert.equal(errored.shared.posts.length, 1);

  const limited = await preconnectFixture({ statusReason: 'S429' });
  await until(() => limited.shared.posts.length === 1 && limited.run('voiceWarming === false'), 'rate limited warm settled');
  assert.equal(limited.run('voiceWarm'), null);
  assert.equal(limited.run('voiceWarmPaused'), true);
  assert.equal(limited.timers.has(15000), false);
  assert.equal(limited.shared.posts.length, 1, 'a rate-limited preconnect does not retry and hammer the key');
});

test('预连挂不上时只开一次麦，清掉失败状态后再现建，字幕仍连得上', async () => {
  const denied = await preconnectFixture();
  await until(() => denied.shared.posts.length === 1 && denied.run('!!voiceWarm'), 'warm connection');
  denied.shared.rejectMic = true;
  await denied.run('voiceStart({clientY: 80, pointerId: 1})');
  assert.equal(denied.shared.mics, 1, 'a denied microphone is requested once');
  assert.equal(denied.shared.posts.length, 1, 'permission failure does not open another realtime connection');
  assert.equal(denied.run('voiceSession'), null);
  assert.match(denied.shared.notices.at(-1), /麦克风/);

  const replaced = await preconnectFixture();
  await until(() => replaced.shared.posts.length === 1 && replaced.run('!!voiceWarm'), 'warm connection');
  replaced.run(`voiceWarm.peer.getSenders()[0].replaceTrack = async () => { throw new Error('replace'); }`);
  await replaced.run('voiceStart({clientY: 80, pointerId: 1})');
  await until(() => replaced.shared.posts.length === 2 && replaced.run('!!(voiceSession && voiceSession.live)'), 'fresh connection after replaceTrack fails');
  assert.equal(replaced.shared.mics, 1, 'the microphone opened for the warm attach is reused');
  assert.equal(replaced.run('voiceSession.failedLive'), false);
  assert.equal(replaced.run('voiceSession.live'), true);
  assert.equal(painted(replaced).split('|')[0], '可以说了');
  assert.deepEqual(replaced.shared.notices, []);

  const tainted = await preconnectFixture();
  await until(() => tainted.shared.posts.length === 1 && tainted.run('!!voiceWarm'), 'warm connection');
  tainted.run(`voiceWarm.peer.getSenders()[0].replaceTrack = async function(next) {
    this.track = next;
    voiceSession.failedLive = true;
    voiceSession.liveReason = 'E1';
  }`);
  await tainted.run('voiceStart({clientY: 80, pointerId: 1})');
  await until(() => tainted.shared.posts.length === 2 && tainted.run('!!(voiceSession && voiceSession.live)'), 'fresh connection after a warm error');
  assert.equal(tainted.shared.mics, 1);
  assert.equal(tainted.run('voiceSession.failedLive'), false);
  assert.equal(tainted.run('voiceSession.liveReason'), undefined);
  assert.equal(painted(tainted).split('|')[0], '可以说了');
});

test('点一下继续录音时，「可以说了」仍带着再点一下保存', async () => {
  const f = await preconnectFixture();
  assert.equal(f.run(`voiceHint({cancelling:false, saving:false, failedLive:false, live:true}, true, false)`), '可以说了');
  assert.equal(f.run(`voiceHint({cancelling:false, saving:false, failedLive:false, live:true}, true, true)`), '可以说了，再点一下保存');
  assert.match(f.run(`voiceHint({cancelling:false, saving:false, failedLive:false, live:false}, true, true)`), /再点一下保存/);
});

function pressButton(f, type, { pointerId = 7, clientY = 400 } = {}) {
  f.run(`(() => {
    const button = document.getElementById('app-voice-button');
    const event = { type: ${JSON.stringify(type)}, pointerId: ${pointerId}, clientY: ${clientY}, clientX: 40, preventDefault() {} };
    for (const fn of button.listeners[event.type] || []) fn(event);
  })()`);
}

function armLibrary(f) {
  f.run(`state.recordingLibrary = true;
    recordingLibraryHooks().openSheet = () => { shared.opened = (shared.opened || 0) + 1; };
    saveVoiceNote = async () => { shared.saved = (shared.saved || 0) + 1; return 'saved'; };`);
}

test('录音库开着时，点一下就开始录、边说边出字，再点一下存好并带上原声', async () => {
  const f = await preconnectFixture();
  await until(() => f.shared.posts.length === 1 && f.run('!!voiceWarm'), 'warm connection');
  armLibrary(f);
  f.run(`saveVoiceNote = async (text, held) => { shared.note = { text, held }; return 'saved'; };`);
  pressButton(f, 'pointerdown');
  await until(() => f.shared.mics === 1 && f.shared.recorders === 1
    && f.shared.peers[0].getSenders()[0].track === f.shared.mic, 'press opens the microphone on the warm connection');
  assert.equal(f.shared.posts.length, 1, 'the press reuses the warm connection');
  pressButton(f, 'pointerup');
  assert.equal(f.shared.opened || 0, 0, 'a tap does not open the mode sheet');
  assert.equal(f.run('!!(voiceSession?.tap && !voiceSession.done)'), true, 'a tap keeps recording');
  assert.equal(f.shared.stops, 0, 'the microphone stays on');
  const say = event => f.shared.peers[0].channel.dispatchEvent(
    Object.assign(new Event('message'), { data: JSON.stringify({ item_id: 'one', ...event }) }));
  say({ type: 'conversation.item.input_audio_transcription.delta', delta: '合成字幕' });
  assert.equal(f.run('voiceSession.text()'), '合成字幕', 'words appear while recording');
  f.run('voiceSession.startedAt -= 2000; voiceSession.chunks.push(new Blob(["audio"]))');
  pressButton(f, 'pointerdown', { pointerId: 8 });
  say({ type: 'input_audio_buffer.committed' });
  say({ type: 'conversation.item.input_audio_transcription.completed', transcript: '合成字幕。' });
  await until(() => f.shared.note && f.run('!voiceSession'), 'the second tap saves');
  assert.equal(f.shared.note.text, '合成字幕。');
  assert.equal(f.shared.note.held.blob.size, 5, 'the sound still goes to the library');
  assert.equal(f.shared.mics, 1);
});

test('录音库开着时，上滑取消、切后台和按住说话都不变', async () => {
  const slide = await preconnectFixture();
  await until(() => slide.shared.posts.length === 1 && slide.run('!!voiceWarm'), 'warm connection');
  armLibrary(slide);
  pressButton(slide, 'pointerdown', { pointerId: 3, clientY: 400 });
  await until(() => slide.shared.mics === 1, 'slide press opens the microphone');
  pressButton(slide, 'pointermove', { pointerId: 3, clientY: 300 });
  pressButton(slide, 'pointerup', { pointerId: 3, clientY: 300 });
  await tick();
  assert.equal(slide.shared.mics, 1);
  assert.ok(slide.shared.stops >= 1);
  assert.equal(slide.shared.opened || 0, 0, 'sliding up cancels without the sheet');
  assert.equal(slide.run('voiceSession'), null);
  assert.equal(slide.shared.saved || 0, 0);
  assert.equal(slide.shared.notices.some(msg => String(msg).includes('说得太短了')), false);

  const hidden = await preconnectFixture();
  await until(() => hidden.shared.posts.length === 1 && hidden.run('!!voiceWarm'), 'warm connection');
  armLibrary(hidden);
  pressButton(hidden, 'pointerdown', { pointerId: 9 });
  await until(() => hidden.shared.mics === 1, 'background press opens the microphone');
  const pending = hidden.timers.get(400);
  assert.equal(typeof pending, 'function');
  hidden.document.hidden = true;
  hidden.document.visibilityState = 'hidden';
  hidden.run('voiceOnHidden()');
  assert.equal(hidden.timers.has(400), false, 'leaving the page clears the uncommitted timer');
  assert.equal(hidden.run('voiceSession'), null);
  assert.equal(hidden.shared.opened || 0, 0);
  pending();
  assert.equal(hidden.run('voiceSession'), null);
  assert.equal(hidden.shared.opened || 0, 0, 'the cleared timer does not open the microphone or the sheet');

  const page = await preconnectFixture();
  await until(() => page.shared.posts.length === 1 && page.run('!!voiceWarm'), 'warm connection');
  armLibrary(page);
  pressButton(page, 'pointerdown', { pointerId: 11 });
  await until(() => page.shared.mics === 1, 'pagehide press opens the microphone');
  assert.equal(typeof page.timers.get(400), 'function');
  page.run('voiceOnPageHide()');
  assert.equal(page.timers.has(400), false);
  assert.equal(page.run('voiceSession'), null);
  assert.equal(page.shared.opened || 0, 0);

  const stay = await preconnectFixture();
  await until(() => stay.shared.posts.length === 1 && stay.run('!!voiceWarm'), 'warm connection');
  armLibrary(stay);
  pressButton(stay, 'pointerdown', { pointerId: 12 });
  await until(() => stay.shared.recorders === 1, 'a committed hold is already recording');
  stay.timers.get(400)();
  assert.equal(stay.run('libraryPress'), null);
  stay.document.hidden = true;
  stay.document.visibilityState = 'hidden';
  stay.run('voiceOnHidden()');
  assert.equal(stay.run('!!(voiceSession && !voiceSession.done)'), true, 'a hold past 400ms keeps recording in the background');
  assert.equal(stay.shared.opened || 0, 0);
});

test('录音库关着时，按下马上开麦，和现在的按住说话一样', async () => {
  const f = await preconnectFixture();
  await until(() => f.shared.posts.length === 1 && f.run('!!voiceWarm'), 'warm connection');
  f.run('state.recordingLibrary = false');
  pressButton(f, 'pointerdown', { pointerId: 4 });
  await until(() => f.shared.mics === 1, 'flag off starts the microphone on pointerdown');
  assert.equal(f.shared.posts.length, 1, 'the press still reuses the warm connection');
  assert.equal(f.run('!!voiceSession'), true);
  assert.equal(f.timers.has(400), false, 'the library delay is not armed when the flag is off');
});


test('录课时暂停预连，点大按钮只回到课程，结束后恢复预连', async () => {
  const f = await preconnectFixture();
  await until(() => f.shared.posts.length === 1 && f.run('!!voiceWarm'), 'warm connection');
  armLibrary(f);
  f.run("state.lectureActive = true; window.dispatchEvent(new Event('haoduoyu:lecture-change'))");
  assert.equal(f.run('!!voiceWarm || voicePreconnectOn()'), false);
  pressButton(f, 'pointerdown');
  pressButton(f, 'pointerup');
  assert.equal(f.shared.opened, 1);
  assert.equal(f.shared.mics, 0);
  assert.equal(f.run('!!voiceSession'), false);
  f.run("state.lectureActive = false; window.dispatchEvent(new Event('haoduoyu:lecture-change'))");
  await until(() => f.shared.posts.length === 2 && f.run('!!voiceWarm'), 'warm connection after lecture');
});

test('打开录音面板时不能顺带点中新弹出的开始按钮，第二次按下和键盘仍可用', async () => {
  const {guardPanelTap} = await import('../web/native-lecture.mjs');
  const layer = new EventTarget();
  guardPanelTap(layer);
  let started = 0;
  layer.addEventListener('click', () => started++);
  const click = detail => layer.dispatchEvent(new CustomEvent('click', {detail, cancelable:true}));
  assert.equal(click(1),false);
  assert.equal(started,0);
  assert.equal(click(0),true);
  assert.equal(started,1);
  layer.dispatchEvent(new Event('pointerdown'));
  assert.equal(click(1),true);
  assert.equal(started,2);
});

// 2026-12-14：话筒搬进编辑框那一行后，只有点开「＋」才看得见它，预连来不及。
const offScreen = f => f.shared.observer.cb([{ isIntersecting: false, intersectionRatio: 0 }]);
const onScreen = f => f.shared.observer.cb([{ isIntersecting: true, intersectionRatio: 1 }]);

test('话筒看不见也预连（它平时收在页面里）：编辑框收起不拆，哪一页都一样；连不上不会反复重试；开关关掉回到原样', async () => {
  const f = await preconnectFixture();
  await until(() => f.shared.posts.length === 1 && f.run('!!voiceWarm') && f.shared.observer, 'warm connection');
  offScreen(f); // 话筒收在页面里，看不见
  assert.equal(f.run('!!voiceWarm'), true, '备好的连接留着');
  assert.equal(f.shared.peers[0].connectionState, 'connected');
  f.run('voiceDock(null); voiceDock(null); voiceScheduleWarm()');
  await tick(); await tick();
  assert.equal(f.shared.posts.length, 1, '页面重画不会再连一条');
  await f.run('voiceStart({clientY: 80, pointerId: 1})');
  assert.equal(f.shared.posts.length, 1, '按下直接用备好的连接');
  assert.equal(f.run('voiceSession.warm === true && voiceSession.live === true'), true);

  // 存好、编辑框收起（话筒又看不见了）：下一次的连接照样备上。
  const again = await preconnectFixture();
  await until(() => again.shared.posts.length === 1 && again.run('!!voiceWarm') && again.shared.observer, 'warm connection');
  offScreen(again);
  again.run('voiceAllowWarm(); voiceCancelWarm(); voiceScheduleWarm()');
  await until(() => again.shared.posts.length === 2 && again.run('!!voiceWarm'), 'the next connection is prepared with the button hidden');

  // 打开 App 时在别的页面（比如待办）：也备好，和话筒还浮在每一页上时一样。
  const elsewhere = await preconnectFixture({ holdOpen: true });
  await until(() => elsewhere.shared.posts.length === 1 && elsewhere.shared.observer, 'handshake started');
  elsewhere.run("state.page = 'todos'");
  offScreen(elsewhere);
  elsewhere.shared.openChannel();
  await until(() => elsewhere.run('!!voiceWarm'), 'prepared on another page');
  assert.equal(elsewhere.shared.peers[0].connectionState, 'connected');
  assert.equal(elsewhere.shared.mics, 0, '没开麦');

  const failing = await preconnectFixture({ statusReason: 'S0' });
  await until(() => failing.shared.posts.length === 1 && failing.run('voiceWarming === false') && failing.shared.observer, 'the first attempt failed');
  offScreen(failing);
  failing.run('voiceDock(null); voiceDock(null); voiceTouchNotes(); voiceTouchNotes()');
  await tick(); await tick();
  assert.equal(failing.shared.posts.length, 1, '连不上时，页面重画和手指触碰都不会一遍遍重试');

  const off = await preconnectFixture();
  off.run('VOICE_WARM_BUTTON_HIDDEN = false');
  await until(() => off.shared.posts.length === 1 && off.run('!!voiceWarm') && off.shared.observer, 'warm connection');
  offScreen(off);
  assert.equal(off.run('voiceWarm'), null, '开关关掉：话筒看不见就拆，和原来一样');
  assert.equal(off.shared.peers[0].connectionState, 'closed');
  off.run('voiceScheduleWarm(); voiceTouchNotes()');
  await tick(); await tick();
  assert.equal(off.shared.posts.length, 1);
});

test('空闲到点断开后：点开编辑框或在碎碎念页上动手就重新备好；已有的连接顺延 2 分钟', async () => {
  const idle = f => { const ms = [...f.timers.keys()].find(key => key >= 100000); f.timers.get(ms)(); };
  const f = await preconnectFixture();
  await until(() => f.shared.posts.length === 1 && f.run('!!voiceWarm') && f.shared.observer, 'warm connection');
  offScreen(f);
  idle(f);
  assert.equal(f.run('voiceWarm === null && voiceWarmHold === true'), true);
  f.run('voiceDock(null)');
  await tick(); await tick();
  assert.equal(f.shared.posts.length, 1, '没人碰页面时不会自己重连');
  f.run('voiceTouchNotes()');
  await until(() => f.shared.posts.length === 2 && f.run('!!voiceWarm'), 'a touch on the notes page prepares it again');
  f.run('voiceTouchNotes(); voiceTouchNotes()');
  await tick(); await tick();
  assert.equal(f.shared.posts.length, 2, '已经备好就不再连');
  assert.equal(f.shared.mics, 0, '全程没开麦');

  idle(f);
  assert.equal(f.run('voiceWarm'), null);
  onScreen(f); // 点开了编辑框
  await until(() => f.shared.posts.length === 3 && f.run('!!voiceWarm'), 'opening the editor prepares it again');

  // 连接还在时点开编辑框：不新连，只把 2 分钟重新算起。
  f.run('voiceWarm.readyAt -= 110000; voiceWarmDeadline -= 110000');
  offScreen(f); onScreen(f);
  assert.equal(f.shared.posts.length, 3);
  assert.equal(f.run('Date.now() - voiceWarm.readyAt < 1000 && voiceWarmDeadline - Date.now() > 110000'), true);
  assert.equal(f.run('voiceWarmReady()'), true);

  const away = await preconnectFixture();
  await until(() => away.shared.posts.length === 1 && away.run('!!voiceWarm') && away.shared.observer, 'warm connection');
  offScreen(away);
  idle(away);
  away.run("state.page = 'todos'; voiceTouchNotes()");
  await tick(); await tick();
  assert.equal(away.shared.posts.length, 1, '在别的页面上动手不预连');
});

test('每次说话留一条不带文字的记录：哪条路、哪个模型、各段几秒，写成一行大白话', async () => {
  const hear = (f, event) => f.shared.peers.at(-1).channel.dispatchEvent(
    Object.assign(new Event('message'), { data: JSON.stringify(event) }));
  const take = async (f, answer) => {
    armLibrary(f);
    pressButton(f, 'pointerdown');
    await until(() => f.run('!!(voiceSession && voiceSession.live)'), 'live captions');
    pressButton(f, 'pointerup');
    hear(f, answer);
    hear(f, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'one', delta: '合成字幕' });
    f.run('voiceSession.startedAt -= 2000; voiceSession.recordingAt -= 2000; voiceSession.liveAt -= 2000; voiceSession.chunks.push(new Blob(["audio"]))');
    pressButton(f, 'pointerdown', { pointerId: 8 });
    hear(f, { type: 'input_audio_buffer.committed', item_id: 'one' });
    hear(f, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'one', transcript: '合成字幕。' });
    await until(() => f.shared.saved === 1 && f.run('!voiceSession'), 'saved');
    return JSON.parse(JSON.stringify(f.window.__haoduoyuVoiceTakes));
  };

  const warm = await preconnectFixture();
  await until(() => warm.shared.posts.length === 1 && warm.run('!!voiceWarm'), 'warm connection');
  const [one] = await take(warm, { type: 'session.updated' });
  assert.equal(one.path, 'warm');
  assert.equal(one.model, 'live');
  assert.equal(one.live, 'connected');
  assert.equal(one.result, 'saved');
  assert.equal(one.app, '5.2.7');
  assert.equal(one.retranscribeMs, null, '预连好、字幕准时，不用整段重转');
  for (const key of ['micMs', 'liveMs', 'firstTextMs', 'spokeMs', 'finalsMs', 'saveMs'])
    assert.equal(Number.isFinite(one[key]), true, key + ' 有数');
  assert.equal(JSON.stringify(one).includes('合成字幕'), false, '记录里没有说的话');
  const line = warm.run(`voiceTakeText(${JSON.stringify(one)})`);
  assert.match(line, /连接提前备好了 · 边说边出字的新模型/);
  assert.match(line, /出第一个字/);
  assert.match(line, /已存好$/);

  const refused = await preconnectFixture();
  await until(() => refused.shared.posts.length === 1 && refused.run('!!voiceWarm'), 'warm connection');
  const [two] = await take(refused, { type: 'error', error: { type: 'invalid_request_error', code: 'model_not_found' } });
  assert.equal(two.model, 'refused');
  assert.equal(two.modelCode, 'model_not_found');
  assert.match(refused.run(`voiceTakeText(${JSON.stringify(two)})`), /新模型没换成（model_not_found），用的是老模型/);

  // 按下才连：字幕接上得晚，存之前整段重转，这一段也记下来。
  const cold = await preconnectFixture({ flag: false });
  cold.run(`fetch = (previous => async (url, init) => url === '/api/v1/speech/transcribe'
    ? Response.json({ data: { text: '合成字幕。' } }) : previous(url, init))(fetch)`);
  armLibrary(cold);
  pressButton(cold, 'pointerdown');
  await until(() => cold.run('!!(voiceSession && voiceSession.live)'), 'fresh live captions');
  pressButton(cold, 'pointerup');
  hear(cold, { type: 'session.updated' });
  cold.run('voiceSession.startedAt -= 2000; voiceSession.recordingAt -= 2000; voiceSession.chunks.push(new Blob(["audio"]))');
  pressButton(cold, 'pointerdown', { pointerId: 8 });
  hear(cold, { type: 'input_audio_buffer.committed', item_id: 'one' });
  hear(cold, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'one', transcript: '字幕。' });
  await until(() => cold.shared.saved === 1 && cold.run('!voiceSession'), 'saved');
  const [three] = JSON.parse(JSON.stringify(cold.window.__haoduoyuVoiceTakes));
  assert.equal(three.path, 'cold');
  assert.equal(three.model, 'live');
  assert.equal(Number.isFinite(three.retranscribeMs), true);
  assert.match(cold.run(`voiceTakeText(${JSON.stringify(three)})`), /按下才连 · 边说边出字的新模型.*整段重转/);

  const failed = { at: '2026-12-14T04:13:18.000Z', web: '102', path: 'cold', model: 'none', live: 'failed', reason: 'D1',
    spokeMs: 15400, retranscribeMs: 3100, saveMs: 5200, result: 'saved' };
  assert.match(cold.run(`voiceTakeText(${JSON.stringify(failed)})`), /^网站 102 · \d\d:\d\d · 按下才连 · 字幕没连上（D1） · 说话时没出字 · 录了 15\.4 秒 · 整段重转 3\.1 秒 · 保存 5\.2 秒 · 已存好$/);
});
