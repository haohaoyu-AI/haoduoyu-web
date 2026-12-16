import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { frontendSource } from './frontend-client.mjs';

// 2026-12-16：打完分马上换日期，刚打的分以前会丢（松手后要等 350 毫秒才存）。
// 复核两轮后改成做减法：拖动时不存、读回来的值不动滑块；松手那一刻按当时的日期和最后读到的版本直接存。
// 页面（收起来的那一行和滑块）只显示正在看的这一天的分。用真的打包文件跑，网络和页面节点是假的；计时器手动拨。

const A = '2026-01-10', B = '2026-01-11';

function fakeEl() {
  const classes = new Set(), kids = new Map(), attrs = {};
  return {
    textContent: '', value: '', innerHTML: '', hidden: false, disabled: false, dataset: {}, attrs,
    classList: {
      add: n => classes.add(n), remove: n => classes.delete(n), contains: n => classes.has(n),
      toggle(n, on) { const next = on === undefined ? !classes.has(n) : Boolean(on); if (next) classes.add(n); else classes.delete(n); return next; },
    },
    setAttribute(name, value) { attrs[name] = String(value); },
    querySelector(selector) { if (!kids.has(selector)) kids.set(selector, fakeEl()); return kids.get(selector); },
  };
}

async function fixture(server) {
  const score = fakeEl(), card = fakeEl(), timers = [];
  const document = {
    hidden: false, visibilityState: 'visible', addEventListener() {}, body: fakeEl(),
    documentElement: fakeEl(), createElement: fakeEl, getElementById: () => null, querySelectorAll: () => [],
    querySelector(selector) {
      if (selector === '#daily-score') return score;
      if (selector === '#daily-notes .notes-daycard') return card;
      if (selector === '#daily-score-status') return score.querySelector('#daily-score-status');
      return null;
    },
  };
  const context = vm.createContext({
    window: new EventTarget(), document, location: { href: 'http://localhost/' }, navigator: {},
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; }, clearTimeout(id) { if (timers[id - 1]) timers[id - 1].fn = null; },
    setInterval() { return 0; }, clearInterval() {},
    crypto, Blob, CustomEvent, EventTarget, Event, queueMicrotask, AbortController, URL, URLSearchParams, Response,
    console: { info() {}, log() {}, warn() {}, error() {} },
  });
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  score.querySelector('#daily-score-range').id = 'daily-score-range';
  context.range = score.querySelector('#daily-score-range');
  timers.length = 0; // 只拨这个测试自己排的计时器
  context.fakeApi = async (path, options = {}) => server(path, options);
  run(`state.me = { id: 'owner', csrfToken: 'test' }; api = fakeApi;`);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return {
    run, settle,
    fold: () => card.querySelector('[data-notes-day-fold]').querySelector('.notes-day-fold-score').textContent,
    number: () => score.querySelector('#daily-score-number').textContent,
    range: () => score.querySelector('#daily-score-range'),
    status: () => score.querySelector('#daily-score-status').textContent,
    async tick() { // 跑掉眼下排着的计时器
      const due = timers.splice(0);
      for (const timer of due) timer.fn?.();
      await settle();
    },
  };
}

function scoreServer(start) {
  const rows = new Map(Object.entries(start)), puts = [], calls = [], held = new Map();
  // hold('GET', 日期) / hold('PUT', 日期)：这条请求先挂着，等测试放行（release）或让它出错（fail）。
  const hold = (method, date) => {
    let release, fail; const gate = new Promise((ok, no) => { release = ok; fail = no; });
    held.set(method + ' ' + date, gate); return { release: () => release(), fail: error => fail(error) };
  };
  const server = async (path, options) => {
    if (path.startsWith('/daily-scores?month=')) return { items: [] };
    const date = path.startsWith('/daily-scores?date=') ? decodeURIComponent(path.split('=')[1]) : path.slice('/daily-scores/'.length);
    const method = options.method === 'PUT' ? 'PUT' : 'GET', key = method + ' ' + date, gate = held.get(key);
    calls.push({ method, date, ...(options.body || {}) });
    // 读取挂着的话，回的是挂起那一刻的旧值（模拟早发出、晚回来的读取）
    const snapshot = { ...(rows.get(date) || { score: null, version: 0 }) };
    if (gate) { held.delete(key); await gate; }
    if (method === 'GET') return { date, ...snapshot, can_edit: true };
    puts.push({ date, ...options.body });
    const row = { score: options.body.score, version: (rows.get(date)?.version || 0) + 1 };
    rows.set(date, row);
    return { date, ...row, can_edit: true };
  };
  return { server, rows, puts, calls, hold };
}
const C = '2026-01-12';
const puts = s => s.puts.map(put => [put.date, put.score, put.version]);
// 按下、拖到 value（只出 input，不存）；松手（pointerup + change）。旧代码没有 scorePointer，只按 input / change 走。
const press = f => f.run(`typeof scorePointer === 'function' && scorePointer({ type: 'pointerdown', target: range })`);
function drag(f, value) { press(f); f.range().value = String(value); f.run(`dailyScoreInput(range, false)`); }
async function letGo(f, value = f.range().value) {
  f.range().value = String(value);
  f.run(`typeof scorePointer === 'function' && scorePointer({ type: 'pointerup', target: range }); dailyScoreInput(range, true)`);
  await f.settle();
}
async function open(f, date) { f.run(`setDailyNotesRouteDate('${date}'); paintDailyScore()`); await f.run(`readDailyScore('${date}')`); }

test('松手马上照当天存：换到别的日子也不丢，收起那一行只显示正在看的这天', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 }, [B]: { score: 6, version: 1 } });
  const f = await fixture(s.server);
  await open(f, A); assert.equal(f.number(), '4');
  drag(f, 8); assert.equal(f.fold(), '8 分 · 不错'); await letGo(f);
  assert.deepEqual(puts(s), [[A, 8, 3]], '松手就发，不等计时');
  f.run(`setDailyNotesRouteDate('${B}'); paintDailyScore()`);
  assert.equal(f.fold(), '这天打几分', 'B 的分还没读回来时，不把 A 的分挂到 B 上');
  await f.run(`readDailyScore('${B}')`);
  assert.equal(f.fold(), '6 分 · 一般'); assert.equal(f.number(), '6');
  await open(f, A); assert.equal(f.fold(), '8 分 · 不错');
});

test('拖动时不存，松手只存最后的分', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 } });
  const f = await fixture(s.server);
  await open(f, A);
  drag(f, 6); drag(f, 7); drag(f, 9); await f.tick(); await f.settle();
  assert.deepEqual(puts(s), [], '还按着就不存');
  await letGo(f);
  assert.deepEqual(puts(s), [[A, 9, 3]]);
  assert.equal(f.fold(), '9 分 · 很好'); assert.equal(f.run(`scoreRecord.version`), 4);
});

test('复核 1：存的时候切走又切回来，读回来的旧分不盖住刚打的分', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 }, [B]: { score: 6, version: 1 } });
  const f = await fixture(s.server);
  await open(f, A);
  const slow = s.hold('PUT', A);
  drag(f, 8); await letGo(f);
  f.run(`setDailyNotesRouteDate('${B}'); paintDailyScore()`);
  await open(f, A); // 读回来的是旧的 4 分
  assert.equal(f.fold(), '8 分 · 不错');
  slow.release(); await f.settle();
  assert.deepEqual(puts(s), [[A, 8, 3]]); assert.equal(f.fold(), '8 分 · 不错');
});

test('复核 1：早发出的读取在保存之后才回来，不把页面退回旧分', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 } });
  const f = await fixture(s.server);
  await open(f, A);
  const late = s.hold('GET', A);
  const reading = f.run(`readDailyScore('${A}')`); // 这时服务器还是 4 分第 3 版
  drag(f, 8); await letGo(f);
  assert.deepEqual(s.rows.get(A), { score: 8, version: 4 });
  late.release(); await reading;
  assert.equal(f.fold(), '8 分 · 不错', '旧的 4 分第 3 版回来晚了，不用');
  assert.equal(f.run(`scoreRecord.version`), 4);
});

test('复核 1：前一天还在存时改另一天，来回切几次也照存，各用各的版本', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 }, [B]: { score: 6, version: 1 } });
  const f = await fixture(s.server);
  await open(f, A);
  const slow = s.hold('PUT', A);
  drag(f, 8); await letGo(f);
  await open(f, B); drag(f, 7); await letGo(f);
  await open(f, A); assert.equal(f.fold(), '8 分 · 不错');
  await open(f, B); assert.equal(f.fold(), '7 分 · 还不错', 'B 读回来的 6 分不盖住刚打的 7 分');
  slow.release(); await f.settle(); await f.settle();
  assert.deepEqual(puts(s), [[A, 8, 3], [B, 7, 1]]);
  assert.equal(f.fold(), '7 分 · 还不错');
});

test('复核 2：已经离开的那天读取失败，不挡住正在看的这天', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 }, [B]: { score: 6, version: 1 }, [C]: { score: 2, version: 1 } });
  const f = await fixture(s.server);
  await open(f, A);
  const slowRead = s.hold('GET', B);
  f.run(`setDailyNotesRouteDate('${B}')`); const readingB = f.run(`readDailyScore('${B}')`);
  await open(f, C);
  drag(f, 9);
  slowRead.fail(Object.assign(new Error('断网了'), { status: 0 })); await readingB;
  assert.equal(f.fold(), '9 分 · 很好', 'C 的分没被清空');
  assert.equal(f.run(`scoreRecord.date`), C); assert.equal(f.run(`scoreRecord.canEdit`), true, '滑块没被禁用');
  await letGo(f);
  assert.deepEqual(puts(s), [[C, 9, 1]], 'C 照样存上');
});

test('复核2-1：先松手打 7 分，马上又按住拖到 9 分停一会儿，中间不被拉回 7 分，松手存 9 分', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 } });
  const f = await fixture(s.server);
  await open(f, A);
  drag(f, 7); f.run(`dailyScoreInput(range, true)`); // 松手（7 分）
  drag(f, 9); // 0.07 秒后又按住拖到 9
  await f.tick(); await f.settle(); await f.tick(); await f.settle(); // 停半秒：旧做法这里到点存分
  await f.run(`readDailyScore('${A}')`); // 中间读回来一次
  assert.equal(f.range().value, '9', '手指下的滑块不被拉回去');
  assert.equal(f.fold(), '9 分 · 很好');
  await letGo(f);
  assert.equal(f.range().value, '9');
  assert.deepEqual(puts(s), [[A, 7, 3], [A, 9, 4]], '最后存的是 9 分');
  assert.equal(f.fold(), '9 分 · 很好');
});

test('复核2-2：打完分马上切走又切回来，这次重读失败，刚打的分照样存上，还能接着改', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 }, [B]: { score: 6, version: 1 } });
  const f = await fixture(s.server);
  await open(f, A);
  drag(f, 8); f.run(`dailyScoreInput(range, true)`); // 松手
  f.run(`setDailyNotesRouteDate('${B}'); paintDailyScore()`);
  const broken = s.hold('GET', A);
  f.run(`setDailyNotesRouteDate('${A}'); paintDailyScore()`); const reading = f.run(`readDailyScore('${A}')`);
  broken.fail(Object.assign(new Error('连接失败'), { status: 0 })); await reading; await f.tick(); await f.settle();
  assert.deepEqual(puts(s), [[A, 8, 3]], '8 分发出去了');
  assert.equal(f.fold(), '8 分 · 不错');
  assert.equal(f.run(`scoreRecord.canEdit`), true, '重读失败也不锁滑块');
  drag(f, 9); await letGo(f);
  assert.deepEqual(puts(s), [[A, 8, 3], [A, 9, 4]], '按最后存好的版本接着存');
});

test('保存真失败：分数留在页面上并提示，再松手一次用同一个保存编号重存', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 } });
  const f = await fixture(s.server);
  await open(f, A);
  const down = s.hold('PUT', A);
  drag(f, 8); f.run(`dailyScoreInput(range, true)`);
  down.fail(Object.assign(new Error('网站暂时不可用'), { status: 503 })); await f.settle(); await f.settle();
  assert.equal(f.fold(), '8 分 · 不错', '没存上的分还在');
  assert.match(f.status(), /再松手一次/);
  await letGo(f, 8); // 原地再松手一次
  const tries = s.calls.filter(call => call.method === 'PUT');
  assert.equal(tries.length, 2); assert.equal(tries[1].save_id, tries[0].save_id);
  assert.deepEqual(puts(s), [[A, 8, 3]]); assert.equal(f.status(), '');
});
