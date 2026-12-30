import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {page} from './recording-page.mjs';

const TABS = ['appearance', 'todo', 'recording', 'ai', 'data', 'security', 'about'];
const css = await readFile(new URL('../public/workbench.css', import.meta.url), 'utf8');
async function settings(me = {publicBusiness: true, login: true}) {
  const app = await page();
  // 页面标题旁的返回箭头要看浏览历史，真浏览器里总有这一项。
  app.run('globalThis.history ??= {state:null, pushState() {}, replaceState() {}, back() {}, go() {}}');
  app.run(`Object.assign(state.me, ${JSON.stringify(me)}); state.page = 'settings';`);
  return {...app, main: tab => app.run(`state.settingsTab = '${tab}'; mainContent()`),
    body: (tab, answers = {}) => {
      app.shared.answers = answers; app.shared.calls = [];
      return app.run(`state.settingsTab = '${tab}'; loadAiSettings = async () => {};
        api = async path => { shared.calls.push(path); const answer = shared.answers[path];
          if (answer?.message) throw answer; return answer ?? {}; };
        renderSettingsTab({})`);
    }};
}

test('设置分七块，登录才有数据管理中心和账号安全，操作日志只给老管理员', async () => {
  const app = await settings(), tabs = me => app.run(`Object.assign(state.me, ${JSON.stringify(me)}); Object.keys(availableSettingsTabs())`);
  assert.deepEqual([...tabs({})], TABS);
  assert.deepEqual([...tabs({login: false})], TABS.filter(tab => !['data', 'security'].includes(tab)));
  // 数据管理中心只给网站登录着的主人：老管理员那一套登录没有这一页。
  assert.deepEqual([...tabs({publicBusiness: false})], [...TABS.filter(tab => tab !== 'data'), 'log']);
  assert.deepEqual([...tabs({publicBusiness: true, login: true})].slice(3, 5), ['ai', 'data']);   // 挨着 API 管理
  assert.equal(app.run("availableSettingsTabs().data"), '数据管理中心');
  assert.equal(app.run("availableSettingsTabs().ai"), 'API 管理'); // 编号还是 ai，老链接和 Windows 照样能到
  for (const [raw, tab, expected] of [['settings', 'keys', 'ai'], ['settings', 'openai', 'ai'], ['settings', 'workspace', 'todo'], ['keys', '', 'ai'],
    ['settings', 'recording', 'recording'], ['settings', 'data', 'data'], ['settings', 'about', 'about'], ['settings', 'security', 'security'], ['settings', null, 'todo']])
    assert.equal(app.run(`resolvedSettingsTab(${JSON.stringify(raw)}, ${JSON.stringify(tab)})`), expected, `${raw} ${tab}`);
});

test('本地待处理和版本号只在「关于与更新」；老 App 还能从 section 后面放卡片', async () => {
  const app = await settings();
  for (const tab of TABS) {
    const html = app.main(tab), about = tab === 'about';
    assert.equal(html.includes('id="offline-settings-entry"'), about, tab);
    assert.equal(html.includes('settings-build-info'), about, tab);
    assert.match(html,new RegExp('data-action="settings-picker" aria-expanded="'+(tab==='todo')+'"'));
    assert.equal((html.match(/class="settings-picker"/g)||[]).length,1);
    // 客户端靠这几个属性认标签。
    assert.match(html, new RegExp(`data-action="settings-tab" data-tab="${tab}" aria-pressed="true"`));
    assert.match(html, new RegExp(`id="page-header"[^>]* data-settings-tab="${tab}"`));
  }
  assert.match(app.main('about'), /<section class="card panel settings-offline-card"[^>]*><h2>本地待处理<\/h2><div id="offline-settings-entry"><\/div><\/section>/);
  // 老版 Windows 每个标签都会塞「桌面端更新」：别的标签里藏起来。
  assert.match(css, /#page-header\[data-settings-tab\]:not\(\[data-settings-tab="about"\]\) ~ #desktop-update-settings \{ display:none; \}/);
  app.run("state.page = 'todos'");
  assert.doesNotMatch(app.run('mainContent()'), /data-settings-tab|data-client-slot|offline-settings-entry/);
});

test('给客户端留的位置在会重画的内容外面，空着不占地方', async () => {
  const app = await settings();
  for (const [tab, slot] of [['appearance', 'general'], ['todo', 'todo'], ['recording', 'recording'], ['about', 'about']]) {
    const html = app.main(tab), at = html.indexOf(`<div data-client-slot="${slot}"></div>`);
    assert.ok(at > html.indexOf('<div id="page-content"></div>'), tab);
    assert.equal(html.match(/data-client-slot/g).length, 1, tab);
  }
  for (const tab of ['ai', 'security']) assert.doesNotMatch(app.main(tab), /data-client-slot/);
  assert.match(css, /\[data-client-slot\]:empty \{ display:none; \}/);
});

test('连进网站的助理在 API 管理最下面，账号安全留一个入口，改密码收起来', async () => {
  const app = await settings(), account = {username: 'haoduoyu', devices: 2, connectors: [{id: 'x', name: '老凭证', kind: 'key'}]};
  // 助理列表自己慢慢读，不挡着钥匙和模型。
  const box = {dataset: {unread: ''}, outerHTML: ''}, fill = (answer, silent = false) => {
    app.shared.answers = {'/auth/account': answer}; app.shared.box = box;
    return app.run(`document.querySelector = selector => selector === '.site-login-connectors' ? shared.box : null;
      fillSiteLoginConnectors({silent: ${silent}})`);
  };
  const waiting = await app.body('ai', {'/auth/account': new Promise(() => {})});
  assert.match(waiting, /id="ai-key-settings"[\s\S]*id="ai-feature-settings"[\s\S]*id="ai-settings"[\s\S]*连进网站的 AI 助理<\/h2><p class="muted" role="status">正在读取…/);
  await fill(account);
  const ai = box.outerHTML;
  assert.match(ai, /<h2>连进网站的 AI 助理<\/h2>[\s\S]*https:\/\/haoduoyu\.xyz\/mcp[\s\S]*老 API 凭证[\s\S]*data-action="site-login-revoke" data-id="x"/);
  assert.match(waiting, /<section class="card panel ai-settings" id="ai-key-settings">/);
  const security = await app.body('security', {'/auth/account': account});
  assert.match(security, /<details class="settings-fold settings-row"><summary>改密码<\/summary><form id="site-login-password-form"/);
  assert.match(security, /data-action="site-login-sign-out"[\s\S]*data-action="site-login-everywhere"/);
  assert.match(security, /data-action="settings-tab" data-tab="ai">连进网站的 AI 助理</);
  assert.doesNotMatch(security, /site-login-revoke/);
  // 助理列表读不到，钥匙和模型照样能用。
  await fill(new Error('网站没有回应'));
  assert.match(box.outerHTML, /网站没有回应[\s\S]*data-action="refresh"/);
  // 后台安静重读失败：读好的列表留着，不换成报错。
  box.outerHTML = ai; delete box.dataset.unread;
  await fill(new Error('网站没有回应'), true);
  assert.equal(box.outerHTML, ai);
  // 没登录时和以前一样不读、不显示连接。
  const open = await settings({publicBusiness: true, login: false});
  assert.doesNotMatch(await open.body('ai'), /site-login-connectors/);
  assert.deepEqual([...open.shared.calls], []);
});

test('录音页按这台设备写：浏览器两种，手机 App 多按住说话，Windows 有随手记和录音设置', async () => {
  const app = await settings(), names = html => [...html.matchAll(/<li><b>(.*?)<\/b>/g)].map(match => match[1]);
  const web = await app.body('recording');
  assert.deepEqual(names(web), ['日记', '长录音']);
  assert.match(web, /第二天早上整理进那天的日记。最长 3 小时/);
  assert.match(web, /data-rl-action="desktop-settings"\s+hidden>/);
  assert.doesNotMatch(await app.body('todo'), /desktop-settings/);
  app.run("window.HaoduoyuApp = {version: '5.3.9'}");
  assert.deepEqual(names(await app.body('recording')), ['按住说话', '日记', '长录音']);
  app.run("delete window.HaoduoyuApp; window.chrome = {webview: {postMessage() {}}}; window.__haoduoyuRecordingSettings = true");
  const windows = await app.body('recording');
  assert.deepEqual(names(windows), ['随手记', '日记', '长录音']);
  assert.doesNotMatch(windows, /最长|hidden/);
  app.run('delete window.chrome; delete window.__haoduoyuRecordingSettings; state.recordingLibrary = false');
  assert.match(await app.body('recording'), /录音还没打开/);
});

test('有没传完或冲突的内容，「关于与更新」点一个小点，处理完就撤掉', async () => {
  const app = await settings(), attributes = new Map();
  app.shared.tab = {toggleAttribute: (name, on) => on ? attributes.set(name, '') : attributes.delete(name),
    setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name)};
  app.run(`document.querySelector = selector => selector.includes('data-tab="about"') ? shared.tab : null`);
  app.run('paintSettingsBadge({pending: 0, conflicts: 1})');
  assert.equal(attributes.has('data-waiting'), true);
  assert.equal(attributes.get('aria-label'), '关于与更新，有内容待处理');
  app.run('paintSettingsBadge({pending: 0, conflicts: 0})');
  assert.equal(attributes.size, 0);
});

test('「让阿雅整理碎碎念」：在账号安全里，说清这台能不能交办；读不到就不出现，不挡账号设置', async () => {
  const app = await settings(), account = {username: 'haoduoyu', devices: 2, connectors: []}, path = '/auth/ayah-devices';
  const security = answer => app.body('security', {'/auth/account': account, [path]: answer});
  const none = await security({state: 'none', expires_at: null, devices: []});
  assert.match(none, /id="ayah-device" data-state="none"[\s\S]*还不能交办[\s\S]*class="btn primary" type="button" data-action="ayah-device-apply"/);
  const waiting = await security({state: 'waiting', expires_at: new Date(Date.now() + 60000).toISOString(), devices: []});
  assert.match(waiting, /6 位码只显示一次[\s\S]*重新申请/);
  const allowed = await security({state: 'allowed', expires_at: null, devices: [
    {id: 'a'.repeat(32), label: 'iPhone · Safari', allowed_at: '2026-12-23T00:00:00.000Z', current: true},
    {id: 'b'.repeat(32), label: '<b>电脑</b>', allowed_at: '2026-12-23T00:00:00.000Z', current: false}]});
  assert.match(allowed, /这台设备可以交办[\s\S]*iPhone · Safari（这台）[\s\S]*&lt;b&gt;电脑[\s\S]*data-action="ayah-device-revoke" data-id="b{32}"/);
  assert.doesNotMatch(allowed, /ayah-device-apply/);
  for (const broken of [{}, {message: '读不到'}]) {
    const html = await security(broken);
    assert.doesNotMatch(html, /id="ayah-device"/); assert.match(html, /site-login-password-form/);
  }
});

test('数据管理中心：没登录的人就算拿着链接进来，也只看到一句说明，页面不去读接口', async () => {
  for (const me of [{publicBusiness: true, login: false}, {publicBusiness: false, login: true}]) {
    const app = await settings(me), html = await app.body('data');
    assert.match(html, /数据管理中心只给登录着的网站主人看/);
    assert.doesNotMatch(html, /id="data-center"|dc-recheck/);
    assert.deepEqual([...app.shared.calls], []);
  }
  const app = await settings(), html = await app.body('data', {'/data-center': {now: new Date().toISOString(), snapshot: null, backups: [], desk: null, keys: {},
    quota: {rowsReadPerDay: 5000000, rowsWrittenPerDay: 100000, databaseBytes: 524288000, resetUtcHour: 0}}});
  assert.deepEqual([...app.shared.calls], ['/data-center']);
  assert.match(html, /<div id="data-center" class="dc">/);
  assert.match(html, /data-action="dc-recheck"/);
  // 还没检查过：没有一个「正常」，容量条也不画。
  assert.doesNotMatch(html, /data-state="ok"|<progress/);
  assert.match(html, /还没有检查结果/);
  assert.doesNotMatch(html, / style="/);   // 页面的安全策略不让写行内样式
});

test('鱼搭子两处账号安全入口复用设置跳转，隐藏菜单和交办都不触发 Windows 更新卡', async () => {
  const app = await settings();
  app.run("state.page = 'buddy'; buddyView.who = 'aya'");
  for (const [chat, device] of [[true, 'allowed'], [false, 'none'], [false, 'waiting']]) {
    app.run('buddyView.chat = ' + chat + '; buddyView.device = "' + device + '"');
    const html = app.run('mainContent() + renderBuddy()');
    assert.doesNotMatch(html, /data-action="settings-tab"/);
    assert.match(html, /data-action="buddy-security" data-tab="security"/);
  }
  assert.equal(app.run('actions["buddy-security"] === actions["settings-tab"]'), true);
});

test('鱼搭子跨布局缩放先触发滚动时，原先贴底才跟随最新消息', async () => {
  const app = await settings();
  app.run('globalThis.ResizeObserver = class { constructor(fn) { shared.resize = fn; } observe() {} disconnect() {} };');
  const log = Object.assign(new EventTarget(), {clientHeight: 400, clientWidth: 760, scrollTop: 600, scrollHeight: 1000});
  app.shared.log = log;
  app.run('buddyChatKeepBottom(shared.log)');
  Object.assign(log, {clientHeight: 200, clientWidth: 600, scrollTop: 500, scrollHeight: 1200});
  log.dispatchEvent(new Event('scroll'));
  app.shared.resize();
  assert.equal(log.scrollTop, log.scrollHeight);
  log.scrollTop = 320;
  log.dispatchEvent(new Event('scroll'));
  log.clientWidth = 720;
  app.shared.resize();
  assert.equal(log.scrollTop, 320);
});
