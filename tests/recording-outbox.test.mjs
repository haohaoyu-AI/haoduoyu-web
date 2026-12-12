import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendSource} from './frontend-client.mjs';

function memoryDb() {
  const rows = new Map();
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
                put(row) { rows.set(row.id, row); },
                delete(id) { rows.delete(id); },
                getAll() {
                  const req = { result: [...rows.values()], onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess && req.onsuccess());
                  return req;
                },
              };
            },
          };
          queueMicrotask(() => tx.oncomplete && tx.oncomplete());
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
  return { rows, indexedDB };
}

async function client() {
  const store = memoryDb();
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

test('开始录课交给手机后提前返回，两节课都能开始，日记开关不影响第二次', async () => {
  for (const diaryPage of [false,true]) {
    const {run,shared} = await client();
    run(`init_recording_library();
      Object.assign(state,{recordingLibrary:true,diaryPage:${diaryPage},lectureScope:'phone'});
      document.getElementById = document.querySelector = () => null;
      paintSheet = () => {};
      savedMode = () => 'long';
      setTimeout = fn => fn();
      if (typeof hasLectureBridge === 'function') {
        hasLectureBridge = () => true;
        lectureCommand = action => shared.calls.push(action);
      }`);
    // 独立日记分支还没有手机桥，模拟其在选好模式后的提前返回。合入长录音后直接走真实分支。
    if (!run("typeof hasLectureBridge === 'function'")) {
      const code = run('startRecording.toString()').replace(/rememberMode\(\w+\.mode\);/,
        "$& shared.calls.push('start'); return;");
      assert.match(code,/shared.calls.push/);
      run(code);
    }
    for (let n=1;n<=2;n++) {
      await run('openSheet(); startRecording()');
      assert.equal(run('starting'),false,'手机接管后不能占着网页麦克风的启动锁');
      // 手机还会发 snapshot 核对状态，只数真正送给录音机的开始命令。
      assert.equal(shared.calls.filter(action => action === 'start').length,n);
      run('closeSheet()');
    }
  }
});

test('已有录音库等到日记开关后重画，筛选时不漏掉只在手机上的录音', async () => {
  const {run,shared} = await client();
  run(`init_recording_library();
    state.recordingLibrary = true;
    const section = {dataset:{}}, notesRoot = {querySelector:() => section};
    paintShell = () => shared.calls.push(state.diaryPage);
    paintList = applyDetailChrome = refresh = () => {};
    libraryDays = () => [{day:'2026-12-12',items:[{id:'only-phone',mode:'long',source:'app',business_day:'2026-12-12'}]}];
    render(notesRoot); render(notesRoot);`);
  assert.equal(run("visibleGroups()[0].items[0].id"),'only-phone');
  run("state.diaryPage = true; render(notesRoot); render(notesRoot); ui.filter = 'long';");
  assert.equal(run("visibleGroups()[0].items[0].id"),'only-phone');
  assert.deepEqual(shared.calls,[false,true]);
  assert.equal(run("ui.source = 'dedao'; visibleGroups().length"),0);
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
