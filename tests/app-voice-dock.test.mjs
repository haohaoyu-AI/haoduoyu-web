import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { frontendSource } from './frontend-client.mjs';

// 2026-12-14：说话按钮不再浮在页面上。它待在碎碎念编辑框那一行、发送的左边；没有打开的编辑框时不显示。
// 同日晚：手机宽度改成待在碎碎念页底部那一条上（tests/record-bar.test.mjs）。这里的假页面没有宽度，按电脑宽度走，
// 核对的是电脑宽度的 App 仍旧是原来的摆法。
// 这里用假的页面节点核对「按钮该待在哪」，真实样子由隔离副本的手机宽度走查截图核对。

function fakeNode() {
  const classes = new Set();
  return {
    parentNode: null, isConnected: false, rects: 1, listeners: {}, children: [],
    classList: {
      add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
      toggle(name, on) { const next = on === undefined ? !classes.has(name) : Boolean(on); if (next) classes.add(name); else classes.delete(name); return next; },
    },
    setAttribute() {}, addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }, setPointerCapture() {},
    getClientRects() { return this.isConnected ? Array(this.rects).fill({}) : []; },
  };
}
function place(parent, node, before) {
  const old = node.parentNode;
  if (old) old.children = old.children.filter(child => child !== node);
  const at = before ? parent.children.indexOf(before) : -1;
  if (at < 0) parent.children.push(node); else parent.children.splice(at, 0, node);
  node.parentNode = parent; node.isConnected = parent.isConnected;
}
function fakeParent(connected = true) {
  const parent = fakeNode();
  parent.isConnected = connected;
  parent.append = node => place(parent, node);
  parent.insertBefore = (node, before) => place(parent, node, before);
  return parent;
}
async function dockFixture() {
  const window = new EventTarget(), body = fakeParent();
  const document = {
    hidden: false, visibilityState: 'visible', addEventListener() {}, body,
    documentElement: { classList: { add() {} } }, createElement: fakeNode, querySelector() { return null; },
    getElementById: id => body.children.find(node => node.id === id) || null,
  };
  const context = vm.createContext({
    window, document, location: { href: 'http://localhost/' }, navigator: {},
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    crypto, Blob, CustomEvent, EventTarget, Event, queueMicrotask, AbortController, URL, URLSearchParams, Response,
    console: { info() {}, log() {}, warn() {}, error() {} },
  });
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  window.HaoduoyuApp = { version: '5.2.7' };
  run(`state.me = { id: 'owner', csrfToken: 'test' }; state.page = 'notes'; VOICE_PRECONNECT_ENABLED = false;
    voiceOverlay = () => ({ hidden: true, classList: { toggle() {}, remove() {}, add() {} }, querySelector: () => ({}) });
    mountAppVoiceButton();`);
  const button = body.children.find(node => node.id === 'app-voice-button');
  const row = fakeParent(), send = fakeNode();
  row.querySelector = selector => selector === '.note-entry-send' ? send : null;
  place(row, send);
  return { run, context, body, button, row, send };
}

test('说话按钮：没有打开的编辑框时收在页面里，不浮着', async () => {
  const f = await dockFixture();
  assert.ok(f.button, '按钮已经建好');
  assert.equal(f.button.parentNode, f.body);
  assert.equal(f.button.classList.contains('is-floating'), false, '收着的按钮靠样式不显示，不能带浮动的标记');
});

test('说话按钮：编辑框那一行出现时搬进去，排在发送前面；编辑框收起后收回', async () => {
  const f = await dockFixture();
  f.context.row = f.row;
  f.run('dockVoiceButton(row)');
  assert.deepEqual(f.row.children, [f.button, f.send], '按钮紧挨在发送的前面');
  f.run('dockVoiceButton(row)');
  assert.deepEqual(f.row.children, [f.button, f.send], '重画编辑框不会重复搬动');
  f.run('dockVoiceButton(null)');
  assert.equal(f.button.parentNode, f.body, '没有编辑框就收回去');
  assert.equal(f.button.classList.contains('is-floating'), false);
});

test('说话按钮：按住说话时不搬动它，免得收不到松手', async () => {
  const f = await dockFixture();
  f.context.row = f.row;
  f.run('dockVoiceButton(row)');
  f.run('voiceSession = { tap: false, done: false, saving: false, identity: notesIdentityNow() }; dockVoiceButton(null)');
  assert.equal(f.button.parentNode, f.row, '按住期间留在原处');
  f.run('voiceSession = null; voiceHome()');
  assert.equal(f.button.parentNode, f.body, '松手存好后再收回');
});

test('说话按钮：点按录音还在录、那一行却不见了，才临时浮出来；存好后收起', async () => {
  const f = await dockFixture();
  f.context.row = f.row;
  f.run('dockVoiceButton(row)');
  f.run('voiceSession = { tap: true, done: false, saving: false, identity: notesIdentityNow() }; voiceHome()');
  assert.equal(f.button.parentNode, f.row, '那一行还看得见时不浮');
  assert.equal(f.button.classList.contains('is-floating'), false);
  f.row.isConnected = false; f.button.isConnected = false; // 换了页面，编辑框连同按钮被换掉
  f.run('voiceHome()');
  assert.equal(f.button.parentNode, f.body);
  assert.equal(f.button.classList.contains('is-floating'), true, '留一个能点「保存」的地方');
  f.run('voiceSession = null; voiceHome()');
  assert.equal(f.button.classList.contains('is-floating'), false, '存好后不再浮着');
  assert.equal(f.button.parentNode, f.body, '旧的那一行已经不在页面上，按钮收起');
});

test('说话存好后：空着的「写一条」编辑框收起；写了字、选了标签或在改旧的一条就不动', async () => {
  const f = await dockFixture();
  const requested = item => f.run(`(() => {
    const date = dailyNotesRouteDate(), category = dailyNotesRouteCategory();
    entryStores.set(category, { entry: id => id === 'draft-1' ? ${JSON.stringify(item)} : null });
    editorViews.activate(category, date, 'draft-1');
    collapseBlankNoteEditor();
    return editorViews.page(category, date).collapseRequested;
  })()`);
  const blank = { version: 0, localVersion: 0, pending: null, composing: false, draft: '', labels: [] };
  assert.equal(requested(blank), true, '空白的新一条收起');
  assert.equal(requested({ ...blank, draft: '写到一半' }), false, '写了字的留着');
  assert.equal(requested({ ...blank, labels: ['读书'] }), false, '选了标签的留着');
  assert.equal(requested({ ...blank, version: 3 }), false, '在改旧的一条时留着');
  assert.equal(requested({ ...blank, composing: true }), false, '输入法还在选字时留着');
});

test('样式：按钮平时在编辑框那一行里，只有 is-floating 才固定在屏幕上；不再给页面底部留浮动按钮的空', async () => {
  const css = await readFile(new URL('../public/mobile.css', import.meta.url), 'utf8');
  const base = css.match(/\n\.app-voice-button \{([^}]*)\}/)[1];
  assert.doesNotMatch(base, /position\s*:\s*fixed/, '平时不固定在屏幕上');
  assert.match(css, /body > \.app-voice-button:not\(\.is-floating\) \{ display:none; \}/, '没有编辑框时不显示');
  assert.match(css.match(/\n\.app-voice-button\.is-floating \{([^}]*)\}/)[1], /position\s*:\s*fixed/);
  assert.match(css, /\.note-entry-actions > \.app-voice-button \+ \.note-entry-send/, '按钮和发送并排');
  assert.doesNotMatch(css, /has-app-voice #main\.content/, '底部多留的 110px 空白已去掉');
  assert.doesNotMatch(css, /data-mobile-keyboard="true"\] \.app-voice-button/, 'App 里从不生效的「键盘弹起就藏」规则已去掉');
  assert.match(css, /body:has\(#daily-notes\):has\(\.record-bar:not\(\[hidden\]\)\) #toasts/, '提示条让到底部那一条上面');
});
