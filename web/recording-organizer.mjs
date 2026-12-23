// 长录音的「AI 整理」：一次请求做一步，做到第几步由网站记着。网页开着就一步步往下做，切到别的页也接着做；
// 关掉或断网就停在那一步，回来点「继续整理」。花钱的请求只发一次，没等到结果的先问网站，不自己重发。
// 打开了「长录音录完自动整理」的由服务器自己推（网页和 App 都关着也做）：这一页只隔一会儿问一次做到哪。
import { apiNetwork } from './core/api.mjs';
import { runtime, state } from './core/state.mjs';
import { voiceOwner } from './recording-hooks.mjs';
import { toast } from './ui/toast.mjs';

const POLL_MS = 4000, ASK_TRIES = 5, STUCK_TRIES = 5, AUTO_GAP_MS = 60000;
// 服务器在做的：15 秒问一次，最多问一刻钟。
const ORGANIZE_SERVER_POLL_MS = 15000, ORGANIZE_SERVER_POLLS = 60;
const organizeOwner = () => JSON.stringify([runtime.sessionEpoch, voiceOwner()]);
const emptyOrganizeBox = owner => ({ owner, rows: new Map(), autoAt: -Infinity, autoBusy: false });
let organizeBox = emptyOrganizeBox('');
let organizeChanged = () => {}, organizeFinished = () => {}, organizeServed = () => false;
let organizeServerWatch = null;
function currentOrganizeBox() {
  const owner = organizeOwner();
  if (organizeBox.owner !== owner) organizeBox = emptyOrganizeBox(owner);
  return organizeBox;
}
/** changed(id)：进度变了；finished(id, {auto})：整份换上了；served(id, 进度)：服务器那边做到哪了，不再看这条就返回 false。 */
export function watchOrganizing(changed, finished, served = () => false) { organizeChanged = changed; organizeFinished = finished; organizeServed = served; }
/** 这一页正在做、或刚停下的进度；没有就是 null，照网站给的画。 */
export const organizing = id => currentOrganizeBox().rows.get(id) || null;
export const organizeRunning = id => Boolean(organizing(id)?.running);
/** 重新读过这条录音，停着的进度以网站为准。 */
export function forgetOrganizing(id) { if (!organizeRunning(id)) currentOrganizeBox().rows.delete(id); }
/** 「整理中 2/5」；只有一步的不写数。 */
export const organizeWords = ({ done, total }) => total > 1 ? `整理中 ${Math.min(done + 1, total)}/${total}` : '整理中';

const organizePause = ms => new Promise(resolve => setTimeout(resolve, ms));
const organizePath = id => '/recordings/' + encodeURIComponent(id) + '/organize';
// 没连上、网站出错：这一步到没到、做没做，都不知道。
const unanswered = error => !error?.status || error.status >= 500;
async function askOrganizing(id, alive) {
  for (let tries = 1; ; tries++) {
    try { return await apiNetwork(organizePath(id), { silent: true }); }
    catch (error) {
      if (!alive() || !unanswered(error) || tries >= ASK_TRIES) throw error;
      await organizePause(POLL_MS);
      if (!alive()) throw error;
    }
  }
}
/** 一步步做到完，或停在要主人点一下的地方。换了登录返回 null。 */
async function driveOrganizing(id, version, { auto, alive, show }) {
  let retry = !auto, stuck = 0, done = 0;
  for (;;) {
    let seen, asked = false, moved = false;
    try {
      seen = await apiNetwork(organizePath(id), { method: 'POST', silent: true, body: { version, ...(retry ? { retry } : {}), ...(auto ? { auto } : {}) } });
      if (seen.notice) toast(seen.notice, false, true);
    } catch (error) {
      if (!alive()) return null;
      moved = error.code === 'VERSION_CONFLICT'; // 做到一半改了名字：读到新版本，接着做
      if (!moved && !unanswered(error)) throw error;
      seen = await askOrganizing(id, alive);
      asked = true;
    }
    while (alive() && seen.state === 'busy') {
      show(seen);
      await organizePause(POLL_MS);
      if (alive()) seen = await askOrganizing(id, alive);
    }
    if (!alive()) return null;
    // 问来的「整理好了」，版本没变说明是上一次的，这次还没开始。
    if (seen.state === 'done' && (!asked || seen.version !== version)) return seen;
    if (seen.state === 'stopped' && !(moved && retry)) return seen;
    if (!moved) retry = false;
    stuck = seen.done > done ? 0 : stuck + 1;
    if (stuck > STUCK_TRIES) return { ...seen, state: 'stopped', error: '一直没有进展，请稍后再点一次' };
    ({ version, done } = seen);
    show(seen);
  }
}
/** 主人点了「AI 整理」，或打开了自动整理。已经在做的不再开第二个。返回停下时的进度。 */
export async function organizeRecording(id, { version, total = 1, done = 0, auto = false }) {
  const { rows, owner } = currentOrganizeBox(), alive = () => owner === organizeOwner();
  if (rows.get(id)?.running) return null;
  const put = value => { rows.set(id, value); organizeChanged(id); };
  const show = seen => put({ ...seen, running: true });
  show({ id, version, total, done, state: 'busy' });
  try {
    const seen = await driveOrganizing(id, version, { auto, alive, show });
    if (!seen) return null;
    if (seen.state === 'done') { rows.delete(id); organizeChanged(id); organizeFinished(id, { auto }); }
    else put({ ...seen, running: false });
    return seen;
  } catch (error) {
    if (!alive()) return null;
    if (auto && error?.status === 409) { rows.delete(id); organizeChanged(id); return null; } // 开关关了、今天的次数要留给主人，或这条变了
    const message = unanswered(error) ? '没连上网站，做好的部分都在' : error.message;
    put({ ...rows.get(id), running: false, state: 'stopped', error: message });
    return rows.get(id);
  }
}
/** 网站说「长录音录完自动整理」开着时才叫它：挨个整理打开开关以后录完的。出了问题不弹提示，点开那条能看到。 */
export async function autoOrganize() {
  const box = currentOrganizeBox();
  if (!state.me?.login || box.autoBusy || Date.now() - box.autoAt < AUTO_GAP_MS) return;
  Object.assign(box, { autoBusy: true, autoAt: Date.now() });
  try {
    const { items } = await apiNetwork('/recordings/auto-organize', { silent: true });
    for (const item of items) {
      if (box !== currentOrganizeBox()) return;
      if ((await organizeRecording(item.id, { ...item, auto: true }))?.state !== 'done') return;
    }
  } catch { /* 下次打开再看。 */ }
  finally { box.autoBusy = false; }
}

/** 打开了一条服务器会自己整理的（seen.server）：隔一会儿问一次，做完了换上。换了条、整理完、要主人点了，都不再问。 */
export function watchServerOrganizing(id, seen) {
  const owner = organizeOwner(), last = organizeServerWatch;
  if (seen?.server && last?.id === id && last.owner === owner) return;
  const watch = organizeServerWatch = seen?.server ? { id, owner } : null;
  if (!watch) return;
  void (async () => {
    for (let polls = 0; polls < ORGANIZE_SERVER_POLLS && organizeServerWatch === watch; polls++) {
      await organizePause(ORGANIZE_SERVER_POLL_MS);
      if (organizeServerWatch !== watch || owner !== organizeOwner()) break;
      if (organizeRunning(id) || typeof document !== 'undefined' && document.hidden) continue;
      let now;
      try { now = await apiNetwork(organizePath(id), { silent: true }); } catch { continue; }
      if (organizeServerWatch !== watch || owner !== organizeOwner()) break;
      if (now.state === 'done') { organizeServerWatch = null; organizeFinished(id, { auto: true }); return; }
      if (!organizeServed(id, now) || !now.server) break;
    }
    if (organizeServerWatch === watch) organizeServerWatch = null;
  })();
}
