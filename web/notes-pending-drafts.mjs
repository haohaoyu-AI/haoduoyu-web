// 碎碎念页的「n 条待上传」：早就关掉的页面留在手机里、后台清理没处理掉的备份。
// 打开碎碎念后约 1.5 秒在后台核对（不挡页面）：网站上字一模一样的删掉，从没存上过的新条补传；
// 其余收成一行，点开才逐条列出，由主人 ↻ 或删。规则见 offline/draft-cleanup.mjs。
import {apiNetwork} from './core/api.mjs';
import {icon} from './core/dom.mjs';
import {dailyNotesToday} from './core/daily-notes-state.mjs';
import {getOfflineRuntime} from './offline/runtime.mjs';
import {cleanRetainedDrafts, displayRetainedDrafts, retainedDraftVersions, retryRetainedDraft} from './offline/draft-cleanup.mjs';

// 不支持页面锁的浏览器分不清别的标签页是不是还开着：半小时没动过的才算没人管。
const DRAFT_STALE_MS = 30 * 60 * 1000, DRAFT_AUTO_GAP_MS = 10 * 60 * 1000, DRAFT_READ_MS = 15000, DRAFT_WRITE_MS = 30000;
const pendingReasons = {
  offline: '网站暂时连不上，联网后再看',
  later: '这次没传上，下次打开再试',
  new: '还没传上；↻ 存成今天的一条',
  edited: '改过没发；↻ 用这版替换网站上那条',
  changed: '网站上这条后来改过；↻ 另存成今天的一条',
  deleted: '网站上这条已删；↻ 另存成今天的一条',
  missing: '网站上找不到这条；↻ 另存成今天的一条',
  legacy: '旧格式记录；↻ 存成今天的一条',
  twoVersions: '点发送后又改过，两版都没存上；↻ 两版都另存成今天的',
  sent: '点发送时那版没存上；↻ 另存成今天的一条',
  labels: '字已在网站上，标签对不上；不需要就删掉',
  empty: '字是空的；不需要就删掉',
  queued: '等离线同步传完',
  inUse: '这条正在编辑，改完再看',
  large: '超过 64KB，网站存不下',
  readonly: '要用所有者身份登录才能传'
};
// 这几种原因下 ↻ 没有能做的（只能等，或由主人删）。
const pendingNoRetry = new Set(['labels', 'empty', 'queued', 'inUse', 'large']);
// pendingChecking：正在核对的身份（「待上传」先出来，写着「核对中」）；pendingChecked：核对完过一轮的身份。
let pendingDeps = null, pendingStatuses = new Map(), pendingChecked = '', pendingChecking = '', pendingLastRun = {identity: '', at: 0};
let pendingRunning = null, pendingTimer = 0, pendingForceNext = false;
let pendingConfirmKey = '', pendingBusyKey = '', pendingBusyText = '', pendingMessage = '', pendingShown = [];
// identity()：当前身份；actor()：联网核实过的身份指纹（核不了给空）；inUse(id)：这一页正在改这条；
// uploaded(list)：补传成功的条目（页面重读那一天）；discarded(row)：主人在这里删掉了一份；
// root()：碎碎念页面根节点（不在碎碎念页给空）。
export function configurePendingDrafts(value) {
  const first = !pendingDeps;
  pendingDeps = value;
  if (!first) return;
  window.addEventListener('online', () => scheduleDraftCleanup(3000, true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleDraftCleanup(2000); });
}
export function scheduleDraftCleanup(delay = 1500, force = false) {
  clearTimeout(pendingTimer); pendingForceNext ||= force;
  pendingTimer = setTimeout(() => { const forced = pendingForceNext; pendingForceNext = false; void runDraftCleanup(forced); }, delay);
}
// 同一条的备份：后台补传和主人手动删、重传一次只做一件，跨标签页也一样；不支持锁的浏览器只管这一页。
const pendingLockChains = new Map();
function pendingDraftLock(key, work) {
  const locks = globalThis.navigator?.locks;
  if (typeof locks?.request === 'function') return locks.request('haoduoyu-draft-fix:' + key, () => work());
  const turn = (pendingLockChains.get(key) || Promise.resolve()).then(() => work()), settled = turn.then(() => {}, () => {});
  pendingLockChains.set(key, settled);
  void settled.then(() => { if (pendingLockChains.get(key) === settled) pendingLockChains.delete(key); });
  return turn;
}
// 一次只让一个标签页跑后台清理：同样的字不会两个页面各传一份。
function pendingRunLock(work) {
  const locks = globalThis.navigator?.locks;
  return typeof locks?.request === 'function' ? locks.request('haoduoyu-draft-cleanup', () => work()) : work();
}
async function deadDraftRecords(offline) {
  await offline.flushDrafts?.();
  const [entries, legacy, live] = await Promise.all([offline.retainedDraftRecords('note_entry'), offline.retainedDraftRecords('legacy'),
    offline.liveDraftOwners?.() ?? {owners: new Set(), complete: false}]);
  const all = [...entries, ...legacy], now = Date.now();
  const dead = new Set(all.filter(record => !live.owners.has(record.draft_owner) && (live.complete || !(record.saved_at > now - DRAFT_STALE_MS))));
  const liveIds = new Set(all.filter(record => !dead.has(record)).map(record => record.data?.id).filter(Boolean));
  return {dead: [...dead], liveIds};
}
async function withinDraftTimeout(ms, work) {
  const stop = new AbortController(), clock = setTimeout(() => stop.abort(), ms);
  try { return await work(stop.signal); } finally { clearTimeout(clock); }
}
function pendingDraftIo(offline, active, liveIds, records) {
  // 自己的一组请求：不亮页面顶上的进度条，换人时一起作废。
  const context = {id: 0, kind: 'background', controller: new AbortController(), pending: new Map(), silent: true};
  const headers = {'X-Note-Labels-Version': '3'}, options = {headers, suppressAuthRedirect: true, context};
  const read = path => withinDraftTimeout(DRAFT_READ_MS, signal => apiNetwork(path, {...options, signal}));
  return {records, active, today: dailyNotesToday(), lock: pendingDraftLock,
    busy: id => liveIds.has(id) || Boolean(pendingDeps?.inUse(id)),
    readEntry: id => read('/note-entries/' + encodeURIComponent(id)),
    readDay: (category, date) => read('/note-entries?category=' + category + '&date=' + encodeURIComponent(date)),
    readLegacy: (category, date) => read('/daily-notes?date=' + encodeURIComponent(date) + (category === 'work' ? '&category=work' : '')),
    queueBusy: id => offline.noteQueueBusy ? offline.noteQueueBusy(id) : false,
    current: list => offline.draftSnapshotsUnchanged ? offline.draftSnapshotsUnchanged(list) : false,
    put: (id, body) => withinDraftTimeout(DRAFT_WRITE_MS,
      signal => apiNetwork('/note-entries/' + encodeURIComponent(id), {...options, method: 'PUT', body, signal})),
    drop: list => offline.dropDraftSnapshots(list)};
}
async function preparePendingRun(offline, identity) {
  const actor = await Promise.resolve().then(() => pendingDeps.actor()).catch(() => '');
  if (identity !== pendingDeps.identity()) return null;
  return {actor, ...await deadDraftRecords(offline)};
}
// 一轮把每一组看一遍就停，没处理掉的等下一次（打开碎碎念、联网、回到前台，自动的至少隔 10 分钟）。
export function runDraftCleanup(force = false) {
  const offline = getOfflineRuntime(), identity = pendingDeps?.identity();
  if (!offline?.state.scope || !identity || !offline.dropDraftSnapshots) return Promise.resolve();
  if (pendingRunning) return pendingRunning;
  if (!force && pendingLastRun.identity === identity && Date.now() - pendingLastRun.at < DRAFT_AUTO_GAP_MS) return paintPendingDrafts();
  pendingRunning = (async () => {
    const active = () => identity === pendingDeps.identity();
    pendingChecking = identity;
    void paintPendingDrafts();
    try {
      await pendingRunLock(async () => {
        const ready = await preparePendingRun(offline, identity);
        if (!ready || !active()) return;
        const {actor, dead, liveIds} = ready;
        if (!dead.length) { pendingStatuses = new Map(); return; }
        if (!actor || offline.state.online === false) {
          pendingStatuses = new Map(dead.map(record => [record.key, {reason: 'offline'}])); return;
        }
        pendingLastRun = {identity, at: Date.now()};
        const result = await cleanRetainedDrafts(pendingDraftIo(offline, active, liveIds, dead));
        if (!active()) return;
        pendingStatuses = result.statuses;
        if (result.uploaded.length) pendingDeps.uploaded(result.uploaded);
      });
    } catch { /* 读不到本机或网站：备份原样留着，下次再看 */ }
    finally {
      if (active()) pendingChecked = identity;
      pendingChecking = '';
      pendingRunning = null;
      void paintPendingDrafts();
    }
  })();
  return pendingRunning;
}
export const pendingDraftShown = id => pendingShown.some(group => group.row.id === id);
const pendingStatusOf = group => group.records.map(record => pendingStatuses.get(record.key)).find(Boolean);
function pendingWhy(group, status) {
  if (pendingBusyKey === group.key) return pendingBusyText;
  if (status) return pendingReasons[status.reason] || status.message || '没传上，可以再试一次';
  return pendingChecking && pendingChecking === pendingDeps?.identity() ? '核对中…' : '';
}
function pendingButton(attr, label, name) {
  const node = document.createElement('button');
  node.type = 'button'; node.className = 'icon-btn plain'; node.setAttribute(attr, '');
  node.setAttribute('aria-label', label); node.title = label; node.dataset.tip = label; node.innerHTML = icon(name, 18);
  node.disabled = Boolean(pendingBusyKey);
  return node;
}
function pendingConfirmRow() {
  const row = document.createElement('div'), text = document.createElement('span');
  row.className = 'notes-retained-confirm'; row.setAttribute('role', 'group');
  text.textContent = '删掉手机里这份？它还没传到网站上，删了就找不回。';
  row.setAttribute('aria-label', text.textContent);
  const accept = document.createElement('button'), cancel = document.createElement('button');
  accept.type = cancel.type = 'button'; accept.className = 'btn text notes-retained-danger'; cancel.className = 'btn text';
  accept.textContent = '删除'; cancel.textContent = '取消';
  accept.setAttribute('data-pending-confirm', ''); cancel.setAttribute('data-pending-cancel', '');
  row.append(text, accept, cancel);
  return row;
}
// 这一行要给主人看的字：还没存上的那几版。点发送后又改过的，发送时那版也列出来。
function pendingTexts(group, status) {
  const versions = retainedDraftVersions(group.row), open = status?.open;
  const shown = open ? versions.filter(version => open.includes(version.tag)) : versions;
  return (shown.length ? shown : [{tag: 'draft', text: group.row.draft || ''}]).map(version => {
    const node = document.createElement('p');
    node.className = 'notes-pending-text';
    node.textContent = (version.tag === 'sent' ? '点发送时：' : '') + (version.text || '（没有字）');
    return node;
  });
}
function pendingItemNode(group) {
  const {row} = group, status = pendingStatusOf(group), item = document.createElement('li'), head = document.createElement('div');
  const when = document.createElement('span'), reason = document.createElement('span'), actions = document.createElement('div');
  item.className = 'notes-pending-item'; item.dataset.pendingKey = group.key;
  head.className = 'notes-pending-head';
  when.textContent = (row.date?.slice(0, 4) === dailyNotesToday().slice(0, 4) ? row.date.slice(5) : row.date) + ' · ' + (row.category === 'work' ? '工作' : '生活');
  reason.className = 'notes-pending-why'; reason.textContent = pendingWhy(group, status);
  head.append(when, reason);
  item.append(head, ...pendingTexts(group, status));
  if (status?.reason === 'labels' || status?.reason === 'empty' && row.labels?.length) {
    const labels = document.createElement('p');
    labels.className = 'notes-pending-text';
    labels.textContent = row.labels?.length ? '手机里这份的标签：' + row.labels.join(' · ') : '手机里这份没有标签';
    item.append(labels);
  }
  actions.className = 'notes-pending-actions';
  if (!pendingNoRetry.has(status?.reason)) actions.append(pendingButton('data-pending-retry', '重新上传', 'refresh'));
  actions.append(pendingButton('data-pending-delete', '删除手机里这份', 'trash'));
  item.append(actions);
  if (pendingConfirmKey === group.key) item.append(pendingConfirmRow());
  return item;
}
// 平时只有一行计数；点开才逐条列出。
function paintPendingList(box) {
  box.querySelector('.notes-pending-list').replaceChildren(...(box.open ? pendingShown.map(pendingItemNode) : []));
}
function pendingBox(root) {
  let box = root.querySelector('#notes-pending');
  if (box) return box;
  box = document.createElement('details'); box.id = 'notes-pending'; box.className = 'notes-drafts notes-pending';
  box.innerHTML = '<summary></summary><p class="notes-pending-status" role="status"></p><ul class="notes-pending-list"></ul>';
  box.addEventListener('click', event => void onPendingClick(event));
  box.addEventListener('toggle', () => paintPendingList(box));
  const anchor = root.querySelector('#notes-drafts');
  if (anchor) anchor.after(box); else root.querySelector('#notes-today')?.prepend(box);
  return box;
}
export async function paintPendingDrafts() {
  const offline = getOfflineRuntime(), identity = pendingDeps?.identity();
  if (!offline?.state.scope || !identity || pendingChecked !== identity && pendingChecking !== identity || !pendingDeps.root()) return;
  let dead;
  try { ({dead} = await deadDraftRecords(offline)); } catch { return; }
  const root = pendingDeps.root();
  if (!root || identity !== pendingDeps.identity()) return;
  pendingShown = displayRetainedDrafts(dead);
  if (!pendingShown.length) { root.querySelector('#notes-pending')?.remove(); pendingConfirmKey = ''; pendingMessage = ''; return; }
  const box = pendingBox(root);
  box.querySelector('summary').innerHTML = icon('cloud', 16) + '<span></span>';
  box.querySelector('summary span').textContent = pendingShown.length + ' 条待上传' + (pendingChecking === identity ? ' · 核对中…' : '');
  box.querySelector('.notes-pending-status').textContent = pendingMessage;
  paintPendingList(box);
}
async function retryPendingGroup(group) {
  const offline = getOfflineRuntime(), identity = pendingDeps.identity();
  const ready = await preparePendingRun(offline, identity);
  if (!ready || identity !== pendingDeps.identity()) return;
  if (!ready.actor) { pendingMessage = '没联网或身份还没核实，稍后再试。'; return; }
  // 只动还在手机里、没被别的页面接手的那几份；传之前还会在锁里再看一眼它们没变。
  const keys = new Set(ready.dead.map(record => record.key)), records = group.records.filter(record => keys.has(record.key));
  if (!records.length) { pendingMessage = '这份刚变过，请再看一眼。'; return; }
  const active = () => identity === pendingDeps.identity(), expected = pendingStatusOf(group)?.reason || '';
  const result = await retryRetainedDraft(pendingDraftIo(offline, active, new Set(), ready.dead), records, expected);
  if (!active()) return;
  for (const record of records) pendingStatuses.delete(record.key);
  for (const [key, status] of result.statuses) pendingStatuses.set(key, status);
  if (result.uploaded.length) pendingDeps.uploaded(result.uploaded);
  if (records.some(record => result.statuses.has(record.key))) pendingMessage = result.changed ? '网站上的情况变了，请再看一眼。' : '没传上，原因见上。';
  else pendingMessage = !result.dropped ? '这份刚变过，请再看一眼。' : result.uploaded.length ? '已传到网站。' : '网站上已经有了，已清掉。';
}
async function deletePendingGroup(group) {
  const offline = getOfflineRuntime();
  // 后台正在传这一条时等它传完；传上去了就没得删，会说清楚。
  const dropped = await pendingDraftLock(group.lock, () => offline.dropDraftSnapshots(group.records));
  pendingMessage = dropped ? '已删除。' : '这份刚变过或已传到网站，没删，请再看一眼。';
  if (dropped) await pendingDeps.discarded?.(group.row);
}
async function onPendingClick(event) {
  const target = event.target.closest?.('button'), item = target?.closest('[data-pending-key]');
  const group = item && pendingShown.find(each => each.key === item.dataset.pendingKey);
  if (!group || pendingBusyKey) return;
  const work = target.hasAttribute('data-pending-confirm') ? ['正在删除…', deletePendingGroup, '没删掉，请再试一次。'] :
    target.hasAttribute('data-pending-retry') ? ['正在处理…', retryPendingGroup, '没传上，请稍后再试。'] : null;
  if (target.hasAttribute('data-pending-delete')) { pendingConfirmKey = group.key; pendingMessage = ''; }
  else if (target.hasAttribute('data-pending-cancel')) pendingConfirmKey = '';
  else if (work) {
    pendingConfirmKey = ''; pendingBusyKey = group.key; pendingBusyText = work[0]; pendingMessage = ''; void paintPendingDrafts();
    try { await work[1](group); } catch { pendingMessage = work[2]; }
    finally { pendingBusyKey = ''; }
  } else return;
  await paintPendingDrafts();
  // 手机上确认那一行可能正好在底部录音条下面：挪到看得见的地方。
  if (pendingConfirmKey) pendingDeps.root()?.querySelector('#notes-pending .notes-retained-confirm')?.scrollIntoView?.({block: 'center', behavior: 'smooth'});
}
