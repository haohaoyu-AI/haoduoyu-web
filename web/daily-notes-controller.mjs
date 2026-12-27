import {api, apiNetwork} from './core/api.mjs';
import {icon, setSortButton} from './core/dom.mjs';
import {notesOrderKey, savedOrder, saveOrder} from './core/sort-order.mjs';
import {labelMatches, paintPinShortcuts, pinButton, prunePins, readPins, togglePin} from './note-label-pins.mjs';
import {state, runtime} from './core/state.mjs';
import {dismissMicDenied, dismissVoiceSaved, recordingLibraryHooks} from './recording-hooks.mjs';
import {syncRecordBar} from './record-bar.mjs';
import {toast} from './ui/toast.mjs';
import {isMobileLayout, updateRoute} from './core/router.mjs';
import {renderShell, syncLibraryHeading} from './controller.mjs';
import {createDailyNotesStore, dailyNotesRouteDate, dailyNotesToday,
  setDailyNotesRouteDate, validDailyNotesDate, dailyNotesRouteCategory, setDailyNotesRouteCategory} from './core/daily-notes-state.mjs';
import {createNoteEntriesStore, validCustomNoteLabel, validNoteLabel} from './core/note-entries-state.mjs';
import {checkedNoteMonth, coalesceNoteMonthFlight, noteMonthWeeks, shiftNoteMonth, validNoteMonth} from './core/notes-month.mjs';
import {createNotesEditorView, noteDraftNeedsAttention} from './core/notes-editor-view.mjs';
import {paintNoteEntries, IDEA_LABEL} from './pages/daily-notes.mjs';
import {configureDeletedNotes, noteWasDeleted, openDeletedNotes, paintDeletedEntry} from './pages/daily-notes-deleted.mjs';
import {openNoteTodo} from './pages/ideas.mjs';
import {closePopover, popover} from './ui/popover.mjs';
import {paintBodySummary} from './body-summary-controller.mjs';
import {registerLongPress} from './notes-long-press.mjs';
import {noteActions, notePreview, revealNoteText} from './notes-preview.mjs';
import {cardLabels, historyModeFor, noteCardKind, paintNoteCards, rememberHistoryMode} from './notes-cards.mjs';
import {renderLogin} from './pages/login.mjs';
import {getOfflineRuntime, onOfflineRuntime} from './offline/runtime.mjs';
import {identityFingerprint} from './offline/cache.mjs';
import {answeredFromPhone, countPageRead, isPhoneAnswer} from './core/page-reads.mjs';
import {keepLabelNames, keepNotesAnswer, savedLabelNames, savedNotesOf, withKeptLabels} from './notes-phone-copy.mjs';
import {isLocalDocument} from './offline/document.mjs';
import {registerConflictDraftGuard, createNoteConflictDraftGuard} from './offline/conflict-draft-guards.mjs';
import {actOnNoteSuggestion, setNoteSuggestRepaint, suggestForNote} from './pages/note-suggest.mjs';
import {actOnLabelBackfill, findOldNotes, paintLabelBackfill, setLabelBackfillRepaint} from './pages/label-backfill.mjs';
import {createDraftRevisionTracker, createEntryRecoveryGuard} from './offline/retained-drafts.mjs';
import {configurePendingDrafts, paintPendingDrafts, pendingDraftShown, scheduleDraftCleanup} from './notes-pending-drafts.mjs';

let notesStore, entryStore, notesIdentity = '', notesEventsRegistered = false,
  notesConfirmDate = '', notesConfirmEntry = '', notesActiveCategory = '', notesRefreshPaused = false,
  notesDraftError = '', notesDraftRevision = 0;
let notesView = 'today', historyMonth = '', historyDate = '', historyDays = new Map(), historySequence = 0;
// 相邻月份的记录只给「按周」卡片数跨月的周和上周用，只读、按月缓存。
let historyNeighbors = new Map();
// 时间轴、卡片和两种排序共用已翻到的月份。切换视图不改变统计范围。
let historyExtra = new Map(), historyPaging = {loading:'', misses:0, error:''}, historyObserver = null;
let historyLinks = new Map(), historyExpanded = new Set(), historyLabel = '';
let scoreByDate = new Map();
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

const draftFields = ['id', 'date', 'draft', 'version', 'serverText', 'contentHash', 'label', 'labels', 'labelKnown', 'createdAt', 'updatedAt', 'dirty',
  'phase', 'pending', 'remote', 'deleted', 'localVersion', 'durableText', 'localBacked', 'localQueued', 'recoveredBaseline'];
const hydrationReady = new WeakSet();
// 旧草稿还没摆好时就动过手的那几条：先单独记进本机，关掉页面也不丢。
const touchedEarly = new WeakSet();
const entryIdentities = new WeakMap();
const entryDraftRevision = createDraftRevisionTracker();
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
  // 旧格式的逐日碎碎念只读，没有能写的草稿：以前读失败一次也会记一份空「草稿」，而且永远不删，越积越多，不再记。
  const early = !fresh && !hydrationReady.has(entries), rows = [], kind = 'note_entry';
  for (const item of entries.entries.values()) {
    if (fresh && item !== fresh) continue;
    if (early) {
      if (item.recoveredBaseline || !item.dirty && !item.pending && !touchedEarly.has(item)) continue;
      touchedEarly.add(item);
    }
    if (item.discarding) continue;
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
// 以前每次打开都把别的页面留下的备份摆回编辑区、等主人一条条核对，核对完也不删，越积越多。现在交给后台清理
// （notes-pending-drafts.mjs）：网站上已有的删掉，没有的补传，剩下的收进「n 条待上传」。这里只把本页的草稿记进本机。
async function hydrateNotesDrafts(legacy, entries, category) {
  const offline = getOfflineRuntime(), expected = entryIdentities.get(entries);
  if (!offline || expected !== notesIdentityNow()) return;
  hydrationReady.add(entries); await captureNotesDrafts(legacy, entries, category);
  if (expected !== notesIdentityNow()) return;
  configurePendingDrafts(pendingDraftHooks); scheduleDraftCleanup(); void paintPendingDrafts();
}
const pendingDraftHooks = {
  identity: () => state.me?.id && getOfflineRuntime()?.state.scope ? notesIdentityNow() : '',
  async actor() {
    const offline = getOfflineRuntime();
    if (offline?.state.scope && !offline.state.verifiedScope && offline.verifyDraftScope) await offline.verifyDraftScope();
    return offline ? verifiedDraftActor(offline) : '';
  },
  // 这一页正在写、正在发的那条先不动，等它自己存好。
  inUse: id => [...entryStores.values()].some(store => {
    const item = store.entry(id);
    return Boolean(item && (noteDraftNeedsAttention(item) || item.composing || item.discarding || item.loading));
  }),
  // 补传上去的条目：已经读过的那一天重读一次，页面上马上看得到。
  uploaded(list) {
    if (notesIdentity !== notesIdentityNow()) return;
    for (const key of new Set(list.map(row => row.category + '|' + row.date))) {
      const [category, date] = key.split('|'), store = entryStores.get(category);
      if (store?.pages.get(date)?.loaded) void store.read(date);
    }
    // 语音记的：字上了网站，手机里留着的原声跟着归档（字还没上网站时被搁下的，也再试这一次）。
    for (const {id} of list) void Promise.resolve(recordingLibraryHooks().flushVoices(id)).catch(() => {});
  },
  // 删掉的是一条从没存上网站的新条、手机里也没有它别的备份了：留着的原声一起作废，和在编辑框里删掉没发的一样。
  async discarded(row) {
    const offline = getOfflineRuntime();
    if (row?.kind !== 'note_entry' || row.version !== 0 || !offline) return;
    const left = await offline.retainedDraftRecords('note_entry').catch(() => null);
    if (left && !left.some(record => record.data?.id === row.id)) await recordingLibraryHooks().releaseVoice(row.id, null);
  },
  root: () => notesVisible() ? document.querySelector('#daily-notes') : null
};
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
    loadEntry: (id, {organized} = {}) => organized || noteRead('/note-entries/' + encodeURIComponent(id)),
    loadOperation: id => noteRequest('/note-entries/operations/' + encodeURIComponent(id)),
    put: (id, body, options) => {
      // Losing a v3 PUT response must keep the original save_id for receipt verification.
      const voice = voiceDrafts.has(entries.entry(id)), write = voice ? noteRequest : noteWrite;
      // 主人在编辑框里亲手发的新一条「阿雅，…」：告诉网站这是本人交办。语音直存、补发、改旧的都不带。
      const item = entries.entry(id), asked = !voice && body.version === 0 && item?.ayahSend && item.ayahSend === item.manualSubmitted;
      return write('/note-entries/' + encodeURIComponent(id), {...options, method: 'PUT', body,
        ...(asked ? {headers: {'X-Ayah-Request': '1'}} : {}), ...(voice ? {recentV3: true} : {})});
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
        void paintPendingDrafts();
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
      void paintPendingDrafts();
    },
    onChange: changed, onSaved: (date, confirmed, proof) => noteSaved(expected, confirmed, proof, changed)
  });
  stores.entries = entries;
  return stores;
}
function noteSaved(expected, confirmed, proof, changed) {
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
  changed();
  // 「待上传」里正好有这一条的旧备份：存好后马上再核对一次，网站上有了就清掉。
  if (confirmed && pendingDraftShown(confirmed.id)) scheduleDraftCleanup(1000, true);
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
    if (!same) { notesView = 'today'; historyMonth = ''; historyDate = ''; historyLabel = ''; notesSelectedLabel = '生活'; }
    historyDays = new Map(); historySequence++; historyActiveLoad = null;
    historyNeighbors = new Map(); scoreByDate = new Map(); resetHistoryRange();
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
  const [names, ...found] = await Promise.all([savedLabelNames(scope), ...categories.map(category => savedNotesOf(scope, category, date))]);
  if (!current()) return;
  if (names && !notesLabelsVerified && !notesLabels.length) { notesLabels = names.names; notesArchivedLabels = names.archived; }
  categories.forEach((category, index) => {
    const {legacy, list} = found[index];
    // 存的东西读不通就当没有，等网站的。
    try { if (legacy) notesStores.get(category).showSaved(date, legacy); } catch {}
    try { if (list) entryStores.get(category).showSaved(date, list); } catch {}
  });
}
async function readMixedNotes(date) {
  const expected = notesIdentityNow();
  ensureDailyNotesStore();
  for (const category of ['life', 'work']) ensureDailyNotesStore(category, false);
  const pairs = ['life', 'work'].map(category => ({category, legacy: notesStores.get(category), entries: entryStores.get(category)}));
  await Promise.all(pairs.flatMap(({legacy, entries}) => [legacy.read(date), entries.read(date)]));
  if (expected !== notesIdentityNow()) return;
  await Promise.all(pairs.map(({category, legacy, entries}) => hydrateNotesDrafts(legacy, entries, category)));
  if (expected === notesIdentityNow() && date === dailyNotesRouteDate()) paintDailyNotesPage();
}
function retainedDrafts() {
  const result = [];
  // 旧格式的逐日碎碎念只读：那天读不到（phase 'error'）不算草稿，真有没存的字才算。
  for (const [category, store] of notesStores) for (const item of store.pages.values()) {
    if (item.dirty || item.pending) result.push({category, ...item});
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
  const history = root.querySelector('#notes-history');
  // 今日与时间轴常有同一条。只让当前页挂操作，离线切回时也可沿用先前读到的列表。
  if (history.hidden === (notesView === 'history')) {
    history.hidden = notesView !== 'history';
    if (history.hidden) for (const slot of history.querySelectorAll('[data-note-actions-for]')) slot.remove();
    else for (const row of history.querySelectorAll('[data-history-entry^="note-entry:"]'))
      noteActions(row, row.dataset.historyEntry.slice('note-entry:'.length));
  }
  root.querySelector('#notes-labels').hidden = notesView !== 'labels';
  const library = root.querySelector('#notes-recordings');
  if (library) library.hidden = !libraryOn;
  syncLibraryHeading(libraryOn);
  for (const link of document.querySelectorAll('.library-link, .nav-list [data-nav="notes"], .mobile-nav [data-nav="notes"]')) {
    const current = link.classList.contains('library-link') === libraryOn;
    link.classList.toggle('active', current);
    if (current) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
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
    editing: notesView === 'recordings' || notesView === 'today' && !root.querySelector('#notes-composer').hidden});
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
// 打分、小标题和近 7 天的小折线 2026-12-16 挪到日记页（web/diary-meta.mjs），这里只留时间轴上显示的分（scoreByDate）。
const noteClock = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function monthTime(value) {
  return value && Number.isFinite(Date.parse(value)) ? noteClock.format(new Date(value)) : '';
}
function monthOptions(select, values, current, allLabel) {
  select.replaceChildren(...values.map(value => {
    const option=document.createElement('option'); option.value=value; option.textContent=value || allLabel; return option;
  }));
  select.value = values.includes(current) ? current : '';
}
const WEEKDAYS = ['周日','周一','周二','周三','周四','周五','周六'];
function dayTitle(date, today = dailyNotesToday()) {
  const year = date.slice(0,4) === today.slice(0,4) ? '' : date.slice(0,4) + '年';
  return year + `${Number(date.slice(5,7))}月${Number(date.slice(8))}日 ${WEEKDAYS[new Date(date + 'T00:00:00Z').getUTCDay()]}`;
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
/** 阅读页保留完整原文。长按单条可去标签，旧逐日记录只读。 */
function markUnlabel(element, row, date) {
  if (row.source !== 'note_entry' || !cardLabels(row).length) return;
  element.dataset.unlabelId = row.entity_id; element.dataset.unlabelDate = date;
}
function historyCard(row, date, preview = false) {
  const article = node('article', 'notes-read-entry');
  article.dataset.historyEntry = row.entity_id;
  markUnlabel(article, row, date);
  const head = node('span', 'notes-read-head');
  head.append(node('span', 'notes-read-time', monthTime(row.updated_at)), node('span', 'notes-read-tags', rowLabels(row).join(' · ')));
  const body = node(preview ? 'span' : 'div', preview ? 'notes-tl-preview' : 'notes-read-text', row.text);
  if (preview) {
    const button = node('button', 'notes-card-open');
    button.type = 'button'; button.dataset.historyOpen = date; button.dataset.historyItem = row.entity_id;
    button.append(body, head);
    article.append(button);
    notePreview(body, {after:button, open:historyExpanded.has(row.entity_id),
      change:value => value ? historyExpanded.add(row.entity_id) : historyExpanded.delete(row.entity_id)});
  } else article.append(head, body);
  if (row.source === 'note_entry') noteActions(article, row.entity_id.replace(/^note-entry:/, ''));
  return article;
}
function timelineDay(date, items) {
  const day = node('section', 'notes-tl-day'), when = node('button', 'notes-tl-date');
  when.type = 'button'; when.dataset.historyOpen = date;
  when.setAttribute('aria-label', dayLine(date, items.length) + '，打开这一天');
  when.append(node('span', 'notes-tl-num', String(Number(date.slice(8)))), node('span', 'notes-tl-week', dayTitle(date).split(' ')[1]));
  const card = node('div', 'notes-tl-card');
  card.append(...items.map(row => historyCard(row, date, true)));
  const score = scoreByDate.get(date);
  if (items.length > 1 || score) {
    const foot = node('button', 'notes-tl-foot', [items.length + ' 条', score ? score + '分' : ''].filter(Boolean).join(' · '));
    foot.type = 'button'; foot.dataset.historyOpen = date;
    card.append(foot);
  }
  const editable = items.filter(row => row.source === 'note_entry' && cardLabels(row).length);
  if (editable.length) { when.dataset.unlabelIds = editable.map(row => row.entity_id).join(' '); when.dataset.unlabelDate = date; }
  day.append(when, node('span', 'notes-tl-dot'), card);
  return day;
}
function paintTimeline(list, shown, order, open, backTo, days, sources) {
  const direction = order === 'asc' ? 1 : -1;
  if (open) {
    const rows = (days.get(open) || []).filter(shown).sort(byTime(1));
    const back = node('button', 'notes-read-back', '← 返回' + backTo); back.type = 'button'; back.dataset.historyBack = '1';
    const hint = rows.some(row => row.source === 'note_entry' && cardLabels(row).length) ?
      [node('p', 'notes-read-hint', '标签加错了？长按那一条（电脑上右键）可以去掉标签。')] : [];
    list.replaceChildren(back, node('h3', 'notes-read-title', dayLine(open, rows.length)), ...hint, ...rows.map(row => historyCard(row, open)));
    return;
  }
  const wrap = node('div', 'notes-tl');
  for (const [month, monthDays] of [...sources].sort(([a],[b]) => direction * a.localeCompare(b))) {
    const groups = [...monthDays.entries()].sort(([a], [b]) => direction * a.localeCompare(b))
      .map(([date, items]) => [date, items.filter(shown).sort(byTime(1))]).filter(([, items]) => items.length);
    if (!groups.length) continue;
    if (sources.size > 1) wrap.append(node('h3', 'notes-tl-month', monthTitle(month)));
    wrap.append(...groups.map(([date, items]) => timelineDay(date, items)));
  }
  list.replaceChildren(wrap);
}

const monthTitle = month => `${Number(month.slice(0, 4))}年${Number(month.slice(5))}月`;
const monthRequest = month => apiNetwork('/note-entries/month?month=' + encodeURIComponent(month),
  {headers:{'X-Note-Labels-Version':'3', 'X-Note-Neighbors':'1'}});
function monthLinks(data, month) {
  const {previous, next} = data.neighbors || {};
  if ((previous === null || validNoteMonth(previous) && previous < month) &&
      (next === null || validNoteMonth(next) && next > month)) return data.neighbors;
  return null; // 旧网站没有边界信息时仍可手动翻月，不猜历史尽头。
}
function adjacentMonth(month, direction) {
  const links = historyLinks.get(month);
  if (links) return links[direction];
  try { return shiftNoteMonth(month, direction === 'previous' ? -1 : 1); } catch { return null; }
}
function resetHistoryRange() {
  historyObserver?.disconnect(); historyObserver = null;
  historyExtra = new Map(); historyLinks = new Map(); historyExpanded = new Set();
  historyPaging = {loading:'', misses:0, error:''};
}
function continuation(order) {
  const months = [historyMonth, ...historyExtra.keys()].sort();
  const last = order === 'asc' ? months.at(-1) : months[0];
  return {last, next:adjacentMonth(last, order === 'asc' ? 'next' : 'previous')};
}
function historyFooter(list, order) {
  const foot = node('div', 'notes-tl-more'), state = historyPaging;
  const {last, next} = continuation(order);
  if (!next) { foot.append(node('p', '', order === 'asc' ? '没有更新的记录了。' : '更早没有记录了。')); return foot; }
  if (state.loading) { foot.append(node('p', 'hdy-wait', '正在读 ' + monthTitle(state.loading) + '…')); return foot; }
  if (state.error) foot.append(node('p', '', state.error));
  const button = node('button', 'btn text', (state.error ? '重试 · ' : '继续看 ') + monthTitle(next));
  button.type = 'button'; button.dataset.historyOlder = '1'; foot.append(button);
  // 筛选很稀疏时交给用户决定是否继续，避免一次打开把每个月都读一遍。
  if (historyLinks.get(last) && !state.error && state.misses < 2 && typeof IntersectionObserver === 'function') {
    historyObserver = new IntersectionObserver(entries => {
      if (foot.isConnected && entries.some(entry => entry.isIntersecting)) void loadMoreMonths(list.closest('#daily-notes'));
    }, {rootMargin: '160px 0px'});
    historyObserver.observe(foot);
  }
  return foot;
}
function liveNotesRoot(root) {
  return root.isConnected ? root : globalThis.document?.querySelector?.('#daily-notes') || null;
}
async function loadMoreMonths(root) {
  const state = historyPaging;
  if (!root || !notesVisible() || notesView !== 'history' || state.loading) return;
  const {next:target} = continuation(root.querySelector('[data-history-order]').dataset.historyOrder);
  if (!target) return;
  const expected = notesIdentityNow(), same = () => state === historyPaging && expected === notesIdentityNow();
  state.loading = target; state.error = '';
  const foot = root.querySelector('.notes-tl-more');
  if (foot) foot.replaceChildren(node('p', 'hdy-wait', '正在读 ' + monthTitle(target) + '…'));
  try {
    const value = await monthRequest(target);
    if (!same()) return;
    const days = checkedNoteMonth(value, target);
    historyLinks.set(target, monthLinks(value, target));
    if (days.size) {
      try {
        const scored = await api('/daily-scores?month=' + encodeURIComponent(target));
        if (same() && scored?.month === target && Array.isArray(scored.items)) for (const item of scored.items) scoreByDate.set(item.date, item.score);
      } catch { /* 分数读不到也照样显示碎碎念。 */ }
    }
    if (!same()) return;
    historyExtra.set(target, days);
    state.misses = [...days.values()].some(items => items.some(row => labelMatches(rowLabels(row), historyLabel))) ? 0 : state.misses + 1;
  } catch (error) {
    if (same()) state.error = monthTitle(target) + '读取失败：' + (error.message || '请联网重试。');
  } finally {
    if (same()) state.loading = '';
    const live = liveNotesRoot(root);
    if (same() && notesVisible() && notesView === 'history' && live) paintHistoryRows(live);
  }
}
function neighborMonths(month) {
  const today = dailyNotesToday().slice(0, 7);
  return [-1, 1].flatMap(delta => {
    try { return [shiftNoteMonth(month, delta)]; } catch { return []; }
  }).filter(value => value <= today);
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
function paintHistoryCards(root, list, label, rows, order, sources) {
  const knownMonths = new Set(sources.keys()), monthDays = new Map([...sources.values()].flatMap(days => [...days]));
  const weekly = noteCardKind(label) === 'weekly';
  const relevant = new Set(rows.filter(row => weekly || !label && rowLabels(row).some(tag => noteCardKind(tag) === 'weekly'))
    .map(row => row.date.slice(0, 7)));
  if (weekly) relevant.add(historyMonth);
  const missing = new Set();
  for (const month of relevant) {
    for (const neighbor of neighborMonths(month)) {
      if (knownMonths.has(neighbor)) continue;
      const links = historyLinks.get(month);
      if (links && (neighbor < month ? links.previous : links.next) !== neighbor) {
        knownMonths.add(neighbor); continue;
      }
      if (!historyNeighbors.has(neighbor)) missing.add(neighbor);
      const days = historyNeighbors.get(neighbor);
      if (days instanceof Map) {
        knownMonths.add(neighbor);
        for (const [date, items] of days) monthDays.set(date, items);
      }
    }
  }
  if (missing.size) void loadHistoryNeighbors(root, [...missing]);
  const today = dailyNotesToday();
  paintNoteCards(list, {label, rows, monthDays, knownMonths, months:[...sources.keys()], today, order,
    dayTitle:date => dayTitle(date, today), time:monthTime, labels:rowLabels, mark:markUnlabel, expanded:historyExpanded});
}
function paintHistoryRows(root) {
  historyObserver?.disconnect(); historyObserver = null;
  const sources = new Map([[historyMonth,historyDays], ...historyExtra]);
  const all = [...sources.values()].flatMap(days => [...days].flatMap(([date, items]) => items.map(item => ({...item, date}))));
  const select = root.querySelector('#notes-history-label');
  const label = select.value || historyLabel;
  const labels = new Set(['','生活','工作', ...notesLabels, ...readPins(), ...all.flatMap(rowLabels), label]);
  for (const name of labels) {
    const parts = name.split('/');
    while (parts.length > 1) { parts.pop(); if (parts.join('/')) labels.add(parts.join('/')); }
  }
  monthOptions(select, [...labels], label, '全部标签');
  historyLabel = label;
  select.parentElement.dataset.picked = label || '全部';
  const mode = historyModeFor();
  paintBodySummary(root, mode === 'timeline' ? label : '');
  historyDate = root.querySelector('#notes-history-date').value;
  const list = root.querySelector('#notes-history-list');
  const shown = item => labelMatches(rowLabels(item), label), rows = all.filter(shown);
  const order = root.dataset.historySort === 'asc' || !root.dataset.historySort && savedOrder(notesOrderKey) === 'asc' ? 'asc' : 'desc';
  const orderButton = root.querySelector('[data-history-order]');
  orderButton.dataset.historyOrder = order; setSortButton(orderButton, order);
  const date = root.dataset.historyOpenDay || '';
  const days = sources.get(date.slice(0, 7)) || historyNeighbors.get(date.slice(0, 7));
  const open = days instanceof Map && days.has(date) ? date : '';
  orderButton.hidden = Boolean(open);
  const modeSwitch = root.querySelector('.notes-mode-switch');
  if (modeSwitch) {
    modeSwitch.hidden = Boolean(open);
    for (const button of modeSwitch.querySelectorAll('[data-history-mode]'))
      button.setAttribute('aria-pressed', String(button.dataset.historyMode === mode));
  }
  const cards = mode === 'cards';
  if (cards && !open) paintHistoryCards(root, list, label, rows, order, sources);
  else {
    const group = root.dataset.openLabel;
    const match = cards && open && group ? item => labelMatches(rowLabels(item), group) : shown;
    paintTimeline(list, match, order, open, cards ? '卡片' : '时间轴', days, sources);
  }
  if (!open) list.append(historyFooter(list, order));
  const months = [...sources.keys()].sort();
  const span = (months.length > 1 ? monthTitle(months[0]) + '至' : '') + monthTitle(months.at(-1));
  root.querySelector('#notes-history-summary').textContent = span + (label ? '「' + label + '」' : '') + '共 ' + rows.length + ' 条';
  root.querySelector('#notes-history-status').textContent = rows.length ? '' :
    label ? '这段时间还没找到这个标签。' : '这段时间没有已同步的记录，待同步的内容请到当天查看。';
}
function applyHistoryMonth(root, month, days, chosenDate, links) {
  const weeks = noteMonthWeeks(month), dates = weeks.flat().filter(Boolean);
  const dateSelect = root.querySelector('#notes-history-date'), oldDate = dateSelect.value;
  const picked = dates.includes(chosenDate) ? chosenDate : dates.includes(oldDate) ? oldDate : dates[0];
  // Opening a month on a day without notes would show an empty list; start on the latest day that has some instead.
  const withNotes = dates.filter(date => (days.get(date) || []).length);
  const selected = (days.get(picked) || []).length || !withNotes.length ? picked :
    withNotes.filter(date => date <= picked).at(-1) || withNotes[0];
  if (historyMonth !== month) {
    root.dataset.historyOpenDay = ''; resetHistoryRange();
  }
  if (historyDays !== days) historyNeighbors = new Map();
  historyMonth = month; historyDays = days;
  historyLinks.set(month, links);
  root.querySelector('#notes-month-caption').textContent = month.replace('-', '.');
  for (const action of ['prev', 'next']) {
    const button = root.querySelector('[data-notes-month="' + action + '"]');
    const target = adjacentMonth(month, action === 'prev' ? 'previous' : 'next');
    button.disabled = !target;
    button.title = target ? '跳到' + monthTitle(target) : (action === 'prev' ? '没有更早的记录' : '没有更新的记录');
  }
  root.dataset.historyLoadedMonth = month;
  const picker = root.querySelector('#notes-history-month');
  picker.value = month;
  if (picker.type === 'text') {
    picker.parentElement.classList.add('notes-month-text');
    picker.placeholder = '年-月';
  }
  monthOptions(dateSelect, dates, selected, '');
  monthOptions(root.querySelector('#notes-history-week'), ['', ...weeks.map((_, index) => String(index + 1))], '', '全部周次');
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
    const value = await monthRequest(target);
    const days = checkedNoteMonth(value, target); if (!active()) return;
    try {
      const scored = await api('/daily-scores?month=' + encodeURIComponent(target));
      if (active() && scored?.month === target && Array.isArray(scored.items))
        for (const item of scored.items) scoreByDate.set(item.date, item.score);
    } catch { /* 月份分数缺失时仍显示碎碎念。 */ }
    if (!active()) return;
    applyHistoryMonth(root, target, days, historyActiveLoad.chosenDate || historyDate || dailyNotesRouteDate(), monthLinks(value, target));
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
      root.dataset.historyOpenDay = ''; historyLabel = event.target.value; historyPaging.misses = 0;
      paintHistoryRows(root); paintPinShortcuts(root.querySelector('#notes-pin-shortcuts'), event.target.value);
    }
    else if (notesVisible() && event.target.id === 'notes-history-month' && validNoteMonth(event.target.value)) void loadHistory(event.target.value);

  });
}
// 恢复好的那条：扔掉页面上记着「已删除」的旧样子，重读那一天。
const deletedNoteHooks = {
  identity: notesIdentityNow,
  root: () => notesVisible() ? document.querySelector('#daily-notes') : null,
  async restored({id, category, date}) {
    const store = entryStores.get(category), item = store?.entry(id), page = store?.pages.get(date);
    if (item?.deleted && !item.pending && !item.dirty) {
      if (page) page.ids = page.ids.filter(value => value !== id);
      store.entries.delete(id);
    }
    if (page?.loaded) await store.read(date);
    if (notesVisible() && notesView === 'history' && historyMonth) await loadHistory(historyMonth, historyDate);
  }
};
async function handleEntryAction(target, entries) {
  const id = target.closest('[data-note-entry]')?.dataset.noteEntry, item = entries.entry(id);
  if (!item) return;
  const action = target.dataset.noteEntryAction;
  // 卡片上的小垃圾桶和编辑框里的删除走同一套确认、删除、撤销；只是键盘焦点跟着走，问的时候停在「取消」上。
  const onCard = Boolean(target.closest('.note-entry-saved'));
  if (action === 'edit') { if (notesConfirmEntry === id) notesConfirmEntry = ''; openEditor(id); }
  else if (action === 'save') {
    const attempt = Symbol('note-send'); item.manualSubmitted = attempt;
    item.ayahSend = /^阿雅[，,]/.test(item.draft) ? attempt : null;
    const category = dailyNotesRouteCategory(), date = dailyNotesRouteDate();
    const revision = editorViews.page(category, date).revision;
    try { await entries.save(id); } finally { item.ayahSend = null; }
    if (item.phase === 'saved' && !item.dirty) void suggestForNote(item, notesLabels);
    if (!item.dirty && !item.pending && ['saved', 'queued', 'cached'].includes(item.phase)) {
      editorViews.requestCollapse(category, date, id, revision, {explicit:true});
    }
    paintDailyNotesPage();
  }
  else if (action === 'restore') await entries.restoreEntry(id);
  else if (action === 'delete') { notesConfirmEntry = id; paintDailyNotesPage(); if (onCard) focusNoteCard(id, 'cancel-delete'); }
  else if (action === 'cancel-delete') { notesConfirmEntry = ''; paintDailyNotesPage(); if (onCard) focusNoteCard(id, 'delete'); }
  else if (action === 'confirm-delete') {
    const view = editorViews.page(item.category, item.date), revision = view.revision;
    const saved = Boolean(item.version || item.localVersion); // 从没发出去过的草稿，网站上没有，删了就没有「撤销」
    notesConfirmEntry = ''; await entries.deleteEntry(id);
    if (saved && item.deleted && !item.pending) noteWasDeleted(item);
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
function focusNoteCard(id, action) {
  const card = [...document.querySelectorAll('#daily-notes .note-entry-saved')].find(node => node.dataset.noteEntry === id);
  card?.querySelector('[data-note-entry-action="' + action + '"]')?.focus?.({preventScroll:false});
}
/** Timeline open/back and sort order. Returns whether the click was one of these. */
// Page state lives in data-history-sort / data-history-open-day so the root never matches the button selectors below.
function historyViewClick(root, target) {
  const {historyOpen, historyBack, historyOrder, historyMode} = target.dataset;
  if (!historyOpen && !historyBack && !historyOrder && !historyMode) return false;
  if (historyMode) rememberHistoryMode(historyMode);
  if (historyOpen) {
    root.dataset.openLabel = target.closest('[data-card-label]')?.dataset.cardLabel || '';
    root.dataset.historyItemKey = target.dataset.historyItem || '';
    root.dataset.historyItemTop = String(target.getBoundingClientRect().top);
  }
  const previousDay = /^\d{4}-\d{2}-\d{2}$/.test(root.dataset.historyOpenDay || '') ? root.dataset.historyOpenDay : '';
  if (historyOpen || historyBack) root.dataset.historyOpenDay = historyOpen || '';
  if (historyOrder) {
    root.dataset.historySort = saveOrder(notesOrderKey, historyOrder === 'asc' ? 'desc' : 'asc');
    historyPaging.misses = 0; historyPaging.error = '';
  }
  if (historyMonth) paintHistoryRows(root);
  const key = root.dataset.historyItemKey;
  const day = historyBack && previousDay ? root.querySelector(key ? '[data-history-item="' + CSS.escape(key) + '"]' :
    '#notes-history-list [data-history-open="' + previousDay + '"]') : null;
  if (day) {
    window.scrollBy({top:day.getBoundingClientRect().top - Number(root.dataset.historyItemTop), behavior:'instant'});
    day.focus({preventScroll:true});
  } else if (historyOpen || historyBack) {
    const entry = key && root.querySelector('[data-history-entry="' + CSS.escape(key) + '"]');
    (entry || root.querySelector('#notes-history-list'))?.scrollIntoView?.({block:entry ? 'center' : 'start'});
  }
  return true;
}
// 点置顶按钮：切到时间轴，只看这个标签。
async function openPinnedLabel(root, name) {
  const select = root.querySelector('#notes-history-label');
  if (![...select.options].some(option => option.value === name)) {
    const option = document.createElement('option'); option.value = name; option.textContent = name; select.append(option);
  }
  select.value = name; historyLabel = name; historyPaging.misses = 0; root.dataset.historyOpenDay = ''; notesView = 'history'; historySequence++;
  paintDailyNotesPage(); await loadHistory();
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
    '[data-note-entry-action],[data-notes-view],[data-notes-month],' +
    '[data-history-order],[data-history-mode],[data-history-open],[data-history-back],[data-pin-label]');
  if (!target && tapToEdit(event, root)) return;
  if (!target || !root?.contains(target)) return;
  event.preventDefault();
  if (target.dataset.dailyScore) { await saveDailyScore(dailyNotesRouteDate(), Number(target.dataset.dailyScore)); return; }
  if (historyViewClick(root, target)) return;
  if (target.dataset.notesMonth) {
    const month = historyMonth || dailyNotesToday().slice(0, 7);
    const adjacent = adjacentMonth(month, target.dataset.notesMonth === 'prev' ? 'previous' : 'next');
    if (adjacent) await loadHistory(adjacent);
    return;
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
  else if (action === 'recent-deleted') await openDeletedNotes();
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
      event.preventDefault(); historyPaging.misses = 0; historyPaging.error = ''; void loadMoreMonths(older.closest('#daily-notes')); return;
    }
    const drop = event.target.closest('[data-unlabel-name]');
    if (drop) { event.preventDefault(); closePopover({restoreFocus:false}); void dropHistoryLabel(drop); }
  });
  registerLongPress('#daily-notes :is([data-unlabel-id],[data-unlabel-ids])', openUnlabelMenu);
  // 卡片上问「删除这条碎碎念？」时按 Esc：等于点「取消」，焦点回到垃圾桶。
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !notesConfirmEntry || !notesVisible()) return;
    const card = event.target.closest?.('#daily-notes .note-entry-saved');
    if (!card || card.dataset.noteEntry !== notesConfirmEntry) return;
    event.preventDefault(); event.stopPropagation();
    card.querySelector('[data-note-entry-action="cancel-delete"]')?.click();
  });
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
  document.addEventListener('click',event=>{
    // Any day header whose date is the title (碎碎念, 待办 …): a tap on the title opens the calendar.
    const selector = '.notes-date-label input[type=date], .ui-day-label input[type=date], .ui-day-label input[type=month], #notes-history-month';
    const field = event.target.matches?.(selector) ? event.target : null;
    if(field&&typeof field.showPicker==='function'){try{field.showPicker();}catch{/* the browser opens it itself */}}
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
  if (!item) return;
  const text = String(item.serverText ?? item.draft ?? '');
  if (item.version > 0 && !item.localQueued && !noteDraftNeedsAttention(item)) openNoteTodo(text, item.id);
  else openNoteTodo(text);
}
// 整理确认后只重读这一条。把核实过的答复交给原有 readOne 合并，沿用版本、草稿和冲突检查。
export async function refreshNoteAfterOrganize(id, expected) {
  const current = () => expected === notesIdentityNow() && expected === notesIdentity && state.me?.login;
  const busy = item => item && (item.deleted || item.localQueued || item.loading || item.composing ||
    noteDraftNeedsAttention(item) || ['life','work'].some(category => editorViews.page(category, item.date).active === id));
  if (!current() || busy(findNote(id)[1])) return false;
  const value = await apiNetwork('/note-entries/' + encodeURIComponent(id), {headers:{'X-Note-Labels-Version':'3'}}).catch(() => null);
  if (!current() || !value || value.id !== id || value.deleted || !validDailyNotesDate(value.date) ||
      value.labels_version !== 3 || !Array.isArray(value.labels) || !value.labels.every(validNoteLabel)) return false;
  const [store, item] = findNote(id);
  if (item) {
    if (busy(item) || item.version > value.version || item.category !== value.category || item.date !== value.date) return false;
    await store.readOne(id, {organized:value});
    if (!current() || busy(item) || item.version !== value.version) return false;
  }
  const row = findHistoryRow('note-entry:' + id, value.date);
  if (row && row.category === value.category) {
    row.labels = row.displayLabels = [...value.labels]; row.displayLabel = row.labels.join('、');
    row.updated_at = value.updated_at; row.text = value.text;
    const root = document.querySelector('#daily-notes');
    if (root && notesVisible() && notesView === 'history') paintHistoryRows(root);
  }
  return true;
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
  const days = month === historyMonth ? historyDays : historyExtra.get(month) || historyNeighbors.get(month);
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
  const root = document.querySelector('#daily-notes'), row = findHistoryRow(id, date), expected = notesIdentityNow();
  if (!root || !row) return;
  const status = root.querySelector('#notes-history-status');
  status.textContent = `正在去掉「${label}」…`;
  const error = await removeLabelFromOldNote({id: id.replace(/^note-entry:/, ''), category: row.category, date}, label);
  if (expected !== notesIdentityNow() || !root.isConnected) return;
  if (error) { status.textContent = error; return; }
  // 本地这份月记录也跟着改，周统计和时间轴马上变。
  row.labels = cardLabels(row).filter(name => name !== label);
  row.displayLabels = row.labels; row.displayLabel = row.labels.join('、');
  if (notesVisible() && notesView === 'history') paintHistoryRows(root);
  status.textContent = `已去掉「${label}」。`;
}
async function removeLabelFromOldNote(row, label) {
  const store = entryStores.get(row.category), expected = notesIdentityNow();
  if (!store || !notesLabelsVerified) return '标签还没读好，请稍等几秒再试。';
  if (!store.entry(row.id)) await store.read(row.date);
  if (expected !== notesIdentityNow()) return '登录状态已变化，请重新打开。';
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
export function librarySelected() { return notesView === 'recordings'; }
// 搜索只用当前身份已经打开过的标签，不为输入几个字预读整本历史。
export function noteSearchLabels(row) {
  if (!row) return notesIdentity === notesIdentityNow() ? notesLabels : [];
  if (row.source.startsWith('legacy')) return [row.category === 'work' ? '工作' : '生活'];
  if (notesIdentity === notesIdentityNow()) {
    const item = entryStores.get(row.category)?.entry(row.id);
    if (item?.labelKnown && !item.deleted && !noteDraftNeedsAttention(item)) return item.labels;
    const loaded = findHistoryRow('note-entry:' + row.id, row.date);
    if (loaded && loaded.text === row.text) return rowLabels(loaded);
  }
  return row.idea ? [IDEA_LABEL] : [];
}
export function rememberNotePosition() {
  const root = document.querySelector('#daily-notes');
  if (!root || !notesVisible() || !['history','today'].includes(notesView)) return null;
  const expected = notesIdentityNow(), top = window.scrollY, view = notesView;
  const {historyOpenDay, openLabel, historyItemKey, historyItemTop} = root.dataset;
  const expanded = new Set([...root.querySelectorAll('#notes-entry-list [data-note-preview="open"]')]
    .map(body => body.parentElement.dataset.noteEntry || body.parentElement.id));
  return () => {
    const live = document.querySelector('#daily-notes');
    const current = () => live?.isConnected && notesVisible() && expected === notesIdentityNow() && notesView === view;
    if (!current()) return;
    if (view === 'history' && historyMonth) {
      for (const [key,value] of Object.entries({historyOpenDay, openLabel, historyItemKey, historyItemTop}))
        if (value) live.dataset[key] = value;
      paintNotesLibrary(live);
      applyHistoryMonth(live, historyMonth, historyDays, historyDate, historyLinks.get(historyMonth));
      paintPinShortcuts(live.querySelector('#notes-pin-shortcuts'), historyLabel);
    } else if (view === 'today') {
      paintDailyNotesPage();
      for (const article of live.querySelectorAll('#notes-entry-list > article')) {
        if (expanded.has(article.dataset.noteEntry || article.id)) revealNoteText(article.querySelector('.note-entry-reader'));
      }
    }
    // 「展开全文」要量完行高才会出现。等这轮排版结束再放回原位置。
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (current() && document.querySelector('#gs-input')) window.scrollTo({top, behavior:'instant'});
    }));
  };
}
export const currentNotesView = () => notesView;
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
  configureDeletedNotes(deletedNoteHooks); void paintDeletedEntry();
  await readMixedNotes(date);
  if (expected !== notesIdentityNow()) return;
  void paintDeletedEntry();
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
