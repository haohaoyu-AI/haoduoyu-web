import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { frontendSource } from './frontend-client.mjs';

// 2026-12-14：碎碎念页底部那一条（按住说话 · 轻点打字）和手机上的录音面板。
// 这里用假的页面节点核对走法：按钮待在哪、轻点和按住各做什么、打字时怎么判断收起、面板里录的随手记怎么存和贴标签。
// 真实样子和触屏走查在隔离副本里按手机宽度截图核对。

function fakeNode() {
  const classes = new Set();
  return {
    parentNode: null, isConnected: false, listeners: {}, children: [], dataset: {}, style: {}, innerHTML: '', hidden: false,
    classList: {
      add: name => classes.add(name), remove: (...names) => names.forEach(name => classes.delete(name)), contains: name => classes.has(name),
      toggle(name, on) { const next = on === undefined ? !classes.has(name) : Boolean(on); if (next) classes.add(name); else classes.delete(name); return next; },
    },
    setAttribute(name, value) { (this.attributes ||= {})[name] = value; }, setPointerCapture() {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }, removeEventListener() {},
    getClientRects() { return this.isConnected ? [{}] : []; }, querySelector() { return null; }, querySelectorAll() { return []; },
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this);
      this.parentNode = null; this.isConnected = false;
    },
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
async function fixture({ phone = true } = {}) {
  const window = new EventTarget(), body = fakeParent();
  window.matchMedia = query => ({ matches: /max-width/.test(query) === phone });
  const document = {
    hidden: false, visibilityState: 'visible', addEventListener() {}, body,
    documentElement: { classList: { add() {}, toggle() {} }, dataset: {}, style: { setProperty() {}, removeProperty() {} } },
    createElement: fakeNode, querySelector() { return null; }, querySelectorAll() { return []; },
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
  window.HaoduoyuApp = { version: '5.2.8' };
  const slot = fakeParent();
  slot.classList.add('record-bar-say');
  context.slot = slot; context.calls = [];
  run(`state.me = { id: 'owner', csrfToken: 'test' }; state.page = 'notes'; VOICE_PRECONNECT_ENABLED = false;
    voiceOverlay = () => ({ hidden: true, style: {}, classList: { toggle() {}, remove() {}, add() {} }, querySelector: () => ({}) });
    recordBarSlot = () => window.matchMedia('(max-width: 767px)').matches ? slot : null;
    openNoteComposer = async () => { calls.push('写一条'); return true; };
    mountAppVoiceButton();`);
  const row = fakeParent(), send = fakeNode();
  row.querySelector = selector => selector === '.note-entry-send' ? send : null;
  place(row, send);
  context.row = row;
  const button = [...body.children, ...slot.children].find(node => node.id === 'app-voice-button');
  return { run, context, body, button, row, slot, calls: context.calls };
}
// 页面那一侧（另一个运行环境）造出来的数组、对象，转成这边的再比。
const plain = value => JSON.parse(JSON.stringify(value));
const press = `voiceSession = { identity: notesIdentityNow(), startedAt: Date.now() - HELD, pointerId: 7, tap: false, done: false,
  cancelling: false, text: () => '' };`;

test('手机宽度：说话按钮待在底部那一条的左边，编辑框开着也不搬进编辑框那一行', async () => {
  const f = await fixture();
  assert.equal(f.button.parentNode, f.slot, '装好就在那一条上');
  f.run('dockVoiceButton(row)');
  assert.equal(f.button.parentNode, f.slot, '编辑框那一行出现也不搬过去');
  assert.equal(f.row.children.length, 1, '编辑框那一行里没有话筒');
  assert.equal(f.button.attributes['aria-label'], '按住说话，轻点打字');
  assert.match(f.button.innerHTML, /app-voice-label">按住说话 · 轻点打字</);
});

test('电脑宽度的 App：没有那一条，按钮照旧待在编辑框那一行，点一下照旧开录', async () => {
  const f = await fixture({ phone: false });
  assert.equal(f.button.parentNode, f.body);
  f.run('dockVoiceButton(row)');
  assert.equal(f.button.parentNode, f.row);
  f.run(press.replace('HELD', '120') + `voiceOnUp({ pointerId: 7, type: 'pointerup' })`);
  assert.equal(f.run('voiceSession.tap'), true, '点一下进入点按录音');
  assert.deepEqual(f.calls, []);
});

// 独审第 1 条：轻点绝不碰麦克风。这里走按钮上真的那几个监听，计时器由测试自己拨。
function barPressKit(f) {
  f.run(`var timers = [], micAsks = 0, micAnswer = 'denied';
    setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
    clearTimeout = id => { if (timers[id - 1]) timers[id - 1].off = true; };
    haptic = () => {}; var notices = []; toast = (message, error, once, signal) => {
      if (signal?.aborted) return; calls.push(['提示', message]); notices.push({ message, signal }); };
    navigator.mediaDevices = { getUserMedia() { micAsks++; return micAnswer === 'denied' ? Promise.reject(new Error('denied')) : new Promise(() => {}); } };`);
  const fire = type => event => f.button.listeners[type][0]({ preventDefault() {}, pointerId: 7, clientY: 700, type, ...event });
  return {
    down: fire('pointerdown'), move: fire('pointermove'), up: fire('pointerup'), cancel: fire('pointercancel'), click: fire('click'),
    lost: fire('lostpointercapture'),
    /** 到点：把还没被取消的、这么多毫秒的计时器跑掉。 */
    after: ms => f.run(`for (const timer of timers.splice(0)) if (!timer.off && timer.ms === ${ms}) timer.fn(); else if (!timer.off) timers.push(timer);`),
    waiting: () => plain(f.run('timers.filter(timer => !timer.off).map(timer => timer.ms)')),
    mic: () => f.run('micAsks'),
  };
}

test('底部那一条上轻点：全程不开麦、不动备好的连接；没给麦克风权限、上一段还在存，也照样打开「写一条」', async () => {
  const f = await fixture(), k = barPressKit(f);
  f.run(`voiceUseWarm = voiceTakeWarm = () => { calls.push('用掉预连'); };`);
  k.down();
  assert.equal(f.run('voiceSession'), null, '按下那一刻不建录音');
  assert.deepEqual(k.waiting(), [400], '只挂一个 0.4 秒的判定');
  k.up();
  assert.deepEqual(f.calls, [], '抬手那一刻先不打开，免得补发的点击落到新露出来的东西上');
  k.click({ detail: 1 });
  assert.deepEqual(f.calls, ['写一条']);
  k.click({ detail: 1 });
  assert.deepEqual(f.calls, ['写一条'], '同一次轻点只打开一次');
  k.after(400);
  assert.equal(k.mic(), 0, '轻点从头到尾没碰麦克风');
  assert.equal(f.run('voiceSession'), null);

  // 没给麦克风权限：按住一次被拒，之后轻点照样能打字。
  f.calls.length = 0;
  k.down(); k.after(400);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(k.mic(), 1, '按满 0.4 秒才开麦');
  assert.match(f.calls.at(-1)[1], /没拿到麦克风权限/);
  assert.equal(f.run('voiceSession'), null);
  k.up(); k.click({ detail: 1 });
  assert.equal(f.run('notices.at(-1).signal.aborted'), false, '还没去打字：权限报错留在屏幕上');
  f.calls.length = 0;
  k.down(); k.up(); k.click({ detail: 1 });
  assert.deepEqual(f.calls, ['写一条'], '权限被拒也能打字');
  assert.equal(k.mic(), 1, '轻点没有再去要麦克风');
  // 复核第 1 条：转去打字时把那条权限报错撤掉，别横在编辑框的两排标签上。别的提示不动。
  assert.equal(f.run('notices.at(-1).signal.aborted'), true, '一转去打字，权限报错就撤掉');
  f.run(`voiceFailMic({ typing: true })`);
  assert.deepEqual(f.calls, ['写一条'], '人已经在打字，拒绝的结果这时才回来：不再弹出来盖输入区');
  f.run(`voiceFailMic({})`);
  assert.match(f.calls.at(-1)[1], /没拿到麦克风权限/, '没在打字时照旧报');
  assert.equal(f.run('notices.at(-1).signal.aborted'), false, '撤掉的只是上一条，新报的这条还在');

  // 这台手机不能录音：轻点照样打字。
  f.calls.length = 0;
  f.run('navigator.mediaDevices = undefined');
  k.down(); k.up(); k.click({ detail: 1 });
  assert.deepEqual(f.calls, ['写一条']);

  // 上一段还在存：轻点照样打字，存完也不把这个刚打开的空编辑框收起来。
  f.calls.length = 0;
  f.run(`voiceSession = { identity: notesIdentityNow(), startedAt: Date.now() - 3000, saving: true, done: true, text: () => '' };
    collapseBlankNoteEditor = () => calls.push('收起空编辑框'); saveVoiceNote = async () => 'saved';`);
  k.down(); k.up(); k.click({ detail: 1 });
  assert.deepEqual(f.calls, ['写一条']);
  await f.run(`voiceSaveText('上一段的话', null)`);
  assert.equal(f.calls.includes('收起空编辑框'), false);
  assert.equal(f.calls.some(call => call[0] === '提示'), false, '人正在这个编辑框里打字：成功提示不弹出来盖标签和发送钮');
  f.run(`voiceSession = { identity: notesIdentityNow(), startedAt: Date.now() - 3000, saving: true, done: true, text: () => '' };`);
  await f.run(`voiceSaveText('没人打字时的话', null)`);
  assert.equal(f.calls.includes('收起空编辑框'), true, '没人去打字时，空编辑框照旧收起');
  assert.deepEqual(plain(f.calls.filter(call => call[0] === '提示')), [['提示', '已存进碎碎念']], '也照旧提示');
  f.run('voiceSession = null; voiceUpAt = Date.now() - 5000; voiceOnClick({ detail: 0 })');
  assert.equal(f.calls.filter(call => call === '写一条').length, 2, '键盘、读屏直接触发按钮（前面没有手指抬起）也是「写一条」');
  assert.equal(f.calls.includes('用掉预连'), false);
});

test('底部那一条上按住：按满 0.4 秒才开麦，时间从按下算起，松手就是说完；上滑、系统收走、切后台都不开麦', async () => {
  const f = await fixture(), k = barPressKit(f);
  f.run(`micAnswer = 'waiting'; voiceFinish = cancel => { calls.push(cancel ? '取消' : '保存'); };`);
  const before = Date.now();
  k.down();
  k.move({ clientY: 660 });
  assert.deepEqual(k.waiting(), [400], '手指抖一下不算上滑');
  assert.equal(k.mic(), 0);
  k.after(400);
  assert.equal(k.mic(), 1, '到点开麦');
  const s = f.run('({ pointerId: voiceSession.pointerId, pointerY: voiceSession.pointerY, startedAt: voiceSession.startedAt, tap: !!voiceSession.tap })');
  assert.deepEqual([s.pointerId, s.pointerY, s.tap], [7, 700, false], '上滑还是从按下的位置量');
  assert.ok(s.startedAt >= before && s.startedAt <= Date.now(), '计时从手指按下算起');
  k.up(); k.click({ detail: 1 });
  assert.deepEqual(f.calls, ['保存'], '按满以后松手直接结束，不再判一次轻点，也不打开编辑框');
  k.click({ detail: 0, pointerType: 'touch' });
  assert.deepEqual(f.calls, ['保存'], '长按后浏览器补发的点击（detail 是 0）紧跟着抬手，不当成键盘触发，不打开编辑框');
  f.run('voiceSession.cancelling = false'); k.move({ clientY: 600 });
  assert.equal(f.run('voiceSession.cancelling'), true, '开麦以后上滑 80 像素以上是取消');
  k.up();
  assert.deepEqual(f.calls, ['保存', '取消']);

  f.run('voiceSession = null'); f.calls.length = 0;
  k.down(); k.move({ clientY: 600 });
  assert.deepEqual(k.waiting(), [], '还没开麦就上滑：到点也不开麦');
  k.up(); k.click({ detail: 1 });
  k.down(); k.cancel();
  assert.deepEqual(k.waiting(), [], '系统收走这次按压');
  k.click({ detail: 1 });
  k.down(); k.lost();
  assert.deepEqual(k.waiting(), [], '手指被别处接走');
  k.down(); f.run('document.hidden = true; voiceOnHidden(); document.hidden = false;');
  assert.deepEqual(k.waiting(), [], '切到后台');
  k.down(); f.run('voiceOnPageHide()');
  assert.deepEqual(k.waiting(), []);
  k.after(400);
  assert.equal(k.mic(), 1, '这几种都没有再开麦');
  assert.deepEqual(f.calls, [], '也都不打开编辑框');
});

test('等不到那一下点击时，自己打开「写一条」', async () => {
  const f = await fixture(), k = barPressKit(f);
  k.down(); k.up();
  assert.deepEqual(k.waiting(), [300]);
  k.after(300);
  assert.deepEqual(f.calls, ['写一条']);
  k.click({ detail: 1 });
  assert.deepEqual(f.calls, ['写一条'], '晚到的点击不再打开第二次');
});

test('录音面板开的随手记：走点按录音那条路，画在面板里，不浮按钮；结束时告诉面板', async () => {
  const f = await fixture();
  f.run(`voiceStart = () => { voiceSession = { identity: notesIdentityNow(), startedAt: Date.now(), recordingAt: Date.now(), done: false,
      text: () => '路口新开了一家花店' }; };
    var panel = { paint: view => calls.push(['画', view.words, view.saving]), saved: got => calls.push(['存好', got]), over: () => calls.push('结束') };
    var started = voicePanelStart(panel);`);
  assert.equal(f.run('started'), true);
  assert.equal(f.run('voiceSession.tap'), true, '就是点按录音，最长 10 分钟');
  assert.deepEqual(plain(f.calls.at(-1)), ['画', '路口新开了一家花店', false]);
  f.button.isConnected = false; // 那一条被面板盖住、或页面换了
  f.run('voiceHome()');
  assert.equal(f.button.classList.contains('is-floating'), false, '结束钮在面板上，不再另外浮一个');
  f.run(`voiceFinish = cancel => { calls.push(cancel ? '取消' : '保存'); }; voicePanelStop(false); voicePanelStop(true);`);
  assert.deepEqual(f.calls.slice(-2), ['保存', '取消']);
  f.run('voiceSession = null; voicePaint(); voicePaint();');
  assert.deepEqual(f.calls.filter(call => call === '结束'), ['结束'], '这一条结束只通知一次');
  assert.equal(f.run('voicePanelStart(panel)'), true, '结束后可以再开一条');
  assert.equal(f.run('voicePanelStart(panel)'), false, '正在录的时候不能再开');
});

test('面板里录的存好后：编号交给面板，不弹成功提示；按住说的照旧提示，提示在打开编辑框时撤掉', async () => {
  const f = await fixture();
  f.run(`toast = (...args) => calls.push(['提示', ...args]); haptic = () => {}; collapseBlankNoteEditor = () => {};
    var handedLabels = [];
    saveVoiceNote = async (text, held, expected, warning, into) => { handedLabels.push(into.labels); into.id = 'note-1'; return result; };
    var result = 'saved', panel = { paint() {}, over() {}, saved: got => calls.push(['存好', got]), labels: () => ['读书'] };`);
  const save = panel => f.run(`voiceSession = { identity: notesIdentityNow(), startedAt: Date.now(), panel: ${panel ? 'panel' : 'null'} }; voiceSaveText('一句话', null)`);
  await save(true);
  assert.deepEqual(plain(f.calls), [['存好', { id: 'note-1', text: '一句话', queued: false }]]);
  f.calls.length = 0; f.run(`result = 'queued'`);
  await save(true);
  assert.deepEqual(plain(f.calls), [['存好', { id: 'note-1', text: '一句话', queued: true }]], '断网存本机也能先贴标签');
  f.calls.length = 0; f.run(`result = 'draft'`);
  await save(true);
  assert.equal(f.calls[0][0], '提示', '没存成时照旧提示，不出标签卡片');
  f.calls.length = 0; f.run(`result = 'saved'`);
  await save(false);
  assert.deepEqual(plain(f.calls[0].slice(0, 2)), ['提示', '已存进碎碎念']);
  const signal = f.calls[0][4];
  assert.equal(signal.aborted, false);
  f.run(`editorViews.activate = () => {}; paintDailyNotesPage = () => {}; openEditor('x')`);
  assert.equal(signal.aborted, true, '点开编辑框贴标签时，成功提示让开');
  assert.deepEqual(plain(f.run('handedLabels')), [['读书'], ['读书'], ['读书'], []], '面板里选着的标签随文字一起交去保存；按住说的不带');
});

// 独审第 3 条：上一条的成功提示不能盖住面板里的标签（12-16 起是录完再选的那块面板）。
test('上一条的成功提示：手机录音面板一打开就撤掉；面板开着时才存好的不再弹；要人处理的提示照旧', async () => {
  const f = await fixture();
  f.run(`toast = (...args) => calls.push(['提示', ...args]); haptic = () => {}; collapseBlankNoteEditor = () => {};
    saveVoiceNote = async (text, held, expected, warning, into) => { into.id = 'note-1'; return result; };
    var result = 'saved';
    init_recording_library(); state.recordingLibrary = true; loadSheetLabels = async () => {};
    settleKind = async () => { choice = null; document.getElementById('rl-sheet-layer')?.remove(); };
    var openPanel = () => askKind({ id: 'r1', durationMs: 5000, segments: 1 });
    document.querySelector = selector => selector === '#rl-sheet-layer .rl-entry' && document.body.children.some(node =>
      node.id === 'rl-sheet-layer' && node.isConnected && /rl-entry/.test(node.innerHTML)) ? {} : null;`);
  const held = () => f.run(`voiceSession = { identity: notesIdentityNow(), startedAt: Date.now(), panel: null }; voiceSaveText('一句话', null)`);
  // 真的弹出来的提示：交给 toast 时信号还没撤的才算（撤了的 toast 自己就不显示）。
  const shown = () => f.calls.filter(call => call[0] === '提示' && !call[4]?.aborted).map(call => call[1]);
  for (const [result, message] of [['saved', '已存进碎碎念'], ['queued', '已存本机，待同步']]) {
    f.calls.length = 0; f.run(`closeSheet(); result = '${result}'`);
    await held();
    assert.deepEqual(shown(), [message]);
    const signal = f.calls[0][4];
    f.run('openPanel()');
    assert.equal(signal.aborted, true, message + '：面板一打开，停在下面的这条提示就撤掉');
    f.calls.length = 0;
    await held();
    assert.deepEqual(shown(), [], message + '：面板开着时才存好的，不再弹出来盖标签');
    f.run('closeSheet()'); f.calls.length = 0;
    await held();
    assert.deepEqual(shown(), [message], '面板收起后照常提示');
  }
  for (const [result, message] of [['cached', '仅在本机缓存，请联网核对。'], ['draft', '保存未确认，请在今日碎碎念里查看草稿并核对。']]) {
    f.calls.length = 0; f.run(`closeSheet(); openPanel(); result = '${result}'`);
    await held();
    assert.deepEqual(shown(), [message], '要人处理的提示，面板开着也照旧弹');
    const signal = f.calls[0][4];
    f.run('closeSheet(); openPanel()');
    assert.notEqual(signal?.aborted, true, '也不因为打开面板被撤掉');
  }
  // 点一下就录以后，「录音」钮先开录、不出面板：成功提示照旧，等录完出了选种类的面板才撤。
  const wide = await fixture({ phone: false });
  wide.run(`toast = (...args) => calls.push(['提示', ...args]); haptic = () => {}; collapseBlankNoteEditor = () => {};
    saveVoiceNote = async () => 'saved'; init_recording_library(); state.recordingLibrary = true;
    voiceSession = { identity: notesIdentityNow(), startedAt: Date.now(), panel: null }; var done = voiceSaveText('一句话', null);`);
  await wide.run('done');
  const signal = wide.calls[0][4];
  wide.run(`startRecording = async () => {}; openSheet()`);
  assert.equal(signal.aborted, false);
});

test('打字时收起：App 里靠网页变矮、底栏被藏、输入框拿着焦点来判断，不靠网站自己的键盘标记', async () => {
  const f = await fixture();
  const up = (height, extra = '{}', nav = '{ style: {} }', width = 390) =>
    f.run(`barKeyboardUp({ innerWidth: ${width}, innerHeight: ${height} }, { dataset: ${extra} }, ${nav})`);
  assert.equal(up(844), false, '平时不算');
  assert.equal(up(790), false, '浏览器地址栏伸缩那点变化不算');
  assert.equal(up(544), true, 'App 里键盘弹起：整块网页矮了 300');
  assert.equal(up(844), false, '键盘收回');
  assert.equal(up(844, '{}', `{ style: { display: 'none' } }`), true, 'App 外壳把底栏藏了');
  assert.equal(up(844, `{ mobileKeyboard: 'true' }`), true, '浏览器里网站自己的键盘标记');
  f.run('barFocus = true');
  assert.equal(up(844), true, '输入框一拿到焦点就收，不等键盘动画');
  assert.equal(up(544), true);
  assert.equal(up(844), false, '键盘收了、焦点还在（安卓按返回收键盘）：放回来');
  assert.equal(f.run('barFocus'), false);
  assert.equal(up(390, '{}', '{ style: {} }', 844), false, '横过来：按新的宽度重新记高度');
  const field = (tag, type) => f.run(`barTextField({ type: ${JSON.stringify(type)}, matches: selector => selector.split(',').some(part =>
    part === ${JSON.stringify(tag)}) })`);
  assert.equal(field('textarea'), true);
  assert.equal(field('input', 'text'), true);
  assert.equal(field('input', 'search'), true);
  assert.equal(field('input', 'range'), false, '打分的滑块不叫键盘');
  assert.equal(field('input', 'checkbox'), false);
  assert.equal(field('select'), false);
});

test('那一条：能写才有，编辑框开着就收；只负责输入碎碎念', async () => {
  const f = await fixture();
  const bar = fakeNode();
  bar.hidden = true;
  f.context.bar = bar;
  f.run(`barEl = bar; barWatchNav = () => {}; barKeyboardUp = () => false; state.recordingLibrary = true;`);
  f.run('syncRecordBar({ canEdit: true, editing: false })');
  assert.equal(bar.hidden, false);
  assert.doesNotMatch(f.run('barMount.toString()'), /open-sheet|record-bar-rec/);
  f.run('syncRecordBar({ canEdit: undefined, editing: true })');
  assert.equal(bar.hidden, true, '在写、在改时收起');
  f.run('syncRecordBar({ canEdit: undefined, editing: false })');
  assert.equal(bar.hidden, false, '换日期那一页还没读回来时，保持上一次的结果，不闪');
  f.run('barKeyboardUp = () => true; syncRecordBar()');
  assert.equal(bar.hidden, true, '键盘弹着时收起');
  f.run('barKeyboardUp = () => false; syncRecordBar({ canEdit: false, editing: false })');
  assert.equal(bar.hidden, true, '只读访客没有这一条');
  f.run('state.recordingLibrary = null; syncRecordBar({ canEdit: true, editing: false })');
  assert.equal(bar.hidden, false);
});

// 2026-12-16 点一下就录、录完再选：录完出一块面板选种类；10 分钟以内一段的默认随手记、能贴标签，超过的随手记灰掉、默认日记。
const choiceKit = `init_recording_library(); state.recordingLibrary = true; state.diaryPage = true; loadSheetLabels = async () => {};
  noteLabels = { labels: ['生活', '工作', '读书'], verified: true };
  var settled = []; setPick = async (id, mode, labels, memory, onKept) => { settled.push([id, mode, labels]); onKept(mode); return mode; };
  toast = message => calls.push(['提示', message]); refresh = async () => {}; var sheet = () => document.getElementById('rl-sheet-layer');`;

test('录完再选的面板：三种一排，10 分钟以内一段的默认随手记、能贴标签；超过的随手记灰掉、默认日记', async () => {
  const f = await fixture();
  f.run(choiceKit + `askKind({ id: 'r1', durationMs: 84000, segments: 1 });`);
  let html = f.run('sheet().innerHTML');
  for (const mode of ['note', 'diary', 'long']) assert.match(html, new RegExp(`data-rl-action="kind" data-mode="${mode}"`));
  assert.match(html, /录好了 · 1分24秒/);
  assert.match(html, /不选也行，默认进今天的碎碎念/);
  assert.match(html, /rl-kind is-on" data-rl-action="kind" data-mode="note"/);
  assert.match(html, /data-rl-action="pick-label" data-label="读书"/, '随手记能贴标签');
  assert.match(html, /15 秒后自己收起/);
  f.run(`toggleSheetLabel('读书'); chooseKind('diary')`);
  html = f.run('sheet().innerHTML');
  assert.match(html, /rl-kind is-on" data-rl-action="kind" data-mode="diary"/);
  assert.doesNotMatch(html, /pick-label/, '日记、长录音不出标签');
  f.run(`chooseKind('note')`);
  assert.match(f.run('sheet().innerHTML'), /data-label="读书" aria-pressed="true"/, '换回随手记，先点的标签还在');
  await f.run('settleKind(choice)');
  assert.deepEqual(plain(f.run('settled')), [['r1', 'note', ['读书']]]);
  assert.equal(f.run('sheet()'), null, '交出去面板就收起');
  assert.deepEqual(plain(f.calls.at(-1)), ['提示', '录音存好了，字稍后进今天的碎碎念。']);

  for (const [durationMs, segments, why] of [[12 * 60 * 1000, 2, '超过 10 分钟'], [9 * 60 * 1000, 2, '中途断过一下']]) {
    f.run(`settled.length = 0; askKind({ id: 'r2', durationMs: ${durationMs}, segments: ${segments} })`);
    html = f.run('sheet().innerHTML');
    assert.match(html, /data-mode="note" aria-pressed="false" disabled/, '超过 10 分钟、或分成了几段：随手记那格灰掉');
    assert.match(html, new RegExp(why), '灰掉的原因照实说：太长，还是中途断过分成了几段');
    assert.match(html, /默认进当天的日记/);
    assert.match(html, /rl-kind is-on" data-rl-action="kind" data-mode="diary"/);
    f.run(`chooseKind('note')`);
    assert.match(f.run('sheet().innerHTML'), /rl-kind is-on" data-rl-action="kind" data-mode="diary"/, '灰掉的点了也不算');
    f.run('closeSheet()');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(plain(f.run('settled')), [['r2', 'diary', []]], '直接关掉：按默认交出去，不丢');
  }
});

test('录完再选：点种类、点标签、点完成都在这块面板上；面板开着不能再开一条；底栏点一次开录', async () => {
  const f = await fixture();
  f.run(choiceKit + `askKind({ id: 'r1', durationMs: 30000, segments: 1, recovered: true });`);
  assert.match(f.run('sheet().innerHTML'), /上次录到一半的还在 · 30秒/, '重开后找回的那条也问一次');
  const click = (action, data = {}) => f.run(`choiceAction(${JSON.stringify(action)}, { dataset: ${JSON.stringify(data)} })`);
  assert.equal(click('pick-label', { label: '工作' }), true);
  assert.equal(click('kind', { mode: 'long' }), true);
  assert.equal(click('kind', { mode: 'note' }), true);
  assert.equal(f.run('askKind({ id: "r9", durationMs: 1000, segments: 1 })'), false, '一次只问一条');
  f.run(`draft = null; startRecording = async () => calls.push('开录'); openSheet()`);
  assert.equal(f.calls.includes('开录'), false, '还在选的时候「录音」钮不开新的一条');
  assert.equal(click('kind-done'), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(f.run('settled')), [['r1', 'note', ['工作']]]);
  assert.equal(click('kind-done'), false, '交出去以后再点不算');
  f.run('toggleNavRecording()');
  assert.equal(f.calls.at(-1), '开录');
  assert.match(f.run('openSheet.toString()'), /mode: ["']pick["']/);
});

test('样式：那一条只在手机宽度的碎碎念页出现；「＋」和手机上的「录一段」不再显示；电脑宽度不受影响', async () => {
  const css = await readFile(new URL('../public/mobile.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.record-bar \{ display:none; \}/, '默认不显示（电脑宽度、别的页面）');
  const block = css.slice(css.indexOf('\n.record-bar { display:none; }'));
  const phone = block.slice(block.indexOf('@media (max-width:767px) {'), block.indexOf('@keyframes app-voice-in'));
  assert.match(phone, /body:has\(#daily-notes\):not\(:has\(#notes-recordings\.is-detail\)\) \.record-bar:not\(\[hidden\]\) \{\s*position:fixed/);
  assert.match(phone, /body:has\(\.record-bar\) #daily-notes \.notes-daycard \.notes-add-entry \{ display:none; \}/);
  assert.doesNotMatch(phone, /record-bar-rec/);
  assert.match(phone, /body:has\(#daily-notes\):has\(\.record-bar:not\(\[hidden\]\)\) #main\.content \{\s*padding-bottom:/, '列表底下留出这一条的高度');
  const rest = css.replace(phone, '');
  for (const rule of ['.record-bar:not([hidden])', '.notes-add-entry { display:none', '.rl-new { display:none'])
    assert.equal(rest.includes(rule + (rule.endsWith(')') ? ' {' : '')), false, rule + ' 只写在手机宽度那一段里');
  assert.doesNotMatch(phone, /data-mobile-keyboard/, '收起不靠 App 里从不生效的键盘标记');
});

// 2026-12-17 录完能丢掉：「完成」左边一个垃圾桶；点了先盖一块「不要这段？」（确认 / 取消）。
test('录完再选的面板：「完成」左边有垃圾桶，点了先问「不要这段？」；取消回到原样，确认才删，「完成」那条路不变', async () => {
  const f = await fixture();
  f.run(choiceKit + `var dropped = []; markDrop = async () => {}; outboxDeleteRecording = async id => { dropped.push(id); return 'gone'; };
    askKind({ id: 'r1', durationMs: 84000, segments: 1 });`);
  const click = (action, data = {}) => f.run(`choiceAction(${JSON.stringify(action)}, { dataset: ${JSON.stringify(data)} })`);
  let html = f.run('sheet().innerHTML');
  assert.match(html, /<div class="rl-after-acts"><button type="button" class="rl-drop-btn" data-rl-action="kind-drop" aria-label="不要这段"[^>]*>[\s\S]*<svg[\s\S]*data-rl-action="kind-done">完成<\/button><\/div>/,
    '垃圾桶是个符号钮，排在「完成」左边');
  assert.doesNotMatch(html, /不要这段？/, '没点之前不问');
  assert.equal(click('kind-drop'), true);
  html = f.run('sheet().innerHTML');
  assert.match(html, /role="alertdialog"[\s\S]*<h3 id="rl-drop-title">不要这段？<\/h3>/);
  assert.match(html, /删了找不回/, '会丢东西的话说清');
  assert.match(html, /data-rl-action="drop-no">取消<\/button>[\s\S]*rl-solid-danger" type="button" data-rl-action="drop-yes">确认<\/button>/);
  assert.match(html, /rl-backdrop rl-drop-back" data-rl-action="drop-no"/, '点旁边也算取消');
  assert.match(html, /class="rl-sheet rl-entry rl-after is-asking"/, '问着的时候倒数条停住');
  assert.match(await readFile(new URL('../public/workbench.css', import.meta.url), 'utf8'),
    /\.rl-after\.is-asking \.rl-take-count i::before \{ animation-play-state:paused; \}/);
  click('kind', { mode: 'diary' });
  click('pick-label', { label: '读书' });
  assert.equal(f.run('choice.mode'), 'note', '问着的时候下面那块点不到');
  assert.equal(f.run('choice.labels.size'), 0);
  assert.equal(click('drop-no'), true);
  html = f.run('sheet().innerHTML');
  assert.doesNotMatch(html, /不要这段？/, '取消：回到选种类');
  assert.match(html, /class="rl-sheet rl-entry rl-after"/, '倒数条重新走');
  assert.match(html, /rl-kind is-on" data-rl-action="kind" data-mode="note"/);
  click('kind-drop');
  assert.equal(click('drop-yes'), true);
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(f.run('dropped')), ['r1']);
  assert.equal(f.run('choice'), null);
  assert.equal(f.run('sheet()'), null, '面板收起');
  assert.deepEqual(plain(f.run('settled')), [], '没有交给网站');
  assert.deepEqual(plain(f.calls.at(-1)), ['提示', '录音已删掉。']);
  assert.equal(click('drop-yes'), false, '删完再点不算');
  f.run(`askKind({ id: 'r2', durationMs: 5000, segments: 1 })`);
  assert.equal(click('kind-done'), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(f.run('settled')), [['r2', 'note', []]], '「完成」还是一下就交');
});

test('普通网页和 Windows 不开录，安卓 App、安装到主屏的手机独占中央录音位', async () => {
  const f = await fixture();
  f.run('state.recordingLibrary = true; state.diaryPage = true');
  const nav = () => f.run('mobileNavigation()');
  const central = () => {
    const links = nav().match(/<(?:a|button) [^>]*>/g);
    assert.equal(links.length, 5);
    assert.match(links[0], /data-nav="todos"/);
    assert.match(links[1], /data-nav="notes"/);
    assert.match(f.run('mobileModuleMenu()'), /data-nav="review".*data-nav="ai-reports"/s);
    assert.match(links[2], /nav-record/);
    assert.match(links[3], /data-nav="diary"/);
    assert.match(links[4], /open-library/);
  };
  central();
  f.run("delete window.HaoduoyuApp; window.navigator = {userAgent:'Android'}");
  assert.doesNotMatch(nav(), /nav-record/);
  assert.match(nav(), /open-library/);
  assert.doesNotMatch(f.run('sidebarNavigation()'), /nav-record/);
  f.run("window.matchMedia = q => ({matches:q.includes('standalone')})");
  central();
  f.run("window.navigator.userAgent = 'Windows NT'");
  assert.doesNotMatch(nav(), /nav-record/);
  f.run("window.chrome = {webview:{}}; window.HaoduoyuApp = {version:'test'}");
  assert.doesNotMatch(nav(), /nav-record/);
  f.run("delete window.chrome; state.recordingLibrary = false");
  assert.doesNotMatch(nav(), /open-library|nav-record/);
});

test('原位计时，超过一小时显示小时数，录完恢复，普通浏览器即使误触旧事件也不开麦', async () => {
  const f = await fixture();
  const nav = fakeNode(), label = fakeNode(), status = fakeNode();
  nav.querySelector = selector => selector === '.nav-label' ? label : status;
  f.context.document.querySelector = selector => selector === '.nav-record' ? nav : null;
  f.run('init_recording_library(); state.recordingLibrary=true; paintNavClock({}, 65000)');
  assert.equal(label.textContent, '01:05');
  assert.equal(status.textContent, '录音中');
  assert.equal(nav.classList.contains('is-recording'), true);
  f.run('paintNavClock({quietAt:1}, 3661000)');
  assert.equal(label.textContent, '1:01:01');
  assert.equal(status.textContent, '无声音');
  f.run("paintNavClock(null); delete window.HaoduoyuApp; state.recordingLibrary=true; startRecording=()=>calls.push('开录'); toggleNavRecording()");
  assert.equal(label.textContent, '录音');
  assert.equal(nav.classList.contains('is-recording'), false);
  assert.deepEqual(f.calls, []);
});

test('切回碎碎念时暂停隐藏的播放器，保留进度，迟到的 ended 不会续播下一段', async () => {
  const f = await fixture();
  f.run(`init_recording_library();
    const section = { hidden: false, classList: { remove() {} } };
    const player = Object.assign(new EventTarget(), {
      isConnected: true, paused: false, currentTime: 15, dataset: {seq: '1'},
      pause() { this.paused = true; }, play() { calls.push('续播'); return Promise.resolve(); }
    });
    document.getElementById = id => id === 'rl-audio' ? player : null;
    document.querySelector = q => q === '#notes-recordings' ? section : null;
    ui.detail = {segments:[{seq:1},{seq:2}]}; wirePlayer(player); clearHeader();`);
  assert.equal(f.run('player.paused'), false);
  f.run("section.hidden = true; clearHeader(); player.dispatchEvent(new Event('ended'))");
  assert.equal(f.run('player.paused'), true);
  assert.equal(f.run('player.currentTime'), 15);
  assert.deepEqual(f.calls, []);
});
