import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { frontendSource } from './frontend-client.mjs';

// 2026-12-14：碎碎念页底部那一条（左「按住说话 · 轻点打字」，右「录音」）和手机上的录音面板。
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

// 独审第 3 条：上一条的成功提示不能盖住手机录音面板里的标签。
test('上一条的成功提示：手机录音面板一打开就撤掉；面板开着时才存好的不再弹；要人处理的提示照旧', async () => {
  const f = await fixture();
  f.run(`toast = (...args) => calls.push(['提示', ...args]); haptic = () => {}; collapseBlankNoteEditor = () => {};
    saveVoiceNote = async (text, held, expected, warning, into) => { into.id = 'note-1'; return result; };
    var result = 'saved';
    init_recording_library(); state.recordingLibrary = true; loadSheetLabels = async () => {};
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
    f.run(`openSheet('note')`);
    assert.equal(signal.aborted, true, message + '：面板一打开，停在下面的这条提示就撤掉');
    f.calls.length = 0;
    await held();
    assert.deepEqual(shown(), [], message + '：面板开着时才存好的，不再弹出来盖标签');
    f.run('closeSheet()'); f.calls.length = 0;
    await held();
    assert.deepEqual(shown(), [message], '面板收起后照常提示');
  }
  for (const [result, message] of [['cached', '仅在本机缓存，请联网核对。'], ['draft', '保存未确认，请在今日碎碎念里查看草稿并核对。']]) {
    f.calls.length = 0; f.run(`closeSheet(); openSheet('note'); result = '${result}'`);
    await held();
    assert.deepEqual(shown(), [message], '要人处理的提示，面板开着也照旧弹');
    const signal = f.calls[0][4];
    f.run(`closeSheet(); openSheet('note')`);
    assert.notEqual(signal?.aborted, true, '也不因为打开面板被撤掉');
  }
  // 平板、电脑宽度的「录一段」不是这块面板，提示照旧。
  const wide = await fixture({ phone: false });
  wide.run(`toast = (...args) => calls.push(['提示', ...args]); haptic = () => {}; collapseBlankNoteEditor = () => {};
    saveVoiceNote = async () => 'saved'; init_recording_library(); state.recordingLibrary = true;
    voiceSession = { identity: notesIdentityNow(), startedAt: Date.now(), panel: null }; var done = voiceSaveText('一句话', null);`);
  await wide.run('done');
  const signal = wide.calls[0][4];
  wide.run(`openSheet('note')`);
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

test('那一条：能写才有，编辑框开着就收；录音库没开时只剩左边那个钮', async () => {
  const f = await fixture();
  const bar = fakeNode(), record = fakeNode();
  bar.hidden = true; bar.querySelector = selector => selector === '.record-bar-rec' ? record : null;
  f.context.bar = bar;
  f.run(`barEl = bar; barWatchNav = () => {}; barKeyboardUp = () => false; state.recordingLibrary = true;`);
  f.run('syncRecordBar({ canEdit: true, editing: false })');
  assert.equal(bar.hidden, false);
  assert.equal(record.hidden, false);
  f.run('syncRecordBar({ canEdit: undefined, editing: true })');
  assert.equal(bar.hidden, true, '在写、在改时收起');
  f.run('syncRecordBar({ canEdit: undefined, editing: false })');
  assert.equal(bar.hidden, false, '换日期那一页还没读回来时，保持上一次的结果，不闪');
  f.run('barKeyboardUp = () => true; syncRecordBar()');
  assert.equal(bar.hidden, true, '键盘弹着时收起');
  f.run('barKeyboardUp = () => false; syncRecordBar({ canEdit: false, editing: false })');
  assert.equal(bar.hidden, true, '只读访客没有这一条');
  f.run('state.recordingLibrary = null; syncRecordBar({ canEdit: true, editing: false })');
  assert.equal(record.hidden, true);
});

test('手机上的录音面板：三种一排，标签只给随手记；日记页的按钮进同一块面板的日记；电脑宽度不变', async () => {
  const f = await fixture();
  // 面板自己的那份草稿在打包后改了名，这里只经过页面上真有的走法去改它：打开面板、点标签。
  f.run(`init_recording_library(); state.recordingLibrary = true; state.diaryPage = true; loadSheetLabels = async () => {};
    noteLabels = { labels: ['生活', '工作', '读书'], verified: true };
    openSheet('note'); toggleSheetLabel('读书');`);
  const note = f.run('phoneSheetHtml()');
  for (const mode of ['note', 'diary', 'long']) assert.match(note, new RegExp(`data-rl-action="pick-mode" data-mode="${mode}"`));
  assert.match(note, /最长 10 分钟[\s\S]*最长 30 分钟[\s\S]*最长 60 分钟/);
  assert.match(note, /边说边出字/, 'App 里随手记边说边出字');
  assert.match(note, /data-label="读书" aria-pressed="true"/);
  assert.match(note, /已贴 1 个/);
  assert.doesNotMatch(note, /录音库|open-library|点话筒/, '旧的提示和入口不再出现');
  const diary = f.run(`openSheet('diary'); phoneSheetHtml()`);
  assert.doesNotMatch(diary, /pick-label/);
  assert.match(diary, /标签：日记暂时贴不了，以后支持。/);
  assert.match(diary, /pick-day/);
  const long = f.run(`state.lectureScope = 'phone'; openSheet('long'); phoneSheetHtml()`);
  assert.match(long, /最长 3 小时[\s\S]*可以锁屏/);
  assert.match(long, /标签：长录音暂时贴不了，以后支持。/);
  f.run(`closeSheet(); state.lectureScope = ''; savedMode = () => 'note';
    paintSheet = () => calls.push('面板'); startRecording = () => calls.push('直接开录'); startDiary();`);
  assert.deepEqual(f.calls, ['面板']);
  assert.match(f.run('phoneSheetHtml()'), /rl-kind is-on" data-rl-action="pick-mode" data-mode="diary"/, '停在日记，点大圆钮才开始');
  const wide = await fixture({ phone: false });
  wide.run(`init_recording_library(); state.recordingLibrary = true; state.diaryPage = true;
    paintSheet = () => calls.push('面板'); startRecording = () => calls.push('直接开录'); startDiary();`);
  assert.deepEqual(wide.calls, ['直接开录'], '电脑宽度照旧直接开录');
});

test('面板里的随手记：开始交给说话那条路；存好后贴上先选的标签，收起前还能改；取消回到选种类', async () => {
  const f = await fixture();
  f.run(`init_recording_library(); state.recordingLibrary = true; var handed = null, labelled = []; loadSheetLabels = async () => {};
    noteLabels = { labels: ['生活', '工作', '读书', '家里'], verified: true };
    registerVoicePanel({ available: () => true, start: panel => { handed = panel; return true; }, stop: cancel => calls.push(cancel ? '取消' : '保存') });
    relabelSavedNote = async (id, labels) => { labelled.push([id, labels]); return true; };
    guardPanelTap = () => calls.push('要重新按下');
    openSheet('note'); toggleSheetLabel('家里'); toggleSheetLabel('读书');
    startRecording();`);
  assert.equal(f.run('noteTake.stage'), 'rec');
  assert.equal(f.run('rec'), null, '没有走录完再出字的那条路');
  f.run(`handed.paint({ ready: true, saving: false, hint: '可以说了，再点一下保存', clock: '00:03', words: '路口新开了' })`);
  const layer = f.body.children.find(node => node.id === 'rl-sheet-layer');
  assert.equal(layer.dataset.stage, 'rec');
  assert.match(layer.innerHTML, /data-rl-action="take-stop"[\s\S]*data-rl-action="take-cancel"|take-cancel[\s\S]*take-stop/);
  assert.match(layer.innerHTML, /data-label="读书" aria-pressed="true"/, '录着的时候也能贴标签');
  const html = layer.innerHTML;
  f.run(`handed.paint({ ready: true, saving: false, hint: '可以说了，再点一下保存', clock: '00:04', words: '路口新开了一家花店' })`);
  assert.equal(layer.innerHTML, html, '每来几个字只改字，不重排面板，手指正点着的标签不会被换掉');
  assert.deepEqual(plain(f.run('handed.labels()')), ['读书', '家里'], '停录要存字时，把这时选着的标签交出去，随第一次保存带上');
  // 复核第 2 条：标签交出去以后、保存有结果之前，置灰不让改。不然这时改的只在存成功时才补得上，
  // 碰上没存成（比如服务器 503），草稿和重试后那一条带的还是交出去的旧标签。
  assert.doesNotMatch(f.run(`labelSlotHtml(noteTake.labels, '')`), /data-label="读书" aria-pressed="true"\s+>/, '保存这一小会儿标签是灰的');
  assert.equal(f.run(`labelSlotHtml(noteTake.labels, '')`).match(/disabled>/g).length, 4, '四个标签都点不了');
  f.run(`toggleSheetLabel('读书'); toggleSheetLabel('工作')`);
  assert.deepEqual(plain(f.run('sheetLabelList(noteTake.labels)')), ['读书', '家里'], '这时点了也不算：面板上选的和交出去的一直是同一份');
  f.run(`handed.saved({ id: 'note-9', text: '路口新开了一家花店。', queued: false })`);
  assert.equal(layer.dataset.stage, 'saved');
  assert.match(layer.innerHTML, /字已存进今天的碎碎念/);
  assert.match(layer.innerHTML, /标签 · 收起前还能改/);
  assert.equal(f.calls.filter(call => call === '要重新按下').length, 3, '打开、开录、存好，每换一屏都要重新按下才算点击（事项 78）');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(plain(f.run('labelled')), [], '标签已经随第一次保存带上，存好后不再多存一趟');
  assert.doesNotMatch(layer.innerHTML, /disabled>/, '存好后标签恢复能点');
  f.run(`toggleSheetLabel('读书'); toggleSheetLabel('工作')`);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(plain(f.run('labelled.at(-1)')), ['note-9', ['工作', '家里']], '收起前改的标签也存上，顺序跟编辑框里那排一样');
  f.run('handed.over()');
  assert.equal(f.run('noteTake.stage'), 'saved', '存好的卡片不因为这一条结束而消失');
  f.run('closeSheet()');
  assert.equal(f.run('noteTake'), null);
  f.run(`openSheet('note'); toggleSheetLabel('读书'); startRecording(); handed.over();`);
  assert.equal(f.run('noteTake'), null);
  assert.equal(layer.isConnected, false, '上一块面板已经收掉');
  const again = f.body.children.find(node => node.id === 'rl-sheet-layer');
  assert.equal(again.dataset.stage, 'pick', '取消、没录成：回到选种类');
  assert.match(again.innerHTML, /data-label="读书" aria-pressed="true"/, '选好的标签还在');
  f.run('startRecording(); closeSheet();');
  assert.equal(f.calls.at(-1), '取消', '面板被关掉时，正在录的这一条跟着停，不留没人管的麦克风');
  // 标签没再改：已经随第一次保存带上了，存好后不多存一趟。
  f.run(`labelled.length = 0; openSheet('note'); toggleSheetLabel('读书'); startRecording(); handed.labels();
    handed.saved({ id: 'note-10', text: '第二条。', queued: false })`);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.run('labelled.length'), 0);
  // 字交出去了但没存踏实（留成草稿、只在本机）：标签跟着那条草稿走了，面板收起，不留给下一条。
  f.run(`closeSheet(); openSheet('note'); toggleSheetLabel('读书'); startRecording(); handed.labels(); handed.over();`);
  assert.equal(f.run('noteTake'), null);
  assert.equal(f.body.children.some(node => node.id === 'rl-sheet-layer' && node.isConnected), false, '面板收起，让人去看那条草稿');
  f.run(`openSheet('note')`);
  assert.doesNotMatch(f.run('phoneSheetHtml()'), /aria-pressed="true"[^>]*>[^<]*<[^>]*>读书|data-label="读书" aria-pressed="true"/, '再打开时上一条的标签没有留着');
});

test('样式：那一条只在手机宽度的碎碎念页出现；「＋」和手机上的「录一段」不再显示；电脑宽度不受影响', async () => {
  const css = await readFile(new URL('../public/mobile.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.record-bar \{ display:none; \}/, '默认不显示（电脑宽度、别的页面）');
  const block = css.slice(css.indexOf('\n.record-bar { display:none; }'));
  const phone = block.slice(block.indexOf('@media (max-width:767px) {'), block.indexOf('@keyframes app-voice-in'));
  assert.match(phone, /body:has\(#daily-notes\):not\(:has\(#notes-recordings\.is-detail\)\) \.record-bar:not\(\[hidden\]\) \{\s*position:fixed/);
  assert.match(phone, /body:has\(\.record-bar\) #daily-notes \.notes-daycard \.notes-add-entry \{ display:none; \}/);
  assert.match(phone, /#notes-recordings \.rl-toolbar \.rl-new \{ display:none; \}/);
  assert.match(phone, /body:has\(#daily-notes\):has\(\.record-bar:not\(\[hidden\]\)\) #main\.content \{\s*padding-bottom:/, '列表底下留出这一条的高度');
  const rest = css.replace(phone, '');
  for (const rule of ['.record-bar:not([hidden])', '.notes-add-entry { display:none', '.rl-new { display:none'])
    assert.equal(rest.includes(rule + (rule.endsWith(')') ? ' {' : '')), false, rule + ' 只写在手机宽度那一段里');
  assert.doesNotMatch(phone, /data-mobile-keyboard/, '收起不靠 App 里从不生效的键盘标记');
});
