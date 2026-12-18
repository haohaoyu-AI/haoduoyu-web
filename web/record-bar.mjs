// 碎碎念页底部那一条（2026-12-14，主人定的摆法）。只在手机宽度的碎碎念页出现，排在底部导航上方，不盖内容。
// 左边：App 里就是说话按钮本身（按住说话，轻点打字）；浏览器里没有按住说话，是一个「写一条」。
// 右边「录音」打开录音面板（随手记、日记、长录音）。原来右下角的「＋」并进了左边这个钮。
// 打字时整条收起。App 里键盘弹起是整块网页区域变矮、底栏由外壳藏掉，网站自己的 data-mobile-keyboard 在 App 里
// 一直是 false，所以这里不只靠它，另看三样：输入框有没有拿着焦点、网页高度有没有比平时矮一截、底栏是不是被藏了。
import { state } from './core/state.mjs';
import { isMobileLayout } from './core/router.mjs';
import { rehomeVoiceButton } from './voice-dock.mjs';
import { recordingOpen } from './recording-hooks.mjs';

const BAR_KEYBOARD_PX = 120;
const BAR_NO_KEYBOARD = ['button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden', 'image', 'month', 'radio',
  'range', 'reset', 'submit', 'time', 'week'];
const barIcon = paths => '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>';
const BAR_PEN = barIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>');
const BAR_MIC = barIcon('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/>');

let barEl = null, barCanEdit = false, barEditing = false, barFocus = false, barSawShrink = false;
let barWidth = 0, barTall = 0, barNav = null, barNavWatch = null;

function barMount() {
  if (barEl || typeof document === 'undefined' || !document.body) return barEl;
  const bar = document.createElement('div');
  bar.id = 'record-bar'; bar.className = 'record-bar'; bar.hidden = true;
  bar.innerHTML = '<span class="record-bar-say"></span>' +
    '<button type="button" class="record-bar-cap record-bar-write" data-record-bar="write">' + BAR_PEN + '<span>写一条</span></button>' +
    '<button type="button" class="record-bar-cap record-bar-rec" data-rl-action="open-sheet">' + BAR_MIC + '<span>录音</span></button>';
  document.body.append(bar);
  barEl = bar;
  document.addEventListener('focusin', event => { if (barTextField(event.target)) { barFocus = true; barSawShrink = false; syncRecordBar(); } });
  document.addEventListener('focusout', () => { if (barFocus) { barFocus = false; barSawShrink = false; syncRecordBar(); } });
  window.addEventListener('resize', () => syncRecordBar());
  window.visualViewport?.addEventListener('resize', () => syncRecordBar());
  return bar;
}

/** 会叫出键盘的输入框。打分的滑块、勾选框、日期这些不算。 */
export function barTextField(node) {
  if (!node?.matches) return false;
  if (node.matches('textarea,[contenteditable="true"],[contenteditable=""]')) return true;
  return node.matches('input') && !BAR_NO_KEYBOARD.includes(node.type);
}

/** App 外壳在键盘弹起时把底栏藏掉（行内 display:none），这里跟着看。底栏重画后换成新的那一个。 */
function barWatchNav() {
  const nav = document.querySelector('.mobile-nav');
  if (nav === barNav || typeof MutationObserver !== 'function') return;
  barNavWatch?.disconnect();
  barNav = nav;
  if (!nav) return;
  barNavWatch = new MutationObserver(() => syncRecordBar());
  barNavWatch.observe(nav, { attributes: true, attributeFilter: ['style'] });
}

/** 键盘是不是弹着。高度以这个宽度下见过的最高值为准，矮了一截就算；横竖屏一换就重新记。 */
export function barKeyboardUp(view = window, root = document.documentElement, nav = barNav) {
  const width = view.innerWidth, height = view.innerHeight;
  if (width !== barWidth) { barWidth = width; barTall = height; }
  else if (height > barTall) barTall = height;
  const shrunk = barTall - height > BAR_KEYBOARD_PX;
  if (shrunk) barSawShrink = true;
  // 键盘收回去了、输入框还拿着焦点（安卓按返回收键盘就是这样）：这条放回来。
  else if (barSawShrink) { barSawShrink = false; barFocus = false; }
  return shrunk || barFocus || root?.dataset?.mobileKeyboard === 'true' || nav?.style?.display === 'none';
}

/** 说话按钮在手机宽度下的家：这一条左边那一格。电脑宽度没有这一条，返回空，按钮照旧待在编辑框那一行。 */
export function recordBarSlot() {
  if (!isMobileLayout()) return null;
  return barMount()?.querySelector('.record-bar-say') || null;
}

/** 碎碎念页每次重画都会来一趟：能写才有这一条；编辑框开着（在写、在改）就收起。 */
export function syncRecordBar(info) {
  if (info) {
    if (typeof info.canEdit === 'boolean') barCanEdit = info.canEdit;
    barEditing = Boolean(info.editing);
  }
  const bar = barMount();
  if (!bar) return;
  barWatchNav();
  const show = isMobileLayout() && barCanEdit && !barEditing && !barKeyboardUp();
  if (bar.hidden === show) bar.hidden = !show;
  const record = bar.querySelector('.record-bar-rec');
  if (record) record.hidden = !recordingOpen();
  rehomeVoiceButton();
}
