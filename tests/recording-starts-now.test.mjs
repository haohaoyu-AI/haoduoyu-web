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
    apiNetwork = (path, options) => api(path, options);
    fetch = async (url, init) => { shared.puts.push({url: String(url), bytes: await init.body.text(), duration: init.headers['X-Segment-Duration-Ms'],
      end: init.headers['X-Segment-Voice-End-Ms']}); return shared.put(url, init); };`);
  const [, draft] = run('openSheet.toString()').match(/(\w+) = \{ mode:/); // 打包后的名字会变
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
  const app = {run, shared, draft, rows: store.rows, store, settle,
    /** 让时间走。speak：这段时间录音机照常每 250 毫秒交一小块。 */
    async pass(ms, speak = true) {
      for (const end = shared.t + ms; shared.t < end;) {
        shared.t += 250;
        if (speak && shared.recorder?.state === 'recording') shared.recorder.give(shared.word || '字');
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

// —— 独审 3 条必改的回归 ——
const segOf = url => url.split('/recordings/')[1]?.split('/').slice(0, 3).join('/') || '';
const segPuts = app => app.shared.puts.filter(one => /\/segments\/\d+$/.test(one.url));
const finishes = (app, id) => app.shared.asked.filter(one => one.path === '/recordings/' + id + '/finish').length;
const proxyPage = () => new Response('<html><body>502 Bad Gateway</body></html>', {status: 502, headers: {'content-type': 'text/html'}});
const endless = () => new Response(new ReadableStream({start(c) { c.enqueue(new TextEncoder().encode('{"data":')); }}), {status: 200});

test('点结束：完整的最后一段和收尾标记先进手机，才说「已存」；这时关掉，重开能补全，只收尾一次', async () => {
  for (const mode of ['diary', 'long']) {
    const store = memoryDb(), stuck = [];
    const app = await page({mode, store, put: async url => /segments\/1$/.test(url) ? Response.json({data: {status: 'done'}}) : (stuck.push(url), never())});
    await app.start();
    await app.pass(10 * 60 * 1000 + 1000);
    const id = app.run('rec.id');
    app.shared.word = '尾';
    await app.pass(8000);
    assert.equal(segPuts(app).length, 2, mode + '：第二段还卡着没回');
    const stopping = app.run('stopRecording()');
    let seen = false;
    for (let i = 0; i < 40 && !seen; i++) { await app.pass(250, false); seen = app.shared.toasts.some(text => /已存在这台设备上/.test(text)); }
    assert.ok(seen, mode + '：前面的段还没传完也能告诉人已经存下了');
    const tail = [...store.rows.values()].find(row => row.recordingId === id && row.seq === 3);
    assert.ok(tail, mode + '：最后一段在手机里');
    assert.equal((await tail.blob.text()).split('尾').length - 1, 32, mode + '：最后 8 秒一块不少');
    assert.ok(store.rows.has(id + ':finish'), mode + '：收尾标记也在');
    void stopping; // 看到「已存」马上关掉：这一页不再动
    const again = await page({mode, store});
    await again.run('flushOutbox()');
    assert.deepEqual(segPuts(again).map(one => segOf(one.url)), [id + '/segments/2', id + '/segments/3']);
    assert.ok(segPuts(again)[1].bytes.includes('尾'.repeat(32)), mode + '：重开后最后那句传上去了');
    assert.equal(finishes(again, id), 1, mode + '：只收尾一次');
    assert.equal(store.rows.size, 0);
  }
});

test('补传碰上代理 502 错误页、回执读不完、网站正忙、限流：不碰页面，代理好了自己传完，转写和收尾都只一份', async () => {
  for (const trouble of ['502', '读不完', 'SEGMENT_BUSY', '限流']) {
    let fixed = false, tries = 0;
    const bad = () => trouble === '502' ? proxyPage() : trouble === '读不完' ? endless()
      : trouble === '限流' ? Response.json({error: {code: 'RATE_LIMITED', message: '请求较多'}}, {status: 429, headers: {'Retry-After': '200'}})
      : Response.json({error: {code: 'SEGMENT_BUSY', message: '这一段正在识别'}}, {status: 409});
    // 查这一条时，网站照实说这一段转没转完。
    const site = async (path, options) => !options?.method && /^\/recordings\/[^/]+$/.test(path)
      ? {segments: [{seq: 1, status: fixed ? 'done' : 'transcribing'}]} : {id: options?.body?.id, status: 'done'};
    const app = await page({site, put: async () => { tries++; return fixed ? Response.json({data: {status: 'done'}}) : bad(); }});
    await app.start();
    await app.pass(13000);
    const id = app.run('rec.id');
    const stopping = app.run('stopRecording()');
    await app.pass(trouble === '读不完' ? 3 * 60 * 1000 : 1000, false); await stopping;
    const flushing = app.run('flushOutbox()');
    await app.pass(trouble === '读不完' ? 3 * 60 * 1000 : 1000, false); await flushing;
    assert.ok([...app.rows.values()].some(row => row.blob), trouble + '：原声还在手机里');
    const before = tries;
    fixed = true;
    if (trouble === '限流') {
      await app.pass(150 * 1000, false);
      assert.equal(tries, before, '网站说等 200 秒，就不提前去碰');
    }
    await app.pass(10 * 60 * 1000, false);
    assert.equal(app.rows.size, 0, trouble + '：没人点，自己传完了');
    assert.equal(tries, before + 1, trouble + '：好了以后只再传一次');
    assert.equal(finishes(app, id), 1, trouble + '：只收尾一次');
  }
});

test('网站明确不收（和已存的不一样、已删）：不再自己重发，原声留着、写明原因；点重试才再试', async () => {
  for (const [status, code, message] of [[409, 'SEGMENT_CONFLICT', '同一分段已经保存了另一份音频'], [409, 'DELETED', '这条录音在最近删除里'], [404, 'NOT_FOUND', '没有这条录音']]) {
    let tries = 0;
    const app = await page({put: async () => { tries++; return Response.json({error: {code, message}}, {status}); }});
    await app.start();
    await app.pass(6000);
    const id = app.run('rec.id');
    const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
    await app.run('flushOutbox()');
    const after = tries;
    await app.pass(15 * 60 * 1000, false);
    await app.run('flushOutbox()');
    assert.equal(tries, after, code + '：不循环重发');
    assert.equal(finishes(app, id), 0);
    const [card] = plain(await app.run('localCards()'));
    assert.match(card.status_label, new RegExp('网站没收：' + message));
    await app.run(`flushOutbox(${JSON.stringify(id)})`);
    assert.equal(tries, after + 1, code + '：人点了重试就再试一次');
  }
});

test('网页随手记：中断就把这一条存好、说清楚，再录是新的一条；在线、断网都不撞段号，不盖掉上一份原声', async () => {
  for (const online of [true, false]) {
    const store = memoryDb();
    const app = await page({mode: 'note', store, site: async (path, options) => { if (!online) throw gone(); return {id: options?.body?.id, status: 'done'}; }});
    app.run('phoneWidth = () => false; wide = () => true; labelRecordedNote = async () => {};');
    await app.start();
    assert.equal(app.run('rec.mode'), 'note');
    app.shared.word = '前';
    await app.pass(12000);
    const first = app.run('rec.id');
    app.shared.problem = 'ended'; app.shared.live = false; app.shared.recorder.stop();
    await app.pass(2000, false);
    assert.equal(app.run('rec'), null, '断了就收尾，不自己接着录');
    assert.match(app.shared.toasts.join(), /录音断了.*已录的这一条存好了.*再录一条新的/);
    app.shared.problem = ''; app.shared.live = true; app.shared.word = '后';
    await app.start();
    const second = app.run('rec.id');
    assert.notEqual(second, first, '再点就是新的一条');
    await app.pass(5000);
    const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
    if (online) {
      const urls = segPuts(app).map(one => segOf(one.url));
      assert.deepEqual(urls, [first + '/segments/1', second + '/segments/1']);
      assert.ok(segPuts(app)[0].bytes.includes('前'.repeat(40)) && !segPuts(app)[0].bytes.includes('后'));
      assert.ok(segPuts(app)[1].bytes.includes('后'.repeat(16)) && !segPuts(app)[1].bytes.includes('前'));
    } else {
      const rows = [...store.rows.values()].filter(row => row.blob);
      assert.deepEqual(rows.map(row => row.id).sort(), [first + ':1', second + ':1'].sort());
      assert.ok((await store.rows.get(first + ':1').blob.text()).includes('前'.repeat(40)), '上一份原声没被盖掉');
    }
  }
});

test('一直没声音：不登记、不切段、不传；离线录了好几段，补传时一个编号只登记一次', async () => {
  const quiet = await page();
  quiet.shared.live = false;
  await quiet.start();
  await quiet.pass(302 * 1000);
  assert.equal(quiet.clock(), 0);
  assert.deepEqual([quiet.created().length, quiet.shared.puts.length, quiet.rows.size], [0, 0, 0]);

  let down = true;
  const app = await page({mode: 'long', site: async (path, options) => { if (down) throw gone(); return {id: options?.body?.id, status: 'done'}; }});
  await app.start();
  await app.pass(12 * 60 * 1000);
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  const id = [...app.rows.values()].find(row => row.blob).recordingId;
  assert.equal([...app.rows.values()].filter(row => row.blob).length, 3);
  down = false;
  const asked = app.created().length;
  await app.run('flushOutbox()');
  assert.equal(app.created().length - asked, 1, '三段只登记一次');
  assert.equal(segPuts(app).length, 3);
  assert.equal(finishes(app, id), 1);
});

// 网站那头的一段：收下原声后转写中（重开前 1 分钟开始）。'late'：转写过 5 分钟正常写回；'exited'：转写请求半路退出，没人写回，
// 同一段再传上来时超过 10 分钟才收回重转（和网站 putSegment 一样）。
function stuckSegment(shared, kind) {
  const since = shared.t - 60 * 1000;
  const site = {status: 'transcribing', redone: 0, puts: []};
  const status = () => {
    if (site.status === 'transcribing' && kind === 'late' && shared.t - since >= 5 * 60 * 1000) site.status = 'done';
    return site.status;
  };
  site.put = url => {
    site.puts.push(shared.t);
    if (status() === 'transcribing' && shared.t - since >= 10 * 60 * 1000) { site.status = 'done'; site.redone++; }
    return status() === 'done' ? Response.json({data: {status: 'done'}})
      : Response.json({error: {code: 'SEGMENT_BUSY', message: '这一段正在识别'}}, {status: 409});
  };
  site.detail = id => ({id, status: 'transcribing', segments: [{seq: 1, status: status()}, {seq: 2, status: 'done'}]});
  return site;
}

test('网站收下原声后转写晚到或半路退出：重开停在日记页不碰页面，自己补完；忙的时候只查这一条、不重发原声、不读列表，全段到了才收尾一次', async () => {
  for (const kind of ['late', 'exited']) {
    const store = memoryDb();
    const busy = () => Response.json({error: {code: 'SEGMENT_BUSY', message: '这一段正在识别'}}, {status: 409});
    const first = await page({store, put: async url => /segments\/1$/.test(url) ? busy() : Response.json({data: {status: 'done'}})});
    await first.start();
    await first.pass(5 * 60 * 1000 + 10000);
    const id = first.run('rec.id');
    const stopping = first.run('stopRecording()'); await first.settle(); await stopping;
    assert.deepEqual([...store.rows.values()].filter(row => row.blob).map(row => row.seq).sort(), [1], kind + '：第 2 段（尾巴）网站收了，第 1 段卡着');
    assert.ok(store.rows.has(id + ':finish'));
    assert.equal(finishes(first, id), 0, kind + '：第 1 段没到，不能先收尾');

    let site;
    const again = await page({store,
      put: async url => /segments\/1$/.test(url) ? site.put(url) : Response.json({data: {status: 'done'}}),
      site: async (path, options) => path === '/recordings/' + id && !options?.method ? site.detail(id) : {id, status: 'done'}});
    site = stuckSegment(again.shared, kind);
    const t0 = again.shared.t;
    await again.run('flushOutbox()');
    assert.equal(site.puts.length, 1, kind + '：重开先传一次，网站说正忙');
    await again.pass(2 * 60 * 1000, false);
    assert.equal(finishes(again, id), 0, kind + '：这段还没转完，不收尾');
    await again.pass(20 * 60 * 1000, false);
    assert.equal(store.rows.size, 0, kind + '：没人碰页面，自己补完了');
    assert.equal(finishes(again, id), 1, kind + '：只收尾一次');
    assert.equal(site.puts.length, 2, kind + '：原声只多发了一次');
    assert.equal(site.redone, kind === 'exited' ? 1 : 0, kind + '：网站只重转一份');
    const resent = (site.puts[1] - t0) / 1000;
    if (kind === 'late') assert.ok(resent >= 4 * 60 && resent <= 9 * 60, '转写晚到：转完以后很快就传：' + resent + ' 秒');
    else assert.ok(resent >= 10 * 60 && resent <= 11 * 60, '半路退出：过了网站收回的时间才再传：' + resent + ' 秒');
    const looked = again.shared.asked.filter(one => one.path === '/recordings/' + id && one.method === 'GET').length;
    assert.ok(looked >= 1 && looked <= 8, kind + '：只查这一条，查了 ' + looked + ' 次');
    assert.equal(again.shared.asked.filter(one => one.path === '/recordings' && one.method === 'GET').length, 0, kind + '：不读整个列表');
  }
});

test('第一次碰上限流就记住网站说的等待时间：结束后的补传和登记都等到点', async () => {
  let limited = true, tries = 0;
  const limit = () => Response.json({error: {code: 'RATE_LIMITED', message: '请求较多'}}, {status: 429, headers: {'Retry-After': '200'}});
  const app = await page({put: async () => { tries++; return limited ? limit() : Response.json({data: {status: 'done'}}); }});
  await app.start();
  await app.pass(5 * 60 * 1000 + 10000);
  assert.equal(tries, 1, '第 1 段碰上限流');
  const id = app.run('rec.id');
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  await app.run('flushOutbox()');
  assert.equal(tries, 1, '结束和补传都没在等待时间里再去碰');
  limited = false;
  await app.pass(200 * 1000, false);
  assert.equal(app.rows.size, 0);
  assert.equal(tries, 3, '到点以后两段各传一次');
  assert.equal(finishes(app, id), 1);

  // 登记第一次就碰上限流：不当成拒收，到点自己再登记。
  let registerLimited = true;
  const reg = await page({site: async (path, options) => {
    if (path === '/recordings' && options?.method === 'POST' && registerLimited)
      throw Object.assign(new Error('请求较多'), {status: 429, code: 'RATE_LIMITED', retryAfterMs: 90 * 1000});
    return {id: options?.body?.id, status: 'done'};
  }});
  await reg.start();
  await reg.pass(30 * 1000);
  assert.equal(reg.created().length, 1);
  assert.ok(!reg.shared.toasts.some(text => /不收/.test(text)), '限流不说网站不收');
  registerLimited = false;
  await reg.pass(50 * 1000);
  assert.equal(reg.created().length, 1, '没到网站说的时间不再登记');
  await reg.pass(30 * 1000);
  assert.equal(reg.created().length, 2, '到点自己再登记');
});

test('收尾时网站说还有段在识别：收尾标记留着，过一会儿自己再收尾，直到网站真收好', async () => {
  let pendingFinishes = 2;
  const app = await page({site: async (path, options) => /\/finish$/.test(path)
    ? {status: pendingFinishes-- > 0 ? 'transcribing' : 'done'} : {id: options?.body?.id, status: 'done'}});
  await app.start();
  await app.pass(13000);
  const id = app.run('rec.id');
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  assert.equal(finishes(app, id), 1);
  assert.ok(app.rows.has(id + ':finish'), '网站还没收好，收尾标记不能丢');
  await app.pass(3 * 60 * 1000, false);
  assert.equal(app.rows.size, 0, '没人碰页面，自己收好了');
  assert.equal(finishes(app, id), 3);
  await app.pass(10 * 60 * 1000, false);
  assert.equal(finishes(app, id), 3, '收好以后不再来');
});

test('当场第一次上传就说正忙：记下这一段，接着的补传只问这一条，不马上再发一遍原声', async () => {
  let tries = 0;
  const site = async (path, options) => !options?.method && /^\/recordings\/[^/]+$/.test(path)
    ? {segments: [{seq: 1, status: 'transcribing'}]} : {id: options?.body?.id, status: 'done'};
  const app = await page({site, put: async () => { tries++; return Response.json({error: {code: 'SEGMENT_BUSY', message: '这一段正在识别'}}, {status: 409}); }});
  await app.start();
  await app.pass(13000);
  const id = app.run('rec.id');
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  assert.equal(tries, 1);
  await app.run('flushOutbox()'); // 结束后页面刷新会补传一次
  assert.equal(tries, 1, '没有马上再发一遍原声');
  assert.equal(app.shared.asked.filter(one => one.path === '/recordings/' + id && one.method === 'GET').length, 1, '只问了这一条');
});

test('说正忙、可网站上其实没有这一段：照常再传，不干等', async () => {
  let tries = 0;
  const site = async (path, options) => !options?.method && /^\/recordings\/[^/]+$/.test(path) ? {segments: []} : {id: options?.body?.id, status: 'done'};
  const app = await page({site, put: async () => ++tries === 1
    ? Response.json({error: {code: 'SEGMENT_BUSY', message: '这一段正在识别'}}, {status: 409}) : Response.json({data: {status: 'done'}})});
  await app.start();
  await app.pass(13000);
  const id = app.run('rec.id');
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  await app.run('flushOutbox()');
  assert.equal(tries, 2);
  assert.equal(app.rows.size, 0);
  assert.equal(finishes(app, id), 1);
});
