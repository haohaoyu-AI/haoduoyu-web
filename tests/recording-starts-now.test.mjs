// 点「录日记」马上开麦：编号手机先定，网站登记后台补；没声音不走表；录着就往手机里存。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendSource} from './frontend-client.mjs';
import {memoryDb} from './memory-outbox.mjs';

const plain = value => JSON.parse(JSON.stringify(value));
const gone = () => Object.assign(new Error('断网'), {code: 'NETWORK_UNAVAILABLE'});

/** 一个能自己拨钟的页面。site(path, options) 决定网站怎么答，put(url, init) 决定收不收音频。 */
async function page({mode = 'diary', day = 'today', store = memoryDb(), site, put, switches = {recordingLibrary: true, diaryPage: true}} = {}) {
  const shared = {t: Date.UTC(2026, 11, 16, 4), timers: [], asked: [], puts: [], toasts: [], live: true, problem: '', audio: null, mics: 0};
  shared.site = site || (async (path, options) => ({id: options?.body?.id, status: 'done'}));
  shared.put = put || (async () => Response.json({data: {status: 'done'}}));
  class Clock extends Date { constructor(...a) { super(...(a.length ? a : [shared.t])); } static now() { return shared.t; } }
  const timer = every => (fn, ms = 0) => { const one = {fn, at: shared.t + ms, every: every ? ms : 0}; shared.timers.push(one); return one; };
  const off = one => { shared.timers = shared.timers.filter(x => x !== one); };
  const track = () => ({readyState: 'live', muted: false, stop() { this.readyState = 'ended'; }});
  class Recorder extends EventTarget {
    constructor(stream) { super(); this.stream = stream; this.state = 'inactive'; this.mimeType = 'audio/webm'; shared.recorder = this; }
    start(ms) { this.state = 'recording'; shared.slice = ms; shared.startedAt = shared.t; }
    give(text) { this.dispatchEvent(Object.assign(new Event('dataavailable'), {data: new Blob([text])})); }
    pause() { this.state = 'paused'; }
    resume() { this.state = 'recording'; }
    stop() { if (this.state === 'inactive') return; this.state = 'inactive'; queueMicrotask(() => { this.give('。'); this.dispatchEvent(new Event('stop')); }); }
  }
  const document = Object.assign(new EventTarget(), {hidden: false, visibilityState: 'visible', documentElement: {classList: {add() {}, toggle() {}}},
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => []});
  const context = vm.createContext({
    window: new EventTarget(), document, location: {href: 'http://localhost/', search: ''}, Date: Clock,
    setTimeout: timer(false), setInterval: timer(true), clearTimeout: off, clearInterval: off,
    crypto, Blob, CustomEvent, EventTarget, Event, queueMicrotask, AbortController, DOMException, TextEncoder,
    URL, URLSearchParams, Response, Headers, structuredClone, indexedDB: store.indexedDB, shared, MediaRecorder: Recorder,
    navigator: {mediaDevices: {async getUserMedia() { shared.mics++; const one = track(); return {one, getTracks: () => [one], getAudioTracks: () => [one]}; }}},
    console: {info() {}, log() {}, warn() {}, error() {}},
  });
  vm.runInContext(await frontendSource(), context);
  const run = code => vm.runInContext(code, context);
  run(`init_recording_library(); init_controller();
    state.me = {id: 'owner', csrfToken: 'x'}; Object.assign(state, ${JSON.stringify(switches)});
    closeSheet = paintOverlay = paintClock = paintSheet = () => {}; refresh = async () => {};
    monitorRecording = () => () => 0.2; recordingActivity = async () => ({peak: 0.2, voicedMs: 500, endMs: 500});
    navigate = () => {}; savedMode = () => ${JSON.stringify(mode)}; dailyNotesToday = () => '2026-12-16';
    watchMicrophone = stream => ({live: () => shared.live, problem: () => shared.problem, silentSince: () => 0, audioMs: () => shared.audio, stop() {}});
    showToast = toast = message => { shared.toasts.push(String(message)); };
    api = (path, options) => { shared.asked.push({path, body: options?.body, method: options?.method || 'GET'}); return shared.site(path, options); };
    fetch = async (url, init) => { shared.puts.push({url: String(url), bytes: await init.body.text(), duration: init.headers['X-Segment-Duration-Ms'],
      end: init.headers['X-Segment-Voice-End-Ms']}); return shared.put(url, init); };`);
  const [, draft] = run('openSheet.toString()').match(/(\w+) = \{ mode:/); // 打包后的名字会变
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
  const app = {run, shared, draft, rows: store.rows, store, settle,
    /** 让时间走。speak：这段时间录音机照常每 250 毫秒交一小块。 */
    async pass(ms, speak = true) {
      for (const end = shared.t + ms; shared.t < end;) {
        shared.t += 250;
        if (speak && shared.recorder?.state === 'recording') shared.recorder.give('字');
        for (const one of [...shared.timers]) if (one.at <= shared.t && shared.timers.includes(one)) {
          if (one.every) one.at += one.every; else off(one);
          one.fn();
        }
        await new Promise(resolve => setImmediate(resolve));
      }
      await settle();
    },
    async start() { run(`openSheet(${JSON.stringify(mode)}); ${draft}.day = ${JSON.stringify(day)};`); await run('startRecording()'); await settle(); },
    clock: () => run('rec ? (rec.opening ? 0 : (rec.quietAt || rec.pausedAt || Date.now()) - rec.startedAt - rec.pausedTotal - rec.leadMs) : -1'),
    created: () => shared.asked.filter(one => one.path === '/recordings' && one.method === 'POST')};
  return app;
}
const never = () => new Promise(() => {});

test('录日记、长录音：网站一直不答也马上开麦，声音照录照存', async () => {
  for (const mode of ['diary', 'long']) {
    const app = await page({mode, site: never});
    await app.start();
    assert.equal(app.shared.recorder?.state, 'recording', mode + '：没有等网站');
    assert.equal(app.shared.startedAt, Date.UTC(2026, 11, 16, 4), mode);
    assert.ok(app.shared.slice <= 1000, '录音机一小块一小块地交');
    await app.pass(12000);
    assert.ok(app.clock() > 11000, mode + '：表在走');
    const [row] = [...app.rows.values()].filter(one => !one.finish);
    assert.equal(row.recordingId, app.run('rec.id'));
    assert.equal(row.localOnly, true, '网站还不知道，补传时要先登记');
    assert.ok(row.blob.size > 30 && row.durationMs > 8000, '10 秒左右就存了一份');
    assert.ok(app.rows.has(row.recordingId + ':finish'), '被收掉也知道要收尾');
  }
});

test('登记没成就隔一会儿再来，编号和开始时间不变；录完只有一条', async () => {
  let down = true;
  const app = await page({site: async (path, options) => { if (down) throw gone(); return {id: options?.body?.id, status: 'done'}; }});
  await app.start();
  await app.pass(50000);
  const tries = app.created();
  assert.ok(tries.length >= 3 && tries.length <= 5, '每 15 秒左右再试：' + tries.length);
  assert.equal(new Set(tries.map(one => one.body.id + one.body.started_at)).size, 1);
  down = false;
  await app.pass(16000);
  assert.equal(app.run('rec.unregistered'), false);
  const count = app.created().length;
  await app.pass(40000);
  assert.equal(app.created().length, count, '登记好了就不再问');
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  assert.equal(app.shared.puts.length, 1);
  assert.match(app.shared.puts[0].url, new RegExp(tries[0].body.id + '/segments/1$'));
  assert.equal(app.rows.size, 0, '传好了，手机里那份清掉');
});

test('网站明确不收：说清楚，录音照常，原声留着', async () => {
  const app = await page({site: async () => { throw Object.assign(new Error('今天不能再建了'), {status: 400, code: 'VALIDATION_ERROR'}); }});
  await app.start();
  await app.pass(40000);
  assert.equal(app.created().length, 1, '不反复去碰');
  assert.equal(app.shared.toasts.filter(text => /今天不能再建了.*录音照常/.test(text)).length, 1);
  assert.equal(app.shared.recorder.state, 'recording');
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  assert.equal(app.shared.puts.length, 0);
  assert.ok([...app.rows.values()].some(row => row.blob?.size > 100), '原声还在手机里');
});

test('记到昨天：登记和补传都带昨天的日期', async () => {
  let down = true;
  const app = await page({day: 'yesterday', site: async (path, options) => { if (down) throw gone(); return {id: options?.body?.id, status: 'done'}; }});
  await app.start();
  await app.pass(3000);
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  assert.deepEqual([app.created()[0].body.business_day, app.created()[0].body.day_basis], ['2026-12-15', 'manual']);
  down = false;
  await app.run('flushOutbox()');
  assert.deepEqual([app.created().at(-1).body.business_day, app.created().at(-1).body.id], ['2026-12-15', app.created()[0].body.id]);
  assert.equal(app.rows.size, 0);
});

test('麦克风真有声音以前：不走表、不登记、不说在录', async () => {
  const app = await page();
  app.shared.live = false;
  await app.start();
  await app.pass(6000);
  assert.equal(app.clock(), 0);
  assert.equal(app.created().length, 0);
  assert.equal(app.rows.size, 0);
  assert.match(app.run(`takeStatus(rec).join()`), /还没有声音进来/);
  app.shared.live = true;
  await app.pass(3000);
  assert.ok(app.clock() >= 2500 && app.clock() <= 3250, '从有声音那一刻起算：' + app.clock());
  assert.equal(app.created().length, 1);
  assert.match(app.run(`takeStatus(rec).join()`), /边录边存/);
});

test('还没有声音就结束：不留空条目，说清楚', async () => {
  const app = await page();
  app.shared.live = false;
  await app.start();
  await app.pass(1000);
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  assert.equal(app.created().length + app.shared.puts.length + app.rows.size, 0);
  assert.match(app.shared.toasts.join(), /没有录到内容/);
});

test('来电话、锁屏：停表说清楚，声音回来自己接着录，那一截不算进去', async () => {
  const app = await page();
  await app.start();
  await app.pass(5000);
  app.shared.problem = 'muted'; app.shared.live = false;
  await app.pass(1000);
  assert.equal(app.shared.recorder.state, 'paused');
  const stopped = app.clock();
  await app.pass(20000);
  assert.equal(app.clock(), stopped);
  assert.match(app.run(`takeStatus(rec).join()`), /声音被系统打断了，已停表/);
  app.shared.problem = ''; app.shared.live = true;
  await app.pass(3000);
  assert.equal(app.shared.recorder.state, 'recording');
  assert.ok(app.clock() > stopped && app.clock() < stopped + 3500);
  assert.match(app.shared.toasts.join(), /没录上，现在接着录了/);
});

test('屋里很静、一串全是 0：只停表，录音机不停，一出声马上接着走', async () => {
  const app = await page();
  await app.start();
  await app.pass(5000);
  app.shared.problem = 'silent'; app.shared.live = false;
  await app.pass(10000);
  assert.equal(app.shared.recorder.state, 'recording', '停了录音机，下一句开头就没了');
  const quiet = app.clock();
  assert.ok(quiet < 7000);
  app.shared.problem = ''; app.shared.live = true;
  await app.pass(250);
  assert.equal(app.run('rec.quietAt'), 0);
  assert.equal(app.shared.toasts.length, 0, '什么都没丢，不吓人');
  await app.pass(2000);
  assert.ok(app.clock() > quiet && app.clock() < quiet + 2600);
});

test('麦克风断开：自己重新打开接着录，前后两段都传上去', async () => {
  const app = await page();
  await app.start();
  await app.pass(5000);
  const first = app.run('rec.id');
  app.shared.problem = 'ended'; app.shared.live = false; app.shared.recorder.stop();
  await app.settle();
  app.run(`reopenMicrophone = (real => async session => { await real(session); shared.problem = ''; shared.live = true; })(reopenMicrophone)`);
  await app.pass(3000);
  assert.equal(app.shared.mics, 2);
  assert.equal(app.shared.recorder.state, 'recording');
  await app.pass(3000);
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  assert.deepEqual(app.shared.puts.map(one => one.url.split('/').slice(-3).join('/')), [first + '/segments/1', first + '/segments/2']);
  assert.equal(app.created().length, 1);
});

test('整个应用被冻住：醒来把那一截扣掉；只是页面卡了一下、声音没停的不扣', async () => {
  const app = await page();
  await app.start();
  await app.pass(5000);
  const before = app.clock();
  app.shared.t += 60000;
  await app.pass(250);
  assert.ok(app.clock() < before + 1500, '冻住的一分钟不算');
  assert.match(app.shared.toasts.join(), /没录上/);
  const told = app.shared.toasts.length;
  app.shared.audio = 1000;
  await app.pass(1000);
  const jam = app.clock();
  app.shared.t += 7000; app.shared.audio += 8000;
  await app.pass(250);
  assert.ok(app.clock() >= jam + 7000, '声音那边的钟照走，说明都录上了');
  assert.equal(app.shared.toasts.length, told);
});

test('声音比记的时长还长时按声音报，不然网站每次都不收', async () => {
  const app = await page();
  app.run(`recordingActivity = async () => ({peak: 0.2, voicedMs: 9000, endMs: 9000})`);
  await app.run(`uploadSegment('one', 1, new Blob(['x']), 0, 3000, 0.2, false, 'diary', '')`);
  assert.deepEqual([app.shared.puts[0].duration, app.shared.puts[0].end], ['9000', '9000']);
});

test('录着被系统收掉：重开后补传，正好一条，最多少十来秒', async () => {
  for (const mode of ['diary', 'long']) {
    const store = memoryDb(), app = await page({mode, store, site: never});
    await app.start();
    await app.pass(24000);
    const id = app.run('rec.id');
    await app.run('flushOutbox()');
    assert.equal(app.shared.puts.length, 0, '还在录的不会被当成旧的传走半截');
    const again = await page({mode, store});
    await again.run('flushOutbox()');
    assert.deepEqual(again.created().map(one => [one.body.id, one.body.mode]), [[id, mode]]);
    assert.equal(again.shared.puts.length, 1);
    assert.ok(Number(again.shared.puts[0].duration) > 12000, '录了 24 秒，留下 ' + again.shared.puts[0].duration);
    assert.equal(again.shared.asked.at(-1).path, '/recordings/' + id + '/finish');
    assert.equal(store.rows.size, 0);
  }
});

test('断网录完自己补传，不用人点；没连上时越隔越久', async () => {
  let down = true;
  const app = await page({site: async (path, options) => { if (down) throw gone(); return {id: options?.body?.id, status: 'done'}; }});
  await app.start();
  await app.pass(5000);
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  assert.equal([...app.rows.values()].filter(row => row.blob).length, 1);
  await app.run('flushOutbox()');
  const tries = app.created().length;
  await app.pass(21000, false);
  assert.equal(app.created().length, tries + 1, '20 秒后自己再试');
  await app.pass(21000, false);
  assert.equal(app.created().length, tries + 1, '下一次隔 40 秒');
  down = false;
  await app.pass(21000, false);
  assert.equal(app.rows.size, 0);
  assert.equal(new Set(app.created().map(one => one.body.id)).size, 1);
  assert.equal(app.shared.puts.length, 1);
});

test('刚打开、录音开关还没问到：日记页照样能开始；明确关着才不能', async () => {
  for (const [recordingLibrary, diaryPage, opens] of [[true, false, true], [null, true, true], [null, false, false], [false, true, false]]) {
    const app = await page({switches: {recordingLibrary, diaryPage}});
    assert.equal(app.run('recordingOpen()'), opens, JSON.stringify([recordingLibrary, diaryPage]));
    app.run(`openSheet('diary')`);
    assert.equal(app.run('!!' + app.draft), opens);
  }
});

test('按住说话：录着约每 10 秒留一份，同一个编号；取消就都拿掉；麦克风被打断先存下', async () => {
  const app = await page({mode: 'note'});
  app.run(`globalThis.one = {chunks: [new Blob(['一二三'])], identity: notesIdentityNow(), recordingAt: Date.now(), keptAt: Date.now(), startedAt: Date.now()};`);
  app.run('voiceKeepChunks(one)');
  await app.settle();
  assert.equal(app.rows.size, 0, '还没到 10 秒');
  for (let i = 0; i < 2; i++) { app.shared.t += 10000; app.run(`one.chunks.push(new Blob(['四五六'])); voiceKeepChunks(one)`); await app.settle(); }
  assert.equal(app.rows.size, 1);
  const [row] = app.rows.values();
  assert.equal(await row.blob.text(), '一二三四五六四五六');
  await app.run('flushOutbox()');
  assert.equal(app.shared.puts.length, 0, '还在说的不补传');
  await app.run('voiceDropKept(one)');
  assert.equal(app.rows.size, 0);

  const track = Object.assign(new EventTarget(), {muted: false});
  app.shared.track = track;
  app.run(`shared.done = []; voiceFinish = cancel => { shared.done.push(cancel); };
    globalThis.two = {stream: {getAudioTracks: () => [shared.track]}}; voiceSession = two; voiceWatchMic(two);`);
  track.muted = true; track.dispatchEvent(new Event('mute')); track.muted = false;
  await app.pass(2000, false);
  assert.deepEqual(plain(app.shared.done), [], '换耳机闪断一下不算');
  track.muted = true; track.dispatchEvent(new Event('mute'));
  await app.pass(2000, false);
  assert.deepEqual(plain(app.shared.done), [false], '先存下说到这里的');
});

test('watchMicrophone：全是 0 才算没声音，有一点底噪就算有', async () => {
  const source = (await frontendSource()).match(/function watchMicrophone\(stream\) \{[\s\S]*?\n\}/)[0];
  const heard = {value: 0}, timers = [], document = {hidden: false}, time = {t: 1000};
  const track = {readyState: 'live', muted: false};
  const context = vm.createContext({heard, document, Float32Array, setInterval: fn => { timers.push(fn); return 1; }, clearInterval() {},
    Date: {now: () => time.t}, window: {AudioContext: class { state = 'running'; currentTime = 2;
      createAnalyser() { return {getFloatTimeDomainData: samples => samples.fill(heard.value)}; }
      createMediaStreamSource() { return {connect() {}}; } close() { return Promise.resolve(); }}}});
  vm.runInContext(source.replace(/\b(SAMPLE_MS|ZERO_HERE_MS|ZERO_AWAY_MS|NO_DATA_MS)\b/g, name => ({SAMPLE_MS: 100, ZERO_HERE_MS: 8000, ZERO_AWAY_MS: 3000, NO_DATA_MS: 4000})[name]), context);
  const watch = context.watchMicrophone({getAudioTracks: () => [track]});
  const tick = ms => { time.t += ms; timers.forEach(fn => fn()); };
  tick(100); assert.equal(watch.live(), false, '一直是 0');
  heard.value = 0.00001; tick(100); assert.equal(watch.live(), true);
  heard.value = 0; tick(100); tick(5000);
  assert.equal(watch.problem(time.t), '', '看得见的时候多等几秒');
  document.hidden = true; assert.equal(watch.problem(time.t), 'silent');
  document.hidden = false; tick(3100); assert.equal(watch.problem(time.t), 'silent');
  heard.value = 0.1; tick(100); assert.equal(watch.problem(time.t), '');
  assert.equal(watch.problem(time.t - 4100), 'stalled');
  track.muted = true; assert.equal(watch.problem(time.t), 'muted');
  track.readyState = 'ended'; assert.equal(watch.problem(time.t), 'ended');
  assert.equal(watch.audioMs(), 2000);
});
