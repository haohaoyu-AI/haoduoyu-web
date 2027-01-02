import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendSource} from './frontend-client.mjs';
import {memoryDb} from './memory-outbox.mjs';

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
      return Response.json({ data: { status: 'done', ...(shared.uploadData || {}) } });
    };`);
  return { run, shared, rows: store.rows };
}

// 独审第 2 条（手机浏览器）：面板里选的标签跟着待传的录音一起留着，补传上去、字进了碎碎念再贴。
function labelKit(app) {
  app.shared.labelled = []; app.shared.notices = []; app.shared.relabelOk = true;
  app.run(`init_recording_library(); init_daily_notes_controller();
    showRecordedNote = async id => { shared.labelled.push(['重读', id]); };
    relabelSavedNote = async (id, labels) => { shared.labelled.push([id, [...labels]]); return shared.relabelOk; };
    toast = message => shared.notices.push(message);`);
}
const sameRealm = value => JSON.parse(JSON.stringify(value)); // 页面那一侧造出来的数组，转成这边的再比
const noteWithLabels = labels => `finishLibraryNote({owner:voiceOwner(), startedAt: Date.now(), labels: ${JSON.stringify(labels)}},
  new Blob(['audio'], {type:'audio/webm'}), 8000, 0.2)`;

test('手机浏览器随手记断网：选的标签留在待传记录里，补传上去后贴到那条碎碎念上', async () => {
  for (const offlineAt of ['原声上传', '建档']) {
    const store = memoryDb(), app = await client(store);
    labelKit(app);
    if (offlineAt === '原声上传') app.shared.failUpload = true;
    else app.run(`var realApi = api; api = async () => { throw Object.assign(new Error('断网'), { code: 'NETWORK_UNAVAILABLE' }); };`);
    await assert.rejects(app.run(noteWithLabels(['读书', '家里'])));
    const [row] = app.rows.values();
    assert.deepEqual([...row.labels], ['读书', '家里'], offlineAt + '失败：标签跟原声、标题存在同一条待传记录里');
    assert.equal(row.title, '测试');
    assert.equal(app.shared.labelled.length, 0, '还没有碎碎念编号，先不贴');
    // 关掉重开：换一个全新的页面，只剩本机那份待传记录。
    const again = await client(store);
    labelKit(again);
    again.shared.uploadData = { note_entry_id: 'note-7' };
    await again.run('flushOutbox()');
    assert.equal(again.rows.size, 0, '补传完，待传记录清掉');
    assert.deepEqual(sameRealm(again.shared.labelled), [['重读', 'note-7'], ['note-7', ['读书', '家里']]], '用补传回执里的碎碎念编号贴上');
    assert.equal(again.shared.notices.length, 0);
    await again.run('flushOutbox()');
    assert.equal(again.shared.labelled.length, 2, '只贴一次');
  }
});

test('连着录两条、选不同标签，断网后各自补传，各贴各的；没选标签的不去贴', async () => {
  const app = await client();
  labelKit(app);
  app.shared.failUpload = true;
  await assert.rejects(app.run(noteWithLabels(['读书'])));
  await assert.rejects(app.run(noteWithLabels(['运动'])));
  await assert.rejects(app.run(noteWithLabels([])));
  const ids = [...app.rows.values()].map(row => row.recordingId);
  assert.deepEqual(sameRealm([...app.rows.values()].map(row => row.labels || null)), [['读书'], ['运动'], null]);
  app.shared.failUpload = false;
  app.run(`const sent = fetch; fetch = async (url, init) => {
    shared.uploadData = { note_entry_id: 'note-of-' + String(url).split('/').at(-3) };
    return sent(url, init);
  };`);
  await app.run('flushOutbox()');
  assert.deepEqual(sameRealm(app.shared.labelled).filter(([id]) => id !== '重读'),
    [['note-of-' + ids[0], ['读书']], ['note-of-' + ids[1], ['运动']]]);
});

test('补传后标签没贴成、或字还要等服务器转：明说，不悄悄丢', async () => {
  const app = await client();
  labelKit(app);
  app.shared.failUpload = true;
  await assert.rejects(app.run(noteWithLabels(['读书'])));
  app.shared.failUpload = false; app.shared.relabelOk = false; app.shared.uploadData = { note_entry_id: 'note-7' };
  await app.run('flushOutbox()');
  assert.deepEqual(sameRealm(app.shared.notices), ['标签没贴上。可以在碎碎念里这条上点「编辑」再贴。']);
  app.shared.notices.length = 0; app.shared.failUpload = true;
  await assert.rejects(app.run(noteWithLabels(['读书'])));
  app.shared.failUpload = false; app.shared.uploadData = { status: 'transcribing' };
  await app.run('flushOutbox()');
  assert.deepEqual(sameRealm(app.shared.notices), ['标签还没贴上。等字存进碎碎念后，在那条上点「编辑」再贴。']);
  assert.equal(app.rows.size, 0);
});

test('日记、长录音不带标签：先在随手记那格点过标签再换种类，也不会存进待传记录', async () => {
  const app = await client();
  labelKit(app);
  app.shared.failUpload = true;
  await assert.rejects(app.run(`uploadOrKeep({owner:voiceOwner(), id: 'rec', mode: 'diary', title: '', startedAt: 1, labels: ['读书'] }, 1, new Blob(['a']), 0, 1000, 0.2)`));
  assert.equal(app.rows.get('rec:1').labels, undefined);
});

test('随手记有文字待保存时显示待确认，保留自定义标题和未转写提示', async () => {
  const app = await client();
  assert.equal(app.run("itemTitle({ mode: 'note', status: 'failed', confirmation: 'save-note' })"), '随手记（待确认）');
  assert.equal(app.run("itemTitle({ mode: 'note', status: 'failed', confirmation: 'save-note', title: '购物清单' })"), '购物清单');
  assert.equal(app.run("itemTitle({ mode: 'note', status: 'failed' })"), '随手记（还没转成文字）');
});

// 点一下就录以后，锁屏录课从录音页顶上的「锁屏录长的」进（startLecture），不再走网页录音那条路。
test('开始录课交给手机后提前返回，两节课都能开始，日记开关不影响第二次', async () => {
  for (const diaryPage of [false,true]) {
    const {run,shared} = await client();
    run(`init_recording_library();
      Object.assign(state,{recordingLibrary:true,diaryPage:${diaryPage},lectureScope:'phone'});
      document.getElementById = document.querySelector = () => null;
      setTimeout = fn => fn();
      hasLectureBridge = () => true;
      lectureCommand = action => shared.calls.push(action);`);
    for (let n=1;n<=2;n++) {
      run('startLecture()');
      assert.equal(run('starting'),false,'手机接管后不能占着网页麦克风的启动锁');
      assert.equal(run('rec'),null,'网页这边不开麦');
      // 手机还会发 snapshot 核对状态，只数真正送给录音机的开始命令。
      assert.equal(shared.calls.filter(action => action === 'start').length,n);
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
  app.rows.set('rec:1', {owner: '["owner",false]', id: 'rec:1', recordingId: 'rec', seq: 1, blob, startMs: 0, durationMs: 1000, localOnly: false });
  app.rows.set('rec:finish', {owner: '["owner",false]', id: 'rec:finish', recordingId: 'rec', finish: true, localOnly: false });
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
    await finishLibraryNote({owner:voiceOwner(), startedAt: Date.now()}, new Blob(['audio'], {type:'audio/webm'}), 8000, 0);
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
  await assert.rejects(app.run("uploadOrKeep({owner:voiceOwner(),id:'rec',mode:'diary',startedAt:1},1,new Blob(['original']),0,8000,0.01)"),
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
    rec = { owner: voiceOwner(), mode: shared.mode, id: shared.mode === 'note' ? '' : 'rec', startedAt: Date.now(),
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
  const finish = `finishLibraryNote({owner:voiceOwner(), startedAt: Date.now()}, new Blob(['audio'], {type:'audio/webm'}), 8000, 0.004)`;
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
  app.rows.set('rec:1', {owner: '["owner",false]',id:'rec:1', recordingId:'rec', mode:'note', seq:1, blob, localOnly:false});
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

// 复用打包后的读端和实际事件处理器。媒体替身只记地址，不发出任何请求。
async function playback(source) {
  const {run,shared}=await client();
  shared.source=source;
  shared.audioPrefix='/api/v1/drive-archive/recordings/'+source+'/audio/';
  shared.notices=[];
  run(`init_recording_library(); init_diary_controller();
    const archiveId=shared.source;
    const files=[1,3].map(n=>({name:'音频-0'+n+'.m4a',url:shared.audioPrefix+'11111111-1111-4111-9111-11111111111'+n}));
    const row={id:archiveId,source:shared.source,date:'2026-12-11',category:'02-长录音',title:'合成录音',
      duration_ms:23000,transcript:'[0:06] 文字甲 [0:13] 文字乙',audio:files};
    const media=Object.assign(new EventTarget(),{isConnected:true,dataset:{},paused:true,currentTime:0,
      pause(){this.paused=true},async play(){this.paused=false;shared.calls.push(this.src)}});
    const meter=Object.assign(new EventTarget(),{setAttribute(k,v){this[k]=v},getAttribute(k){return this[k]},querySelector(){},
      style:{setProperty(k,v){this[k]=v}},contains:n=>n===meter,setPointerCapture(id){this.pointer=id},
      hasPointerCapture(id){return this.pointer===id},releasePointerCapture(){this.pointer=null},
      clientWidth:100,getBoundingClientRect(){return {left:0,width:this.clientWidth}},closest:()=>meter});
    const display={dataset:{},textContent:''};
    const pane={querySelector:q=>q==='#rl-audio' && pane.innerHTML.includes('id="rl-audio"') ? media : null};
    const playRoot={classList:{toggle(){}},querySelector:q=>q==='.rl-pane'?pane:q==='audio'?media:q==='.dj-play.is-on'?playRoot.active:null};
    const diaryView={data:{recordings:[]},root:playRoot};
    const diaryButton=idx=>Object.assign(new EventTarget(),{dataset:{index:String(idx)},classList:{
      add(){playRoot.active=diaryButtons[idx]},remove(){playRoot.active=null}},setAttribute(){},
      querySelector:q=>({'.rl-bar':meter,em:display,b:{textContent:'录音'},small:{},i:{}})[q]});
    const diaryButtons=[diaryButton(0),diaryButton(1)];
    const clickDiary=(i,x)=>playDiary(diaryView,diaryButtons[i],{target:x==null?diaryButtons[i]:meter,clientX:x});
    const messages={children:[],append(node){shared.notices.push(node.textContent)}};
    document.createElement=()=>({setAttribute(){}});
    window.matchMedia=()=>({matches:true});
    document.querySelectorAll=()=>[];
    document.getElementById=()=>media;
    document.querySelector=q=>({'#notes-recordings':playRoot,'#notes-recordings .rl-time-read':display,'#notes-recordings .rl-bar':meter,'#toasts':messages})[q];
    const show=detail=>{ui.detail=detail;ui.selected=detail.id;ui.tab='text';paneKey='';paintPane();return pane.innerHTML};
    const fire=type=>{media['on'+type]?.();media.dispatchEvent(new Event(type))};`);
  return {run,shared};
}

test('只剩一段时详情保留按原段号下载的入口，完整单文件不重复', async () => {
  const {run} = await playback('haoduoyu');
  run(`const only=(seq,count,total)=>show({id:'site',mode:'long',title:'合成',started_at:1,status:'done',source:'app',
    audio_store:'buffer',duration_ms:total,segment_count:1,audio_complete:true,final_count:count,
    segments:[{seq,start_ms:(seq-1)*5000,duration_ms:5000,status:'done'}]});`);
  assert.doesNotMatch(run('only(1,1,5000)'),/下载原始分段/);
  for (const [seq,count,total] of [[1,14,5000],[2,1,5000],[14,14,70000],[1,undefined,70000]]) {
    const html=run('only('+seq+','+count+','+total+')');
    assert.match(html,/下载音频/);
    assert.ok(html.includes('下载原始分段') && html.includes('data-part="0">第 '+seq+' 段</button>'),
      '应能单独保存原第 '+seq+' 段，应有段数 '+count);
  }
});

test('桌面端完整单文件没有多余分段入口，带原始编号的云盘文件仍可单独下载', async () => {
  const {run} = await playback('haoduoyu');
  run(`const archived=(name,learned)=>{const detail=withAudio({id:'desk',title:'合成',mode:'long',source:'desktop',
    started_at:1,status:'done',segment_count:0,segments:[],duration_ms:600000,archive_id:'sample',
    audio_store:'drive',drive_state:'done',audio_complete:true},{source:'haoduoyu',category:'02-长录音',id:'sample',
    audio:[{name,url:'/api/v1/drive-archive/recordings/sample/audio/10000000-0000-4000-8000-000000000014'}]});
    if(learned)learnDuration(detail,detail.segments[0],599.99);
    return show(detail);
  };`);
  for (const learned of [false,true]) {
    const html=run('archived("音频.mp3",'+learned+')');
    assert.match(html,/下载音频/);
    assert.doesNotMatch(html,/下载原始分段/);
  }
  assert.match(run('archived("音频-14.mp3",false)'),/data-part="0">第 14 段<\/button>/);
});

test('录音列表播放、暂停和续播共用详情播放器，已删除的录音不显示播放键', async () => {
  const {run, shared} = await playback('haoduoyu');
  run(`const sample = withAudio(archiveCard(row),row);
    show(sample);
    const listClick = () => onClick({target:{closest:()=>({dataset:{rlAction:'list-play',id:sample.id}})},
      preventDefault(){},stopPropagation(){}});`);
  assert.match(run('cardHtml(sample,false)'), /data-rl-action="list-play"/);
  assert.doesNotMatch(run("cardHtml({...sample,started_at:1,deleted_at:'2026-12-12'},false)"), /data-rl-action="list-play"/);
  run('listClick();fire("loadedmetadata");media.currentTime=2;listClick()');
  assert.equal(run('media.paused'),true);
  run('listClick()');
  assert.equal(run('media.paused'),false);
  assert.equal(run('media.currentTime'),2);
  assert.deepEqual([...shared.calls],[run('files[0].url'),run('files[0].url')]);
  assert.equal(run(`let openedId;
    openItem = id => { openedId = id; };
    onClick({target:{closest:()=>({dataset:{rlAction:'open',id:'another'}})},preventDefault(){},stopPropagation(){}});
    openedId`),'another');
  assert.equal(shared.calls.length,2,'点其他标题只打开详情');
});

test('录音库没链接时只有文字，重开按新范围显示，缺失处无链接，旧时间换算后跳到正确原声',async()=>{
  const {run,shared}=await playback('haoduoyu');
  const empty=run(`const liveMock={...archiveCard(row),id:'site',readOnly:false,archive_id:row.id,source:'app',category:null,mode:'long',started_at:1,drive_path:'合成路径',
      status_label:'已完成',segments:[{seq:1,start_ms:0,duration_ms:5000},{seq:2,start_ms:5000,duration_ms:7000},
        {seq:3,start_ms:12000,duration_ms:11000}]};
    show(withAudio(liveMock,{...row,audio:[]}))`);
  assert.match(empty,/暂无原声/);
  assert.match(empty,/文字甲/);
  assert.doesNotMatch(empty,/rl-player|rl-audio|同步|回听|下载音频|data-rl-action="outline"/);
  const html=run('show(withAudio(liveMock,row))');
  assert.equal(html.match(/data-rl-action="outline"/g).length,1);
  assert.match(html,/data-offset="6000">0:13/);
  assert.match(html,/0:00 \/ 0:16/);
  run(`onClick({target:{closest:()=>({dataset:{rlAction:'outline',offset:'6000'}})},preventDefault(){},stopPropagation(){}});
    fire('loadedmetadata')`);
  assert.equal(shared.calls[0],run('files[1].url'));
  assert.equal(run('media.currentTime'),1);
  run(`seekBar(meter,{clientX:50});fire('loadedmetadata')`);
  assert.equal(run('media.currentTime'),3);
  const revoked=await run(`state.diaryPage=true;ui.days=[{day:row.date,items:[liveMock]}];
    ui.archive=[archiveCard({...row,drive_path:liveMock.drive_path})];
    api=async path=>path==='/recordings/site'?liveMock:{...row,audio:[]};
    openItem('site').then(()=>pane.innerHTML)`);
  assert.match(revoked,/暂无原声/);
  assert.doesNotMatch(revoked,/rl-player|rl-audio|同步|下载音频/);
  assert.equal(run('ui.archive[0].status_label'),'暂无原声');
});

test('录音详情和删除提示只显示已知的时长，电脑录音和已清原声的随手记仍保留时长',async()=>{
  const {run,shared}=await playback('haoduoyu');
  run(`const dialog={remove(){}};
    document.getElementById=id=>id==='rl-dialog-layer'?dialog:media;
    const inspectDuration=(mode,ms)=>{
      const detail=show({id:'site',mode,title:'合成录音',started_at:1,duration_ms:ms,status:'done',
        source:mode==='long'?'desktop':'app',audio_store:mode==='long'?'drive':'none',segments:[]});
      askDelete('site'); const prompt=dialog.innerHTML; closeDialog();
      return {detail,prompt};
    };`);
  for (const mode of ['long','note']) {
    const {detail,prompt}=run(`inspectDuration('${mode}',125000)`);
    assert.match(detail,/rl-detail-meta[^>]*>[^<]*2分05秒/);
    assert.match(prompt,/录的，2分05秒。/);
    assert.doesNotMatch(detail,/rl-player|下载音频/);
  }
  for (const value of ['null','undefined','0']) {
    const {detail,prompt}=run(`inspectDuration('long',${value})`);
    assert.match(prompt,/录的。/);
    assert.doesNotMatch(prompt+detail,/0秒|，。/);
  }
  assert.deepEqual(shared.calls,[]);
});

async function renameFixture() {
  const client=await playback('haoduoyu');
  client.shared.requests=[];
  client.run(`state.diaryPage=true; state.page='notes';
    playRoot.dataset={rlReady:'1'}; playRoot.classList.remove=()=>{};
    const site={id:'site',mode:'long',source:'app',title:'合成录音',version:1,status:'done',started_at:1,
      audio_store:'drive',drive_state:'done',archive_id:row.id,drive_path:'合成目录',segments:[{seq:1,start_ms:0,duration_ms:5000},{seq:3,start_ms:12000,duration_ms:11000}]};
    const initial={...row,drive_path:site.drive_path};
    ui.days=[{day:row.date,items:[site]}]; ui.archive=[archiveCard(initial)];
    show(withAudio(site,initial)); window.prompt=()=> '改后的标题';
    let saved=site,grants=files,later;
    const catalog=audio=>({items:[{...initial,audio}]});
    api=async(path,options={})=>{
      shared.requests.push([options.method||'GET',path]);
      if(options.method==='PATCH'){
        saved={...saved,title:options.body.title,version:options.body.version+1};
        return shared.delayPatch?new Promise(done=>{later=()=>done(saved)}):saved;
      }
      if(path==='/recordings/site')return saved;
      if(path==='/recordings/other')return {...site,id:'other',title:'另一条录音',audio_store:'none'};
      if(path==='/recordings')return {days:[{day:row.date,items:[saved]}]};
      if(path==='/drive-archive/recordings/'+row.id){
        const result={...initial,audio:grants};
        if(shared.delayRead){
          shared.delayRead=false;
          return new Promise(done=>{later=()=>done(result)});
        }
        return result;
      }
      if(path.startsWith('/drive-archive/recordings?offset=')){
        const result=catalog(grants);
        if(shared.delayList)return new Promise(done=>{later=()=>done(result)});
        return result;
      }
      throw new Error('unexpected request');
    };`);
  return client;
}

test('关联归档的录音改名后只播重新核准的原声，撤回后不从旧列表补回',async()=>{
  const {run,shared}=await renameFixture();
  await run(`grants=[{...files[1],url:shared.audioPrefix+'22222222-2222-4222-9222-222222222222'}]; rename('site')`);
  assert.match(run('pane.innerHTML'),/改后的标题/);
  assert.match(run('pane.innerHTML'),/rl-player/);
  assert.doesNotMatch(run('pane.innerHTML'),/暂无原声/);
  assert.equal(run('ui.tab'),'text');
  assert.equal(run('ui.detail.duration_ms'),11000);
  assert.equal(run('ui.detail.version'),2);
  assert.equal(shared.requests[1][1],'/drive-archive/recordings/haoduoyu');
  run('togglePlay()');
  assert.deepEqual(shared.calls,[run('grants[0].url')]);
  await run(`grants=[];rename('site')`);
  assert.match(run('pane.innerHTML'),/暂无原声/);
  assert.doesNotMatch(run('pane.innerHTML'),/rl-player|下载音频/);
  assert.equal(run('ui.detail.segments.length+ui.archive[0].audio.length'),0);
  assert.equal(shared.requests.filter(([m])=>m==='PATCH').length,2);
});

test('改名回查迟到不能覆盖重新打开后撤回的原声、其他录音或离开的页面',async()=>{
  for(const move of ["openItem('site')","openItem('other')","clearHeader()","state.page='review'","clearSelection()"]){
    const {run,shared}=await renameFixture();
    shared.delayRead=true;
    const pending=run("rename('site')");
    await new Promise(setImmediate);
    assert.equal(run('typeof later'),'function','改名后必须发出独立的授权查询');
    await run('grants=[];'+move);
    const before=run('ui.detail');
    run('later()');await pending;
    assert.equal(run('ui.detail'),before,move);
    if(move==="openItem('site')") {
      assert.match(run('pane.innerHTML'),/暂无原声/);
      assert.equal(run('ui.archive[0].audio.length'),0);
    }
    if(move==="openItem('other')")assert.match(run('pane.innerHTML'),/另一条录音/);
    assert.deepEqual(shared.notices,[]);
  }
  const {run,shared}=await renameFixture();
  shared.delayList=true;
  const pending=run("rename('site')");
  await new Promise(setImmediate);
  assert.equal(run('typeof later'),'function');
  await run("grants=[];openItem('site')");
  run('later()');await pending;
  assert.equal(run('ui.archive[0].audio.length'),0,'改名后的旧列表不能把已撤回的链接写回');
  assert.match(run('pane.innerHTML'),/暂无原声/);
});

test('改名写入返回前已离开就不再查原声，纯归档只读且无改名或删除动作',async()=>{
  const {run,shared}=await renameFixture();
  shared.delayPatch=true;
  const pending=run("rename('site')");
  run("clearSelection();later()");await pending;
  assert.equal(shared.requests.length,1);
  const html=run('show(withAudio({...archiveCard(initial),readOnly:true},initial))');
  assert.doesNotMatch(html,/data-rl-action="(?:rename|delete)"/);
  await run('askDelete(ui.selected);rename(ui.selected)');
  assert.equal(run('pendingDelete'),null);
  assert.equal(shared.requests.length,1);
});

async function waitToRename(diaryPage=false) {
  const app=await renameFixture();
  app.shared.diaryPage=diaryPage;
  app.run(`state.diaryPage=shared.diaryPage;state.recordingLibrary=true;ui.loaded=true;
    if(!state.diaryPage){ui.archive=[];show({...site,audio_store:'buffer'})}
    const titleList={innerHTML:''},titleQuery=playRoot.querySelector;
    playRoot.querySelector=q=>q==='.rl-list'?titleList:titleQuery(q); playRoot.querySelectorAll=()=>[];
    // 这里模拟已画好的录音库。两个开关都沿用当前值，返回时只更新列表和详情。
    playRoot.dataset.rlHistory=String(Boolean(state.historyRecordings));
    playRoot.dataset.rlDiary=String(state.diaryPage);
    const returnToLibrary=()=>{state.page='notes';playRoot.hidden=false;render(document)};
    const receipts=[],readRecording=api;
    api=(path,options)=>options?.method==='PATCH'?new Promise((resolve,reject)=>{
      receipts.push({resolve,reject,title:options.body.title,version:options.body.version});
    }):readRecording(path,options);
    const acknowledge=(i=0,overrides={})=>receipts[i].resolve({...site,title:receipts[i].title,
      version:receipts[i].version+1,...overrides});
    paintList();`);
  return app;
}

test('日记开关开或关，改名后马上返回、切条或切标签，列表收到确认才改，详情不倒退',async()=>{
  for(const enabled of [false,true])for(const move of ['clearSelection();paintList()', "openItem('other')", 'clearHeader()']){
    const {run,shared}=await waitToRename(enabled);
    const pending=run("rename('site')");
    await run(move);
    const before=run('pane.innerHTML');
    assert.match(run('titleList.innerHTML'),/合成录音/);
    run("acknowledge(0,{drive_path:'不能带回的目录',segments:[]})");await pending;
    assert.equal(run('ui.days[0].items[0].title'),'改后的标题');
    assert.equal(run('ui.days[0].items[0].version'),2);
    assert.equal(run('ui.days[0].items[0].drive_path'),'合成目录');
    assert.match(run('titleList.innerHTML'),/改后的标题/);
    assert.equal(run('pane.innerHTML'),before);
    assert.deepEqual(shared.requests.map(r=>r[1]),move.includes('other')?['/recordings/other']:[]);
    assert.deepEqual(shared.calls,[]);
  }
});

test('改名期间切标签或离页后再回来，旧详情不能直接回听，重新点开按当前许可播放',async()=>{
  for(const leave of ["playRoot.hidden=true;clearHeader()", "state.page='review'"]){
    const {run,shared}=await waitToRename(true);
    assert.match(run('pane.innerHTML'),/rl-player/);
    const pending=run("rename('site')");
    run(leave+';grants=[];acknowledge()');await pending;
    run('returnToLibrary()');
    assert.equal(run('ui.selected'),'');
    assert.doesNotMatch(run('pane.innerHTML'),/rl-player|下载音频|合成录音/);
    assert.match(run('titleList.innerHTML'),/改后的标题/);
    assert.deepEqual(shared.requests,[]);
    await run("openItem('site')");
    assert.match(run('pane.innerHTML'),/暂无原声/);
    assert.doesNotMatch(run('pane.innerHTML'),/rl-player|下载音频/);
    assert.equal(shared.requests.length,2);
    assert.deepEqual(shared.calls,[]);
  }
});

test('较旧的改名确认晚到，不覆盖更新的名字、搜索结果或最近删除状态',async()=>{
  const {run}=await waitToRename();
  const first=run("rename('site')");
  const second=run(`show({...site,version:2});window.prompt=()=>'较新的标题';rename('site')`);
  run('clearSelection();acknowledge(1)');await second;
  run('acknowledge()');await first;
  assert.equal(run('ui.days[0].items[0].version'),3);
  assert.equal(run('ui.days[0].items[0].title'),'较新的标题');
  assert.match(run('titleList.innerHTML'),/较新的标题/);
  for(const change of [
    "ui.query='新搜索';ui.days=[{day:row.date,items:[{...site,title:'新搜索结果'}]}]",
    "ui.deleted=true;ui.days[0].items[0].deleted_at=123", 'ui.days[0].items[0].deleted_at=123'
  ]){
    const app=await waitToRename();
    const pending=app.run("rename('site')");
    app.run(change+';paintList()');
    const snapshot=()=>app.run('JSON.stringify([ui.query,ui.deleted,ui.days,titleList.innerHTML,pane.innerHTML])');
    const before=snapshot();
    app.run('acknowledge()');await pending;
    assert.equal(snapshot(),before,change);
    assert.deepEqual(app.shared.requests,[]);
  }
});

test('搜索结果或日期范围外的录音连改两次，详情用新名字和版本，列表不添回旧条目',async()=>{
  for (const enabled of [false,true]) for (const query of ['合成','']) {
    const {run,shared}=await waitToRename(enabled);
    shared.query=query;
    run(`ui.query=shared.query;
      const originalRenameApi=api;
      api=(path,options)=>{
        if(path.split('?')[0]==='/recordings')return Promise.resolve({days:[]});
        if(path.startsWith('/drive-archive/recordings?'))return Promise.resolve({items:[]});
        return originalRenameApi(path,options);
      }`);
    for (const [i,title] of ['改后的标题','第二次改名'].entries()) {
      shared.title=title;
      const pending=run("window.prompt=()=>shared.title;rename('site')");
      assert.equal(run(`receipts[${i}].version`),i+1);
      run(`acknowledge(${i})`);await pending;
      assert.equal(run('ui.detail.title'),title);
      assert.equal(run('ui.detail.version'),i+2);
      assert.ok(run('pane.innerHTML').includes(title));
      assert.equal(run('ui.days.length'),0);
      assert.doesNotMatch(run('titleList.innerHTML'),/rl-item/);
      assert.equal(run('ui.query'),query);
    }
    assert.deepEqual(shared.notices,[]);
    assert.deepEqual(shared.calls,[]);
  }
});

test('改名失败离开页面仍能看到原提示，没有有效回执时不显示新名',async()=>{
  for(const enabled of [false,true]){
    for(const answer of ["receipts[0].reject(new Error('名字太长，请缩短'))","receipts[0].resolve(null)",
      "receipts[0].reject(Object.assign(new Error('请求已取消'),{name:'AbortError'}))",
      "acknowledge(0,{id:'other'})","acknowledge(0,{version:1})"]){
      const {run,shared}=await waitToRename(enabled);
      const pending=run("rename('site')");
      run("state.page='review';"+answer);await pending;
      assert.equal(shared.notices.length,1);
      assert.match(shared.notices[0],answer.includes('名字太长')?/名字太长，请缩短/:/确认.*改名/);
      assert.equal(run('ui.days[0].items[0].version'),1);
      assert.doesNotMatch(run('titleList.innerHTML'),/改后的标题/);
      run('returnToLibrary()');
      assert.doesNotMatch(run('pane.innerHTML'),/rl-player|下载音频/);
      assert.deepEqual(shared.requests,[]);
    }
  }
});

test('改名回执和报错不带到另一个用户或重新登录的会话',async()=>{
  for(const change of ["state.me={id:'other'}",'runtime.sessionEpoch++','state.me.publicBusiness=true']){
    for(const answer of ['acknowledge()', "receipts[0].reject(new Error('上一位的提示'))"]){
      const {run,shared}=await waitToRename(true);
      const pending=run("rename('site')");
      run(change+';'+answer);await pending;
      assert.equal(run('ui.days[0].items[0].version'),1);
      assert.doesNotMatch(run('titleList.innerHTML+pane.innerHTML'),/改后的标题/);
      assert.deepEqual(shared.notices,[]);
      assert.deepEqual(shared.requests,[]);
    }
  }
});

test('好多鱼和得到大脑纯归档均顺播可用文件，时长补齐前不跨段，播完可按实际进度回跳',async()=>{
  for (const source of ['haoduoyu','dedao']) {
    const {run,shared}=await playback(source);
    const html=run(`show(withAudio({...archiveCard(row),readOnly:true},row))`);
    assert.doesNotMatch(html,/0:23|23秒|0:00 \/ 0:00|data-rl-action="outline"/);
    run(`togglePlay();media.duration=5;fire('loadedmetadata');seekBy(15);seekBar(meter,{clientX:80})`);
    assert.equal(run("meter['aria-disabled']"),'true');
    assert.deepEqual(shared.calls,[run('files[0].url')]);
    run(`media.currentTime=5;fire('ended');media.duration=Infinity;media.currentTime=0;fire('loadedmetadata');
      media.currentTime=11;fire('ended')`);
    assert.deepEqual(shared.calls,[run('files[0].url'),run('files[1].url')]);
    assert.equal(run('display.textContent'),'0:16 / 0:16');
    assert.equal(run("meter['aria-disabled']"),'false');
    run(`seekBar(meter,{clientX:25});fire('loadedmetadata')`);
    assert.equal(shared.calls.at(-1),run('files[0].url'));
    assert.equal(run('media.currentTime'),4);
  }
});

test('日记首段缺失时从余下原声开头顺播，未知总长点击不重播，拖动按可播时间定位',async()=>{
  const {run,shared}=await playback('dedao');
  run(`files[0].name='音频-02.m4a';
    state.page='diary';diaryView.data.recordings=[withAudio(archiveCard(row),row)];
    clickDiary(0);media.duration=7;media.onloadedmetadata();clickDiary(0,50)`);
  assert.deepEqual(shared.calls,[run('files[0].url')]);
  run(`media.currentTime=7;media.onended();media.duration=11;media.onloadedmetadata()`);
  assert.deepEqual(shared.calls,[run('files[0].url'),run('files[1].url')]);
  assert.equal(run('display.textContent'),'0:07 / 0:18');
  run('clickDiary(0,50)');
  assert.equal(run('media.currentTime'),2);
  assert.equal(shared.calls.at(-1),run('files[1].url'));
});

async function seekFixture(diary,single=false) {
  const app=await playback('haoduoyu');
  Object.assign(app.shared,{diary,single,loads:[],seeks:[]});
  app.run(`state.page=shared.diary?'diary':'notes';
    const probeItem=withAudio({...archiveCard(row),segments:[
      {seq:1,start_ms:0,duration_ms:2000},{seq:2,start_ms:2000,duration_ms:3000},
      {seq:3,start_ms:5000,duration_ms:4000}]},{...row,audio:shared.single?files.slice(1):files});
    Object.defineProperties(media,{
      src:{get(){return this.path},set(path){shared.loads.push(path);this.path=path;this.readyState=0;this.error=null;this.at=0;this.paused=true}},
      currentTime:{get(){return this.at||0},set(at){this.at=at;shared.seeks.push(at)}}
    });
    const probeReady=()=>{media.readyState=4;fire('loadedmetadata');fire('timeupdate')};
    const probePress=()=>shared.diary?clickDiary(0):togglePlay();
    const probeEvent=(type,x=0,y=0,extra={})=>{
      const event=Object.assign(new Event(type,{cancelable:true}),{pointerId:7,pointerType:'touch',isPrimary:true,button:0,
        clientX:x,clientY:y,detail:1,...extra});
      const target=shared.diary && type==='keydown'?diaryButtons[0]:meter;
      target.dispatchEvent(event);
      if(type==='click' && !event.defaultPrevented) shared.diary?clickDiary(0,x):seekBar(meter,event);
      return event.defaultPrevented;
    };
    const probeKey=key=>probeEvent('keydown',0,0,{key});
    const probeDrag=(from,to)=>{probeEvent('pointerdown',from);probeEvent('pointermove',to);probeEvent('pointerup',to)};
    if(shared.diary)diaryView.data.recordings=[probeItem,{...probeItem,title:'另一条'}];else show(probeItem);
    probePress();probeReady();
    media.currentTime=shared.single?(shared.diary?1.097:1.130):(shared.diary?0.539:0.575);
    probePress();shared.seeks.length=0;`);
  return app;
}

for (const diary of [true,false]) {
  const where=diary?'日记':'录音库';
  test(where+'拖动圆点跳过缺段，预览不取流，松手只定位一次并保留暂停',async()=>{
    const {run,shared}=await seekFixture(diary);
    run(`probeEvent('pointerdown',9);probeEvent('pointermove',80);fire('timeupdate')`);
    assert.equal(run('display.textContent'),'0:04 / 0:06');
    assert.equal(shared.loads.length,1);
    assert.equal(run('media.currentTime'),diary?0.539:0.575);
    run(`probeEvent('pointerup',80);probeEvent('click',80);probeReady()`);
    assert.deepEqual(shared.loads,[run('files[0].url'),run('files[1].url')]);
    assert.deepEqual(shared.seeks,[2.8]);
    assert.equal(run('media.paused'),true);
    run(`probeEvent('pointerdown',50);probeEvent('pointerup',50);probeEvent('click',50)`);
    assert.equal(run('media.currentTime'),1);
    assert.equal(run('media.paused'),true);
    run(`probePress();probeDrag(50,20);probeReady()`);
    assert.equal(run('media.src'),run('files[0].url'));
    assert.equal(run('media.currentTime'),1.2);
    assert.equal(run('media.paused'),false);
  });
  test(where+'单段复现圆点横拖，取消、丢失捕获、竖滑和禁用态不跳，键盘不拦截播放',async()=>{
    const {run,shared}=await seekFixture(diary,true);
    // 原走查中日记圆点从 168 到 286，录音库从 170 到 295。
    run(`meter.clientWidth=shared.diary?242:260;
      meter.getBoundingClientRect=()=>({left:shared.diary?102:97,width:meter.clientWidth});
      probeDrag(shared.diary?168:170,shared.diary?286:295);probeReady()`);
    const current=run('media.currentTime');
    assert.ok(Math.abs(current-3.04)<0.01);
    assert.equal(run('media.paused'),true);
    assert.equal(shared.loads.length,1);
    assert.match(run('meter.style.touchAction'),/pan-y/);
    for (const kind of ['pointercancel','lostpointercapture']) {
      run(`probeEvent('pointerdown',240);probeEvent('pointermove',130);probeEvent('${kind}',130);
        probeEvent('pointerup',130);probeEvent('click',130)`);
      assert.equal(run('media.currentTime'),current);
    }
    assert.equal(run(`probeEvent('pointerdown',210);probeEvent('pointermove',212,35)`),false);
    run(`probeEvent('pointerup',212,35);probeEvent('click',212);
      probeEvent('pointerdown',210);probeEvent('pointermove',150);probeKey('Escape');probeEvent('pointerup',150);probeEvent('click',150)`);
    assert.equal(run('media.currentTime'),current);
    run(`probeItem.duration_ms=null;probeItem.unknownTiming=true;probeDrag(240,125);probeKey('Home');probeEvent('click',125)`);
    assert.equal(run('media.currentTime'),current);
    run(`probeItem.duration_ms=4000;probeItem.unknownTiming=false;probeKey('Home');probeKey('ArrowRight')`);
    assert.equal(run('media.currentTime'),1);
    assert.equal(run('media.paused'),true);
    assert.equal(run("probeKey('Enter')"),false);
    assert.equal(run("probeKey(' ')"),false);
    assert.equal(shared.loads.length,1);
  });
}

test('日记首播成功后同文件续传出错只提示一次，重试、换条、切走忽略迟到的回调',async()=>{
  const {run,shared}=await seekFixture(true);
  run(`probePress();fire('playing');media.currentTime=1.073;media.error={code:2};
    const oldFail=media.onerror,oldEnd=media.onended;fire('error');fire('error')`);
  assert.deepEqual(shared.notices,['原声暂时无法播放，请稍后重试']);
  assert.equal(run('media.paused'),true);
  run(`probePress();probeReady();media.error={code:2};oldFail();oldEnd();media.error=null;
    const lateFail=media.onerror;clickDiary(1);media.error={code:2};lateFail();
    state.page='notes';fire('error');fire('ended');media.isConnected=false;state.page='diary';fire('error')`);
  assert.equal(shared.notices.length,1);
  assert.deepEqual(shared.loads,Array(3).fill(run('files[0].url')));
});

test('日记换条后前一次 play 拒绝不串入，当前失败与媒体报错只提示一次',async()=>{
  const {run,shared}=await seekFixture(true);
  await run(`(async()=>{
    const rejected=[];
    media.play=()=>new Promise((_,reject)=>rejected.push(reject));
    probePress();clickDiary(1);rejected[0](new Error('迟到'));await Promise.resolve();
    shared.before=shared.notices.length;
    media.error={code:2};fire('error');rejected[1](new Error('失败'));await Promise.resolve();
  })()`);
  assert.equal(shared.before,0);
  assert.deepEqual(shared.notices,['原声暂时无法播放，请稍后重试']);
});

test('a fully offline list still shows recordings that have not uploaded', async () => {
  const app = await client();
  const blob = new Blob(['webm'], { type: 'audio/webm' });
  app.rows.set('rec:1', {owner: '["owner",false]', id: 'rec:1', recordingId: 'rec', seq: 1, blob, startMs: 0, durationMs: 1000, localOnly: false, text: '没传上去的一句' });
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

async function deleteFixture(enabled=true) {
  const app=await waitToRename(enabled);
  app.shared.ops=[];
  app.run(`const dialog={remove(){shared.closed=true}};
    document.getElementById=id=>id==='rl-dialog-layer'?dialog:media;
    media.removeAttribute=key=>{if(key==='src')media.src=''};
    let finishDelete, finishList, finishRead;
    const oldApi=api;
    const deletedRow={id:site.id,mode:'long',source:'app',started_at:1,deleted_at:9,version:2,
      business_day:row.date,title:'旧标题',preview:'旧正文',duration_ms:0,status:'done',drive_state:'done'};
    const asDeleted=()=>{clearSelection();ui.deleted=true;ui.days=[{day:row.date,items:[deletedRow]}];paintList()};
    api=async(path,opt={})=>{
      shared.ops.push([opt.method||'GET',path]);
      if(opt.method==='DELETE')return new Promise((yes,no)=>{
        finishDelete=(error,result=deletedRow)=>error?no(new Error(error)):yes(result);
      });
      if(path==='/recordings/site/restore')return {...site,version:3,deleted_at:null};
      if(path.startsWith('/recordings?deleted'))return {days:[{day:row.date,items:[deletedRow]}]};
      if(path==='/recordings')return shared.waitList?new Promise(yes=>{finishList=()=>yes({days:[]})}):{days:[]};
      if(path.startsWith('/drive-archive/recordings?'))return {items:[]};
      if(path==='/drive-archive/recordings/'+row.id && shared.waitRead)
        return new Promise(yes=>{finishRead=()=>yes(initial)});
      return oldApi(path,opt);
    };
    const removeNow=()=>{askDelete('site');return removeItem(pendingDelete)};`);
  return app;
}

test('网站删除等有效回执，刷新还在路上就停播、清卡，迟到详情不能复活',async()=>{
  for(const enabled of [false,true]){
    const {run,shared}=await deleteFixture(enabled);
    shared.waitList=true;
    run('togglePlay()');
    const pending=run('removeNow()');
    assert.match(run('dialog.innerHTML'),/最近删除.*30 天内能找回.*归档文字和原声.*隐藏.*Drive 原件不动.*当时的许可/);
    assert.equal(run('media.paused'),false);
    assert.equal(run('ui.days.length'),1);
    run('finishDelete()');
    await new Promise(setImmediate);
    assert.equal(run('typeof finishList'),'function');
    assert.equal(run('media.paused && !media.src && !ui.playing && !ui.selected && !ui.detail'),true);
    assert.equal(run('ui.days.length+ui.archive.length'),0);
    assert.doesNotMatch(run('pane.innerHTML+titleList.innerHTML'),/合成录音|rl-player/);
    run('finishList()');await pending;
    assert.equal(shared.ops.some(([,path])=>path.startsWith('/drive-archive')),enabled);
    assert.deepEqual(shared.notices,['已放进最近删除']);
  }
  const {run,shared}=await deleteFixture();
  shared.waitRead=true;
  const pending=run('removeNow()');
  const read=run("openItem('site')");
  await new Promise(setImmediate);
  run('finishDelete()');await pending;
  run('finishRead()');await read;
  assert.equal(run('ui.detail'),null);
  assert.doesNotMatch(run('pane.innerHTML'),/rl-player/);
});

test('网站删除失败不假删，换号不串回执，切条不关新详情，本机移除与单独归档不触发网站删除',async()=>{
  for(const action of ["finishDelete('网站没有确认')","finishDelete(null,{...deletedRow,id:'wrong'})",
    "finishDelete(null,{...site,version:2})","finishDelete(null,{...deletedRow,version:1})"]){
    const {run,shared}=await deleteFixture();
    const pending=run('togglePlay();removeNow()');
    run(action);await pending;
    assert.equal(run('ui.days.length===1 && ui.selected==="site" && !media.paused'),true);
    assert.match(shared.notices[0],/没有确认|没能确认/);
    assert.equal(shared.ops.length,1);
  }
  for(const response of ['finishDelete()', "finishDelete('旧账号错误')"]){
    const {run,shared}=await deleteFixture();
    const pending=run('removeNow()');
    run("state.me={id:'other'};ui.days=[{items:[{...site,title:'新账号'}]}];"+response);await pending;
    assert.equal(run('ui.days[0].items[0].title'),'新账号');
    assert.deepEqual(shared.notices,[]);
    assert.equal(shared.ops.length,1);
  }
  const {run,shared}=await deleteFixture();
  const pending=run('removeNow()');
  await run("openItem('other')");
  run('finishDelete()');await pending;
  assert.match(run('pane.innerHTML'),/另一条录音/);
  run("show({...site,localOnly:true,version:0});askDelete('site')");
  assert.match(run('dialog.innerHTML'),/从本机移除[\s\S]*移除后找不回/);
  assert.doesNotMatch(run('dialog.innerHTML'),/归档|30 天|Drive|找回/);
  // 没传上去的录音只在这台设备，详情里也不能说 30 天内还能找回。已经在网站的照旧。
  run("show({...site,localOnly:true,version:0,status:'failed',segments:undefined})");
  assert.match(run('pane.innerHTML'),/从本机移除，移除后找不回/);
  assert.doesNotMatch(run('pane.innerHTML'),/30 天|最近删除/);
  run("show({...site,status:'failed'})");
  assert.match(run('pane.innerHTML'),/30 天内还能在「最近删除」里找回/);
  run("show({...site,localOnly:true,version:0});askDelete('site')");
  await run('removeItem(pendingDelete)');
  await run("show(archiveCard(initial));askDelete(ui.selected);restoreItem(ui.selected)");
  assert.equal(run('pendingDelete'),null);
  assert.equal(shared.ops.filter(([method])=>method!=='GET').length,1);
});

test('最近删除只保留受保护项的日期、时间、类型和找回，旧响应也不能搜索、打开或播放',async()=>{
  for(const enabled of [false,true]){
    const {run,shared}=await deleteFixture(enabled);
    run('asDeleted()');
    for(const patch of ['{}',"{source:'web',mode:'diary',drive_state:'pending'}",
      "{source:'web',mode:'diary',drive_state:'failed'}","{drive_state:'none'}","{title:undefined,source:'desktop',drive_state:undefined}"]){
      const html=run('cardHtml({...deletedRow,...'+patch+'},false)');
      assert.match(html,/12月11日.*8:00/);
      assert.match(html,/data-rl-action="restore"/);
      assert.doesNotMatch(html,/旧标题|旧正文|0秒|data-rl-action="(?:open|play|delete|rename)"|暂无原声/);
    }
    await run("openItem('site')");
    assert.equal(shared.ops.length,0);
    await run("ui.query='旧标题';refresh(false)");
    assert.doesNotMatch(run('titleList.innerHTML'),/找回|旧标题|旧正文/);
    await run("ui.query='';asDeleted();restoreItem('site')");
    assert.equal(JSON.stringify(shared.ops.filter(([method])=>method!=='GET')),'[["POST","/recordings/site/restore"]]');
    assert.equal(run('ui.detail'),null);
    assert.deepEqual(shared.notices,[]);
  }
});

test('从本机移除没成功就留着并说清楚，网站已删但本机没清掉另外提醒',async()=>{
  const {run,shared}=await deleteFixture();
  // 本机的待传库打不开（2026-12-17 起整条删在一个事务里，不再先读一遍）：
  run(`outbox=async()=>{throw new Error('The operation failed')};
    ui.days=[{day:row.date,items:[{...site,id:'held',localOnly:true,version:0}]}];show(ui.days[0].items[0])`);
  await run("askDelete('held');removeItem(pendingDelete)");
  assert.equal(run("ui.days[0].items[0].id+'/'+ui.selected"),'held/held');
  assert.equal(shared.ops.length,0,'本机移除不碰网站');
  assert.deepEqual(shared.notices,['没有从本机移除，录音还在这台设备上']);
  const pending=run('ui.days=[{day:row.date,items:[site]}];show(withAudio(site,initial));removeNow()');
  run('finishDelete()');await pending;
  assert.equal(run('ui.days.length'),0);
  assert.deepEqual(shared.notices.slice(1),['已放进最近删除','网站已删除，本机待上传的录音未能移除']);
});

test('最近删除里一条都打不开时不提示点左边，有能打开的才提示',async()=>{
  const {run}=await deleteFixture();
  run('asDeleted()');
  assert.equal(run('pane.innerHTML'),'');
  run("ui.days[0].items.push({...site,id:'web-note',mode:'note',source:'web',audio_store:'buffer',drive_state:'none',deleted_at:9});paintList()");
  assert.match(run('pane.innerHTML'),/点左边一条录音/);
  assert.match(run('titleList.innerHTML'),/data-rl-action="open"\s+data-id="web-note"/);
});

test('列表早于归档完成，点开按网站新回执照样能听；回执没给编号就不放，列表也拆开',async()=>{
  const {run}=await renameFixture();
  run(`const early={...site};delete early.archive_id;clearSelection();
    ui.days=[{day:row.date,items:[early]}];ui.archive=[]`);
  await run("openItem('site')");
  assert.match(run('pane.innerHTML'),/rl-player/);
  run(`clearSelection();ui.days=[{day:row.date,items:[site]}];ui.archive=[archiveCard(initial)];
    saved={...site};delete saved.archive_id;
    const cards=()=>visibleGroups().flatMap(day=>day.items).length`);
  assert.equal(run('cards()'),1);
  await run("openItem('site')");
  assert.match(run('pane.innerHTML'),/暂无原声/);
  assert.doesNotMatch(run('pane.innerHTML'),/rl-player/);
  assert.equal(run('cards()'),2);
});

test('换账号后不留上一位的列表、搜索词、正在放的录音和删除确认',async()=>{
  for(const change of ["state.me={id:'other'}",'runtime.sessionEpoch++']){
    const {run,shared}=await deleteFixture();
    run(`const notesRoot={querySelector:q=>q==='#notes-recordings'?playRoot:null};
      paintShell=()=>{};refresh=async()=>{};render(notesRoot);
      show(withAudio(site,initial));togglePlay();ui.query='旧词';askDelete('site')`);
    assert.equal(run('media.paused'),false);
    run(change+';render(notesRoot)');
    assert.equal(run('media.paused && !media.src'),true);
    assert.equal(run('ui.days.length+ui.archive.length'),0);
    assert.equal(run("ui.query+ui.selected+(ui.detail?'有':'')+(pendingDelete?'有':'')"),'');
    assert.equal(shared.closed,true);
    assert.doesNotMatch(run('titleList.innerHTML+pane.innerHTML'),/合成录音|rl-player/);
  }
});

test('最近删除没读出来时给重试，不说成空的；重试读到了再列出来',async()=>{
  const {run}=await deleteFixture();
  run(`const answer=api;let offline=true;
    api=async(path,opt)=>{if(offline&&path.startsWith('/recordings?deleted'))throw new Error('暂时无法连接网站');return answer(path,opt)};
    const press=action=>onClick({target:{closest:()=>({dataset:{rlAction:action}})},preventDefault(){},stopPropagation(){}});
    press('deleted')`);
  assert.doesNotMatch(run('titleList.innerHTML'),/合成录音/,'切过去就不再显示没删的录音');
  await new Promise(setImmediate);
  assert.match(run('titleList.innerHTML'),/最近删除没读出来/);
  assert.doesNotMatch(run('titleList.innerHTML'),/空的/);
  run("offline=false;press('reload')");
  await new Promise(setImmediate);
  assert.match(run('titleList.innerHTML'),/data-rl-action="restore"/);
  assert.doesNotMatch(run('titleList.innerHTML'),/没读出来/);
});

test('按住说话的原声归档中切换账号，不展示或补传给新账号', async () => {
  const app = await client();
  await app.run(`init_recording_library(); VOICE_TEXT_ONLY = false; state.recordingLibrary = true; refresh = async () => {};
    const sendBeforeSwitch = api;
    apiNetwork = async () => ({id:'note', text:'合成终稿', deleted:false});
    api = async () => { state.me.id = 'other'; };
    archiveHeld({owner:voiceOwner(),blob:new Blob(['test']), startedAt:1, durationMs:1000, text:'合成终稿', noteId:'note'})`);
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
    saveRecordedNote = async (id,text) => { shared.calls.push({method:'PUT',path:'/note-entries/'+id,body:{text}}); };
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
    assert.match(app.shared.notices.join(''), /原声先暂存在这台设备上/);
    await app.run('flushOutbox()');
    assert.equal(store.rows.size, 1, '还断着网就继续留着');
    const reopened = await voiceClient(store);
    reopened.shared.offline = false;
    await reopened.run('Promise.all([flushOutbox(), flushOutbox()])');
    assert.deepEqual(reopened.paths().filter(path => !path.startsWith('GET ')), ['POST /api/v1/speech/transcribe', 'PUT /note-entries/ID']);
    assert.equal(reopened.shared.calls[1].path, '/note-entries/'+row.recordingId);
    assert.equal(reopened.shared.calls[0].bytes, '原声');
    assert.equal(store.rows.size, 0);
  }
});

test('等转写时页面还在处理，不抢着补传；被关掉后重开再补', async () => {
  const waiting = memoryDb(), first = await voiceClient(waiting);
  first.run('fetch = () => new Promise(() => {}); void voiceFinish(false)');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(waiting.rows.size, 1, '等网络之前就留好了');
  first.shared.offline = false;
  await first.run('flushOutbox()');
  assert.deepEqual(first.paths(), [], '这一页还在处理，不抢着补传');
  assert.equal((await first.run('localCards()')).length, 0);
  const reopened = await voiceClient(waiting);
  reopened.shared.offline = false;
  await reopened.run('flushOutbox()');
  assert.deepEqual(reopened.paths().filter(path => !path.startsWith('GET ')), ['POST /api/v1/speech/transcribe', 'PUT /note-entries/ID']);
  assert.equal(waiting.rows.size, 0);
});

test('服务器听不出文字：点一下录的留着原声，按住说话也保留；本机存不下时不卡住', async () => {
  for (const tap of [true, false]) {
    const store = memoryDb(), app = await voiceClient(store, { tap });
    app.shared.offline = false;
    app.shared.speechResponse = { data: { text: '' } };
    await app.run('voiceFinish(false)');
    assert.equal(app.run('voiceSession'), null);
    assert.match(app.shared.notices.join(''), /没有听清/);
    assert.equal(store.rows.size, 1);
    if (tap) assert.equal([...store.rows.values()][0].noSpeech, true);
  }
  const store = memoryDb(), app = await voiceClient(store);
  store.full = true;
  await app.run('voiceFinish(false)');
  assert.equal(app.run('voiceSession'), null);
  assert.deepEqual(app.shared.notices, ['转写失败，原声还没完整存入本机。先别关页面，请腾出空间后重试。']);
  assert.equal(app.run('mustStay()'),true);
  assert.equal(await app.run('[...heldRows.values()][0].blob.text()'),'原声');
  assert.equal(store.rows.size,0);
  store.full=false;
  app.shared.offline=false;
  await app.run('flushOutbox()');
  assert.equal(app.run('mustStay()'),false);
  assert.deepEqual(app.paths().filter(path=>!path.startsWith('GET ')), ['POST /api/v1/speech/transcribe','PUT /note-entries/ID']);
});

test('录满 10 分钟自动停，定时器晚了也按 10 分钟上报；到点同时手点只存一次', async () => {
  const store = memoryDb(), app = await voiceClient(store, { text: '合成字幕', ageMs: 600120 });
  app.shared.offline = false;
  app.shared.saved = [];
  app.run(`saveVoiceNote = async (text, held) => {
      shared.saved.push(held.durationMs);
      await recordingLibraryHooks().archiveHeld({ ...held, text, noteId: held.id });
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
  assert.equal(app.shared.calls.filter(call => call.path === '/recordings').length, 0);

  assert.equal(store.rows.size, 0);

  app.run(`take(); voiceSession.recordingAt = Date.now() - 300; const waits = [], timer = setTimeout;
    setTimeout = (fn, ms) => { waits.push(ms); return timer(fn, ms); }; voiceArmLimit(voiceSession); shared.wait = waits[0]; setTimeout = timer;`);
  assert.ok(app.shared.wait <= 599700, '从开麦算起，不重新等足十分钟');
});

test('开关还没问到时录的也留下，明确关着才不留', async () => {
  for (const [flag, kept] of [[null, 1], [true, 1], [false, 0]]) {
    const store = memoryDb(), app = await voiceClient(store);
    app.run(`state.recordingLibrary = ${flag}`);
    await app.run('voiceFinish(false)');
    assert.equal(store.rows.size, kept, String(flag));
  }
});

test('录音库两类筛选不混入随手记或待归类，待处理原声仍在',async()=>{
  const {run}=await client();
  run(`init_recording_library();
    const sampleDay='2026-12-22';
    ui.days=[{day:sampleDay,items:['note','diary','long','diary'].map((mode,n)=>({
      id:'demo-'+n,business_day:sampleDay,mode,pendingKind:n===3,source:'app'
    }))}];`);
  for(const flag of [true,false]) {
    run('state.diaryPage='+flag+'; ui.filter="long"');
    assert.equal(run('visibleGroups().flatMap(g=>g.items).length'),1);
    assert.equal(run('visibleGroups()[0].items[0].id'),'demo-2');
    assert.equal(run('ui.filter="diary";visibleGroups().flatMap(g=>g.items).length'),1);
    assert.equal(run('visibleGroups()[0].items[0].id'),'demo-1');
    assert.equal(run('allItems().length'),4);
  }
});
