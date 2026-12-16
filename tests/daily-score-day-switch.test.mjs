import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { frontendSource } from './frontend-client.mjs';

// 2026-12-16：打完分（松手）350 毫秒内换到别的日子，刚打的分以前会丢。
// 现在照原来那一天存；页面（收起来的那一行和滑块）只显示正在看的这一天的分。
// 用真的打包文件跑，网络和页面节点是假的；计时器手动拨。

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
  timers.length = 0; // 只拨这个测试自己排的计时器
  context.fakeApi = async (path, options = {}) => server(path, options);
  run(`state.me = { id: 'owner', csrfToken: 'test' }; api = fakeApi;`);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return {
    run, settle,
    fold: () => card.querySelector('[data-notes-day-fold]').querySelector('.notes-day-fold-score').textContent,
    number: () => score.querySelector('#daily-score-number').textContent,
    async tick() { // 跑掉眼下排着的计时器
      const due = timers.splice(0);
      for (const timer of due) timer.fn?.();
      await settle();
    },
  };
}

function scoreServer(start) {
  const rows = new Map(Object.entries(start)), puts = [];
  const server = async (path, options) => {
    if (path.startsWith('/daily-scores?month=')) return { items: [] };
    if (path.startsWith('/daily-scores?date=')) {
      const date = decodeURIComponent(path.split('=')[1]);
      return { date, ...(rows.get(date) || { score: null, version: 0 }), can_edit: true };
    }
    const date = path.slice('/daily-scores/'.length);
    puts.push({ date, ...options.body });
    const row = { score: options.body.score, version: (rows.get(date)?.version || 0) + 1 };
    rows.set(date, row);
    return { date, ...row, can_edit: true };
  };
  return { server, rows, puts };
}

async function slideOnA(f) {
  f.run(`setDailyNotesRouteDate('${A}')`);
  await f.run(`readDailyScore('${A}')`);
  assert.equal(f.number(), '4');
  f.run(`dailyScoreInput({ value: '8' }, true)`);
  assert.equal(f.fold(), '8 分 · 不错');
}

test('打分后 350 毫秒内换日期、新日期的分先读回来：刚打的分照原来那天存', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 }, [B]: { score: 6, version: 1 } });
  const f = await fixture(s.server);
  await slideOnA(f);
  f.run(`setDailyNotesRouteDate('${B}'); paintDailyScore()`);
  assert.equal(f.fold(), '这天打几分', '换到 B、分还没读回来时，不能把 A 刚打的 8 分显示在 B 上');
  assert.equal(f.number(), '–');
  await f.run(`readDailyScore('${B}')`);
  assert.equal(f.fold(), '6 分 · 一般');
  await f.tick();
  assert.deepEqual(s.puts.map(put => [put.date, put.score, put.version]), [[A, 8, 3]], 'A 的 8 分按 A 原来的版本存上');
  assert.deepEqual(s.rows.get(A), { score: 8, version: 4 });
  assert.equal(f.fold(), '6 分 · 一般', 'A 存好以后，B 那一行还是 B 的分');
  assert.equal(f.number(), '6');
  assert.equal(f.run(`scoreRecord.date`), B);
});

test('打分后换日期、新日期的分还没读回来就到点：照样存到原来那天，不改 B 的显示', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 }, [B]: { score: 6, version: 1 } });
  const f = await fixture(s.server);
  await slideOnA(f);
  f.run(`setDailyNotesRouteDate('${B}'); paintDailyScore()`);
  await f.tick();
  assert.deepEqual(s.puts.map(put => [put.date, put.score, put.version]), [[A, 8, 3]]);
  assert.equal(f.fold(), '这天打几分', 'A 存好了也不把 A 的分挂到 B 上');
  await f.run(`readDailyScore('${B}')`);
  assert.equal(f.fold(), '6 分 · 一般');
  // 回到 A：读回来的是刚存好的 8 分
  f.run(`setDailyNotesRouteDate('${A}')`);
  await f.run(`readDailyScore('${A}')`);
  assert.equal(f.fold(), '8 分 · 不错');
});

test('没换日期时还是原来的样子：停下 350 毫秒才存一次，存的是最后的分', async () => {
  const s = scoreServer({ [A]: { score: 4, version: 3 } });
  const f = await fixture(s.server);
  await slideOnA(f);
  f.run(`dailyScoreInput({ value: '9' }, true)`);
  await f.tick();
  assert.deepEqual(s.puts.map(put => [put.date, put.score, put.version]), [[A, 9, 3]]);
  assert.equal(f.fold(), '9 分 · 很好');
  assert.equal(f.run(`scoreRecord.version`), 4);
});
