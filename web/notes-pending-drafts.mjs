// 碎碎念页的「n 条待上传」：早就关掉的页面留在手机里、后台清理还没处理掉的备份。
// 打开碎碎念后约 1.5 秒在后台核对（不挡页面），网站上已有的删掉，没有的补传；剩下的收成一行，点开才展开。
import {apiNetwork} from './core/api.mjs';
import {icon} from './core/dom.mjs';
import {dailyNotesToday} from './core/daily-notes-state.mjs';
import {getOfflineRuntime} from './offline/runtime.mjs';
import {cleanRetainedDrafts, retryRetainedDraft} from './offline/draft-cleanup.mjs';

// 不支持页面锁的浏览器分不清别的标签页是不是还开着：半小时没动过的才算没人管。
const DRAFT_STALE_MS = 30 * 60 * 1000, DRAFT_AUTO_GAP_MS = 10 * 60 * 1000, DRAFT_READ_MS = 15000, DRAFT_WRITE_MS = 30000;
const pendingReasons = {
  offline: '网站暂时连不上，联网后会自动再传',
  changed: '网站上这条后来改过；↻ 另存成今天的一条',
  deleted: '网站上这条已删；↻ 另存成今天的一条',
  missing: '网站上找不到这条；↻ 另存成今天的一条',
  legacy: '旧格式记录；↻ 存成今天的一条',
  edited: '改过没发；↻ 用这版替换网站上那条',
  queued: '等离线同步传完',
  large: '超过 64KB，网站存不下',
  readonly: '要用所有者身份登录才能传'
};
let pendingDeps = null, pendingStatuses = new Map(), pendingChecked = '', pendingLastRun = {identity: '', at: 0};
let pendingRunning = null, pendingTimer = 0, pendingForceNext = false;
let pendingConfirmKey = '', pendingBusyKey = '', pendingMessage = '', pendingShown = [];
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
async function deadDraftRecords(offline) {
  await offline.flushDrafts?.();
  const [entries, legacy, live] = await Promise.all([offline.retainedDraftRecords('note_entry'), offline.retainedDraftRecords('legacy'),
    offline.liveDraftOwners?.() ?? {owners: new Set(), complete: false}]);
  const all = [...entries, ...legacy], now = Date.now();
  const dead = all.filter(record => !live.owners.has(record.draft_owner) && (live.complete || !(record.saved_at > now - DRAFT_STALE_MS)));
  const liveIds = new Set(all.filter(record => !dead.includes(record)).map(record => record.data?.id).filter(Boolean));
  return {dead, liveIds};
}
async function withinDraftTimeout(ms, work) {
  const stop = new AbortController(), clock = setTimeout(() => stop.abort(), ms);
  try { return await work(stop.signal); } finally { clearTimeout(clock); }
}
function pendingDraftIo(offline, active, liveIds, records, confirmed) {
  // 自己的一组请求：不亮页面顶上的进度条，换人时一起作废。
  const context = {id: 0, kind: 'background', controller: new AbortController(), pending: new Map(), silent: true};
  const headers = {'X-Note-Labels-Version': '3'}, options = {headers, suppressAuthRedirect: true, context};
  const read = path => withinDraftTimeout(DRAFT_READ_MS, signal => apiNetwork(path, {...options, signal}));
  return {records, confirmed, active, today: dailyNotesToday(),
    busy: id => liveIds.has(id) || Boolean(pendingDeps?.inUse(id)),
    readEntry: id => read('/note-entries/' + encodeURIComponent(id)),
    readDay: (category, date) => read('/note-entries?category=' + category + '&date=' + encodeURIComponent(date)),
    readLegacy: (category, date) => read('/daily-notes?date=' + encodeURIComponent(date) + (category === 'work' ? '&category=work' : '')),
    queueBusy: id => offline.noteQueueBusy ? offline.noteQueueBusy(id) : false,
    put: (id, body) => withinDraftTimeout(DRAFT_WRITE_MS,
      signal => apiNetwork('/note-entries/' + encodeURIComponent(id), {...options, method: 'PUT', body, signal})),
    drop: list => offline.dropDraftSnapshots(list)};
}
async function preparePendingRun(offline, identity) {
  const actor = await Promise.resolve().then(() => pendingDeps.actor()).catch(() => '');
  if (identity !== pendingDeps.identity()) return null;
  const {dead, liveIds} = await deadDraftRecords(offline);
  const confirmed = actor && offline.confirmedDraftKeys ? await offline.confirmedDraftKeys(dead, actor) : new Set();
  return {actor, dead, liveIds, confirmed};
}
export function runDraftCleanup(force = false) {
  const offline = getOfflineRuntime(), identity = pendingDeps?.identity();
  if (!offline?.state.scope || !identity || !offline.dropDraftSnapshots) return Promise.resolve();
  if (pendingRunning) return pendingRunning;
  if (!force && pendingLastRun.identity === identity && Date.now() - pendingLastRun.at < DRAFT_AUTO_GAP_MS) return paintPendingDrafts();
  pendingRunning = (async () => {
    const active = () => identity === pendingDeps.identity();
    try {
      const ready = await preparePendingRun(offline, identity);
      if (!ready || !active()) return;
      const {actor, dead, liveIds, confirmed} = ready;
      if (!dead.length) { pendingStatuses = new Map(); return; }
      if (!actor || offline.state.online === false) {
        pendingStatuses = new Map(dead.map(record => [record.key, {reason: 'offline'}])); return;
      }
      pendingLastRun = {identity, at: Date.now()};
      const result = await cleanRetainedDrafts(pendingDraftIo(offline, active, liveIds, dead, confirmed));
      if (!active()) return;
      pendingStatuses = result.statuses;
      if (result.uploaded.length) pendingDeps.uploaded(result.uploaded);
      if (result.more) scheduleDraftCleanup(60000, true);
    } catch { /* 读不到本机或网站：备份原样留着，下次再看 */ }
    finally {
      if (active()) pendingChecked = identity;
      pendingRunning = null;
      void paintPendingDrafts();
    }
  })();
  return pendingRunning;
}
// 同一条、同样的字的几份副本算一条；删和传都一起。
function pendingDisplayGroups(records) {
  const groups = new Map();
  for (const record of [...records].sort((a, b) => String(b.data?.date).localeCompare(String(a.data?.date)) || (b.saved_at || 0) - (a.saved_at || 0))) {
    const row = record.data;
    if (!row) continue;
    const key = JSON.stringify([row.kind, row.kind === 'legacy' ? row.category + ':' + row.date : row.id, row.draft]);
    if (!groups.has(key)) groups.set(key, {key, row, records: []});
    groups.get(key).records.push(record);
  }
  return [...groups.values()];
}
export const pendingDraftShown = id => pendingShown.some(group => group.row.id === id);
function pendingWhy(group) {
  if (pendingBusyKey === group.key) return '正在上传…';
  const status = group.records.map(record => pendingStatuses.get(record.key)).find(Boolean);
  return status ? pendingReasons[status.reason] || status.message || '没传上，可以再试一次' : '';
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
function pendingItemNode(group) {
  const {row} = group, item = document.createElement('li'), head = document.createElement('div'), when = document.createElement('span');
  const reason = document.createElement('span'), text = document.createElement('p'), actions = document.createElement('div');
  item.className = 'notes-pending-item'; item.dataset.pendingKey = group.key;
  head.className = 'notes-pending-head';
  when.textContent = (row.date?.slice(0, 4) === dailyNotesToday().slice(0, 4) ? row.date.slice(5) : row.date) + ' · ' + (row.category === 'work' ? '工作' : '生活');
  reason.className = 'notes-pending-why'; reason.textContent = pendingWhy(group);
  text.className = 'notes-pending-text'; text.textContent = row.draft;
  actions.className = 'notes-pending-actions';
  if (pendingStatuses.get(group.records[0].key)?.reason !== 'large') actions.append(pendingButton('data-pending-retry', '重新上传', 'refresh'));
  actions.append(pendingButton('data-pending-delete', '删除手机里这份', 'trash'));
  head.append(when, reason);
  item.append(head, text, actions);
  if (pendingConfirmKey === group.key) item.append(pendingConfirmRow());
  return item;
}
function pendingBox(root) {
  let box = root.querySelector('#notes-pending');
  if (box) return box;
  box = document.createElement('details'); box.id = 'notes-pending'; box.className = 'notes-drafts notes-pending';
  box.innerHTML = '<summary></summary><p class="notes-pending-status" role="status"></p><ul class="notes-pending-list"></ul>';
  box.addEventListener('click', event => void onPendingClick(event));
  const anchor = root.querySelector('#notes-drafts');
  if (anchor) anchor.after(box); else root.querySelector('#notes-today')?.prepend(box);
  return box;
}
export async function paintPendingDrafts() {
  const offline = getOfflineRuntime(), identity = pendingDeps?.identity();
  if (!offline?.state.scope || !identity || pendingChecked !== identity || !pendingDeps.root()) return;
  let dead;
  try { ({dead} = await deadDraftRecords(offline)); } catch { return; }
  const root = pendingDeps.root();
  if (!root || identity !== pendingDeps.identity()) return;
  pendingShown = pendingDisplayGroups(dead);
  if (!pendingShown.length) { root.querySelector('#notes-pending')?.remove(); pendingConfirmKey = ''; pendingMessage = ''; return; }
  const box = pendingBox(root);
  box.querySelector('summary').innerHTML = icon('cloud', 16) + '<span></span>';
  box.querySelector('summary span').textContent = pendingShown.length + ' 条待上传';
  box.querySelector('.notes-pending-status').textContent = pendingMessage;
  box.querySelector('.notes-pending-list').replaceChildren(...pendingShown.map(pendingItemNode));
}
async function retryPendingGroup(group) {
  const offline = getOfflineRuntime(), identity = pendingDeps.identity();
  const ready = await preparePendingRun(offline, identity);
  if (!ready || identity !== pendingDeps.identity()) return;
  if (!ready.actor) { pendingMessage = '没联网或身份还没核实，稍后再试。'; return; }
  // 只传还在手机里、没被别的页面接手的那几份。
  const keys = new Set(ready.dead.map(record => record.key)), records = group.records.filter(record => keys.has(record.key));
  if (!records.length) return;
  const active = () => identity === pendingDeps.identity();
  const result = await retryRetainedDraft(pendingDraftIo(offline, active, new Set(), records, ready.confirmed), records);
  if (!active()) return;
  for (const record of records) pendingStatuses.delete(record.key);
  for (const [key, status] of result.statuses) pendingStatuses.set(key, status);
  if (result.uploaded.length) pendingDeps.uploaded(result.uploaded);
  pendingMessage = records.some(record => result.statuses.has(record.key)) ? '' : '已传到网站。';
}
async function onPendingClick(event) {
  const target = event.target.closest?.('button'), item = target?.closest('[data-pending-key]');
  const group = item && pendingShown.find(each => each.key === item.dataset.pendingKey);
  if (!group || pendingBusyKey) return;
  const offline = getOfflineRuntime();
  if (target.hasAttribute('data-pending-delete')) { pendingConfirmKey = group.key; pendingMessage = ''; }
  else if (target.hasAttribute('data-pending-cancel')) pendingConfirmKey = '';
  else if (target.hasAttribute('data-pending-confirm')) {
    pendingConfirmKey = '';
    try {
      const dropped = await offline.dropDraftSnapshots(group.records);
      pendingMessage = dropped ? '已删除。' : '这份刚变过，没删，请再看一眼。';
      if (dropped) await pendingDeps.discarded?.(group.row);
    } catch { pendingMessage = '没删掉，请再试一次。'; }
  } else if (target.hasAttribute('data-pending-retry')) {
    pendingBusyKey = group.key; pendingMessage = ''; void paintPendingDrafts();
    try { await retryPendingGroup(group); } catch { pendingMessage = '没传上，请稍后再试。'; }
    finally { pendingBusyKey = ''; }
  } else return;
  await paintPendingDrafts();
  // 手机上确认那一行可能正好在底部录音条下面：挪到看得见的地方。
  if (pendingConfirmKey) pendingDeps.root()?.querySelector('#notes-pending .notes-retained-confirm')?.scrollIntoView?.({block: 'center', behavior: 'smooth'});
}
