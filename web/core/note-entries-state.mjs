import {DAILY_NOTES_MAX_BYTES, dailyNotesBytes, validDailyNotesDate, dailyNotesToday} from './daily-notes-state.mjs';
import {verifiedPut} from '../offline/drafts.mjs';
import {documentState, documentValue, isLocalDocument} from '../offline/document.mjs';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const recordingId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const blocked = item => ['conflict', 'unknown'].includes(item.phase);
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const noteValue = value => isLocalDocument(value) ? documentValue(value) : value;
const persistedVersion = item => item.localBacked ? item.localVersion : item.version;
const savedText = item => item.localBacked ? item.durableText : item.serverText;
const savedPhase = item => item.localBacked ? item.localQueued ? 'queued' : 'cached' : item.version ? 'saved' : 'empty';
const labelsOf = value => Array.isArray(value?.labels) ? value.labels : value?.label ? [value.label] : [];
const equalLabels = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const validLabels = labels => Array.isArray(labels) && labels.every(validNoteLabel) && new Set(labels).size === labels.length;
const validLegacyLabels = (labels, category) => validLabels(labels) && (category === 'life' || labels.length === 0) && labels.every(validCustomNoteLabel);
const localFailure = error => error.localNotSaved === true || /^OFFLINE_(?:STORAGE|CACHE|INVALID|SCOPE)/.test(error.code || '');
export function validNoteLabel(value) {
  return typeof value === 'string' && value.isWellFormed() && value === value.trim().normalize('NFC') &&
    [...value].length >= 1 && [...value].length <= 32 && !/[\u0000-\u001f\u007f]/.test(value);
}
export function validCustomNoteLabel(value) {
  return typeof value === 'string' && value.isWellFormed() && value === value.trim().normalize('NFC') &&
    [...value].length >= 1 && [...value].length <= 32 && !/[\u0000-\u001f\u007f]/.test(value) &&
    !['生活', '工作'].includes(value);
}
function checkedLocalDocument(value, category, date, id) {
  const {local, server} = documentState(value);
  if (!local || !uuidPattern.test(local.id) || id && local.id !== id || local.category !== category || local.date !== date ||
      typeof local.text !== 'string' || dailyNotesBytes(local.text) > DAILY_NOTES_MAX_BYTES ||
      !Number.isSafeInteger(local.version) || local.version < 1 || typeof local.deleted !== 'boolean' ||
      typeof local.can_edit !== 'boolean' || local.label != null &&
      (category !== 'life' || !validCustomNoteLabel(local.label))) throw new Error('本机记录读取不完整，草稿已保留。');
  if (server) checkedEntry(server, category, date, local.id);
  return value;
}
function checkedEntry(value, category, date, id) {
  if (isLocalDocument(value)) return checkedLocalDocument(value, category, date, id);
  if (!value || !uuidPattern.test(value.id) || id && value.id !== id || value.category !== category ||
      value.date !== date || typeof value.text !== 'string' || dailyNotesBytes(value.text) > DAILY_NOTES_MAX_BYTES ||
      !Number.isSafeInteger(value.version) || value.version < 1 || typeof value.deleted !== 'boolean' ||
      typeof value.can_edit !== 'boolean' || !timestamp(value.created_at) || !timestamp(value.updated_at) ||
      typeof value.content_hash !== 'string' || !value.content_hash ||
      [2,3].includes(value.labels_version) && !Array.isArray(value.labels) ||
      value.labels !== undefined && !(value.labels_version === 3 ? validLabels(value.labels) : validLegacyLabels(value.labels, category)) ||
      value.label != null &&
      (category !== 'life' || !validCustomNoteLabel(value.label))) {
    throw new Error('记录读取不完整，请重新核对。');
  }
  return value;
}
function checkedCollection(value, category, date) {
  if (!value || value.category !== category || value.date !== date || !Array.isArray(value.entries) ||
      value.entries.length > 200 || typeof value.can_edit !== 'boolean') throw new Error('记录列表不完整，请重新读取。');
  const ids = new Set();
  for (const raw of value.entries) {
    checkedEntry(raw, category, date);
    const entry = noteValue(raw);
    if (entry.deleted || ids.has(entry.id)) throw new Error('记录列表不完整，请重新读取。');
    ids.add(entry.id);
  }
  return value;
}

// A store belongs to one identity and category. A composer captures its day at creation;
// neither navigation nor midnight can change the destination of an in-flight write.
function createEntriesContext({category, load, loadEntry, loadOperation, put, remove, restore,
  loadVerified,
  onChange = () => {}, onSaved = () => {}, discardUnsent = async () => {},
  prepareDelete = async () => null, finishDelete = async () => {}, uuid = () => crypto.randomUUID(),
  setTimer = setTimeout, clearTimer = clearTimeout, delay = 400, manualSave = false, multiLabels = false}) {
  if (!['life', 'work'].includes(category)) throw new Error('请选择有效分类。');
  const pages = new Map(), entries = new Map();
  const context = {category, pages, entries, multiLabels, disposed: false,
    options: {load, loadEntry, loadOperation, loadVerified, put, remove, restore, onSaved, discardUnsent, prepareDelete, finishDelete, uuid}};
  const emit = () => { if (!context.disposed) onChange(); };
  const page = date => {
    if (!validDailyNotesDate(date)) throw new Error('请选择有效日期。');
    if (!pages.has(date)) pages.set(date, {category, date, ids: [], loaded: false, loading: false,
      canEdit: false, error: '', sequence: 0, composerId: ''});
    return pages.get(date);
  };
  const entry = id => entries.get(id);
  const stopTimer = item => { if (item.timer !== null) clearTimer(item.timer); item.timer = null; };
  function makeEntry(id, date, canEdit) {
    return {id, category, date, loaded: true, loading: false, canEdit, serverText: '', draft: '',
      version: 0, createdAt: null, updatedAt: null, contentHash: '', label: '', labels: [], serverLabels: [],
      labelKnown: false, labelComplete: false, deleted: false, dirty: false,
      phase: 'empty', error: '', remote: null, pending: null, timer: null, sequence: 0,
      writeEpoch: 0, composing: false, localVersion: 0, durableText: '', localBacked: false, localQueued: false,
      localOperation: null, localConflict: null, localCreatedAt: null, localUpdatedAt: null};
  }
  function adopt(item, value, preserve = false) {
    if (isLocalDocument(value)) return context.adoptLocal(item, value, preserve);
    item.canEdit = value.can_edit;
    item.serverText = value.deleted ? '' : value.text;
    item.version = value.version; item.createdAt = value.created_at; item.updatedAt = value.updated_at;
    item.labelComplete = [2,3].includes(value.labels_version) && Array.isArray(value.labels);
    // 字改过、标签没动过的，标签跟着网站最新的走：手机里先摆出来的那份可能只带着其中一个标签。
    const untouched = item.version > 0 && !item.recoveredBaseline && equalLabels(item.labels, item.serverLabels);
    item.serverLabels = labelsOf(value); if (!preserve || untouched) item.labels = [...item.serverLabels];
    item.label = item.labels[0] || '';
    item.labelKnown = category === 'work' || [2,3].includes(value.labels_version) && Array.isArray(value.labels) ||
      value.labels_version === 1 && Object.hasOwn(value, 'label');
    item.contentHash = value.content_hash; item.deleted = value.deleted;
    item.localVersion = value.version; item.durableText = item.serverText; item.localBacked = false; item.localQueued = false;
    item.localOperation = null; item.localConflict = null; item.localCreatedAt = null; item.localUpdatedAt = null;
    if (!preserve) item.draft = item.serverText;
    item.dirty = item.draft !== item.serverText || !equalLabels(item.labels, item.serverLabels); item.loaded = true;
  }
  function schedule(item) {
    stopTimer(item);
    if (!manualSave && !item.recoveredBaseline && !context.disposed && !context.autosavePaused && item.canEdit &&
        item.dirty && !item.pending && !item.loading && !item.composing && !blocked(item) &&
        !['error', 'oversize'].includes(item.phase) && (persistedVersion(item) > 0 || item.draft.trim())) {
      item.timer = setTimer(() => { item.timer = null; void context.save(item.id); }, delay);
    }
  }
  function merge(item, value) {
    if (isLocalDocument(value)) return context.mergeLocal(item, value);
    if (item.localBacked && !item.localConflict && value.version < item.localVersion) return;
    if (item.localQueued && !item.localConflict &&
        (value.deleted !== item.deleted || !value.deleted && (value.text !== item.durableText || (value.label || '') !== item.label))) {
      item.remote = value; return;
    }
    if (item.localBacked && (!blocked(item) || item.localConflict)) {
      const retainedConflictDraft = Boolean(item.localConflict && item.dirty);
      item.writeEpoch++; adopt(item, value, item.dirty); item.remote = null;
      item.phase = retainedConflictDraft ? 'error' : item.dirty ? 'dirty' : 'saved';
      item.error = retainedConflictDraft ? '已采用线上版本，后续未提交草稿仍保留；请核对后手动保存。' : ''; return;
    }
    if (value.version < Math.max(item.version, item.remote?.version || 0)) return;
    item.writeEpoch++;
    item.canEdit = value.can_edit;
    if (blocked(item)) item.remote = value;
    else if ((item.dirty || item.composing) && value.version !== item.version) {
      item.remote = value; item.phase = 'conflict';
      item.error = '这条记录已有新版本，草稿已保留，请核对。'; stopTimer(item);
    } else {
      acceptVisibleEntry(item, value, adopt);
    }
  }
  function dispose() { context.disposed = true; for (const item of entries.values()) stopTimer(item); }
  Object.assign(context, {page, entry, emit, stopTimer, adopt, schedule, merge, makeEntry, dispose});
  return context;
}

function createEntryLocalActions(context) {
  const {adopt, stopTimer} = context;
  function adoptLocal(item, value, preserve = false) {
    const {local, server, operation, conflict} = documentState(value), draft = item.draft;
    if (server && server.version >= item.version) adopt(item, server, true);
    item.localVersion = local.version; item.durableText = local.deleted ? '' : local.text;
    item.labelComplete = false; item.labels = labelsOf(local); item.serverLabels = [...item.labels];
    item.label = item.labels[0] || '';
    item.labelKnown = item.category === 'work' || local.labels_version === 1 && Object.hasOwn(local, 'label');
    item.localBacked = true; item.localQueued = Boolean(operation); item.localOperation = operation; item.localConflict = conflict;
    item.localCreatedAt = local.created_at || null; item.localUpdatedAt = local.updated_at || null;
    item.canEdit = local.can_edit; item.deleted = local.deleted; item.loaded = true;
    item.draft = preserve ? draft : item.durableText; item.dirty = item.draft !== item.durableText;
    if (conflict) {
      let remote = null;
      try { if (conflict.remote) remote = checkedEntry(conflict.remote, item.category, item.date, item.id); } catch {}
      item.remote = remote; item.phase = 'conflict'; item.error = '本机与线上内容均已保留，请从顶部同步状态处理冲突。'; stopTimer(item);
    } else {
      item.remote = null; item.phase = item.dirty ? 'dirty' : savedPhase(item); item.error = '';
    }
  }
  function mergeLocal(item, value) {
    const {local, operation, conflict, server} = documentState(value);
    if (local.version < persistedVersion(item) || item.pending) return;
    if (item.localQueued && !operation && !conflict) {
      if (server) context.merge(item, server);
      return;
    }
    item.writeEpoch++; adoptLocal(item, value, item.dirty || item.composing);
  }
  return {adoptLocal, mergeLocal};
}

function createEntryReadingActions(context) {
  const {category, page, entry, entries, emit, adopt, merge, schedule, makeEntry} = context;
  const {load, loadEntry} = context.options;
  function receive(current, value, epochs) {
    // Local drafts can predate the first successful read. Follow the list's edit permission.
    if (!current.loaded || current.canEdit !== value.can_edit) for (const id of current.ids) {
      const item = entry(id);
      if (item?.dirty && !persistedVersion(item) && !item.pending) item.canEdit = value.can_edit;
    }
    current.canEdit = value.can_edit; current.labelsComplete = [2,3].includes(value.labels_version);
    const found = new Set();
    for (const raw of value.entries) {
      const visible = noteValue(raw);
      found.add(visible.id);
      let item = entry(visible.id);
      if (!item) {
        item = makeEntry(visible.id, current.date, visible.can_edit); entries.set(visible.id, item); adopt(item, raw);
        if (!isLocalDocument(raw)) item.phase = 'saved';
      }
      else if (!item.pending && item.writeEpoch === epochs.get(item.id)) merge(item, raw);
      if (!isLocalDocument(raw)) item.recordingCopies = (Array.isArray(raw.recording_copies) ? raw.recording_copies : []).filter(id => recordingId.test(id));
    }
    const retained = current.ids.filter(id => {
      const item = entry(id);
      return found.has(id) || item.version === 0 || item.dirty || item.pending || item.deleted || item.localBacked ||
        blocked(item) || item.writeEpoch !== epochs.get(id);
    });
    current.ids = [...new Set([...retained, ...value.entries.map(raw => noteValue(raw).id)])];
    current.loaded = true;
    return found;
  }
  // 这一天还没读到过时，先把手机里存的摆出来；读到过了就不摆，免得旧的盖住新的。
  function showSaved(date, saved) {
    const current = page(date);
    if (context.disposed || current.loaded || current.ids.some(id => entry(id).pending)) return false;
    receive(current, checkedCollection(saved, category, date), new Map(current.ids.map(id => [id, entry(id).writeEpoch])));
    // 正在路上的那次读取回来时，要认得这几条，才会换成网站的。
    for (const id of current.ids) if (!current.epochs?.has(id)) current.epochs?.set(id, entry(id).writeEpoch);
    emit(); return true;
  }
  async function read(date, options = {}) {
    const current = page(date), sequence = ++current.sequence;
    const epochs = current.epochs = new Map(current.ids.map(id => [id, entry(id)?.writeEpoch]));
    current.loading = true; current.error = ''; emit();
    try {
      const value = checkedCollection(await load(date, options), category, date);
      if (context.disposed || sequence !== current.sequence) return;
      const found = receive(current, value, epochs);
      // A dirty entry missing from a complete live list may have been deleted elsewhere.
      // Fetch its tombstone without discarding the local text.
      await Promise.all(current.ids.filter(id => !found.has(id) && persistedVersion(entry(id)) > 0 &&
        (entry(id).dirty || entry(id).localBacked) && !entry(id).pending).map(id => readOne(id, options)));
    } catch (error) {
      if (!context.disposed && sequence === current.sequence) current.error = error.message;
    } finally {
      if (!context.disposed && sequence === current.sequence) {
        current.loading = false; emit();
        for (const id of current.ids) schedule(entry(id));
      }
    }
  }
  async function readOne(id, options = {}) {
    const item = entry(id);
    if (!item || context.disposed) return;
    const sequence = ++item.sequence, epoch = item.writeEpoch;
    item.loading = true; emit();
    try {
      const value = checkedEntry(await loadEntry(id, options), category, item.date, id);
      if (!context.disposed && sequence === item.sequence && !item.pending && epoch === item.writeEpoch) merge(item, value);
    } catch (error) {
      if (!context.disposed && sequence === item.sequence) {
        item.error = error.message;
        if (!blocked(item)) item.phase = 'error';
      }
    } finally {
      if (!context.disposed && sequence === item.sequence) { item.loading = false; emit(); schedule(item); }
    }
  }
  return {read, readOne, showSaved};
}

function createEntryEditingActions(context) {
  const {page, entry, entries, emit, stopTimer, schedule, makeEntry} = context;
  const {uuid} = context.options;
  function start(date, {label = '', labels = label ? [label] : [], transcript = '', id: given = ''} = {}) {
    const current = page(date);
    if (!validLabels(labels, context.category)) throw new Error('标签无效。');
    if (context.disposed || !transcript && (!current.loaded || !current.canEdit) || date !== dailyNotesToday()) return;
    const existing = entry(current.composerId);
    if (!transcript && existing && persistedVersion(existing) === 0 && !existing.deleted && existing.label === label) return existing;
    const id = given || uuid();
    if (!uuidPattern.test(id) || entries.has(id)) throw new Error('暂时无法新建记录，请重试。');
    const item = makeEntry(id, date, current.canEdit);
    item.labels = [...labels]; item.label = item.labels[0] || ''; item.labelKnown = true; item.labelComplete = true;
    // The microphone owns a separate draft, even while the manual composer is open.
    if (transcript) Object.assign(item, {draft: transcript, dirty: true, phase: 'dirty'});
    else current.composerId = id;
    entries.set(id, item); current.ids.push(id); emit(); return item;
  }
  function edit(id, text, {composing = false} = {}) {
    const item = entry(id);
    if (!item || context.disposed || !item.canEdit || item.deleted || item.discarding || ['delete', 'restore'].includes(item.pending?.kind)) return;
    item.draft = text; item.composing = composing; item.dirty = text !== savedText(item) || !equalLabels(item.labels, item.serverLabels); stopTimer(item);
    if (dailyNotesBytes(text) > DAILY_NOTES_MAX_BYTES) {
      if (!blocked(item)) item.phase = 'oversize';
      item.error = '文字超过 64 KiB，草稿已保留，请缩短后再保存。';
    } else if (!blocked(item)) {
      item.phase = item.pending ? 'saving' : item.dirty ? 'dirty' : savedPhase(item); item.error = '';
    }
    emit(); if (!composing) schedule(item);
  }
  function relabelDraft(id, labels = []) {
    const item = entry(id);
    if (typeof labels === 'string') labels = labels ? [labels] : [];
    if (!item || context.disposed || !item.canEdit || item.deleted || item.discarding || item.pending ||
        (!item.labelKnown || context.multiLabels && !item.labelComplete) || !validLabels(labels, context.category)) return false;
    item.labels = [...labels]; item.label = labels[0] || '';
    item.dirty = item.draft !== savedText(item) || !equalLabels(item.labels, item.serverLabels);
    item.phase = item.dirty ? 'dirty' : savedPhase(item); emit(); return true;
  }
  return {start, edit, relabelDraft};
}

function acceptVisibleEntry(item, value, adopt) {
  const follow = followsRecoveredSave(item, value);
  adopt(item, value, item.dirty);
  item.phase = item.dirty ? 'dirty' : 'saved'; item.error = '';
  if (follow) {
    item.recoveredBaseline = recoveryBaseline(item);
    item.recoverySavedVersion = item.version;
  }
}

// Only a clean, already acknowledged note follows an incoming version shown
// in the editor. Saving still rechecks that exact version and hash online.
function followsRecoveredSave(item, value) {
  const base = item.recoveredBaseline;
  return item.recoverySavedVersion > 0 && item.recoverySavedVersion === item.version && base &&
    base.version === item.version && base.contentHash === item.contentHash &&
    !item.dirty && !item.composing && !item.pending && !item.remote && !item.discarding && !item.localBacked &&
    !item.deleted && !value.deleted && value.can_edit && item.createdAt === value.created_at &&
    value.version > item.version && value.labels_version === 3 && /^[a-f0-9]{64}$/i.test(value.content_hash);
}

function recoveryBaseline(raw) {
  return {version: raw.version ?? null, serverText: raw.serverText ?? null,
    contentHash: raw.contentHash ?? null, createdAt: raw.createdAt ?? null, updatedAt: raw.updatedAt ?? null,
    localVersion: raw.localVersion ?? null, durableText: raw.durableText ?? null};
}

function createEntryRecoveryActions(context) {
  const {category, page, entry, entries, makeEntry, stopTimer, emit} = context;
  function restoreDraft(raw) {
    if (!raw || raw.category !== category || !validDailyNotesDate(raw.date) || !uuidPattern.test(raw.id) ||
        raw.label && !validNoteLabel(raw.label) ||
        typeof raw.draft !== 'string' || raw.draft.length > 262144 || context.disposed) return;
    const current = page(raw.date);
    let item = entry(raw.id);
    if (item?.deleted || item && (item.pending || item.composing || item.dirty)) return item;
    const pendingDurable = item && raw.pending?.saveId && raw.pending.saveId === item.localOperation?.save_id;
    if (item && persistedVersion(item) > 0 && raw.draft === savedText(item) &&
        (!raw.labels || equalLabels(raw.labels, item.serverLabels)) && (!raw.pending || pendingDurable)) return item;
    if (!item) { item = makeEntry(raw.id, raw.date, current.canEdit); entries.set(item.id, item); }
    if (!persistedVersion(item)) {
      item.labels = validLabels(raw.labels, category) ? raw.labels : raw.label ? [raw.label] : [];
      item.label = item.labels[0] || ''; item.labelKnown = raw.labelKnown === true; item.labelComplete = current.labelsComplete === true;
    }
    if (!current.ids.includes(item.id)) current.ids.push(item.id);
    stopTimer(item); item.writeEpoch++; item.draft = raw.draft;
    if (validLabels(raw.labels, category)) { item.labels = [...raw.labels]; item.label = item.labels[0] || ''; }
    item.dirty = item.draft !== savedText(item) || !equalLabels(item.labels, item.serverLabels);
    item.recoverySavedVersion = 0;
    item.recoveredBaseline = raw.recoveredBaseline || recoveryBaseline(raw);
    if (raw.pending && !pendingDurable) {
      const operation = raw.pending;
      const valid = ['put', 'delete', 'restore'].includes(operation.kind) && uuidPattern.test(operation.saveId) &&
        Number.isSafeInteger(operation.version) && operation.version >= 0 &&
        (operation.kind !== 'put' || typeof operation.text === 'string' &&
          dailyNotesBytes(operation.text) <= DAILY_NOTES_MAX_BYTES &&
          (!operation.labels || validLabels(operation.labels, category)) &&
          (!operation.label || category === 'life' && validCustomNoteLabel(operation.label)) &&
          (!operation.expectedLabel || category === 'life' && validCustomNoteLabel(operation.expectedLabel)));
      item.pending = valid ? {kind: operation.kind, version: operation.version, saveId: operation.saveId,
        ...(operation.kind === 'put' ? {text: operation.text,
          ...(operation.labels ? {labels: operation.labels} : {}),
          ...(operation.label ? {label: operation.label} : {}),
          ...(operation.expectedLabel ? {expectedLabel: operation.expectedLabel} : {})} : {}),
        uncertain: true, checking: false, retryReady: false} :
        {kind: 'recovery-blocked', uncertain: true, invalid: true, checking: false, retryReady: false};
      item.phase = 'unknown';
      item.error = valid ? '已找回未确认的原保存，请手动核对结果；不会自动重发。' : '旧保存凭据不完整，草稿已保留供查看或导出。';
    } else {
      item.phase = dailyNotesBytes(item.draft) > DAILY_NOTES_MAX_BYTES ? 'oversize' : 'error';
      item.error = '已找回未提交草稿，请核对后手动保存；不会自动上传。';
    }
    emit(); return item;
  }
  // Explicitly deleting a recovered snapshot returns its entry to the saved state, or drops an entry that existed
  // only as that snapshot, so the next local capture cannot write the same text straight back.
  function dropRestoredDraft(id, draft) {
    const item = entry(id);
    if (!item?.recoveredBaseline || item.draft !== draft || item.composing || item.discarding || item.localQueued ||
        item.pending && !item.pending.uncertain || context.disposed) return false;
    stopTimer(item); item.writeEpoch++; item.recoveredBaseline = null; item.pending = null; item.remote = null; item.error = '';
    if (persistedVersion(item) > 0) {
      item.draft = savedText(item); item.labels = [...item.serverLabels]; item.label = item.labels[0] || '';
      item.dirty = false; item.phase = savedPhase(item);
    } else {
      entries.delete(item.id);
      const current = page(item.date); current.ids = current.ids.filter(value => value !== item.id);
    }
    emit(); return true;
  }
  return {restoreDraft, dropRestoredDraft};
}

// 点了发送、真正写出去之前要先问一次网站。这段时间还什么都没发，随时能取消；写请求一出门就不能再取消，免得发两遍。
const waitingSends = new WeakMap();
export const noteSendWaiting = item => Boolean(item?.pending && waitingSends.has(item.pending));
function waitBeforeSend(operation, emit) {
  const controller = new AbortController();
  waitingSends.set(operation, controller);
  return {signal: controller.signal, leave() {
    if (controller.signal.aborted) throw new DOMException('已取消发送', 'AbortError');
    if (waitingSends.delete(operation)) emit();
  }};
}
/** 还在等网站、没发出去的那一条：取消发送，字和标签都留着。之后再到的答复不会把它发出去。 */
function cancelWaiting(context, id) {
  const item = context.entry(id), controller = waitingSends.get(item?.pending);
  if (context.disposed || !controller) return false;
  waitingSends.delete(item.pending); item.pending = null; item.manualSubmitted = null; item.writeEpoch++;
  controller.abort();
  item.phase = 'dirty'; item.error = ''; context.edit(id, item.draft, {composing: item.composing});
  return true;
}
function createEntryPersistActions(context) {
  const {category, page, entry, entries, emit, stopTimer} = context;
  const {uuid, onSaved, discardUnsent, prepareDelete, finishDelete, loadVerified} = context.options;
  async function save(id) {
    const item = entry(id); if (!item) return; stopTimer(item);
    if (context.disposed || !item.canEdit || item.deleted || item.discarding || item.loading || item.pending ||
        blocked(item) || !item.dirty || item.composing) return;
    if (item.recoveredBaseline) {
      const snapshot = {draft: item.draft, labels: [...item.labels], epoch: item.writeEpoch, version: persistedVersion(item)};
      item.loading = true; item.error = '正在核对线上记录，本机草稿会保留。'; emit();
      try {
        if (!loadVerified) throw new Error('无法直接核对线上记录');
        const list = checkedCollection(await loadVerified(item.date), category, item.date);
        if (context.disposed || entry(id) !== item || item.writeEpoch !== snapshot.epoch || item.draft !== snapshot.draft ||
            !equalLabels(item.labels, snapshot.labels) || item.pending || item.composing || !item.canEdit || item.deleted || item.discarding) return;
        if (list.entries.some(isLocalDocument)) throw new Error('无法确认线上最新状态');
        const same = list.entries.find(value => value.id === id);
        if (same && same.text === snapshot.draft && equalLabels(labelsOf(same), snapshot.labels)) {
          item.error = '线上已有这条记录，无需重复发送；本机草稿仍保留。'; return;
        }
        if (list.entries.some(value => value.id !== id && value.text === snapshot.draft)) {
          item.error = '线上有内容相同的其他记录，请先核对；本机草稿仍保留。'; return;
        }
        if (!list.can_edit || same && (same.version !== item.recoveredBaseline.version ||
            !item.recoveredBaseline.contentHash || same.content_hash !== item.recoveredBaseline.contentHash) ||
            !same && snapshot.version !== 0) {
          item.error = '线上状态发生变化，请先核对；本机草稿仍保留。'; return;
        }
      } catch {
        if (!context.disposed && entry(id) === item) item.error = '无法核对线上记录，请稍后重试；本机草稿仍保留。';
        return;
      } finally { item.loading = false; emit(); }
    }
    if (!persistedVersion(item) && item.date !== dailyNotesToday()) {
      item.phase = 'error'; item.error = '只能新增北京时间当天的碎碎念，草稿已保留。'; emit(); return;
    }
    if (!persistedVersion(item) && !item.draft.trim()) return;
    if (context.multiLabels && !item.labelComplete && !equalLabels(item.labels, item.serverLabels)) {
      item.phase = 'error'; item.error = '请联网核实完整标签后再保存，草稿已保留。'; emit(); return;
    }
    if (dailyNotesBytes(item.draft) > DAILY_NOTES_MAX_BYTES) {
      item.phase = 'oversize'; item.error = '文字超过 64 KiB，草稿已保留。'; emit(); return;
    }
    return context.send(item, {kind: 'put', version: persistedVersion(item), text: item.draft, saveId: uuid(),
      ...(context.multiLabels && item.labelComplete &&
        (!persistedVersion(item) || !equalLabels(item.labels, item.serverLabels)) ? {labels: [...item.labels]} : {}),
      ...(!context.multiLabels && !persistedVersion(item) && item.label ? {label: item.label} : {}),
      ...(!context.multiLabels && item.label ? {expectedLabel: item.label} : {})});
  }
  async function deleteEntry(id) {
    const item = entry(id);
    if (!item || context.disposed || !item.canEdit || item.discarding || item.pending || blocked(item) || item.deleted) return;
    if (!persistedVersion(item)) {
      stopTimer(item); item.discarding = true; emit();
      try { await discardUnsent(item); }
      catch (error) {
        item.discarding = false; item.phase = 'error'; item.error = '本机草稿未能清理，内容已保留：' + error.message; emit(); return;
      }
      if (context.disposed || entry(id) !== item) return;
      const current = page(item.date); current.ids = current.ids.filter(value => value !== id);
      entries.delete(id); if (current.composerId === id) current.composerId = ''; emit(); return;
    }
    item.discarding = true; emit();
    let prepared;
    try { prepared = await prepareDelete(item); }
    catch (error) {
      item.discarding = false; item.phase = 'error'; item.error = '本机草稿未能核对，内容已保留：' + error.message; emit(); return;
    }
    if (context.disposed || entry(id) !== item) return;
    item.discarding = false;
    const result = await context.send(item, {kind: 'delete', version: persistedVersion(item), saveId: uuid()});
    if (result && prepared) {
      try { await finishDelete(prepared, result); }
      catch { /* Deletion succeeded; retained local drafts remain recoverable. */ }
    }
  }
  return {save, deleteEntry};
}
function createEntryWritingActions(context) {
  const {category, page, entry, entries, emit, stopTimer, adopt, schedule} = context;
  const {put, remove, restore, uuid, onSaved, discardUnsent, prepareDelete, finishDelete, loadVerified} = context.options;
  const matches = (value, operation) => value.version === operation.version + 1 &&
    (operation.kind === 'delete' ? value.deleted : operation.kind === 'restore' ? !value.deleted :
      !value.deleted && value.text === operation.text &&
      (!operation.labels || [2,3].includes(value.labels_version) && equalLabels(value.labels, operation.labels) ||
        value.labels_version === 1 && equalLabels(labelsOf(value), operation.labels)) &&
      (!operation.label || value.labels_version === 1 && value.label === operation.label) &&
      (!operation.expectedLabel || value.labels_version === 1 && value.label === operation.expectedLabel));
  async function accepted(item, value, operation, receipt = null) {
    // Keep the recovered entry manual. Only advance its next online comparison
    // after verifying the exact result, without mutating the archived baseline.
    const advance = item.recoveredBaseline && operation.kind === 'put' && item.labelComplete &&
      equalLabels(item.labels, labelsOf(value)) && await verifiedPut({operation, value, receipt}).catch(() => false);
    if (context.disposed || item.pending !== operation) return;
    const preserve = operation.kind === 'put' && item.draft !== operation.text;
    item.writeEpoch++; adopt(item, value, preserve); item.remote = null; item.pending = null;
    if (advance) item.recoveredBaseline = recoveryBaseline(item);
    item.phase = item.dirty ? 'dirty' : 'saved'; item.error = '';
    // The controller must check its current identity before a recovered
    // acknowledgement can move subsequent edits into a different slot.
    if (!advance) emit();
    onSaved(item.date, item, {operation, value, receipt, recoveryVerified:Boolean(advance)});
    if (advance) emit();
    schedule(item);
  }
  function acceptedLocal(item, value, operation) {
    const local = documentValue(value);
    if (!matches(local, operation)) throw new Error('本机保存结果需要重新核对。');
    const preserve = operation.kind === 'put' && item.draft !== operation.text;
    item.writeEpoch++; adopt(item, value, preserve); item.pending = null;
    emit(); onSaved(item.date); schedule(item);
  }
  async function send(item, operation) {
    const waiting = operation.kind === 'put' && !operation.uncertain && waitBeforeSend(operation, emit), current = page(item.date);
    if (current.composerId === item.id) current.composerId = ''; // 点了发送，编号就归这一条；再写就是全新的一条
    stopTimer(item); item.pending = operation; item.phase = 'saving'; item.error = ''; item.writeEpoch++; emit();
    try {
      const body = {version: operation.version, save_id: operation.saveId};
      const options = operation.uncertain ? {offlineUnknown: true} : waiting ? {waiting} : undefined;
      const raw = operation.kind === 'delete' ? await remove(item.id, body, options) : operation.kind === 'restore' ?
        await restore(item.id, body, options) : await put(item.id, {...body, category: item.category, date: item.date, text: operation.text,
          ...(operation.labels ? {labels: operation.labels} : operation.label ? {label: operation.label} : {})}, options);
      if (context.disposed || item.pending !== operation) return;
      const value = checkedEntry(raw, category, item.date, item.id);
      if (isLocalDocument(value)) { acceptedLocal(item, value, operation); return; }
      if (!matches(value, operation)) throw new Error('保存响应需要重新核对。');
      await accepted(item, value, operation); return value;
    } catch (error) {
      waitingSends.delete(operation);
      if (context.disposed || item.pending !== operation) return;
      if (localFailure(error)) {
        item.pending = operation.uncertain ? operation : null; item.phase = operation.uncertain ? 'unknown' : 'error';
        item.error = operation.uncertain ? '原保存仍待核对，本机接管未完成：' + error.message : error.message; emit();
      } else if (error.status === 409 && (!error.code || ['VERSION_CONFLICT', 'NOTE_ENTRY_DELETED'].includes(error.code))) {
        item.pending = null; item.phase = 'conflict'; item.error = error.message || '这条记录已有新版本，草稿已保留。'; emit();
        await context.readOne(item.id);
      } else if (error.status >= 400 && error.status < 500) {
        item.pending = null; item.phase = 'error'; item.error = error.message;
        if ([401, 403].includes(error.status)) item.canEdit = false;
        emit();
      } else {
        operation.uncertain = true;
        item.phase = 'unknown'; item.error = '正在核对保存结果，草稿已保留。'; emit(); await context.reconcile(item.id);
      }
    }
  }
  context.send = send;
  const {save, deleteEntry} = createEntryPersistActions(context);
  async function restoreEntry(id) {
    const item = entry(id);
    if (!item || context.disposed || !item.canEdit || !item.deleted || item.pending || blocked(item)) return;
    return send(item, {kind: 'restore', version: persistedVersion(item), saveId: uuid()});
  }
  return {matches, accepted, acceptedLocal, send, save, deleteEntry, restoreEntry};
}

function createEntryResolutionActions(context) {
  const {category, entry, emit, stopTimer, adopt, matches, accepted, acceptedLocal} = context;
  const {load, loadEntry, loadOperation} = context.options;
  async function reconcile(id) {
    const item = entry(id), operation = item?.pending;
    if (context.disposed || item?.phase !== 'unknown' || !operation || operation.checking) return;
    operation.checking = true; operation.retryReady = false; emit();
    try {
      const receipt = await loadOperation(operation.saveId);
      if (context.disposed || item.pending !== operation) return;
      if (!receipt || typeof receipt.found !== 'boolean' || receipt.found &&
          (receipt.id !== id || receipt.version !== operation.version + 1 || typeof receipt.content_hash !== 'string')) {
        throw new Error('保存凭据不完整。');
      }
      let value;
      try { value = checkedEntry(await loadEntry(id), category, item.date, id); }
      catch (error) {
        if (error.status !== 404 || receipt.found || operation.version !== 0 || operation.kind !== 'put') throw error;
        const collection = checkedCollection(await load(item.date), category, item.date);
        value = collection.entries.find(raw => noteValue(raw).id === id);
        if (isLocalDocument(value)) throw new Error('原保存结果仍由同步队列核实，本机内容已保留。');
        if (!value) {
          if (context.disposed || item.pending !== operation) return;
          item.canEdit = collection.can_edit; operation.retryReady = collection.can_edit;
          item.error = operation.retryReady ? '服务器尚未收到此保存，可重试；后续草稿已保留。' : '保存尚未确认，草稿已保留。';
          return;
        }
      }
      if (context.disposed || item.pending !== operation) return;
      if (isLocalDocument(value)) {
        if (documentState(value).operation?.save_id === operation.saveId) return acceptedLocal(item, value, operation);
        throw new Error('保存结果仍由同步队列核实，本机内容已保留。');
      }
      item.canEdit = value.can_edit;
      if (receipt.found && receipt.content_hash === value.content_hash && receipt.version === value.version && matches(value, operation)) {
        await accepted(item, value, operation, receipt);
      } else if (value.version > operation.version) {
        item.remote = value; item.pending = null; item.phase = 'conflict';
        item.error = '服务器已有更新，草稿已保留，请核对后选择。';
      } else {
        item.remote = value; operation.retryReady = !receipt.found && value.can_edit && value.version === operation.version;
        item.error = operation.retryReady ? '服务器尚无新版本，可重试原保存；后续草稿已保留。' : '保存结果尚未确认，草稿已保留，请再次核对。';
      }
    } catch (error) {
      if (!context.disposed && item.pending === operation) {
        item.error = '核对失败，草稿已保留：' + error.message;
        if ([401, 403].includes(error.status)) item.canEdit = false;
      }
    } finally { operation.checking = false; emit(); }
  }
  async function retryPending(id) {
    const item = entry(id), operation = item?.pending;
    if (context.disposed || item?.phase !== 'unknown' || !item.canEdit || !operation?.retryReady || operation.checking) return;
    operation.retryReady = false; return context.send(item, operation);
  }
  function useServer(id) {
    const item = entry(id);
    if (item?.localConflict) { item.error = '请从顶部同步状态选择线上版本，本机原文会保留。'; emit(); return; }
    if (!item?.remote || item.pending || item.phase !== 'conflict') return;
    stopTimer(item); adopt(item, item.remote); item.remote = null; item.phase = 'saved'; item.error = ''; emit();
  }
  async function useDraft(id) {
    const item = entry(id);
    if (item?.localConflict) { item.error = '冲突的两份内容已保留，请从顶部同步状态处理。'; emit(); return; }
    if (!item?.remote || item.pending || item.phase !== 'conflict' || !item.remote.can_edit || item.remote.deleted) return;
    adopt(item, item.remote, true); item.remote = null; item.phase = item.dirty ? 'dirty' : 'saved'; item.error = ''; emit(); return context.save(id);
  }
  return {reconcile, retryPending, useServer, useDraft};
}

export function createNoteEntriesStore(options) {
  const context = createEntriesContext(options);
  Object.assign(context, createEntryLocalActions(context));
  Object.assign(context, createEntryReadingActions(context), createEntryEditingActions(context),
    createEntryWritingActions(context), createEntryRecoveryActions(context));
  Object.assign(context, createEntryResolutionActions(context));
  const {category, pages, entries, page, entry, start, read, readOne, showSaved, edit, relabelDraft, save, deleteEntry, restoreEntry,
    reconcile, retryPending, useServer, useDraft, restoreDraft, dropRestoredDraft, dispose} = context;
  const pauseAutosave = () => {
    context.autosavePaused = true; for (const item of entries.values()) context.stopTimer(item);
    return () => { context.autosavePaused = false; };
  };
  return {category, pages, entries, page, entry, start, read, readOne, showSaved, edit, relabelDraft, save, deleteEntry, restoreEntry,
    cancelWaiting: id => cancelWaiting(context, id),
    reconcile, retryPending, useServer, useDraft, restoreDraft, dropRestoredDraft, pauseAutosave, dispose};
}
