// Keeps an open page (website, desktop app, phone app) in step with saves made on other devices.
// It asks the server for one number (the global revision every save advances) and re-reads the visible page
// only when that number moved. Nothing runs while the page is hidden; coming back checks at once.
export const AUTO_SYNC_INTERVAL_MS = 60000;
// focus + visibilitychange (+ pageshow/resume) arrive together when a window comes back: one check is enough.
const TRIGGER_GAP_MS = 5000;
// While someone is typing, look again locally (no network) every 2 s and apply the update once they stop.
// A quiet read that was interrupted (a tap mid-read) already cost requests, so it waits longer before the next one.
const DEFER_MS = 2000, INTERRUPTED_MS = 15000;

export function createAutoSync({window, document, readMarker, refresh, editing = () => false, onStatus = () => {},
  now = Date.now, interval = AUTO_SYNC_INTERVAL_MS, timers = window}) {
  const later = (fn, ms) => { const id = timers.setTimeout(fn, ms); id?.unref?.(); return id; };
  let seen = null, missed = false, wanted = null, syncedAt = 0, lastCheck = -Infinity, retryAt = 0, failed = false;
  let running = null, timer = 0, deferTimer = 0, stopped = false, signedOut = false;
  const visible = () => document.visibilityState !== 'hidden';
  const status = () => onStatus({syncedAt, failed, waiting: wanted !== null});
  function schedule() {
    timers.clearTimeout(timer); timer = 0;
    if (!stopped && visible()) timer = later(() => { void check('interval'); }, interval);
  }
  function defer(delay = DEFER_MS) {
    timers.clearTimeout(deferTimer); deferTimer = 0;
    if (!stopped && visible()) deferTimer = later(() => { deferTimer = 0; void run(apply); }, delay);
  }
  async function apply() {
    if (wanted === null) return;
    if (editing()) { defer(); return; }
    const target = wanted;
    // refresh() answers false when the page was busy and left untouched; try again shortly.
    if (await refresh() === false) { defer(INTERRUPTED_MS); return; }
    seen = target;
    if (wanted === target) wanted = null;
    syncedAt = now();
  }
  async function compare() {
    const revision = await readMarker();
    failed = false;
    // Not signed in yet: no timer; signing in (haoduoyu:session-ready) or the next return to the window checks again.
    if (revision === undefined) { lastCheck = -Infinity; signedOut = true; return; }
    signedOut = false;
    // The first number is the page's starting point, unless earlier checks failed: then the page may be stale.
    if (seen === null && !missed) { seen = revision; syncedAt = now(); return; }
    if (revision !== seen) { wanted = revision; return apply(); }
    wanted = null; syncedAt = now();
  }
  function run(step) {
    if (running || stopped || !visible()) return running;
    running = (async () => {
      try { await step(); }
      catch (error) {
        if (error?.name === 'AbortError') return;
        failed = true; missed ||= seen === null;
        retryAt = now() + Math.max(0, Number(error?.retryAfterMs) || 0);
      } finally { running = null; if (!stopped && !signedOut) { status(); schedule(); } }
    })();
    return running;
  }
  function check(reason) {
    if (stopped) return;
    if (!visible()) { timers.clearTimeout(timer); timers.clearTimeout(deferTimer); timer = deferTimer = 0; return; }
    const time = now();
    if (reason !== 'interval' && time - lastCheck < TRIGGER_GAP_MS || time < retryAt) { if (!running) schedule(); return; }
    if (window.navigator?.onLine === false) { failed = true; missed ||= seen === null; status(); schedule(); return; }
    lastCheck = time;
    return run(compare);
  }
  const listeners = [
    [window, 'focus'], [window, 'online'], [window, 'pageshow'], [document, 'visibilitychange'], [document, 'resume']
  ].map(([target, type]) => {
    const handler = () => { void check(type); };
    target.addEventListener(type, handler);
    return () => target.removeEventListener(type, handler);
  });
  const offline = () => { failed = true; status(); };
  window.addEventListener('offline', offline);
  void check('start');
  return {
    check: () => check('manual'),
    stop() {
      stopped = true;
      timers.clearTimeout(timer); timers.clearTimeout(deferTimer);
      for (const remove of listeners) remove();
      window.removeEventListener('offline', offline);
    }
  };
}

// "刚刚已同步" / "3 分钟前已同步" / "离线，稍后重试": short enough for the corner it lives in.
export function syncStatusText({syncedAt = 0, failed = false, waiting = false} = {}, time = Date.now()) {
  if (failed) return '离线，稍后重试';
  if (waiting) return '有新内容，编辑完再更新';
  if (!syncedAt) return '';
  const minutes = Math.floor(Math.max(0, time - syncedAt) / 60000);
  if (minutes < 1) return '刚刚已同步';
  if (minutes < 60) return `${minutes} 分钟前已同步`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} 小时前已同步` : '一天前已同步';
}
