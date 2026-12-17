// 录音页的假页面（2026-12-16 从 recording-starts-now.test.mjs 搬出来，点一下就录的测试也用）：
// 真的打包代码，假的麦克风、录音机、时钟、手机存储和网站。
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {frontendSource} from './frontend-client.mjs';
import {memoryDb} from './memory-outbox.mjs';

export const plain = value => JSON.parse(JSON.stringify(value));
export const gone = () => Object.assign(new Error('断网'), {code: 'NETWORK_UNAVAILABLE'});

/** 一个能自己拨钟的页面。site(path, options) 决定网站怎么答，put(url, init) 决定收不收音频。 */
export async function page({mode = 'diary', day = 'today', store = memoryDb(), site, put, switches = {recordingLibrary: true, diaryPage: true}} = {}) {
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
    navigate = () => {}; dailyNotesToday = () => '2026-12-16';
    watchMicrophone = stream => ({live: () => shared.live, problem: () => shared.problem, silentSince: () => 0, audioMs: () => shared.audio, stop() {}});
    showToast = toast = message => { shared.toasts.push(String(message)); };
    api = (path, options) => { shared.asked.push({path, body: options?.body, method: options?.method || 'GET'}); return shared.site(path, options); };
    apiNetwork = (path, options) => api(path, options);
    fetch = async (url, init) => { shared.puts.push({url: String(url), bytes: await init.body.text(),
      start: init.headers['X-Segment-Start-Ms'], duration: init.headers['X-Segment-Duration-Ms'],
      end: init.headers['X-Segment-Voice-End-Ms'], direct: init.headers['X-Note-Direct']}); return shared.put(url, init); };`);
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
    // 点一下就录以后，「录音」钮开的是还没定种类的（pick）；这里直接定好种类再开，测的是开麦、分段、补传那一套。
    async start() {
      run(`${draft} = {mode: ${JSON.stringify(mode)}, day: ${JSON.stringify(day)}, title: '', labels: new Set()};`);
      await run('startRecording()'); await settle();
    },
    clock: () => run('rec ? (rec.opening ? 0 : (rec.quietAt || rec.pausedAt || Date.now()) - rec.startedAt - rec.pausedTotal - rec.leadMs) : -1'),
    created: () => shared.asked.filter(one => one.path === '/recordings' && one.method === 'POST')};
  return app;
}
export const never = () => new Promise(() => {});
export const segOf = url => url.split('/recordings/')[1]?.split('/').slice(0, 3).join('/') || '';
export const segPuts = app => app.shared.puts.filter(one => /\/segments\/\d+$/.test(one.url));
export const finishes = (app, id) => app.shared.asked.filter(one => one.path === '/recordings/' + id + '/finish').length;

// 假麦克风每 250ms 交一个字，每次 stop 再交一个句号。逐段核对同号、连续时间和全部原声。
export function assertTake(puts, id, durations, words) {
  assert.equal(puts.length, durations.length);
  let start = 0;
  for (const [i, duration] of durations.entries()) {
    const one = puts[i];
    assert.equal(segOf(one.url), id + '/segments/' + (i + 1));
    assert.deepEqual([Number(one.start), Number(one.duration)], [start, duration]);
    assert.equal(one.bytes, words.slice(start / 250, (start + duration) / 250) + '。', '第 ' + (i + 1) + ' 段原声');
    start += duration;
  }
  assert.equal(Math.floor(start / 250), words.length);
}
