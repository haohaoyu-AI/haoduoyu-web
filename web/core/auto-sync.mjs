// Keeps an open page (website, desktop app, phone app) in step with saves made on other devices.
// It asks the server for one number (the page revision, or the global revision on an older server) and re-reads the visible page
// only when that number moved. Nothing runs while the page is hidden; coming back checks at once.
export const AUTO_SYNC_INTERVAL_MS = 60000;
// focus + visibilitychange (+ pageshow/resume) arrive together when a window comes back: one check is enough.
const TRIGGER_GAP_MS = 5000;
// While someone is typing, look again locally (no network) every 2 s and apply the update once they stop.
// A quiet read that was interrupted (a tap mid-read) already cost requests, so it waits longer before the next one.
const DEFER_MS = 2000, INTERRUPTED_MS = 15000;
// 页面自己的读取还没回来时，隔这么久看一眼（不联网），都回来了再下结论。
const SETTLE_MS = 500;

// What one check does: compare the server's number with the page's, then re-read the page if it is behind.
function syncSteps(page, {readMarker, refresh, editing, reads, markBehind, now, defer}) {
  async function apply() {
    if (page.wanted === null) return;
    if (reads().open) { defer(apply, SETTLE_MS); return; }
    if (editing()) { defer(apply); return; }
    const target = page.wanted, {behind} = reads();
    let done = false;
    markBehind(false);
    // refresh() answers false when the page was busy and left untouched; try again shortly.
    try { done = await refresh({behind}) !== false; }
    finally { if (!done && behind) markBehind(true); }
    if (!done) { defer(apply, INTERRUPTED_MS); return; }
    // 补核对的途中又没连上、还是拿手机里的顶上的：不算核对过，过一会儿再来。
    if (reads().behind) { page.wanted = null; return; }
    page.seen = target;
    if (page.wanted === target) page.wanted = null;
    page.syncedAt = now();
  }
  // 第一个版本号只是起点：页面自己那几次读取都从网站回来了，才算已同步；有拿手机里的顶上的，就补核对一次。
  function settle() {
    if (reads().open) { defer(settle, SETTLE_MS); return; }
    if (reads().behind) { page.wanted = page.seen; return apply(); }
    page.syncedAt = now();
  }
  async function compare() {
    const revision = await readMarker();
    page.failed = "";
    // Not signed in yet: no timer; signing in (haoduoyu:session-ready) or the next return to the window checks again.
    if (revision === undefined) { page.lastCheck = -Infinity; page.signedOut = true; return; }
    page.signedOut = false;
    // The first number is the page's starting point, unless earlier checks failed: then the page may be stale.
    if (page.seen === null && !page.missed) { page.seen = revision; return settle(); }
    if (revision !== page.seen || reads().behind) { page.wanted = revision; return apply(); }
    page.wanted = null; page.syncedAt = now();
  }
  return {compare};
}
export function createAutoSync({window, document, readMarker, refresh, editing = () => false, onStatus = () => {},
  reads = () => ({}), markBehind = () => {}, now = Date.now, interval = AUTO_SYNC_INTERVAL_MS, timers = window}) {
  const later = (fn, ms) => { const id = timers.setTimeout(fn, ms); id?.unref?.(); return id; };
  const page = {seen: null, missed: false, wanted: null, syncedAt: 0, lastCheck: -Infinity, failed: "", signedOut: false};
  let running = null, again = false, timer = 0, deferTimer = 0, stopped = false, retryAt = 0;
  const visible = () => document.visibilityState !== 'hidden';
  const status = () => {
    const {behind = false, slow = false} = reads();
    onStatus({syncedAt: page.syncedAt, failed: Boolean(page.failed), reason: page.failed, waiting: page.wanted !== null && !running, checking: behind || slow});
  };
  const missedCheck = reason => { page.failed = reason; page.missed ||= page.seen === null; };
  function schedule() {
    timers.clearTimeout(timer); timer = 0;
    if (!stopped && visible()) timer = later(() => { void check('interval'); }, reads().behind ? Math.min(INTERRUPTED_MS, interval) : interval);
  }
  function defer(step, delay = DEFER_MS) {
    timers.clearTimeout(deferTimer); deferTimer = 0;
    if (!stopped && visible()) deferTimer = later(() => { deferTimer = 0; void run(step); }, delay);
  }
  const {compare} = syncSteps(page, {readMarker, refresh, editing, reads, markBehind, now, defer});
  function run(step) {
    if (running || stopped || !visible()) return running;
    running = (async () => {
      try { await step(); }
      catch (error) {
        if (error?.name === 'AbortError') return;
        missedCheck(syncFailure(error));
        retryAt = now() + Math.max(0, Number(error?.retryAfterMs) || 0);
      } finally {
        running = null;
        if (!stopped && !page.signedOut) { status(); schedule(); }
        if (again) { again = false; recheck(); }
      }
    })();
    return running;
  }
  function check(reason) {
    if (stopped) return;
    if (!visible()) { timers.clearTimeout(timer); timers.clearTimeout(deferTimer); timer = deferTimer = 0; return; }
    const time = now();
    if (reason !== 'interval' && time - page.lastCheck < TRIGGER_GAP_MS || time < retryAt) { if (!running) schedule(); return; }
    if (window.navigator?.onLine === false) { missedCheck('offline'); status(); schedule(); return; }
    page.lastCheck = time;
    return run(compare);
  }
  // 网站重新答应了：页面上有拿手机里的顶上的，马上补核对，不等下一轮。
  function recheck() {
    if (stopped || page.signedOut || !visible() || now() < retryAt) return;
    if (running) { again = true; return; }
    page.lastCheck = now();
    void run(compare);
  }
  function pageRead(event) {
    if (event === 'answered') return recheck();
    if (stopped || running || page.signedOut) return;
    status();
    if (event === 'behind') schedule();
  }
  const stopWaking = wakeUps(window, document, type => { void check(type); }, () => { page.failed = 'offline'; status(); });
  void check('start');
  return {
    check: () => check('manual'), pageRead,
    stop() {
      stopped = true;
      timers.clearTimeout(timer); timers.clearTimeout(deferTimer);
      stopWaking();
    }
  };
}
function wakeUps(window, document, wake, offline) {
  const listeners = [
    [window, 'focus'], [window, 'online'], [window, 'pageshow'], [document, 'visibilitychange'], [document, 'resume']
  ].map(([target, type]) => [target, type, () => wake(type)]).concat([[window, 'offline', offline]]);
  for (const [target, type, handler] of listeners) target.addEventListener(type, handler);
  return () => { for (const [target, type, handler] of listeners) target.removeEventListener(type, handler); };
}

// 没连上的原因：网站答了话（带状态码）就不是没网。401 是要重新登录，其余是网站一时出错或太忙。
export function syncFailure(error) {
  if (error?.status === 401) return 'login';
  return error?.status || error?.notFromSite ? 'site' : 'offline';
}
const failureText = {offline: '离线，会自动重试', site: '网站暂时出错，会自动重试', login: '需要重新登录'};
// "刚刚已同步" / "3 分钟前已同步" / "离线，会自动重试": short enough for the corner it lives in.
export function syncStatusText({syncedAt = 0, failed = false, reason = '', waiting = false, checking = false} = {}, time = Date.now()) {
  if (failed) return failureText[reason] || failureText.offline;
  if (checking) return waiting ? '还没核对更新' : '正在核对更新';
  if (waiting) return '有新内容，编辑完再更新';
  if (!syncedAt) return '';
  const minutes = Math.floor(Math.max(0, time - syncedAt) / 60000);
  if (minutes < 1) return '刚刚已同步';
  if (minutes < 60) return `${minutes} 分钟前已同步`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} 小时前已同步` : '一天前已同步';
}
