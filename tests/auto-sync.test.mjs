import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutoSync, syncStatusText, AUTO_SYNC_INTERVAL_MS} from '../web/core/auto-sync.mjs';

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
  assert.equal(syncStatusText(b.statuses.at(-1), env.now()), '离线，稍后重试');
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

test('failures show 离线，稍后重试 without popups and recover on the next minute', async () => {
  const srv = server(), env = browser(), b = device(srv, env);
  await settle();
  let down = true;
  const original = srv.revision;
  b.sync.stop();
  const statuses = [];
  const sync = createAutoSync({window: env.window, document: env.document, now: env.now,
    readMarker: async () => { if (down) throw new Error('503'); return srv.revision; },
    refresh: async () => { b.todos = [...srv.todos]; }, onStatus: s => statuses.push(s)});
  await settle();
  assert.equal(syncStatusText(statuses.at(-1), env.now()), '离线，稍后重试');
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

test('status text', () => {
  const t = 10 * 3600000;
  assert.equal(syncStatusText({}, t), '');
  assert.equal(syncStatusText({syncedAt: t - 30000}, t), '刚刚已同步');
  assert.equal(syncStatusText({syncedAt: t - 3 * 60000}, t), '3 分钟前已同步');
  assert.equal(syncStatusText({syncedAt: t - 2 * 3600000}, t), '2 小时前已同步');
  assert.equal(syncStatusText({syncedAt: t, failed: true}, t), '离线，稍后重试');
  assert.equal(syncStatusText({syncedAt: t, waiting: true}, t), '有新内容，编辑完再更新');
});
