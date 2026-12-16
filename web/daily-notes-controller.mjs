import {createDiaryTitleController} from './diary-title-controller.mjs';
import {api, apiNetwork} from './core/api.mjs';
import {icon, setSortButton} from './core/dom.mjs';
import {notesOrderKey, savedOrder, saveOrder} from './core/sort-order.mjs';
import {labelMatches, paintPinShortcuts, pinButton, prunePins, readPins, togglePin} from './note-label-pins.mjs';
import {state, runtime} from './core/state.mjs';
import {dismissMicDenied, dismissVoiceSaved, recordingLibraryHooks} from './recording-hooks.mjs';
import {syncRecordBar} from './record-bar.mjs';
import {toast} from './ui/toast.mjs';
import {isMobileLayout, updateRoute} from './core/router.mjs';
import {renderShell} from './controller.mjs';
import {createDailyNotesStore, dailyNotesRouteDate, dailyNotesToday,
  setDailyNotesRouteDate, validDailyNotesDate, dailyNotesRouteCategory, setDailyNotesRouteCategory} from './core/daily-notes-state.mjs';
import {createNoteEntriesStore, validCustomNoteLabel} from './core/note-entries-state.mjs';
import {checkedNoteMonth, coalesceNoteMonthFlight, noteMonthWeeks, shiftNoteMonth, validNoteMonth} from './core/notes-month.mjs';
import {createNotesEditorView, noteDraftNeedsAttention} from './core/notes-editor-view.mjs';
import {paintNoteEntries, IDEA_LABEL} from './pages/daily-notes.mjs';
import {openNoteTodo} from './pages/ideas.mjs';
import {closePopover, popover} from './ui/popover.mjs';
import {paintBodySummary} from './body-summary-controller.mjs';
import {registerLongPress} from './notes-long-press.mjs';
import {cardLabels, historyModeFor, noteCardKind, paintNoteCards, rememberHistoryMode} from './notes-cards.mjs';
import {renderLogin} from './pages/login.mjs';
import {getOfflineRuntime, onOfflineRuntime} from './offline/runtime.mjs';
import {identityFingerprint} from './offline/cache.mjs';
import {answeredFromPhone, countPageRead, isPhoneAnswer} from './core/page-reads.mjs';
import {keepDayHead, keepLabelNames, keepNotesAnswer, savedDayHead, savedLabelNames, savedNotesOf, withKeptLabels} from './notes-phone-copy.mjs';
import {isLocalDocument} from './offline/document.mjs';
import {registerConflictDraftGuard, createNoteConflictDraftGuard} from './offline/conflict-draft-guards.mjs';
import {actOnNoteSuggestion, setNoteSuggestRepaint, suggestForNote} from './pages/note-suggest.mjs';
import {actOnLabelBackfill, findOldNotes, paintLabelBackfill, setLabelBackfillRepaint} from './pages/label-backfill.mjs';
import {createDraftRevisionTracker, unchangedEntrySinceSnapshot, uniqueRetainedDrafts, matchesDeletedEntry, createLegacyRecoveryGuard, 
  createEntryRecoveryGuard} 
  from './offline/retained-drafts.mjs';

let notesStore, entryStore, notesIdentity = '', notesEventsRegistered = false,
  notesConfirmDate = '', notesConfirmEntry = '', notesActiveCategory = '', notesRefreshPaused = false,
  notesDraftError = '', notesDraftRevision = 0;
let notesView = 'today', historyMonth = '', historyDate = '', historyDays = new Map(), historySequence = 0;
// 相邻月份的记录只给「按周」卡片数跨月的周和上周用，只读、按月缓存。
let historyNeighbors = new Map();
// 时间轴往下划时接着读的更早月份（新到旧）。month → days，按读到的顺序。
let historyOlder = new Map(), historyOlderState = {loading:'', empty:0, done:false, error:''}, historyOlderObserver = null;
let scoreByDate = new Map(), scoreRecord = {date:'', score:null, version:0, status:'', saveId:'', pending:null, canEdit:false};
let historyActiveLoad = null;
let notesSelectedLabel = '生活', notesLabels = [], notesArchivedLabels = [], notesLabelsVerified = false,
  notesLabelIntent = null, notesArchiveIntent = null, notesLabelBusy = false, notesLabelMessage = '', notesLabelSequence = 0;
const notesStores = new Map(), entryStores = new Map(), editorViews = createNotesEditorView();
const floatingNoteObservers = new Set();
let floatingNoteId = '', floatingNoteDate = '', floatingNoteCategory = 'life', floatingComposingId = '';
export function observeFloatingNotes(callback) {
  floatingNoteObservers.add(callback); return () => floatingNoteObservers.delete(callback);
}
export const notesIdentityNow = () => JSON.stringify([runtime.sessionEpoch, state.me?.id || '',
  state.me?.publicBusiness === true, getOfflineRuntime()?.state.scope || '']);
const notesVisible = () => state.page === 'notes' && notesIdentity === notesIdentityNow();
const diaryTitle = createDiaryTitleController({identity:notesIdentityNow,date:dailyNotesRouteDate,
  visible:()=>notesVisible()&&!notesRefreshPaused,isGuest:()=>!state.me,
  root:()=>document.querySelector('#diary-title-form'),onLogin:()=>renderLogin(),
  keep:(day,title)=>keepToday('title',day,title),afterPaint:()=>paintDayFold()});
const keepToday = (part, date, value) => {
  if (date === dailyNotesToday()) keepDayHead(getOfflineRuntime()?.state.scope, part, date, value);
};

const draftFields = ['id', 'date', 'draft', 'version', 'serverText', 'contentHash', 'label', 'labels', 'labelKnown', 'createdAt', 'updatedAt', 'dirty',
  'phase', 'pending', 'remote', 'deleted', 'localVersion', 'durableText', 'localBacked', 'localQueued', 'recoveredBaseline'];
const hydratedDrafts = new WeakMap();
const hydrationReady = new WeakSet();
// 旧草稿还没摆好时就动过手的那几条：先单独记进本机，关掉页面也不丢。
const touchedEarly = new WeakSet();
const entryIdentities = new WeakMap();
const entryDraftRevision = createDraftRevisionTracker();
const legacyRecoveryGuard = createLegacyRecoveryGuard();
const entryRecoveryGuard = createEntryRecoveryGuard(draftFields);
const sendFeedbackTimers = new WeakMap();
const voiceDrafts = new WeakMap();
const unarchivedVoiceEdits = new WeakSet();
function scheduleSendFeedback(entries, expected) {
  for (const item of entries.entries.values()) {
    if (!item.manualSubmitted || item.phase !== 'saved' || item.dirty || item.pending || sendFeedbackTimers.has(item)) continue;
    const attempt = item.manualSubmitted;
    const timer = setTimeout(() => {
      sendFeedbackTimers.delete(item);
      if (expected !== notesIdentityNow() || item.manualSubmitted !== attempt) return;
      item.manualSubmitted = null; paintDailyNotesPage();
    }, 2500);
    sendFeedbackTimers.set(item, timer);
  }
}
function captureNotesDrafts(legacy, entries, category, fresh = null) {
  const offline = getOfflineRuntime();
  if (!offline || entryIdentities.get(entries) !== notesIdentityNow()) return;
  // 找回来的旧草稿（recoveredBaseline）有自己的去处，没摆好之前不碰。
  const early = !fresh && !hydrationReady.has(entries), rows = [];
  for (const [kind, values] of [['legacy', legacy.pages.values()], ['note_entry', entries.entries.values()]]) for (const item of values) {
    if (fresh && item !== fresh) continue;
    if (early) {
      if (kind === 'legacy' || item.recoveredBaseline || !item.dirty && !item.pending && !touchedEarly.has(item)) continue;
      touchedEarly.add(item);
    }
    if (item.discarding || kind === 'legacy' && legacyRecoveryGuard.unchanged(item)) continue;
    // Keep the verified save and its sources intact. Later edits use this
    // window's other slot so a clean revert or confirmed delete can clear it.
    const following = kind === 'note_entry' && item.recoverySavedVersion > 0;
    if (kind === 'note_entry' && item.recoveredBaseline && !noteDraftNeedsAttention(item) &&
        (!following || !item.deleted && item.recoverySavedVersion !== item.version)) continue;
    const recoveryProof=kind === 'note_entry' ? entryRecoveryGuard.proof(item) : null;
    const source = kind === 'note_entry' && item.recoveredBaseline && !following && !recoveryProof && item.dirty &&
      (!item.pending || item.phase === 'unknown' && item.pending.kind === 'put') &&
      entryRecoveryGuard.source(item);
    rows.push({kind, category, following, ...Object.fromEntries(draftFields.filter(key => item[key] !== undefined).map(key => [key, item[key]])),
      ...(source ? {recoverySource:{actor:localDraftActor(offline), source}} : {}),
      ...(recoveryProof ? {recoveryProof} : {})});
  }
  return early && !rows.length ? undefined : offline.retainDrafts(rows);
}
async function hydrateNotesDrafts(legacy, entries, category) {
  const offline = getOfflineRuntime(), expected = entryIdentities.get(entries);
  const active = () => expected === notesIdentityNow();
  if (!offline || !active()) return;
  const seen = hydratedDrafts.get(entries) || new Set(); hydratedDrafts.set(entries, seen);
  const originals = new Map(entries.entries);
  const epochs = new Map([...entries.entries].map(([id, item]) => [id, item.writeEpoch]));
  const revisions = new Map([...entries.entries].map(([id, item]) => [id, entryDraftRevision(item)]));
  const entryDrafts = await visibleArchive();
  if (!active()) return;
  for (const {raw,record} of entryDrafts) {
    if (!raw || raw.kind !== 'note_entry' || raw.category !== category || seen.has(raw.id)) continue;
    const current = entries.entries.get(raw.id);
    if (current && originals.get(raw.id) !== current) continue;
    if (!unchangedEntrySinceSnapshot(epochs, raw.id, current, revisions.get(raw.id), current && entryDraftRevision(current))) continue;
    if (current && (current.pending || current.composing || current.dirty)) continue;
    const restored=entries.restoreDraft(raw);
    if(restored?.recoveredBaseline) entryRecoveryGuard.remember(restored,record);
    seen.add(raw.id);
  }
  const legacyDrafts = await offline.retainedDrafts('legacy');
  if (!active()) return;
  for (const raw of legacyDrafts) {
    if (!raw) continue;
    const key = 'legacy:' + raw.date;
    if (!raw || raw.category !== category || seen.has(key)) continue;
    const item = legacy.page(raw.date);
    Object.assign(item, {draft: raw.draft, dirty: true, canEdit: false, phase: raw.phase || 'error',
      pending: raw.pending || null, remote: raw.remote || null, error: '保留的原有草稿只读，可导出；不会自动上传。'});
    legacyRecoveryGuard.remember(item); seen.add(key);
  }
  hydrationReady.add(entries); await captureNotesDrafts(legacy, entries, category);
  await showRetainedArchive();
}
async function archivedDrafts() {
  const offline = getOfflineRuntime();
  return offline ? [...await offline.retainedDrafts('legacy'), ...await offline.retainedDrafts('note_entry')] : [];
}
let visibleArchiveFlight = null, visibleArchiveSequence = 0, visibleArchiveTimer;
function scheduleArchiveRefresh(expected, force = false) {
  if (!force && !document.querySelector('#notes-retained-archive')) return;
  clearTimeout(visibleArchiveTimer);
  visibleArchiveTimer = setTimeout(async () => {
    const revision = notesDraftRevision;
    try { await getOfflineRuntime()?.flushDrafts(); } catch { return; }
    if (expected !== notesIdentityNow()) return;
    if (revision !== notesDraftRevision) return scheduleArchiveRefresh(expected, true);
    await showRetainedArchive();
  }, 300);
}
// Offline reads can verify existing actor-bound stamps. Creating a new
// confirmation still requires a live identity check.
function localDraftActor(offline) {
  const {scope, verifiedScope, identity} = offline.state;
  if (!scope || verifiedScope && verifiedScope !== scope || !identity?.id || !state.me?.id) return '';
  const actor = identityFingerprint(identity);
  return actor === identityFingerprint(state.me) ? actor : '';
}
function verifiedDraftActor(offline) {
  return offline.state.verifiedScope ? localDraftActor(offline) : '';
}
// Reconnecting within the snapshot refresh interval can leave the scope
// unverified. Only the explicit send of a recovered entry needs this check.
async function recheckRecoveredScope(expected) {
  const offline = getOfflineRuntime();
  if (!offline?.state.scope || offline.state.verifiedScope || !offline.verifyDraftScope) return;
  await offline.verifyDraftScope();
  if (expected !== notesIdentityNow() || !verifiedDraftActor(offline)) throw new Error('请先核对当前身份。');
}
// Without live verification, keep the original recovery unless this or a newer
// version is already on screen. A cached entry alone never proves a PUT.
function coveredByLocalEntry({data:row, confirmed_put}) {
  const item = entryStores.get(row?.category)?.entry(row.id);
  if (!item || item.date !== row.date || item.localBacked || item.deleted) return false;
  const version = row.pending?.version + 1;
  return item.version > version || item.version === version && item.contentHash === confirmed_put?.hash;
}
async function visibleArchive() {
  const identity = notesIdentityNow(), revision = notesDraftRevision;
  if (visibleArchiveFlight?.identity === identity && visibleArchiveFlight.revision === revision) return visibleArchiveFlight.promise;
  const promise = (async () => {
    const offline = getOfflineRuntime();
    if (!offline) return [];
    const cached = !offline.state.verifiedScope && offline.state.online === false;
    const actor = cached ? localDraftActor(offline) : verifiedDraftActor(offline);
    const snapshots = await offline.retainedDraftRecords('note_entry', actor, cached ? coveredByLocalEntry : null);
    const controller = new AbortController(), tombstones = new Map();
    const active = () => !controller.signal.aborted && identity === notesIdentityNow();
    const ids = [...new Set(snapshots.map(row => row.data?.id).filter(id => /^[a-f0-9-]{36}$/i.test(id || '')))];
    let timer, next = 0;
    await Promise.race([
      Promise.all(Array.from({length: Math.min(6, ids.length)}, async () => {
        while (active() && next < ids.length) {
          const id = ids[next++];
          try { tombstones.set(id, await apiNetwork('/note-entries/' + encodeURIComponent(id),
            {headers: {'X-Note-Labels-Version': '3'}, suppressAuthRedirect: true, signal: controller.signal})); }
          catch { /* Unverified drafts remain recoverable. */ }
        }
      })),
      new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve(); }, 2000); })
    ]).finally(() => clearTimeout(timer));
    const rows = uniqueRetainedDrafts(snapshots.map(record => record.data).filter(row =>
      !row || !matchesDeletedEntry(row, tombstones.get(row.id))));
    return identity === notesIdentityNow() ? rows.map(raw => ({raw,record:snapshots.find(record => record.data === raw)})) : [];
  })();
  visibleArchiveFlight = {identity, revision, promise};
  try { return await promise; } finally { if (visibleArchiveFlight?.promise === promise) visibleArchiveFlight = null; }
}
// Each page load keeps its own copy of an unresolved draft, so identical text piles up across visits.
// The archive shows one row per text and deletes every copy of it. Confirmation stays in the page:
// some browsers silently refuse window.confirm, which made the old delete button do nothing.
let archiveConfirm = '', archiveMessage = '', archiveBusy = false;
const archiveGroupKey = ({draft_kind: kind, data}) => JSON.stringify([kind, data?.kind, data?.category, data?.date, data?.draft]);
function groupArchiveRecords(records) {
  const groups = new Map();
  for (const record of records) {
    const key = archiveGroupKey(record);
    if (!groups.has(key)) groups.set(key, {key, row: record.data, records: []});
    groups.get(key).records.push(record);
  }
  return [...groups.values()];
}
function archiveButton(text, onClick, className = 'btn text') {
  const button = document.createElement('button');
  button.type = 'button'; button.className = className; button.textContent = text; button.disabled = archiveBusy;
  button.addEventListener('click', onClick); return button;
}
function archiveConfirmRow(key, question, expected) {
  const row = document.createElement('div'), text = document.createElement('span');
  row.className = 'notes-retained-confirm'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', question);
  text.textContent = question;
  const accept = archiveButton('确认删除', () => void deleteArchiveRecords(key, expected), 'btn text notes-retained-danger');
  const cancel = archiveButton('取消', () => { archiveConfirm = ''; void showRetainedArchive(); });
  row.append(text, accept, cancel); return row;
}
function askArchiveDelete(key) { archiveConfirm = key; archiveMessage = ''; void showRetainedArchive(); }
// Opening the page restores every retained draft into its entry. That restored, untouched copy may be
// deleted; an entry the user has typed into since, or one with a live save, still owns its text.
function archiveRecordBusy(record) {
  const row = record.data;
  const item = row?.kind === 'note_entry' && entryStores.get(row.category)?.entry(row.id);
  if (!item) return false;
  if (item.composing || item.discarding || item.localQueued || item.pending && !item.pending.uncertain) return true;
  if (item.recoveredBaseline) return !entryRecoveryGuard.proof(item);
  return Boolean(item.pending || item.dirty && item.draft === row.draft);
}
async function restoreLegacyAfterDiscard(row, expected) {
  if (row?.kind !== 'legacy' || expected !== notesIdentityNow()) return;
  const remaining = await getOfflineRuntime().retainedDraftRecords('legacy');
  const item = notesStores.get(row.category)?.pages.get(row.date);
  const same = ({data}) => data?.category === row.category && data?.date === row.date && data?.draft === row.draft;
  if (expected === notesIdentityNow() && !remaining.some(same) && item && legacyRecoveryGuard.unchanged(item) &&
      item.draft === row.draft && !item.pending && !item.remote) {
    item.draft = item.serverText; item.dirty = false; item.error = ''; item.phase = item.version ? 'saved' : 'empty';
    legacyRecoveryGuard.forget(item); paintDailyNotesPage();
  }
}
async function deleteArchiveRecords(key, expected) {
  const offline = getOfflineRuntime();
  if (!offline || archiveBusy || expected !== notesIdentityNow()) return;
  archiveBusy = true; archiveConfirm = ''; archiveMessage = '正在删除…'; await showRetainedArchive();
  let removed = 0, editing = 0, failed = 0;
  try {
    const records = [...await offline.retainedDraftRecords('legacy'), ...await offline.retainedDraftRecords('note_entry')];
    for (const record of records.filter(record => key === 'all' || archiveGroupKey(record) === key)) {
      if (expected !== notesIdentityNow()) return;
      if (archiveRecordBusy(record)) { editing++; continue; }
      try {
        await offline.discardSelectedDraft(record); removed++;
        const row = record.data;
        if (row?.kind === 'note_entry') entryStores.get(row.category)?.dropRestoredDraft(row.id, row.draft);
        await restoreLegacyAfterDiscard(row, expected);
      }
      catch { failed++; }
    }
    archiveMessage = [`已删除 ${removed} 份。`, editing && `${editing} 份正在编辑或等待确认，已保留。`,
      failed && `${failed} 份刚刚发生变化，未删除，请再试一次。`].filter(Boolean).join('');
  } finally {
    archiveBusy = false;
    if (expected === notesIdentityNow()) { notesDraftRevision++; await showRetainedArchive(); }
  }
}
function archiveGroupSection(group, expected) {
  const {row, records} = group, section = document.createElement('section'), pre = document.createElement('pre');
  const copies = records.length > 1 ? `（相同内容 ${records.length} 份）` : '';
  const kind = row?.kind === 'legacy' ? '原有记录' : '条目', category = row?.category === 'work' ? '工作' : '生活';
  pre.textContent = row && `${kind} · ${category} · ${row.date}${copies}\n${row.draft}`;
  section.append(pre);
  const question = `永久删除这条草稿${records.length > 1 ? `的全部 ${records.length} 份本机副本` : ''}？删除后无法恢复。`;
  if (archiveConfirm === group.key) section.append(archiveConfirmRow(group.key, question, expected));
  else section.append(archiveButton(records.length > 1 ? `删除这条（${records.length} 份）` : '删除这份草稿', () => askArchiveDelete(group.key)));
  return section;
}
function archiveBox(root, expected) {
  let box = root.querySelector('#notes-retained-archive');
  if (box) return box;
  box = document.createElement('details'); box.id = 'notes-retained-archive'; box.className = 'notes-drafts';
  const summary = document.createElement('summary'); box.append(summary);
  const tools = document.createElement('div'); tools.className = 'notes-retained-tools'; box.append(tools);
  const status = document.createElement('p'); status.className = 'notes-retained-status'; status.setAttribute('role', 'status');
  box.append(status);
  const body = document.createElement('div'); body.className = 'notes-retained-texts'; box.append(body);
  box.addEventListener('toggle', async () => {
    if (!box.open || expected !== notesIdentityNow()) return;
    void showRetainedArchive();
  });
  root.querySelector('#notes-drafts').after(box);
  return box;
}
async function showRetainedArchive() {
  const expected = notesIdentityNow(), revision = notesDraftRevision, sequence = ++visibleArchiveSequence;
  const offline = getOfflineRuntime();
  const records = offline ? [...await offline.retainedDraftRecords('legacy'), ...await offline.retainedDraftRecords('note_entry')] : [];
  const root = document.querySelector('#daily-notes');
  if (!root || !notesVisible() || expected !== notesIdentityNow() || sequence !== visibleArchiveSequence) return;
  if (revision !== notesDraftRevision) return scheduleArchiveRefresh(expected, true);
  // With nothing left the whole box disappears, which is itself the confirmation.
  if (!records.length) { root.querySelector('#notes-retained-archive')?.remove(); archiveConfirm = ''; archiveMessage = ''; return; }
  const box = archiveBox(root, expected), groups = groupArchiveRecords(records);
  const total = records.length > groups.length ? `，共 ${records.length} 份` : '';
  box.querySelector('summary').textContent = `本机保留草稿（${groups.length} 条${total}）`;
  box.querySelector('.notes-retained-status').textContent = archiveMessage;
  box.querySelector('.notes-retained-tools').replaceChildren(
    archiveButton('导出本机保留草稿', () => void exportDraftArchive()),
    ...archiveConfirm === 'all' ? [archiveConfirmRow('all', `永久删除全部 ${records.length} 份本机保留草稿？删除后无法恢复。`, expected)]
      : [archiveButton(`全部删除（${records.length} 份）`, () => askArchiveDelete('all'))]);
  if (box.open) box.querySelector('.notes-retained-texts').replaceChildren(...groups.map(group => archiveGroupSection(group, expected)));
}
async function exportDraftArchive() {
  const expected = notesIdentityNow(), rows = await archivedDrafts();
  if (expected !== notesIdentityNow()) return;
  const text = JSON.stringify({format: 'haoduoyu-retained-drafts-v1', drafts: rows}, null, 2);
  const url = URL.createObjectURL(new Blob([text], {type: 'application/json;charset=utf-8'}));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = '好多鱼本机保留草稿.json'; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportLegacyDraft(item, category) {
  const text = ['好多鱼原有记录草稿（只读保留）', '分类：' + (category === 'work' ? '工作' : '生活'), '日期：' + item.date,
    '状态：' + item.phase, '原保存标识：' + (item.pending?.saveId || '无'), '', '当前草稿：', item.draft,
    ...(item.pending?.text !== undefined ? ['', '原未确认提交：', item.pending.text] : [])].join('\n');
  const url = URL.createObjectURL(new Blob([text], {type: 'text/plain;charset=utf-8'}));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = '原有碎碎念草稿-' + category + '-' + item.date + '.txt';
  anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// 写之前先读一次列表，是为了确认服务器认多标签（不认的话标签会被悄悄丢掉）。语音保存刚读过当天列表时不必再读：
// recentV3 为真、并且这条通道 30 秒内刚从网络上拿到过多标签的答复，就直接写。别的写入照旧每次先读。
const NOTE_V3_TRUST_MS = 30000;
const olderThan = (value, known) => {
  const rows = new Map((value.entries || [value]).map(row => [row.id, row.version]));
  return (known?.entries || [known]).some(row => row && !(rows.get(row.id) >= row.version));
};
export function dailyNotesTransport(category, expected, active) {
  let v3At = 0;
  const request = async (path, options) => { active(); const value = await api(path, options); active(); return value; };
  const noteRequest = async (path, {recentV3 = false, waiting = null, ...options} = {}) => {
    active();
    if (options.method && options.method !== 'GET' && !(recentV3 && Date.now() - v3At < NOTE_V3_TRUST_MS)) {
      const date = options.body?.date || dailyNotesRouteDate();
      await noteRequest('/note-entries?category=' + category + '&date=' + encodeURIComponent(date), {signal: waiting?.signal});
      active();
    }
    waiting?.leave(); // 从这里起真的发出去了
    const value = await apiNetwork(path, {...options, headers: {...options.headers, 'X-Note-Labels-Version':'3'}}); active();
    if (value?.labels_version !== 3) throw Object.assign(new Error('服务器尚不支持多标签，草稿已保留。'),
      {code:'NOTE_LABELS_VERSION', localNotSaved:!options.method || options.method === 'GET'});
    v3At = Date.now();
    return value; };
  const noteRead = async path => {
    // 两样一起问，不一个等一个。
    const stop = new AbortController(), complete = noteRequest(path, {signal: stop.signal}); complete.catch(() => {});
    const cached = await request(path, {headers: {'X-Note-Labels-Version':'1'}});
    if (isPhoneAnswer(cached)) stop.abort();
    if (isLocalDocument(cached) || cached?.entries?.some(isLocalDocument)) return cached;
    const offline = getOfflineRuntime()?.state, date = new URLSearchParams(path.split('?')[1]).get('date');
    const fromPhone = () => date && Array.isArray(cached?.entries) ? withKeptLabels(offline?.scope, category, date, cached) : cached;
    // 上面这次就没连上、拿的是手机里的：不再等第二遍。
    if (isPhoneAnswer(cached)) return fromPhone();
    try {
      let value = await complete;
      // 两份几乎同时出门，完整那份偶尔会早一步、漏掉刚传上去的：补问一次。
      if (olderThan(value, cached)) value = await noteRequest(path);
      if (date && date === dailyNotesToday()) keepNotesAnswer(offline?.scope, category, date, value);
      return value;
    }
    catch (error) { if (error.code === 'NETWORK_UNAVAILABLE') return answeredFromPhone(fromPhone()); throw error; }
  };
  const noteWrite = async (path, options) => {
    try { return await noteRequest(path, options); }
    catch (error) {
      if (error.code !== 'NETWORK_UNAVAILABLE') throw error;
      const body = options.body || {}, labels = body.labels;
      if (labels)
        throw Object.assign(new Error('多标签修改需要联网，草稿已保留。'), {code:'OFFLINE_MULTI_LABEL', localNotSaved:true});
      const {labels: ignored, ...legacyBody} = body, {waiting, ...rest} = options;
      waiting?.leave();
      return request(path, {...rest, offlineUnknown:true, body:legacyBody, headers:{'X-Note-Labels-Version':'1'}});
    }
  };
  return {request, noteRequest, noteRead: path => countPageRead(() => noteRead(path)), noteWrite};
}
function publishNotesChange(expected, category, stores) {
  if (expected !== notesIdentityNow()) return;
  const {legacy, entries} = stores;
  for (const item of entries.entries.values()) entryDraftRevision(item);
  scheduleSendFeedback(entries, expected);
  const revision = ++notesDraftRevision, saved = captureNotesDrafts(legacy, entries, category);
  if (!getOfflineRuntime()?.state.scope && [...entries.entries.values()].some(item => item.dirty)) {
    notesDraftError = '本机草稿保存不可用，请保持页面打开或发送后再离开。';
  }
  if (saved) void saved.then(() => {
    if (expected !== notesIdentityNow() || revision !== notesDraftRevision || !notesDraftError || !getOfflineRuntime()?.state.scope) return;
    notesDraftError = ''; paintDailyNotesPage();
  }).catch(() => {
    if (expected !== notesIdentityNow() || revision !== notesDraftRevision) return;
    notesDraftError = '草稿未能保存在本机，请保持页面打开并检查存储空间。'; paintDailyNotesPage();
  });
  paintDailyNotesPage();
  scheduleArchiveRefresh(expected);
  return saved;
}
function advanceConfirmedDraft(item, proof, advanced) {
  if (!proof.recoveryVerified || !advanced) return;
  // Pending reconciliation stores newer text in the primary draft. Keep
  // editing that draft until its text is saved. A previous confirmation
  // must stay separate even when a later response is lost.
  if (proof.operation.uncertain && item.dirty && !item.recoverySavedVersion) return;
  item.recoverySavedVersion = proof.value.version;
}
function openCategoryNotes(category, expected) {
  const stores = {};
  const active = () => {
    if (notesIdentityNow() !== expected) {
      stores.legacy.dispose(); stores.entries.dispose(); throw new DOMException('请求已取消', 'AbortError');
    }
  };
  const {request, noteRequest, noteRead, noteWrite} = dailyNotesTransport(category, expected, active);
  const suffix = separator => category === 'work' ? separator + 'category=work' : '';
  const changed = () => publishNotesChange(expected, category, stores);
  const readOnly = async () => { throw Object.assign(new Error('原有逐日记录只读，草稿可导出。'), {code: 'LEGACY_READ_ONLY'}); };
  const legacy = createDailyNotesStore({delay: 400,
    load: async date => ({...await request('/daily-notes?date=' + encodeURIComponent(date) + suffix('&')), can_edit: false}),
    put: readOnly, restore: readOnly, remove: readOnly,
    onChange: changed, onSaved: changed
  });
  stores.legacy = legacy;
  const entries = createNoteEntriesStore({category, manualSave: true, multiLabels: true,
    load: date => noteRead('/note-entries?category=' + category + '&date=' + encodeURIComponent(date)),
    loadVerified: async date => {
      await recheckRecoveredScope(expected);
      return noteRequest('/note-entries?category=' + category + '&date=' + encodeURIComponent(date));
    },
    loadEntry: id => noteRead('/note-entries/' + encodeURIComponent(id)),
    loadOperation: id => noteRequest('/note-entries/operations/' + encodeURIComponent(id)),
    put: (id, body, options) => {
      // Losing a v3 PUT response must keep the original save_id for receipt verification.
      const voice = voiceDrafts.has(entries.entry(id)), write = voice ? noteRequest : noteWrite;
      return write('/note-entries/' + encodeURIComponent(id), {...options, method: 'PUT', body, ...(voice ? {recentV3: true} : {})});
    },
    remove: (id, body, options) => noteWrite('/note-entries/' + encodeURIComponent(id), {...options, method: 'DELETE', body}),
    restore: (id, body, options) => noteRequest('/note-entries/' + encodeURIComponent(id) + '/restore', {...options, method: 'POST', body}),
    prepareDelete: async item => {
      const offline = getOfflineRuntime();
      if (!offline?.state.scope || expected !== notesIdentityNow() || !hydrationReady.has(entries)) return null;
      await offline.flushDrafts();
      if (expected !== notesIdentityNow()) throw new Error('身份已变化');
      const row = {kind:'note_entry', category, ...Object.fromEntries(
        draftFields.filter(key => item[key] !== undefined).map(key => [key, structuredClone(item[key])]))};
      return {row, snapshots:await offline.retainedDraftRecords('note_entry')};
    },
    finishDelete: async ({row, snapshots}, result) => {
      const offline = getOfflineRuntime();
      if (offline && expected === notesIdentityNow()) {
        await offline.flushDrafts();
        await offline.purgeUserDeletedNoteDrafts(row, snapshots, result, () => expected === notesIdentityNow());
        scheduleArchiveRefresh(expected, true);
      }
    },
    discardUnsent: async item => {
      const offline = getOfflineRuntime();
      if (!offline?.state.scope || expected !== notesIdentityNow() || !hydrationReady.has(entries))
        throw new Error('本机草稿暂不可用');
      await offline.flushDrafts();
      if (expected !== notesIdentityNow()) throw new Error('身份已变化');
      await offline.discardUnsentNoteDraft({kind:'note_entry', category, ...Object.fromEntries(
        draftFields.filter(key => item[key] !== undefined).map(key => [key, item[key]]))});
      await recordingLibraryHooks().releaseVoice(item.id, null);
    },
    onChange: changed, onSaved: (date, confirmed, proof) => {
      if (expected !== notesIdentityNow()) return;
      if (confirmed && proof?.operation.kind === 'put' && (confirmed.recoveredBaseline || proof.value.version > 1)) {
        const offline = getOfflineRuntime(), actor = offline && verifiedDraftActor(offline);
        const source = entryRecoveryGuard.source(confirmed);
        const advanced = confirmed.recoveredBaseline?.version === proof.value.version &&
          confirmed.recoveredBaseline.contentHash === proof.value.content_hash;
        const cacheOnly = !confirmed.recoveredBaseline;
        if (actor && (cacheOnly || proof.operation.uncertain || source && advanced)) {
          advanceConfirmedDraft(confirmed, proof, advanced);
          void offline.confirmRecoveredPut({...proof, source, cacheOnly}, actor,
            () => expected === notesIdentityNow() && actor === verifiedDraftActor(offline)).catch(() => {});
        }
      }
      if (confirmed) confirmVoiceNote(confirmed, proof.operation);
      changed(); scheduleArchiveRefresh(expected, true);
    }
  });
  stores.entries = entries;
  return stores;
}
// 还是同一个人，只是这会儿才知道本机数据归哪一份：正看着的标签页、选好的月份和标签都不动。
const onlyScopeArrived = (before, next) => {
  const [a, b] = [before, next].map(value => value ? JSON.parse(value) : []);
  return a.length > 0 && a[3] === '' && a.slice(0, 3).join() === b.slice(0, 3).join();
};
function ensureDailyNotesStore(category = dailyNotesRouteCategory(), select = true) {
  const next = notesIdentityNow();
  if (notesIdentity !== next) {
    const same = onlyScopeArrived(notesIdentity, next);
    for (const store of [...notesStores.values(), ...entryStores.values()]) store.dispose();
    notesStores.clear(); entryStores.clear(); editorViews.clear(); notesIdentity = next;
    notesConfirmDate = ''; notesConfirmEntry = ''; notesRefreshPaused = false; notesDraftError = ''; notesDraftRevision++;
    if (!same) { notesView = 'today'; historyMonth = ''; historyDate = ''; notesSelectedLabel = '生活'; }
    historyDays = new Map(); historySequence++; historyActiveLoad = null;
    historyNeighbors = new Map();
    notesLabels = []; notesArchivedLabels = []; notesLabelsVerified = false;
    notesLabelIntent = null; notesArchiveIntent = null; notesLabelBusy = false; notesLabelMessage = ''; notesLabelSequence++;
    notesActiveCategory = ''; floatingNoteId = ''; floatingNoteDate = ''; floatingNoteCategory = 'life'; floatingComposingId = '';
  }
  if (select && notesActiveCategory !== category) {
    if (category === 'work') notesSelectedLabel = '工作';
    else if (notesSelectedLabel === '工作') notesSelectedLabel = '生活';
    notesActiveCategory = category; notesConfirmDate = ''; notesConfirmEntry = '';
  }
  if (!notesStores.has(category)) {
    const {legacy, entries} = openCategoryNotes(category, next);
    entryIdentities.set(entries, next);
    notesStores.set(category, legacy); entryStores.set(category, entries);
  }
  if (select) { notesStore = notesStores.get(category); entryStore = entryStores.get(category); }
  return notesStores.get(category);
}
// 先把手机里存的这一天摆出来，网站的先到就不摆。标签名也先按上次的列着，核实前照旧不能改。
async function showSavedNotes(date, expected) {
  const scope = getOfflineRuntime()?.state.scope, current = () => expected === notesIdentityNow();
  if (!scope || !current() || entryStores.get('life')?.page(date).loaded) return;
  ensureDailyNotesStore();
  const categories = ['life', 'work'];
  for (const category of categories) ensureDailyNotesStore(category, false);
  const [names, score, title, ...found] = await Promise.all([savedLabelNames(scope), savedDayHead(scope, 'score', date),
    savedDayHead(scope, 'title', date), ...categories.map(category => savedNotesOf(scope, category, date))]);
  if (!current()) return;
  if (names && !notesLabelsVerified && !notesLabels.length) { notesLabels = names.names; notesArchivedLabels = names.archived; }
  categories.forEach((category, index) => {
    const {legacy, list} = found[index];
    // 存的东西读不通就当没有，等网站的。
    try { if (legacy) notesStores.get(category).showSaved(date, legacy); } catch {}
    try { if (list) entryStores.get(category).showSaved(date, list); } catch {}
  });
  if (date !== dailyNotesRouteDate()) return;
  diaryTitle.showSaved(date, title);
  if (Number.isInteger(score) && scoreRecord.date !== date) {
    scoreRecord = {date, score, version:0, status:'', saveId:'', pending:null, canEdit:false}; paintDailyScore();
  }
}
async function readMixedNotes(date) {
  const expected = notesIdentityNow();
  ensureDailyNotesStore();
  for (const category of ['life', 'work']) ensureDailyNotesStore(category, false);
  const pairs = ['life', 'work'].map(category => ({category, legacy: notesStores.get(category), entries: entryStores.get(category)}));
  // 打分和小标题自己画自己的，没回应时别拖住草稿恢复。
  const head = Promise.all([readDailyScore(date, expected), diaryTitle.load(date)]); head.catch(() => {});
  await Promise.all(pairs.flatMap(({legacy, entries}) => [legacy.read(date), entries.read(date)]));
  if (expected !== notesIdentityNow()) return;
  await Promise.all(pairs.map(({category, legacy, entries}) => hydrateNotesDrafts(legacy, entries, category)));
  if (expected === notesIdentityNow() && date === dailyNotesRouteDate()) paintDailyNotesPage();
  await head;
}
function retainedDrafts() {
  const result = [];
  for (const [category, store] of notesStores) for (const item of store.pages.values()) {
    if (item.dirty || item.pending || ['unknown', 'conflict', 'oversize', 'error'].includes(item.phase)) result.push({category, ...item});
  }
  for (const [category, store] of entryStores) for (const item of store.entries.values()) {
    if (item.dirty || item.pending || ['unknown', 'conflict', 'oversize', 'error'].includes(item.phase)) result.push({category, ...item});
  }
  return result;
}
// Keep the last message intact while avoiding doubled sentence punctuation
// where multiple independent read-only warnings are joined.
export function joinNotesErrors(values) {
  const messages = values.filter(Boolean).map(String);
  return messages.map((message, index) => index < messages.length - 1 ? message.replace(/[。；]+$/u, '') : message).join('；');
}
function paintNotesLibrary(root) {
  recordingLibraryHooks().ensureTab(root);
  if (!root?.querySelector('#notes-today')) return;
  const libraryOn = notesView === 'recordings';
  root.querySelector('#notes-today').hidden = notesView !== 'today';
  root.querySelector('#notes-history').hidden = notesView !== 'history';
  root.querySelector('#notes-labels').hidden = notesView !== 'labels';
  const library = root.querySelector('#notes-recordings');
  if (library) library.hidden = !libraryOn;
  // 「管理标签」是时间轴里点进去的，所以这时亮着的还是「时间轴」。
  const pressed = notesView === 'labels' ? 'history' : notesView;
  for (const button of root.querySelectorAll('[data-notes-view]'))
    button.setAttribute('aria-pressed', String(button.dataset.notesView === pressed));
  if (libraryOn) recordingLibraryHooks().render(root);
  else recordingLibraryHooks().clearHeader();
}
export function paintDailyNotesPage() {
  for (const callback of floatingNoteObservers) callback();
  const earlyRoot = document.querySelector('#daily-notes');
  if (notesView === 'recordings' && !state.recordingLibrary) notesView = 'today';
  recordingLibraryHooks().ensureTab(earlyRoot);
  paintDailyScore(); diaryTitle.paint(); paintDayFold();
  if (!notesVisible() || notesRefreshPaused) return;
  const root = document.querySelector('#daily-notes');
  if (!root || !notesStore || !entryStore) return;
  paintNotesLibrary(root);
  paintPinShortcuts(root.querySelector('#notes-pin-shortcuts'), notesView === 'history' ? root.querySelector('#notes-history-label').value : '');
  const date = dailyNotesRouteDate(), category = dailyNotesRouteCategory(), legacy = notesStore.page(date), current = entryStore.page(date);
  root.querySelector('#notes-label-status').textContent = notesLabelMessage;
  const archivedNames = new Set(notesArchivedLabels.map(row => row.name));
  const activeLabels = [...new Set(['生活', '工作', ...notesLabels])].filter(name => !archivedNames.has(name));
  if (notesLabelsVerified) prunePins(new Set(activeLabels));
  const paintLabels = (selector, names, action, buttonText) => {
    const list = root.querySelector(selector);
    list.replaceChildren(...names.map(name => {
      const item = document.createElement('li'), text = document.createElement('span'), button = document.createElement('button');
      text.textContent = name; button.type = 'button'; button.className = 'icon-btn plain notes-label-delete';
      button.dataset.notesAction = action; button.dataset.labelName = name; button.innerHTML = icon('trash', 20);
      button.setAttribute('aria-label', buttonText + '标签 ' + name); button.title = button.dataset.tip = buttonText;
      button.disabled = notesLabelBusy || !notesLabelsVerified;
      item.append(text);
      // 找旧的: AI looks for older 碎碎念 that should carry this label (built-in 生活/工作 are categories, not labels).
      if (name !== '生活' && name !== '工作') {
        const find = document.createElement('button');
        find.type = 'button'; find.className = 'btn text notes-label-find'; find.dataset.notesAction = 'find-label';
        find.dataset.labelName = name; find.textContent = '找旧的'; find.setAttribute('aria-label', '让 AI 找以前该贴「' + name + '」的碎碎念');
        find.disabled = !notesLabelsVerified; item.append(find);
      }
      item.append(pinButton(name), button); return item;
    }));
  };
  paintLabels('#notes-label-list', activeLabels, 'delete-label', '删除');
  paintLabelBackfill(root);
  root.querySelector('[data-notes-action="create-label"]').disabled = notesLabelBusy || !notesLabelsVerified;
  const otherCategory = category === 'life' ? 'work' : 'life';
  const otherStore = entryStores.get(otherCategory), otherLegacy = notesStores.get(otherCategory)?.page(date);
  const otherPage = otherStore?.page(date);
  const mixedStore = {entry: id => entryStore.entry(id) || otherStore?.entry(id)};
  const mixed = {...current, ids: [...current.ids, ...(otherPage?.ids || [])],
    error: joinNotesErrors([current.error, otherPage?.error && (otherCategory === 'work' ? '工作：' : '生活：') + otherPage.error,
      legacy.error && (category === 'work' ? '工作原记录：' : '生活原记录：') + legacy.error,
      otherLegacy?.error && (otherCategory === 'work' ? '工作原记录：' : '生活原记录：') + otherLegacy.error]),
    loading: current.loading || Boolean(otherPage?.loading) || legacy.loading || Boolean(otherLegacy?.loading),
    allLoaded: current.loaded && Boolean(otherPage?.loaded) && legacy.loaded && Boolean(otherLegacy?.loaded) &&
      !current.error && !otherPage?.error && !legacy.error && !otherLegacy?.error};
  mixed.ids.sort((a, b) => {
    const first = mixedStore.entry(a), second = mixedStore.entry(b);
    return String(first?.createdAt || first?.localCreatedAt || '').localeCompare(String(second?.createdAt || second?.localCreatedAt || '')) || 
      a.localeCompare(b);
  });
  const host = root.querySelector('#notes-composer'), view = editorViews.page(category, date), active = view.active;
  const field = active === 'legacy' ? root.querySelector('#notes-editor') : host.querySelector('[data-note-entry-editor="' + active + '"]');
  const selected = editorViews.sync(category, date, mixed.ids.map(id => mixedStore.entry(id)).filter(Boolean), legacy,
    {focused: host.contains(document.activeElement), composing: field?.dataset.composing === 'true'});
  paintNoteEntries(root, mixedStore, mixed, legacy,
    {drafts: retainedDrafts(), confirmId: notesConfirmEntry, active: selected.active, otherLegacy, otherCategory, labels: activeLabels, labelsVerified: 
      notesLabelsVerified});
  // 底部那一条：能写才有；编辑框开着（在写、在改）就收起。换日期时这一页还没读回来，先保持原样，免得闪一下。
  syncRecordBar({canEdit: current.loaded ? Boolean(current.canEdit) : undefined,
    editing: notesView === 'today' && !root.querySelector('#notes-composer').hidden});
  if (notesDraftError) {
    const message = root.querySelector('#notes-entry-message');
    message.textContent = notesDraftError; message.hidden = false;
  }
  if (mixed.ids.some(id => mixedStore.entry(id)?.category === 'life' && !mixedStore.entry(id)?.labelKnown)) {
    const message = root.querySelector('#notes-entry-message');
    if (message.hidden) { message.textContent = '部分记录标签尚未核实，请联网读取后查看。'; message.hidden = false; }
  }
  root.querySelector('#notes-delete-confirm').hidden = true;
}
async function readNoteLabels({afterWrite = false} = {}) {
  if (notesLabelBusy && !afterWrite) return false;
  const expected = notesIdentityNow(), sequence = ++notesLabelSequence;
  try {
    const data = await apiNetwork('/note-entries/labels', {headers:{'X-Note-Labels-Version':'3', 'X-Note-Labels-Archive':'1'}});
    if (expected !== notesIdentityNow() || sequence !== notesLabelSequence) return;
    if (data?.labels_version !== 3 || !Array.isArray(data?.labels) || !Array.isArray(data?.archived_labels) ||
        data.labels.some(row => !validCustomNoteLabel(row?.name)) ||
        data.archived_labels.some(row => typeof row?.name !== 'string' ||
          !(row.name === '生活' || row.name === '工作' || validCustomNoteLabel(row.name)) ||
          typeof row.archived_at !== 'string' || !Number.isFinite(Date.parse(row.archived_at))))
      throw new Error('服务器未提供可核实的归档状态。');
    notesLabels = [...new Set(data.labels.map(row => row.name))];
    notesArchivedLabels = [...new Map(data.archived_labels.map(row => [row.name, row])).values()];
    notesLabelsVerified = true; notesLabelMessage = '';
    keepLabelNames(getOfflineRuntime()?.state.scope, notesLabels, notesArchivedLabels);
    paintDailyNotesPage(); return true;
  } catch (error) {
    if (expected !== notesIdentityNow() || sequence !== notesLabelSequence) return;
    notesLabelsVerified = false;
    notesLabelMessage = '标签状态读取失败，请联网后重新打开标签管理：' + (error.message || '请稍后重试。');
  }
  paintDailyNotesPage(); return false;
}
function confirmLabelDeletion(name) {
  if (!name || notesLabelBusy || !notesLabelsVerified) return false;
  const builtin = name === '生活' || name === '工作';
  const consequence = builtin
    ? '此标签将从可选列表隐藏，历史记录和标签关联会保留。'
    : '此标签及已有记录中的标签关联将被永久删除，正文保留。此操作无法撤销。';
  return window.confirm('确定删除标签“' + name + '”吗？\n\n' + consequence);
}
async function deleteNoteLabel(name) {
  if (notesLabelBusy || !notesLabelsVerified) return;
  if (!notesArchiveIntent || notesArchiveIntent.name !== name || notesArchiveIntent.action !== 'delete')
    notesArchiveIntent = {name, action:'delete', save_id:crypto.randomUUID()};
  const expected = notesIdentityNow(), intent = notesArchiveIntent, date = dailyNotesRouteDate();
  ++notesLabelSequence; notesLabelBusy = true; notesLabelMessage = ''; paintDailyNotesPage();
  try {
    const saved = await apiNetwork('/note-entries/labels', {method:'POST', body:intent,
      headers:{'X-Note-Labels-Version':'3', 'X-Note-Labels-Archive':'1'}});
    if (expected !== notesIdentityNow()) return;
    if (saved?.labels_version !== 3 || saved.name !== name || saved.deleted !== true ||
        !['deleted','builtin-hidden'].includes(saved.mode)) throw new Error('服务器返回的状态无法核实。');
    ++notesLabelSequence; notesLabelsVerified = false;
    const verified = await readNoteLabels({afterWrite:true});
    if (expected !== notesIdentityNow()) return;
    if (verified) {
      const active = ['生活','工作',...notesLabels].includes(name) && !notesArchivedLabels.some(row => row.name === name);
      if (active) notesLabelMessage = '删除结果已变化，请核对当前标签。';
      else { notesArchiveIntent = null; await readMixedNotes(date); }
    }
  } catch (error) {
    ++notesLabelSequence;
    if (expected === notesIdentityNow()) notesLabelMessage = '删除结果未确认，请重试或重新打开标签管理核实：' + (error.message || '请联网后重试。');
  } finally { notesLabelBusy = false; if (expected === notesIdentityNow()) paintDailyNotesPage(); }
}
async function createNoteLabel(root) {
  if (notesLabelBusy || !notesLabelsVerified) return;
  const input = root.querySelector('#notes-new-label'), label = input.value.trim().normalize('NFC');
  if (!validCustomNoteLabel(label)) { notesLabelMessage = '标签须为 1–32 个字符，且不能叫生活或工作。'; paintDailyNotesPage(); return; }
  if (notesArchivedLabels.some(row => row.name === label)) { notesLabelMessage = '该标签名称暂不可用。'; paintDailyNotesPage(); return; }
  if (!notesLabelIntent || notesLabelIntent.name !== label) notesLabelIntent = {name:label, save_id:crypto.randomUUID()};
  const expected = notesIdentityNow(), intent = notesLabelIntent; ++notesLabelSequence; notesLabelBusy = true; notesLabelMessage = '正在添加标签…'; 
    paintDailyNotesPage();
  try {
    const saved = await apiNetwork('/note-entries/labels', {method:'POST', body:intent, headers:{'X-Note-Labels-Version':'2'}});
    if (expected !== notesIdentityNow()) return;
    if (saved?.labels_version !== 2 || saved.name !== label) throw new Error('标签保存结果尚未核实，请重试原请求。');
    notesLabels = [...new Set([...notesLabels, label])]; notesLabelIntent = null;
    notesLabelMessage = ''; input.value = '';
    void findOldNotes(label);
  } catch (error) {
    if (expected === notesIdentityNow()) notesLabelMessage = '添加失败，输入已保留，可重试：' + (error.message || '请联网后重试。');
  } finally { notesLabelBusy = false; if (expected === notesIdentityNow()) paintDailyNotesPage(); }
}
// The last seven days up to the viewed date, drawn as a wordless sparkline. Unscored days break the line.
let scoreTrend = new Map(), scoreTrendMonths = new Set(), scoreOpen = false;
const scoreDayBefore = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') - days * 86400000).toISOString().slice(0, 10);
function scoreTrendSvg(date) {
  const days = Array.from({length:7}, (_, index) => scoreDayBefore(date, 6 - index));
  const points = days.map((day, index) => scoreTrend.has(day) ? {x:6 + index * 12, y:21 - (scoreTrend.get(day) - 1) * 2, day} : null);
  if (points.filter(Boolean).length < 2) return '';
  let lines = '';
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1], to = points[index];
    if (from && to) lines += '<line x1="' + from.x + '" y1="' + from.y + '" x2="' + to.x + '" y2="' + to.y + '"/>';
  }
  const dots = points.filter(Boolean).map(point => '<circle cx="' + point.x + '" cy="' + point.y + '" r="' + (point.day === date ? 3 : 2) + '"/>').join('');
  const spoken = days.filter(day => scoreTrend.has(day)).map(day => day.slice(5) + ' ' + scoreTrend.get(day) + ' 分').join('，');
  return '<svg width="84" height="24" viewBox="0 0 84 24" role="img" aria-label="近 7 天打分：' + spoken + '">' + lines + dots + '</svg>';
}
async function readScoreTrend(date, expected = notesIdentityNow()) {
  const months = [...new Set([date.slice(0, 7), scoreDayBefore(date, 6).slice(0, 7)])].filter(month => !scoreTrendMonths.has(month));
  try {
    for (const month of months) {
      const data = await api('/daily-scores?month=' + encodeURIComponent(month));
      if (expected !== notesIdentityNow()) return;
      for (const item of data.items || []) scoreTrend.set(item.date, item.score);
      scoreTrendMonths.add(month);
    }
  } catch { /* The trend is decoration; scoring still works without it. */ }
  if (expected === notesIdentityNow() && date === dailyNotesRouteDate()) paintDailyScore();
}
const SCORE_WORDS = ['很糟','很糟','不太好','不太好','一般','一般','还不错','不错','很好','超棒'];
// 松手就存（2026-12-16 复核2 后改成做减法）：拖动时只动数字、不存、读回来的值也不动滑块；
// 松手那一刻按当时的日期、这天最后一次读到或存好的版本直接发保存。一次只发一个，后松手的接在后面发。
// 没存上的分留在页面上，提示再松手一次重存；页面只显示正在看的这一天的分。
let scoreDraft = null, scoreDraftDate = '', scoreHeld = false, scoreChain = Promise.resolve();
const scoreKnown = new Map(), scoreSending = new Map(); // 日期 → 最后读到/存好的 {version, canEdit}；日期 → 松了手还没存好的分
function scoreShownFor(date) {
  if (scoreDraft != null && scoreDraftDate === date) return scoreDraft;
  if (scoreSending.has(date)) return scoreSending.get(date).score;
  return scoreRecord.date === date ? scoreRecord.score : null;
}
const scoreLocked = date => scoreRecord.date === date && scoreRecord.canEdit === false;
function paintDailyScore() {
  const root = document.querySelector('#daily-score');
  if (!root) return;
  const date = dailyNotesRouteDate();
  const label = root.querySelector('#daily-score-label');
  if (label) label.textContent = date === dailyNotesToday() ? '今日打分' : '当天打分';
  const shown = scoreShownFor(date);
  root.classList.toggle('is-unscored', shown == null);
  const number = root.querySelector('#daily-score-number');
  if (number) number.textContent = shown == null ? '–' : String(shown);
  const word = root.querySelector('#daily-score-word');
  if (word) word.textContent = shown == null ? (scoreRecord.canEdit === false ? '未打分' : '') : SCORE_WORDS[shown - 1];
  const range = root.querySelector('#daily-score-range');
  if (range) {
    // Never move the thumb under a finger that is still dragging it.
    if (!scoreHeld && (scoreDraft == null || scoreDraftDate !== date)) range.value = String(shown ?? 5);
    range.disabled = scoreRecord.canEdit === false;
    range.setAttribute('aria-valuetext', shown == null ? '未打分' : shown + ' 分，' + SCORE_WORDS[shown - 1]);
  }
  const trend = root.querySelector('#daily-score-trend');
  if (trend) { if (scoreRecord.score != null) scoreTrend.set(scoreRecord.date, scoreRecord.score); trend.innerHTML = scoreTrendSvg(date); }
  const status = root.querySelector('#daily-score-status');
  if (status) status.textContent = scoreRecord.status === '已保存' || scoreRecord.status === '保存中…' ? '' : scoreRecord.status || '';
  paintDayFold();
}
// 手机上收起来的那一行（2026-12-16 清爽版）：没填时写「今天打几分 | 起个小标题」，填了就直接显示分数和标题；
// 打分或小标题有话要说（没存上之类）时跟在后面。点开以后就是原来的滑块和输入框，换一天或重新进这页再收起。
let dayFoldOpen = '';
function paintDayFold() {
  const card = document.querySelector('#daily-notes .notes-daycard'), fold = card?.querySelector('[data-notes-day-fold]');
  if (!fold) return;
  // 这一页刚画出来（进页、换分类）时收着。
  if (!card.dataset.foldSeen) { card.dataset.foldSeen = '1'; dayFoldOpen = ''; }
  const date = dailyNotesRouteDate();
  if (dayFoldOpen !== date) dayFoldOpen = '';
  const open = Boolean(dayFoldOpen);
  card.classList.toggle('is-open', open); fold.setAttribute('aria-expanded', String(open));
  const shown = scoreShownFor(date);
  const score = fold.querySelector('.notes-day-fold-score');
  score.textContent = shown != null ? shown + ' 分 · ' + SCORE_WORDS[shown - 1] :
    scoreRecord.date === date && scoreRecord.canEdit === false ? '未打分' : date === dailyNotesToday() ? '今天打几分' : '这天打几分';
  score.classList.toggle('is-set', shown != null);
  const form = document.querySelector('#diary-title-form'), field = form?.querySelector('#diary-title-input');
  const title = fold.querySelector('.notes-day-fold-title'), named = field?.value.trim() || '';
  title.hidden = !form || form.hidden;
  title.textContent = named || '起个小标题'; title.classList.toggle('is-set', Boolean(named));
  const notes = [document.querySelector('#daily-score-status')?.textContent, form?.querySelector('[role=status]')?.textContent].filter(Boolean);
  fold.querySelector('.notes-day-fold-note').textContent = notes.join('；');
}
// Slider: the number follows the thumb at once; the save goes out when the finger lets go.
function dailyScoreInput(range, commit) {
  const value = Number(range.value), date = dailyNotesRouteDate();
  if (!Number.isInteger(value) || scoreLocked(date)) return;
  if (!commit) { scoreDraft = value; scoreDraftDate = date; paintDailyScore(); return; }
  scoreDraft = null; scoreDraftDate = '';
  const sending = scoreSending.get(date);
  // change 和 pointerup 都算松手：同一个分正在存、或已经存好，就不再发。没存上的，再松手一次就重发。
  if (sending ? !sending.failed && sending.score === value : scoreRecord.date === date && scoreRecord.score === value) { paintDailyScore(); return; }
  const job = {score:value, failed:false, saveId:sending?.failed && sending.score === value ? sending.saveId : crypto.randomUUID()};
  scoreSending.set(date, job);
  if (scoreRecord.date === date) scoreRecord = {...scoreRecord, status:'保存中…'};
  paintDailyScore();
  const identity = notesIdentityNow();
  scoreChain = scoreChain.then(() => saveDailyScore(date, job, identity));
}
function scorePointer(event) {
  if (event.type === 'pointerdown') { scoreHeld = event.target.id === 'daily-score-range'; return; }
  if (!scoreHeld) return;
  scoreHeld = false;
  if (event.type === 'pointerup' && event.target.id === 'daily-score-range' && notesVisible()) dailyScoreInput(event.target, true);
}
function rememberScore(date, data) {
  const known = scoreKnown.get(date), stale = known && (data.version || 0) < known.version;
  const score = stale ? scoreByDate.get(date) ?? null : data.score ?? null, version = stale ? known.version : data.version || 0;
  const canEdit = data.can_edit !== false;
  scoreKnown.set(date, {version, canEdit});
  if (score != null) { scoreByDate.set(date, score); scoreTrend.set(date, score); } else { scoreByDate.delete(date); scoreTrend.delete(date); }
  keepToday('score', date, score);
  return {score, version, canEdit};
}
const SCORE_RETRY = '没存上，再松手一次就重存';
async function readDailyScore(date, expected = notesIdentityNow()) {
  try {
    const data = await api('/daily-scores?date=' + encodeURIComponent(date));
    if (expected !== notesIdentityNow() || date !== dailyNotesRouteDate()) return;
    const {score, version, canEdit} = rememberScore(date, data);
    scoreRecord = {date, score, version, status:scoreSending.get(date)?.failed ? SCORE_RETRY : '', saveId:'', pending:null, canEdit};
    scoreOpen = false;
    if (!scoreHeld) scoreDraft = null;
    void readScoreTrend(date, expected);
  } catch (error) {
    if (expected !== notesIdentityNow() || date !== dailyNotesRouteDate()) return;
    // 重读没成，不丢这天最后一次读到的版本：读到过就照样能打分、能存。
    const known = scoreKnown.get(date), shown = scoreRecord.date === date ? scoreRecord.score : scoreByDate.get(date) ?? null;
    scoreRecord = {date, score:shown, version:known?.version || 0, status:error.message || '打分读取失败', saveId:'', pending:null,
      canEdit:known ? known.canEdit : false};
  }
  paintDailyScore();
}
async function saveDailyScore(date, job, identity) {
  if (identity !== notesIdentityNow() || scoreSending.get(date) !== job) return; // 后来又松手了一次：只存后来的
  try {
    const saved = await api('/daily-scores/' + date, {method:'PUT', body:{score:job.score, version:scoreKnown.get(date)?.version || 0, save_id:job.saveId}});
    if (identity !== notesIdentityNow()) return;
    const {score, version, canEdit} = rememberScore(date, saved);
    if (scoreSending.get(date) === job) scoreSending.delete(date);
    if (scoreRecord.date === date) { scoreRecord = {...scoreRecord, score, version, canEdit, status:'已保存'}; scoreOpen = false; }
  } catch (error) {
    if (identity !== notesIdentityNow()) return;
    let message = error.message || '保存失败';
    if (error.status === 409) { // 别处改过：拿新版本，分数还留着，再松手一次就按新版本存
      message = '别处改过这天的分';
      try { rememberScore(date, await api('/daily-scores?date=' + encodeURIComponent(date))); } catch { /* 下次读到再说 */ }
    }
    if (scoreSending.get(date) === job) {
      if (job.score === scoreByDate.get(date) && error.status === 409) scoreSending.delete(date); // 其实已经是这个分了
      else job.failed = true;
    }
    if (scoreRecord.date === date && date === dailyNotesRouteDate()) {
      const known = scoreKnown.get(date);
      scoreRecord = {...scoreRecord, score:scoreByDate.get(date) ?? scoreRecord.score, version:known?.version ?? scoreRecord.version,
        status:job.failed ? message + '，' + SCORE_RETRY : ''};
    } else if (job.failed) toast(date.slice(5) + ' 的打分没存上：' + message + '。回到那天再松手一次就重存。', true);
  }
  paintDailyScore();
}
function monthTime(value) {
  return value && Number.isFinite(Date.parse(value)) ?
    new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value)) : '';
}
function monthOptions(select, values, current, allLabel) {
  select.replaceChildren(...values.map(value => {
    const option=document.createElement('option'); option.value=value; option.textContent=value || allLabel; return option;
  }));
  select.value = values.includes(current) ? current : '';
}
const WEEKDAYS = ['周日','周一','周二','周三','周四','周五','周六'];
function dayTitle(date) {
  return `${Number(date.slice(5,7))}月${Number(date.slice(8))}日 ${WEEKDAYS[new Date(date + 'T00:00:00Z').getUTCDay()]}`;
}
function dayLine(date, count) {
  const score = scoreByDate.get(date);
  return [dayTitle(date), count ? count + ' 条' : '', score ? '打分 ' + score : ''].filter(Boolean).join(' · ');
}
const node = (tag, className, text) => {
  const value = document.createElement(tag);
  if (className) value.className = className;
  if (text !== undefined) value.textContent = text;
  return value;
};
const rowLabels = row => (row.displayLabels || [row.displayLabel]).filter(Boolean);
const byTime = direction => (a, b) => direction * String(a.updated_at || '').localeCompare(String(b.updated_at || ''));
/** Reading view of one note: the time in small type above the text, no box (as in a paper diary). */
// 新版碎碎念可以长按去掉标签；旧的逐日记录只读。
function markUnlabel(element, row, date) {
  if (row.source !== 'note_entry' || !cardLabels(row).length) return;
  element.dataset.unlabelId = row.entity_id; element.dataset.unlabelDate = date;
}
function historyCard(row, date) {
  const article = node('article', 'notes-read-entry');
  markUnlabel(article, row, date);
  const head = node('div', 'notes-read-head');
  head.append(node('span', 'notes-read-time', monthTime(row.updated_at)), node('span', 'notes-read-tags', rowLabels(row).join(' · ')));
  article.append(head, node('div', 'notes-read-text', row.text)); return article;
}
/** One timeline row per day: date on the left, a dotted line with a dot, and a card with the first lines of the day. */
function timelineDay(date, items) {
  const button = node('button', 'notes-tl-day'); button.type = 'button'; button.dataset.historyOpen = date;
  button.setAttribute('aria-label', dayLine(date, items.length) + '，打开这一天');
  const when = node('span', 'notes-tl-date');
  when.append(node('span', 'notes-tl-num', String(Number(date.slice(8)))), node('span', 'notes-tl-week', dayTitle(date).split(' ')[1]));
  const card = node('span', 'notes-tl-card');
  card.append(node('span', 'notes-tl-preview', items.map(row => `${monthTime(row.updated_at)} ${row.text}`).join('\n')));
  const score = scoreByDate.get(date), tags = [...new Set(items.flatMap(rowLabels))].join(' · ');
  card.append(node('span', 'notes-tl-foot', [tags, items.length + ' 条', score ? score + '分' : ''].filter(Boolean).join(' · ')));
  // 时间轴上长按这一天：一条就直接列标签，几条就每条分开列。
  const editable = items.filter(row => row.source === 'note_entry' && cardLabels(row).length);
  if (editable.length === 1) markUnlabel(button, editable[0], date);
  else if (editable.length > 1) { button.dataset.unlabelIds = editable.map(row => row.entity_id).join(' '); button.dataset.unlabelDate = date; }
    button.append(when, node('span', 'notes-tl-dot'), card); return button;
}
function paintTimeline(list, shown, order, open, backTo = '时间轴', days = historyDays, more = false) {
  const direction = order === 'asc' ? 1 : -1;
  historyOlderObserver?.disconnect(); historyOlderObserver = null;
  if (open) {
    const rows = (days.get(open) || []).filter(shown).sort(byTime(1));
    const back = node('button', 'notes-read-back', '← 返回' + backTo); back.type = 'button'; back.dataset.historyBack = '1';
    const hint = rows.some(row => row.source === 'note_entry' && cardLabels(row).length) ?
      [node('p', 'notes-read-hint', '标签加错了？长按那一条（电脑上右键）可以去掉标签。')] : [];
    list.replaceChildren(back, node('h3', 'notes-read-title', dayLine(open, rows.length)), ...hint, ...rows.map(row => historyCard(row, open)));
    return rows;
  }
  const sources = [[historyMonth, historyDays], ...(more ? historyOlder : [])];
  const wrap = node('div', 'notes-tl'), shownRows = [];
  for (const [month, monthDays] of sources) {
    const groups = [...monthDays.entries()].sort(([a], [b]) => direction * a.localeCompare(b))
      .map(([date, items]) => [date, items.filter(shown).sort(byTime(1))]).filter(([, items]) => items.length);
    if (!groups.length) continue;
    if (more) wrap.append(node('h3', 'notes-tl-month', `${Number(month.slice(0, 4))}年${Number(month.slice(5))}月`));
    wrap.append(...groups.map(([date, items]) => timelineDay(date, items)));
    shownRows.push(...groups.flatMap(([, items]) => items));
  }
  list.replaceChildren(wrap, ...(more ? [olderFooter(list)] : []));
  return shownRows;
}
/** 时间轴底部：划到这里自动读上一个月；读不到时给一个按钮重试。 */
function olderFooter(list) {
  const foot = node('div', 'notes-tl-more'), state = historyOlderState;
  const last = [...historyOlder.keys()].at(-1) || historyMonth;
  if (state.done) { foot.append(node('p', '', '更早没有记录了。')); return foot; }
  if (state.loading) { foot.append(node('p', 'hdy-wait', `正在读 ${Number(state.loading.slice(5))}月…`)); return foot; }
  if (state.error) foot.append(node('p', '', state.error));
  let next = '';
  try { next = shiftNoteMonth(last, -1); } catch { foot.append(node('p', '', '更早没有记录了。')); return foot; }
  const button = node('button', 'btn text', `${Number(next.slice(5))}月 ↓`);
  button.type = 'button'; button.setAttribute('aria-label', `看 ${Number(next.slice(0, 4))}年${Number(next.slice(5))}月`);
  button.dataset.historyOlder = '1'; foot.append(button);
  if (!state.error && typeof IntersectionObserver === 'function') {
    historyOlderObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadOlderMonth(list.closest('#daily-notes'));
    }, {rootMargin: '600px 0px'});
    historyOlderObserver.observe(foot);
  }
  return foot;
}
/** 读的时候切走再回来，碎碎念页已经换成新的了：读完要画到现在这个上，不然「正在读」的小鱼会一直转。 */
function liveNotesRoot(root) {
  return root.isConnected ? root : globalThis.document?.querySelector?.('#daily-notes') || null;
}
async function loadOlderMonth(root) {
  const state = historyOlderState;
  if (!root || state.loading || state.done) return;
  let target;
  try { target = shiftNoteMonth([...historyOlder.keys()].at(-1) || historyMonth, -1); } catch { state.done = true; return; }
  const base = historyMonth, older = historyOlder, expected = notesIdentityNow();
  const same = () => base === historyMonth && older === historyOlder && expected === notesIdentityNow();
  state.loading = target; state.error = '';
  if (notesVisible() && notesView === 'history') paintHistoryRows(root);
  try {
    const value = await apiNetwork('/note-entries/month?month=' + encodeURIComponent(target), {headers:{'X-Note-Labels-Version':'3'}});
    const days = checkedNoteMonth(value, target);
    try {
      const scored = await api('/daily-scores?month=' + encodeURIComponent(target));
      if (same() && scored?.month === target && Array.isArray(scored.items)) for (const item of scored.items) scoreByDate.set(item.date, item.score);
    } catch { /* 分数读不到也照样显示碎碎念。 */ }
    if (!same()) return;
    older.set(target, days);
    state.empty = [...days.values()].some(items => items.length) ? 0 : state.empty + 1;
    // 连着一年都没有记录，就当到头了。
    if (state.empty >= 12) state.done = true;
  } catch (error) {
    if (same()) state.error = `${Number(target.slice(5))}月读取失败：` + (error.message || '请联网重试。');
  } finally {
    if (same()) state.loading = '';
    const live = liveNotesRoot(root);
    if (same() && notesVisible() && notesView === 'history' && live) paintHistoryRows(live);
  }
}
function neighborMonths(month) {
  const today = dailyNotesToday().slice(0, 7);
  return [shiftNoteMonth(month, -1), shiftNoteMonth(month, 1)].filter(value => value <= today);
}
async function loadHistoryNeighbors(root, months) {
  const cache = historyNeighbors;
  for (const month of months) cache.set(month, 'loading');
  const results = await Promise.all(months.map(async month => {
    try {
      const value = await apiNetwork('/note-entries/month?month=' + encodeURIComponent(month), {headers:{'X-Note-Labels-Version':'3'}});
      return [month, checkedNoteMonth(value, month)];
    } catch { return [month, null]; }
  }));
  if (cache !== historyNeighbors) return;
  for (const [month, days] of results) cache.set(month, days);
  const live = liveNotesRoot(root);
  if (notesVisible() && notesView === 'history' && live) paintHistoryRows(live);
}
function paintHistoryCards(root, list, label, shown, order) {
  const rows = [...historyDays].flatMap(([date, items]) => items.filter(shown).map(item => ({...item, date})));
  const weekly = noteCardKind(label) === 'weekly' || (!label && rows.some(row => cardLabels(row).some(tag => noteCardKind(tag) === 'weekly')));
  const monthDays = new Map(historyDays), knownMonths = new Set([historyMonth]);
  if (weekly) {
    const months = neighborMonths(historyMonth);
    const missing = months.filter(month => !historyNeighbors.has(month));
    if (missing.length) void loadHistoryNeighbors(root, missing);
    for (const month of months) {
      const days = historyNeighbors.get(month);
      if (days === 'loading') {
        list.replaceChildren(node('p', 'notes-cards-loading hdy-wait', '正在按周汇总…'));
        return rows;
      }
      if (days) {
        knownMonths.add(month);
        for (const [date, items] of days) monthDays.set(date, items);
      }
    }
  }
  return paintNoteCards(list, {label, rows, monthDays, knownMonths, month: historyMonth, today: dailyNotesToday(), order,
    dayTitle, time: monthTime, labels: cardLabels, mark: markUnlabel});
}
function paintHistoryRows(root) {
  const label = root.querySelector('#notes-history-label').value;
  const mode = historyModeFor();
  paintBodySummary(root, mode === 'timeline' ? label : '');
  historyDate = root.querySelector('#notes-history-date').value;
  const list = root.querySelector('#notes-history-list');
  const shown = item => mode === 'timeline' ? labelMatches(rowLabels(item), label) :
    (label ? labelMatches(cardLabels(item), label) : cardLabels(item).length > 0);
  // 没在这一页换过就用这台手机上次选的。
  const order = root.dataset.historySort === 'asc' || !root.dataset.historySort && savedOrder(notesOrderKey) === 'asc' ? 'asc' : 'desc';
  const orderButton = root.querySelector('[data-history-order]');
  orderButton.dataset.historyOrder = order; setSortButton(orderButton, order);
  const date = root.dataset.historyOpenDay || '';
  const days = date.startsWith(historyMonth) ? historyDays : historyOlder.get(date.slice(0, 7)) || historyNeighbors.get(date.slice(0, 7));
  const open = days instanceof Map && days.has(date) ? date : '';
  orderButton.hidden = Boolean(open);
  const modeSwitch = root.querySelector('.notes-mode-switch');
  if (modeSwitch) {
    modeSwitch.hidden = Boolean(open);
    for (const button of modeSwitch.querySelectorAll('[data-history-mode]'))
      button.setAttribute('aria-pressed', String(button.dataset.historyMode === mode));
  }
  // 时间轴「新到旧」时不分月份，一直往下划到更早的月份。
  const more = mode === 'timeline' && !open && order === 'desc';
  const rows = mode === 'cards' && !open ? paintHistoryCards(root, list, label, shown, order) :
    paintTimeline(list, mode === 'cards' && open ? item => cardLabels(item).includes(root.dataset.openLabel) : shown,
      order, open, mode === 'cards' ? '卡片' : '时间轴', days, more);
  const loaded = more ? [historyDays, ...historyOlder.values()] : [historyDays];
  const total = loaded.flatMap(map => [...map.values()].flat()).filter(shown).length;
  const lastMonth = more ? [...historyOlder.keys()].at(-1) : '';
  const span = lastMonth ? `${Number(lastMonth.slice(5))}月–${Number(historyMonth.slice(5))}月` : `${Number(historyMonth.slice(5))}月`;
  root.querySelector('#notes-history-summary').textContent =
    `${span}${label ? `「${label}」` : mode === 'cards' ? '有标签的记录' : ''}共 ${total} 条`;
  // Notes not yet synced live on their own day's page, so an empty answer here says where else to look.
  root.querySelector('#notes-history-status').textContent = rows.length || more && !historyOlderState.done ? '' :
    mode === 'cards' && !label ? '这个月没有带标签的记录。' : label ? '这个月没有这个标签的记录。' : '这个月还没有记录（未同步的内容在当天页面查看）。';
}
function applyHistoryMonth(root, month, days, chosenDate) {
  const weeks = noteMonthWeeks(month), dates = weeks.flat().filter(Boolean);
  const dateSelect = root.querySelector('#notes-history-date'), labelSelect = root.querySelector('#notes-history-label');
  const oldLabel = labelSelect.value, oldDate = dateSelect.value;
  const picked = dates.includes(chosenDate) ? chosenDate : dates.includes(oldDate) ? oldDate : dates[0];
  // Opening a month on a day without notes would show an empty list; start on the latest day that has some instead.
  const withNotes = dates.filter(date => (days.get(date) || []).length);
  const selected = (days.get(picked) || []).length || !withNotes.length ? picked :
    withNotes.filter(date => date <= picked).at(-1) || withNotes[0];
  if (historyMonth !== month) {
    root.dataset.historyOpenDay = ''; historyOlder = new Map(); historyOlderState = {loading:'', empty:0, done:false, error:''};
  }
  historyMonth = month; historyDays = days; historyNeighbors = new Map();
  root.dataset.historyLoadedMonth = month;
  root.querySelector('#notes-history-month').value = month;
  monthOptions(dateSelect, dates, selected, '');
  monthOptions(root.querySelector('#notes-history-week'), ['', ...weeks.map((_, index) => String(index + 1))], '', '全部周次');
  const labels = ['', ...new Set(['生活','工作', ...[...days.values()].flat().flatMap(row => row.displayLabels || [row.displayLabel])])];
  monthOptions(labelSelect, [...new Set([...labels, ...readPins()])], oldLabel, '全部标签');
  paintHistoryRows(root);
}
async function loadHistory(month = '', chosenDate = '') {
  const root = document.querySelector('#daily-notes'), expected = notesIdentityNow();
  if (!root) return;
  const target = month || historyMonth || dailyNotesToday().slice(0, 7);
  if (coalesceNoteMonthFlight(historyActiveLoad, {root, target, expected, sequence:historySequence, chosenDate})) return;
  const sequence = ++historySequence; historyActiveLoad = {root, target, expected, sequence, chosenDate};
  const active = () => notesVisible() && notesView === 'history' && sequence === historySequence && expected === notesIdentityNow();
  const status = root.querySelector('#notes-history-status'); status.textContent = '';
  try {
    const value = await apiNetwork('/note-entries/month?month=' + encodeURIComponent(target),
      {headers:{'X-Note-Labels-Version':'3'}});
    const days = checkedNoteMonth(value, target); if (!active()) return;
    try {
      const scored = await api('/daily-scores?month=' + encodeURIComponent(target));
      if (active() && scored?.month === target && Array.isArray(scored.items))
        for (const item of scored.items) scoreByDate.set(item.date, item.score);
    } catch { /* 月份分数缺失时仍显示碎碎念。 */ }
    if (!active()) return;
    applyHistoryMonth(root, target, days, historyActiveLoad.chosenDate || historyDate || dailyNotesRouteDate());
  } catch (error) {
    if (!active()) return;
    status.textContent = '月记录读取失败，保留当前内容：' + (error.message || '请联网重试。');
    if (historyMonth) root.querySelector('#notes-history-month').value = historyMonth;
  } finally { if (historyActiveLoad?.sequence === sequence) historyActiveLoad = null; }
}
async function selectDailyNotesDate(value) {
  if (!validDailyNotesDate(value) || value > dailyNotesToday()) return;
  ensureDailyNotesStore(); notesConfirmDate = ''; notesConfirmEntry = ''; setDailyNotesRouteDate(value); updateRoute(true);
  paintDailyNotesPage(); await readMixedNotes(value);
}
function shiftedNotesDate(date, delta) {
  return new Date(Date.parse(date + 'T12:00:00Z') + delta * 86400000).toISOString().slice(0, 10);
}
function openEditor(key) {
  dismissVoiceSaved(); // 成功提示别盖住编辑框里的标签（事项 78）
  dismissMicDenied(); // 「没拿到麦克风权限」也一样
  editorViews.activate(dailyNotesRouteCategory(), dailyNotesRouteDate(), key); paintDailyNotesPage();
  const editor = key === 'legacy' ? document.querySelector('#notes-editor') :
    document.querySelector('#notes-active-entry [data-note-entry-editor="' + key + '"]');
  editor?.focus(); document.querySelector('#notes-composer')?.scrollIntoView?.({block: 'nearest', behavior: 'smooth'});
}
function registerNotesInputEvents() {
  document.addEventListener('input', event => {
    if (!notesVisible()) return;
    const composing = event.isComposing || event.target.dataset.composing === 'true';
    if (event.target.id === 'notes-editor') notesStores.get(event.target.dataset.category)?.edit(event.target.dataset.date, event.target.value, {composing});
    else if (event.target.dataset.noteEntryEditor) {
      entryStores.get(event.target.dataset.category)?.edit(event.target.dataset.noteEntryEditor, event.target.value, {composing});
    }
  });
  document.addEventListener('compositionstart', event => {
    if (notesVisible() && (event.target.id === 'notes-editor' || event.target.dataset.noteEntryEditor)) event.target.dataset.composing = 'true';
  });
  document.addEventListener('compositionend', event => {
    if (event.target.id !== 'notes-editor' && !event.target.dataset.noteEntryEditor) return;
    event.target.dataset.composing = 'false';
    if (!notesVisible()) return;
    if (event.target.id === 'notes-editor') notesStores.get(event.target.dataset.category)?.edit(event.target.dataset.date, event.target.value);
    else entryStores.get(event.target.dataset.category)?.edit(event.target.dataset.noteEntryEditor, event.target.value);
  });
  document.addEventListener('change', async event => {
    if (notesVisible() && event.target.dataset.noteLabel) {
      const itemId = event.target.dataset.noteLabel, source = [...entryStores.values()].find(store => store.entry(itemId));
      const selected = [...event.target.closest('.note-entry-label-options').querySelectorAll('input:checked')].map(input => input.value);
      if (!source?.relabelDraft(itemId, selected)) paintDailyNotesPage();
    } else if (notesVisible() && event.target.id === 'notes-date') void selectDailyNotesDate(event.target.value);
    else if (notesVisible() && event.target.id === 'notes-history-date') {
      const root = event.target.closest('#daily-notes'), week = root.querySelector('#notes-history-week');
      if (week.value && !noteMonthWeeks(historyMonth)[Number(week.value) - 1]?.includes(event.target.value)) week.value = '';
      paintHistoryRows(root);
    } else if (notesVisible() && event.target.id === 'notes-history-week') {
      const root = event.target.closest('#daily-notes'), week = Number(event.target.value);
      const date = root.querySelector('#notes-history-date'), dates = noteMonthWeeks(historyMonth)[week - 1];
      if (dates && !dates.includes(date.value)) date.value = dates.find(Boolean);
      paintHistoryRows(root);
    } else if (notesVisible() && event.target.id === 'notes-history-label') {
      const root = event.target.closest('#daily-notes');
      root.dataset.historyOpenDay = '';
      paintHistoryRows(root); paintPinShortcuts(root.querySelector('#notes-pin-shortcuts'), event.target.value);
    }
    else if (notesVisible() && event.target.id === 'notes-history-month' && validNoteMonth(event.target.value)) void loadHistory(event.target.value);

  });
}
async function handleEntryAction(target, entries) {
  const id = target.closest('[data-note-entry]')?.dataset.noteEntry, item = entries.entry(id);
  if (!item) return;
  const action = target.dataset.noteEntryAction;
  if (action === 'edit') openEditor(id);
  else if (action === 'save') {
    const attempt = Symbol('note-send'); item.manualSubmitted = attempt;
    const category = dailyNotesRouteCategory(), date = dailyNotesRouteDate();
    const revision = editorViews.page(category, date).revision;
    await entries.save(id);
    if (item.phase === 'saved' && !item.dirty) void suggestForNote(item, notesLabels);
    if (!item.dirty && !item.pending && ['saved', 'queued', 'cached'].includes(item.phase)) {
      editorViews.requestCollapse(category, date, id, revision, {explicit:true});
    }
    paintDailyNotesPage();
  }
  else if (action === 'restore') await entries.restoreEntry(id);
  else if (action === 'delete') { notesConfirmEntry = id; paintDailyNotesPage(); }
  else if (action === 'cancel-delete') { notesConfirmEntry = ''; paintDailyNotesPage(); }
  else if (action === 'confirm-delete') {
    const view = editorViews.page(item.category, item.date), revision = view.revision;
    notesConfirmEntry = ''; await entries.deleteEntry(id);
    if ((!entries.entry(id) || entries.entry(id).deleted && !entries.entry(id).pending) && view.active === id && view.revision === revision)
      editorViews.activate(item.category, item.date, '');
    paintDailyNotesPage();
  }
  else if (action === 'check') {
    if (item.phase === 'unknown') await entries.reconcile(id);
    else if (!item.version && !item.localVersion && (!item.canEdit || entries.page(item.date).error)) {
      await readMixedNotes(item.date);
      if (item.canEdit && !entries.page(item.date).error && item.phase === 'error') {
        item.error = '已重新读取，请核对文字后发送。';
        paintDailyNotesPage();
      }
    }
    else await entries.readOne(id);
  }
  else if (action === 'retry') await entries.retryPending(id);
  else if (action === 'use-server') entries.useServer(id);
  else if (action === 'use-draft') await entries.useDraft(id);
}
/** Timeline open/back and sort order. Returns whether the click was one of these. */
// Page state lives in data-history-sort / data-history-open-day so the root never matches the button selectors below.
function historyViewClick(root, target) {
  const {historyOpen, historyBack, historyOrder, historyMode} = target.dataset;
  if (!historyOpen && !historyBack && !historyOrder && !historyMode) return false;
  if (historyMode) rememberHistoryMode(historyMode);
  if (historyOpen) root.dataset.openLabel = target.closest('[data-card-label]')?.dataset.cardLabel || '';
  const previousDay = /^\d{4}-\d{2}-\d{2}$/.test(root.dataset.historyOpenDay || '') ? root.dataset.historyOpenDay : '';
  if (historyOpen || historyBack) root.dataset.historyOpenDay = historyOpen || '';
  if (historyOrder) root.dataset.historySort = saveOrder(notesOrderKey, historyOrder === 'asc' ? 'desc' : 'asc');
  if (historyMonth) paintHistoryRows(root);
  // 返回时回到刚才打开的那一天，不用从头再划。
  const day = historyBack && previousDay ? root.querySelector(`#notes-history-list [data-history-open="${previousDay}"]`) : null;
  if (day) day.scrollIntoView?.({block:'center'});
  else if (historyOpen || historyBack) root.querySelector('#notes-history-list')?.scrollIntoView?.({block:'start'});
  return true;
}
// 点置顶按钮：切到时间轴，只看这个标签。
async function openPinnedLabel(root, name) {
  const select = root.querySelector('#notes-history-label');
  if (![...select.options].some(option => option.value === name)) {
    const option = document.createElement('option'); option.value = name; option.textContent = name; select.append(option);
  }
  select.value = name; root.dataset.historyOpenDay = ''; notesView = 'history'; historySequence++;
  paintDailyNotesPage(); await loadHistory();
}
function toggleDayFold() {
  const date = dailyNotesRouteDate(); dayFoldOpen = dayFoldOpen === date ? '' : date; paintDayFold();
  if (dayFoldOpen) document.querySelector('#daily-score-range')?.focus({preventScroll: true});
}
// 时间轴里点「管理标签」：原来的「标签」页。
async function openLabelManager() {
  notesView = 'labels'; historySequence++; paintDailyNotesPage(); await readNoteLabels();
}
// 手机上点一条碎碎念的文字就是「编辑」（2026-12-16 清爽版，那个钮收进了「⋯」）。选字、能改不了的不算。
function tapToEdit(event, root) {
  if (!root || !isMobileLayout()) return false;
  const reader = event.target.closest?.('#notes-entry-list > .note-entry-saved > .note-entry-reader');
  if (!reader || !root.contains(reader) || String(window.getSelection?.() || '')) return false;
  const edit = reader.parentElement.querySelector(':scope > [data-note-entry-action="edit"]');
  if (!edit || edit.hidden || edit.disabled) return false;
  event.preventDefault(); edit.click(); return true;
}
async function handleNotesClick(event) {
  if (!notesVisible() || notesRefreshPaused) return;
  const root = document.querySelector('#daily-notes');
  const target = event.target.closest('[data-notes-action],[data-notes-date],[data-notes-category],' +
    '[data-note-entry-action],[data-notes-view],[data-notes-month],[data-notes-day-fold],' +
    '[data-history-order],[data-history-mode],[data-history-open],[data-history-back],[data-daily-score],[data-daily-score-toggle],[data-pin-label]');
  if (target?.matches('[data-daily-score-toggle]')) { scoreOpen = !scoreOpen; paintDailyScore(); return; }
  if (!target && tapToEdit(event, root)) return;
  if (!target || !root?.contains(target)) return;
  if (target.matches('[data-notes-day-fold]')) { toggleDayFold(); return; }
  event.preventDefault();
  if (target.dataset.dailyScore) { await saveDailyScore(dailyNotesRouteDate(), Number(target.dataset.dailyScore)); return; }
  if (historyViewClick(root, target)) return;
  if (target.dataset.notesMonth) {
    const month = historyMonth || dailyNotesToday().slice(0, 7);
    await loadHistory(shiftNoteMonth(month, target.dataset.notesMonth === 'prev' ? -1 : 1)); return;
  }
  if (target.dataset.pinLabel) { await openPinnedLabel(root, target.dataset.pinLabel); return; }
  if (target.dataset.notesView === 'ideas') return;
  if (target.dataset.notesView === 'recordings') {
    if (!state.recordingLibrary) return;
    notesView = 'recordings'; historySequence++;
    paintDailyNotesPage(); return;
  }
  if (target.dataset.notesView) {
    notesView = ['history', 'labels'].includes(target.dataset.notesView) ? target.dataset.notesView : 'today'; historySequence++;
    paintDailyNotesPage(); if (notesView === 'history') await loadHistory();
    else if (notesView === 'labels') await readNoteLabels(); return;
  }
  if (target.dataset.notesCategory) {
    notesSelectedLabel = target.dataset.notesCategory === 'work' ? '工作' : '生活';
    setDailyNotesRouteCategory(target.dataset.notesCategory); updateRoute(true); renderShell(); return;
  }
  if (target.dataset.notesDate) {
    if (target.dataset.notesDraftCategory && target.dataset.notesDraftCategory !== dailyNotesRouteCategory()) {
      notesSelectedLabel = target.dataset.notesDraftCategory === 'work' ? '工作' : '生活';
      setDailyNotesRouteCategory(target.dataset.notesDraftCategory); setDailyNotesRouteDate(target.dataset.notesDate);
      updateRoute(true); renderShell();
    } else await selectDailyNotesDate(target.dataset.notesDate);
    return;
  }
  const store = ensureDailyNotesStore(), entries = entryStore, date = dailyNotesRouteDate();
  if (target.dataset.noteEntryAction) {
    const id = target.closest('[data-note-entry]')?.dataset.noteEntry;
    const owner = [...entryStores.values()].find(candidate => candidate.entry(id));
    if (owner) await handleEntryAction(target, owner);
    return;
  }
  if (target.dataset.notesAction === 'edit-other-legacy') {
    const category = target.dataset.legacyCategory;
    if (!['life', 'work'].includes(category)) return;
    notesSelectedLabel = category === 'work' ? '工作' : '生活';
    setDailyNotesRouteCategory(category); updateRoute(true); ensureDailyNotesStore();
    root.dataset.category = category; openEditor('legacy'); return;
  }
  if (target.dataset.notesAction === 'export-other-legacy') {
    const category = target.dataset.legacyCategory;
    if (['life', 'work'].includes(category)) exportLegacyDraft(notesStores.get(category).page(date), category);
    return;
  }
  const action = target.dataset.notesAction;
  if (action === 'new') {
    const item = entries.start(date); if (item) openEditor(item.id); }
  else if (action === 'manage-labels') await openLabelManager();
  else if (action === 'create-label') await createNoteLabel(root);
  else if (action === 'pin-label' && target.dataset.labelName) { notesLabelMessage = togglePin(target.dataset.labelName); paintDailyNotesPage(); }
  else if (action === 'find-label' && target.dataset.labelName) await findOldNotes(target.dataset.labelName);
  else if (action === 'delete-label' && confirmLabelDeletion(target.dataset.labelName)) await deleteNoteLabel(target.dataset.labelName);
  else if (action === 'edit-legacy') openEditor('legacy');
  else if (action === 'collapse') {
    const {active, revision} = editorViews.page(dailyNotesRouteCategory(), date);
    // 还在等网站、没发出去的：这次就不发了，字留成草稿。生活、工作混着排，按编号找是哪一边的。
    [...entryStores.values()].find(candidate => candidate.entry(active))?.cancelWaiting(active);
    editorViews.requestCollapse(dailyNotesRouteCategory(), date, active, revision, {explicit: true}); paintDailyNotesPage();
  } else if (action === 'previous' || action === 'next') await selectDailyNotesDate(shiftedNotesDate(date, action === 'previous' ? -1 : 1));
  else if (action === 'login') renderLogin();
  else if (action === 'today') await selectDailyNotesDate(dailyNotesToday());
  else if (action === 'export-legacy') exportLegacyDraft(store.page(date), dailyNotesRouteCategory());
  else if (action === 'export-drafts') await exportDraftArchive();
}
/** 底部那一条的「轻点打字」「写一条」：回到今天的碎碎念，打开编辑框。和原来右下角的「＋」是同一件事。 */
export async function openNoteComposer() {
  if (!notesVisible() || notesRefreshPaused) return false;
  ensureDailyNotesStore();
  const today = dailyNotesToday();
  if (notesView !== 'today') { notesView = 'today'; historySequence++; paintDailyNotesPage(); }
  if (dailyNotesRouteDate() !== today) await selectDailyNotesDate(today);
  if (!notesVisible() || dailyNotesRouteDate() !== today) return false;
  const item = entryStore.start(today);
  if (!item) return false;
  openEditor(item.id);
  return true;
}
/** 录音面板里那排标签：和编辑框里「标签（可多选）」是同一份。还没读过就读一次。 */
export async function noteLabelChoices() {
  ensureDailyNotesStore();
  if (!notesLabelsVerified) await readNoteLabels();
  const archived = new Set(notesArchivedLabels.map(row => row.name));
  return {labels: [...new Set(['生活', '工作', ...notesLabels])].filter(name => !archived.has(name)), verified: notesLabelsVerified};
}
/** 录音面板给刚存好的那条语音碎碎念贴标签、改标签：走的就是「编辑 → 勾标签 → 发送」那一条保存，不另开接口。 */
export async function relabelSavedNote(id, labels) {
  const store = entryStores.get('life'), item = store?.entry(id);
  if (item && !notesLabelsVerified) await readNoteLabels(); // 补传回来时这一页可能还没读过标签
  if (!item || !notesLabelsVerified || !store.relabelDraft(id, labels)) return false;
  if (item.dirty) await store.save(id);
  paintDailyNotesPage();
  return !item.dirty && ['saved', 'queued', 'cached'].includes(item.phase);
}
function registerDailyNotesSurfaceEvents() {
  document.addEventListener('click', event => { void handleNotesClick(event); });
  document.addEventListener('click', event => {
    if (!event.target.closest?.('[data-record-bar="write"]')) return;
    event.preventDefault();
    void openNoteComposer();
  });
  document.addEventListener('click', event => {
    const older = event.target.closest('[data-history-older]');
    if (older && older.closest('#daily-notes')) {
      event.preventDefault(); historyOlderState.error = ''; void loadOlderMonth(older.closest('#daily-notes')); return;
    }
    const drop = event.target.closest('[data-unlabel-name]');
    if (drop) { event.preventDefault(); closePopover({restoreFocus:false}); void dropHistoryLabel(drop); }
  });
  registerLongPress('#daily-notes :is([data-unlabel-id],[data-unlabel-ids])', openUnlabelMenu);
  setNoteSuggestRepaint(() => paintDailyNotesPage());
  setLabelBackfillRepaint(() => paintDailyNotesPage());
  document.addEventListener('click', event => {
    const target = event.target.closest('[data-label-backfill]');
    if (!target || !target.closest('#daily-notes')) return;
    event.preventDefault();
    void actOnLabelBackfill(target, {addLabel: addLabelToOldNote});
  });
  document.addEventListener('click', event => {
    const more = event.target.closest('[data-note-more]');
    if (more && more.closest('#daily-notes')) { event.preventDefault(); openNoteMenu(more); return; }
    const edit = event.target.closest('[data-note-menu-edit]');
    if (edit) {
      event.preventDefault(); closePopover({restoreFocus:false});
      const id = edit.dataset.noteId;
      document.querySelector('#notes-entry-list [data-note-entry="' + id + '"] [data-note-entry-action="edit"]')?.click();
      return;
    }
    const todo = event.target.closest('[data-note-todo]');
    if (todo) { event.preventDefault(); closePopover({restoreFocus:false}); noteToTodo(todo.dataset.noteId); return; }
    const target = event.target.closest('[data-note-idea="add"]');
    if (!target || !(target.dataset.noteId || target.closest('#daily-notes'))) return;
    event.preventDefault();
    closePopover({restoreFocus:false});
    void putInIdeaPool(target);
  });
  document.addEventListener('click', event => {
    const target = event.target.closest('[data-note-suggest]');
    if (!target) return;
    event.preventDefault();
    const find = id => [...entryStores.values()].map(store => [store, store.entry(id)]).find(([, item]) => item) || [];
    void actOnNoteSuggestion(target, {
      current: id => find(id)[1]?.labels,
      async relabel(id, labels) {
        const [store, item] = find(id);
        if (!store || !notesLabelsVerified || !store.relabelDraft(id, labels)) return false;
        await store.save(id); paintDailyNotesPage();
        return item.phase === 'saved' && !item.dirty;
      },
    });
  });
  window.addEventListener('beforeunload', event => {
    if (notesIdentity !== notesIdentityNow() || !notesStore) return;
    if (retainedDrafts().some(item => item.dirty || item.pending || item.phase === 'unknown')) {
      event.preventDefault(); event.returnValue = '';
    }
  });
}
function registerDailyNotesEvents() {
  if (notesEventsRegistered) return;
  notesEventsRegistered = true; registerNotesInputEvents();
  document.addEventListener('input',event=>{if(event.target.id==='diary-title-input')diaryTitle.edit(event.target.value);});
  document.addEventListener('input',event=>{if(event.target.id==='daily-score-range'&&notesVisible())dailyScoreInput(event.target,false);});
  document.addEventListener('change',event=>{if(event.target.id==='daily-score-range'&&notesVisible())dailyScoreInput(event.target,true);});
  for (const type of ['pointerdown','pointerup','pointercancel']) document.addEventListener(type,scorePointer,true);
  // 小标题 saves by itself when the field loses focus; Enter still saves at once.
  document.addEventListener('focusout',event=>{if(event.target.id==='diary-title-input'&&notesVisible())void diaryTitle.save();});
  document.addEventListener('click',event=>{
    // Any day header whose date is the title (碎碎念, 待办 …): a tap on the title opens the calendar.
    const field=event.target.matches?.('.notes-date-label input[type=date], .ui-day-label input[type=date], .ui-day-label input[type=month]')?event.target:null;
    if(field&&typeof field.showPicker==='function'){try{field.showPicker();}catch{/* the browser opens it itself */}}
  });
  document.addEventListener('submit',event=>{
    if(event.target.id!=='diary-title-form')return;
    event.preventDefault();void diaryTitle.save();
  });
  document.addEventListener('click',event=>{
    if(notesVisible()&&!notesRefreshPaused&&event.target.closest('[data-diary-title-login]'))diaryTitle.login();
  });
  registerConflictDraftGuard(createNoteConflictDraftGuard({getStores: () => entryStores, getIdentity: notesIdentityNow,
    getComposing: id => floatingComposingId === id ||
      document.querySelector('[data-note-entry-editor="' + id + '"]')?.dataset.composing === 'true'}));
  window.addEventListener('haoduoyu:before-refresh', event => {
    if (typeof event.detail?.waitUntil !== 'function' || notesIdentity !== notesIdentityNow()) return;
    const resumes = [], expected = notesIdentityNow(), root = document.querySelector('#daily-notes');
    const controls = [...root?.querySelectorAll('button,input,select') || []].map(control => [control, control.disabled]);
    const field = root?.querySelector('#notes-active-entry textarea'), readOnly = field?.readOnly;
    const wasInert = root?.inert;
    notesRefreshPaused = true;
    if (root) root.inert = true;
    for (const [control] of controls) control.disabled = true;
    if (field) field.readOnly = true;
    event.detail.onFailure?.(() => {
      for (const resume of resumes) resume();
      if (expected !== notesIdentityNow()) return;
      notesRefreshPaused = false;
      if (root) root.inert = wasInert;
      for (const [control, disabled] of controls) control.disabled = disabled;
      if (field) field.readOnly = readOnly;
      paintDailyNotesPage();
    });
    try {
      for (const store of entryStores.values()) resumes.push(store.pauseAutosave());
      if (field) entryStores.get(field.dataset.category)?.edit(field.dataset.noteEntryEditor, field.value,
        {composing: field.dataset.composing === 'true'});
      const offline = getOfflineRuntime();
      const writes = [...notesStores.keys()].map(category => captureNotesDrafts(notesStores.get(category), entryStores.get(category), category));
      event.detail.waitUntil(Promise.allSettled(writes).then(results => {
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        return offline?.flushDrafts();
      }).then(() => {
        if (expected !== notesIdentityNow()) throw new Error('REFRESH_IDENTITY_CHANGED');
      }));
    } catch (error) { event.detail.waitUntil(Promise.reject(error)); }
  });
  onOfflineRuntime(offline => {
    let signature = '';
    offline.subscribe(value => {
      const next = JSON.stringify([value.pending, value.conflicts, value.lastSuccess, value.phase]);
      if (next === signature || value.phase === 'syncing') return;
      signature = next;
      if (notesVisible()) for (const entries of entryStores.values())
        if (hydrationReady.has(entries)) void entries.read(dailyNotesRouteDate(), {localOnly: true});
    });
  });
  registerDailyNotesSurfaceEvents();
}
const findNote = id => [...entryStores.values()].map(source => [source, source.entry(id)]).find(([, row]) => row) || [];
// ⋯ under a saved 碎碎念: 放进想法池 (unless it is in already) and 转成待办.
function openNoteMenu(trigger) {
  const id = trigger.closest('[data-note-entry]')?.dataset.noteEntry;
  if (!id || trigger.disabled) return;
  const attr = 'data-note-id="' + id.replace(/[^0-9a-f-]/gi, '') + '"';
  // 手机上每条的「编辑」收进这里（2026-12-16 清爽版），点那条文字也能改。
  const edit = isMobileLayout() ? `<button type="button" role="menuitem" data-note-menu-edit ${attr}>✎ 编辑</button>` : '';
  popover(trigger, edit + (trigger.dataset.inPool ? '' : `<button type="button" role="menuitem" data-note-idea="add" ${attr}>💡 放进想法池</button>`) +
    `<button type="button" role="menuitem" data-note-todo ${attr}>✓ 转成待办</button>`, {menu: true, label: '这条碎碎念'});
}
function noteToTodo(id) {
  const [, item] = findNote(id);
  if (item) openNoteTodo(String(item.serverText ?? item.draft ?? ''));
}
// 放进想法池: adds the 想法池 label through the same offline-safe save as 编辑 and AI 贴上.
// 给旧碎碎念补标签: loads that day into the same entry store, then saves through the ordinary relabel path.
async function addLabelToOldNote(row, label) {
  const store = entryStores.get(row.category);
  if (!store || !notesLabelsVerified) return false;
  if (!store.entry(row.id)) await store.read(row.date);
  const item = store.entry(row.id);
  if (!item || item.deleted) return false;
  if ((item.labels || []).includes(label)) return true;
  if (!store.relabelDraft(row.id, [...new Set([...(item.labels || []), label])])) return false;
  await store.save(row.id);
  return !item.dirty && ['saved', 'queued', 'cached'].includes(item.phase);
}
// 长按阅读页里的一条：列出它的标签，点哪个就去掉哪个。
function findHistoryRow(id, date) {
  const month = date.slice(0, 7);
  const days = month === historyMonth ? historyDays : historyOlder.get(month) || historyNeighbors.get(month);
  return days instanceof Map ? (days.get(date) || []).find(row => row.entity_id === id) : null;
}
function openUnlabelMenu(article) {
  const {unlabelId, unlabelIds, unlabelDate: date} = article.dataset;
  if (!notesVisible()) return;
  const rows = (unlabelIds ? unlabelIds.split(' ') : [unlabelId]).map(id => findHistoryRow(id, date)).filter(Boolean);
  const escape = value => value.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
  const many = rows.length > 1;
  const buttons = rows.map(row => {
    const preview = monthTime(row.updated_at) + ' ' + row.text.slice(0, 24) + (row.text.length > 24 ? '…' : '');
    const head = many ? `<p class="notes-unlabel-note">${escape(preview)}</p>` : '';
    return head + cardLabels(row).map(name => `<button type="button" role="menuitem" data-unlabel-name="${escape(name)}" ` +
      `data-unlabel-for="${escape(row.entity_id)}" data-unlabel-date="${escape(date)}">去掉标签「${escape(name)}」</button>`).join('');
  }).join('');
  if (!buttons) return;
  article.tabIndex = -1;
  popover(article, buttons, {menu: true, label: '去掉标签'});
}
async function dropHistoryLabel(button) {
  const {unlabelName: label, unlabelFor: id, unlabelDate: date} = button.dataset;
  const root = document.querySelector('#daily-notes'), row = findHistoryRow(id, date);
  if (!root || !row) return;
  const status = root.querySelector('#notes-history-status');
  status.textContent = `正在去掉「${label}」…`;
  const error = await removeLabelFromOldNote({id: id.replace(/^note-entry:/, ''), category: row.category, date}, label);
  if (error) { status.textContent = error; return; }
  // 本地这份月记录也跟着改，周统计和时间轴马上变。
  row.labels = cardLabels(row).filter(name => name !== label);
  row.displayLabels = row.labels; row.displayLabel = row.labels.join('、');
  if (notesVisible() && notesView === 'history') paintHistoryRows(root);
  status.textContent = `已去掉「${label}」。`;
}
async function removeLabelFromOldNote(row, label) {
  const store = entryStores.get(row.category);
  if (!store || !notesLabelsVerified) return '标签还没读好，请稍等几秒再试。';
  if (!store.entry(row.id)) await store.read(row.date);
  const item = store.entry(row.id);
  if (!item || item.deleted) return '找不到这条记录，请刷新后再试。';
  const labels = (item.labels || []).filter(name => name !== label);
  if (labels.length === (item.labels || []).length) return '';
  if (!store.relabelDraft(row.id, labels)) return '现在改不了标签，请联网后再试。';
  await store.save(row.id);
  return !item.dirty && ['saved', 'queued', 'cached'].includes(item.phase) ? '' : item.error || '没改成功，请稍后再试。';
}
async function putInIdeaPool(target) {
  const id = target.dataset.noteId || target.closest('[data-note-entry]')?.dataset.noteEntry;
  const [store, item] = [...entryStores.values()].map(source => [source, source.entry(id)]).find(([, row]) => row) || [];
  if (!store || !item || target.disabled) return;
  const labels = [...new Set([...(item.labels || []), IDEA_LABEL])];
  target.disabled = true;
  if (!notesLabelsVerified || !store.relabelDraft(id, labels)) {
    item.error = '现在放不进想法池：请联网后再试，或点「编辑」手动勾选「想法池」标签。';
    paintDailyNotesPage(); return;
  }
  await store.save(id);
  if (item.phase !== 'saved' && item.phase !== 'queued' && item.phase !== 'cached') item.error ||= '没放进去，请点「编辑」手动勾选「想法池」标签。';
  paintDailyNotesPage();
}
export function selectNotesView(view) {
  ensureDailyNotesStore();
  notesView = ['history', 'labels', 'recordings'].includes(view) ? view : 'today';
  historySequence++;
}
export async function loadDailyNotes() {
  registerDailyNotesEvents(); setDailyNotesRouteDate(dailyNotesRouteDate());
  ensureDailyNotesStore();
  const date = dailyNotesRouteDate(), expected = notesIdentityNow();
  void showSavedNotes(date, expected).catch(() => {});
  void readNoteLabels();
  await readMixedNotes(date);
  if (expected !== notesIdentityNow()) return;
  const historyRoot = document.querySelector('#daily-notes');
  if (notesView === 'history' && (!historyMonth || historyRoot?.dataset.historyLoadedMonth !== historyMonth))
    void loadHistory(historyMonth, historyDate);
}

// Floating composition shares the same entry store and draft journal as the main page.
export function selectedFloatingEntry(store, id, date) {
  const item = id && store?.entry(id);
  return item && item.date === date && !item.deleted ? item : null;
}
export function floatingNotesSnapshot() {
  if (notesIdentity !== notesIdentityNow()) return null;
  const date = dailyNotesToday(), store = entryStores.get(floatingNoteCategory), page = entryStores.get('life')?.page(date);
  const item = selectedFloatingEntry(store, floatingNoteId, floatingNoteDate);
  const entries = [], errors = [];
  for (const category of ['life','work']) {
    const source = entryStores.get(category), current = source?.page(date);
    if (current?.error) errors.push(current.error);
    for (const id of current?.ids || []) {
      const value = source.entry(id);
      if (value && !value.deleted && (value.version || value.localVersion || value.dirty || value.pending)) entries.push(value);
    }
    const legacy = notesStores.get(category)?.page(date);
    if (legacy?.error) errors.push(legacy.error);
    if (legacy && (!legacy.deleted || legacy.dirty || legacy.pending) && (legacy.version || legacy.dirty || legacy.pending))
      entries.push({id:'legacy-'+category,category,
      legacy:true, draft:legacy.dirty ? legacy.draft : legacy.serverText, updatedAt:legacy.updatedAt});
  }
  entries.sort((a,b) => String(a.createdAt || a.localCreatedAt || a.updatedAt || '').localeCompare(
    String(b.createdAt || b.localCreatedAt || b.updatedAt || '')));
  const archived = new Set(notesArchivedLabels.map(row => row.name));
  return {date, page, item, entries, error:errors.join('；'), labels:[...new Set(['生活','工作',...notesLabels])].filter(name => !archived.has(name)),
    labelsVerified:notesLabelsVerified, labelError:notesLabelMessage, draftError:notesDraftError};
}
export async function loadFloatingNotes() {
  if (!state.me) return;
  registerDailyNotesEvents(); ensureDailyNotesStore();
  const date = dailyNotesToday(), expected = notesIdentityNow();
  void readNoteLabels();
  await readMixedNotes(date);
  if (expected === notesIdentityNow()) { floatingNoteEntry(false); paintDailyNotesPage(); }
}
function floatingNoteEntry(create = false) {
  if (!state.me || notesIdentity !== notesIdentityNow() || notesRefreshPaused) return null;
  const date = dailyNotesToday(), store = entryStores.get(floatingNoteCategory);
  if (!store) return null;
  const selected = selectedFloatingEntry(store, floatingNoteId, floatingNoteDate);
  if (selected) return selected;
  const page = store.page(date);
  const candidate = page.ids.map(id => store.entry(id)).find(item => item && !item.version && !item.localVersion &&
    (item.dirty || item.pending || ['unknown','conflict','error','oversize'].includes(item.phase)));
  const item = candidate || (create ? store.start(date) : null);
  if (item) { floatingNoteId = item.id; floatingNoteDate = date; }
  return item;
}
/** Auto sync: an entry is open for editing (unsaved words are covered by hasFloatingNoteDraft). */
export function notesSyncBusy() {
  return notesRefreshPaused || [...document.querySelectorAll('#daily-notes .note-entry-editing')].some(node => !node.closest('[hidden]'));
}
export function hasFloatingNoteDraft() {
  return retainedDrafts().some(item => item.dirty || item.pending || item.phase === 'unknown');
}
export function selectFloatingNote(id, category) {
  if (!['life','work'].includes(category) || notesIdentity !== notesIdentityNow()) return;
  const item = entryStores.get(category)?.entry(id);
  if (!item || item.date !== dailyNotesToday() || item.deleted) return;
  floatingNoteId = id; floatingNoteDate = item.date; floatingNoteCategory = category; paintDailyNotesPage();
}
export function newFloatingNote() {
  floatingNoteId = ''; floatingNoteDate = ''; floatingNoteCategory = 'life';
  floatingNoteEntry(true); paintDailyNotesPage();
}
export function markFloatingNoteComposing(value) {
  floatingComposingId = value ? floatingNoteId : '';
}
export function editFloatingNote(text, composing = false) {
  const item = floatingNoteEntry(true);
  if (item) entryStores.get(item.category).edit(item.id, text, {composing});
}
export function labelFloatingNote(labels) {
  const item = floatingNoteEntry(true);
  if (!item || !notesLabelsVerified) return false;
  return entryStores.get(item.category).relabelDraft(item.id, labels);
}
// The store calls this only for verified server results, including a later receipt check or retry.
function confirmVoiceNote(item, operation) {
  const voice = voiceDrafts.get(item);
  voiceDrafts.delete(item);
  // 删了，或改过字才存上：本机留的原文和原声一起作废，重开后也不会再传。
  if (item.deleted || voice?.held?.id && item.serverText !== voice.text) void recordingLibraryHooks().releaseVoice(item.id, null);
  if (item.deleted || operation.kind !== 'put') { unarchivedVoiceEdits.delete(item); return; }
  if (voice && item.version === 1) {
    voice.warning?.abort();
    if (item.serverText === voice.text) {
      voice.confirmed = true;
      if (voice.held) void Promise.resolve(recordingLibraryHooks().archiveHeld({...voice.held, text:voice.text, noteId:item.id})).catch(() => {});
      void suggestForNote(item, notesLabels);
      return;
    }
    // Keep only the need to notify. Further edits use the ordinary note transport.
    if (voice.held?.blob?.size) unarchivedVoiceEdits.add(item);
  }
  if (item.phase === 'saved' && !item.dirty && !item.pending && !item.composing && unarchivedVoiceEdits.delete(item))
    toast('修改后的文字已保存，原声未归档。');
}

// 语音保存前要先把当天的碎碎念读一遍：页面能不能写、服务器认不认多标签、本机留着的旧草稿要不要摆出来。手机走代理时这几轮
// 读取要五六秒，以前等字定稿了才开始读，人就干等。现在说话一开始、松手那一刻就先读着（prepareVoiceNote），字定稿时
// 多半已经读完，直接发送。读完超过 30 秒、没读成、或者当天那一页读出了错，保存时照旧现读一遍。
// 开始说话时（starting）：正在读、或 3 秒内刚读完就不重读；松手时：20 秒内读过就不重读。一条普通长度的语音只读一遍。
const VOICE_PREPARE_START_MS = 3000, VOICE_PREPARE_REUSE_MS = 20000, VOICE_PREPARE_FRESH_MS = 30000;
let voicePrepared = null;
export function prepareVoiceNote(starting = false) {
  if (!state.me) return;
  const expected = notesIdentityNow(), date = dailyNotesToday(), last = voicePrepared;
  if (last && last.expected === expected && last.date === date && !last.failed &&
      (!last.doneAt || Date.now() - last.doneAt < (starting ? VOICE_PREPARE_START_MS : VOICE_PREPARE_REUSE_MS))) return;
  const entry = {expected, date, doneAt: 0, failed: false};
  voicePrepared = entry;
  entry.promise = (async () => {
    try { registerDailyNotesEvents(); ensureDailyNotesStore(); await readMixedNotes(date); entry.doneAt = Date.now(); }
    catch { entry.failed = true; }
  })();
}
/** 保存前的那次读取：趁说话先读的那份还新、当天那一页也读好了，就用它；不然现读。 */
async function readNotesBeforeVoiceSave(date, expected) {
  const last = voicePrepared;
  if (last && last.expected === expected && last.date === date) {
    await last.promise;
    const page = entryStores.get('life')?.page(date);
    if (!last.failed && Date.now() - last.doneAt < VOICE_PREPARE_FRESH_MS && page?.loaded && !page.error) return;
  }
  await readMixedNotes(date);
}

/** into（可不给）：把这条碎碎念的编号交回去，录音面板存好后要靠它改标签。into.labels 是面板里先选好的标签：
 *  和文字一起放进这一条，第一次保存就带上；留成草稿、断网待同步时也跟着这一条走，不会丢。 */
export async function saveVoiceNote(text, held, expected, warning, into) {
  if (!state.me || expected !== notesIdentityNow()) return;
  registerDailyNotesEvents(); ensureDailyNotesStore();
  const legacy = ensureDailyNotesStore('life', false), store = entryStores.get('life'), date = dailyNotesToday();
  const labels = Array.isArray(into?.labels) ? into.labels : [];
  const item = store.start(date, {transcript:text, id:held?.id, labels});
  if (!item) throw new Error('语音草稿暂不可用。');
  if (into) into.id = item.id;
  const voice = {text, held, warning, confirmed:false};
  voiceDrafts.set(item, voice);
  if (held?.id) await recordingLibraryHooks().linkVoice(held.id, text);
  // This UUID is new. Journal only this entry before any list request, even on a cold page.
  if (!hydrationReady.has(store)) await captureNotesDrafts(legacy, store, 'life', item)?.catch(() => {});
  if (expected !== notesIdentityNow()) return;
  void readNoteLabels();
  try { await readNotesBeforeVoiceSave(date, expected); }
  catch {
    if (expected !== notesIdentityNow()) return;
    notesDraftError = '本机草稿暂不可用，请保持页面打开，先复制原文。';
    paintDailyNotesPage();
    return 'draft';
  }
  if (expected !== notesIdentityNow() || store.entry(item.id) !== item) return;
  if (item.draft !== text || item.labels.join('\n') !== labels.join('\n') || item.pending || item.version || item.localVersion) return 'draft';
  const page = store.page(date);
  if (page.error || !page.loaded || !page.canEdit || notesRefreshPaused) {
    item.phase = 'error';
    item.error = '文字未发送。请联网核对后再发送。';
    paintDailyNotesPage();
    return 'draft';
  }
  item.manualSubmitted = Symbol('note-send');
  await store.save(item.id);
  if (expected !== notesIdentityNow()) return;
  if (item.dirty || item.pending || item.deleted) return 'draft';
  if (item.localBacked) return item.localQueued ? 'queued' : 'cached';
  return voice.confirmed && item.phase === 'saved' ? 'saved' : 'draft';
}

/** 说话按钮在编辑框那一行。刚点开「写一条」就去说话的，存好后编辑框还空着：收起来（等于点一下「取消」），
 *  让刚存的那条露出来。编辑框里写了字、选了标签，或者是在改旧的一条，就不动。 */
export function collapseBlankNoteEditor() {
  const category = dailyNotesRouteCategory(), date = dailyNotesRouteDate();
  const {active, revision} = editorViews.page(category, date);
  const item = active && active !== 'legacy' ? entryStores.get(category)?.entry(active) : null;
  if (!item || item.version || item.localVersion || item.pending || item.composing || item.draft.trim() || item.labels.length) return;
  editorViews.requestCollapse(category, date, active, revision, {explicit: true}); paintDailyNotesPage();
}

// A replay after a lost response uses the same entry ID and save receipt.
export async function saveRecordedNote(id, text, date) {
  const saved = await apiNetwork('/note-entries/' + encodeURIComponent(id), { method: 'PUT',
    headers: { 'X-Note-Labels-Version': '3' }, body: { category: 'life', date, text, labels: [], version: 0, save_id: id } });
  if (saved?.id !== id || saved?.text !== text || !(saved?.version >= 1)) throw new Error('碎碎念还没存好。');
  void loadFloatingNotes().then(() => suggestForNote({ ...saved, serverText: text }, notesLabels)).catch(() => {});
}

/** 录音库刚把一条随手记写进碎碎念：页面马上重读，再像语音碎碎念一样请 AI 看一眼。 */
export async function showRecordedNote(id) {
  const expected = notesIdentityNow();
  await loadFloatingNotes();
  if (expected !== notesIdentityNow()) return;
  const item = entryStores.get('life')?.entry(id);
  if (item) void suggestForNote(item, notesLabels);
}

export async function sendFloatingNote() {
  const item = floatingNoteEntry(false), store = item && entryStores.get(item.category);
  if (!item || !store || item.date !== dailyNotesToday()) return;
  const selectedId = floatingNoteId, selectedDate = floatingNoteDate, selectedCategory = floatingNoteCategory;
  item.manualSubmitted = Symbol('note-send');
  await store.save(item.id);
  if (item.phase === 'saved' && !item.dirty) void suggestForNote(item, notesLabels);
  if (floatingNoteId === selectedId && floatingNoteDate === selectedDate && floatingNoteCategory === selectedCategory &&
      !item.dirty && !item.pending && ['saved','queued','cached'].includes(item.phase)) {
    floatingNoteId = ''; floatingNoteDate = ''; floatingNoteCategory = 'life';
  }
  paintDailyNotesPage();
}
export async function checkFloatingNote(retry = false) {
  const item = floatingNoteEntry(false), store = item && entryStores.get(item.category);
  if (!item || !store) return;
  if (retry) await store.retryPending(item.id); else if (item.phase === 'unknown') await store.reconcile(item.id);
  paintDailyNotesPage();
}
