import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendSource} from './frontend-client.mjs';

function memoryDb() {
  const rows = new Map(), memory = { rows, full: false };
  const indexedDB = {
    open() {
      const request = { result: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      const db = {
        close() {},
        createObjectStore() {},
        transaction() {
          const tx = {
            oncomplete: null,
            onerror: null,
            objectStore() {
              return {
                put(row) { if (memory.full) tx.failed = true; else rows.set(row.id, { ...row }); },
                delete(id) { rows.delete(id); },
                getAll() {
                  const req = { result: [...rows.values()], onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess && req.onsuccess());
                  return req;
                },
              };
            },
          };
          queueMicrotask(() => tx.failed ? tx.onabort?.() : tx.oncomplete?.());
          return tx;
        },
      };
      request.result = db;
      queueMicrotask(() => {
        request.onupgradeneeded && request.onupgradeneeded();
        request.onsuccess && request.onsuccess();
      });
      return request;
    },
  };
  return Object.assign(memory, { indexedDB });
}

async function client(store = memoryDb()) {
  const shared = { calls: [] };
  const context = vm.createContext({
    window: new EventTarget(), document: { hidden: false, visibilityState: 'visible', addEventListener() {}, documentElement: { classList: { add() {} } } },
    location: { href: 'http://localhost/' },
    setTimeout(fn) { return { fn }; }, clearTimeout() {}, clearInterval() {},
    crypto, Blob, CustomEvent, EventTarget, Event, queueMicrotask, AbortController,
    URL, URLSearchParams, Response, Headers, structuredClone, indexedDB: store.indexedDB, shared,
    navigator: {}, console: { info() {}, log() {}, warn() {}, error() {} },
  });
  vm.runInContext(await frontendSource(), context);
  const run = code => vm.runInContext(code, context);
  run(`state.me = { id: 'owner', csrfToken: 'test' };
    window.OfflineAudioContext = class { async decodeAudioData() {
      return { sampleRate: 8000, numberOfChannels: 1, getChannelData: () => new Float32Array(8000) };
    } };
    api = async (path, options) => { shared.calls.push({ path, body: options?.body, method: options && options.method || 'GET' }); return { id: 'rec' }; };
    fetch = async (url, init) => {
      shared.calls.push({ path: String(url), level: init.headers['X-Segment-Max-Rms'], speech: init.headers['X-Segment-Speech-Result'],
        bytes: init.body && await init.body.text(), method: init && init.method || 'GET' });
      if (url.endsWith('/speech/transcribe')) return Response.json(shared.speechResponse || {data:{text:'测试'}});
      if (shared.failUpload) return Response.json({ error: { message: 'offline' } }, { status: 502 });
      return Response.json({ data: { status: 'done' } });
    };`);
  return { run, shared, rows: store.rows };
}

test('随手记有文字待保存时显示待确认，保留自定义标题和未转写提示', async () => {
  const app = await client();
  assert.equal(app.run("itemTitle({ mode: 'note', status: 'failed', confirmation: 'save-note' })"), '随手记（待确认）');
  assert.equal(app.run("itemTitle({ mode: 'note', status: 'failed', confirmation: 'save-note', title: '购物清单' })"), '购物清单');
  assert.equal(app.run("itemTitle({ mode: 'note', status: 'failed' })"), '随手记（还没转成文字）');
});

test('offline reupload posts finish only after every segment is stored', async () => {
  const app = await client();
  const blob = new Blob(['webm'], { type: 'audio/webm' });
  app.rows.set('rec:1', { id: 'rec:1', recordingId: 'rec', seq: 1, blob, startMs: 0, durationMs: 1000, localOnly: false });
  app.rows.set('rec:finish', { id: 'rec:finish', recordingId: 'rec', finish: true, localOnly: false });
  app.shared.failUpload = true;
  await app.run('flushOutbox()');
  assert.deepEqual(app.shared.calls.map(call => call.path), ['/api/v1/recordings/rec/segments/1']);
  assert.equal(app.rows.has('rec:finish'), true, 'a failed segment keeps the finish marker');
  assert.equal(app.rows.has('rec:1'), true);

  app.shared.calls.length = 0;
  app.shared.failUpload = false;
  await app.run('flushOutbox()');
  assert.deepEqual(app.shared.calls.map(call => call.method + ' ' + call.path), [
    'PUT /api/v1/recordings/rec/segments/1',
    'POST /recordings/rec/finish',
  ]);
  assert.equal(app.shared.calls.find(call => call.method === 'PUT').level, '0');
  assert.equal(app.rows.size, 0);
});

test('the level check keeps a short audible passage inside a quiet recording', async () => {
  const app = await client();
  const levels = await app.run(`(async () => {
    init_recording_library();
    const samples = new Float32Array(80000).fill(0.0002);
    window.OfflineAudioContext = class {
      async decodeAudioData() { return { sampleRate: 8000, numberOfChannels: 1, getChannelData: () => samples }; }
    };
    const blob = new Blob(['test input']);
    const quiet = await recordingLevel(blob);
    samples.fill(0.015, 72000, 72800);
    return [quiet, await recordingLevel(blob), await recordingActivity(blob)];
  })()`);
  assert.ok(levels[0] < 0.002);
  assert.ok(levels[1] > 0.002);
  assert.equal(levels[2].voicedMs, 100);
  assert.equal(levels[2].endMs, 9100);
});

test('silent note skips speech recognition and keeps its measured level through offline replay', async () => {
  const app = await client();
  app.shared.failUpload = true;
  await assert.rejects(app.run(`(async () => {
    init_recording_library();
    await finishLibraryNote({startedAt: Date.now()}, new Blob(['audio'], {type:'audio/webm'}), 8000, 0);
  })()`));
  const [row] = app.rows.values();
  assert.equal(row.level, 0);
  assert.deepEqual(app.shared.calls.map(call => call.path), ['/recordings', '/api/v1/recordings/' + row.recordingId + '/segments/1']);
  app.shared.failUpload = false;
  await app.run('flushOutbox()');
  assert.equal(app.shared.calls.at(-1).level, '0');
  assert.equal(app.rows.size, 0);
});

test('电脑断网结束时，原声入本地队列后才提示中文自动补传', async () => {
  const app = await client();
  app.run("init_recording_library(); fetch = async () => {throw new TypeError('Failed to fetch')};");
  const blob = new Blob(['original']);
  await assert.rejects(app.run("uploadOrKeep({id:'rec',mode:'diary',startedAt:1},1,new Blob(['original']),0,8000,0.01)"),
    /录音已留在这台设备上，联网后会自动补传/);
  assert.equal(await app.rows.get('rec:1').blob.text(), await blob.text());
});

async function recordingClient(mode) {
  const app = await client();
  app.shared.mode = mode;
  app.run(`init_recording_library();
    toast = () => {}; refresh = async () => {};
    document.getElementById = () => null;
    monitorRecording = () => () => 0.004;
    MediaRecorder = class extends EventTarget {
      start() {
        if (shared.disconnected) throw new Error('麦克风断开');
        this.state = 'recording';
      }
      disconnect() {
        shared.disconnected = true;
        this.state = 'inactive';
      }
      deliverFinalAudio() {
        this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(['utterance']) }));
        this.dispatchEvent(new Event('stop'));
      }
    };
    rec = { mode: shared.mode, id: shared.mode === 'note' ? '' : 'rec', startedAt: Date.now(),
      seq: 0, savedMs: 0, pausedTotal: 0, contentType: 'audio/webm', stream: { getTracks: () => [] } };
    beginSlice(rec);
    rec.recorder.disconnect();`);
  return app;
}

test('麦克风断开后结束仍保存最后一段', async () => {
  for (const mode of ['note', 'diary', 'long']) {
    const app = await recordingClient(mode);
    const stopping = app.run('stopRecording()');
    await Promise.resolve();
    app.run('rec.recorder.deliverFinalAudio()');
    await stopping;
    assert.equal(app.run('rec'), null, mode);
    assert.deepEqual(app.shared.calls.filter(call => call.method === 'PUT').map(call => call.bytes), ['utterance'], mode);
    if (mode !== 'note') assert.equal(app.shared.calls.at(-1).path, '/recordings/rec/finish', mode);
  }
});

test('手机上从录音库存好随手记，碎碎念页马上重读；电脑宽度的网页照旧', async () => {
  const cases = [
    { app: true, wide: false, shown: ['note-1'] }, { app: true, wide: true, shown: ['note-1'] },
    { app: false, wide: false, shown: ['note-1'] }, { app: false, wide: true, shown: [] },
    { app: true, wide: false, unsaved: true, shown: [] },
  ];
  for (const { app: inApp, wide, unsaved, shown } of cases) {
    const app = await recordingClient('note');
    app.shared.shown = [];
    app.run(`init_daily_notes_controller();
      ${inApp ? "window.HaoduoyuApp = { version: '5.2.7' };" : ''}
      window.matchMedia = () => ({ matches: ${wide} });
      showRecordedNote = async id => { shared.shown.push(id); };
      finishLibraryNote = async () => (${unsaved ? "{ status: 'failed' }" : "{ status: 'done', note_entry_id: 'note-1' }"});
      rec.recorder.deliverFinalAudio();`);
    await app.run('stopRecording()');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(app.shared.shown, shown, JSON.stringify({ inApp, wide, unsaved }));
  }
});

test('切段时麦克风断开仍只上传一次并结束', async () => {
  const app = await recordingClient('long');
  app.run('rec.recorder.deliverFinalAudio(); rec.rotate.fn()');
  await app.run('rec.rotating.catch(() => {})');
  // 等定时器错误触发的保存完成。在此期间再按结束也不能传两次。
  await app.run('stopRecording()');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.run('rec'), null);
  assert.deepEqual(app.shared.calls.map(call => call.path), ['/api/v1/recordings/rec/segments/1', '/recordings/rec/finish']);
  assert.equal(app.shared.calls[0].bytes, 'utterance');
});

test('Google 判空在补传后仍保留，轻声识别出的文字照常保存', async () => {
  const app = await client();
  const finish = `finishLibraryNote({startedAt: Date.now()}, new Blob(['audio'], {type:'audio/webm'}), 8000, 0.004)`;
  app.run('init_recording_library()');
  app.shared.speechResponse = { data: { text: '' } };
  app.shared.failUpload = true;
  await assert.rejects(app.run(finish));
  assert.equal(app.rows.values().next().value.noSpeech, true);
  app.shared.failUpload = false;
  await app.run('flushOutbox()');
  for (const upload of app.shared.calls.filter(call => call.method === 'PUT')) {
    assert.equal(upload.level, '0.004');
    assert.equal(upload.speech, 'empty');
  }
  for (const [response,expected] of [[{data:{text:'轻声记一句'}},'轻声记一句'], [{},undefined]]) {
    app.shared.calls.length = 0;
    app.shared.speechResponse = response;
    await app.run(finish);
    assert.equal(app.shared.calls.find(call => call.path === '/recordings').body.transcript, expected);
    assert.equal(app.shared.calls.at(-1).speech, undefined, '只有识别成功且无文字才标记为没听到说话');
  }
});

test('offline audio still uploads when the browser cannot measure volume; an invalid receipt retains the original', async () => {
  const app = await client();
  app.run("init_recording_library(); window.OfflineAudioContext = undefined; const realFetch = fetch; fetch = async () => new Response('<html>login</html>');");
  const blob = new Blob(['original'], {type:'audio/webm'});
  app.rows.set('rec:1', {id:'rec:1', recordingId:'rec', mode:'note', seq:1, blob, localOnly:false});
  await app.run('flushOutbox()');
  assert.equal(await app.rows.get('rec:1').blob.text(), 'original');
  app.run('fetch = realFetch');
  await app.run('flushOutbox()');
  assert.equal(app.rows.size, 0);
  assert.equal(app.shared.calls.at(-1).bytes, 'original');
});

test('switching playback segments waits for the new file and keeps the speed', async () => {
  const app = await client();
  const seen = app.run(`(() => {
    init_recording_library();
    ui.speed = 1.5;
    const audio = {
      dataset: { seq: '1' }, readyState: 1, currentTime: 12, playbackRate: 1, defaultPlaybackRate: 1,
      src: '/api/v1/recordings/rec/segments/1/audio', listeners: {},
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(item => item !== fn); },
    };
    const detail = { id: 'rec', segments: [{ seq: 1, start_ms: 0 }, { seq: 2, start_ms: 300000 }] };
    armPlayback(audio, detail, 400000);
    const stale = (audio.listeners.loadedmetadata || [])[0];
    const afterSwitch = { src: audio.src, seq: audio.dataset.seq, currentTime: audio.currentTime, waiting: (audio.listeners.loadedmetadata || []).length, defaultPlaybackRate: audio.defaultPlaybackRate };
    audio.playbackRate = audio.defaultPlaybackRate;
    for (const fn of [...(audio.listeners.loadedmetadata || [])]) fn();
    const afterMeta = { currentTime: audio.currentTime, playbackRate: audio.playbackRate };
    audio.currentTime = 0;
    armPlayback(audio, detail, 310000);
    const same = audio.currentTime;
    armPlayback(audio, detail, 0);
    audio.currentTime = 3;
    stale();
    const staleTime = audio.currentTime;
    document.getElementById = id => id === 'rl-audio' ? audio : null;
    document.querySelector = () => null;
    cycleSpeed();
    return { afterSwitch, afterMeta, same, staleTime, speed: ui.speed, playbackRate: audio.playbackRate, defaultPlaybackRate: audio.defaultPlaybackRate };
  })()`);
  assert.equal(seen.afterSwitch.src, '/api/v1/recordings/rec/segments/2/audio');
  assert.equal(seen.afterSwitch.seq, '2');
  assert.equal(seen.afterSwitch.currentTime, 12, 'the old segment is not seeked when the source changes');
  assert.equal(seen.afterSwitch.waiting, 1);
  assert.equal(seen.afterSwitch.defaultPlaybackRate, 1.5);
  assert.equal(seen.afterMeta.currentTime, 100);
  assert.equal(seen.afterMeta.playbackRate, 1.5);
  assert.equal(seen.same, 10, 'a seek inside the current segment can move immediately');
  assert.equal(seen.staleTime, 3, 'a listener from the previous segment does not move the new one');
  assert.equal(seen.speed, 2);
  assert.equal(seen.playbackRate, 2);
  assert.equal(seen.defaultPlaybackRate, 2);
});

test('a fully offline list still shows recordings that have not uploaded', async () => {
  const app = await client();
  const blob = new Blob(['webm'], { type: 'audio/webm' });
  app.rows.set('rec:1', { id: 'rec:1', recordingId: 'rec', seq: 1, blob, startMs: 0, durationMs: 1000, localOnly: false, text: '没传上去的一句' });
  app.shared.failUpload = true;
  const html = await app.run(`(() => {
    init_recording_library();
    api = async () => { throw new Error('offline'); };
    const list = { innerHTML: '' };
    const root = {
      hidden: true,
      classList: { toggle() {} },
      querySelectorAll() { return []; },
      querySelector(sel) {
        if (sel === '.rl-list') return list;
        if (sel === '.rl-pane') return { innerHTML: '' };
        return null;
      },
    };
    document.querySelector = sel => sel === '#notes-recordings' ? root : null;
    document.querySelectorAll = () => [];
    window.matchMedia = () => ({ matches: false });
    return refresh(false).then(() => list.innerHTML);
  })()`);
  assert.match(html, /还没传上去/);
  assert.equal(app.run('ui.days[0].items[0].id'), 'rec');
  assert.equal(app.run('ui.days[0].items[0].localPending'), true);
  assert.equal(app.rows.has('rec:1'), true, 'the failed upload stays on the device');
});

test('按住说话的原声归档中切换账号，不展示或补传给新账号', async () => {
  const app = await client();
  await app.run(`init_recording_library(); state.recordingLibrary = true; refresh = async () => {};
    const sendBeforeSwitch = api;
    api = async () => { state.me.id = 'other'; };
    archiveHeld({blob:new Blob(['test']), startedAt:1, durationMs:1000, text:'合成终稿', noteId:'note'})`);
  assert.equal(app.rows.size, 1);
  assert.equal((await app.run('localCards()')).length, 0);
  await app.run('api = sendBeforeSwitch; flushOutbox()');
  assert.equal(app.shared.calls.length, 0);
  await app.run("state.me.id = 'owner'; flushOutbox()");
  assert.equal(app.shared.calls[0].body.note_entry_id, 'note');
  assert.equal(app.shared.calls[1].bytes, 'test');
  assert.equal(app.rows.size, 0);
});

// 大按钮录完那一下：真正的收尾、留存、碎碎念保存和补传，只有网络、麦克风和时钟是假的。
async function voiceClient(store, { text = '', tap = true, ageMs = 8000 } = {}) {
  const app = await client(store);
  Object.assign(app.shared, { text, tap, ageMs, notices: [], offline: true });
  app.run(`document.querySelector = () => null; init_daily_notes_controller(); init_recording_library(); install(); state.recordingLibrary = true;
    voicePaint = voiceScheduleWarm = haptic = () => {}; refresh = async () => {}; navigate = async () => {};
    toast = message => { shared.notices.push(message); };
    const online = fetch, onlineApi = api;
    fetch = async (...args) => { if (shared.offline) throw new TypeError('Failed to fetch'); return online(...args); };
    api = async (...args) => { if (shared.offline) throw Object.assign(new Error('断网'), { code: 'NETWORK_UNAVAILABLE' }); return onlineApi(...args); };
    const take = () => {
      voiceSession = voiceCreateSession();
      Object.assign(voiceSession, { tap: shared.tap, stream: { getTracks: () => [] }, chunks: [new Blob(['原声'], { type: 'audio/webm' })],
        startedAt: Date.now() - shared.ageMs, recordingAt: Date.now() - shared.ageMs });
      if (shared.text) { voiceSession.order.push('one'); voiceSession.finals.set('one', shared.text); }
    };
    take();`);
  app.paths = () => app.shared.calls.map(call => call.method + ' ' + call.path.replace(/[0-9a-f-]{36}/g, 'ID'));
  return app;
}

test('没出字幕又断网，再点一下后原声留在本机；联网后只补传一次，重开也不重复', async () => {
  for (const tap of [true, false]) {
    const store = memoryDb(), app = await voiceClient(store, { tap });
    await app.run('voiceFinish(false)');
    assert.equal(app.run('voiceSession'), null);
    assert.equal(store.rows.size, 1, '原声没有随会话一起清掉');
    const [row] = store.rows.values();
    assert.equal(await row.blob.text(), '原声');
    assert.equal(row.noteId, undefined);
    assert.match(app.shared.notices.join(''), /原声已留在这台设备上/);
    await app.run('flushOutbox()');
    assert.equal(store.rows.size, 1, '还断着网就继续留着');
    const reopened = await voiceClient(store);
    reopened.shared.offline = false;
    await reopened.run('flushOutbox()');
    await reopened.run('flushOutbox()');
    assert.deepEqual(reopened.paths(), ['POST /recordings', 'PUT /api/v1/recordings/ID/segments/1']);
    assert.equal(reopened.shared.calls[0].body.id, row.recordingId);
    assert.equal(reopened.shared.calls[1].bytes, '原声');
    assert.equal(store.rows.size, 0);
  }
});

test('等转写时页面被关掉，重开后补传原声；已有文字的只归档到原来那条碎碎念', async () => {
  const waiting = memoryDb(), first = await voiceClient(waiting);
  first.run('fetch = () => new Promise(() => {}); void voiceFinish(false)');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(waiting.rows.size, 1, '等网络之前就留好了');
  first.shared.offline = false;
  await first.run('flushOutbox()');
  assert.deepEqual(first.paths(), [], '这一页还在处理，不抢着补传');
  assert.equal((await first.run('localCards()')).length, 0);

  const store = memoryDb(), app = await voiceClient(store, { text: '合成字幕' });
  app.run(`saveVoiceNote = async (text, held) => { await recordingLibraryHooks().linkVoice(held.id, text, 'note-1'); return 'draft'; }`);
  await app.run('voiceFinish(false)');
  app.shared.offline = false;
  await app.run('flushOutbox()');
  assert.deepEqual(app.paths(), [], '文字还没确认，先不归档');
  const reopened = await voiceClient(store);
  reopened.shared.offline = false;
  await reopened.run('flushOutbox()');
  assert.deepEqual(reopened.paths(), ['POST /recordings', 'PUT /api/v1/recordings/ID/segments/1']);
  const { note_entry_id: noteId, transcript } = reopened.shared.calls[0].body;
  assert.deepEqual([noteId, transcript], ['note-1', '合成字幕'], '带着原来那条的编号，不会另写一条');
  assert.equal(store.rows.size, 0);
});

test('服务器听不出文字：点一下录的留着原声，按住说话仍不留；本机存不下时不卡住', async () => {
  for (const tap of [true, false]) {
    const store = memoryDb(), app = await voiceClient(store, { tap });
    app.shared.offline = false;
    app.shared.speechResponse = { data: { text: '' } };
    await app.run('voiceFinish(false)');
    assert.equal(app.run('voiceSession'), null);
    assert.match(app.shared.notices.join(''), /没有听清/);
    assert.equal(store.rows.size, tap ? 1 : 0);
    if (tap) assert.equal([...store.rows.values()][0].noSpeech, true);
  }
  const store = memoryDb(), app = await voiceClient(store);
  store.full = true;
  await app.run('voiceFinish(false)');
  assert.equal(app.run('voiceSession'), null);
  assert.deepEqual(app.shared.notices, ['录音没传上去，请检查网络后重试。']);
});

test('录满 10 分钟自动停，定时器晚了也按 10 分钟上报；到点同时手点只存一次', async () => {
  const store = memoryDb(), app = await voiceClient(store, { text: '合成字幕', ageMs: 600120 });
  app.shared.offline = false;
  app.shared.saved = [];
  app.run(`saveVoiceNote = async (text, held) => {
      shared.saved.push(held.durationMs);
      await recordingLibraryHooks().archiveHeld({ ...held, text, noteId: 'note-1' });
      return 'saved';
    };
    voiceSession.recorder = { state: 'inactive', mimeType: 'audio/webm' };
    const sendAudio = fetch;
    fetch = async (url, init) => { if (url.endsWith('/transcribe')) shared.sentMs = init.headers['X-Audio-Duration-Ms']; return sendAudio(url, init); };
    voiceArmLimit(voiceSession);`);
  const ending = app.run('voiceSession.limit.fn(); voiceFinish(false)');
  await ending;
  for (let i = 0; i < 50 && app.run('!!voiceSession'); i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(app.shared.saved, [600000]);
  assert.equal(app.shared.sentMs, '600000');
  assert.equal(app.shared.calls.find(call => call.path === '/recordings').body.duration_ms, 600000);
  assert.equal(app.shared.calls.filter(call => call.path === '/recordings').length, 1);
  assert.equal(store.rows.size, 0);

  app.run(`take(); voiceSession.recordingAt = Date.now() - 300; const waits = [], timer = setTimeout;
    setTimeout = (fn, ms) => { waits.push(ms); return timer(fn, ms); }; voiceArmLimit(voiceSession); shared.wait = waits[0]; setTimeout = timer;`);
  assert.ok(app.shared.wait <= 599700, '从开麦算起，不重新等足十分钟');
});
