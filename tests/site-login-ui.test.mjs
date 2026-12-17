// 网站要登录以后（2026-12-17）的页面小规矩：设置链接页不能被「登录没了」换成登录框；旧的 ?page=login 书签登录后直接进工作台；
// 见过要登录的设备打开时不先按手机里存的画；登录没了把这台存的删掉（没存上的分数、小标题留着）、告诉别的标签页、整页重开；
// 密码表单写明 post，设置链接读完就从地址栏去掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {frontendBundle} from '../scripts/frontend-build.mjs';
import {runtime} from '../web/core/state.mjs';
import {sessionEnded, siteLoginSetupWanted} from '../web/pages/login.mjs';

test('the one-time setup page stays while the site answers "please sign in"', async t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'location'), lost = runtime.loginLost;
  t.after(() => {
    runtime.loginLost = lost;
    if (before) Object.defineProperty(globalThis, 'location', before); else delete globalThis.location;
  });
  let calls = 0;
  runtime.loginLost = () => { calls++; };
  Object.defineProperty(globalThis, 'location', {configurable: true, value: {search: '?page=setup', hash: '#' + 'a'.repeat(64)}});
  assert.equal(siteLoginSetupWanted(), true);
  sessionEnded(true);
  sessionEnded(false);
  assert.equal(calls, 0);
  // 提交设置时直接发给网站，不经过本机离线那层（那层第一次用会先问「我是谁」，没登录就回登录框）。
  const forms = await readFile(new URL('../web/forms.mjs', import.meta.url), 'utf8');
  assert.match(forms, /await apiNetwork\("\/auth\/setup"/);
});

// 打包后的页面放进一个假的浏览器里跑，网络和画面都自己接。
const source = Buffer.from(await frontendBundle()).toString('utf8').replace(/init\(\);\s*$/, '');
const LOGIN = {id: 'public-business', username: '公开编辑', publicBusiness: true, login: true};
const settle = async (times = 10) => { for (let i = 0; i < times; i++) await new Promise(resolve => setImmediate(resolve)); };
function client({page = '', seen = false, hash = '', session = null} = {}) {
  const nodes = new Map(), values = new Map(), replaced = [], moved = [], posted = [], channels = [];
  if (seen) values.set('haoduoyu.site-login.v1', '1');
  if (session) values.set('haoduoyu.session.v1', JSON.stringify(session));
  const node = () => ({innerHTML: '', dataset: {}, style: {}, attributes: {}, isConnected: true, events: {},
    querySelector() { return null; }, querySelectorAll() { return []; }, contains() { return false; },
    setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute(k) { delete this.attributes[k]; }, focus() {},
    addEventListener(name, handler) { this.events[name] = handler; }});
  for (const key of ['#app', '#overlay', '#init-retry']) nodes.set(key, node());
  const body = node(), document = {body, activeElement: body, visibilityState: 'visible',
    querySelector: key => nodes.get(key) || null, querySelectorAll: () => [], getElementById: id => nodes.get('#' + id) || null, addEventListener() {}};
  const search = page ? '?page=' + page : '';
  const location = {href: 'http://localhost/' + search + hash, pathname: '/', search, hash, replace(url) { moved.push(url); }, reload() { moved.push('reload'); }};
  class BroadcastChannel {
    constructor(name) { this.name = name; this.listeners = []; channels.push(this); }
    postMessage(message) { posted.push([this.name, message]); }
    addEventListener(type, callback) { if (type === 'message') this.listeners.push(callback); }
  }
  const context = vm.createContext({document, location, history: {pushState() {}, replaceState(_state, _title, url) { replaced.push(url); }},
    localStorage: {getItem: key => values.has(key) ? values.get(key) : null, setItem: (key, value) => values.set(key, String(value))},
    sessionStorage: {getItem() { return null; }, setItem() {}, removeItem() {}}, BroadcastChannel,
    window: {addEventListener() {}, scrollTo() {}, setInterval: () => 1, clearInterval() {}, dispatchEvent() {}},
    fetch: async () => { throw new Error('unexpected real transport'); }, Response, Headers, AbortController, AbortSignal, Event,
    DOMException, URL, URLSearchParams, Intl, console, structuredClone, crypto: {randomUUID: () => 'synthetic-id'},
    setTimeout(callback, ms) { return ms === 0 ? setTimeout(callback, 0) : 1; }, clearTimeout() {}, requestAnimationFrame() {}});
  new vm.Script(source).runInContext(context);
  vm.runInContext('resetSessionIndexes=()=>{};readRoute=()=>{};updateRoute=()=>{};stopPageEntry=()=>{};closePopover=()=>{};', context);
  return {context, nodes, values, replaced, moved, posted, channels, node, run: code => vm.runInContext(code, context)};
}

test('an old ?page=login bookmark, a fresh login and an already signed-in device all go straight into the workbench', async () => {
  for (const freshLogin of [false, true]) {
    const app = client({page: 'login'});
    let login = 0, shell = 0;
    app.context.fakeApi = async path => path === '/auth/me' ? LOGIN : [];
    app.context.fakeLogin = () => login++;
    app.context.fakeShell = () => shell++;
    app.run('api=fakeApi;renderLogin=fakeLogin;renderShell=fakeShell;renderInitializationError=()=>{}');
    await app.run(`init({freshLogin:${freshLogin}})`);
    assert.equal(login, 0, '不再画登录框');
    assert.equal(shell, 1);
    assert.deepEqual(app.replaced, ['/'], '地址里的 page=login 去掉');
    assert.equal(app.values.get('haoduoyu.site-login.v1'), '1', '记下这台见过网站要登录');
  }
  // 网站还公开（没打开登录）时，?page=login 照旧是管理员登录页。
  const old = client({page: 'login'});
  let login = 0;
  old.context.fakeApi = async path => path === '/auth/me' ? {id: 'public-business', username: '公开编辑', publicBusiness: true} : [];
  old.context.fakeLogin = () => login++;
  old.run('api=fakeApi;renderLogin=fakeLogin;renderShell=()=>{};renderInitializationError=()=>{}');
  await old.run('init()');
  assert.equal(login, 1);
  assert.equal(old.values.get('haoduoyu.site-login.v1'), undefined);
});

test('a device that has seen the login does not paint from the phone before the site says who it is', () => {
  const session = {me: LOGIN, accounts: [], diaryPage: true};
  for (const page of ['todos', 'notes']) {
    assert.notEqual(client({page, session}).run('openFromPhone(false)'), null, '网站还公开时照旧先画');
    assert.equal(client({page, session, seen: true}).run('openFromPhone(false)'), null, page);
  }
});

test('losing the login wipes this device but keeps unsent diary scores, tells the other tabs and reopens the whole page', async () => {
  const app = client({page: 'todos', seen: true, session: {me: LOGIN, accounts: []}});
  app.nodes.set('#page-content', app.node());
  app.nodes.get('#app').innerHTML = '<main>手机里的日记</main>';
  const offline = [];
  app.context.fakeForget = async () => { offline.push('forget'); };
  app.run('forgetOfflineLogin=fakeForget');
  await app.run(`Promise.all([localCopies.put("diary/meta",{who:"public-business",items:[{date:"2026-12-16",score:7}],waits:[{date:"2026-12-17",score:8}]}),
    localCopies.put("diary/catalog",{months:["2026-12"]}),localCopies.put("diary/text/2026-12",[{date:"2026-12-16",text:"合成日记"}])])`);
  await app.run('runtime.loginLost()');
  assert.equal(app.nodes.get('#app').innerHTML, '', '先把页面清空');
  assert.equal(app.values.get('haoduoyu.session.v1'), '');
  assert.deepEqual(offline, ['forget']);
  assert.equal(await app.run('localCopies.get("diary/catalog")'), undefined);
  assert.equal(await app.run('localCopies.get("diary/text/2026-12")'), undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(await app.run('localCopies.get("diary/meta")'))),
    {who: 'public-business', items: [], waits: [{date: '2026-12-17', score: 8}]}, '没存上的分数留着，存上的删');
  assert.deepEqual(app.posted, [['haoduoyu-site-login', 'signed-out']]);
  assert.deepEqual(app.moved, ['/']);
  // 别的标签页收到消息：也清掉、整页重开，但不再转告。
  const other = client({page: 'notes', seen: true});
  other.nodes.set('#page-content', other.node());
  other.context.fakeApi = async path => path === '/auth/me' ? LOGIN : [];
  other.context.fakeForget = async () => {};
  other.run('api=fakeApi;forgetOfflineLogin=fakeForget;renderLogin=()=>{};renderShell=()=>{};renderInitializationError=()=>{}');
  await other.run('init()');
  assert.equal(other.channels.length, 1);
  for (const listener of other.channels[0].listeners) listener({data: 'signed-out'});
  await settle();
  assert.deepEqual(other.moved, ['/']);
  assert.deepEqual(other.posted, []);
  // 还没画出内容（打开时就发现没登录）：直接画登录框。
  const fresh = client({seen: true});
  let login = 0;
  fresh.context.fakeLogin = () => login++;
  fresh.context.fakeForget = async () => {};
  fresh.run('renderLogin=fakeLogin;forgetOfflineLogin=fakeForget');
  await fresh.run('runtime.loginLost()');
  assert.equal(login, 1);
  assert.deepEqual(fresh.moved, []);
});

test('opening without a login wipes what this device kept before showing the login box', async () => {
  const app = client({page: 'diary', seen: true, session: {me: LOGIN, accounts: []}});
  let login = 0;
  const offline = [];
  app.context.fakeApi = async () => { throw Object.assign(new Error('请先登录'), {status: 401, code: 'LOGIN_REQUIRED'}); };
  app.context.fakeLogin = () => login++;
  app.context.fakeForget = async () => { offline.push('forget'); };
  app.run('api=fakeApi;renderLogin=fakeLogin;forgetOfflineLogin=fakeForget;renderShell=()=>{};renderInitializationError=()=>{}');
  await app.run('localCopies.put("diary/catalog",{months:["2026-12"]})');
  await app.run('init()');
  assert.equal(login, 1);
  assert.deepEqual(offline, ['forget']);
  assert.equal(app.values.get('haoduoyu.session.v1'), '');
  assert.equal(await app.run('localCopies.get("diary/catalog")'), undefined);
});

test('password forms say post, and the setup link leaves the address bar as soon as it is read', () => {
  const app = client();
  app.run('renderLogin()');
  assert.match(app.nodes.get('#app').innerHTML, /<form id="login-form" aria-label="登录" method="post" action="\/">/);
  const token = 'b'.repeat(64), setup = client({page: 'setup', hash: '#' + token});
  setup.run('renderSiteLoginSetup()');
  assert.match(setup.nodes.get('#app').innerHTML, /<form id="setup-form" aria-label="设置用户名和密码" method="post" action="\/">/);
  assert.deepEqual(setup.replaced, ['/?page=setup']);
  assert.equal(setup.run('siteLoginSetupCode()'), token);
  setup.run('siteLoginSetupForget()');
  assert.equal(setup.run('siteLoginSetupCode()'), '');
  const account = setup.run('siteLoginAccountHtml({username:"haoduoyu",devices:1,connectors:[{id:"x",name:"老凭证",kind:"key"}]})');
  assert.match(account, /<form id="site-login-password-form" class="detail-section" method="post" action="\/">/);
  assert.match(account, /老 API 凭证/);
});
