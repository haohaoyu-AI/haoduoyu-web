// 实测真实后端处理函数 timepostState（src/diary-weekly.mjs）跨端持久化、账号隔离、
// 两端同时打开、旧状态覆盖、离线恢复、提醒关闭与周日落盘查询。
import test from 'node:test';
import assert from 'node:assert/strict';
import { timepostState } from '../src/diary-weekly.mjs';
import { createTimepostState, markLetterRead } from '../shared/diary-timepost.mjs';

// 轻量本地 D1 兼容 audit 表模拟器（与 src/storage.mjs 接口一致）
function makeFakeDb() {
  const rows = new Map();
  let metaRev = 1;
  const runStmt = (sql, args) => {
    if (sql.includes('FROM matrix_control')) {
      return { first: { revision: metaRev }, results: [{ revision: metaRev }] };
    }
    if (sql.startsWith('UPDATE matrix_control')) {
      metaRev++;
      return { meta: { changes: 1 } };
    }
    if (sql.includes('SELECT detail_json FROM matrix_audit WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1')) {
      const [lo, hi] = args;
      const matched = [...rows.values()].filter(r => r.id >= lo && r.id < hi).sort((a, b) => b.id.localeCompare(a.id));
      return { first: matched[0] || null, results: matched.slice(0, 1) };
    }
    if (sql.includes('INSERT INTO matrix_audit')) {
      const [id, actor, action, entity_id, detail_json, created_at] = args;
      rows.set(id, { id, actor, action, entity_id, detail_json, created_at });
      return { meta: { changes: 1 } };
    }
    return { first: null, results: [], meta: { changes: 0 } };
  };
  return {
    prepare(sql) {
      let bound = [];
      const stmt = {
        bind(...a) { bound = a; return stmt; },
        async first() { return runStmt(sql, bound).first; },
        async all() { const r = runStmt(sql, bound); return { results: r.results }; },
        async run() { return runStmt(sql, bound); },
        _exec() { return runStmt(sql, bound); },
      };
      return stmt;
    },
    async batch(stmts) {
      return stmts.map(s => s._exec());
    },
  };
}

const makeReq = (method, body = null) => new Request('https://local.test/assistant/timepost-state', {
  method,
  headers: body ? { 'Content-Type': 'application/json' } : {},
  body: body ? JSON.stringify(body) : undefined,
});

test('跨端真实后端持久化：账号隔离、两端同时打开合并、防旧状态覆盖与提醒关闭', async () => {
  const db = makeFakeDb();
  const grantA = { userId: 101, session: 'sess-a' };
  const grantB = { userId: 202, session: 'sess-b' };

  // 1. 初始读取为空
  const initRes = await (await timepostState(db, makeReq('GET'), grantA)).json();
  assert.equal(initRes.data.version, 0);
  assert.deepEqual(initRes.data.state.read, {});

  // 2. 设备 1 已读周小结并写入后端
  const dev1State = markLetterRead(createTimepostState(), 'weekly:2026-12-28', 1, { at: 1000, deviceId: 'dev1' });
  const r1 = await (await timepostState(db, makeReq('POST', { state: dev1State, prefs: { enabled: true }, prefsUpdatedAt: 1000 }), grantA)).json();
  assert.equal(r1.data.version, 1);
  assert.equal(r1.data.state.read['weekly:2026-12-28'].version, 1);

  // 3. 账号 B 严格隔离，看不到账号 A 的任何状态
  const bRes = await (await timepostState(db, makeReq('GET'), grantB)).json();
  assert.equal(bRes.data.version, 0);
  assert.deepEqual(bRes.data.state.read, {});

  // 4. 设备 2 同时打开（持有旧空状态），离线读了月小结并关闭提醒后同步 -> 后端幂等合并，不覆盖设备 1 的周小结已读
  const dev2Stale = markLetterRead(createTimepostState(), 'monthly:2026-12', 1, { at: 2000, deviceId: 'dev2' });
  const r2 = await (await timepostState(db, makeReq('POST', { state: dev2Stale, prefs: { enabled: false }, prefsUpdatedAt: 2000 }), grantA)).json();
  assert.equal(r2.data.version, 2);
  assert.equal(r2.data.state.read['weekly:2026-12-28'].version, 1, '不得丢失设备 1 的周小结已读');
  assert.equal(r2.data.state.read['monthly:2026-12'].version, 1, '应保留设备 2 的月小结已读');
  assert.equal(r2.data.prefs.enabled, false, '较新的提醒关闭应生效');

  // 5. 设备 1 用更旧的 prefsUpdatedAt=1500 尝试覆盖 -> 不得覆盖设备 2 的关闭状态
  const r3 = await (await timepostState(db, makeReq('POST', { state: dev1State, prefs: { enabled: true }, prefsUpdatedAt: 1500 }), grantA)).json();
  assert.equal(r3.data.prefs.enabled, false, '旧时间戳不得覆盖较新的提醒关闭');
  assert.equal(r3.data.state.read['monthly:2026-12'].version, 1);
});

test('时间来信通知：断网重连不漏提醒、双端并发不重不漏、默认授权点一次即生效、周卡样式不被覆盖', async t => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../public/workbench.css', import.meta.url), 'utf8');
  assert.match(css, /\.tp-book \.tp-tile\{[^}]*padding:19px[^}]*background:#e5ecde/, '周卡 .tp-book .tp-tile 优先级高于 .tp-book button');
  assert.match(css, /@container\(max-width:620px\)\{[^\n]*\.tp-book \.tp-tile\{height:181px;padding:16px\}/, '窄屏周卡内边距不被覆盖');

  const { mountDiaryTimepost } = await import('../web/diary-timepost.mjs');
  const listeners = { doc: [], win: [] };
  const storage = new Map();
  const dispatched = [];
  let permState = 'granted';
  let permRequests = 0;

  function FakeNotification(title, opts) {
    dispatched.push({ title, body: opts?.body, tag: opts?.tag });
  }
  Object.defineProperty(FakeNotification, 'permission', { get: () => permState });
  FakeNotification.requestPermission = async () => { permRequests++; permState = 'granted'; return 'granted'; };

  function makeEl(tag = 'div') {
    const el = {
      tagName: tag.toUpperCase(), className: '', hidden: false, _html: '', children: [], attrs: {}, _listeners: {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
      appendChild(c) { this.children.push(c); return c; },
      remove() {},
      contains(x) { return x === this || this.children.includes(x); },
      addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); },
      removeEventListener(type, fn) { this._listeners[type] = (this._listeners[type] || []).filter(f => f !== fn); },
      async triggerClick(btn) { for (const fn of this._listeners.click || []) await fn({ target: btn }); },
      get innerHTML() { return this._html; },
      set innerHTML(v) { this._html = String(v); },
    };
    return el;
  }

  const origWindow = globalThis.window, origDoc = globalThis.document, origLS = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: k => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
  };
  globalThis.document = {
    createElement: tag => makeEl(tag),
    addEventListener: (type, fn) => listeners.doc.push({ type, fn }),
    removeEventListener: (type, fn) => { listeners.doc = listeners.doc.filter(x => x.fn !== fn); },
    head: makeEl('head'),
    getElementById: () => null,
  };
  globalThis.window = {
    Notification: FakeNotification,
    addEventListener: (type, fn) => listeners.win.push({ type, fn }),
    removeEventListener: (type, fn) => { listeners.win = listeners.win.filter(x => x.fn !== fn); },
  };
  t.after(() => {
    globalThis.window = origWindow;
    globalThis.document = origDoc;
    globalThis.localStorage = origLS;
  });

  const db = makeFakeDb();
  const grant = { userId: 303, session: 'sess-c' };
  let offline = true;
  const fetcher = async (path, opts = {}) => {
    if (offline) throw new Error('offline');
    const res = await timepostState(db, makeReq(opts.method || 'GET', opts.body || null), grant);
    return (await res.json()).data;
  };
  const weekly = { week: '2026-12-28', version: 1, title: '年末这一周', markdown: '周小结正文' };
  const nowMs = Date.parse('2027-01-04T09:00:00+08:00');

  // 1. 断网挂载：不应提前 markNotified，也不应发系统通知
  const c1 = makeEl('div');
  const m1 = mountDiaryTimepost(c1, { owner: 'u303', deviceId: 'dev1', nowMs, weekly, sundayDiaryReady: true, stateFetcher: fetcher });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(dispatched.length, 0, '断网时不得发出系统通知');
  assert.equal(m1.getState().state.notified['weekly:2026-12-28'], undefined, '断网推送失败前不得提前 markNotified');

  // 2. 恢复联网：online 事件触发 pull -> render -> flush -> 成功推送并只发一次通知
  offline = false;
  for (const l of listeners.win) if (l.type === 'online') l.fn();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(dispatched.length, 1, '恢复联网后应补发系统通知');
  assert.equal(dispatched[0].tag, 'weekly:2026-12-28');

  // 3. 第二台设备同时挂载（并发/后到）：后端已记录 notified，不应重复推送
  const c2 = makeEl('div');
  const m2 = mountDiaryTimepost(c2, { owner: 'u303-dev2', deviceId: 'dev2', nowMs, weekly, sundayDiaryReady: true, stateFetcher: fetcher });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(dispatched.length, 1, '第二台设备不应重复弹出已推送的通知');

  // 4. 默认授权（prefs.enabled=true 且 Notification.permission='default'）：点一次按钮即请求授权，不先关闭提醒
  permState = 'default';
  permRequests = 0;
  const c3 = makeEl('div');
  const m3 = mountDiaryTimepost(c3, { owner: 'u303-perm', deviceId: 'dev3', nowMs, weekly, sundayDiaryReady: true, remoteSync: false });
  const root3 = c3.children[0];
  const fakeBtn = {
    closest: sel => (sel === 'button' ? fakeBtn : null),
    hasAttribute: k => k === 'data-tp-toggle-pref',
  };
  root3.children.push(fakeBtn);
  await root3.triggerClick(fakeBtn);
  assert.equal(permRequests, 1, '默认授权态点一次即应触发 requestPermission');
  assert.equal(m3.getState().prefs.enabled, true, '点一次授权不得把 enabled 翻成 false');

  m1.destroy(); m2.destroy(); m3.destroy();

  // 5. 应用级未进日记页检查：授权后按时送达，同一周期复查不再查日记也不重复发，未授权 0 请求
  const { checkAppTimepostNotices } = await import('../web/diary-timepost.mjs');
  const dbApp = makeFakeDb();
  const grantApp = { userId: 404, session: 'sess-d' };
  const calls = [];
  const appFetcher = async (path, opts = {}) => {
    calls.push(`${opts.method || 'GET'} ${path}`);
    if (path === '/assistant/timepost-state') {
      const res = await timepostState(dbApp, makeReq(opts.method || 'GET', opts.body || null), grantApp);
      return (await res.json()).data;
    }
    if (path.startsWith('/assistant/weekly?')) return { week: '2026-12-28', version: 1, title: '周小结', markdown: '正文' };
    if (path.startsWith('/assistant/monthly?')) return null;
    if (path.startsWith('/assistant/day-line?')) return { version: 1, text: '周日已写' };
    return null;
  };
  permState = 'default';
  const skipped = await checkAppTimepostNotices({ owner: 'u404', nowMs, fetcher: appFetcher, force: true });
  assert.equal(skipped.checked, false);
  assert.equal(calls.length, 0, '未授权时不得发起任何请求');

  permState = 'granted';
  const beforeCount = dispatched.length;
  const rApp1 = await checkAppTimepostNotices({ owner: 'u404', nowMs, fetcher: appFetcher, force: true });
  assert.equal(rApp1.checked, true);
  assert.equal(rApp1.fetchedSummaries, true);
  assert.equal(rApp1.dispatched, 1, '未进日记页授权后应送达 1 条周小结提醒');
  assert.equal(dispatched.length, beforeCount + 1);

  const callsAfterFirst = calls.length;
  const rApp2 = await checkAppTimepostNotices({ owner: 'u404', nowMs, fetcher: appFetcher, force: false });
  assert.equal(rApp2.checked, false);
  assert.equal(calls.length, callsAfterFirst, '同一会话复查不得再次查询日记或后端');
});
