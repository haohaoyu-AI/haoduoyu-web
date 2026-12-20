// 网站要登录以后（2026-12-17）手机里存着的东西：退出就删（没传完的留着），在别处被退出、慢网重开也不先摆出来，
// 公开时期存下的不能接着当登录用，断网时只认 7 天内登录核实过的身份。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createOfflineRuntime} from '../web/offline/runtime.mjs';
import {localCopies} from '../web/core/local-first.mjs';
import {SITE_LOGIN_OFFLINE_MS, siteLoginOfflineAllowed, siteLoginSeen} from '../web/core/site-login-local.mjs';

const scope = 'a'.repeat(64), stamp = '2026-12-17T01:00:00.000Z', date = '2026-12-17', DAY = 86400000;
const settle = async (times = 8) => { for (let i = 0; i < times; i++) await new Promise(resolve => setImmediate(resolve)); };
const todo = (id, text, more = {}) => ({id: `00000000-0000-4000-8000-00000000000${id}`, date, text, completed: false, version: 1,
  created_at: stamp, updated_at: stamp, deleted_at: null, ...more});
const offlineError = () => Object.assign(new Error('没回应'), {code: 'NETWORK_UNAVAILABLE'});
const signInError = () => Object.assign(new Error('请先登录'), {status: 401, code: 'LOGIN_REQUIRED'});
const LOGIN = {id: 'public-business', username: '公开编辑', publicBusiness: true, login: true};
const PUBLIC = {id: 'public-business', username: '公开编辑', publicBusiness: true};
const all = (db, store) => db.transaction([store], 'readonly', tx => tx.getAll(store));

// 浏览器的 localStorage：记着「这台见过网站要登录」。
function browserStorage(t, seen) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), values = new Map(seen ? [['haoduoyu.site-login.v1', '1']] : []);
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
    getItem: key => values.has(key) ? values.get(key) : null, setItem: (key, value) => values.set(key, String(value))}});
  t.after(() => { if (before) Object.defineProperty(globalThis, 'localStorage', before); else delete globalThis.localStorage; });
  return values;
}
function phone(t, {seen = true, me = LOGIN} = {}) {
  browserStorage(t, seen);
  const db = createMemoryDB(), net = {asked: [], posts: [], time: Date.parse(stamp), me, answer: null, lost: 0};
  const request = async (path, opts = {}) => {
    net.asked.push(path);
    const special = net.answer?.(path, opts); if (special !== undefined) return special;
    if (path === '/auth/me') return net.me;
    if (path.startsWith('/workbench-snapshot/scope')) return {scope_id: scope, complete: true, projection: 'current'};
    if (path === '/todos' && opts.method === 'POST') { net.posts.push(opts.body); return todo(1, '', {...opts.body}); }
    if (path.startsWith('/todos?')) return {date, today: date, completed_mode: 'strike', preferences_version: 1, items: [todo(1, '合成待办')]};
    if (['/auth/sign-out', '/auth/sign-out-everywhere'].includes(path) && opts.method === 'POST') return {signed_out: true};
    throw offlineError();
  };
  const open = () => {
    const app = createOfflineRuntime({db, request, now: () => net.time, online: () => true, scopeProbe: true, scopeReuseMs: 30000,
      onIdentityLost: () => { net.lost++; }, features: {todos: true, notes: false, memos: false}});
    t.after(() => app.stop()); return app;
  };
  return {db, net, open};
}
async function filled(f) {
  const app = f.open();
  await app.call('/auth/me'); await app.call('/todos?date=' + date);
  await localCopies.put('notes/day/life', {scope, date, entries: []});
  assert.equal((await all(f.db, 'entities')).length, 1);
  return app;
}

test('signing out here forgets who it was and what was read, keeps unsent changes, and an offline reopen does not unlock', async t => {
  for (const path of ['/auth/sign-out', '/auth/sign-out-everywhere']) {
    const f = phone(t), app = await filled(f);
    // 断网时写了一条，还没传上去。
    f.net.answer = () => { throw offlineError(); };
    await app.call('/todos', {method: 'POST', body: {id: todo(2).id, date, text: '没传完的'}});
    f.net.answer = null;
    assert.deepEqual(await app.call(path, {method: 'POST'}), {signed_out: true});
    assert.equal((await all(f.db, 'meta')).some(row => row.key.includes('last-verified-identity')), false, path);
    assert.deepEqual((await all(f.db, 'entities')).map(row => row.dirty), [true], '只剩没传完的那条');
    assert.equal((await all(f.db, 'outbox')).length, 1);
    assert.equal(await localCopies.get('notes/day/life'), undefined);
    app.stop();
    // 断网重开：认不出人，什么也不摆出来。
    f.net.answer = () => { throw offlineError(); };
    const reopened = f.open();
    await assert.rejects(reopened.call('/auth/me'), {code: 'NETWORK_UNAVAILABLE'});
    assert.equal(await reopened.useSavedIdentity(LOGIN.id), false);
    reopened.stop();
  }
});

test('signed out elsewhere, reopened on a slow line: the phone copy is not shown on the old identity alone, and the late answer wipes it', async t => {
  for (const age of [DAY, 8 * DAY]) {
    const f = phone(t), first = await filled(f); first.stop();
    f.net.time += age;
    t.mock.timers.enable({apis: ['setTimeout']});
    const waiting = [];
    f.net.answer = path => path === '/auth/me' || path.startsWith('/workbench-snapshot/scope') ?
      new Promise((_, reject) => { waiting.push(reject); }) : undefined;
    const app = f.open();
    let settled = null;
    const asking = app.call('/auth/me').then(value => { settled = value; }, error => { settled = error; });
    await settle();
    assert.equal(settled, null, '网站还没答，先不摆');
    f.net.time += 10000; t.mock.timers.tick(10000); await settle();
    if (age < SITE_LOGIN_OFFLINE_MS) assert.equal(settled?.offlineIdentity, true, '一天前登录核实过：网站 10 秒没答，和断网一样先用手机里的');
    else assert.equal(settled, null, '8 天没核实过：只凭手机里存的身份不放行，接着等网站');
    for (const reject of waiting) reject(signInError());
    await asking; await settle();
    t.mock.timers.reset();
    if (age >= SITE_LOGIN_OFFLINE_MS) assert.equal(settled.code, 'LOGIN_REQUIRED');
    assert.equal(f.net.lost, 1, '网站说没登录，马上通知页面回登录框');
    assert.deepEqual(await all(f.db, 'entities'), []);
    assert.equal((await all(f.db, 'meta')).some(row => row.key.includes('last-verified-identity')), false);
    assert.equal(await localCopies.get('notes/day/life'), undefined);
    app.stop();
  }
});

test('copies kept while the site was public are sealed once it requires a login', async t => {
  const f = phone(t, {seen: false, me: PUBLIC}), first = await filled(f); first.stop();
  // 这台第一次收到「请先登录」以后（api.mjs 记下见过），断网重开不再拿公开时期的身份解锁。
  globalThis.localStorage.setItem('haoduoyu.site-login.v1', '1');
  f.net.answer = () => { throw offlineError(); };
  const offline = f.open();
  await assert.rejects(offline.call('/auth/me'), {code: 'NETWORK_UNAVAILABLE'});
  assert.equal(await offline.useSavedIdentity(PUBLIC.id), false);
  offline.stop();
  // 主人登录回来：同一个范围编号，公开时期读下的副本也不接着用，重新从网站读。
  f.net.answer = null; f.net.me = LOGIN;
  const back = f.open();
  assert.equal((await back.call('/auth/me')).login, true);
  assert.deepEqual(await all(f.db, 'entities'), []);
  assert.equal(await localCopies.get('notes/day/life'), undefined);
  await back.call('/todos?date=' + date);
  assert.equal((await all(f.db, 'entities')).length, 1);
  back.stop();
});

test('offline, a login checked within 7 days still opens the phone copy; older ones and the public era do not', async t => {
  const f = phone(t), first = await filled(f); first.stop();
  f.net.answer = () => { throw offlineError(); };
  f.net.time += 6 * DAY;
  const recent = f.open();
  assert.equal((await recent.call('/auth/me')).offlineIdentity, true);
  recent.stop();
  f.net.time += 2 * DAY;
  const old = f.open();
  await assert.rejects(old.call('/auth/me'), {code: 'NETWORK_UNAVAILABLE'});
  assert.equal(await old.useSavedIdentity(LOGIN.id), false);
  old.stop();
  // 网站出错、太忙、答的不是网站（代理页）也一样只认 7 天内的。
  const now = Date.parse(stamp);
  assert.equal(siteLoginSeen(), true);
  assert.equal(siteLoginOfflineAllowed({identity: LOGIN, verified_at: now - DAY}, now), true);
  assert.equal(siteLoginOfflineAllowed({identity: LOGIN, verified_at: now - 8 * DAY}, now), false);
  assert.equal(siteLoginOfflineAllowed({identity: LOGIN, verified_at: now + DAY}, now), false, '时间在将来的不认');
  assert.equal(siteLoginOfflineAllowed({identity: PUBLIC, verified_at: now}, now), false);
  assert.equal(siteLoginOfflineAllowed({identity: LOGIN}, now), false);
});

test('while the site is still public nothing changes: the saved public identity opens offline as before', async t => {
  const f = phone(t, {seen: false, me: PUBLIC}), first = await filled(f); first.stop();
  f.net.answer = () => { throw offlineError(); };
  f.net.time += 30 * DAY;
  const app = f.open();
  assert.equal((await app.call('/auth/me')).offlineIdentity, true);
  assert.equal(siteLoginSeen(), false);
  app.stop();
});

test('a site error after the login switch is treated like being offline, not like a password problem', async t => {
  const f = phone(t), first = await filled(f); first.stop();
  for (const error of [Object.assign(new Error('忙'), {status: 503}), Object.assign(new Error('太多'), {status: 429}),
    Object.assign(new Error('代理页'), {notFromSite: true})]) {
    f.net.answer = path => { if (path === '/auth/me') throw error; };
    const app = f.open();
    assert.equal((await app.call('/auth/me')).offlineIdentity, true, error.message);
    assert.equal((await all(f.db, 'entities')).length, 1, error.message);
    app.stop();
  }
});

const androidFlag = {headers: {'X-Recording-Client': 'android-v1'}};
const denied = (status = 401, code = 'UNAUTHORIZED') => Object.assign(Error('能力未授权'), {status, code});

test('公共工作台已核实名下范围，安卓录音能力单独拒绝，仍可读写自己的待办', async t => {
  for (const error of [denied(), denied(403, 'FORBIDDEN')]) {
    const f = phone(t, {seen: false, me: PUBLIC}), app = await filled(f);
    f.net.answer = path => { if (path === '/recordings/enabled') throw error; };
    await assert.rejects(app.call('/recordings/enabled', androidFlag), e => e === error);
    assert.equal(app.state.verifiedScope, scope);
    assert.equal((await app.localRead('/todos?date=' + date)).items[0].text, '合成待办');
    await app.call('/todos', {method: 'POST', body: {id: todo(2).id, date, text: '可输入'}});
    assert.equal((await all(f.db, 'outbox'))[0].scope, scope);
    assert.equal(f.net.lost, 0);
    app.stop();
  }
});

test('登录账号、过期登录、范围失败及其他接口拒绝都不能套用公共录音例外', async t => {
  for (const [me, path, opts, error] of [
    [LOGIN, '/recordings/enabled', androidFlag, denied()],
    [PUBLIC, '/recordings/enabled', androidFlag, signInError()],
    [PUBLIC, '/recordings/enabled', androidFlag, denied(403, 'RECORDING_OWNER_CHANGED')],
    [PUBLIC, '/recordings/enabled', {}, denied()],
    [PUBLIC, '/recordings/enabled', {...androidFlag, method: 'POST'}, denied()],
    [PUBLIC, '/recordings', androidFlag, denied()],
    [PUBLIC, '/workbench-snapshot/scope', androidFlag, denied()],
  ]) {
    const f = phone(t, {seen: false, me}), app = await filled(f);
    f.net.answer = target => { if (target === path) throw error; };
    await assert.rejects(app.call(path, opts), e => e === error);
    assert.equal(app.state.verifiedScope, null);
    await assert.rejects(app.call('/todos', {method:'POST', body:{id:todo(2).id, date, text:'不能提交'}}), {code:'OFFLINE_SCOPE_REQUIRED'});
    app.stop();
  }
});

test('旧录音能力的拒绝迟到，不能清除已切换且重新核实的账号，不能再读旧待办', async t => {
  const f = phone(t, {seen:false, me:PUBLIC}), app = await filled(f);
  const flag = Promise.withResolvers(), next = 'b'.repeat(64);
  f.net.answer = path => path === '/recordings/enabled' ? flag.promise : undefined;
  const pending = app.call('/recordings/enabled', androidFlag);
  await app.invalidate({forget:true, drop:true});
  f.net.me = {...LOGIN, recordingScope:next};
  f.net.answer = path => path === '/workbench-snapshot/scope' ? {scope_id:next,complete:true,projection:'current'} : undefined;
  await app.call('/auth/me');
  flag.reject(denied());
  await assert.rejects(pending, {code:'UNAUTHORIZED'});
  assert.equal(app.state.verifiedScope, next);
  assert.equal(app.state.identity.login, true);
  await assert.rejects(app.localRead('/todos?date=' + date), {code:'OFFLINE_CACHE_MISS'});
  assert.equal(f.net.posts.length, 0);
});
