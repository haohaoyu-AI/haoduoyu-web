// 网站要登录以后（2026-12-17）的页面小规矩：设置链接页不能被「登录没了」换成登录框；旧的 ?page=login 书签登录后直接进工作台；
// 见过要登录的设备打开时按手机里存的先摆好但不露出来，网站认出是同一个人才露；登录没了把这台存的删掉（没存上的分数、小标题留着）、告诉别的标签页、整页重开；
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
    addEventListener(name, handler) { this.events[name] = handler; },
    before(other) { if (other.id) nodes.set('#' + other.id, other); }, remove() { if (this.id) nodes.delete('#' + this.id); }});
  for (const key of ['#app', '#overlay', '#init-retry']) nodes.set(key, node());
  const body = node(), document = {body, activeElement: body, visibilityState: 'visible', createElement: () => node(),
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

// 「露没露」：整页藏着（visibility hidden、读屏读不到）时只有等待标志。
const veiled = app => app.nodes.get('#app').style.visibility === 'hidden' && app.nodes.get('#app').attributes['aria-hidden'] === 'true' &&
  app.nodes.has('#site-login-wait');
const shown = app => app.nodes.get('#app').style.visibility === '' && !('aria-hidden' in app.nodes.get('#app').attributes) &&
  !app.nodes.has('#site-login-wait');
const later = () => { let resolve, reject; const promise = new Promise((ok, no) => { resolve = ok; reject = no; }); return {promise, resolve, reject}; };

test('a device that has seen the login lays the saved page out hidden, and never uses a public-era session', () => {
  const session = {me: LOGIN, accounts: [], diaryPage: true};
  for (const seen of [true,false]) assert.equal(client({page:'diary',session,seen}).run('openFromPhone(false)'),null, '日记必须重新核实主人');
  for (const page of ['review']) {
    const open = client({page, session});
    open.run('renderShell=()=>{}');
    assert.notEqual(open.run('openFromPhone(false)'), null);
    assert.equal(open.nodes.get('#app').style.visibility, undefined, '网站还公开时照旧先画、马上露');
    const seen = client({page, session, seen: true});
    seen.run('renderShell=()=>{}');
    assert.notEqual(seen.run('openFromPhone(false)'), null, page);
    assert.ok(veiled(seen), page + '：先摆好，不露');
  }
  // 待办、碎碎念要先认下手机里存的身份才摆，摆的时候也藏着。
  const notes = client({page: 'notes', session, seen: true});
  notes.run('renderShell=()=>{}');
  const early = notes.run('openFromPhone(false)');
  assert.equal(early.shown, false);
  early.show();
  assert.ok(veiled(notes));
  // 存的是公开时期的身份：不用。
  const old = {me: {id: 'public-business', username: '公开编辑', publicBusiness: true}, accounts: [], diaryPage: true};
  for (const page of ['diary', 'todos']) assert.equal(client({page, session: old, seen: true}).run('openFromPhone(false)'), null, page);
});

test('the hidden page shows as soon as the site says it is the same person, without waiting for the account list', async () => {
  const app = client({page: 'review', seen: true, session: {me: LOGIN, accounts: [{id: 'a'}], diaryPage: true}});
  const me = later(), accounts = later();
  let shells = 0;
  app.context.fakeApi = path => path === '/auth/me' ? me.promise : path === '/accounts' ? accounts.promise : Promise.resolve({});
  app.context.fakeShell = () => shells++;
  app.run('api=fakeApi;renderShell=fakeShell;renderLogin=()=>{};renderInitializationError=()=>{};useSavedOfflineIdentity=async()=>true');
  const running = app.run('init()');
  await settle();
  assert.equal(shells, 1, '身份还没核实就先摆好了');
  assert.ok(veiled(app), '可是还没露');
  me.resolve(LOGIN);
  await settle();
  assert.ok(shown(app), '认出是同一个人就露，不等账号列表');
  accounts.resolve([{id: 'a'}]);
  await running;
  assert.equal(shells, 1, '没重画');
  assert.ok(shown(app));
  // 本机离线那层核实身份时，网站一答「我是谁」（数据范围还没核对完）就露；答的不是这个人就照旧藏着。
  for (const [answer, expected] of [[LOGIN, true], [{...LOGIN, id: 'someone-else'}, false], [{...LOGIN, login: undefined}, false]]) {
    const early = client({page: 'review', seen: true, session: {me: LOGIN, accounts: [], diaryPage: true}});
    early.context.fakeApi = () => new Promise(() => {});
    early.run('api=fakeApi;renderShell=()=>{};renderLogin=()=>{};renderInitializationError=()=>{};useSavedOfflineIdentity=async()=>true');
    void early.run('init()');
    await settle();
    assert.ok(veiled(early));
    early.context.answer = answer;
    early.run('siteLoginAnswered(answer)');
    assert.equal(shown(early), expected, JSON.stringify(answer));
  }
  // 待办、碎碎念：网站先答了、页面后摆，摆的时候就不用再藏。
  const notes = client({page: 'notes', seen: true, session: {me: LOGIN, accounts: [], diaryPage: true}});
  notes.run('renderShell=()=>{}');
  const early = notes.run('openFromPhone(false)');
  notes.context.answer = LOGIN;
  notes.run('siteLoginAnswered(answer)');
  early.show();
  assert.ok(!veiled(notes) && notes.nodes.get('#app').style.visibility !== 'hidden', '没藏');
});

test('the hidden page also shows as soon as the change number answers, which only a signed-in owner can read', async () => {
  for (const [status, expected] of [[200, true], [401, false], [503, false]]) {
    const app = client({page: 'review', seen: true, session: {me: LOGIN, accounts: [], diaryPage: true}});
    app.context.fakeApi = () => new Promise(() => {});
    app.context.fetch = async () => new Response(JSON.stringify({data: {revision: 7}}), {status, headers: {'Content-Type': 'application/json'}});
    app.run('api=fakeApi;renderShell=()=>{};renderLogin=()=>{};renderInitializationError=()=>{};useSavedOfflineIdentity=async()=>true');
    void app.run('init()');
    await settle();
    assert.ok(veiled(app));
    await app.run('readMarker()').catch(() => {});
    assert.equal(shown(app), expected, String(status));
  }
  // 放着没动的页面：变化号答「请先登录」（在别处退出、过期），也回登录框（先存好正在录的，见 runtime.loginLost）。
  for (const [code, lost] of [['LOGIN_REQUIRED', 1], ['UNAUTHORIZED', 0]]) {
    const app = client({page: 'notes', seen: true});
    app.context.fetch = async () => new Response(JSON.stringify({error: {code, message: '请先登录'}}), {status: 401, headers: {'Content-Type': 'application/json'}});
    app.context.lost = 0;
    app.run(`state.me=${JSON.stringify(LOGIN)};runtime.loginLost=()=>{lost++;}`);
    await app.run('readMarker()').catch(() => {});
    assert.equal(app.context.lost, lost, code);
  }
});

test('when the site says nobody is signed in, the hidden page is wiped and only the login box ever shows', async () => {
  const app = client({page: 'review', seen: true, session: {me: LOGIN, accounts: [], diaryPage: true}});
  const me = later(), seen = [];
  app.context.fakeApi = path => path === '/auth/me' ? me.promise : Promise.resolve({});
  app.context.fakeForget = async () => {};
  app.context.fakeShell = () => { app.nodes.get('#app').innerHTML = '手机里的日记'; };
  // 登录框用真的（它画完才露）。
  app.run('api=fakeApi;renderShell=fakeShell;forgetOfflineLogin=fakeForget;renderInitializationError=()=>{};useSavedOfflineIdentity=async()=>true');
  // 记下每次露出来时页面上是什么。
  const style = app.nodes.get('#app').style;
  let visibility;
  Object.defineProperty(style, 'visibility', {get: () => visibility,
    set: value => { visibility = value; if (value === '') seen.push(app.nodes.get('#app').innerHTML); }});
  const running = app.run('init()');
  await settle();
  assert.ok(veiled(app));
  me.reject(Object.assign(new Error('请先登录'), {status: 401, code: 'LOGIN_REQUIRED'}));
  await running;
  assert.equal(seen.length, 1, '只露了一次');
  assert.match(seen[0], /id="login-form"/, '露出来的是登录框');
  assert.doesNotMatch(seen.join(''), /手机里的日记/, '日记一眼都没露出来');
  assert.ok(shown(app));
  assert.equal(app.values.get('haoduoyu.session.v1'), '');
  // 另一个人：重开成新的人的页面，旧的也没露。
  const other = client({page: 'review', seen: true, session: {me: LOGIN, accounts: [], diaryPage: true}});
  const shells = [];
  other.context.fakeApi = async path => path === '/auth/me' ? {...LOGIN, id: 'someone-else'} : [];
  other.context.fakeShell = () => shells.push(other.run('state.me.id'));
  other.run('api=fakeApi;renderShell=fakeShell;renderLogin=()=>{};renderInitializationError=()=>{};useSavedOfflineIdentity=async()=>true');
  await other.run('init()');
  assert.deepEqual(shells, ['public-business', 'someone-else'], '按新的人重新摆');
  assert.ok(shown(other));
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

// 登录没了时正在录的（录音库、说话按钮）：先遮住整页（盖在录音面板、弹窗上面），等原声存进这台设备再清页面、回登录框，
// 最多等 8 秒；存下了，登录框上说一句，登录上就不再说（recording-hooks.mjs 的 loginKeepRecordings）。
test('losing the login covers the page first and waits up to 8 seconds for the recording in progress to be kept; the login box then says so', async () => {
  for (const finish of ['kept', 'slow']) {
    const app = client({page: 'notes', seen: true, session: {me: LOGIN, accounts: []}});
    app.nodes.set('#page-content', app.node());
    app.nodes.get('#app').innerHTML = '<main>手机里的碎碎念</main>';
    const tab = new Map(), timers = [], keeping = later();
    app.context.sessionStorage = {getItem: key => tab.has(key) ? tab.get(key) : null, setItem: (key, value) => tab.set(key, String(value)),
      removeItem: key => tab.delete(key)};
    app.context.setTimeout = (callback, ms) => { if (ms === 8000) timers.push(callback); else if (ms === 0) setTimeout(callback, 0); return 1; };
    const owners = [];
    app.context.fakeKeep = owner => { owners.push(owner); return keeping.promise; };
    app.context.fakeForget = async () => {};
    app.context.LOGIN = LOGIN;
    app.run('loginKeepRecordings=fakeKeep;forgetOfflineLogin=fakeForget');
    // 点退出时身份还在；听到 401 的地方先清了身份，带着清之前的那个人来：两种都按那个人认没传完的。
    const leaving = finish === 'kept' ? app.run('state.me=LOGIN;runtime.loginLost()') : app.run('state.me=null;runtime.loginLost({me:LOGIN})');
    await settle();
    assert.deepEqual(owners, [JSON.stringify(['public-business', true])], finish);
    assert.ok(veiled(app), '先遮住');
    assert.match(app.nodes.get('#site-login-wait').style.cssText, /z-index:2147483646/, '盖在录音面板、弹窗上面');
    assert.equal(app.nodes.get('#app').innerHTML, '<main>手机里的碎碎念</main>', '原声存好以前不清页面');
    assert.deepEqual(app.moved, []);
    assert.equal(timers.length, 1);
    if (finish === 'kept') keeping.resolve(true); else timers[0]();
    await leaving;
    assert.equal(app.nodes.get('#app').innerHTML, '');
    assert.deepEqual(app.moved, ['/']);
    assert.equal(tab.get('haoduoyu.site-login.kept'), finish === 'kept' ? '1' : undefined, finish);
    if (finish !== 'kept') continue;
    // 同一个标签页重开到登录框：说一句原声留着；登录上了就不再说。
    const again = client({seen: true});
    again.context.sessionStorage = app.context.sessionStorage;
    again.run('renderLogin()');
    assert.match(again.nodes.get('#app').innerHTML, /没传完的录音留在这台设备上，登录后自动补传。/);
    again.run('sessionStarted()');
    again.run('renderLogin()');
    assert.doesNotMatch(again.nodes.get('#app').innerHTML, /没传完的录音/);
  }
});

test('opening without a login wipes what this device kept before showing the login box', async () => {
  const app = client({page: 'review', seen: true, session: {me: LOGIN, accounts: []}});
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

test('the error page also replaces the hidden page before it shows, and a page that was never hidden is left alone', () => {
  const app = client({page: 'review', seen: true, session: {me: LOGIN, accounts: [], diaryPage: true}});
  app.context.fakeShell = () => { app.nodes.get('#app').innerHTML = '手机里的日记'; };
  app.run('renderShell=fakeShell');
  app.run('openFromPhone(false)');
  assert.ok(veiled(app));
  app.run('renderInitializationError("网络不通",()=>{})');
  assert.ok(shown(app));
  assert.match(app.nodes.get('#app').innerHTML, /工作台暂时无法打开/);
  const plain = client({page: 'notes'});
  plain.nodes.get('#app').setAttribute('aria-hidden', 'true');
  plain.run('renderLogin()');
  assert.equal(plain.nodes.get('#app').attributes['aria-hidden'], 'true', '没藏过就不碰');
});

test('改用户名只联网提交，成功后清空表单并重读账号，保留离线身份', async () => {
  const app = client({page:'settings'}), calls = [];
  app.context.postName = async (path, options) => { calls.push([path, options]); return {username:'new-name'}; };
  app.run(`state.me = ${JSON.stringify(LOGIN)};
    apiNetwork = postName;
    let resets = 0, refreshes = 0;
    runtime.loginRefresh = () => refreshes++;
    toast = () => {};
    const submitName = newUsername => siteLoginUsernameSubmit({
      form:{dataset:{currentUsername:'old-name'}, reset(){resets++;}},
      data:{newUsername, currentPassword:'synthetic-password'}
    });`);
  await assert.rejects(app.run('submitName(" old-name ")'), /一样/);
  await app.run('submitName(" new-name ")');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['/auth/change-username', {method:'POST',
    body:{currentUsername:'old-name',newUsername:'new-name',currentPassword:'synthetic-password'}}]]);
  assert.equal(app.run('resets === 1 && refreshes === 1 && state.me.login && state.me.username === "公开编辑"'), true);
  assert.equal(app.posted.length,0);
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
  const account = setup.run('siteLoginAccountHtml({username:"haoduoyu",devices:1})');
  assert.match(account, /<summary>改用户名<\/summary><form id="site-login-username-form" class="detail-section" method="post" action="\/" data-current-username="haoduoyu">/);
  assert.match(account, /name="newUsername"[^>]*required[^>]*>[\s\S]*name="currentPassword" autocomplete="current-password" required/);
  assert.match(account, /<form id="site-login-password-form" class="detail-section" method="post" action="\/">/);
  const loginHtml = app.nodes.get('#app').innerHTML, setupHtml = setup.nodes.get('#app').innerHTML;
  const legacy = app.run('state.me={username:"synthetic"}; renderSecurity()');
  for (const html of [loginHtml, setupHtml]) assert.match(html, /name="username" autocomplete="username"/);
  for (const html of [loginHtml, account, legacy]) {
    assert.match(html, /autocomplete="current-password"/);
    assert.doesNotMatch(html, /<input[^>]*autocomplete="current-password"[^>]*minlength/);
  }
  for (const html of [setupHtml, account, legacy]) {
    assert.equal(html.match(/autocomplete="new-password" minlength="11"/g)?.length, 2);
    assert.match(html, /至少 11 位/);
  }
});

test('停在复盘页重登，核验暂不可用和换号都保留待存项，确认同一主人后自动补发一次', async () => {
  const app = client({page:'review', seen:true}), scope = 'a'.repeat(64), date = '2026-12-17', puts = [];
  const waits = [[date,{value:7,base:0,saveId:'score-id'},{value:'synthetic',base:0,saveId:'title-id'}]];
  let verified;
  app.context.fakeApi = async (path, options = {}) => {
    if (path === '/recordings/enabled') {
      if (!verified) throw Object.assign(new Error('unavailable'),{status:503,code:'DIARY_UNVERIFIED'});
      return {enabled:true,diaryPage:true,diaryScope:verified,diaryArchive:false};
    }
    if (options.method === 'PUT') {
      puts.push([path, options.body.save_id]);
      return {date,...options.body,version:1};
    }
    return {date,version:0,score:null,title:''};
  };
  app.run('api=fakeApi; state.page="review"; paintDiaryEntrance=()=>{}; recordingLibraryHooks=()=>({flushVoices:async()=>{}})');
  const key = JSON.stringify('diary-pending/'+scope);
  await app.run('localCopies.put('+key+','+JSON.stringify(waits)+')');
  async function login(recordingScope) {
    app.context.me = {...LOGIN, recordingScope};
    await app.run('state.me=me; loadRecordingFlag(++runtime.sessionEpoch)');
    await new Promise(resolve => setTimeout(resolve, 0));
    await settle();
    assert.equal(app.run('state.page'),'review');
  }
  app.context.me = {...LOGIN, recordingScope:scope};
  const draft = 'diaryDraft(diaryDraftOwner(me),"'+date+'")';
  app.run(draft+'.write({id:"draft-id",version:1,value:"unsent"})');
  await login(scope);
  assert.equal(app.run('state.diaryPage'),false);
  assert.equal(app.run(draft+'.load().value'),'unsent');
  verified = 'b'.repeat(64);
  await login(verified);
  assert.equal(app.run(draft+'.load()'),undefined);
  assert.deepEqual(puts,[]);
  assert.equal(JSON.stringify(await app.run('localCopies.get('+key+')')),JSON.stringify(waits));
  verified = scope;
  await login(scope);
  assert.equal(app.run(draft+'.load().value'),'unsent');
  assert.deepEqual(puts,[['/daily-scores/'+date,'score-id'],['/diary-titles/'+date,'title-id']]);
  assert.equal((await app.run('localCopies.get('+key+')')).length,0);
});
