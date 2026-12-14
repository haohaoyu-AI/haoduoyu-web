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
    remove() { this.isConnected = false; },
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

test('底部那一条上轻点：不录，放掉这次按压，等那一下点击再打开「写一条」；按住照旧松手保存', async () => {
  const f = await fixture();
  f.run(press.replace('HELD', '120') + `voiceOnUp({ pointerId: 7, type: 'pointerup' })`);
  assert.equal(f.run('voiceSession'), null, '轻点不留录音');
  assert.deepEqual(f.calls, [], '抬手那一刻先不打开，免得补发的点击落到新露出来的东西上');
  f.run('voiceOnClick({ detail: 1 })');
  assert.deepEqual(f.calls, ['写一条']);
  f.run('voiceOnClick({ detail: 1 })');
  assert.deepEqual(f.calls, ['写一条'], '同一次轻点只打开一次');
  f.run(`voiceFinish = cancel => { calls.push(cancel ? '取消' : '保存'); };` + press.replace('HELD', '900') +
    `voiceOnUp({ pointerId: 7, type: 'pointerup' }); voiceOnClick({ detail: 1 })`);
  assert.deepEqual(f.calls, ['写一条', '保存'], '按住 0.9 秒松手是保存，随后那一下点击不会打开编辑框');
  f.run(press.replace('HELD', '900') + `voiceSession.cancelling = true; voiceOnUp({ pointerId: 7, type: 'pointerup' })`);
  assert.deepEqual(f.calls, ['写一条', '保存', '取消'], '上滑后松手是取消');
  f.run('voiceSession = null; voiceOnClick({ detail: 0 })');
  assert.deepEqual(f.calls, ['写一条', '保存', '取消', '写一条'], '键盘、读屏直接触发按钮也是「写一条」');
});

test('等不到那一下点击时，自己打开「写一条」', async () => {
  const f = await fixture();
  f.run(`setTimeout = (fn, ms) => { calls.push(ms); later = fn; return 1; }; var later;` + press.replace('HELD', '80') +
    `voiceOnUp({ pointerId: 7, type: 'pointerup' }); later();`);
  assert.deepEqual(f.calls, [300, '写一条']);
  f.run('voiceOnClick({ detail: 1 })');
  assert.deepEqual(f.calls, [300, '写一条'], '晚到的点击不再打开第二次');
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
    saveVoiceNote = async (text, held, expected, warning, into) => { into.id = 'note-1'; return result; };
    var result = 'saved', panel = { paint() {}, over() {}, saved: got => calls.push(['存好', got]) };`);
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
  f.run(`toggleSheetLabel('读书'); handed.saved({ id: 'note-9', text: '路口新开了一家花店。', queued: false })`);
  assert.equal(layer.dataset.stage, 'saved');
  assert.match(layer.innerHTML, /字已存进今天的碎碎念/);
  assert.match(layer.innerHTML, /标签 · 收起前还能改/);
  assert.equal(f.calls.filter(call => call === '要重新按下').length, 3, '打开、开录、存好，每换一屏都要重新按下才算点击（事项 78）');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(plain(f.run('labelled')), [['note-9', ['家里']]], '先选好的标签在存好后贴上');
  f.run(`toggleSheetLabel('工作')`);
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
