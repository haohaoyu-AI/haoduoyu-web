// 页面上摆着的内容核对到哪了。自动同步靠它说实话：有一份是拿手机里存的顶上的，就还没核对；补核对完才说「已同步」。
const pageReads = {open: 0, behind: false, slow: false, tell: () => {}};
const stockAnswers = new WeakSet();
const SLOW_READ_MS = 1000;
let slowTimer;

export const pageReadState = () => ({open: pageReads.open > 0, behind: pageReads.behind, slow: pageReads.slow});
/** tell('behind') 又有一份拿手机里的顶上了；tell('answered') 网站重新答应了；tell('reading') 慢读取开始或结束，状态要重写。 */
export const onPageReads = tell => { pageReads.tell = tell; };
export async function countPageRead(work) {
  if (!pageReads.open++) {
    slowTimer = setTimeout(() => { pageReads.slow = true; pageReads.tell('reading'); }, SLOW_READ_MS);
    slowTimer?.unref?.();
  }
  try { return await work(); }
  finally {
    if (!--pageReads.open) {
      clearTimeout(slowTimer);
      if (pageReads.slow) { pageReads.slow = false; pageReads.tell('reading'); }
    }
  }
}
/** 这一份没问到网站，是手机里存的。 */
export function answeredFromPhone(value) {
  if (value && typeof value === 'object') stockAnswers.add(value);
  pageReads.behind = true; pageReads.tell('behind');
  return value;
}
export const isPhoneAnswer = value => Boolean(value) && typeof value === 'object' && stockAnswers.has(value);
/** 开始补核对时先当作核对过（false），途中又拿手机里的顶上会重新记一笔；没核对成就记回去（true）。 */
export function markPageBehind(behind) { pageReads.behind = behind; }
export function siteAnswered() { if (pageReads.behind) pageReads.tell('answered'); }
