import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutoSync, syncFailure, syncStatusText, AUTO_SYNC_INTERVAL_MS} from '../web/core/auto-sync.mjs';

// A fake browser window: manual clock and timers, visibility and online flags, real events.
function browser() {
  const window = new EventTarget(), document = new EventTarget();
  let time = 1_000_000, next = 1;
  const timers = new Map();
  Object.assign(window, {
    navigator: {onLine: true},
    setTimeout(fn, ms) { const id = next++; timers.set(id, {fn, at: time + ms}); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  document.visibilityState = 'visible';
  const env = {window, document, now: () => time, timers,
    async advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        time = due[1].at; timers.delete(due[0]); await due[1].fn(); await settle();
      }
      time = end; await settle();
    },
    async fire(target, type) { target.dispatchEvent(new Event(type)); await settle(); },
    async hide() { document.visibilityState = 'hidden'; await env.fire(document, 'visibilitychange'); },
    async show() { document.visibilityState = 'visible'; await env.fire(document, 'visibilitychange'); },
  };
  return env;
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

// One server, two devices. Each device page holds what it last read.
function server() {
  const s = {revision: 7, todos: ['旧的'], markerReads: 0, pageReads: 0};
  s.save = text => { s.todos = [...s.todos, text]; s.revision++; };
  return s;
}
function device(srv, env, {editing = () => false} = {}) {
  const page = {todos: [...srv.todos], statuses: []};
  page.sync = createAutoSync({window: env.window, document: env.document, now: env.now, editing,
    readMarker: async () => { srv.markerReads++; return srv.revision; },
    refresh: async () => { srv.pageReads++; page.todos = [...srv.todos]; },
    onStatus: status => page.statuses.push(status)});
  return page;
}

test('device B sees device A\'s save within one minute, with one marker read per minute and no page read when nothing changed', async () => {
  const srv = server(), envB = browser(), b = device(srv, envB);
  await settle();
  assert.equal(srv.markerReads, 1, 'baseline on start');
  await envB.advance(AUTO_SYNC_INTERVAL_MS * 3);
  assert.equal(srv.markerReads, 4);
  assert.equal(srv.pageReads, 0, 'idle minutes cost only the marker');
  srv.save('A 在手机上加的');
  await envB.advance(AUTO_SYNC_INTERVAL_MS - 1);
  assert.deepEqual(b.todos, ['旧的']);
  await envB.advance(1);
  assert.deepEqual(b.todos, ['旧的', 'A 在手机上加的']);
  assert.equal(srv.pageReads, 1);
  assert.equal(syncStatusText(b.statuses.at(-1), envB.now()), '刚刚已同步');
  b.sync.stop();
});

test('coming back to the window checks at once; hidden windows make no requests', async () => {
  const srv = server(), env = browser(), b = device(srv, env);
  await settle();
  await env.hide();
  await env.advance(AUTO_SYNC_INTERVAL_MS * 30);
  assert.equal(srv.markerReads, 1, 'nothing while minimised / locked / in the background');
  assert.equal(env.timers.size, 0);
  srv.save('A 在电脑上改的');
  // Switching back fires visibilitychange and focus together (and pageshow / resume after sleep): one check.
  env.document.visibilityState = 'visible';
  env.document.dispatchEvent(new Event('visibilitychange'));
  env.window.dispatchEvent(new Event('focus'));
  env.window.dispatchEvent(new Event('pageshow'));
  env.document.dispatchEvent(new Event('resume'));
  await settle();
  assert.equal(srv.markerReads, 2);
  assert.deepEqual(b.todos, ['旧的', 'A 在电脑上改的']);
  // The minute timer starts again only once visible.
  assert.equal(env.timers.size, 1);
  b.sync.stop();
});

test('a network return (online) and a computer waking from sleep both check', async () => {
  const srv = server(), env = browser(), b = device(srv, env);
  await settle();
  env.window.navigator.onLine = false;
  await env.fire(env.window, 'offline');
  assert.equal(syncStatusText(b.statuses.at(-1), env.now()), '离线，会自动重试');
  await env.advance(AUTO_SYNC_INTERVAL_MS);
  assert.equal(srv.markerReads, 1, 'no request while the browser says offline');
  srv.save('离线时别处加的');
  env.window.navigator.onLine = true;
  await env.advance(6000);
  await env.fire(env.window, 'online');
  assert.deepEqual(b.todos, ['旧的', '离线时别处加的']);
  assert.equal(syncStatusText(b.statuses.at(-1), env.now()), '刚刚已同步');
  // Sleep: timers stall, then the overdue minute timer fires on wake.
  srv.save('睡眠时加的');
  await env.advance(AUTO_SYNC_INTERVAL_MS * 60);
  assert.deepEqual(b.todos.at(-1), '睡眠时加的');
  b.sync.stop();
});

test('网站答了 503：说是网站的问题、不说离线，下一分钟自己恢复', async () => {
  const srv = server(), env = browser(), b = device(srv, env);
  await settle();
  let down = true;
  const original = srv.revision;
  b.sync.stop();
  const statuses = [];
  const sync = createAutoSync({window: env.window, document: env.document, now: env.now,
    readMarker: async () => { if (down) throw Object.assign(new Error('sync marker 503'), {status: 503}); return srv.revision; },
    refresh: async () => { b.todos = [...srv.todos]; }, onStatus: s => statuses.push(s)});
  await settle();
  assert.equal(syncStatusText(statuses.at(-1), env.now()), '网站暂时出错，会自动重试');
  down = false; srv.save('恢复后看到');
  assert.notEqual(srv.revision, original);
  await env.advance(AUTO_SYNC_INTERVAL_MS);
  // The page opened during the outage may be stale, so the first good check re-reads it.
  assert.equal(b.todos.at(-1), '恢复后看到');
  srv.save('再加一条');
  await env.advance(AUTO_SYNC_INTERVAL_MS);
  assert.equal(b.todos.at(-1), '再加一条');
  assert.equal(syncStatusText(statuses.at(-1), env.now()), '刚刚已同步');
  sync.stop();
});

test('typing is never interrupted: the update waits locally and lands once editing ends, with no extra requests', async () => {
  const srv = server(), env = browser();
  let typing = false;
  const b = device(srv, env, {editing: () => typing});
  await settle();
  typing = true;
  srv.save('A 加的');
  await env.advance(AUTO_SYNC_INTERVAL_MS);
  assert.deepEqual(b.todos, ['旧的'], 'nothing repainted under the cursor');
  assert.equal(syncStatusText(b.statuses.at(-1), env.now()), '有新内容，编辑完再更新');
  const marks = srv.markerReads;
  await env.advance(20000);
  assert.equal(srv.markerReads, marks, 'waiting for the edit costs no requests');
  assert.equal(srv.pageReads, 0);
  typing = false;
  await env.advance(2000);
  assert.deepEqual(b.todos, ['旧的', 'A 加的']);
  assert.equal(srv.pageReads, 1);
  b.sync.stop();
});

test('a page that was busy mid-read (refresh answers false) keeps the change and retries', async () => {
  const srv = server(), env = browser();
  let busy = true, refreshes = 0;
  const statuses = [];
  const sync = createAutoSync({window: env.window, document: env.document, now: env.now,
    readMarker: async () => srv.revision,
    refresh: async () => { refreshes++; return busy ? false : true; }, onStatus: s => statuses.push(s)});
  await settle();
  srv.save('x');
  await env.advance(AUTO_SYNC_INTERVAL_MS);
  assert.equal(refreshes, 1);
  busy = false;
  await env.advance(15000);
  assert.equal(refreshes, 2);
  await env.advance(AUTO_SYNC_INTERVAL_MS);
  assert.equal(refreshes, 2, 'applied once; unchanged minutes do not re-read');
  sync.stop();
});

test('429 waits for Retry-After', async () => {
  const env = browser();
  let reads = 0;
  const sync = createAutoSync({window: env.window, document: env.document, now: env.now,
    readMarker: async () => { reads++; throw Object.assign(new Error('429'), {retryAfterMs: 5 * AUTO_SYNC_INTERVAL_MS}); },
    refresh: async () => {}});
  await settle();
  await env.advance(4 * AUTO_SYNC_INTERVAL_MS);
  await env.fire(env.window, 'focus');
  assert.equal(reads, 1);
  await env.advance(2 * AUTO_SYNC_INTERVAL_MS);
  assert.equal(reads, 2);
  sync.stop();
});

// 页面读取的情况（core/page-reads.mjs）换成手动的。
function staleDevice(env, {refresh}) {
  const reads = {open: false, behind: false}, page = {reads, statuses: [], asked: 0, refreshes: 0, marker: async () => 7};
  page.sync = createAutoSync({window: env.window, document: env.document, now: env.now, reads: () => reads,
    markBehind: behind => { reads.behind = behind; }, readMarker: () => { page.asked++; return page.marker(); },
    refresh: async wanted => { page.refreshes++; return refresh(page, wanted); }, onStatus: status => page.statuses.push(status)});
  page.text = () => syncStatusText(page.statuses.at(-1), env.now());
  page.said = () => page.statuses.some(status => /已同步/.test(syncStatusText(status, env.now())));
  return page;
}

test('打开时拿手机里的顶上了：版本号没变也补核对一次，核对完才说已同步', async () => {
  const env = browser(), page = staleDevice(env, {refresh: () => {}});
  page.reads.open = true; await settle();
  assert.deepEqual([page.asked, page.refreshes, page.said()], [1, 0, false], '页面自己还在读，先不下结论');
  page.reads.behind = true; await env.advance(500);
  assert.equal(page.said(), false);
  page.reads.open = false; await env.advance(500);
  assert.deepEqual([page.refreshes, page.text()], [1, '刚刚已同步']);
  await env.advance(AUTO_SYNC_INTERVAL_MS * 2);
  assert.equal(page.refreshes, 1, '核对过就不再多读');
  page.sync.stop();
});

test('补核对时又没连上：还算没核对，隔一会儿再来；网站一答应马上补，不等下一轮', async () => {
  const env = browser(); let up = false;
  const page = staleDevice(env, {refresh: page => { if (!up) page.reads.behind = true; }});
  page.reads.behind = true; await settle();
  assert.deepEqual([page.refreshes, page.said(), page.text()], [1, false, '正在核对更新']);
  await env.advance(15000);
  assert.deepEqual([page.refreshes, page.said()], [2, false]);
  up = true; page.sync.pageRead('answered'); await settle();
  assert.deepEqual([page.refreshes, page.text()], [3, '刚刚已同步']);
  page.sync.stop();
});

test('核对被打断或出错：不算核对过；正在问版本号时网站答应了，问完接着补', async () => {
  const env = browser(); let answer = async () => false;
  const page = staleDevice(env, {refresh: () => answer()});
  page.reads.behind = true; await settle();
  assert.deepEqual([page.reads.behind, page.said()], [true, false]);
  answer = async () => { throw new Error('断了'); }; await env.advance(15000);
  assert.deepEqual([page.reads.behind, page.text()], [true, '离线，会自动重试']);
  let give; page.marker = () => new Promise(resolve => { give = () => resolve(7); }); answer = async () => {};
  await env.fire(env.window, 'focus'); await env.advance(15000);
  const before = page.refreshes; page.sync.pageRead('answered'); page.marker = async () => 7; give(); await settle();
  assert.deepEqual([page.refreshes > before, page.reads.behind, page.text()], [true, false, '刚刚已同步']);
  page.sync.stop();
});

test('status text', () => {
  const t = 10 * 3600000;
  assert.equal(syncStatusText({}, t), '');
  assert.equal(syncStatusText({syncedAt: t - 30000}, t), '刚刚已同步');
  assert.equal(syncStatusText({syncedAt: t - 3 * 60000}, t), '3 分钟前已同步');
  assert.equal(syncStatusText({syncedAt: t - 2 * 3600000}, t), '2 小时前已同步');
  assert.equal(syncStatusText({syncedAt: t, failed: true}, t), '离线，会自动重试');
  assert.equal(syncStatusText({syncedAt: t, failed: true, reason: 'offline'}, t), '离线，会自动重试');
  assert.equal(syncStatusText({syncedAt: t, failed: true, reason: 'site'}, t), '网站暂时出错，会自动重试');
  assert.equal(syncStatusText({syncedAt: t, failed: true, reason: 'login'}, t), '需要重新登录');
  assert.equal(syncStatusText({syncedAt: t, waiting: true}, t), '有新内容，编辑完再更新');
  assert.equal(syncStatusText({syncedAt: t, checking: true}, t), '正在核对更新');
  assert.equal(syncStatusText({syncedAt: t, checking: true, waiting: true}, t), '还没核对更新');
});

test('没连上的原因：没网、网站出错、要重新登录，各说各的', async () => {
  assert.equal(syncFailure(new Error('offline')), 'offline');
  assert.equal(syncFailure({code: 'NETWORK_UNAVAILABLE'}), 'offline');
  // 403 多半是网站前面的防护挡了一下，叫人重新登录也没用。
  for (const status of [403, 429, 500, 503]) assert.equal(syncFailure({status}), 'site');
  assert.equal(syncFailure({notFromSite: true}), 'site');
  assert.equal(syncFailure({status: 401}), 'login');
  const env = browser(); let error = Object.assign(new Error('x'), {status: 401});
  const statuses = [], text = () => syncStatusText(statuses.at(-1), env.now());
  const sync = createAutoSync({window: env.window, document: env.document, now: env.now,
    readMarker: async () => { if (error) throw error; return 7; }, refresh: async () => {}, onStatus: s => statuses.push(s)});
  await settle(); assert.equal(text(), '需要重新登录');
  error = new Error('offline'); await env.advance(AUTO_SYNC_INTERVAL_MS); assert.equal(text(), '离线，会自动重试');
  error = null; await env.advance(AUTO_SYNC_INTERVAL_MS); assert.equal(text(), '刚刚已同步');
  sync.stop();
});
