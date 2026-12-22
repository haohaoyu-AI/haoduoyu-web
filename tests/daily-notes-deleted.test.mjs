import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendSource} from './frontend-client.mjs';
import {createOfflineRuntime} from '../web/offline/runtime.mjs';
import {createMemoryDB, entityKey} from '../web/offline/db.mjs';

const source = await frontendSource();
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

// 一个假网站：几条碎碎念，删除、恢复都带版本核对，和 src/note-entries.mjs 一样。
function page({store = new Map(), user = 'me'} = {}) {
  const notes = new Map(), calls = [], timers = [];
  const node = tag => ({tag, children: [], dataset: {}, events: {}, hidden: false, textContent: '', isConnected: true, classList: {add() {}, remove() {}},
    setAttribute() {}, append(...rows) { this.children.push(...rows); }, remove() { this.gone = true; }, addEventListener(name, fn) { this.events[name] = fn; },
    querySelector() { return null; }});
  const toasts = node('div'), entry = node('button');
  toasts.children = []; Object.defineProperty(toasts, 'firstElementChild', {get() { return this.children[0]; }});
  const document = {body: node('body'), visibilityState: 'visible', addEventListener() {}, createElement: node, querySelectorAll: () => [],
    querySelector: selector => selector === '#toasts' ? toasts : null};
  const context = vm.createContext({AbortController, AbortSignal, DOMException, Headers, Response, URL, URLSearchParams, Intl, console, queueMicrotask, Date,
    crypto: {randomUUID: () => id(900 + calls.length)}, document, location: {href: 'http://localhost/', search: ''}, history: {replaceState() {}},
    localStorage: {getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value)}, CSS: {escape: value => value},
    window: {navigator: {onLine: true}, addEventListener() {}, setInterval() {}, matchMedia: () => ({matches: false})},
    setTimeout: (fn, ms) => { if (ms === 250) queueMicrotask(fn); else timers.push([fn, ms]); return timers.length; }, clearTimeout() {}, setInterval() {}, clearInterval() {}});
  new vm.Script(source).runInContext(context);
  const run = script => vm.runInContext(script, context);
  run(`state.me={id:${JSON.stringify(user)}}`);
  const site = {notes, calls, offline: false, busy: false, synced: [], restored: [], entry, toasts, run,
    async click() { const button = toasts.children.at(-1).children[1]; await button.events.click(); return toasts.children.at(-1); }};
  context.apiNetwork = async (path, options = {}) => {
    calls.push((options.method || 'GET') + ' ' + path);
    if (site.offline) throw Object.assign(new Error('连不上'), {code: 'NETWORK_UNAVAILABLE'});
    const row = notes.get(path.split('/')[2]);
    if (!row) throw Object.assign(new Error('没有'), {status: 404});
    if (options.method === 'POST') {
      if (options.body.version !== row.version || !row.deleted) throw Object.assign(new Error('版本不对'), {status: 409});
      row.deleted = false; row.deleted_at = null; row.version++;
      if (site.loseReply) { site.loseReply = false; throw Object.assign(new Error('答复丢了'), {code: 'NETWORK_UNAVAILABLE'}); }
    }
    return {...row};
  };
  context.getOfflineRuntime = () => ({state: {}, sync: async () => {}, noteQueueBusy: async () => site.busy, deletedNotes: async () => site.synced});
  context.hooks = {identity: () => run('state.me?.id'), root: () => ({querySelector: () => entry}), restored: async row => { site.restored.push(row.id); }};
  run('configureDeletedNotes(hooks)');
  site.add = (n, extra = {}) => { const row = {id: id(n), category: 'life', date: '2026-12-22', text: '第' + n + '条', version: 2, deleted: true, deleted_at: '2026-12-22T0' + n + ':00:00.000Z', ...extra}; notes.set(row.id, row); return row; };
  return site;
}
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

test('删完马上有「撤销」，点了走原来的恢复接口；页面重读那一天，「最近删除」跟着收起', async () => {
  const site = page(), row = site.add(1);
  site.run(`noteWasDeleted(${JSON.stringify(row)})`); await settle();
  assert.equal(site.toasts.children.at(-1).children[0].textContent, '已删除'); assert.equal(site.toasts.children.at(-1).children[1].textContent, '撤销');
  assert.equal(site.entry.hidden, false, '删过以后才出现「最近删除」');
  const toast = await site.click(); await settle();
  assert.equal(toast.gone, true); assert.equal(row.deleted, false); assert.deepEqual(site.restored, [row.id]);
  assert.deepEqual(site.calls, ['GET /note-entries/' + row.id, 'POST /note-entries/' + row.id + '/restore']);
  assert.equal(site.entry.hidden, true);
});

test('没网、答复丢了、删除还在排队：提示说清楚，再点一次能恢复，绝不恢复两遍', async () => {
  const site = page(), row = site.add(1);
  site.run(`noteWasDeleted(${JSON.stringify(row)})`);
  site.busy = true; let toast = await site.click();
  assert.match(toast.children[0].textContent, /删除还没传到网站/); assert.equal(site.calls.length, 0, '队列没清空前不去恢复');
  site.busy = false; site.offline = true; toast = await site.click();
  assert.match(toast.children[0].textContent, /没有网络/); assert.equal(row.deleted, true);
  site.offline = false; site.loseReply = true; toast = await site.click();
  assert.equal(row.version, 3); assert.equal(toast.gone, undefined);
  toast = await site.click();
  assert.equal(toast.gone, true); assert.equal(row.version, 3, '已经恢复了就不再发第二次');
});

test('名单：同步来的和这台刚删的合在一起、新删的在前；换了人看不到；重开还在', async () => {
  const store = new Map(), site = page({store}), mine = site.add(3);
  site.synced = [{id: id(1), category: 'work', date: '2026-12-20', deleted_at: '2026-12-20T01:00:00.000Z'}, {id: id(2), category: 'life', date: '2026-12-21', deleted_at: '2026-12-21T01:00:00.000Z'}];
  site.run(`noteWasDeleted(${JSON.stringify(mine)})`); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(await site.run('deletedNoteList()'))).map(row => row.id), [id(3), id(2), id(1)]);
  assert.doesNotMatch([...store.values()].join(), /第3条/, '只记编号，不另存一份字');
  assert.equal((await page({store}).run('deletedNoteList()')).length, 1);
  assert.equal((await page({store, user: 'other'}).run('deletedNoteList()')).length, 0);
});

test('本机库里只挑删掉的碎碎念，没有核实过身份就不给', async () => {
  const db = createMemoryDB(), scope = 'a'.repeat(64);
  const runtime = createOfflineRuntime({db, online: () => false, request: async () => { throw Object.assign(new Error('offline'), {code: 'NETWORK_UNAVAILABLE'}); }});
  assert.deepEqual(await runtime.deletedNotes(), []);
  runtime.state.scope = scope;
  const put = (owner, entity_id, value, extra = {}) => db.transaction(['entities'], 'readwrite', tx =>
    tx.put('entities', {key: entityKey(owner, entity_id), scope: owner, entity_id, server: value, ...extra}));
  const note = (n, extra) => ({id: id(n), category: 'life', date: '2026-12-2' + n, version: 2, deleted_at: null, ...extra});
  await put(scope, 'note-entry:' + id(1), note(1, {deleted_at: '2026-12-22T01:00:00.000Z'}));
  await put(scope, 'note-entry:' + id(2), note(2, {text: '还在'}));
  await put(scope, 'note-entry:' + id(3), note(3, {text: '本机刚删'}), {dirty: true, local: note(3, {deleted: true, deleted_at: '2026-12-22T02:00:00.000Z'})});
  await put(scope, 'todo:' + id(4), {id: id(4), date: '2026-12-22', deleted_at: '2026-12-22T02:00:00.000Z'});
  await put('b'.repeat(64), 'note-entry:' + id(5), note(5, {deleted_at: '2026-12-22T01:00:00.000Z'}));
  assert.deepEqual((await runtime.deletedNotes()).map(row => [row.id, row.date]), [[id(1), '2026-12-21'], [id(3), '2026-12-23']]);
  runtime.stop();
});
