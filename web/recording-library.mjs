import {localTranscriptionFirst} from './local-transcription-pref.mjs';
import {localTranscriptionButton,openLocalTranscription,closeLocalTranscription} from './local-transcription-dialog.mjs';
import {recordingCopy} from './recording-copy.mjs';
// 录音库页面。开关关掉时不插入标签。开关打开时，随手记由服务端确认后写入。
import { showHistory, closeHistory } from './history-recordings.mjs';
import { captionWindow, observePhoneCaptions } from './caption-scroll.mjs';
import { lectureCommand, hasLectureBridge, guardPanelTap } from './native-lecture.mjs';
import { RECORDING_PART_BYTES, SILENCE_RMS } from '../shared/recording-level.mjs';
import { monitorRecording, recordingActivity, recordingLevel } from './recording-level.mjs';
import { takeStatus, watchMicrophone } from './recording-watch.mjs';
import { api, apiNetwork, siteLoginLost } from './core/api.mjs';
import { isRequestAbort } from './core/requests.mjs';
import { parseRetryAfter } from './core/retry-after.mjs';
import { announceSlow, archiveCategory, archiveMarkdown, archiveRows, combineRecordings, audioPosition, audioSource, canPlay, learnDuration, linkedFolder,
  recordingGroups, recordingMessage, resolveRecording, resolveRecordingAudio, sourceOf, transcriptMs } from './drive-recordings.mjs';
import {downloadParts, offerPartDownloads, prepareAudio, saveAudio, wholeAudio} from './recording-download.mjs';
import { previewMs, wireSeek } from './audio-seek.mjs';
import { recordingKinds } from './core/constants.mjs';
import { runtime, state } from './core/state.mjs';
import { dailyNotesToday } from './core/daily-notes-state.mjs';
import { toast as showToast } from './ui/toast.mjs';
import { checkSwitches } from './ai-switch-notices.mjs';
import { autoOrganize, forgetOrganizing, organizeRecording, organizeRunning, organizeWords, organizing, watchOrganizing,
  watchServerOrganizing } from './recording-organizer.mjs';
import { importBusy, importRecordings, importedBefore, organizeImported } from './recording-import.mjs';
import { LABEL_MAX, LABELS_PER_RECORDING, acceptSuggestion, changeLabels, dismissSuggestion, forgetLabels, importedRecording,
  labelChoices, labelsFailed, labelsOf, labelsReady, loadLabels, loadSuggestionFor, noteImportedRecording,
  suggestionOf, tagColorOf } from './recording-labels.mjs';
import { UNDATED_KEY, UNTAGGED_KEY, clockOf, computeDateFacets, computeDiaryMonths, computeSourceFacets, computeTagFacets, dayHeading,
  filterLibraryItems, findQuerySnippet, isoDayOf, mergeLongRecordings, normalizeHistoryItem, originLabelOf, originOfItem,
  periodLabel, shiftDaysIso } from './recording-library-model.mjs';
import { installTransfers, transferAction, transferAsk, transferBegin, transferBrief, transferButtonHtml,
  transferClose, transferDuplicates, transferPaintButton, transferWatch,
  transferFailedFile, transferForget, transferIsOpen, transferMissed, transferOpen, transferOutbox, transferPart, transferRound, transferSegment,
  transferSegmentDone, transferSite, transferStoredFile } from './recording-transfers.mjs';
import { paintNavigation, sidebarNavigation } from './ui/workbench.mjs';
import { TODO_READ_MAX, findTodosIn, noteReadingEnabled, onNoteSuggestRepaint, paintNoteSuggestion, todoReadingText } from './pages/note-suggest.mjs';
import { dismissVoiceSaved, phoneRecorder, recordingOpen, registerRecordingLibrary,
  verifiedVoiceHeaders, voiceCanSend, voiceOwner, voiceSavedSignal } from './recording-hooks.mjs';

// 老服务返回的进度或错误中也可能含有内部的文件编号。
const toast = (message, ...args) => showToast(recordingMessage(message), ...args);
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
// 日记、长录音最长 3 小时，够录满一节课；「录完再选」（pick）录着时还不知道是哪种，也按 3 小时（2026-12-16）。
// 每段 10 分钟：10 分钟以内的整条就是一个文件，录完还能当随手记交；3 小时也只有 18 段。
const LIMITS = { note: 10 * 60 * 1000, diary: 180 * 60 * 1000, long: 180 * 60 * 1000, pick: 180 * 60 * 1000 };
const SEGMENT_MS = 10 * 60 * 1000;
const SPEEDS = [1, 1.25, 1.5, 2];
const WAVE = [10, 18, 30, 44, 26, 52, 38, 22, 46, 60, 34, 20, 40, 28, 14, 24, 36, 18, 10];
const ICONS = {
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  diary: '<path d="M6 3.5h10.5A1.5 1.5 0 0 1 18 5v15.5H7.5A1.5 1.5 0 0 1 6 19z"/><path d="M6 17h12M9.5 7.5h5M9.5 11h5"/>',
  long: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16v4M7 8.5h6M7 11.5h4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5M12 16.4v.1"/>',
  play: '<path d="M8.5 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2.5" fill="currentColor" stroke="none"/>',
  back: '<path d="M14.5 5l-7 7 7 7"/>',
  chev: '<path d="M9.5 5l7 7-7 7"/>',
  retry: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
  cloud: '<path d="M7.5 18.5h9a4 4 0 0 0 .6-7.95A5.8 5.8 0 0 0 6 10a4.25 4.25 0 0 0 1.5 8.5z"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  down: '<path d="M12 4.5v10.5M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  pen: '<path d="M12 20h8"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  wave: '<path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/>',
  hand: '<path d="M9 11.5V5.8a1.6 1.6 0 0 1 3.2 0v5.2m0-1.2a1.6 1.6 0 0 1 3.2 0V12'
    + 'm0-.6a1.6 1.6 0 0 1 3.2 0v3.4a6.2 6.2 0 0 1-6.2 6.2h-.8a6.2 6.2 0 0 1-5-2.6'
    + 'l-2.3-3.3a1.6 1.6 0 0 1 2.6-1.9L9 15"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  tag: '<path d="M3.5 5v6.9l8.9 8.9 7.4-7.4-8.9-8.9H4.5a1 1 0 0 0-1 .5Z"/><circle cx="8" cy="8.6" r="1.1"/>',
};
const MODES = {
  other: ['其他录音','mic'],
  pending: ['待归类', 'clock'],
  ...recordingKinds,
};

const ui = {
  archive: [], archiveError: false, readError: false, source:'all',
  expanded: new Set(), filter: 'long', browseBy: 'date', selectedDate: '', selectedTags: [],
  diaryMonth: '', diaryEarlier: false, pop: '',
  indexItems: [], indexNext: null, indexFacets: null, indexAvailable: false, indexLoading: false, indexQueryKey: '',
  historyItems: [], historyNext: null, historyLoaded: false, historyLoading: false, historyQueryKey: '',
  query: '', deleted: false, days: [], failed: 0, more: false, before: '',
  loaded: false, selected: '', detail: null, tab: 'ai', speed: 1, playing: false,
  organizeAsk: '', organizeFresh: '', label: '', labelEdit: '', labelAt: '', labelBusy: false,
};
let installed = false, badgeStarted = false, ticket = 0, paneKey = '', searchTimer = 0, busy = false;
let draft = null, rec = null, pendingDelete = null;
// noteLabels 是碎碎念的标签（和编辑框里那排是同一份），录完选随手记时可以贴。
let noteLabels = { labels: ['生活', '工作'], verified: false };
const LABEL_FAILED = '标签没贴上。可以在碎碎念里这条上点「编辑」再贴。';
const NOTE_CUT = '录音断了（可能是锁屏、切走或麦克风被占）。已录的这一条存好了，要接着说就再录一条新的。';
const LABEL_LATER = '标签还没贴上。等字存进碎碎念后，在那条上点「编辑」再贴。';
let detailController = null, renameSignal = null, libraryOwner;
const recordingOwner = () => JSON.stringify([runtime.sessionEpoch, voiceOwner()]);
function checkLibraryOwner() {
  const owner = recordingOwner();
  if (libraryOwner != null && owner !== libraryOwner) {
    ++ticket;
    clearTimeout(searchTimer);
    clearSelection();
    if (pendingDelete) closeDialog();
    forgetLabels();
    transferClose();
    Object.assign(ui,{days:[], archive:[], historyItems:[], historyNext:null, historyLoaded:false, historyLoading:false, historyQueryKey:'',
      indexItems:[], indexNext:null, indexFacets:null, indexAvailable:false, indexLoading:false, indexQueryKey:'',
      filter:'long', browseBy:'date', selectedDate:'', selectedTags:[], diaryMonth:'', diaryEarlier:false, pop:'',
      label:'', labelEdit:'', labelAt:'', source:'all', archiveError:false, query:'', deleted:false, loaded:false,
      more:false, before:'', failed:0});
    const root = libraryRoot();
    if (root) { delete root.dataset.rlReady; root.innerHTML = ''; }
    badgeStarted = false;
  }
  libraryOwner = owner;
  return owner;
}

function icon(name, size = 18, width = 2) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" `
    + `stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function clip(text, max) {
  return [...String(text || '').trim()].slice(0, max).join('');
}
function wide() {
  return Boolean(window.matchMedia?.('(min-width: 900px)')?.matches);
}
function sourceNow() {
  return typeof window.HaoduoyuApp?.version === 'string' ? 'app' : 'web';
}
function sourceLabel(source, detail) {
  const name = source === 'app' ? '手机 App' : source === 'desktop' ? '桌面端' : '电脑网页';
  return detail ? name + '录的' : name;
}
function shiftDay(day, n) {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}
function monthDay(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
  return match ? Number(match[2]) + '月' + Number(match[3]) + '日' : '';
}
function weekday(day) {
  return WEEK[new Date(day + 'T00:00:00Z').getUTCDay()] || '';
}
function clock(ms) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const hour = String(Number(parts.find(part => part.type === 'hour')?.value || 0));
  const minute = parts.find(part => part.type === 'minute')?.value || '00';
  return hour + ':' + minute;
}
function recClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(part => String(part).padStart(2, '0')).join(':');
}
function playerClock(ms) {
  const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
  if (h) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  return m + ':' + String(s).padStart(2, '0');
}
function formatDuration(ms) {
  const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
  if (h) return h + '小时' + (m ? m + '分' : '');
  if (m && s) return m + '分' + String(s).padStart(2, '0') + '秒';
  if (m) return m + '分';
  return s + '秒';
}
function durationSuffix(ms, separator) {
  return Number.isFinite(ms) && ms > 0 ? separator + esc(formatDuration(ms)) : '';
}
function stampToSeconds(at) {
  const parts = String(at || '').split(':').map(Number);
  if (!parts.length || parts.some(part => !Number.isFinite(part))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return parts[0] * 60 + parts[1];
}
async function recordingHeaders(owner, signal) {
  const verified = await verifiedVoiceHeaders(owner, apiNetwork, signal);
  if (!voiceCanSend(owner)) throw Object.assign(new Error('账号已切换'), {name: 'AbortError'});
  return {...authHeaders(), ...verified};
}
async function recordingPost(owner, path, options = {}) {
  const headers = await recordingHeaders(owner, options.signal);
  if (!voiceCanSend(owner)) throw Object.assign(new Error('账号已切换'), {name: 'AbortError'});
  return api(path, {method: 'POST', ...options, headers: {...options.headers, ...headers}});
}
function authHeaders() {
  if (state.me?.publicBusiness) return { 'X-Public-Business': '1' };
  return state.me?.csrfToken ? { 'X-CSRF-Token': state.me.csrfToken } : {};
}
function contentTypeOf(blob) {
  const type = String(blob?.type || '').split(';')[0];
  return ['audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav'].includes(type) ? type : 'audio/webm';
}
function libraryRoot() {
  return document.querySelector('#notes-recordings');
}
let lecture = null, phoneRows = [], phoneTimer, openingLecture = false;
function phoneRow(id) { return phoneRows.find(row => row.id === id); }
// 列表、计数和筛选共用同一份分组，手机端在这里加入尚未上传的录音。
function libraryDays() {
  if (!phoneRows.length || ui.deleted) return ui.days;
  const days = ui.days.map(day => ({ ...day, items: day.items.slice() }));
  for (const row of phoneRows) {
    const day = days.find(group => group.items.some(item => item.id === row.id));
    if (day && row.site && !row.deleting && !row.problem) continue;
    if (!day && ui.query && !row.title.includes(ui.query.trim())) continue;
    const group = day || days.find(item => item.day === row.business_day);
    const card = { ...row, mode: 'long', source: 'app', phone: true };
    if (day) day.items[day.items.findIndex(item => item.id === row.id)] = card;
    else if (group) group.items.unshift(card);
    else days.push({ day: row.business_day, label: monthDay(row.business_day) + ' ' + weekday(row.business_day), items: [card] });
  }
  return days.sort((a, b) => b.day.localeCompare(a.day));
}
// Native supplies the private text only on classification or explicit reopen.
async function showPhoneDraft(row) {
  const owner = recordingOwner();
  if (!state.recordingLibrary || !state.lectureScope) return;
  if (!libraryRoot() || libraryRoot().hidden || state.page !== 'notes') await openLibrary();
  if (owner !== recordingOwner() || !phoneRow(row.id) || phoneRow(row.id).deleting || !state.lectureScope) return;
  clearSelection();
  ui.selected = row.id;
  ui.tab = 'text';
  ui.detail = { ...row, source:'app', phone:true, segments:[], audio_store:'none' };
  paintList();
}

function receiveLecture(snapshot) {
  if (snapshot.account !== state.me?.id || snapshot.scope !== state.lectureScope) return;
  if (snapshot.message) toast(snapshot.message, true);
  const before = lecture, oldRows = phoneRows;
  phoneRows = snapshot.rows || [];
  const draft = phoneRows.find(r => r.mode === 'long' && !r.active && !r.deleting && r.caption_draft);
  if (draft) void showPhoneDraft(draft);
  lecture = phoneRows.find(row => row.active);
  state.lectureActive = !!lecture;
  if (!!before !== !!lecture) window.dispatchEvent(new Event('haoduoyu:lecture-change'));
  clearTimeout(phoneTimer);
  if (phoneRows.length && !document.hidden) {
    phoneTimer = setTimeout(() => lectureCommand('snapshot'), lecture ? 600 : 4000);
  }
  if (lecture) {
    closeSheet();
    if (!before || snapshot.open || !document.getElementById('rl-rec-layer')) paintLecture();
    updateLecture();
  } else if (before) {
    document.getElementById('rl-rec-layer')?.remove();
    if (state.recordingLibrary) void openLibrary().then(() => refresh(false));
  }
  if (JSON.stringify(oldRows) !== JSON.stringify(phoneRows)) {
    if (oldRows.some(row => !phoneRow(row.id) || (phoneRow(row.id).site &&
      (!row.site || row.status_label !== phoneRow(row.id).status_label)))) {
      if (ui.detail && phoneRow(ui.detail.id)?.site) void openItem(ui.detail.id);
      void refresh(false);
    } else paintList();
  }
}
// 登录模式下长录音只转文字，没有 AI 整理；别的模式录完会接着整理。
const organizes = () => !state.me?.login;
const endLabel = () => organizes() ? '结束并整理' : '结束';
function paintLecture() {
  let layer = document.getElementById('rl-rec-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'rl-rec-layer';
    guardPanelTap(layer);
    document.body.append(layer);
  }
  layer.innerHTML = `<div class="rl-backdrop"></div><div class="rl-rec" role="dialog" aria-modal="true">
    <div class="rl-grab"></div>
    <div class="rl-rec-head">${modeChip('long')}<span class="rl-title">${esc(lecture.title || '长录音')}</span>
      <button class="btn text" type="button" data-rl-action="collapse">收起</button></div>
    <div class="rl-clock"><span class="rl-clock-num"></span><small></small></div>
    <div class="rl-wave">${WAVE.map(height => `<i data-rl-h="${height}"></i>`).join('')}</div>
    <div class="rl-segs"><div class="rl-progress"><i data-rl-pct="0"></i></div><p></p></div>
    <p class="rl-rec-tip"></p>
    <div class="rl-rec-btns"><button type="button" class="rl-round" data-rl-action="pause"></button>
      <button type="button" class="rl-round stop" data-rl-action="stop"><span>${icon('stop', 30)}</span>${endLabel()}</button></div>
  </div>`;
  updateLecture();
}
function updateLecture() {
  const root = document.getElementById('rl-rec-layer');
  const { paused, duration_ms: ms, saved, uploaded, tip } = lecture;
  root.querySelector('.rl-clock-num').textContent = recClock(ms);
  root.querySelector('.rl-clock small').textContent = paused ? '已暂停' : '正在录音';
  root.querySelector('.rl-progress i').dataset.rlPct = String(Math.round(ms / 108000));
  root.querySelectorAll('.rl-wave i').forEach((el, i) => { el.dataset.rlH = paused ? '3' : WAVE[i]; });
  applyRecordingMetrics(root);
  const offline = navigator.onLine === false;
  root.querySelector('.rl-segs p').textContent = (saved ? '手机已存 ' + playerClock(saved) : '正在保存到手机')
    + (uploaded ? ' · 已上传 ' + playerClock(uploaded) : offline ? ' · 联网后自动上传' : '');
  root.querySelector('.rl-rec-tip').textContent = tip || (paused ? '休息结束后点继续，仍是同一堂课。'
    : offline ? '现在没网，可以继续录。' : '可以锁屏或切到课件，点录音通知就能回来。');
  const button = root.querySelector('[data-rl-action="pause"]');
  if (button.dataset.paused !== String(paused)) {
    button.dataset.paused = String(paused);
    button.innerHTML = paused ? `<span>${icon('play', 26)}</span>继续` : `<span>${icon('pause', 26)}</span>暂停`;
  }
}

function allItems() {
  return libraryDays().flatMap(day => day.items || []);
}
function findItem(id) {
  return visibleGroups().flatMap(day => day.items).find(item => item.id === id)
    || ui.indexItems.find(item => item.id === id)
    || ui.historyItems.find(item => item.id === id)
    || allItems().find(item => item.id === id) || null;
}
function itemTitle(item) {
  if (item.title) return item.title;
  if (item.mode === 'note' && item.status === 'failed') {
    return item.confirmation === 'save-note' ? '随手记（待确认）' : '随手记（还没转成文字）';
  }
  if (item.mode === 'diary') return monthDay(item.business_day) + ' 的日记';
  if (item.mode === 'note') return item.preview || '随手记';
  return '长录音';
}
// 每条录音从哪一刻开始一直在「正在…」：列表每次重画都整段换掉，按这个算小鱼还要不要等 0.3 秒，免得重画一次闪一次。
const fishSince = new Map();
function fishIcon(item, on) {
  const key = item.id || '';
  if (!on) { fishSince.delete(key); return ''; }
  if (!fishSince.has(key)) fishSince.set(key, Date.now());
  return Date.now() - fishSince.get(key) < 300 ? 'fish-new' : 'fish';
}
function tagsFor(item, detail = false) {
  const label = state.diaryPage && item.mode === 'diary' && !item.category && item.drive_state === 'done'
    && item.status === 'done' && !item.deleted_at ? '已存 Drive' : recordingMessage(item.status_label);
  const bad = item.status === 'failed' || label.includes('没转') || label.includes('还没传');
  const wait = !bad && (item.pendingKind || ['recording', 'transcribing', 'organizing'].includes(item.status) || label.startsWith('已存好，之后'));
  const organizingNow = !detail && organizeRunning(item.id);
  const tags = [], busyLabel = wait && label.startsWith('正在'), fish = fishIcon(item, organizingNow || busyLabel);
  if (label) {
    let text = label;
    if (detail && item.mode === 'long' && !item.readOnly && item.status === 'done' && (item.organized || item.markdown))
      text = 'AI 整理好了（要点 · 提纲 · 金句）';
    // 正在录、转、整理、上传：小钟换成三条小鱼。「已存好，之后整理」「还没选种类」这种等人、等明天的，照旧是小钟。
    tags.push([bad ? 'bad' : wait ? 'wait' : 'ok', bad ? 'alert' : busyLabel ? fish : wait ? 'clock' : 'check', text]);
  }
  if (organizingNow) tags.push(['wait', fish, organizeWords(organizing(item.id))]);
  if (item.mode === 'long' && item.status === 'done' && item.drive_state === 'pending') tags.push(['wait', 'cloud', '等待存入 Drive']);
  if (item.drive_state === 'done' && item.mode === 'long' && !item.category) {
    const path = detail && item.drive_path ? '已存 Drive：' + item.drive_path : '已存 Drive';
    tags.push(['ok', 'cloud', path]);
  }
  return tags;
}
function tagHtml(tags) {
  return tags.map(([kind, name, text]) => `<span class="rl-tag ${kind}">${name.startsWith('fish')
    ? `<span class="hdy-wait is-icon${name === 'fish-new' ? ' is-new' : ''}" aria-hidden="true"></span>` : icon(name, 13, 2.4)}${esc(text)}</span>`).join('');
}
function modeChip(mode) {
  const [name, mark] = MODES[mode] || MODES.note;
  return `<span class="rl-mode ${esc(mode)}">${icon(mark, 13, 2.3)}${esc(name)}</span>`;
}
function setDot(on) {
  document.querySelectorAll('[data-notes-view="recordings"] .rl-new-dot, .library-link .rl-new-dot').forEach(dot => dot.classList.toggle('is-on', on));
}
let listPlayback = false;
function applyDetailChrome() {
  const header = document.querySelector('#page-header');
  const root = libraryRoot();
  const open = Boolean(root && !root.hidden && !wide() && !listPlayback && ui.selected && ui.detail);
  root?.classList.toggle('is-detail', open);
  root?.classList.toggle('is-wide', wide());
  if (open) header?.setAttribute('data-rl-detail', '');
  else header?.removeAttribute('data-rl-detail');
}

function ensureTab(root) {
  if (!root) return;
  checkLibraryOwner();
  const tabs = root.querySelector(':scope > .notes-view-tabs');
  if (!tabs) return;
  let button = tabs.querySelector('[data-notes-view="recordings"]');
  let section = root.querySelector('#notes-recordings');
  if (!state.recordingLibrary) {
    if (section) stopPlayer();
    button?.remove();
    section?.remove();
    return;
  }
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.dataset.notesView = 'recordings';
    button.setAttribute('aria-pressed', 'false');
    button.append('录音');
    const dot = document.createElement('span');
    dot.className = 'rl-new-dot';
    dot.setAttribute('aria-hidden', 'true');
    button.append(dot);
    tabs.append(button);
  }
  if (!section) {
    section = document.createElement('section');
    section.id = 'notes-recordings';
    section.hidden = true;
    section.setAttribute('aria-label', '录音库');
    root.append(section);
  }
  if (!badgeStarted) {
    badgeStarted = true;
    void refresh(false);
  }
  paintConfirmHint(root);
}
// 有随手记等本人点「存进碎碎念」（重试出来的、字太少或像乱出字的）：碎碎念页日期那一栏下面给一条看得见的提示，
// 点了去录音页，别让它悄悄躺着（2026-12-16）。
function paintConfirmHint(root = document.querySelector('#daily-notes')) {
  if (!root || ui.deleted || !ui.loaded) return;
  const waiting = state.recordingLibrary ? ui.days.flatMap(day => day.items || []).filter(item => !item.deleted_at) : [];
  const count = waiting.filter(item => item.confirmation === 'save-note').length, parked = waiting.filter(item => item.pendingKind).length;
  let hint = root.querySelector('.rl-confirm-hint');
  const anchor = root.querySelector('#notes-today .notes-daycard') || root.querySelector('.notes-daycard');
  if (!(count + parked) || !anchor) { hint?.remove(); return; }
  if (!hint) {
    hint = document.createElement('button');
    hint.type = 'button'; hint.className = 'rl-confirm-hint'; hint.dataset.rlAction = 'confirm-hint';
  }
  if (anchor.nextElementSibling !== hint) anchor.after(hint);
  const text = [count ? `有 ${count} 条录音等你确认` : '', parked ? `${count ? '' : '有 '}${parked} 条录音待归类` : ''].filter(Boolean).join('，');
  if (hint.textContent !== text) hint.textContent = text;
}
/** 安卓 App 能锁屏录课时，录音页顶上的入口（原生长录音，录前就定成长录音）。 */
function lectureEntry() {
  return state.lectureScope && hasLectureBridge() && !window.HaoduoyuApp?.nativeTextOnly ? `<div class="rl-lecture-entry">
    <button type="button" class="btn rl-lecture-start" data-rl-action="lecture-start">${icon('mic', 16, 2.2)}锁屏录长的</button>
    <span>上课、开会：可以锁屏，最长 3 小时，录完存成长录音</span></div>` : '';
}
function render(root) {
  checkLibraryOwner();
  const section = root?.querySelector?.('#notes-recordings');
  if (!section || !state.recordingLibrary) return;
  // 切标签只会隐藏详情。改名期间离开过，回来不能沿用旧标题和旧播放地址。
  if (ui.detail && renameSignal?.aborted && renameSignal === detailController?.signal) {
    clearSelection();
    paintList();
  }
  // 手机可能用上次的许可先打开录音库，日记开关随后才到。
  if (section.dataset.rlHistory !== String(Boolean(state.historyRecordings))) {
    section.dataset.rlHistory = String(Boolean(state.historyRecordings));
    delete section.dataset.rlReady;
  }
  if (section.dataset.rlDiary !== String(state.diaryPage)) {
    if (!state.diaryPage) { clearSelection(); ui.archive = []; }
    delete section.dataset.rlReady;
    section.dataset.rlDiary = String(state.diaryPage);
  }
  if (section.dataset.rlReady !== '1') {
    section.dataset.rlReady = '1';
    paintShell(section);
    paintList();
    if (!badgeStarted || state.diaryPage) {
      badgeStarted = true;
      void refresh(false);
    }
  }
  if (ui.detail?.sending) sentNow(ui.detail, findItem(ui.detail.id)); // 人在别的页时传完的，回来就换
  paintLectureEntry(section);
  applyDetailChrome();
}
// 能不能锁屏录课是和 App 对过以后才知道的：每次画录音页都对一下顶上那块，不重画整页。
function paintLectureEntry(section) {
  const slot = section.querySelector?.('.rl-lecture-slot');
  const html = lectureEntry();
  if (slot && slot.dataset.on !== String(Boolean(html))) { slot.dataset.on = String(Boolean(html)); slot.innerHTML = html; }
}
function clearHeader() {
  closeLocalTranscription();
  detailController?.abort();
  transferClose(); // 进度窗口跟着录音库走：离开这一页就收起，上传照常

  // 切回碎碎念时详情还在 DOM 里。只暂停，回来仍能从原位置继续。
  if (libraryRoot()?.hidden) {
    closeHistory(libraryRoot()?.querySelector?.('.rl-history'));
    libraryRoot()?.querySelectorAll?.('.rl-history audio').forEach(node => node.pause());
    audioNode()?.pause();
    releaseLocalPlayer();
  }
  document.querySelector('#page-header')?.removeAttribute('data-rl-detail');
  libraryRoot()?.classList.remove('is-detail');
}

// 来源：好多鱼自己录的、得到大脑搬来的、从文件导入的。「导入」只认网站记下的标记，登录的主人才读得到，所以只给主人这一项。
function sourceOptions() {
  if (ui.source === 'import' && !state.me?.login || ui.source === 'dedao' && !state.diaryPage) ui.source = 'all';
  return [['all','全部来源'],['haoduoyu','好多鱼'],...(state.diaryPage ? [['dedao','得到大脑']] : []),...(state.me?.login ? [['import','导入']] : [])]
    .map(([value,label]) => `<option value="${value}"${value === ui.source ? ' selected' : ''}>${label}</option>`).join('');
}
function archiveTools() {
  return `<div class="dj-tools"><label class="dj-search">${icon('search')}
    <input type="search" class="rl-search" maxlength="40" placeholder="搜标题和录音里说的话" aria-label="搜标题和录音里说的话" value="${esc(ui.query)}">
    </label><button type="button" class="dj-btn rl-filter-toggle" data-rl-action="filters"
      aria-expanded="${ui.source !== 'all' || ui.filter !== 'all'}">筛选</button></div>
    <div class="rl-toolbar"><select class="dj-btn rl-source${ui.source === 'all' ? '' : ' is-on'}" aria-label="录音来源">${sourceOptions()}</select>
      ${kindFilters()}${importButton()}</div>`;
}
const KIND_TABS = [['long','长录音'],['diary','日记录音']];
const libraryTabs = () => KIND_TABS;
const kindFilters = () => `<div class="rl-nav-row"><div class="segmented rl-kind-tabs" role="group" aria-label="按种类筛选">${libraryTabs().map(([mode,label]) =>
  `<button type="button" data-rl-action="filter" data-mode="${mode}" aria-pressed="${ui.filter === mode}">${label}</button>`).join('')}</div>
  <div class="rl-browse-switch" role="group" aria-label="长录音浏览方式"${ui.filter === 'diary' ? ' hidden' : ''}>
    <button type="button" data-rl-action="browse-by" data-by="date" aria-pressed="${ui.browseBy !== 'tag'}">按年月</button>
    <button type="button" data-rl-action="browse-by" data-by="tag" aria-pressed="${ui.browseBy === 'tag'}">按标签</button>
  </div></div>`;
// 从这台设备选录音文件。仅登录的主人可导入，空闲时隐藏进度。
const importButton = () => state.me?.login ? `<div class="rl-import-bar">${transferButtonHtml()}${localTranscriptionButton()}
  <button type="button" class="btn primary rl-new" data-rl-action="import">${icon('plus', 16)}导入录音</button>
  <input type="file" class="rl-import-file" accept="audio/*,.mp3,.m4a,.mp4,.wav,.webm,.ogg,.opus,.aac,.flac" multiple hidden></div>` : '';
function paintShell(section) {
  closeHistory(section.querySelector?.('.rl-history'), true);
  section.classList.toggle('is-wide', wide());
  section.innerHTML = `<div class="rl-lib${state.diaryPage ? ' rl-archive' : ''}">
    <div class="rl-top-bar">
      <div class="rl-top-head"><strong class="rl-brand">录音库</strong>${importButton()}</div>
      ${kindFilters()}
    </div>
    <div class="rl-label-problem" role="status" hidden></div>
    <div class="rl-lecture-slot"></div>
    <div class="rl-body">
      <aside class="rl-rail" aria-label="录音库筛选栏" hidden></aside>
      <div class="rl-main">
        <label class="rl-search-box">${icon('search', 16)}
          <input type="search" class="rl-search" maxlength="60" placeholder="搜标题、标签或说过的话" aria-label="搜标题、标签或说过的话" value="${esc(ui.query)}">
        </label>
        <div class="rl-compact-tags" role="group" aria-label="按标签筛选" hidden></div>
        <div class="rl-tools-row"></div>
        <div class="rl-pop-panel" hidden></div>
        <div class="rl-period-info" hidden></div>
        <div class="rl-list"></div>
        <div class="rl-list-more"></div>
        <p class="rl-foot"></p>
        <p class="rl-quiet"></p>
      </div>
      <div class="rl-pane"></div>
    </div>
  </div>`;
  transferWatch();
  section.querySelector('.rl-import-file')?.addEventListener('change', event => {
    const files = [...event.target.files];
    event.target.value = '';
    if (files.length) void importFiles(files);
  });
  section.querySelector('.rl-search').addEventListener('input', event => {
    ++ticket;
    ui.query = event.target.value;
    ui.pop = '';
    if (state.diaryPage) clearSelection();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { ui.before = ''; ui.historyQueryKey = ''; void refresh(false); }, 300);
  });
  section.querySelector('.rl-pop-panel')?.addEventListener('change', event => {
    const sel = event.target.closest('.rl-diary-month-select');
    if (sel) { ui.diaryMonth = sel.value; paintList(false); }
  });
}
// 从全局搜索点过来：录音库一打开就按这几个字找（空的就是清掉）。这里只记下，画出来时再去读。
function searchLibrary(query) {
  ++ticket;
  clearTimeout(searchTimer);
  clearSelection();
  Object.assign(ui, {
    filter: 'long', browseBy: 'date', selectedDate: '', selectedTags: [], pop: '', source: 'all',
    label: '', query: String(query).slice(0, 60), deleted: false, before: '', days: [], historyQueryKey: '', loaded: false,
  });
  badgeStarted = false;
  delete libraryRoot()?.dataset.rlReady;
}
function metricPercent(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
}
function applyRecordingMetrics(root) {
  if (!root?.querySelectorAll) return;
  for (const node of root.querySelectorAll('[data-rl-pct]')) {
    node.style.setProperty('--w', metricPercent(node.dataset.rlPct) + '%');
  }
  for (const node of root.querySelectorAll('[data-rl-h]')) {
    const n = Number(node.dataset.rlH);
    node.style.setProperty('--h', Number.isFinite(n) && n >= 0 && n <= 80 ? n + 'px' : '0px');
  }
}
// 不放宽网站的媒体来源限制。点回听才解码，最多保留一段，离开详情就停。
let localPlayer;
function releaseLocalPlayer() {
  const player = localPlayer;
  localPlayer = null;
  if (!player) return;
  syncListPlayback();
  player.button.textContent = '回听本机原声';
  player.button.disabled = false;
  void player.context.close().catch(() => {});
}
function localCurrent(player) {
  return player === localPlayer && player.item === ui.detail && player.owner === voiceOwner() && player.button.isConnected;
}
async function playLocalPart(player, index) {
  const {context,button,parts} = player;
  if (!localCurrent(player) || !parts[index]) {
    if (player === localPlayer) releaseLocalPlayer();
    return;
  }
  button.disabled = true;
  button.textContent = '正在读取原声…';
  try {
    const buffer = await context.decodeAudioData(await parts[index].blob.arrayBuffer());
    if (!localCurrent(player)) {
      if (player === localPlayer) releaseLocalPlayer();
      return;
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => { source.disconnect(); void playLocalPart(player,index+1); };
    source.start();
    syncListPlayback();
    button.textContent = '暂停回听' + (parts.length > 1 ? ' · 第 ' + (index+1) + ' 段' : '');
    button.disabled = false;
  } catch {
    if (player !== localPlayer) return;
    releaseLocalPlayer();
    toast('这台设备未能播放本机原声，原文件仍在。',true);
  }
}
async function listenLocal(button) {
  const item = ui.detail, owner = voiceOwner();
  if (!item?.pendingKind || button.disabled || !owner) return;
  try {
    if (localPlayer && localCurrent(localPlayer)) {
      const {context} = localPlayer;
      const pause = context.state === 'running';
      await (pause ? context.suspend() : context.resume());
      syncListPlayback();
      button.textContent = pause ? '继续回听' : '暂停回听';
      return;
    }
    releaseLocalPlayer();
    const context = new (window.AudioContext || window.webkitAudioContext)({sampleRate:16000});
    const player = localPlayer = {context,button,item,owner};
    button.disabled = true;
    await context.resume();
    const rows = await pickRows(item.id).catch(() => []);
    if (player !== localPlayer) return;
    const byId = new Map(rows.map(row => [row.id,row]));
    for (const row of heldRows.values()) if (row.recordingId === item.id) byId.set(row.id,row);
    player.parts = [...byId.values()].filter(row => row.owner === owner && row.pick && row.blob?.size).sort((a,b) => a.seq-b.seq);
    if (!player.parts.length) { releaseLocalPlayer(); toast('没找到本机原声，请刷新录音库。',true); return; }
    await playLocalPart(player,0);
  } catch {
    if (localPlayer?.button === button) releaseLocalPlayer();
    if (item === ui.detail) toast('这台设备未能播放本机原声，原文件仍在。',true);
  }
}
function stopPlayer() {
  releaseLocalPlayer();
  const node = document.getElementById?.('rl-audio');
  if (!node) return;
  if (playbackWait.has(node)) node.removeEventListener('loadedmetadata', playbackWait.get(node));
  playbackWait.delete(node);
  node.pause?.();
  if (node.dataset) delete node.dataset.seq;
  node.removeAttribute?.('src');
  node.load?.();
  ui.playing = false;
}
function clearSelection() {
  closeLocalTranscription();
  listPlayback = false;
  detailController?.abort();
  stopPlayer();
  ui.selected = '';
  ui.detail = null;
  paneKey = '';
}
function allModeItems(mode = ui.filter) {
  const days = libraryDays();
  if (ui.deleted) return days.flatMap(g => g.items || []);
  const groups = state.diaryPage ? recordingGroups(days, ui.archive, 'all', mode) : days;
  const base = groups.flatMap(g => g.items || []).filter(item =>
    !item.pendingKind && (item.mode === mode || (mode === 'long' && savedNoteCopy(item)))
  );
  if (mode === 'long' && ui.historyItems.length) {
    return mergeLongRecordings(base, ui.historyItems);
  }
  return base;
}

function normalizeIndexItem(row, mode) {
  if (!row) return null;
  if (row.kind === 'history') return normalizeHistoryItem(row);
  const day = row.date || row.business_day || '';
  return {
    ...row,
    mode: row.mode || mode,
    date: day,
    business_day: day,
    readOnly: row.kind === 'archive' ? true : Boolean(row.readOnly),
    archiveId: row.archive_id || row.archiveId || '',
    imported: row.origin === 'import' || row.source === 'import' || Boolean(row.imported),
  };
}

function indexQuerySignature() {
  return JSON.stringify([
    ui.filter, ui.query.trim(), ui.source, ui.selectedDate,
    ui.selectedTags, ui.filter === 'diary' && !ui.diaryEarlier && !ui.selectedDate,
  ]);
}

function buildIndexParams(append, withFacets) {
  const mode = ui.filter === 'diary' ? 'diary' : 'long';
  const params = new URLSearchParams({ mode, limit: '25' });
  if (withFacets) params.set('facets', '1');
  const q = ui.query.trim();
  if (q) params.set('q', q);
  if (ui.source && ui.source !== 'all') params.set('source', ui.source);
  if (ui.selectedDate === UNDATED_KEY) params.set('undated', '1');
  else if (/^\d{4}$/.test(ui.selectedDate)) params.set('year', ui.selectedDate);
  else if (/^\d{4}-\d{2}$/.test(ui.selectedDate)) params.set('month', ui.selectedDate);
  else if (/^\d{4}-\d{2}-\d{2}$/.test(ui.selectedDate)) params.set('date', ui.selectedDate);
  else if (mode === 'diary' && ui.diaryEarlier) params.set('earlier', '1');
  if (mode === 'long') {
    if (ui.selectedTags.includes(UNTAGGED_KEY)) params.set('untagged', '1');
    else if (ui.selectedTags.length) params.set('tags', ui.selectedTags.join(','));
  }
  if (append && ui.indexNext != null) params.set('offset', String(ui.indexNext));
  return params;
}

let indexSeq = 0;

async function loadIndexPage(append = false, forceFacets = false) {
  if (!state.me?.login || ui.deleted) return false;
  if (append && ui.indexLoading) return false;
  const sig = indexQuerySignature();
  if (!append && !forceFacets && ui.indexAvailable && ui.indexQueryKey === sig && !ui.indexLoading) return true;
  const owner = recordingOwner(), mode = ui.filter === 'diary' ? 'diary' : 'long';
  const seq = ++indexSeq;
  ui.indexLoading = true;
  try {
    const withFacets = !append && (forceFacets || !ui.indexFacets);
    const params = buildIndexParams(append, withFacets);
    const data = await api('/recordings/index?' + params, { headers: authHeaders(), cache: 'no-store', silent: true });
    if (seq !== indexSeq || owner !== recordingOwner()) return false;
    const incoming = (data?.items || []).map(r => normalizeIndexItem(r, mode)).filter(Boolean);
    if (append) {
      const seen = new Set(ui.indexItems.map(x => x.id));
      ui.indexItems = [...ui.indexItems, ...incoming.filter(x => !seen.has(x.id))];
    } else {
      ui.indexItems = incoming;
    }
    const nextOff = data?.next ?? (data?.has_more ? ui.indexItems.length : null);
    ui.indexNext = typeof nextOff === 'number' ? nextOff : null;
    if (data?.facets) ui.indexFacets = data.facets;
    ui.indexAvailable = true;
    ui.indexQueryKey = sig;
    ui.loaded = true;
    paintList(false);
    return true;
  } catch {
    if (seq === indexSeq && !append) ui.indexAvailable = false;
    return false;
  } finally {
    if (seq === indexSeq) ui.indexLoading = false;
  }
}

function visibleItems() {
  if (ui.indexAvailable && !ui.deleted) return ui.indexItems;
  const mode = ui.filter === 'diary' ? 'diary' : 'long';
  const rows = allModeItems(mode);
  if (ui.deleted) return rows;
  return filterLibraryItems(rows, {
    mode,
    query: ui.query,
    source: ui.source,
    date: ui.selectedDate,
    selectedTags: ui.selectedTags,
    recent30: mode === 'diary' && !ui.diaryEarlier && !ui.selectedDate,
    todayIso: dailyNotesToday(),
    labelsFn: labelsOf,
    importedFn: importedRecording,
  });
}

function visibleGroups() {
  const hits = visibleItems();
  const byDay = new Map();
  for (const item of hits) {
    const day = isoDayOf(item);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(item);
  }
  return [...byDay.entries()].map(([day, items]) => ({ day, items }));
}

function historyQuerySignature() {
  return JSON.stringify([ui.query.trim(), ui.selectedDate === UNDATED_KEY ? 'pending' : ui.selectedDate]);
}

async function loadHistoryPage(append = false) {
  if (!state.historyRecordings || !state.me?.login || ui.deleted || ui.historyLoading) return;
  const sig = historyQuerySignature();
  if (!append && ui.historyLoaded && ui.historyQueryKey === sig) return;
  const owner = recordingOwner();
  ui.historyLoading = true;
  try {
    const params = new URLSearchParams();
    const q = ui.query.trim();
    if (q) params.set('q', q);
    if (ui.selectedDate === UNDATED_KEY) {
      params.set('pending', '1');
    } else if (/^\d{4}$/.test(ui.selectedDate)) {
      params.set('from', `${ui.selectedDate}-01-01`);
      params.set('to', `${ui.selectedDate}-12-31`);
    } else if (/^\d{4}-\d{2}$/.test(ui.selectedDate)) {
      const y = Number(ui.selectedDate.slice(0, 4)), m = Number(ui.selectedDate.slice(5, 7));
      const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      params.set('from', `${ui.selectedDate}-01`);
      params.set('to', last);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(ui.selectedDate)) {
      params.set('from', ui.selectedDate);
      params.set('to', ui.selectedDate);
    }
    if (append && ui.historyNext != null) params.set('offset', String(ui.historyNext));
    const data = await api('/history-recordings' + (params.toString() ? '?' + params : ''), {
      headers: authHeaders(),
      cache: 'no-store',
      silent: true,
    });
    if (owner !== recordingOwner()) return;
    const incoming = (data?.items || []).map(normalizeHistoryItem);
    ui.historyItems = append ? mergeLongRecordings(ui.historyItems, incoming) : incoming;
    ui.historyNext = data?.next ?? null;
    ui.historyLoaded = true;
    ui.historyQueryKey = sig;
    paintList(false);
  } catch {
    // 历史索引暂不可用时不阻塞主列表
  } finally {
    ui.historyLoading = false;
  }
}

function normalizeDateFacets(rows) {
  const f = ui.indexAvailable && ui.indexFacets;
  if (!f) return computeDateFacets(rows);
  const years = Array.isArray(f.years)
    ? f.years.map(y => (typeof y === 'string' ? { year: y, count: 0 } : { year: String(y.year), count: Number(y.count || 0) }))
    : Object.entries(f.years || {}).map(([year, count]) => ({ year, count: Number(count || 0) })).sort((a, b) => b.year.localeCompare(a.year));
  const rawMonths = Array.isArray(f.months)
    ? f.months.map(m => ({ month: String(m.month), count: Number(m.count || 0) }))
    : Object.entries(f.months || {}).map(([month, count]) => ({ month, count: Number(count || 0) }));
  const monthsByYear = year => rawMonths
    .filter(m => m.month.startsWith(year + '-'))
    .sort((a, b) => b.month.localeCompare(a.month))
    .map(m => ({ month: m.month, label: `${Number(m.month.slice(5, 7))}月`, count: m.count }));
  return { total: Number(f.total ?? rows.length), years, monthsByYear, undated: Number(f.undated || 0) };
}

function normalizeTagFacets(rows) {
  const f = ui.indexAvailable && ui.indexFacets;
  if (!f) return computeTagFacets(rows, labelChoices(), labelsOf);
  const tags = Array.isArray(f.tags)
    ? f.tags.map(t => ({ name: String(t.label ?? t.name ?? ''), count: Number(t.count || 0) })).filter(t => t.name)
    : Object.entries(f.tags || {}).map(([name, count]) => ({ name, count: Number(count || 0) }));
  return { total: Number(f.total ?? rows.length), tags, untagged: Number(f.untagged || 0) };
}

function renderDateRail(rows) {
  const facets = normalizeDateFacets(rows);
  const year = /^\d{4}/.test(ui.selectedDate) ? ui.selectedDate.slice(0, 4) : '';
  const months = year ? facets.monthsByYear(year) : [];
  const btn = (value, label, count, on) =>
    `<button type="button" class="rl-facet-btn${on ? ' is-on' : ''}" data-rl-action="pick-date" data-date="${esc(value)}" aria-pressed="${on}">
      <span>${esc(label)}</span><small>${count}条</small></button>`;
  return `<div class="rl-archive-nav">
    <div class="rl-archive-head"><b>按年月找</b>
      <button type="button" class="rl-link-btn" data-rl-action="pick-date" data-date="">全部 ${facets.total} 条</button>
    </div>
    <div class="rl-years">${facets.years.map(y => btn(y.year, `${y.year}年`, y.count, y.year === year)).join('')}
      ${facets.undated ? btn(UNDATED_KEY, '日期未定', facets.undated, ui.selectedDate === UNDATED_KEY) : ''}
    </div>
    ${year ? `<div class="rl-rail-muted">${esc(year)} 年 · 有录音的月份</div>
      <div class="rl-months">${btn(year, '全年', facets.years.find(y => y.year === year)?.count || 0, ui.selectedDate === year)}
        ${months.map(m => btn(m.month, m.label, m.count, ui.selectedDate === m.month)).join('')}
      </div>` : ''}
  </div>`;
}

function renderTagNav(rows) {
  const facets = normalizeTagFacets(rows);
  const allOn = !ui.selectedTags.length;
  const untaggedOn = ui.selectedTags.includes(UNTAGGED_KEY);
  const dot = color => `<i class="rl-dot" style="--c:${esc(color)}"></i>`;
  return `<div class="rl-tags-nav">
    <button type="button" class="rl-tag-pill${allOn ? ' is-on' : ''}" data-rl-action="pick-tag" data-tag="" aria-pressed="${allOn}">
      ${dot('#7b7468')}<span>全部</span><small>${facets.total}</small>
    </button>
    ${facets.tags.filter(t => t.count > 0 || ui.selectedTags.includes(t.name)).map(t => {
      const on = ui.selectedTags.includes(t.name);
      return `<button type="button" class="rl-tag-pill${on ? ' is-on' : ''}" data-rl-action="pick-tag" data-tag="${esc(t.name)}" aria-pressed="${on}">
        ${dot(tagColorOf(t.name))}<span>${esc(t.name)}</span><small>${t.count}</small>
      </button>`;
    }).join('')}
    <button type="button" class="rl-tag-pill rl-tag-untagged${untaggedOn ? ' is-on' : ''}"
      data-rl-action="pick-tag" data-tag="${UNTAGGED_KEY}" aria-pressed="${untaggedOn}">
      ${dot('#c5bfb1')}<span>未标注</span><small>${facets.untagged}</small>
    </button>
  </div>`;
}

function renderDiaryCalendar(rows) {
  const months = computeDiaryMonths(rows);
  const fallbackMonth = (dailyNotesToday() || new Date().toISOString().slice(0, 10)).slice(0, 7);
  const activeMonth = ui.diaryMonth && months.includes(ui.diaryMonth) ? ui.diaryMonth : (months[0] || fallbackMonth);
  ui.diaryMonth = activeMonth;
  const [y, m] = activeMonth.split('-').map(Number);
  const activeDays = new Set(rows.map(isoDayOf).filter(d => d.startsWith(activeMonth)));
  const firstDow = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(y, m, 0).getDate();
  const options = [...new Set([activeMonth, ...months])]
    .map(ym => `<option value="${esc(ym)}"${ym === activeMonth ? ' selected' : ''}>${esc(ym)}</option>`).join('');
  let cells = ['一', '二', '三', '四', '五', '六', '日'].map(d => `<span class="rl-cal-head">${d}</span>`).join('');
  cells += '<span></span>'.repeat(firstDow);
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${activeMonth}-${String(d).padStart(2, '0')}`;
    if (activeDays.has(iso)) {
      const on = ui.selectedDate === iso ? ' is-on' : '';
      cells += `<button type="button" class="rl-cal-day${on}" data-rl-action="pick-date" data-date="${iso}">${d}</button>`;
    } else {
      cells += `<span>${d}</span>`;
    }
  }
  return `<div class="rl-pop">
    <div class="rl-pop-row">
      <select class="rl-diary-month-select" aria-label="选择年月">${options}</select>
      <button type="button" class="rl-link-btn" data-rl-action="pick-date" data-date="">最近30天</button>
      <button type="button" class="rl-link-btn" data-rl-action="diary-month-pick" data-month="${esc(activeMonth)}">整月</button>
    </div>
    <div class="rl-cal-grid">${cells}</div>
    <small class="rl-cal-hint">着色日期有录音，点年月可跳到往年</small>
  </div>`;
}

function renderPopPanel(rows, mode, desktop) {
  if (!ui.pop) return '';
  if (ui.pop === 'filter') {
    const sources = computeSourceFacets(rows, importedRecording);
    const chip = (code, label) => {
      const on = ui.source === code;
      return `<button type="button" class="rl-chip${on ? ' is-on' : ''}" data-rl-action="pick-source" `
        + `data-source="${esc(code)}" aria-pressed="${on}">${esc(label)}</button>`;
    };
    return `<div class="rl-pop"><div class="rl-pop-title">录音来源</div>
      <div class="rl-pop-row">${chip('all', '全部')}${sources.map(s => chip(s.code, s.label)).join('')}</div></div>`;
  }
  if (ui.pop === 'date') {
    if (mode === 'diary') return renderDiaryCalendar(rows);
    if (!desktop) return `<div class="rl-pop">${renderDateRail(rows)}</div>`;
  }
  return '';
}

/** 这条算哪个来源。「导入」只认两样：网站记下的标记，或这台设备上还带着导入标记、没传完的那条。别的不猜，照旧算好多鱼。 */
const recordingOrigin = item => originOfItem(item, importedRecording);
const savedNoteCopy = item => item.mode === 'note' && item.status === 'done' && item.note_entry_id && item.has_recording_copy;
function recoveryCards(items,desktop,open) {
  if (ui.deleted || ui.query || !['all','haoduoyu'].includes(ui.source)) return '';
  const pending = items.filter(item => !savedNoteCopy(item) && (item.pendingKind ||
    item.mode === 'note' && (item.localOnly || item.localPending || item.confirmation === 'save-note' || item.status === 'failed')));
  if (!pending.length) return '';
  return `<details class="rl-recovery" ${open?'open':''}><summary>需要处理的录音 · ${pending.length}</summary>
    ${pending.map(item => cardHtml(item,desktop)).join('')}</details>`;
}
function groupHtml(hits, mode, desktop) {
  const today = dailyNotesToday();
  const groupByTag = mode === 'long' && ui.browseBy === 'tag';
  let prev = '';
  return hits.map(item => {
    const day = isoDayOf(item);
    let heading = '';
    if (!groupByTag) {
      if (mode === 'long') {
        const key = day ? day.slice(0, 7) : UNDATED_KEY;
        if (key !== prev) {
          const count = hits.filter(v => (isoDayOf(v) ? isoDayOf(v).slice(0, 7) : UNDATED_KEY) === key).length;
          heading = `<h3 class="rl-day">${esc(periodLabel(key))} · ${count} 条</h3>`;
          prev = key;
        }
      } else {
        if (day !== prev) {
          heading = `<h3 class="rl-day">${esc(dayHeading(day, today))}</h3>`;
          prev = day;
        }
      }
    }
    return heading + cardHtml(item, desktop);
  }).join('');
}
function paintLibraryControls(root, mode, modeRows, hits, showRail) {
  root.querySelectorAll('.rl-kind-tabs [data-mode]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  });
  const browseSwitch = root.querySelector('.rl-browse-switch');
  if (browseSwitch) {
    browseSwitch.hidden = mode === 'diary' || ui.deleted;
    browseSwitch.querySelectorAll('[data-by]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.by === ui.browseBy));
    });
  }
  const rail = root.querySelector('.rl-rail');
  if (rail) {
    rail.hidden = !showRail;
    rail.innerHTML = showRail ? (ui.browseBy === 'tag' ? renderTagNav(modeRows) : renderDateRail(modeRows)) : '';
  }
  const compact = root.querySelector('.rl-compact-tags');
  if (compact) {
    const showCompact = !showRail && mode === 'long' && ui.browseBy === 'tag' && !ui.deleted;
    compact.hidden = !showCompact;
    compact.innerHTML = showCompact ? renderTagNav(modeRows) : '';
  }
  const tools = root.querySelector('.rl-tools-row');
  if (tools) {
    const sourceText = ui.source === 'all' ? '筛选' : originLabelOf(ui.source);
    let leftHtml = '';
    if (mode === 'long' && ui.browseBy === 'tag') {
      const labelTitle = !ui.selectedTags.length ? '全部'
        : ui.selectedTags.includes(UNTAGGED_KEY) ? '未标注' : ui.selectedTags.join(' + ');
      leftHtml = `<strong>${esc(labelTitle)} <small>· ${hits.length} 条</small></strong>`;
    } else if (showRail) {
      leftHtml = `<span class="rl-tools-muted">${esc(periodLabel(ui.selectedDate))} · ${hits.length} 条</span>`;
    } else {
      const dateText = mode === 'diary'
        ? (ui.selectedDate ? periodLabel(ui.selectedDate) : (ui.diaryEarlier ? '全部日期' : '最近30天'))
        : periodLabel(ui.selectedDate);
      leftHtml = `<button type="button" class="rl-tool-btn" data-rl-action="toggle-pop" data-pop="date">▦ ${esc(dateText)} ﹀</button>`;
    }
    const activeCls = ui.source !== 'all' ? ' is-active' : '';
    tools.innerHTML = `${leftHtml}<button type="button" class="rl-tool-btn${activeCls}" `
      + `data-rl-action="toggle-pop" data-pop="filter">${esc(sourceText)} ≡</button>`;
  }
  const popPanel = root.querySelector('.rl-pop-panel');
  if (popPanel) {
    if (showRail && ui.pop === 'date') ui.pop = '';
    const popHtml = renderPopPanel(modeRows, mode, showRail);
    popPanel.hidden = !popHtml;
    popPanel.innerHTML = popHtml;
  }
  const periodInfo = root.querySelector('.rl-period-info');
  if (periodInfo) {
    const showPeriod = mode === 'diary' && !ui.selectedDate && !ui.deleted;
    periodInfo.hidden = !showPeriod;
    if (showPeriod) {
      const today = dailyNotesToday() || new Date().toISOString().slice(0, 10);
      const start = shiftDaysIso(today, -29);
      periodInfo.textContent = ui.diaryEarlier
        ? `包含更早的日记录音 · 共 ${hits.length} 条`
        : `${periodLabel(start)} — ${periodLabel(today)}`;
    }
  }
}

let recordingListHtml = '';
function paintList(withDetail = true) {
  const root = libraryRoot();
  const list = root?.querySelector('.rl-list');
  if (!list) return;
  const desktop = wide();
  const mode = ui.filter === 'diary' ? 'diary' : 'long';
  const showRail = desktop && mode === 'long' && !ui.deleted;
  root.classList.toggle('is-wide', desktop);
  root.querySelector('.rl-body')?.classList.toggle('has-rail', showRail);
  const items = allItems();
  const recovery = recoveryCards(items, desktop, list.querySelector?.('.rl-recovery')?.open);
  const modeRows = allModeItems(mode);
  const hits = visibleItems();
  paintLibraryControls(root, mode, modeRows, hits, showRail);
  paintLabelProblem(root);
  let html;
  if (!ui.loaded && !phoneRows.length) {
    html = '<p class="rl-note hdy-wait" role="status">正在读取录音库…</p>';
  } else if (ui.deleted && ui.readError) {
    html = '<button type="button" class="btn" data-rl-action="reload">最近删除没读出来，点这里重试</button>';
  } else if (!hits.length && !recovery) {
    const hasFilter = !ui.deleted && (ui.query || ui.selectedDate || ui.selectedTags.length || ui.source !== 'all');
    html = `<div class="rl-empty"><p class="rl-note">${ui.deleted ? '最近删除里是空的。' : '没有匹配的录音'}</p>`
      + (hasFilter ? '<button type="button" class="rl-link-btn" data-rl-action="clear-filters">清空条件</button>' : '') + '</div>';
  } else {
    html = groupHtml(hits, mode, desktop) + recovery;
    if (ui.archiveError && state.diaryPage && !ui.deleted) {
      html += '<button type="button" class="btn" data-rl-action="reload">旧录音没读出来，点这里重试</button>';
    }
  }
  if (!list.querySelector?.('.rl-label-new') || recordingListHtml !== html) {
    keepLabelTyping(list, () => { list.innerHTML = html; });
    applyRecordingMetrics(list);
  }
  recordingListHtml = html;
  syncListPlayback();
  const listMore = root.querySelector('.rl-list-more');
  if (listMore) {
    const buttons = [];
    if (mode === 'diary' && !ui.selectedDate && !ui.diaryEarlier && !ui.deleted) {
      buttons.push('<button type="button" class="rl-link-btn" data-rl-action="diary-earlier">查看更早的录音 ↓</button>');
    }
    if (ui.indexAvailable && ui.indexNext != null && !ui.deleted) {
      const dis = ui.indexLoading ? ' disabled' : '';
      const label = ui.indexLoading ? '正在加载更多录音…' : '加载更多录音 ↓';
      buttons.push(`<button type="button" class="rl-link-btn" data-rl-action="index-more"${dis}>${label}</button>`);
    } else if (mode === 'long' && ui.historyNext != null && !ui.deleted) {
      const dis = ui.historyLoading ? ' disabled' : '';
      const label = ui.historyLoading ? '正在加载更多历史录音…' : '加载更多历史录音 ↓';
      buttons.push(`<button type="button" class="rl-link-btn" data-rl-action="history-more"${dis}>${label}</button>`);
    }
    listMore.innerHTML = buttons.join(' ');
  }
  const foot = root.querySelector('.rl-foot');
  if (foot) {
    foot.innerHTML = ui.more && !ui.deleted ? '<button type="button" class="btn text" data-rl-action="more">加载更多网站录音</button>' : '';
  }
  const quiet = root.querySelector('.rl-quiet');
  if (quiet) {
    quiet.innerHTML = `<button type="button" class="btn text" data-rl-action="deleted"
      ${ui.deleted?'data-return-library':''}>${ui.deleted ? '返回录音库' : '最近删除'}</button>`;
  }
  if (withDetail) paintPane();
}
/** 列表里的一行小字：几点、从哪来。日期在小标题里，时长单独靠右。 */
function listMeta(item) {
  const day = isoDayOf(item);
  const when = ui.filter === 'long' && ui.browseBy === 'tag' && day
    ? day.replaceAll('-', '.')
    : [ui.filter === 'long' && day ? `${Number(day.slice(-2))}日` : '', clockOf(item)].filter(Boolean).join(' ');
  const src = originLabelOf(recordingOrigin(item));
  const tags = ui.filter === 'long' ? labelsOf(item.id).filter(t => !ui.selectedTags.includes(t)) : [];
  return [when, src, tags.length ? tags.join(' / ') : ''].filter(Boolean).join(' · ');
}
const labelChips = item => item.mode === 'long' ? labelsOf(item.id).map(name => `<span class="rl-label-chip">${esc(name)}</span>`).join('') : '';
function paintLabelProblem(root) {
  const problem = root.querySelector('.rl-label-problem'), failed = Boolean(state.me?.login) && !ui.deleted && labelsFailed(recordingOwner());
  if (!problem || problem.hidden === !failed && (!failed || problem.innerHTML)) return;
  problem.hidden = !failed;
  problem.innerHTML = failed ? `<span>标签和「导入」来源没读出来，现在看到的可能不全。</span>
    <button type="button" class="btn text" data-rl-action="labels-reload">重试</button>` : '';
}
// 能贴标签的：登录的主人、长录音、已经在网站上的（含融入长录音的历史录音）。还在这台设备上没传完的先不贴。
const canLabel = item => Boolean(state.me?.login) && item.mode === 'long' && !item.deleted_at && !item.pendingKind && !item.phone && !onDevice(item);
/** 贴标签：点一下贴上或撕掉，也能写一个新的；详情里还带「小鱼建议」确认与忽略。 */
function labelEditor(detail, at = 'detail') {
  if (!canLabel(detail)) return '';
  const owner = recordingOwner(), id = esc(detail.id);
  if (!labelsReady(owner)) return at === 'detail' && labelsFailed(owner)
    ? '<button type="button" class="btn text" data-rl-action="labels-reload">标签没读出来，点这里重试</button>' : '';
  const own = labelsOf(detail.id), open = ui.labelEdit === detail.id && ui.labelAt === at, off = ui.labelBusy ? ' disabled' : '';
  const chips = (open ? [...new Set([...own, ...labelChoices()])] : own).map(name => open
    ? `<button type="button" class="rl-chip" data-rl-action="label-toggle" data-id="${id}" data-label="${esc(name)}"
      aria-pressed="${own.includes(name)}"${off}>${own.includes(name) ? icon('check', 13, 3) : ''}${esc(name)}</button>`
    : `<button type="button" class="rl-label-chip rl-label-jump" data-rl-action="jump-tag" data-tag="${esc(name)}">`
      + `<i class="rl-dot" style="--c:${esc(tagColorOf(name))}"></i>${esc(name)}</button>`).join('');
  const sug = at === 'detail' && !open ? suggestionOf(detail.id, owner) : '';
  const sugHtml = sug ? `<div class="rl-suggestion"><span>小鱼建议</span>
    <button type="button" class="rl-sug-accept" data-rl-action="suggestion-accept" data-id="${id}" data-label="${esc(sug)}"${off}>＋ ${esc(sug)}</button>
    <button type="button" class="rl-sug-skip" data-rl-action="suggestion-dismiss" data-id="${id}" data-label="${esc(sug)}"${off}>忽略</button></div>` : '';
  return `<div class="rl-assigned">${chips}<button type="button" class="btn text rl-label-edit" data-rl-action="label-edit" data-id="${id}" data-at="${at}"
    aria-expanded="${open}">${open ? '完成' : (own.length ? '编辑标签' : '＋ 添加标签')}</button></div>
    ${open ? `<form class="rl-label-new" data-id="${id}"><input class="input" maxlength="${LABEL_MAX}" placeholder="输入新标签"
      aria-label="新标签"${off}><button type="submit" class="btn" data-rl-action="label-add" data-id="${id}"${off}>加上</button></form>` : ''}${sugHtml}`;
}
/** 列表卡片上的标签那一行：主人看到的是能直接点的「添加标签 / 改标签」，别人只看到贴着的标签。 */
function recordingCardLabels(item) {
  if (item.mode !== 'long') return '';
  const html = canLabel(item) ? labelEditor(item, 'list') : '';
  if (html) return `<div class="rl-card-labels" data-rl-action="label-box">${html}</div>`;
  const chips = labelChips(item);
  return chips ? `<div class="rl-card-labels">${chips}</div>` : '';
}
// 重画有新标签输入框的那一块时：写到一半的字、光标都留着。
function keepLabelTyping(root, paint) {
  const old = root?.querySelector?.('.rl-label-new input'), typed = old?.value || '', writing = Boolean(old) && document.activeElement === old;
  const id = old?.closest('.rl-label-new')?.dataset.id;
  paint();
  const input = root?.querySelector?.('.rl-label-new input');
  if (!input || !old || input === old || input.closest('.rl-label-new').dataset.id !== id) return;
  if (typed && !labelsOf(id).includes(typed.trim())) input.value = typed;
  if (writing) input.focus();
}
function paintLabels() {
  paintList(false);
  const slot = libraryRoot()?.querySelector('.rl-labels');
  if (!slot || !ui.detail) return;
  const next = document.createElement('div');
  next.innerHTML = labelEditor(ui.detail);
  // 后台重读列表时多半没变：不动它，正在写的新标签、打到一半的拼音都还在。
  if (next.innerHTML === slot.innerHTML) return;
  keepLabelTyping(slot, () => { slot.innerHTML = next.innerHTML; });
}
async function changeLabel(id, change) {
  if (ui.labelBusy || !id) return;
  const owner = recordingOwner();
  ui.labelBusy = true; paintLabels();
  try { await changeLabels(id, change, owner, authHeaders()); }
  catch (error) { if (owner === recordingOwner()) toast(error?.message || '标签没存上，请再试一次', true); }
  ui.labelBusy = false;
  if (owner === recordingOwner()) paintLabels();
}
function labelAction(action, target, id) {
  if (action === 'filter-label') {
    ui.label = ui.label === target.dataset.label ? '' : target.dataset.label;
    ui.labelEdit = '';
    clearSelection(); paintList();
  } else if (action === 'label-edit') {
    const at = target.dataset.at === 'list' ? 'list' : 'detail', open = ui.labelEdit === id && ui.labelAt === at;
    const typed = open && target.parentElement?.querySelector('.rl-label-new input')?.value.trim();
    ui.labelEdit = open ? '' : id; ui.labelAt = open ? '' : at;
    // 写好了没点「加上」就点「完成」：也算。存不下（满了、断网）会说一声，编辑框照样收起。
    if (typed) void changeLabel(id, { add: typed });
    paintLabels();
    if (!open) libraryRoot()?.querySelector(at === 'list' ? '.rl-list .rl-label-new input' : '.rl-labels .rl-label-new input')?.focus?.();
  }
  else if (action === 'label-toggle') {
    const name = target.dataset.label;
    void changeLabel(id, labelsOf(id).includes(name) ? { remove: name } : { add: name });
  }
  else if (action === 'label-add') {
    const input = target.closest('.rl-label-new')?.querySelector('input'), name = input?.value.trim();
    if (name) { input.value = ''; void changeLabel(id, { add: name }); }
  }
  else if (action === 'suggestion-accept') {
    const label = target.dataset.label || suggestionOf(id);
    if (!ui.labelBusy && id && label) {
      const owner = recordingOwner();
      ui.labelBusy = true; paintLabels();
      void acceptSuggestion(id, label, owner, authHeaders())
        .then(() => { if (owner === recordingOwner()) toast(`已采纳「${label}」`); })
        .catch(error => { if (owner === recordingOwner()) toast(error?.message || '标签没存上，请再试一次', true); })
        .finally(() => { ui.labelBusy = false; if (owner === recordingOwner()) paintLabels(); });
    }
  }
  else if (action === 'suggestion-dismiss') {
    const owner = recordingOwner();
    const label = target.dataset.label || suggestionOf(id, owner);
    if (id) {
      void dismissSuggestion(id, label, authHeaders(), owner);
      paintLabels();
    }
  }
  else if (action === 'jump-tag') {
    const name = target.dataset.tag || '';
    ui.filter = 'long'; ui.browseBy = 'tag'; ui.selectedTags = name ? [name] : []; ui.selectedDate = ''; ui.pop = '';
    clearSelection(); paintList();
    if (ui.indexAvailable) void loadIndexPage(false);
  }
  else if (action === 'labels-reload') void readLabels(recordingOwner(), true);
  else if (action !== 'label-box') return false; // label-box：卡片上那一行里的空白处，点了不算打开这条录音
  return true;
}
function onSubmit(event) {
  const form = event.target.closest?.('#notes-recordings .rl-label-new');
  if (!form) return;
  event.preventDefault();
  const input = form.querySelector('input'), name = input.value.trim();
  if (name) { input.value = ''; void changeLabel(form.dataset.id, { add: name }); }
}
// 导入：切好的几段照「录好的长录音」放进这台设备的待传队列，之后登记、上传、收尾、断网补传都走原来那条路。
// 每段都带着导入标记（imported）和整份文件的大小、段数：登记时告诉网站这条是导入的，进度窗口靠它算百分比。
// again：本人看过提醒、点了「仍要再导入一次」。
async function importFiles(files, { again = false } = {}) {
  const owner = voiceOwner(), first = !importBusy(); // 上一批还没处理完又选了一次：锁是上一批的，别替它松开
  if (first && state.me?.login && !again) {
    // 同一个文件又选了一次：正在传的不再收；传完的先问，免得再转写、再花一次钱。
    const sorted = transferDuplicates(owner, files);
    if (sorted.busy.length) toast(sorted.busy.map(file => '「' + (file.name || '录音') + '」').join('、') + '正在导入，没有重复导入', true);
    if (sorted.again.length) transferAsk(sorted.again);
    if (sorted.busy.length || sorted.again.length) transferOpen(sorted.again.length ? '' : 'sending');
    files = sorted.fresh;
    if (!files.length) return;
  }
  if (first) lockTake('import'); // Windows 客户端看到录音锁就不会换新版页面
  // 进度窗口开着时，「正在处理」「已导入」这两句它自己已经画着了，不再弹一条盖住它；出错的照说。
  const say = (message, bad) => { if (bad || !transferIsOpen()) toast(message, bad); };
  try { await importRecordings(files, { say, track: {
    begin: file => { const slot = transferBegin(owner, file, clip(String(file.name || '').replace(/\.[^.]+$/, '').trim() || '导入的录音', 40));
      if (first) transferOpen('sending'); return slot; },
    stored: (slot, id, parts) => transferStoredFile(slot, id, parts),
    failed: (slot, problem) => transferFailedFile(slot, problem),
  }, keep: async (parts, title) => {
    if (!voiceCanSend(owner)) throw new Error('账号已切换，没有导入');
    const last = parts.at(-1), id = crypto.randomUUID();
    const session = { id, owner, mode: 'long', title: clip(title, 40), startedAt: Date.now() - (last.startMs + last.durationMs), unregistered: true };
    const mark = { imported: true, fileBytes: parts.reduce((sum, part) => sum + (part.blob?.size || 0), 0), fileParts: parts.length };
    const rows = parts.map((part, at) => ({ ...sliceRow(session, at + 1, part.blob, part.startMs, part.durationMs, undefined, false), ...mark }));
    // 几段和收尾标记一次存进去：要么都在，要么都不在。半路关掉页面也不会剩半条传上去。
    try { await outboxPutAll([...rows, { id: id + ':finish', recordingId: id, finish: true, localOnly: false, owner, imported: true }]); }
    catch { throw new Error('这台设备空间不够，没有导入'); }
    return id;
  }, kept: () => {
    if (ui.filter === 'diary') ui.filter = 'long';
    ui.label = '';
    void refresh(false);
    void flushOutbox().then(() => refresh(false));
  } }); }
  finally { if (first) unlockTake('import'); }
}
function recordingMeta(item) {
  if (!item.category) return clock(item.started_at) + ' · ' + sourceLabel(item.source);
  return [monthDay(item.business_day), archiveCategory(item), recordingOrigin(item) === 'import' ? '导入' : sourceOf(item)].filter(Boolean).join(' · ');
}
// 老缓存中也可能有已删除的标题和正文，受保护的行永远只给找回入口。
function protectedDelete(item) {
  return item?.deleted_at && (item.title == null || item.audio_store === 'drive' || item.drive_state === 'done' ||
    (item.source === 'app' && item.mode === 'long') ||
    (item.status === 'done' && ['diary','long'].includes(item.mode) && ['pending','failed'].includes(item.drive_state)));
}
function classification(item) {
  return `<div class="rl-actions rl-classify" role="group" aria-label="归到哪一类">
      <button class="btn" type="button" data-rl-action="classify" data-mode="diary" data-id="${esc(item.id)}">${icon('diary', 16)}日记</button>
      <button class="btn" type="button" data-rl-action="classify" data-mode="long" data-id="${esc(item.id)}">${icon('long', 16)}长录音</button>
      <button class="btn text rl-danger" type="button" data-rl-action="delete" data-id="${esc(item.id)}">${icon('trash', 16)}删除</button></div>`;
}
// 列表里只写要留意的：正在转、没传完、出错。已经存好的不再每条都写一遍，点开详情能看到。
function statusRow(item) {
  const tags = tagsFor(item).filter(([kind]) => kind !== 'ok' || item.deleted_at);
  if (!item.deleted_at && item.status === 'failed' && !item.localOnly && !item.phone) {
    const reason = recordingMessage(item.error);
    if (reason && reason !== recordingMessage(item.status_label)) tags.push(['bad','alert',reason]);
    else if (!item.status_label) tags.push(['bad','alert','转写未完成，点标题查看详情']);
  }
  if (!item.deleted_at && item.readOnly && item.status_label === '暂无原声') tags.push(['wait','alert','暂无原声']);
  return tags.length ? `<div class="rl-status">${tagHtml(tags)}</div>` : '';
}
function playFromList() {
  const local = libraryRoot()?.querySelector('[data-rl-action="listen-local"]');
  if (ui.detail?.pendingKind && local) void listenLocal(local);
  else if (canPlay(ui.detail)) togglePlay();
  else toast(audioHint(ui.detail), true);
}
function audioHint(item) {
  if (item.sending || item.status === 'recording') return '原声正在上传，请稍后再听';
  if (item.audio_store === 'none' && item.transcript && !item.localOnly && item.drive_state === 'none') return '仅有文字';
  return '暂无原声可播，请稍后重试';
}
function listControl(item) {
  if (item.deleted_at || item.phone && !phoneRow(item.id)?.site || item.localOnly && !item.pendingKind) return '';
  if (item.readOnly && item.audio_count === 0) return '';
  return `<button type="button" class="rl-list-play" ${ui.selected === item.id ? 'data-current' : ''} data-rl-action="list-play" data-id="${esc(item.id)}"
    aria-label="播放：${esc(itemTitle(item))}">${icon('play',18)}</button>`;
}
function syncListPlayback() {
  const button = libraryRoot()?.querySelector('.rl-list-play[data-current]');
  if (!button || !ui.detail || button.dataset.id !== ui.detail.id) return;
  const active = Boolean(ui.playing || localPlayer?.context.state === 'running');
  const audio = audioNode();
  const duration = button.closest?.('.rl-item')?.querySelector('.rl-dur');
  if (duration && audio?.dataset?.seq && !ui.detail.unknownTiming && ui.detail.duration_ms) {
    const current = playerClock(placedMs(audio, ui.detail));
    const state = audio.ended ? '已播完' : active ? '播放中' : '已暂停';
    const text = state + ' ' + current + ' / ' + playerClock(ui.detail.duration_ms);
    if (duration.textContent !== text) duration.textContent = text;
  }
  if (button.dataset.playing === String(active)) return;
  button.dataset.playing = String(active);
  button.setAttribute('aria-label', (active ? '暂停：' : '播放：') + itemTitle(ui.detail));
  button.innerHTML = icon(active ? 'pause' : 'play',18);
}
function cardHtml(item, desktop) {
  if (protectedDelete(item)) return `<article class="rl-item">
    <div class="rl-item-top">${modeChip(item.mode)}<span class="rl-meta">${esc(monthDay(item.business_day))} ${esc(clock(item.started_at))}</span></div>
    <div class="rl-actions"><button class="btn" type="button" data-rl-action="restore" data-id="${esc(item.id)}">找回</button></div>
  </article>`;
  const selected = item.id === ui.selected;
  const failed = item.status === 'failed';
  const progress = item.pendingKind ? null : item.uploadPct != null ? Math.min(96, Math.max(4, item.uploadPct))
    : item.mode !== 'long' && (item.status === 'transcribing' || item.status === 'recording')
      ? Math.min(92, Math.max(8, (item.segment_count || 0) * 15)) : null;
  return `<article class="rl-item${failed ? ' is-failed' : ''}${selected ? ' is-selected' : ''}"
    data-rl-action="open" data-id="${esc(item.id)}">
    <div class="rl-item-top">${modeChip(item.pendingKind ? 'pending' : item.mode)}
      <span class="rl-title">${esc(itemTitle(item))}</span>${listControl(item)}</div>
    <div class="rl-meta"><span>${esc(listMeta(item))}${savedNoteCopy(item) ? ' · 有助理稿' : ''}</span>
      ${item.duration_ms > 0 ? '<span class="rl-dur">时长 ' + esc(playerClock(item.duration_ms)) + '</span>' : ''}
    </div>${recordingCardLabels(item)}
    ${item.preview && item.preview !== itemTitle(item) && !desktop && !(state.diaryPage && item.mode === 'diary' && !ui.query)
      ? `<div class="rl-preview">${esc(item.preview)}</div>` : ''}
    ${progress != null ? `<div class="rl-progress"><i data-rl-pct="${progress}"></i></div>` : ''}
    ${statusRow(item)}
    ${item.pendingKind ? classification(item) : ''}
    ${(failed || (item.phone && !item.active && !item.deleting)) && !item.confirmation && (!desktop || item.phone)
      && !item.deleted_at ? `<div class="rl-actions">
      <button class="btn" type="button" data-rl-action="retry" data-id="${esc(item.id)}">${icon('retry', 16)}重试</button>
      <button class="btn text rl-danger" type="button" data-rl-action="delete" data-id="${esc(item.id)}">${icon('trash', 16)}删除</button></div>` : ''}
    ${item.deleted_at ? `<div class="rl-actions"><button class="btn" type="button" data-rl-action="restore" data-id="${esc(item.id)}">找回</button></div>` : ''}
  </article>`;
}
const paneKeyOf = detail => [detail?.id || '', ui.tab, detail?.version || '', detail?.status || '', wide() ? 'w' : 'm',
  detail?.recording_copy?.revision, detail?.recording_copy?.source_changed].join(':');
function paintPane() {
  const pane = libraryRoot()?.querySelector('.rl-pane');
  if (!pane) return;
  const detail = ui.detail && ui.detail.id === ui.selected ? ui.detail : null;
  const key = paneKeyOf(detail);
  if (!detail) {
    paneKey = key;
    const closed = ui.deleted && allItems().every(protectedDelete);
    pane.innerHTML = wide() && !closed ? '<p class="rl-note">点左边一条录音，在这里看。</p>' : '';
    applyDetailChrome();
    return;
  }
  if (key === paneKey && pane.querySelector('.rl-detail')) {
    paintPlayerTime();
    applyDetailChrome();
    paintTodoFinder();
    return;
  }
  paneKey = key;
  if (ui.tab === 'ai') ui.organizeFresh = '';
  releaseLocalPlayer();
  const dayIso = isoDayOf(detail);
  const when = detail.category ? recordingMeta(detail)
    : [dayIso ? `${monthDay(dayIso)} ${weekday(dayIso)}` : '日期未定', clockOf(detail)].filter(Boolean).join(' ');
  const audio = canPlay(detail);
  const failed = detail.status === 'failed';
  const draft = detail.mode === 'long' && !detail.transcript && detail.caption_draft;
  const confirmLabel = detail.confirmation === 'save-note' ? '存进碎碎念' : detail.confirmation === 'partial' ? '确实就这些' : '确实有内容';
  pane.innerHTML = `<section class="rl-detail">
    ${wide() ? '' : `<button type="button" class="rl-back" data-rl-action="back">${icon('back', 18)}录音</button>`}
    <div class="rl-item-top">${modeChip(detail.pendingKind ? 'pending' : detail.mode)}</div>
    <h2>${esc(itemTitle(detail))}</h2>
    ${detail.original_title && detail.original_title !== itemTitle(detail) ? `<div class="rl-original-title">原标题：${esc(detail.original_title)}</div>` : ''}
    <div class="rl-detail-meta">${esc(when)}
      ${durationSuffix(detail.duration_ms, ' · ')}
      ${detail.category ? '' : ' · ' + esc(recordingOrigin(detail) === 'import' ? '从' + sourceLabel(detail.source) + '导入的'
        : sourceLabel(detail.source,true))}</div>
    <div class="rl-dest">${tagHtml(tagsFor(detail, true))}</div>
    <div class="rl-labels">${labelEditor(detail)}</div>
    ${detail.pendingKind ? classification(detail) + '<div class="rl-local-audio"><button class="btn" data-rl-action="listen-local">回听本机原声</button></div>'
      : audio ? playerHtml(detail) : draft ? '' : '<p class="rl-note">' + audioHint(detail) + '</p>'}
    ${recordingCopy(detail.recording_copy)}
    ${detail.confirmation ? `<div class="rl-fail-box"><b>${esc(recordingMessage(detail.status_label))}</b><p>${linkTimes(detail)}</p>
      <button class="btn primary" type="button" data-rl-action="confirm-content" data-id="${esc(detail.id)}">${confirmLabel}</button>
      ${detail.confirmation === 'partial' ? `<button class="btn" type="button" data-rl-action="retry" data-id="${esc(detail.id)}">重试转文字</button>` : ''}
      </div>` : failed ? failHtml(detail) : ''}
    ${draft ? `<div class="rl-transcript rl-early-text"><strong>手机初稿</strong>
      <p class="rl-note">实时字幕可能有遗漏，完整转写以原声为准。</p><p>${esc(draft)}</p></div>`
      : !failed && tabbed(detail) ? `<div class="rl-organize">${organizeHtml(detail)}</div>` + tabsHtml(detail) : ''}
    ${!failed && !tabbed(detail) && detail.transcript ? `<div class="rl-transcript"><p>${linkTimes(detail)}</p></div>` : ''}
    <div class="rl-actions">
      ${(detail.readOnly ? detail[ui.tab === 'text' ? 'transcript' : 'markdown'] : detail.transcript) ?
        `<button class="btn" type="button" data-rl-action="copy">${icon('copy', 16)}${
        ui.tab === 'text' || !tabbed(detail) ? '复制全文' : '复制整理'}</button>` : ''}
      <button class="btn" type="button" data-rl-action="find-todos" hidden>${icon('check', 16)}找出待办${
        todoReadingText(detail.transcript).cut ? `（前 ${TODO_READ_MAX} 字）` : ''}</button>
      ${audio && state.me?.login && !detail.deleted_at && !failed ? localTranscriptionButton() : ''}
      ${audio ? `<button class="btn text" type="button" data-rl-action="download">${icon('down', 16)}下载音频</button>` : ''}
      ${detail.readOnly || detail.pendingKind || detail.phone ? '' :
        `<button class="btn text" type="button" data-rl-action="rename" data-id="${esc(detail.id)}">改名字</button>
      ${detail.deleted_at ? `<button class="btn" type="button" data-rl-action="restore" data-id="${esc(detail.id)}">找回</button>`
        : failed && !detail.confirmation ? '' : `<button class="btn text rl-danger" type="button"
          data-rl-action="delete" data-id="${esc(detail.id)}">${icon('trash', 16)}删除</button>`}`}
    </div>
    ${audio && offerPartDownloads(detail) ?
      `<details><summary class="btn text">下载原始分段</summary><div class="rl-actions">${downloadParts(detail).map(part =>
        `<button type="button" class="btn" data-rl-action="download"
          data-part="${part.index}">第 ${Number(part.seq)} 段</button>`).join('')}</div></details>` : ''}
    <div class="rl-todos"></div>
  </section>
  ${audio ? '<audio id="rl-audio" crossorigin="anonymous" preload="none"></audio>' : ''}`;
  applyRecordingMetrics(pane);
  wirePlayer(pane.querySelector('#rl-audio'));
  applyDetailChrome();
  paintTodoFinder();
}
// 「AI 整理」：整份原文分几步做，进度只画在这一格里，不碰正在放的原声。网站没给 organize 的（旧网站、别人看）不出现。
function organizeHtml(detail) {
  const seen = organizing(detail.id) || detail.organize, id = esc(detail.id);
  if (!seen || detail.status !== 'done' || detail.deleted_at) return '';
  const button = (action, label, kind = '') => `<button class="btn${kind}" type="button" data-rl-action="${action}" data-id="${id}">${label}</button>`;
  if (seen.running) return `<p class="rl-note hdy-wait" role="status">${organizeWords(seen)}</p>
    <p class="rl-note">可以先看别的。关掉网页会停下，回来再接着整理。</p>`;
  if (ui.organizeFresh === detail.id) return `<p class="rl-note" role="status">整理好了。</p>
    <button class="btn" type="button" data-rl-action="tab" data-tab="ai">看整理</button>`;
  // 开了自动整理的由服务器做：说清楚不用等，想马上要也能自己点。
  if (seen.server && ui.organizeAsk !== detail.id) return `<p class="rl-note${seen.state === 'none' ? '' : ' hdy-wait'}" role="status">${
    seen.state === 'none' ? '服务器会自动整理这条。' : `服务器正在自动整理，做好 ${seen.done}/${seen.total}。`}</p>
    <p class="rl-note">不用开着网页或 App，整理好会出现在这里。</p>${button('organize-go', '现在就整理', ' text')}`;
  if (['paused', 'busy', 'stopped'].includes(seen.state)) return `${seen.error ? `<p class="rl-note is-bad" role="alert">${esc(seen.error)}。</p>` : ''}
    ${seen.done ? `<p class="rl-note">已经做好 ${seen.done}/${seen.total}，还要请求 AI 约 ${seen.total - seen.done} 次。</p>` : ''}
    ${button('organize-go', seen.done ? '继续整理' : '再试一次')}`;
  if (ui.organizeAsk === detail.id) return `<p>${seen.total > 1 ? `文字比较长，大约要请求 AI ${seen.total} 次。` : ''}${
    detail.organized ? '整理好以后，会换掉现在这份。' : ''}</p>${button('organize-go', '开始整理', ' primary')}${button('organize-no', '先不', ' text')}`;
  return detail.organized ? button('organize', '重新整理', ' text') : button('organize', 'AI 整理');
}
function paintOrganizing(id) {
  if (libraryRoot()?.hidden !== false) return;
  if (id) paintList(false);
  const slot = libraryRoot().querySelector('.rl-organize');
  if (!slot || !ui.detail || id && ui.detail.id !== id) return;
  // 只换步数，等待的小鱼不从头游。
  const words = organizeRunning(ui.detail.id) && slot.querySelector('.hdy-wait');
  if (words) words.textContent = organizeWords(organizing(ui.detail.id));
  else slot.innerHTML = organizeHtml(ui.detail);
}
// 服务器在自动整理的那条：读到新进度就换上。已经不看这条了返回 false，不再问。
function paintServerOrganizing(id, seen) {
  const detail = ui.detail;
  if (detail?.id !== id || libraryRoot()?.hidden !== false) return false;
  const same = JSON.stringify(detail.organize) === JSON.stringify(seen);
  detail.organize = seen;
  if (!same) paintOrganizing();
  return true;
}
function organizeAction(action, id) {
  if (!action.startsWith('organize')) return false;
  const detail = ui.detail, seen = detail?.id === id && (organizing(id) || detail.organize);
  if (!seen) return true;
  const ask = action === 'organize' && (seen.total > 1 || Boolean(detail.organized));
  ui.organizeAsk = ask ? id : '';
  if (ask || action === 'organize-no') paintOrganizing();
  else void organizeRecording(id, { version: detail.version, total: seen.total, done: seen.state === 'done' ? 0 : seen.done });
  return true;
}
// 整份换上了。正在放原声、往下看原文、或是自动整理的：不打断，留一个「看整理」；还看得见进度那一行的直接翻到整理稿。
async function organizedDone(id, { auto }) {
  const detail = ui.detail, owner = recordingOwner();
  if (detail?.id !== id) { if (!auto) toast('录音整理好了'); }
  else try {
    const fresh = await api('/recordings/' + id, { headers: authHeaders(), cache: 'no-store' });
    if (ui.detail !== detail || owner !== recordingOwner() || fresh?.id !== id) return;
    for (const name of ['organized', 'markdown', 'version', 'title', 'status_label', 'organize']) detail[name] = fresh[name];
    const audio = audioNode();
    const reading = ui.tab !== 'ai' && !(libraryRoot()?.querySelector('.rl-organize')?.getBoundingClientRect().bottom > 0);
    if (auto || reading || audio && !audio.paused || libraryRoot()?.hidden) { ui.organizeFresh = id; paneKey = paneKeyOf(detail); paintOrganizing(); }
    else { ui.tab = 'ai'; paneKey = ''; paintPane(); }
  } catch { toast('整理好了，重新打开这条就能看'); }
  if (owner === recordingOwner() && libraryRoot()?.hidden === false) void refresh(false);
}
// 「找出待办」：转好的文字才有，开关和碎碎念的「AI 读碎碎念」是同一个。结果画在按钮下面，勾了才加。
const findable = detail => Boolean(detail && (detail.readOnly || detail.status === 'done') && !detail.deleted_at && !detail.pendingKind &&
  [...String(detail.transcript || '').trim()].length >= 4 && noteReadingEnabled());
const todoKey = detail => 'recording:' + detail.id;
function paintTodoFinder() {
  const pane = libraryRoot()?.querySelector('.rl-pane'), box = pane?.querySelector('.rl-todos');
  if (!box || !ui.detail) return;
  const button = pane.querySelector('[data-rl-action="find-todos"]');
  if (button) button.hidden = !findable(ui.detail);
  paintNoteSuggestion(box, {id: todoKey(ui.detail)});
}
// 手机上点按钮的那一下选中的文字就没了，记住刚才选的。
let selection = null;
function selectedTranscript() {
  const picked = window.getSelection?.();
  return picked && !picked.isCollapsed && picked.anchorNode?.parentElement?.closest('.rl-transcript') ? picked.toString().trim() : '';
}
function watchSelection() {
  const text = selectedTranscript();
  if (text) selection = {id: ui.selected, text, gone: 0};
  else if (selection && !selection.gone) selection.gone = Date.now();
}
function findTodos() {
  const detail = ui.detail;
  if (!findable(detail)) return;
  const kept = selection?.id === detail.id && (!selection.gone || Date.now() - selection.gone < 1000) ? selection.text : '';
  selection = null;
  void findTodosIn(todoKey(detail), todoReadingText(detail.transcript, selectedTranscript() || kept));
}
function playerHtml(detail) {
  const total = detail.duration_ms ? ' / ' + playerClock(detail.duration_ms) : '';
  return `<div class="rl-player"><button type="button" class="rl-play" data-rl-action="play" aria-label="播放">${icon('play', 22)}</button>
    <div class="rl-bar" data-rl-action="seek" role="slider" aria-label="播放进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
      <i data-rl-pct="0"></i><b data-rl-pct="0"></b></div>
    <div class="rl-player-row"><span class="rl-time-read">0:00${esc(total)}</span>
      <button type="button" data-rl-action="skip" data-delta="-15">−15秒</button>
      <button type="button" data-rl-action="skip" data-delta="15">+15秒</button>
      <button type="button" class="rl-speed" data-rl-action="speed">${ui.speed}×</button></div></div>`;
}
function failHtml(detail) {
  const canUseLocal=canPlay(detail)&&state.me?.login,preferred=canUseLocal&&localTranscriptionFirst();
  const local=canUseLocal?localTranscriptionButton():'';
  const apiLabel=canUseLocal?(preferred?'API 备选 · ':'API 首选 · '):'';
  const tries = Number(detail.attempts) || 0;
  const hint = !canPlay(detail) ? '' : detail.mode === 'note' ? '可以回听原声。重试出的文字需要你确认后才存进碎碎念。' : '已保留原声，可以回听。';
  return `<div class="rl-fail-box"><b>${icon('alert', 16, 2.4)} 这条没转成文字</b>
    <p>${esc(recordingMessage(detail.error) || '转写没有完成')}。<br>${hint}</p>
    <div class="rl-actions">${local}<button class="btn ${preferred?'':'primary'}" type="button"
      data-rl-action="retry" data-id="${esc(detail.id)}">${icon('retry', 16)}${apiLabel}重试转文字</button>
      <button class="btn text rl-danger" type="button" data-rl-action="delete" data-id="${esc(detail.id)}">${icon('trash', 16)}删除这条</button></div></div>
    <p class="rl-note">${tries > 1 ? '已经试过 ' + tries + ' 次。' : ''}${onDevice(detail) ? '不想要了可以从本机移除，移除后找不回。'
      : '不想要了可以直接删除，30 天内还能在「最近删除」里找回。'}</p>`;
}
// 旧录音不分种类，整理稿和文字稿都能看。
const tabbed = detail => detail.mode === 'long' || detail.readOnly;
function tabsHtml(detail) {
  if (detail.sending) return '<p class="rl-note rl-sending">原声还没传完，传完会转成文字。中途关掉也不会丢，下次打开网站接着传。</p>';
  if (detail.status === 'transcribing' && !detail.transcript && !detail.readOnly)
    return '<p class="rl-note">原声已保存，后台正在转文字。可以先离开，稍后再打开查看。</p>';
  const organized = detail.organized;
  const hint = canPlay(detail) && !detail.unknownTiming && (!detail.driveAudio ||
    detail.segments.some(seg => Number.isFinite(seg.sourceStart))) ? detail.readOnly ? '点文字里的时间，从那里开始听' : '时间是估算的，点带链接的时间回听' : '';
  const ai = detail.readOnly ? detail.markdown ? `<div class="rl-transcript rl-markdown">${timeLinks(archiveMarkdown(detail.markdown),detail)}</div>`
    : '<p class="rl-note">这条没有整理稿。</p>' :
    organized ? `<div class="rl-sec"><h3>一句话</h3><p class="rl-one">${esc(organized.one_line || '')}</p></div>
    ${organized.points?.length ? `<div class="rl-sec"><h3>要点</h3><ol class="rl-points">
      ${organized.points.map(point => `<li>${esc(point)}</li>`).join('')}</ol></div>` : ''}
    ${organized.outline?.length ? `<div class="rl-sec"><h3>提纲<small>${hint}</small></h3>
      <ul class="rl-outline">${organized.outline.map(item =>
        `<li>${timeLink(detail,item.at)}${esc(item.text)}</li>`).join('')}</ul></div>` : ''}
    ${organized.quotes?.length ? `<div class="rl-sec"><h3>金句</h3>
      ${organized.quotes.map(quote => `<p class="rl-quote">${esc(quote)}</p>`).join('')}</div>` : ''}`
    : detail.status === 'organizing' ? '<p class="rl-note hdy-wait" role="status">正在整理。</p>' : `<p class="rl-note">${detail.status === 'done'
      ? '这条没有整理稿，文字在「原文」里。' : organizes() ? '录完才会整理。' : '录完会转成文字，在「原文」里看。'}</p>`;
  const text = `<div class="rl-transcript">${detail.readOnly && !/\[\d{1,3}:\d{2}/.test(detail.transcript || '') ? '' : `<p class="rl-note">${hint}</p>`}
    ${transcriptBody(detail)}</div>`;
  return `<div class="segmented rl-tabs">
    <button type="button" data-rl-action="tab" data-tab="ai" aria-pressed="${ui.tab === 'ai'}">AI 整理</button>
    <button type="button" data-rl-action="tab" data-tab="text" aria-pressed="${ui.tab === 'text'}">原文</button></div>
    ${ui.tab === 'text' ? text : ai}`;
}
function transcriptBody(detail) {
  return detail.transcript ? `<p>${linkTimes(detail)}</p>` : `<p class="rl-note">${detail.readOnly ? '这条没有文字稿。' : '还没有原文。'}</p>`;
}
function linkTimes(detail) {
  return timeLinks(esc(detail.transcript),detail);
}
function timeLinks(html, detail) {
  return html.replace(/\[(\d{1,3}:\d{2}(?::\d{2})?)\]/g, (_all, at) => timeLink(detail,at));
}
function timeLink(detail, at) {
  const ms = /^\d{1,3}:[0-5]\d(?::[0-5]\d)?$/.test(at) ? transcriptMs(detail,stampToSeconds(at)*1000) : null;
  return ms == null ? `<span class="rl-time">${esc(at)}</span>` :
    `<button type="button" class="rl-time" data-rl-action="outline" data-offset="${ms}">${esc(at)}</button>`;
}
function placedMs(audio, detail) {
  const seq = Number(audio?.dataset?.seq || 0);
  const seg = (detail?.segments || []).find(item => item.seq === seq);
  const at = audio && Number.isFinite(audio.currentTime) ? audio.currentTime * 1000 : 0;
  return (seg?.start_ms || 0) + at;
}
const playbackWait = new WeakMap();
function armPlayback(audio, detail, ms, nextIndex) {
  if (!audio || !canPlay(detail)) return;
  const {index,offset} = nextIndex == null ? audioPosition(detail,ms) : {index:nextIndex,offset:0};
  const seg = detail.segments[index];
  if (!seg) return;
  const seq = String(seg.seq);
  const switching = audio.dataset.seq !== seq;
  if (switching) {
    audio.dataset.seq = seq;
    if (audio.paused) audio.preload = 'metadata';
    audio.defaultPlaybackRate = ui.speed;
    audio.playbackRate = ui.speed;
    audio.src = audioSource(detail,seg);
  }
  const place = () => {
    if (audio.dataset.seq !== seq || playbackWait.get(audio) !== place || audio.isConnected === false) return;
    playbackWait.delete(audio);
    audio.defaultPlaybackRate = ui.speed;
    audio.playbackRate = ui.speed;
    if (Math.abs((audio.currentTime || 0) - offset) > 0.001) audio.currentTime = offset;
  };
  if (playbackWait.has(audio)) audio.removeEventListener('loadedmetadata', playbackWait.get(audio));
  playbackWait.set(audio,place);
  // 刚改 src 时 readyState 还是上一段的，不能同步跳。等新段的元数据，倍速也不会被重置掉。
  if (!switching && audio.readyState >= 1) place();
  else audio.addEventListener('loadedmetadata', place, {once:true});
}
function wirePlayer(node) {
  if (!node) return;
  const detail = ui.detail;
  const bar = document.querySelector('#notes-recordings .rl-bar');
  if (bar) wireSeek(bar,{
    duration:() => node.isConnected && ui.detail === detail && !detail.unknownTiming && !node.error ? detail.duration_ms : 0,
    position:() => placedMs(node,detail), paused:() => node.paused, paint:paintPlayerTime,
    seek:(ms,paused) => seekTo(ms/1000,paused)
  });
  const index = () => detail.segments.findIndex(seg => String(seg.seq) === node.dataset.seq);
  node.addEventListener('error',() => {
    if (node.isConnected) toast('原声暂时无法播放，请稍后重试',true,true);
    if (detail.driveAudio && !node.paused) node.pause(); // 按钮变回播放，再点一次就从断的地方接着取
  });
  if (detail.driveAudio) announceSlow(node,message => toast(message,false,true));
  node.defaultPlaybackRate = ui.speed;
  node.playbackRate = ui.speed;
  const bump = () => {
    if (node.isConnected === false || detail !== ui.detail || node !== audioNode()) return;
    ui.playing = !node.paused;
    paintPlayerTime();
  };
  node.addEventListener('timeupdate', bump);
  node.addEventListener('loadedmetadata', () => {
    learnDuration(detail,detail.segments[index()],node.duration);
    bump();
  });
  node.addEventListener('play', bump);
  node.addEventListener('pause', bump);
  node.addEventListener('ended', () => {
    const current = index();
    if (ui.detail !== detail || current < 0 || !node.isConnected || libraryRoot()?.hidden) return;
    learnDuration(detail,detail.segments[current],node.currentTime);
    if (!detail.segments[current + 1]) { ui.playing = false; paintPlayerTime(); return; }
    armPlayback(node,detail,0,current + 1);
    void node.play().catch(() => {});
  });
  bump();
}
function paintPlayerTime() {
  syncListPlayback();
  const audio = document.getElementById('rl-audio');
  const read = document.querySelector('#notes-recordings .rl-time-read');
  const bar = document.querySelector('#notes-recordings .rl-bar');
  const speed = document.querySelector('#notes-recordings .rl-speed');
  const play = document.querySelector('#notes-recordings .rl-play');
  if (speed) speed.textContent = ui.speed + '×';
  if (play) {
    play.innerHTML = icon(ui.playing ? 'pause' : 'play', 22);
    play.setAttribute('aria-label', ui.playing ? '暂停' : '播放');
  }
  if (!read || !bar) return;
  const current = previewMs(bar) ?? (audio ? placedMs(audio, ui.detail) : 0);
  const duration = ui.detail?.duration_ms || 0;
  read.textContent = playerClock(current) + (duration ? ' / ' + playerClock(duration) : '');
  if (bar.getAttribute('aria-disabled') !== String(!duration)) {
    bar.setAttribute('aria-disabled',String(!duration));
    bar.tabIndex = duration ? 0 : -1;
    for (const button of document.querySelectorAll('#notes-recordings [data-rl-action="skip"]')) button.disabled = !duration;
  }
  const ratio = duration ? Math.min(1, current / duration) : 0;
  const fill = bar.querySelector('i'), knob = bar.querySelector('b');
  const width = metricPercent(ratio * 100) + '%';
  if (fill) fill.style.setProperty('--w', width);
  if (knob) knob.style.setProperty('--w', width);
  bar.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  bar.setAttribute('aria-valuetext', read.textContent);
}

// 开着的那条传完了：重新打开，换成网站上的最新状态。正在听、正在写新标签的不打断，只换那句说明；人在别的页就等回来再说。
function sentNow(detail, item) {
  const root = libraryRoot(), note = root?.querySelector('.rl-pane .rl-sending'), dest = root?.querySelector('.rl-pane .rl-dest');
  if (!item || item.localPending || !root || root.hidden) return;
  const audio = document.getElementById('rl-audio'), box = root.querySelector('.rl-label-new input');
  if (!(audio && (!audio.paused || audio.currentTime > 0)) && !(box && (box.value || document.activeElement === box))) { void openItem(detail.id); return; }
  Object.assign(detail, {sending:false, status:detail.mode === 'long' ? 'transcribing' : item.status, status_label:item.status_label});
  paneKey = paneKeyOf(detail);
  if (dest) dest.innerHTML = tagHtml(tagsFor(detail, true));
  if (note) note.outerHTML = tabsHtml(detail);
}
const FLUSH_WAIT_MS = 1500;
async function refresh(append, active) {
  const owner = checkLibraryOwner(), mine = ++ticket, diaryPage = state.diaryPage, deleted = ui.deleted;
  const stale = () => mine !== ticket || owner !== recordingOwner() || diaryPage !== state.diaryPage || deleted !== ui.deleted || (active && !active());
  try {
    // 先补传，再读列表。录完的长录音一次要传好几段：最多等 1.5 秒就先把列表画出来，进度画在卡片上，传完再读一遍。
    const flushed = flushOutbox();
    if (!await Promise.race([flushed.then(() => true), new Promise(resolve => setTimeout(resolve, FLUSH_WAIT_MS, false))]))
      void flushed.then(sent => { if (sent && !stale()) void refresh(false); });
    if (stale()) return;
    const params = new URLSearchParams();
    if (ui.deleted) params.set('deleted', '1');
    const q = ui.query.trim();
    if (q) params.set('q', q);
    if (append && ui.before) params.set('before', ui.before);
    const catalog = state.diaryPage && !ui.deleted && !append && libraryRoot()?.dataset.rlReady === '1';
    const [data, archive] = await Promise.all([
      api('/recordings' + (params.toString() ? '?' + params : ''), { headers: authHeaders(), cache:'no-store' }),
      catalog ? archiveRows(q ? {q} : {}).catch(() => null) : undefined
    ]);
    if (stale()) return;
    const locals = await localCards();
    if (stale()) return;
    if (catalog) {
      ui.archive = archive || [];
      ui.archiveError = !archive;
    }
    ui.loaded = true;
    ui.readError = false;
    ui.failed = Number(data.failed_count) || 0;
    ui.more = Boolean(data.more);
    ui.before = data.before || ui.before;
    const incoming = data.days || [];
    if (deleted && q) for (const group of incoming) group.items = group.items.filter(item => !protectedDelete(item));
    if (!append && locals.length && !ui.deleted) {
      const today = dailyNotesToday();
      const group = incoming.find(day => day.day === today) || { day: today, label: '今天 · ' + monthDay(today) + ' ' + weekday(today), items: [] };
      if (!incoming.includes(group)) incoming.unshift(group);
      const known = new Map(incoming.flatMap(day => day.items.map(item => [item.id, item])));
      for (const local of locals) {
        if (q && !(local.title + ' ' + local.preview).toLowerCase().includes(q.toLowerCase())) continue;
        const found = known.get(local.id);
        if (!found) group.items.unshift(local);
        else {
          found.status_label = progressLabel(local.id) || '还没传上去'; found.localPending = true; found[legacyQueue] = local[legacyQueue];
          if (local.imported) found.imported = true;
        }
      }
    }
    ui.days = append ? mergeDays(ui.days, incoming) : incoming;
    // 进度窗口里「已上传」的那几条，顺手带上网站现在说的状态（不为它多读一次）。
    if (!deleted) for (const day of incoming) for (const item of day.items) if (!item.localPending && !item.localOnly) transferSite(item.id, item);
    setDot(ui.failed > 0);
    paintList();
    paintConfirmHint();
    if (ui.detail?.sending && ui.selected === ui.detail.id) sentNow(ui.detail, findItem(ui.detail.id));
    if (state.me?.login) void readLabels(owner);
    if (state.me?.login && !ui.deleted) {
      void loadIndexPage(false, !ui.indexFacets).then(ok => {
        if (!ok && state.historyRecordings && ui.filter === 'long') void loadHistoryPage(false);
      });
    }
    if (state.me?.login) void organizeImported(voiceOwner(), allItems(), { organize: organizeRecording,
      read: id => apiNetwork('/recordings/' + encodeURIComponent(id), { headers: authHeaders(), silent: true }) });
    if (data.auto_organize) void autoOrganize();
    // 顺带问一句换没换服务；问不成也不碍着列表。
    if (state.me?.login) try { checkSwitches(apiNetwork); } catch { /* 少说一句没关系。 */ }
  } catch (error) {
    if (stale()) return;
    ui.loaded = true;
    ui.readError = !ui.days.length;
    const locals = await localCards().catch(() => []);
    if (stale()) return;
    if (!append && !deleted && !ui.query && locals.length) {
      const today = dailyNotesToday();
      ui.days = [{ day: today, label: '今天 · ' + monthDay(today) + ' ' + weekday(today), items: locals }];
    }
    paintList();
    if (!locals.length && libraryRoot() && !libraryRoot().hidden) toast(error?.message || '录音库没读出来', true);
  }
}
// 标签单独读，读不到不碍着录音列表。
async function readLabels(owner, byHand = false) {
  try { await loadLabels(owner, authHeaders()); }
  catch {
    if (owner !== recordingOwner()) return;
    paintLabels(); // 没读出来也画一次：列表上方那句「没读出来 · 重试」要出来
    if (byHand) toast('标签还是没读出来，请稍后再试', true);
    return;
  }
  if (owner === recordingOwner()) paintLabels(); else forgetLabels();
}
function mergeDays(current, extra) {
  const days = current.map(day => ({ ...day, items: [...day.items] }));
  for (const day of extra) {
    const found = days.find(item => item.day === day.day);
    if (!found) days.push(day);
    else {
      const ids = new Set(found.items.map(item => item.id));
      found.items.push(...day.items.filter(item => !ids.has(item.id)));
    }
  }
  return days;
}
// 重新打开同一条也要作废上次的查询，不能让迟到的授权结果恢复已撤回的链接。
function beginDetailRequest(id) {
  detailController?.abort();
  detailController = new AbortController();
  const {signal} = detailController;
  const owner = recordingOwner(), root = libraryRoot(), detail = ui.detail, {page, diaryPage, recordingLibrary} = state;
  const current = (expected = detail) => !signal.aborted && owner === recordingOwner() && ui.selected === id && ui.detail === expected &&
    state.page === page && state.diaryPage === diaryPage && state.recordingLibrary === recordingLibrary &&
    root === libraryRoot() && !root?.hidden && root?.isConnected !== false;
  return {current, options:{headers:authHeaders(), signal}};
}
function displayDetail(detail) {
  if (ui.detail && ui.detail !== detail) { stopPlayer(); closeLocalTranscription(); }
  if (detail.mode === 'long' && detail.transcript && !detail.organized && !detail.markdown) ui.tab = 'text';
  ui.detail = detail;
  paneKey = '';
  watchServerOrganizing(detail.id, detail.organize);
  if (detail.audio_store === 'drive' && state.diaryPage) {
    const id = detail.readOnly ? detail.archiveId : linkedFolder(detail);
    const site = !detail.readOnly && allItems().find(row => row.id === detail.id);
    const previous = linkedFolder(site);
    const cached = ui.archive.find(row => row.archiveId === (previous || id));
    if (previous && previous !== id) {
      delete site.archive_id;
      paintList(false);
    }
    if (cached?.audio.length && !canPlay(detail)) {
      Object.assign(cached,{audio:[],audio_count:0,status_label:'暂无原声'});
      paintList();
    }
  }
  paintPane();
}
async function openHistoryDetail(local, id, current, options, listen) {
  try {
    const playId = local.play || (id.startsWith('history:') ? id.slice('history:'.length) : id);
    const data = playId ? await api('/history-recordings/details/' + encodeURIComponent(playId), options).catch(() => ({})) : {};
    if (!current()) return;
    const audioUrl = playId ? '/api/v1/history-recordings/audio/' + encodeURIComponent(playId) : '';
    const segments = Array.isArray(data?.segments) && data.segments.length
      ? data.segments
      : (audioUrl ? [{ seq: 0, url: audioUrl, duration_ms: local.duration_ms || 0, extension: local.extension || '' }] : []);
    const detail = {
      ...local, ...(data || {}), id: local.id, mode: 'long', isHistory: true, readOnly: true,
      title: data?.title || local.title, original_title: data?.original_title || local.original_title || '',
      markdown: data?.summary || data?.markdown || '', transcript: data?.transcript || data?.text || '', segments,
    };
    if (!detail.markdown) ui.tab = 'text';
    displayDetail(detail);
    if (state.me?.login) {
      const curOwner = recordingOwner();
      void loadSuggestionFor(detail.id, authHeaders(), curOwner).then(() => { if (ui.detail?.id === detail.id) paintLabels(); });
    }
    if (listen) playFromList();
  } catch (error) {
    if (current() && !isRequestAbort(error)) toast(error?.message || '没有打开这条录音', true);
  }
}
async function openItem(id, indexed, listen = false) {
  closeLocalTranscription();
  listPlayback = listen;
  if (phoneRow(id)?.active) { paintLecture(); return; }
  const phone = phoneRow(id);
  if (phone && !phone.site && !phone.deleting && phone.has_caption_draft) {
    lectureCommand('read-draft', {id});
    return;
  }
  if (findItem(id)?.phone && !phone?.site) { toast(phone?.status_label); return; }
  const local = findItem(id) || indexed;
  if (protectedDelete(local) || (id.startsWith('archive:') && (!state.diaryPage || !local?.readOnly))) return;
  stopPlayer();
  ui.selected = id;
  ui.detail = null;
  ui.organizeAsk = ui.organizeFresh = '';
  ui.tab = 'ai';
  paneKey = '';
  const {current, options} = beginDetailRequest(id);
  paintList();
  if (local?.localOnly) {
    ui.detail = local;
    paintPane();
    if (listen) playFromList();
    return;
  }
  if (local?.isHistory) { await openHistoryDetail(local, id, current, options, listen); return; }
  try {
    // 录音库列表可能早已打开，进入详情时重新取可播范围。
    const saved = state.diaryPage && local && !local.deleted_at ? await resolveRecording(local,options)
      : await api('/recordings/' + id, options);
    // 这台设备上还有没传完的几段（导入的、补传的）：网站那边写着「正在录」「正在转文字」，照实说还在上传。
    const detail = local?.localPending && ['recording', 'transcribing'].includes(saved.status)
      ? {...saved, sending:true, status_label:uploadProgress.has(id) ? '正在上传' : local.status_label} : saved;
    if (!current() || detail.id !== id || protectedDelete(detail)) return;
    if (detail.readOnly && !detail.markdown) ui.tab = 'text';
    forgetOrganizing(id);
    displayDetail(detail);
    if (state.me?.login && detail.mode === 'long' && !detail.deleted_at) {
      const curOwner = recordingOwner();
      void loadSuggestionFor(detail.id, authHeaders(), curOwner).then(() => { if (ui.detail?.id === detail.id) paintLabels(); });
    }
    if (listen) playFromList();
    if (detail.sending) sentNow(detail, findItem(id)); // 请求还在路上时刚好传完的
  } catch (error) {
    if (current() && !isRequestAbort(error)) {
      if (phone?.has_caption_draft && !phone.deleting && navigator.onLine === false) lectureCommand('read-draft', {id});
      else toast(error?.message || '没有打开这条录音', true);
    }
  }
}
async function retryItem(id) {
  if (phoneRow(id)) { lectureCommand('retry', { id }); toast('正在重试'); return; }
  if (busy) return;
  const item = findItem(id), owner = voiceOwner();
  if (item?.localOnly || item?.localPending) {
    await flushOutbox(id).catch(() => {});
    await refresh(false);
    toast('正在补传');
    return;
  }
  busy = true;
  try {
    const detail = await api('/recordings/' + id, { headers: authHeaders() });
    const failed = detail.segments.filter(seg => seg.status === 'failed');
    let saved;
    for (const seq of failed.length ? failed.map(seg => '/' + seg.seq) : ['']) {
      saved = await recordingPost(owner, '/recordings/' + id + '/retry' + seq);
    }
    if (ui.detail?.id === id) { ui.detail = saved; paneKey = ''; }
    toast(saved.status === 'failed' ? (saved.error || '还是没转成文字') : saved.status === 'transcribing' ? '正在后台转文字' : '转好了', saved.status === 'failed');
    await refresh(false);
    if (ui.selected === id) paintPane();
  } catch (error) {
    toast(error?.message || '重试没有完成', true);
  } finally { busy = false; }
}
const onDevice = item => item.localOnly || (item.localPending && item.version === 0);
function removeFromView(item, version) {
  const folder = linkedFolder(item);
  const newer = row => row?.id === item.id && row.version > version;
  if (newer(ui.detail) || allItems().some(newer)) return;
  // 先作废删除前发出的请求。即使刷新很慢，也不能继续播旧地址，或把原卡片补回来。
  ++ticket;
  const selected = ui.selected === item.id || (folder && ui.selected === 'archive:' + folder);
  if (selected) clearSelection();
  ui.days = ui.days.map(day => ({...day, items:day.items.filter(row => row.id !== item.id)})).filter(day => day.items.length);
  if (folder) ui.archive = ui.archive.filter(row => row.archiveId !== folder);
  paintList(selected);
}
async function removeItem(request) {
  const {item,owner} = request;
  if (request.saving || item.readOnly || item.id.startsWith('archive:')) return;
  if (owner !== recordingOwner()) { if (pendingDelete === request) closeDialog(); return; }
  if (phoneRow(item.id)) {
    lectureCommand('delete', { id: item.id, version: item.version || 0 });
    clearSelection(); closeDialog(); paintList();
    return;
  }
  request.saving = true;
  const local = onDevice(item);
  // 确认删除后，页面里还在等的原声也不再补传。
  droppedVoices.add(item.id);
  try {
    let version = item.version;
    if (local) {
      await outboxDeleteRecording(item.id, item.pendingKind ? { picks: true } : {},item);
      for (const [key,row] of heldRows) if (row.recordingId === item.id && row.owner === voiceOwner()) heldRows.delete(key);
      paintHeldNotice();
    }
    else {
      const saved = await api('/recordings/' + item.id, {method:'DELETE', body:{version}});
      if (saved?.id !== item.id || !Number.isSafeInteger(saved.version) || !(saved.version > version) ||
          !Number.isSafeInteger(saved.deleted_at) || saved.deleted_at <= 0) throw new Error('没能确认删除，请刷新后核对。');
      version = saved.version;
    }
    if (owner !== recordingOwner()) return;
    desktopCache = null;
    transferForget(item.id);
    removeFromView(item,version);
    if (pendingDelete === request) closeDialog();
    toast(local ? '已从这台设备拿掉' : '已放进最近删除');
    if (!local) await outboxDeleteRecording(item.id,{},item).catch(() => {
      if (owner === recordingOwner()) toast('网站已删除，本机待上传的录音未能移除',true);
    });
    if (owner === recordingOwner()) await refresh(false);
  } catch (error) {
    if (owner === recordingOwner()) toast(local ? '没有从本机移除，录音还在这台设备上' : error?.message || '没有删掉',true);
  } finally { request.saving = false; }
}
async function restoreItem(id) {
  const item = findItem(id), owner = recordingOwner();
  if (!item?.deleted_at || item.readOnly || id.startsWith('archive:')) return;
  try {
    const saved = await api('/recordings/' + id + '/restore', {method:'POST'});
    if (owner !== recordingOwner()) return;
    if (saved?.id !== id || saved.deleted_at !== null || !Number.isSafeInteger(saved.version) ||
        !(saved.version > item.version)) throw new Error('没能确认找回，请刷新后核对。');
    if (ui.deleted) removeFromView(item,saved.version);
    await refresh(false);
  } catch (error) { if (owner === recordingOwner()) toast(error?.message || '没有找回',true); }
}
function askDelete(id) {
  const item = (ui.detail?.id === id ? ui.detail : null) || findItem(id);
  if (!item || item.deleted_at || item.readOnly || id.startsWith('archive:')) return;
  pendingDelete = {item:{...item},owner:recordingOwner()};
  let layer = document.getElementById('rl-dialog-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'rl-dialog-layer';
    document.body.append(layer);
  }
  const local = onDevice(item), phone = phoneRow(id);
  const hint = phone ? (phone.created ? '手机原声会删除，网站已收到的内容会在最近删除里保留 30 天。' : '手机原声删除后不能找回。')
    : local ? '只移除这台设备上待上传的录音，移除后找不回。' : '音频会放进「最近删除」，<b>30 天内能找回</b>，之后才真正删掉。'
    + '关联的归档文字和原声也会在网站隐藏，Drive 原件不动，找回后按当时的许可显示。';
  layer.innerHTML = `<div class="rl-backdrop" data-rl-action="cancel"></div><div class="rl-dialog" role="dialog" aria-modal="true">
    <h3>${local ? '从本机移除这条录音？' : '删除这条录音？'}</h3>
    <p>「${esc(itemTitle(item))}」，${esc(clock(item.started_at))} 录的${durationSuffix(item.duration_ms,'，')}。<br>${hint}</p>
    <div class="rl-actions"><button class="btn" type="button" data-rl-action="cancel">${local ? '取消' : '先不删'}</button>
      <button class="btn rl-solid-danger" type="button" data-rl-action="confirm-delete">${icon('trash', 16)}${local ? '移除' : '删除'}</button></div></div>`;
}
function closeDialog() {
  pendingDelete = null;
  document.getElementById('rl-dialog-layer')?.remove();
}

let starting = false;
// 指针只判断是否滑动。开录只走冒泡 click，安卓在 window 捕获阶段先接管。
function guardRecordGesture() {
  let press;
  const track = event => {
    if (press?.id !== event.pointerId) return;
    if (event.type === 'pointercancel' || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 9)
      press.block = true;
  };
  document.addEventListener('pointerdown', event => {
    const button = event.target.closest?.('.nav-record');
    press = { id:event.pointerId, button, x:event.clientX, y:event.clientY, block:!button || !event.isPrimary };
  }, true);
  for (const type of ['pointermove','pointerup','pointercancel']) document.addEventListener(type, track, true);
  document.addEventListener('click', event => {
    const button = event.target.closest?.('.nav-record');
    if (button && event.detail && press && (press.block || press.button !== button)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    press = null;
  }, true);
}
let lastNavTap = -Infinity;
function canStartTake() {
  return phoneRecorder() && recordingOpen() && window.HaoduoyuApp?.nativeLecture !== true;
}
function toggleNavRecording() {
  if (runtime.siteLoginLeaving) return;
  if (window.HaoduoyuApp?.nativeLecture === true || starting) return;
  if (rec) { if (!rec.stopped) paintOverlay(); return; }
  if (!canStartTake() || Date.now() - lastNavTap < 500) return;
  if (openingLecture || document.querySelector('.app-voice-button.is-recording')) {
    toast('请先结束当前录音。', true); return;
  }
  lastNavTap = Date.now();
  document.querySelector('#main audio')?.pause();
  openSheet();
}
function openSheet() {
  if (lecture) { paintLecture(); return; }
  if (rec) { paintOverlay(); return; }
  if (!canStartTake() || starting || choice) return;
  draft = { mode: 'pick', day: 'today', title: '', labels: new Set() };
  void startRecording();
}
function sheetLayer() {
  let layer = document.getElementById('rl-sheet-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'rl-sheet-layer';
    guardPanelTap(layer);
    document.body.append(layer);
  }
  return layer;
}
function sheetLabelList(chosen) {
  return noteLabels.labels.filter(name => chosen.has(name));
}
function labelSlotHtml(chosen, head) {
  const chips = noteLabels.labels.map(name => {
    const on = chosen.has(name);
    return `<button type="button" class="rl-chip rl-label" data-rl-action="pick-label" data-label="${esc(name)}" aria-pressed="${on}"
      ${noteLabels.verified ? '' : 'disabled'}>${on ? icon('check', 13, 3) : ''}${esc(name)}</button>`;
  }).join('');
  const count = sheetLabelList(chosen).length;
  return `<div class="rl-entry-head"><span>${noteLabels.verified ? head : '标签暂时读不到，联网后再贴'}</span>
    <span>${count ? '已贴 ' + count + ' 个' : ''}</span></div><div class="rl-entry-chips">${chips}</div>`;
}
async function loadSheetLabels() {
  const before = JSON.stringify(noteLabels);
  try {
    const notes = await import('./daily-notes-controller.mjs');
    noteLabels = await notes.noteLabelChoices();
  } catch { return; }
  if (JSON.stringify(noteLabels) !== before && choice) paintChoice();
}
function toggleSheetLabel(name) {
  const c = choice;
  if (!c || c.mode !== 'note' || !noteLabels.labels.includes(name)) return;
  if (c.labels.has(name)) c.labels.delete(name); else c.labels.add(name);
  paintChoice();
}
// —— 录完再选（2026-12-16；2026-12-20 改）：原声已经全在这台设备里，这里只定交给网站时按哪一种。
// 只有「日记」「长录音」两种，都留着原声；「随手记」那格拿掉了（碎碎念用按住说话，只存文字）。
// 现在不选也行：这条先标成「待归类」留在这台设备上，不交给网站、不按默认归类，以后在录音库里再选。
let choice = null;
const KIND_SAVED = { note: '录音存好了，字稍后进今天的碎碎念。', diary: '录音存好了，稍后整理进当天的日记。',
  long: '录音存好了，转好的文字在「录音」里看。' };
const KIND_CHOICES = ['diary', 'long'];
const PARKED = '原声留在这台设备上，可以在录音库的「需要处理的录音」里再选。';
function kindTile(mode, c) {
  const [top, bottom] = { diary: ['整理进当天的', '日记'], long: ['开会、上课', '只进录音库'] }[mode];
  const on = mode === c.mode;
  return `<button type="button" class="rl-kind${on ? ' is-on' : ''}" data-rl-action="kind" data-mode="${mode}" aria-pressed="${on}">
    <span class="rl-mode-icon ${mode}">${icon(MODES[mode][1], 22)}</span><b>${MODES[mode][0]}</b><small>${top}</small><small>${bottom}</small>
    </button>`;
}
function choiceHtml(c) {
  const head = c.recovered ? '上次录到一半的还在 · ' : '录好了 · ';
  const done = c.mode ? '存为' + MODES[c.mode][0] : c.unsaved?.size ? '请先选一种' : '稍后选择';
  return `<div class="rl-backdrop" data-rl-action="kind-later"></div>
    <div class="rl-sheet rl-entry rl-after${c.dropping ? ' is-asking' : ''}" role="dialog" aria-modal="true" aria-label="录好了，选日记还是长录音">
    <div class="rl-grab"></div>
    <div class="rl-sheet-head"><h2>${head}${esc(formatDuration(c.durationMs))}</h2>
      <button type="button" class="rl-x" data-rl-action="kind-later" aria-label="稍后再选">${icon('x', 18)}</button></div>
    ${c.unsaved?.size ? '<p class="rl-after-note is-warn">手机空间不够，有一段还没存进手机，先别关这个页面。选好种类会直接传上去；腾出手机空间也会再存。</p>'
    : '<p class="rl-after-note">原声已经存在这台设备上，选哪种都留着原声。稍后可在录音库的「需要处理的录音」里再选。</p>'}
    <div class="rl-kinds rl-kinds-two" role="group" aria-label="录音种类">${KIND_CHOICES.map(mode => kindTile(mode, c)).join('')}</div>
    <div class="rl-take-foot">
      <div class="rl-after-acts"><button type="button" class="rl-drop-btn" data-rl-action="kind-drop" aria-label="不要这段"
        title="不要这段" data-tip="不要这段">${icon('trash', 20)}</button>
      <button class="btn primary" type="button" data-rl-action="kind-done"${!c.mode && c.unsaved?.size ? ' disabled' : ''}>${done}</button></div></div>
    </div>${c.dropping ? dropAskHtml() : ''}`;
}
// 点了垃圾桶：先问一句，盖在选种类那块面板上面。「取消」（或点旁边）回到选种类。
function dropAskHtml() {
  return `<div class="rl-backdrop rl-drop-back" data-rl-action="drop-no"></div>
    <div class="rl-dialog rl-drop" role="alertdialog" aria-modal="true" aria-labelledby="rl-drop-title" aria-describedby="rl-drop-text">
    <h3 id="rl-drop-title">不要这段？</h3><p id="rl-drop-text">这段录音会删掉，不进日记也不进录音库，删了找不回。</p>
    <div class="rl-actions"><button class="btn" type="button" data-rl-action="drop-no">取消</button>
      <button class="btn rl-solid-danger" type="button" data-rl-action="drop-yes">确认</button></div></div>`;
}
function paintChoice() {
  const c = choice;
  if (!c) return;
  const layer = sheetLayer();
  layer.dataset.stage = 'after';
  layer.innerHTML = choiceHtml(c);
}
function askKind(c) {
  if (choice) return false;
  c.mode = '';
  c.labels = new Set();
  choice = c;
  dismissVoiceSaved(); // 上一条的成功提示别盖住这块面板
  paintChoice();
  return true;
}
function chooseKind(mode) {
  const c = choice;
  if (!c || !KIND_CHOICES.includes(mode)) return;
  c.mode = c.mode === mode ? '' : mode; // 再点一下同一格就是先不选
  paintChoice();
}
/** 点过垃圾桶、没删成，又要留下：先撤掉「待删」（不然补传只会删它）。撤不掉就先不动，录音照样在。 */
async function unmarkChoice(c) {
  if (!c.marked) return true;
  const kept = await outboxDelete(dropMark(c.id),c).then(() => true, () => false);
  if (choice !== c) return false;
  if (!kept) { toast('没存上，录音还在这台设备上。可以再点一次。', true); return false; }
  c.marked = false;
  return true;
}
/** 定下种类：手机里那几段改成这一种，放开，交给补传那条路去登记、上传、收尾（进度在录音页的卡片上）。
 *  fallback：面板被别处关掉（退出登录这类）、又有声音只在内存里时用的种类，平时不给。 */
async function settleKind(c, fallback = '') {
  if (choice !== c) return;
  const mode = KIND_CHOICES.includes(c.mode) ? c.mode : fallback;
  if (!mode) return parkChoice(c);
  if (!await unmarkChoice(c) || choice !== c) return;
  choice = null;
  document.getElementById('rl-sheet-layer')?.remove();
  settling.add(c.id);
  if (c.unsaved?.size) keepingPicks.add(c.id);
  const kept = done => { keepingPicks.delete(c.id); toast(heldFor(c.id) ? SPACE_HELD : KIND_SAVED[done], heldFor(c.id)); };
  try {
    const done = await setPick(c.id, mode, [], [...(c.unsaved?.values() || [])], kept);
    if (!done) toast('没存上：这台设备上找不到这段录音了。', true);
  } catch { toast('未能保存选择，原声仍在，请腾出空间后到录音库重试。', true); }
  finally {
    keepingPicks.delete(c.id);
    settling.delete(c.id);
    releaseChoice(c);
  }
  void refresh(false);
}
/** 现在不选（2026-12-20）：标成「待归类」，原声留在这台设备上，不交给网站，也不会过一阵自己按默认归类。
 *  有声音只在内存里（手机存不进去）时放不了：关掉页面那一截就没了，这时必须选一种直接传。 */
async function parkChoice(c) {
  if (choice !== c) return;
  if (c.unsaved?.size) { toast('手机空间不够，这段没法先放着：请选「日记」或「长录音」直接传上去。', true); return; }
  if (!await unmarkChoice(c) || choice !== c) return;
  choice = null;
  document.getElementById('rl-sheet-layer')?.remove();
  const parked = await setStage(c.id, 'hold', c).then(() => true, () => false);
  releaseChoice(c);
  toast(parked ? PARKED : '未能确认归类状态，原声仍在，请到录音库核对。', !parked);
  void refresh(false);
}
/** 录音库里给「待归类」的定种类：只有日记、长录音；选了才登记、上传，原声都留着。别的页面正拿着这一条就先不动。 */
async function classifyPending(id, mode) {
  if (!KIND_CHOICES.includes(mode) || settling.has(id) || choice?.id === id) return;
  settling.add(id);
  const locked = await claimTake(id);
  if (!locked && (takeLocks.has(id) || typeof navigator !== 'undefined' && navigator.locks?.request)) {
    settling.delete(id); toast('这条正在别的页面处理，稍后再试。', true); return;
  }
  let done = '';
  try {
    const memory = [...heldRows.values()].filter(row => row.recordingId === id && row.pick && row.owner === voiceOwner());
    const rows = await pickRows(id);
    if (rows.every(row => row.pick) && (rows.length || memory.length)) done = await setPick(id, mode, [], memory);
  }
  catch { /* 下面说一句 */ }
  finally { settling.delete(id); if (locked) unlockTake(id); }
  if (done && ui.selected === id) clearSelection();
  if (done) desktopCache = null;
  toast(done ? KIND_SAVED[done] : '没存上，录音还在这台设备上，可以再点一次。', !done);
  void refresh(false);
}
// 交完、删完：放开这一条（刚录完的放开录音那把锁；重开找回的放开问之前拿的锁）。
function releaseChoice(c) {
  if (c.session) letTakeGo(c.session); else unlockTake(c.id);
}
/** 录完再选时不要这段（2026-12-17）：不交给网站，手机里存的几段、收尾标记、内存里没存进手机的都删掉，什么都不留。
 *  这时网站还不知道这一条（录着时只存手机，选好种类才登记、上传、转字），所以网站那边没有要删的。
 *  先记「待删」，再在一个事务里整条删；本机删成功了才清内存、放开这一条。没删成就把面板放回来，不会自己交出去。 */
async function dropChoice(c) {
  if (choice !== c) return;
  choice = null;
  document.getElementById('rl-sheet-layer')?.remove();
  droppedVoices.add(c.id);
  settling.add(c.id); // 删的这一会儿，补传那条路别把它当成没选的去问、去交
  let result = '';
  try {
    await c.session?.keeping;
    await Promise.allSettled([...(c.session?.uploads || []), ...(c.session?.stores || [])]);
    if (!c.marked) c.marked = await markDrop(c.id, c.owner,c).then(() => true, () => false); // 记不下（手机存满）也照样去删
    result = await outboxDeleteRecording(c.id, { picks: true, expect: !c.session },c); // 找回的那条：删之前再核对一次还在不在
  } catch { /* 下面放回面板 */ }
  finally { settling.delete(c.id); }
  if (result) {
    c.unsaved?.clear();
    for (const [id, row] of heldRows) if (row.recordingId === c.id) heldRows.delete(id);
    paintHeldNotice();
    releaseChoice(c);
    if (result === 'gone') { toast('录音已删掉。'); return; }
    droppedVoices.delete(c.id);
    toast('这段已经在别的页面处理了，这里没有再删。', true);
    return;
  }
  // 手机里没删掉：内存里那份还在，不能自己交出去，也不能就这么没了。面板放回来，不再自己收起，等本人再点。
  droppedVoices.delete(c.id);
  if (!choice) {
    c.dropping = false;
    choice = c;
    paintChoice();
    toast(c.marked ? '没删掉，录音还在这台设备上。可以再点一次垃圾桶；关掉页面的话，下次打开会再删。'
      : '没删掉，录音还在这台设备上（手机存储出错）。现在关掉页面的话，下次打开会按默认存上去；可以再点一次垃圾桶。', true);
    return;
  }
  // 这时又开了一块面板（几乎不会）：记了「待删」的留给补传再删；没记上的标回「录着」，下次补传时再问一次，不按默认交。
  if (!c.marked) await setStage(c.id, 'rec').catch(() => {});
  releaseChoice(c);
}
async function stashChoice(c) {
  if (!c.unsaved?.size) return parkChoice(c);
  if (choice !== c) return;
  choice = null;
  for (const row of c.unsaved.values()) await putOrHold({...row,pick:'hold'});
  await setStage(c.id,'hold').catch(() => {});
  releaseChoice(c);
  paintHeldNotice();
}
function closeSheet() {
  // 关闭未确认的选择页只暂存，不替用户决定归属。
  if (choice) void stashChoice(choice);
  draft = null;
  document.getElementById('rl-sheet-layer')?.remove();
}
async function openLibrary() {
  closeSheet();
  const { navigate } = await import('./controller.mjs');
  if (state.page !== 'notes') {
    const { selectNotesView } = await import('./daily-notes-controller.mjs');
    selectNotesView('recordings');
    await navigate('notes');
    return;
  }
  document.querySelector('#daily-notes [data-notes-view="recordings"]')?.click();
}

function pickMime() {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  const mime = types.find(type => window.MediaRecorder?.isTypeSupported?.(type)) || '';
  return { mime, contentType: mime.startsWith('audio/mp4') ? 'audio/mp4' : 'audio/webm' };
}
/** 安卓 App 的锁屏长录音（原生，最长 3 小时）：录前就定成长录音，入口在「录音」页顶上。 */
function startLecture() {
  if (starting || document.querySelector('.app-voice-button.is-recording')) return;
  if (rec || choice || lecture || !state.lectureScope || !hasLectureBridge() || openingLecture) return;
  openingLecture = true;
  lectureCommand('start', { title: '', id: crypto.randomUUID() });
  setTimeout(() => { openingLecture = false; }, 1200);
}
async function startRecording() {
  if (rec || !draft || starting || choice) return;
  const chosen = { ...draft, owner: voiceOwner() };
  let stream;
  try {
    starting = true;
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  }
  catch { draft = null; toast('没拿到麦克风权限，请允许后再录。', true); return; }
  finally { starting = false; }
  if (chosen.owner !== voiceOwner() || runtime.siteLoginLeaving || chosen.mode === 'pick' && !canStartTake()) {
    stream.getTracks().forEach(track => track.stop());
    return;
  }
  const session = rec = newTake(chosen, stream);
  closeSheet();
  paintOverlay();
  try { beginSlice(session); }
  catch (error) { toast(error?.message || '没能开始', true); await stopRecording(true); return; }
  void startCaptions(session);
  session.tick = setInterval(() => tickTake(session), 1000);
  void keepAwake(session);
}
// 编号由这台设备先定，开麦不等网站。网站登记在后台补（registerTake），编号不变，重试多少次都是同一条。
function newTake(chosen, stream) {
  const { mime, contentType } = pickMime(), id = crypto.randomUUID();
  const session = {
    id, owner: chosen.owner, mode: chosen.mode, title: clip(chosen.title, 40), source: sourceNow(),
    date: '', manualDay: chosen.mode === 'diary' && chosen.day === 'yesterday',
    labels: chosen.mode === 'note' ? sheetLabelList(chosen.labels) : [],
    stream, mime, contentType, seq: 0, savedMs: 0, pausedTotal: 0, pausedAt: 0, stopped: false, uploads: [],
    opening: true, openedAt: Date.now(), startedAt: Date.now(), leadMs: 0, missedMs: 0, unregistered: true, keptAt: 0,
    unsaved: new Map(), storedOnce: false, // 手机存不进去的完整段先留在内存里；第一块真写进手机后才说「已存到手机」
    watch: watchMicrophone(stream),
  };
  holdTake(session);
  return session;
}
async function keepAwake(session) {
  try {
    const wake = await navigator.wakeLock?.request?.('screen');
    if (rec === session) session.wake = wake; else await wake?.release?.();
  } catch { /* 没有常亮也能录 */ }
}
// 正在录、正在收尾的那一条：本机已经留了一份，但还会变长，补传先跳过它。别的标签页看锁，页面被系统收掉锁就没了。
const liveTakes = new Set();
function takeLock(id) { return 'haoduoyu-recording:' + id; }
const takeLocks = new Map();
function lockTake(id) {
  if (takeLocks.has(id)) return;
  const done = new Promise(resolve => takeLocks.set(id, resolve));
  try { void navigator.locks?.request?.(takeLock(id), () => done)?.catch?.(() => {}); } catch { /* 没有锁就只管这一页 */ }
}
function unlockTake(id) {
  takeLocks.get(id)?.();
  takeLocks.delete(id);
}
/** 找回、按默认交、补删「待删」之前（2026-12-17）：先拿这一条的锁；拿到了一直拿着，交完、删完才放。
 *  拿不到（别的页面在问、在交，这一页已经在管），或浏览器没有锁、申请锁出错，都返回假：这时不碰，留到下次打开再说。 */
function claimTake(id) {
  const locks = typeof navigator === 'undefined' ? null : navigator.locks;
  if (takeLocks.has(id) || !locks?.request) return Promise.resolve(false);
  let release;
  const held = new Promise(done => { release = done; });
  return new Promise(resolve => {
    try {
      locks.request(takeLock(id), { ifAvailable: true }, lock => {
        if (!lock) { resolve(false); return null; }
        takeLocks.set(id, release);
        resolve(true);
        return held;
      }).catch(() => resolve(false));
    } catch { resolve(false); }
  });
}
function holdTake(session) {
  liveTakes.add(session.id);
  lockTake(session.id);
}
function letTakeGo(session) {
  liveTakes.delete(session.id);
  unlockTake(session.id);
}
async function takesElsewhere() {
  try {
    const { held } = await navigator.locks.query();
    return new Set(held.map(lock => lock.name));
  } catch { return new Set(); }
}
/** 给网站登记这一条。没连上返回假，过一会儿再来；网站明确不收就把原因说出来，录音照录、留在这台设备上。 */
function unreachable(error) {
  return error?.code === 'NETWORK_UNAVAILABLE' || error?.status >= 500 || error?.notFromSite === true;
}
const REGISTER_MS = 45000, REGISTER_AGAIN_MS = 15000;
// 网站限流时说了要等多久：第一次碰上就记住，登记、上传、补传都等到这个时间以后。
let limitUntil = 0;
function noteLimit(error) {
  if (error?.status === 429) limitUntil = Math.max(limitUntil, Date.now() + (error.retryAfterMs || 60000));
}
const limitLeft = () => Math.max(0, limitUntil - Date.now());
function registerTake(session) {
  if (!session.unregistered || session.refused) return Promise.resolve(!session.unregistered);
  const body = { id: session.id, mode: session.mode, source: session.source, started_at: session.startedAt, duration_ms: 0 };
  if (session.title) body.title = session.title;
  if (session.manualDay) Object.assign(body, { business_day: session.date, day_basis: 'manual' });
  return session.registering ||= inTime(REGISTER_MS, signal => recordingPost(session.owner, '/recordings', { body, signal })).then(() => {
    session.unregistered = session.offline = false;
    return true;
  }, error => {
    noteLimit(error);
    session.registerAt = Date.now() + Math.max(REGISTER_AGAIN_MS, limitLeft());
    if (unreachable(error) || isRequestAbort(error) || error?.code === 'RECORDING_OWNER_CHANGED') session.offline = true;
    else if (error?.status !== 429 && error?.status !== 401) { // 401：登录没了，原声留着，登录回来再登记（loginKeepTake）
      session.registerAt = Infinity; session.refused = error;
      toast((error.message || '网站暂时不收这条录音') + '。录音照常，原声留在这台设备上。', true);
    }
    return false;
  }).finally(() => { session.registering = null; });
}
/** 录着就去网站登记、边录边传的：日记、长录音。随手记录完整条交；没选种类的（pick）录完选好了再交。 */
const registersLive = session => session.mode === 'diary' || session.mode === 'long';
/** 录音机每交出一小块音频都来一趟：第一次真有声音进来才算开始，计时、登记都从这里起。 */
function heardTake(session) {
  session.dataAt = Date.now();
  if (session.opening) {
    if (!session.firstDataAt) {
      session.firstDataAt = session.dataAt;
      session.startedAt = session.segStart = Math.max(session.segStart, session.dataAt - CHUNK_MS);
    }
    if (!session.watch.live()) return;
    session.opening = false;
    session.date = session.manualDay ? shiftDay(dailyNotesToday(), -1) : dailyNotesToday();
    session.leadMs = Math.max(0, session.dataAt - CHUNK_MS - session.startedAt);
    armLimit(session); armRotate(session); paintClock();
    if (registersLive(session)) void registerTake(session);
  }
  if (session.tried && session.watch.live()) session.tried = false;
  aliveTake(session);
  if (session.quietAt && session.watch.live()) { quietOver(session); paintClock(); }
}
// 整个应用被系统冻住（切走久了、睡着了）时什么都不会跑，醒来才发现时间跳了一截：那一截没录上，表不能算进去。
const CHUNK_MS = 250, FROZEN_MS = 5000, KEEP_EVERY_MS = 10000;
function aliveTake(session) {
  const now = Date.now(), audio = session.watch?.audioMs() ?? null;
  // 只是页面卡了一下，录音机没停：声音都在，照算。
  const ran = audio === null || session.aliveAudio == null ? 0 : Math.max(0, audio - session.aliveAudio);
  const asleep = now - (session.aliveAt || now), gap = asleep - ran;
  if (asleep >= 2000) session.dataAt = now; // 这页自己刚醒，排着队的声音还没轮到交，别当成录音机停了
  session.aliveAt = now; session.aliveAudio = audio;
  if (gap < FROZEN_MS || session.pausedAt || session.opening || session.stopped) return;
  session.pausedTotal += gap;
  session.segPaused = (session.segPaused || 0) + gap;
  if (session.quietAt) session.quietAt += gap;
  session.dataAt = now;
  armLimit(session); armRotate(session);
  missedTake(session, gap);
}
function missedTake(session, ms) {
  session.missedMs += ms;
  toast(`刚才约 ${formatDuration(ms)}没录上，现在接着录了。`, true);
}
/** 一直是 0 也可能只是屋里很静、手机把底噪消掉了：只停表，录音机不停，人一开口就接着走，开头不丢。 */
function quietTake(session) {
  session.lost = 'silent'; session.quietAt = Date.now();
}
function quietOver(session) {
  if (!session.quietAt) return;
  session.leadMs += Date.now() - session.quietAt;
  session.lost = ''; session.quietAt = 0;
}
function tickTake(session) {
  if (rec !== session || session.stopped) return;
  aliveTake(session);
  const cause = session.opening || session.pausedAt || !session.watch ? '' : session.watch.problem(session.dataAt);
  if (session.quietAt && cause !== 'silent') quietOver(session);
  if (session.lost && !session.quietAt) void regainTake(session);
  else if (!session.quietAt && !session.pausedAt) {
    if (cause === 'silent' && !document.hidden) quietTake(session);
    else if (cause && session.mode === 'note') { cutNote(session); return; }
    else if (cause) {
      session.lost = cause; session.lostAt = session.watch.silentSince() || Date.now();
      pauseTake(session);
      void keepSlice(session);
    }
  }
  if (!session.opening && registersLive(session) && Date.now() >= (session.registerAt || 0)) void registerTake(session);
  if (!session.pausedAt && Date.now() - session.keptAt >= KEEP_EVERY_MS) void keepSlice(session);
  paintClock();
}
/** 随手记录着录着声音断了（锁屏、切走、麦克风被占）：不接着录，已录的这一条就此存好，再录就是新的一条。
 *  随手记只有一段，接着录会和前半段撞同一个段号。 */
function cutNote(session) {
  session.interrupted = true;
  void stopRecording();
}
/** 声音断了以后接着录。系统把麦克风还回来就自己接上；麦克风断开的先自己重开一次，不成就等人点「继续」。 */
async function regainTake(session, byHand = false) {
  if (session.regaining || document.hidden) return;
  const back = session.watch.live() && session.recorder.state === 'paused' && session.lost !== 'stalled';
  if (!back && !byHand && (session.tried || !['ended', 'stalled'].includes(session.lost))) return;
  session.regaining = true;
  try {
    if (!back) { session.tried = true; await reopenMicrophone(session); }
    if (rec !== session || session.stopped) return;
    const away = Date.now() - session.lostAt;
    session.lost = '';
    if (back) resumeTake(session);
    if (away >= 1000) missedTake(session, away);
  } catch {
    if (!session.pausedAt) session.pausedAt = Date.now();
    if (byHand) toast('麦克风还打不开。前面录的都在，可以稍后再点「继续」，或先结束。', true);
  } finally { session.regaining = false; paintClock(); }
}
async function reopenMicrophone(session) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (rec !== session || session.stopped) { stream.getTracks().forEach(track => track.stop()); return; }
  await (session.rotating = cutSlice(session, () => {
    session.watch.stop();
    session.stream.getTracks().forEach(track => track.stop());
    session.stream = stream; session.watch = watchMicrophone(stream);
    session.pausedTotal += Date.now() - session.pausedAt;
    session.pausedAt = 0;
    void startCaptions(session);
    armLimit(session);
  }));
}
/** 切走、锁屏、关页面的那一刻先存一次；回来时马上核对声音还在不在，屏幕常亮也要重新要。 */
function onTakeVisibility() {
  const session = rec;
  if (!session || session.stopped) return;
  if (document.hidden) { void keepSlice(session); return; }
  void keepAwake(session);
  tickTake(session);
}
function sliceSpan(session, end = session.segEnd || Date.now()) {
  const openPause = session.pausedAt ? Math.max(0, end - session.pausedAt) : 0;
  const duration = Math.max(1, end - session.segStart - (session.segPaused || 0) - openPause);
  const start = Math.max(0, session.segStart - session.startedAt - (session.pausedBeforeSeg || 0));
  const boundedStart = Math.min(start, LIMITS[session.mode] - 1);
  return { start: boundedStart, duration: Math.min(duration, LIMITS[session.mode] - boundedStart) };
}
function armLimit(session) {
  clearTimeout(session.limit);
  if (session.pausedAt || session.stopped) return;
  const left = Math.max(0, LIMITS[session.mode] - elapsed(session));
  session.limit = setTimeout(() => { void stopRecording(); }, left);
}
function armRotate(session) {
  clearTimeout(session.rotate);
  if (session.mode === 'note' || session.opening || session.pausedAt || session.stopped) return; // 还没声音进来就不切段、不登记
  const recorded = Date.now() - session.segStart - (session.segPaused || 0);
  session.rotate = setTimeout(() => {
    session.rotating = rotateSlice(session);
    session.rotating.catch(() => { if (rec === session && !session.stopped) void stopRecording(); });
  }, Math.max(0, SEGMENT_MS - recorded));
}
function trackUpload(session, job) {
  const tracked = Promise.resolve(job).finally(() => {
    session.uploads = (session.uploads || []).filter(item => item !== tracked);
  });
  (session.uploads || (session.uploads = [])).push(tracked);
  return tracked;
}
function beginSlice(session) {
  const chunks = [];
  const options = session.mime ? { mimeType: session.mime } : {};
  if (session.mode !== 'note') options.audioBitsPerSecond = 16000;
  const recorder = new MediaRecorder(session.stream, options);
  recorder.addEventListener('dataavailable', event => {
    if (!event.data?.size) return;
    chunks.push(event.data);
    if (session.recorder === recorder && session.watch) heardTake(session);
  });
  const stopped = new Promise(resolve => recorder.addEventListener('stop', () => {
    session.segEnd = Date.now();
    resolve();
  }, { once: true }));
  session.recorder = recorder;
  recorder.start(CHUNK_MS);
  session.segStart = session.aliveAt = session.dataAt = Date.now();
  session.aliveAudio = session.watch?.audioMs() ?? null;
  session.segEnd = 0;
  session.segPaused = 0;
  session.pausedBeforeSeg = session.pausedTotal || 0;
  session.chunks = chunks;
  session.recorderStopped = stopped;
  session.stopMeter = monitorRecording(recorder);
  armRotate(session);
  paintClock();
}
async function stopRecorder(session) {
  const recorder = session.recorder;
  try {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    // 轨道自己结束时也会依次发出最后的 dataavailable 和 stop。
    await session.recorderStopped;
  } catch { /* 设备已断开，取出浏览器已交付的音频。 */ }
  const blob = new Blob(session.chunks, { type: session.contentType });
  session.chunks = [];
  return blob;
}
async function rotateSlice(session) {
  if (rec !== session || session.stopped || session.pausedAt) return;
  await cutSlice(session);
}
async function cutSlice(session, between) {
  const blob = await stopRecorder(session);
  const timing = sliceSpan(session);
  const seq = blob.size ? ++session.seq : 0;
  session.savedMs += timing.duration;
  const level = session.stopMeter();
  session.stopMeter = null;
  if (blob.size) {
    const job = uploadOrKeep(session, seq, blob, timing.start, timing.duration, level)
      .catch(error => { toast(error?.message || '原声先留在设备里', true); });
    trackUpload(session, job);
  }
  if (rec !== session || session.stopped) return;
  between?.();
  beginSlice(session);
}
/** 录着的这一段每 10 秒存一次：同一行越存越长，就是一段能直接补传的录音。App 被收掉，重开后从这里补。 */
function keepSlice(session) {
  const { recorder, chunks } = session;
  if (session.opening || !chunks?.length || session.stopped) return session.keeping;
  session.keptAt = Date.now();
  return session.keeping = Promise.resolve(session.keeping).then(async () => {
    if (session.recorder !== recorder || session.chunks !== chunks || !chunks.length) return; // 这一段已经收尾了
    const blob = new Blob(chunks, { type: session.contentType }), timing = sliceSpan(session, session.pausedAt || Date.now());
    chunks.splice(0, chunks.length, blob);
    await outboxPut(sliceRow(session, session.seq + 1, blob, timing.start, timing.duration));
    if (session.mode !== 'note') await rememberFinish(session.id, session.owner);
    session.storedOnce = true;
    await keepUnsaved(session);
  }).catch(() => { session.storeFull = true; });
}
/** 手机又能存了：先前存不进去、留在内存里的完整段补存进去。都存好了才不再说「空间不够」。 */
async function keepUnsaved(session) {
  for (const [seq, row] of session.unsaved) {
    try { await outboxPut(row); session.unsaved.delete(seq); } catch { break; }
  }
  session.storeFull = session.unsaved.size > 0;
}
function sliceRow(session, seq, blob, startMs, durationMs, level, noSpeech) {
  return {
    id: session.id + ':' + seq, recordingId: session.id, seq, blob, startMs, durationMs, level, noSpeech,
    ...(session.owner ? {owner: session.owner} : {}),
    ...(session.mode === 'note' && session.labels?.length ? {labels: session.labels} : {}),
    ...(session.manualDay ? {businessDay: session.date} : {}),
    mode: session.mode, title: session.title || '', startedAt: session.startedAt, localOnly: Boolean(session.unregistered),
    ...(session.mode === 'pick' ? { pick: 'rec' } : {}), // 还没选种类：录着是 rec，录完等选是 ask
  };
}
function elapsed(session) {
  return (session.pausedAt || Date.now()) - session.startedAt - session.pausedTotal;
}
// 仅用设备已有的离线中文识别，不下载模型、不连接云端，不把临时字幕写进录音。
// 全屏录音页（2026-12-20）：字幕按时间分成一段一段的大字，最新一段加粗；断了自己恢复几次，恢复不了给「重试转写」。
const CAPTION_GAP_MS = 12000, CAPTION_AUTO_TRIES = 3;
/** 把识别结果排成带时间的段落：离上一段开头不到 12 秒的接在同一段里。 */
function captionParagraphs(parts) {
  const out = [];
  for (const part of parts) {
    const text = String(part.text || '').trim(), last = out.at(-1);
    if (!text) continue;
    if (last && part.at - last.at < CAPTION_GAP_MS && [...last.text].length < 120) last.text += text;
    else out.push({ at: part.at, text });
  }
  return out;
}
function paintCaptions(session) {
  if (session !== rec || session.mode !== 'pick') return;
  const layer = document.getElementById('rl-rec-layer'), box = layer?.querySelector?.('.rl-captions');
  if (!box) return;
  const status = box.querySelector('b'), list = box.querySelector('.rl-cap-list'), alert = layer.querySelector('.rl-cap-alert');
  status.textContent = session.pausedAt ? '已暂停' : session.captionStatus || '正在准备本机字幕…';
  const rows = captionParagraphs(session.captionParts || []);
  // Only the interim tail changes while reading earlier lines. Leave the rest
  // of the DOM, including the user's scroll position, in place.
  if (!session.captionView && list?.addEventListener) {
    session.captionView = captionWindow(list,box.querySelector('.live-cap-latest'),session.captionPosition ??= {});
  }
  if (!rows.length) {
    if (!list.firstChild) list.innerHTML = '<p class="rl-cap-empty">说话以后，文字会一段一段出现在这里。</p>';
  } else {
    list.querySelector('.rl-cap-empty')?.remove();
    while (list.children.length > rows.length) list.lastChild.remove();
    rows.forEach((row, i) => {
      let item = list.children[i];
      if (!item) {
        item = document.createElement('section');
        item.className = 'rl-cap';
        item.append(document.createElement('time'), document.createElement('p'));
        list.append(item);
      }
      const stamp = recClock(row.at).replace(/^00:/,'');
      if (item.firstChild.textContent !== stamp) item.firstChild.textContent = stamp;
      if (item.lastChild.textContent !== row.text) item.lastChild.textContent = row.text;
      item.classList.toggle('is-now',i === rows.length - 1 && !session.captionDown);
    });
  }
  session.captionView?.refresh();
  if (alert) alert.hidden = !session.captionDown || Boolean(session.pausedAt);
}
function stopCaptions(session) {
  const active = session.captions;
  session.captions = null;
  clearTimeout(session.captionRetry);
  clearTimeout(active?.timer);
  try { active?.recognizer?.abort(); } catch {}
  active?.track?.stop();
}
/** 字幕断了：原声照常录。还没试满就过一会儿自己再连；试满了、或这台设备根本没有本机识别，就亮出「重试转写」。 */
function captionsDown(session, active, unavailable = false) {
  if (session.captions !== active) return;
  stopCaptions(session);
  const tries = session.captionTries = (session.captionTries || 0) + 1;
  if (!unavailable && tries <= CAPTION_AUTO_TRIES && !session.stopped && !session.pausedAt) {
    session.captionStatus = '字幕断了一下，正在恢复…';
    session.captionRetry = setTimeout(() => { if (rec === session) void startCaptions(session); }, [250,700,1600][tries-1] ?? 2400);
  } else {
    session.captionDown = true;
    session.captionStatus = '本机实时字幕不可用，原声继续录制';
  }
  paintCaptions(session);
}
// 识别服务可能一直不回调，也可能重复回送同一句。以麦克风实际有声时间判断，安静时不重启。
function watchCaptions(session,active) {
  clearTimeout(active.timer);
  const start = session.watch?.voicedMs?.() || 0;
  active.timer = setTimeout(() => {
    if (session.captions !== active) return;
    if ((session.watch?.voicedMs?.() || 0) - start >= 1000) return captionsDown(session,active);
    watchCaptions(session,active);
  },CAPTION_GAP_MS);
}
async function startCaptions(session) {
  if (session.mode !== 'pick' || session.stopped || session.pausedAt) return;
  stopCaptions(session);
  const active = session.captions = {};
  const fails = () => captionsDown(session, active);
  try {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    active.timer = setTimeout(fails, 8000);
    const options = { langs:['zh-CN'], processLocally:true };
    if (!Recognition?.available || !('processLocally' in Recognition.prototype)
      || await Recognition.available(options) !== 'available') return captionsDown(session, active, true);
    if (session.captions !== active) return;
    clearTimeout(active.timer);
    const recognizer = active.recognizer = new Recognition();
    recognizer.processLocally = true;
    recognizer.lang = 'zh-CN';
    recognizer.continuous = recognizer.interimResults = true;
    const prefix = session.captionText || '', before = (session.captionParts || []).slice(), times = [];
    recognizer.onresult = event => {
      if (session.captions !== active) return;
      const heard = Array.from(event.results || [], (result,i) => ({at:times[i] ??= clockMs(session),text:result?.[0]?.transcript || ''}));
      const words = heard.map(part => part.text).join('').trim();
      if (!words || words === active.words || !active.words && words === session.lastWords) return;
      active.words = session.lastWords = words;
      watchCaptions(session,active);
      session.captionTries = 0;
      session.captionDown = false;
      session.captionStatus = '实时字幕 · 本机识别';
      session.captionParts = [...before, ...heard];
      session.captionText = (prefix + heard.map(part => part.text).join('')).slice(-3000);
      paintCaptions(session);
    };
    recognizer.onerror = recognizer.onend = fails;
    active.track = session.stream.getAudioTracks()[0].clone();
    watchCaptions(session,active);
    recognizer.start(active.track);
    session.captionStatus = '实时字幕 · 本机识别';
    paintCaptions(session);
  } catch { fails(); }
}
/** 「重试转写」：只重新请求字幕，录音机、计时、已存的原声都不动。 */
function retryCaptions() {
  const session = rec;
  if (!session || session.stopped || session.mode !== 'pick') return;
  session.captionTries = 0;
  session.captionDown = false;
  session.captionStatus = '正在重新连接字幕…';
  paintCaptions(session);
  void startCaptions(session);
}
function collapseTakePanel(target) {
  if (rec?.mode === 'pick' && document.querySelector('.nav-record,.sidebar-record')) {
    rec.captionView?.disconnect();
    rec.captionView = null;
    document.getElementById('rl-rec-layer')?.remove();
    (document.querySelector('.sidebar-record')?.offsetWidth ? document.querySelector('.sidebar-record') : document.querySelector('.nav-record'))?.focus();
    return;
  }
  const collapsed = document.querySelector('#rl-rec-layer .rl-rec')?.classList.toggle('is-collapsed');
  target.textContent = collapsed ? '展开' : '收起'; return;
}
function toggleCaptionText(target) {
  const session = rec, layer = document.getElementById('rl-rec-layer');
  if (!session || !layer) return;
  session.hideText = !session.hideText;
  layer.querySelector('.rl-rec')?.classList.toggle('is-text-hidden', session.hideText);
  target.textContent = session.hideText ? '显示文字' : '隐藏文字';
  target.setAttribute('aria-pressed', String(session.hideText));
}
/** 录着的时候起个名字：以后切下来的段带着它；已经存进这台设备的几段也改过来，登记时用的就是这个名字。 */
async function nameTake() {
  const session = rec;
  if (!session || session.stopped || session.mode !== 'pick') return;
  const typed = window.prompt?.('给这段录音起个名字（可以不起）', session.title || '');
  if (typed == null || rec !== session) return;
  session.title = clip(typed, 40);
  const name = document.querySelector('#rl-rec-layer .rl-rec-name span');
  if (name) name.textContent = session.title || '新录音';
  for (const row of session.unsaved.values()) row.title = session.title;
  // 和十秒快照、停止时写尾段共用同一条保存队列。在写事务内读最新值，只改标题。
  const previous = [session.keeping,...(session.stores || [])];
  session.keeping = Promise.allSettled(previous).then(() => renameParts(session)).catch(() => {
    toast('部分录音段的名字没存好，原声仍在。',true);
  });
  await session.keeping;
}
async function renameParts(session) {
  for (const row of session.unsaved.values()) row.title = session.title;
  const db = await outbox();
  try {
    await new Promise((resolve,reject) => {
      const tx = db.transaction('pending','readwrite'), store = tx.objectStore('pending');
      for (let seq = 1; seq <= session.seq + 1; seq++) {
        const request = store.get(session.id + ':' + seq);
        request.onsuccess = () => {
          const row = request.result;
          if (row?.owner === session.owner && row?.recordingId === session.id && row.pick === 'rec')
            store.put({...row,title:session.title});
        };
      }
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
/** 全屏录音页（点一下就录的那种）：上面大字字幕，下面波形、计时；取消、暂停、完成只在这一页里。
 *  「收起」后只剩底栏（电脑是侧栏）那一格计时，点计时回到这一页，别的什么都不做。 */
function fullScreenHtml(session, bars) {
  const hidden = Boolean(session.hideText);
  return `<div class="rl-backdrop"></div><div class="rl-rec rl-full${hidden ? ' is-text-hidden' : ''}" role="dialog" aria-modal="true" aria-label="正在录音">
    <div class="rl-rec-head rl-full-head">
      <button class="btn text rl-full-fold" type="button" data-rl-action="collapse">${icon('chev', 16)}收起</button>
      <h2 class="rl-rec-name"><span>${esc(session.title || '新录音')}</span>
        <button type="button" class="rl-full-name" data-rl-action="rec-rename" aria-label="改名字" title="改名字">${icon('pen', 15)}</button></h2>
      <button class="btn text rl-full-hide" type="button" data-rl-action="captions-toggle" aria-pressed="${hidden}">${hidden ? '显示文字' : '隐藏文字'}</button>
    </div>
    <section class="rl-captions rl-full-text live-cap-stack" aria-label="实时字幕">
      <b role="status"></b>
      <div class="rl-cap-list live-cap-window" tabindex="0" aria-live="polite"></div>
      <button type="button" class="live-cap-latest" hidden>↓ 回到最新</button></section>
    <div class="rl-cap-alert" role="alert" hidden><span><b>${icon('alert', 16)}转写暂时中断</b><small>录音仍在继续，请保持页面打开。</small></span>
      <button class="btn" type="button" data-rl-action="captions-retry">重试转写</button></div>
    <div class="rl-wave">${bars}</div>
    <div class="rl-clock"><span class="rl-clock-num">00:00:00</span><small></small></div>
    <div class="rl-saved" role="status"><i></i><b></b><small></small></div>
    <div class="rl-rec-btns rl-full-btns">
      <button type="button" class="btn text rl-full-cancel rl-discard" data-rl-action="discard">取消</button>
      <button type="button" class="rl-round rl-full-pause" data-rl-action="pause"><span>${icon('pause', 26, 2.6)}</span>暂停</button>
      <button type="button" class="btn text rl-full-done" data-rl-action="stop">完成</button></div>
  </div>`;
}
function paintOverlay() {
  if (!rec) return;
  let layer = document.getElementById('rl-rec-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'rl-rec-layer';
    guardPanelTap(layer);
    document.body.append(layer);
  }
  const bars = WAVE.map(height => `<i data-rl-h="${height}"></i>`).join('');
  if (rec.mode === 'pick') {
    rec.captionView?.disconnect();
    rec.captionView = null;
    layer.innerHTML = fullScreenHtml(rec, bars);
    paintCaptions(rec);
    paintClock();
    return;
  }
  // 随手记没有暂停：中断了就存好这一条，再录是新的一条。
  const pauseButton = rec.mode === 'note' ? ''
    : `<button type="button" class="rl-round" data-rl-action="pause"><span>${icon('pause', 26, 2.6)}</span>暂停</button>`;
  layer.innerHTML = `<div class="rl-backdrop"></div><div class="rl-rec" role="dialog" aria-modal="true">
    <div class="rl-grab"></div>
    <div class="rl-rec-head">${modeChip(rec.mode)}<span class="rl-title">${esc(rec.title || MODES[rec.mode][0])}</span>
      <button class="btn text" type="button" data-rl-action="collapse">收起</button></div>
    <div class="rl-clock"><span class="rl-clock-num">00:00:00</span><small></small></div>
    <div class="rl-wave">${bars}</div>
    <div class="rl-saved" role="status"><i></i><b></b><small></small></div>
    <div class="rl-rec-btns">${pauseButton}
      <button type="button" class="rl-round stop" data-rl-action="stop"><span>${icon('stop', 30)}</span>${
        rec.mode === 'long' ? endLabel() : '结束'}</button></div>
  </div>`;
  paintClock();
}
function clockMs(session) {
  // 没有声音进来就不走表、波形也不动。
  const from = session.startedAt + session.pausedTotal;
  return session.opening ? 0 : Math.max(0, (session.quietAt || elapsed(session) + from) - from - (session.leadMs || 0));
}
function navClockInfo(session, ms) {
  const time = recClock(ms).slice(ms >= 3600000 ? 1 : 3);
  const status = session?.stopped ? '保存中' : session?.opening ? '准备中' :
    session?.pausedAt ? '已暂停' : session?.quietAt ? '无声音' : session?.storeFull ? '空间不足' : '录音中';
  return {status, time};
}
function navClock() {
  return rec?.mode === 'pick' && rec.owner === voiceOwner() ? navClockInfo(rec, clockMs(rec)) : null;
}
function paintNavClock(session, ms = 0) {
  // 开录后许可可能已关闭。时钟消失时顶部「更多」也会隐藏，按当前权限把复盘和日报放回底栏。
  if (!session && (!recordingOpen() || !phoneRecorder())) {
    paintNavigation(document.querySelector('.mobile-nav'));
    paintNavigation(document.querySelector('.nav-list'), sidebarNavigation);
    return;
  }
  const side = document.querySelector('.sidebar-record');
  if (side) {
    side.classList.toggle('is-recording', Boolean(session));
    side.querySelector('.nav-label').textContent = session ? navClockInfo(session, ms).time : '开始录音';
  }
  const button = document.querySelector('.nav-record');
  if (!button) return;
  const {status, time} = navClockInfo(session, ms);
  button.classList.toggle('is-recording', Boolean(session));
  button.setAttribute('aria-label', session ? `${status} ${time}，点按返回录音` : '开始录音');
  button.querySelector('.nav-label').textContent = session ? time : '录音';
  let label = button.querySelector('.nav-record-status');
  if (!session) { label?.remove(); return; }
  if (!label) {
    label = document.createElement('span');
    label.className = 'nav-record-status';
    button.prepend(label);
  }
  label.textContent = status;
}
function paintClock() {
  const session = rec;
  const layer = document.getElementById('rl-rec-layer');
  if (!session) return;
  const ms = clockMs(session);
  if (session.mode === 'pick') paintNavClock(session, ms);
  if (!layer) return;
  const still = Boolean(session.opening || session.pausedAt || session.quietAt);
  const clockNode = layer.querySelector('.rl-clock-num');
  const small = layer.querySelector('.rl-clock small');
  if (clockNode) clockNode.textContent = session.mode === 'pick' ? recClock(ms).replace(/^00:/,'') : recClock(ms);
  const cap = LIMITS[session.mode];
  const left = Math.max(0, cap - ms);
  const capLabel = session.mode === 'note' ? '最长 10 分钟' : '最长 3 小时';
  if (small) small.textContent = capLabel + ' · 还能录 ' + formatDuration(left);
  for (const button of layer.querySelectorAll('[data-rl-action="pause"],[data-rl-action="stop"],[data-rl-action="discard"]'))
    button.disabled = !session.recorder || session.opening && button.dataset.rlAction === 'pause';
  const status = takeStatus(session, session.missedMs ? formatDuration(session.missedMs) : '');
  ['b', 'small'].forEach((tag, i) => {
    const node = layer.querySelector('.rl-saved ' + tag);
    if (node && node.textContent !== status[i]) node.textContent = status[i];
  });
  // 点一下就录的：第一块还没写进手机、或手机存不进去，不打勾；存不进去时这一块变成提醒的颜色。
  const unsure = session.mode === 'pick' && (session.storeFull || !session.storedOnce);
  layer.querySelector('.rl-saved')?.classList.toggle('is-warn', session.mode === 'pick' && Boolean(session.storeFull));
  const mark = layer.querySelector('.rl-saved > i'), look = still || unsure ? 'mic' : 'check';
  if (mark && mark.dataset.look !== look + still) {
    mark.dataset.look = look + still;
    mark.innerHTML = icon(look, 22, 2.8);
    layer.querySelectorAll('.rl-wave i').forEach((bar, i) => { bar.dataset.rlH = still ? '3' : WAVE[i]; });
    applyRecordingMetrics(layer);
  }
  const pause = layer.querySelector('[data-rl-action="pause"]');
  if (pause) {
    const held = Boolean(session.pausedAt || session.quietAt);
    pause.lastChild.textContent = held ? '继续' : '暂停';
    // 全屏那一页的圆钮：暂停着就换成「继续」的三角。
    if (session.mode === 'pick' && pause.dataset.held !== String(held)) {
      pause.dataset.held = String(held);
      pause.firstElementChild.innerHTML = icon(held ? 'play' : 'pause', 26, 2.6);
    }
  }
}
function pauseTake(session) {
  session.pausedAt = Date.now();
  stopCaptions(session);
  paintCaptions(session);
  clearTimeout(session.rotate);
  clearTimeout(session.limit);
  try { session.recorder.pause(); } catch { /* 继续录也没关系 */ }
}
function resumeTake(session) {
  const paused = Date.now() - session.pausedAt;
  session.pausedTotal += paused;
  session.segPaused = (session.segPaused || 0) + paused;
  session.pausedAt = 0;
  session.dataAt = session.aliveAt = Date.now();
  session.aliveAudio = session.watch?.audioMs() ?? null;
  void startCaptions(session);
  try { session.recorder.resume(); } catch { /* 有的浏览器没有暂停 */ }
  armRotate(session);
  armLimit(session);
}
async function togglePause() {
  const session = rec;
  if (!session?.recorder || session.opening || session.mode === 'note') return; // 随手记没有暂停、继续
  if (session.quietAt) { // 一直没声音，人点了「继续」：重新打开麦克风
    quietOver(session); pauseTake(session);
    Object.assign(session, { lost: 'silent', lostAt: session.watch.silentSince() || Date.now() });
  }
  if (session.pausedAt) {
    // 暂停的时候麦克风断了：点「继续」时重新打开，不然表走着却没有声音。
    if (session.watch && !session.lost && session.recorder.state === 'inactive') Object.assign(session, { lost: 'ended', lostAt: Date.now() });
    if (session.lost) return regainTake(session, true);
    resumeTake(session);
  } else {
    pauseTake(session);
    void keepSlice(session);
  }
  paintClock();
}
// 结束和退出共用一次 stop。rec 清空后仍可能在写最后一段，只等本机事务，不等网络回执。
const closingTakes = new Set(), incompleteTakes = new Set();
function stopRecording(failed = false, leaving = false) {
  const session = rec;
  if (!session || session.stopped) return Promise.resolve();
  session.stopped = true;
  stopCaptions(session);
  session.leaving = leaving;
  session.endedAt = Date.now();
  session.localTail = new Promise(resolve => { session.localDone = resolve; }).then(saved => {
    // 最后一次写失败后，较早的快照可能还在。此页不能把它说成整条已存。
    if (!saved && !failed && !session.opening) incompleteTakes.add(session.id);
    return saved;
  });
  closingTakes.add(session);
  return completeRecording(session, failed).finally(() => {
    session.localDone(false);
    closingTakes.delete(session);
  });
}
async function completeRecording(session, failed) {
  clearTimeout(session.rotate);
  clearTimeout(session.limit);
  clearInterval(session.tick);
  try { await session.rotating; } catch { toast('录音中断，正在保存已录内容。', true); }
  const blob = await stopRecorder(session);
  const level = session.stopMeter?.() ?? null;
  session.stream?.getTracks?.().forEach(track => track.stop());
  session.watch?.stop();
  void session.wake?.release?.()?.catch?.(() => {}); // 锁已经没了也不要紧
  session.captionView?.disconnect();
  session.captionView = null;
  document.getElementById('rl-rec-layer')?.remove();
  rec = null;
  if (session.mode === 'pick' && !session.leaving) paintNavClock(null);
  if (failed || session.opening) {
    letTakeGo(session);
    if (!failed) toast('还没有声音进来就结束了，没有录到内容。', true);
    return;
  }
  const timing = sliceSpan(session, Math.min(session.segEnd || Infinity, session.endedAt));
  if (session.mode === 'pick') { await finishPick(session, blob, timing, level); return; }
  // 上传、转文字可能要等很久：最后一段和收尾标记都写进手机以后，才说已经存下了，人可以放心走开。
  const slow = setTimeout(() => { session.slowDue = true; savedNotice(session); }, SLOW_SAVE_MS);
  try {
    if (session.mode === 'note') {
      const saved = await finishLibraryNote(session, blob, timing.duration, level);
      if (session.leaving) return;
      const failed = saved?.status === 'failed', noteId = saved?.note_entry_id;
      const label = saved?.status_label || '已存进录音库';
      if (session.interrupted) toast(NOTE_CUT + (failed ? label : ''), true);
      else toast(label, failed, false, failed ? undefined : voiceSavedSignal());
      // 手机上马上让碎碎念页重读，不等一分钟一次的自动同步。电脑宽度的网页保持原来的节奏。面板里先选好的标签这时贴上。
      // saved 为空是原声先留在本机了（本机存满那种）：标签已经跟着待传记录，补传时再贴。
      if (saved && session.labels?.length || noteId && (sourceNow() === 'app' || !wide())) void labelRecordedNote(noteId, session.labels);
    } else {
      const finished = await finishUploaded(session, blob, timing, level);
      if (session.leaving) return;
      if (state.diaryPage && session.mode === 'diary' && finished) {
        const {openRecordedDiary} = await import('./diary-controller.mjs');
        void openRecordedDiary(session.date);
        if (finished.status !== 'done') toast(recordingMessage(finished.status_label) || '已保存录音，请稍后查看文字',true);
        else toast(session.date === dailyNotesToday() ? '已写进今天的日记' : '已写进昨天的日记');
      } else toast(recordingMessage(finished?.status_label) || '联网后会自动补传', finished?.status === 'failed');
    }
  } catch (error) {
    if (session.id && session.mode !== 'note') await rememberFinish(session.id, session.owner).catch(() => {});
    if (session.leaving) return;
    if (!session.kept || session.missingPart) { toast('录音未能完整存到这台设备，请检查可用空间。', true); return; }
    const message = error?.code === 'NETWORK_UNAVAILABLE' ? '录音已存好，联网后会自动补传。' : error?.message;
    toast((session.interrupted ? NOTE_CUT : '') + (message || '结尾没存好，音频还在这台设备上'), true);
  } finally { clearTimeout(slow); letTakeGo(session); }
  void refresh(false);
}
/** 点一下就录的录完了：最后一段和收尾标记写进手机，再问是哪一种。手机里没存住的话，交给网站前先说清楚。 */
async function finishPick(session, blob, timing, level) {
  const seq = blob.size ? ++session.seq : 0;
  await keepTail(session, seq, blob, timing, level);
  if (session.leaving) { letTakeGo(session); return; }
  await Promise.allSettled(session.uploads || []); // 切下来的前几段也落进手机
  if (session.unsaved.size) await keepUnsaved(session).catch(() => {});
  await setStage(session.id, 'ask').catch(() => {});
  const durationMs = session.savedMs + (seq ? timing.duration : 0);
  if (!askKind({ id: session.id, owner: session.owner, session, durationMs, segments: session.seq, unsaved: session.unsaved })) {
    for (const row of session.unsaved.values()) await putOrHold({...row,pick:'hold'});
    await setStage(session.id, 'hold').catch(() => {});
    paintHeldNotice();
    letTakeGo(session); void flushOutbox();
  }
}
/** 「不要这条」：无论时长都先问一句。录音机停掉，手机里存的几段一起删，不交给网站。 */
async function discardRecording() {
  const session = rec;
  if (!session || session.stopped || session.mode !== 'pick') return;
  if (!window.confirm?.('这条录音不要了？已录的会删掉。')) return;
  droppedVoices.add(session.id);
  // 先记「待删」：停下录音、放开锁以后，别的页面也不会来问、来交；整条一次删，删不成下次打开再删。
  const marked = markDrop(session.id, session.owner).then(() => true, () => false);
  await stopRecording(true);
  await session.keeping;
  await Promise.allSettled([...(session.uploads || []), ...(session.stores || [])]);
  const gone = await outboxDeleteRecording(session.id, { picks: true }).then(result => result === 'gone', () => false);
  if (gone) { toast('这条没留。'); return; }
  toast(await marked ? '没删掉，录音还在这台设备上，下次打开会再删。' : '没删掉，录音还在这台设备上，下次打开会再问一次。', true);
}
/** 登录没了（recording-hooks 的 loginKeepRecordings）：正在录的这一条停下，最后这一截按开录时的身份写进手机，
 *  不传、不收尾、不问种类；已经切下、正在存的几段也等它们落进手机（正在传的不等，传之前已经存好了）。
 *  重新登录同一个人后照「App 被收掉重开」那样补：还没选种类的再问一次，日记、长录音补传完再收尾，随手记整条补登记、补传。 */
async function loginKeepTake(owner = '') {
  closeLocalTranscription();
  closeHistory(libraryRoot()?.querySelector?.('.rl-history'),true);
  if (rec && !rec.stopped) void stopRecording(false, true).catch(() => {});
  const closing = [...closingTakes];
  if (closing.length) {
    for (const session of closing) session.leaving = true;
    const results = await Promise.all(closing.map(session => session.localTail));
    return results.every(Boolean);
  }
  if (!owner) return false;
  const rows = await loginOutboxRows().catch(() => []);
  return rows.some(row => row.owner === owner && !row.drop && !row.refused && !incompleteTakes.has(row.recordingId));
}
async function loginOutboxRows() {
  const [current, previous] = await Promise.all([readOutbox(false),readOutbox(true)]);
  return [...current,...readLegacyRows(previous)];
}
async function readOutbox(legacy) {
  const db = await outbox(legacy);
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('pending', 'readonly').objectStore('pending').getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
/** 录音库把一条随手记写进了碎碎念（当场存好的、断网后补传上去的都走这里）：碎碎念页马上重读，再贴上面板里先选好的标签。
 *  没贴成就明说，可以在那条上点「编辑」再贴。字要等服务器转（还没有碎碎念编号）的，也明说。 */
async function labelRecordedNote(noteId, labels = []) {
  let ok = false;
  try {
    const notes = await import('./daily-notes-controller.mjs');
    if (noteId) await notes.showRecordedNote(noteId);
    ok = !labels.length || Boolean(noteId) && await notes.relabelSavedNote(noteId, labels);
  } catch { ok = !labels.length; }
  if (!ok) toast(noteId ? LABEL_FAILED : LABEL_LATER, true);
}
function savedNotice(session) {
  if (session.slowDue && session.kept && !session.leaving && !session.missingPart && !session.noticed) {
    session.noticed = true; toast('录音已存在这台设备上，正在上传。');
  }
}
/** 点了结束：完整的最后一段和收尾标记先写进手机，不等前面的段传完。这时关掉 App，重开也能补全、只收尾一次。 */
async function keepTail(session, seq, blob, timing, level) {
  await session.keeping;
  await Promise.allSettled(session.stores || []); // 刚切下的上一段也要先落进手机
  const tail = seq ? sliceRow(session, seq, blob, timing.start, timing.duration, level) : null;
  let tailKept = !tail;
  if (tail) {
    try { await outboxPut(tail); tailKept = true; }
    catch { if (session.mode === 'pick') session.unsaved.set(seq, tail); } // 最后一段存不进去：留在内存里，不丢
  }
  if (tailKept) {
    try { await rememberFinish(session.id, session.owner); session.kept = true; } catch { /* 下面说存不下 */ }
  }
  if (!session.kept) session.storeFull = true;
  session.localDone?.(Boolean(session.kept && !session.unsaved?.size && !session.missingPart && session.seq));
  savedNotice(session);
}
async function finishUploaded(session, blob, timing, level) {
  const seq = blob.size ? ++session.seq : 0;
  await keepTail(session, seq, blob, timing, level);
  if (session.leaving) return false;
  // 网站那边按顺序来：前面的段传完，再传最后一段、再收尾。
  await Promise.allSettled(session.uploads || []);
  if (seq) await uploadOrKeep(session, seq, blob, timing.start, timing.duration, level);
  if (!session.id) return false;
  await rememberFinish(session.id, session.owner);
  if (await hasPendingSegment(session.id)) return false;
  const saved = await finishOnServer(session.id, session.owner);
  if (finished(saved)) await outboxDelete(session.id + ':finish');
  else if (saved?.status !== 'organizing') flushAgain(true);
  return saved;
}
// 网站说还在整理、还有段在识别：收尾标记留着，过一会儿再来收尾（整条只有手机调 /finish 才算完）。
const finished = saved => !['organizing', 'transcribing', 'recording'].includes(saved?.status);
async function finishOnServer(id, owner) {
  const path = '/recordings/' + id + '/finish';
  const finish = preference => inTime(FINISH_MS, signal => recordingPost(owner, path, { headers: { Prefer: preference }, signal }));
  const saved = await finish('respond-async');
  return saved?.status === 'organizing' ? finish('return=minimal') : saved;
}
async function finishLibraryNote(session, blob, durationMs, level) {
  if (!blob.size) throw new Error('没有录到音频');
  const id = session.id || crypto.randomUUID();
  // 转文字要等网站：先在这台设备留一份，等不到、被关掉都还在。
  await session.keeping;
  liveTakes.add(id);
  try {
    await outboxPut(sliceRow({ ...session, id, mode: 'note', title: '随手记', unregistered: true }, 1, blob, 0, durationMs, level));
    session.kept = true; savedNotice(session);
  } catch { /* 存不下就照旧直接传 */ }
  session.localDone?.(Boolean(session.kept));
  if (session.leaving) return null;
  try { return await sendLibraryNote(session, id, blob, durationMs, level); }
  finally { if (!session.id) liveTakes.delete(id); }
}
async function sendLibraryNote(session, id, blob, durationMs, level) {
  let text = '', noSpeech = false;
  try {
    level ??= await recordingLevel(blob).catch(() => undefined);
    if (level === 0) noSpeech = true;
    else if (durationMs <= 55000) {
      text = await transcribeBlob(blob, durationMs, session.owner);
      noSpeech = text === '';
    }
  } catch { /* 保留音频，分段上传或补传时再处理。 */ }
  const body = {
    id, mode: 'note', source: sourceNow(), started_at: session.startedAt,
    duration_ms: durationMs, title: clip(text || '随手记', 40),
  };
  if (text) body.transcript = text;
  try { await inTime(REGISTER_MS, signal => recordingPost(session.owner, '/recordings', { body, signal })); }
  catch (error) {
    if (blob.size) await outboxPut({
      id: id + ':1', recordingId: id, seq: 1, blob, startMs: 0, durationMs, mode: 'note', title: body.title,
      startedAt: session.startedAt, text, level, noSpeech, localOnly: true, ...(session.owner ? {owner: session.owner} : {}),
      ...(session.labels?.length ? {labels: session.labels} : {}), // 面板里选的标签跟着这条一起留着，补传上去再贴
    });
    throw savedOffline(error);
  }
  const saved = await uploadOrKeep({ id, owner: session.owner, mode: 'note', title: body.title, startedAt: session.startedAt, labels: session.labels },
    1, blob, 0, durationMs, level, noSpeech);
  return saved;
}
// 连着却一直不回应时也要有个头，不然后面的补传全卡在它后面。到点按没连上处理，原声留在本机再补。
// 上传按最慢每秒 4 KB 给时间；登记、上传、结束都按编号和内容认，重发不会多一条。
const SLOW_SAVE_MS = 4000, FINISH_MS = 5 * 60 * 1000, UPLOAD_MS = 2 * 60 * 1000;
async function inTime(ms, work) {
  const controller = new AbortController();
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('暂时无法连接网站'), { code: 'NETWORK_UNAVAILABLE' }));
      controller.abort();
    }, ms);
  });
  try { return await Promise.race([work(controller.signal), late]); } finally { clearTimeout(timer); }
}
/** 发一次、连回执一起读完：回执读不完（响应头到了、正文一直不来）也算超时。出错时带上状态码，代理的错误页也认得出是临时的。 */
async function recordingCall(url, options, fallback) {
  let answer;
  try {
    answer = await inTime(UPLOAD_MS + (options.body?.size || 0) / 4, async signal => {
      const res = await fetch(url, { ...options, signal });
      const text = await res.text();
      let payload = null;
      try { payload = JSON.parse(text); } catch { /* 代理的错误页不是 JSON */ }
      return { res, payload };
    });
  } catch (error) {
    if (isRequestAbort(error) || error?.code === 'NETWORK_UNAVAILABLE') throw error;
    throw Object.assign(new Error('暂时无法连接网站'), { code: 'NETWORK_UNAVAILABLE' });
  }
  const { res, payload } = answer;
  if (res.ok) return payload;
  if (res.status === 401 && payload?.error?.code === 'LOGIN_REQUIRED') siteLoginLost(); // 先停录、存进手机，再回登录页
  const error = Object.assign(new Error(payload?.error?.message || fallback), {
    code: payload?.error?.code, status: res.status, ...(payload?.error ? {} : { notFromSite: true }),
    ...(res.status === 429 ? { retryAfterMs: parseRetryAfter(res.headers.get('Retry-After') ?? undefined) } : {}),
  });
  noteLimit(error);
  throw error;
}
function savedOffline(error) {
  if (error?.status === 401) return Object.assign(new Error('录音已留在这台设备上，重新登录后自动补传。'), { code: error.code, status: 401 });
  if (passing(error)) return Object.assign(new Error('录音已留在这台设备上，联网后会自动补传。'), { code: 'NETWORK_UNAVAILABLE' });
  return error;
}
// 过一会儿再试就可能好的：没连上、代理出错、限流、网站还在识别这一段。网站明确不收的（格式不对、已删、和已存的不一样）不算。
// 401（登录没了、过期了）也不算不收：原声留在这台设备上，重新登录同一个人后照常补传，不标成「网站没收」（2026-12-17）。
const BUSY_CODES = new Set(['SEGMENT_BUSY', 'AUDIO_INCOMPLETE', 'AUDIO_CACHE_FULL']);
function passing(error) {
  if (isRequestAbort(error)) return false;
  return unreachable(error) || [401, 408, 425, 429].includes(error?.status) || BUSY_CODES.has(error?.code) || !(error?.status >= 400);
}
async function transcribeBlob(blob, durationMs, owner) {
  // 刚打开、身份还没核实完时没有登录凭据，先等核实。
  if (!Object.keys(authHeaders()).length) await runtime.booting;
  const headers = await recordingHeaders(owner);
  const payload = await recordingCall('/api/v1/speech/transcribe', {
    method: 'POST', credentials: 'same-origin',
    headers: { Accept: 'application/json', 'Content-Type': contentTypeOf(blob), 'X-Audio-Duration-Ms': String(Math.max(1, durationMs)), ...headers },
    body: blob,
  }, '语音识别失败');
  const text = payload?.data?.text ?? payload?.text;
  if (typeof text !== 'string') throw new Error('语音识别结果无法读取');
  return text.trim();
}
async function uploadSegment(id, seq, blob, startMs, durationMs, level, noSpeech, mode, owner, direct = false) {
  // 每次发音频前都看一眼：换了账号，或等答复时本人已经删掉，就不发。
  const checkSend = () => {
    if (!voiceCanSend(owner)) throw Object.assign(new Error('账号已切换'), {name: 'AbortError'});
    if (droppedVoices.has(id)) throw new DOMException('录音已删掉', 'AbortError');
  };
  const activity = mode === 'diary' && durationMs <= 55000 ? await recordingActivity(blob).catch(() => null) : null;
  if (activity) {
    level = Math.max(level || 0, activity.peak);
    durationMs = Math.max(durationMs, activity.endMs); // 声音比记的时长还长，按声音算；不然网站不收，这一段永远补不上去
  }
  else if (level === null) level = await recordingLevel(blob).catch(() => undefined);
  const url = '/api/v1/recordings/' + id + '/segments/' + seq;
  const staged = blob.size > RECORDING_PART_BYTES;
  if (staged) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
    const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    const headers = { 'Content-Type': contentTypeOf(blob), 'X-Audio-Sha256': hash, 'X-Audio-Bytes': String(blob.size),
      'X-Segment-Start-Ms': String(startMs), 'X-Segment-Duration-Ms': String(durationMs) };
    for (let at = 0; at < blob.size; at += RECORDING_PART_BYTES) {
      Object.assign(headers, await recordingHeaders(owner));
      checkSend();
      await recordingCall(url + '/parts/' + at / RECORDING_PART_BYTES,
        { method: 'PUT', credentials: 'same-origin', headers, body: blob.slice(at, at + RECORDING_PART_BYTES) }, '原声没传上去');
      transferPart(id, Math.min(blob.size, at + RECORDING_PART_BYTES)); // 导入进度：这一块网站确认收下了
    }
  }
  const verified = await recordingHeaders(owner);
  checkSend();
  const payload = await recordingCall(url, {
    method: 'PUT', credentials: 'same-origin',
    headers: {
      Accept: 'application/json', 'Content-Type': contentTypeOf(blob),
      'X-Recording-Continues': '1',
      ...(direct ? { 'X-Note-Direct': '1' } : {}), // 录完再选的随手记：转得正常就直接进碎碎念
      ...(staged ? { 'X-Audio-Staged': '1' } : {}),
      ...(noSpeech ? { 'X-Segment-Speech-Result': 'empty' } : {}),
      ...(activity ? { 'X-Segment-Voiced-Ms': String(activity.voicedMs), 'X-Segment-Voice-End-Ms': String(activity.endMs) } : {}),
      ...(level !== undefined ? { 'X-Segment-Max-Rms': String(level) } : {}),
      'X-Segment-Start-Ms': String(Math.max(0, Math.round(startMs))),
      'X-Segment-Duration-Ms': String(Math.max(1, Math.round(durationMs))),
      ...verified,
    },
    body: blob,
  }, '原声没传上去');
  if (!payload?.data?.status) throw new Error('服务器未确认收到音频，已保留原声');
  return payload.data;
}
async function uploadOrKeep(session, seq, blob, startMs, durationMs, level, noSpeech) {
  if (!session.id) throw new Error('录音还没建档');
  const row = () => sliceRow(session, seq, blob, startMs, durationMs, level, noSpeech);
  await session.keeping;
  // 先存后传。存不下也照样试着传，真没传成再存一次，还存不下就把原因报出来。
  let stored = null;
  const storing = outboxPut(row()).then(() => { stored = row(); }, () => {});
  (session.stores || (session.stores = [])).push(storing);
  await storing;
  if (!stored) session.missingPart = true;
  if (session.mode === 'pick') { // 还没选种类：只存手机，选好了再交给网站
    // 存不进去：这一整段留在内存里，空间腾出来再存，或者选好种类后直接传。面板上说「手机空间不够，先别关」。
    if (!stored) { session.unsaved.set(seq, row()); session.storeFull = true; }
    return null;
  }
  try {
    if (limitLeft()) throw Object.assign(new Error('网站让等一会儿再传'), { status: 429, retryAfterMs: limitLeft() });
    if (!await registerTake(session)) throw session.refused || Object.assign(new Error('暂时无法连接网站'), { code: 'NETWORK_UNAVAILABLE' });
    const saved = await uploadSegment(session.id, seq, blob, startMs, durationMs, level, noSpeech, session.mode, session.owner);
    await outboxDelete(session.id + ':' + seq);
    return saved;
  } catch (error) {
    if (!droppedVoices.has(session.id) && stored?.localOnly !== Boolean(session.unregistered)) await outboxPut(row());
    // 第一次就说正忙：记下这一段，补传时先只问这一条，不马上再发一遍原声。
    if (error?.code === 'SEGMENT_BUSY') busySince.set(session.id + ':' + seq, Date.now());
    if (error?.code !== 'AUDIO_CACHE_FULL') throw savedOffline(error);
    toast(error.message, true);
  }
}
// 大按钮刚录好的原声，本机先留一份，编号就是那条碎碎念的编号，怎么补传都不会另写一条。
// 这里只记还在转文字的，先不补传。页面被关掉后，下次打开再补。
const heldVoices = new Map();
// 本人在这一页删掉的。页面里还拿着的那份音频也不能再传。
const droppedVoices = new Set();
const heldTitle = text => clip(text || '随手记', 40);
// 按住说话（2026-12-20 三端共用约定）：只要文字。这一次的原声只是临时的，文字确认存进碎碎念后就清掉，不再归档进录音库；
// 没转成字的只在这台设备上暂存，联网后重试（转字、存碎碎念、清掉），也可以在录音库里点「重试」。
// 只管带 textOnly 的新行：升级前留下的待传（没有这个标记）照旧按原来的路归档，一条不动。
const VOICE_TEXT_ONLY = true;
// owner：开口时的身份（说话按钮带着）。登录在说话中途没了，也按那时的身份存，别人登录后不会拿去传。
async function holdVoice(input) {
  const {id = crypto.randomUUID(),blob,startedAt,durationMs,owner,snapshot} = input;
  if (!blob?.size) return '';
  const row = { id: id + ':1', recordingId: id, seq: 1, blob, startMs: 0, durationMs, mode: 'note', title: heldTitle(),
    startedAt, owner, localOnly: true, ...(snapshot ? {snapshot:true} : {}), ...(VOICE_TEXT_ONLY ? { textOnly: true } : {}) };
  heldVoices.set(id, row);
  lockTake(id); // 还会变长，别的标签页先别传
  try { await outboxPut(row); heldRows.delete(row.id); }
  catch {
    // 不删上一次成功的快照。整段留在当前页，待空间恢复后用同一个编号覆盖快照。
    input.memoryOnly = true;
    heldRows.set(row.id,row);
    paintHeldNotice();
  }
  return id;
}
function dropHeld(id) {
  heldVoices.delete(id);
  unlockTake(id);
}
/** 有文字了：等那条碎碎念存好再归档。这一步没写进去也不动原来那份。 */
async function linkVoice(id, text) {
  const row = heldVoices.get(id);
  if (!row) return;
  await putOrHold({ ...row, text, title: heldTitle(text), noteId: id, waiting: true });
  dropHeld(id);
  paintHeldNotice();
}
/** patch 为空表示不要这份原声了，否则放行补传。 */
async function releaseVoice(id, patch) {
  const row = heldVoices.get(id);
  if (!patch) {
    droppedVoices.add(id);
    heldRows.delete(id + ':1');
    await outboxDelete(id + ':1').catch(() => {});
  } else if (row && (patch.noSpeech || patch.labels || heldRows.has(row.id))) await putOrHold({ ...row, ...patch });
  paintHeldNotice();
  dropHeld(id);
  if (patch && state.recordingLibrary) void refresh(false);
}
/** 有字的原声只在那条碎碎念按原文存好后才归档。删了或改过字就作废；还没发出去（404）或没问到就接着留着。 */
async function heldNoteSaved(row) {
  await recordingHeaders(row.owner);
  const note = await apiNetwork('/note-entries/' + row.noteId, { headers: { 'X-Note-Labels-Version': '3' } });
  if (!voiceCanSend(row.owner)) return false;
  if (note?.id !== row.noteId) throw new Error('碎碎念没读出来');
  if (!note.deleted && note.text === row.text && (!row.textOnly || note.version >= 1)) return true;
  if (row.textOnly && !(note.version >= 1)) return false;
  await outboxDelete(row.id,row);
  return false;
}
async function archiveHeld({ id: heldId, blob, startedAt, durationMs, text, noteId, owner } = {}) {
  if (VOICE_TEXT_ONLY) {
    if (!heldId || heldId !== noteId || !text) return;
    // 文字已经确认存进碎碎念：这一次的临时原声清掉。清不掉也不要紧，补传那条路核对到碎碎念存好后会再清。
    heldRows.delete(heldId + ':1');
    paintHeldNotice();
    await outboxDelete(heldId + ':1').catch(() => {});
    dropHeld(heldId);
    return;
  }
  if (!owner || !state.recordingLibrary || !blob || !text || !noteId || droppedVoices.has(heldId)) { dropHeld(heldId); return; }
  const id = heldId || crypto.randomUUID();
  const body = {
    id, mode: 'note', source: sourceNow(), started_at: startedAt || Date.now(),
    duration_ms: durationMs || 0, title: clip(text, 40), transcript: text, note_entry_id: noteId,
  };
  try {
    await recordingPost(owner, '/recordings', {body});
    await uploadSegment(id, 1, blob, 0, body.duration_ms || 1, undefined, undefined, 'note', owner);
    await outboxDelete(id + ':1');
  } catch (error) {
    try {
      if (droppedVoices.has(id)) return;
      await outboxPut({
        id: id + ':1', recordingId: id, seq: 1, blob, startMs: 0, durationMs: body.duration_ms || 1,
        mode: 'note', title: body.title, startedAt: body.started_at, text, noteId, owner, localOnly: true,
      });
      if (owner === voiceOwner()) {
        const full = error?.code === 'AUDIO_CACHE_FULL';
        toast(full ? error.message : '原声待补传，请稍后在录音里查看。', full);
      }
    } catch {
      if (owner === voiceOwner()) toast('原声没能归档，请检查本机存储空间。', true);
    }
  }
  dropHeld(id);
  if (owner === voiceOwner()) void refresh(false);
}

// 211 旧标签会自动给不认识的待归类分段定种类，还会归档短语音。新数据一律另存，绝不升级或迁移旧库。
// 旧行在原库更新和确认。Symbol 随展开保留，IndexedDB 结构化克隆时不会写进数据。
const legacyQueue = Symbol('211');
// 211 对有一行无法核对归属的录音会整条跳过。只改原库收尾标记，将原归属和阶段一起写入保护信息。
// 原声原位保留，不升级库，不跨库复制。只有新版在读出时还原归属，仍须通过整组账号核对。
const legacyGuard = Symbol('protected in 211'), unsafeLegacy = new Map();
const legacyWarning = '旧录音尚未安全隔离，关掉此页可能被旧版自动上传。请保持此页打开，先关闭旧版，再腾出空间重试。';
// 账号总是 JSON 数组的序列化文本。空间紧张时改用一个字符隔离，省去收尾行冗余的 localOnly:false。
// 该状态仅阻止旧版接管，不代表已核实完整性或完成归类。下次仍要拿锁并写入完整标记。
const compactOwner = row => row?.finish && typeof row.owner === 'string' && row.owner.startsWith('![') ? row.owner.slice(1) : '';
function readLegacyRows(rows) {
  const guards = new Map(rows.filter(row => row.finish && row.id === row.recordingId + ':finish' && row.guard212 && !row.owner)
    .map(row => [row.recordingId,row.guard212]));
  return rows.map(raw => {
    const row = {...raw,[legacyQueue]:true}, guard = guards.get(row.recordingId);
    if (compactOwner(raw)) row.owner = compactOwner(raw);
    if (!guard) return row;
    row[legacyGuard] = guard;
    if (row.finish) row.owner = guard.owner;
    else if (row.pick && KIND_CHOICES.includes(guard.stage)) {
      delete row.pick;
      delete row.refused;
      row.mode = guard.stage;
      row.localOnly = true;
    } else if (row.pick) row.pick = ['rec','ask','hold'].includes(guard.stage) ? guard.stage : 'incomplete';
    return row;
  });
}
function legacySizes(rows) {
  const sorted = rows.slice().sort((a,b) => a.seq - b.seq);
  if (!sorted.length || !sorted.every((row,i) => row.seq === i+1 && row.id === row.recordingId + ':' + row.seq &&
    row.blob?.size && ['rec','ask','hold'].includes(row.pick))) return '';
  return sorted.map(row => row.blob.size).join(',');
}
// 先拿录音锁，再在同一读写事务内检查每段和旧保护标记。只需写一个小标记，即使断电也不会改到一半。
async function protectLegacy(id, stage, expected, compact = false) {
  if (!takeLocks.has(id)) throw new Error(legacyWarning);
  const owner = voiceOwner(), db = await outbox(true);
  try {
    await new Promise((resolve,reject) => {
      const tx = db.transaction('pending','readwrite'), store = tx.objectStore('pending');
      const get = store.getAll(globalThis.IDBKeyRange?.bound(id + ':',id + ':\uffff'));
      let valid = false, protectedNow = false;
      get.onsuccess = () => {
        const mine = get.result.filter(row => row.recordingId === id);
        const finish = mine.find(row => row.id === id + ':finish'), guard = finish?.guard212;
        if (!voiceCanSend(owner) || mine.some(row => row.drop || (row === finish
          ? !row.finish || (guard ? guard.owner !== owner || row.owner : (compactOwner(row) || row.owner) !== owner)
          : row.finish || row.owner !== owner || !row.pick))) return;
        if (guard && KIND_CHOICES.includes(guard.stage)) return;
        const parts = mine.filter(row => !row.finish);
        if (!parts.length) return;
        if (compact && !guard) {
          if (!compactOwner(finish)) {
            const minimal = {...finish,id:id + ':finish',recordingId:id,finish:true,owner:'!' + owner};
            if (minimal.localOnly === false) delete minimal.localOnly;
            store.put(minimal);
          }
          valid = true;
          return;
        }
        const sizes = legacySizes(parts);
        valid = Boolean(sizes && sizes === legacySizes(expected) && (!guard || sizes === guard.sizes));
        const next = { ...finish, id:id + ':finish', recordingId:id, finish:true, localOnly:false,
          guard212:{owner,stage:valid ? stage : 'incomplete',sizes:guard?.sizes ?? sizes} };
        delete next.owner;
        store.put(next);
        protectedNow = true;
      };
      tx.oncomplete = () => valid ? resolve() : reject(Object.assign(new Error('旧录音分段无法核对，已保留原声，未归类。'),{protectedNow}));
      tx.onabort = tx.onerror = () => reject(new Error(legacyWarning));
    });
  } finally { db.close(); }
}
async function recoverLegacy(id, parts) {
  const asking = parts.some(row => row.pick === 'rec');
  const stage = asking ? (pickCanAsk() ? 'ask' : 'rec') : 'hold';
  try {
    await protectLegacy(id,stage,parts);
    unsafeLegacy.delete(id);
  } catch (error) {
    // 保护标记存不下时不能向用户承诺待归类，也不能主动交还给旧页。
    if (error.protectedNow || parts.every(row => row[legacyGuard])) {
      unsafeLegacy.delete(id);
      toast(error.protectedNow ? error.message : '原声已隔离，未能更新状态，请腾出空间后重试。',true);
      return false;
    }
    try {
      await protectLegacy(id,stage,parts,true);
      unsafeLegacy.delete(id);
      toast('已阻止旧版接管，未能保存归类状态，请腾出空间后重试。',true);
      return false;
    } catch { /* 本机连最小标记也写不下，保留当前页的锁和常驻提醒。 */ }
    unsafeLegacy.set(id,parts[0].owner);
    toast(legacyWarning,true);
    return true;
  } finally { paintHeldNotice(); }
  if (stage !== 'ask') return false;
  const durationMs = parts.reduce((sum,row) => sum + (row.durationMs || 0),0);
  return askKind({id,[legacyQueue]:true,owner:parts[0].owner,durationMs,segments:parts.length,recovered:true});
}
async function retryLegacyProtection() {
  for (const [id,owner] of unsafeLegacy) {
    if (!voiceCanSend(owner)) continue;
    const parts = await pickRows(id).catch(() => []);
    if (parts.length && parts.every(row => row.pick && row[legacyQueue]) && !await recoverLegacy(id,parts)) unlockTake(id);
  }
}
function outbox(legacy = false) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(legacy ? 'haoduoyu-recording-outbox' : 'haoduoyu-recording-outbox-212', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('pending', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function outboxPut(row) {
  const db = await outbox(row[legacyQueue]);
  try {
    await new Promise((resolve,reject) => {
      const tx = db.transaction('pending', 'readwrite');
      const saved = {...row};
      if (row.finish && row.guard212 && row[legacyQueue]) delete saved.owner;
      tx.objectStore('pending').put(saved);
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
/** 几行一次存进去：要么全在，要么一行都没有。 */
async function outboxPutAll(rows) {
  const db = await outbox();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('pending', 'readwrite'), store = tx.objectStore('pending');
      for (const row of rows) store.put(row);
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
async function outboxDelete(id, source) {
  const db = await outbox(source?.[legacyQueue]);
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('pending', 'readwrite');
      tx.objectStore('pending').delete(id);
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('没删掉'));
    });
  } finally { db.close(); }
}
/** 手机里存的（只看本人的），连「待删」标记一起。 */
async function outboxRows() {
  return outboxMine(await loginOutboxRows());
}
function outboxMine(rows) {
  // 整条录音必须属于同一人、同一个库。碰到冲突保留原件，不拼段、不上传。
  const current = new Set(rows.filter(row => !row[legacyQueue]).map(row => row.recordingId));
  const blocked = new Set(rows.filter(row => !voiceCanSend(row.owner) || row[legacyQueue] && current.has(row.recordingId)).map(row => row.recordingId));
  return rows.filter(row => !blocked.has(row.recordingId));
}
/** 补传、找回、列表用的：记了「待删」的那条整条不算，只等着再删，不会交给网站。 */
async function outboxAll() {
  return outboxKept(await outboxRows());
}
function outboxKept(rows) {
  const dropping = new Set(rows.filter(row => row.drop).map(row => row.recordingId));
  return dropping.size ? rows.filter(row => !dropping.has(row.recordingId)) : rows;
}
/** 可以补传的：还在录的、还在等转文字的先不算。 */
async function outboxReady() {
  const rows = await outboxAll(), locks = rows.length ? await takesElsewhere() : new Set();
  return rows.filter(row => !heldVoices.has(row.recordingId) && !liveTakes.has(row.recordingId) && !locks.has(takeLock(row.recordingId)));
}
async function rememberFinish(recordingId, owner) {
  await outboxPut({ id: recordingId + ':finish', recordingId, finish: true, localOnly: false, ...(owner ? {owner} : {}) });
}
async function hasPendingSegment(recordingId) {
  const rows = await outboxAll().catch(() => []);
  return rows.some(row => row.recordingId === recordingId && !row.finish);
}
// 「待删」标记（2026-12-17）：确认不要以后、真删之前先记一笔。删到一半出错、页面被关掉，补传看见它只会再删，不会交出去。
const dropMark = recordingId => recordingId + ':drop';
async function markDrop(recordingId, owner,source) {
  await outboxPut({ [legacyQueue]:source?.[legacyQueue], id: dropMark(recordingId), recordingId, drop: true, ...(owner ? { owner } : {}) });
}
/** 整条一次删（2026-12-17 起）：几段、收尾标记、「待删」标记在同一个事务里删，要么全删，要么一行不动。
 *  picks（还没选种类的那种）：删之前在同一个事务里再看一眼，有段已经定了种类（别的页面在交），
 *  或 expect 时一段也没有了（别的页面交完了），就不删，只撤掉「待删」标记，返回 taken。 */
async function outboxDeleteRecording(recordingId, { picks = false, expect = false } = {},source) {
  const db = await outbox(source?.[legacyQueue]);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('pending', 'readwrite'), store = tx.objectStore('pending');
      let result = 'gone';
      const request = store.getAll();
      request.onsuccess = () => {
        const mine = (request.result || []).filter(row => row.recordingId === recordingId);
        const parts = mine.filter(row => !row.finish && !row.drop);
        if (picks && (parts.some(row => !row.pick) || expect && !parts.length)) result = 'taken';
        for (const row of mine) if (result === 'gone' || row.drop) store.delete(row.id);
      };
      request.onerror = () => reject(request.error);
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('没删掉'));
    });
  } finally { db.close(); }
}
/** 记了「待删」、上次没删成的：每次补传前再删一次。先拿这一条的锁：这一页、别的页面还开着它，或浏览器没有锁，就留到下次。 */
async function retryDrops() {
  const marks = (await outboxRows().catch(() => [])).filter(row => row.drop);
  for (const mark of marks) {
    const id = mark.recordingId;
    if (choice?.id === id || settling.has(id) || !await claimTake(id)) continue;
    try { await outboxDeleteRecording(id, { picks: true },mark); } catch { /* 下次再删 */ }
    finally { unlockTake(id); }
  }
}
// —— 点一下就录、还没选种类的（pick）。手机里每段都带着 pick：录着是 rec，录完在等选是 ask，说了先不选是 hold（待归类）。
// 正在选的、正在改的先不补传；页面被关掉、手机没电过的，下次打开时：录到一半的（rec）再问一次；
// 问着的时候页面没了的（ask）放进待归类；待归类的（hold）一直留在这台设备上，等本人在录音库里选，不按默认交（2026-12-20）。
const settling = new Set();
async function pickRows(recordingId) {
  return (await outboxAll()).filter(row => row.recordingId === recordingId && !row.finish);
}
async function setStage(recordingId, stage, source) {
  const rows = await pickRows(recordingId);
  if (source?.[legacyQueue] || rows[0]?.[legacyQueue]) return protectLegacy(recordingId,stage,rows);
  for (const row of rows) if (row.pick) await outboxPut({ ...row, pick: stage });
}
const pickDefault = rows => rows.length === 1 && (rows[0].durationMs || 0) <= LIMITS.note ? 'note' : 'diary';
/** 定了种类：每段改成这一种。随手记只有一段：55 秒以内先在这台设备上转字（快，转好的直接进碎碎念）。
 *  memory：手机存不进去、还留在内存里的段（同一段以内存里那份为准，它更完整）。改好的写回手机；还写不进去就留在内存里直接传。 */
async function setPick(recordingId, mode, labels = [], memory = [], onKept = () => {}) {
  const byId = new Map((await pickRows(recordingId).catch(() => [])).map(row => [row.id, row]));
  for (const row of memory) byId.set(row.id, row);
  const rows = [...byId.values()].sort((a, b) => a.seq - b.seq);
  if (!rows.length) return ''; // 手机里、内存里都没有这一条的原声了（2026-12-17）：不写收尾，也不说存好了
  if (rows[0][legacyQueue] && rows.every(row => row.pick)) {
    if (!KIND_CHOICES.includes(mode) || unsafeLegacy.has(recordingId)) return '';
    await protectLegacy(recordingId,mode,rows);
    onKept(mode);
    return mode;
  }
  if (mode === 'note' && pickDefault(rows) !== 'note') mode = 'diary';
  // 先存：完整原声按选好的种类写回手机（写不进就留在内存待传队列里），再去等转字。等字的时候关掉页面也不丢。
  const kept = [];
  for (const row of rows) {
    // 退回旧版时旧页面不认识 pick，会去登记、被网站拒收（refused）；这里定了种类，重新交一次。
    const { pick, refused, ...rest } = row;
    if (!pick) continue;
    const next = mode === 'note' ? { ...rest, mode, title: '随手记', text: '', noSpeech: false, direct: true, ...(labels.length ? { labels } : {}) }
      : { ...rest, mode };
    kept.push(next);
    await putOrHold(next);
  }
  const finish = { [legacyQueue]:rows[0]?.[legacyQueue], id: recordingId + ':finish', recordingId,
    finish: true, localOnly: false, ...(rows[0]?.owner ? { owner: rows[0].owner } : {}) };
  if (mode === 'note') { heldRows.delete(finish.id); await outboxDelete(finish.id,finish).catch(() => {}); } // 随手记不用收尾
  else await putOrHold(finish);
  paintHeldNotice();
  onKept(mode);
  if (mode === 'note' && kept[0]) await fillNoteText(kept[0]);
  return mode;
}
/** 随手记存好以后再转字：55 秒以内、有声音的先在这台设备上转（快，转好的直接进碎碎念），转好了改写那一行。
 *  音量没量到的先复测；量出来是静音、或还是量不出来，都不在这里转，交给网站判断（拿不准的会等本人确认）。 */
async function fillNoteText(row) {
  let level = row.level, text = '', noSpeech = false;
  if (level === null || level === undefined) level = await recordingLevel(row.blob).catch(() => undefined);
  if (typeof level === 'number' && level < SILENCE_RMS) noSpeech = true;
  else if (typeof level === 'number' && (row.durationMs || 0) <= 55000) {
    try { text = await inTime(REGISTER_MS, () => transcribeBlob(row.blob, row.durationMs || 1, row.owner)); noSpeech = text === ''; }
    catch { /* 转不了就交给网站转 */ }
  }
  if (level === row.level && !text && !noSpeech) return;
  await putOrHold({ ...row, level, title: clip(text || '随手记', 40), text, noSpeech });
  paintHeldNotice();
}
// 手机存不进去、选好种类以后的段（和收尾标记）：留在内存里，补传时直接传；手机又能存了就存回去。
// 还有这种的时候关页面会先问一句；真关掉了只能丢这一部分，前面存进手机的照样补传。
const heldRows = new Map();
const SPACE_HELD = '手机空间不够：这条正在直接上传，传完之前先别关这个页面。';
const heldFor = recordingId => [...heldRows.values()].some(row => row.recordingId === recordingId);
async function putOrHold(row) {
  try { await outboxPut(row); heldRows.delete(row.id); } catch { heldRows.set(row.id, row); }
}
async function storeHeld() {
  for (const row of [...heldRows.values()]) {
    if (heldVoices.has(row.recordingId)) continue;
    try { await outboxPut(row); heldRows.delete(row.id); } catch { break; }
  }
  paintHeldNotice();
}
// 选好种类到存好之间（keepingPicks）、还有声音只在内存里（heldRows）：关页面先问一句，屏幕上一直挂着「先别关」。
const keepingPicks = new Set();
const mustStay = () => Boolean(importBusy() || unsafeLegacy.size || heldRows.size || keepingPicks.size || rec?.unsaved?.size || choice?.unsaved?.size);
function paintHeldNotice() {
  try {
    let bar = document.getElementById('rl-held-notice');
    const risk = [...unsafeLegacy.values()].includes(voiceOwner());
    if (!heldRows.size && !risk) { bar?.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'rl-held-notice'; bar.className = 'rl-held-notice'; bar.setAttribute('role', 'alert');
      document.body.append(bar);
    }
    bar.textContent = risk ? legacyWarning : '本机空间不足，原声还没完整存好。请保持页面打开，腾出空间后再重试。';
  } catch { /* 没有页面（测试、后台）就不画 */ }
}
/** 补传时碰上还没选种类的：录到一半被收掉的，问一次；问着的时候页面没了的，放进待归类；待归类的不碰；
 *  点过「完成」、改到一半页面没了的，按已经定的那种补齐。一条出错（比如手机存满）不耽误别的，锁也放开。 */
async function resolvePicks(rows) {
  const waiting = new Map();
  for (const row of rows) if (row.pick && !row.finish && choice?.id !== row.recordingId && !settling.has(row.recordingId) && !heldFor(row.recordingId))
    waiting.set(row.recordingId, [...(waiting.get(row.recordingId) || []), row]);
  for (const [id, mine] of waiting) {
    if (mine.every(row => row.pick === 'incomplete')) continue;
    if (mine.every(row => row.pick === 'hold' && (!row[legacyQueue] || row[legacyGuard])) &&
      !rows.some(row => row.recordingId === id && !row.pick && !row.finish)) continue; // 待归类：等本人在录音库里选
    if (mine.some(row => row.pick === 'rec') && !pickCanAsk() && (!mine[0][legacyQueue] || mine[0][legacyGuard])) continue; // 已经有一块面板开着：等它收起再问
    // 先拿这一条的锁（2026-12-17）：别的页面正在问、正在交的不碰；浏览器没有锁也不碰，留到下次打开。
    if (!await claimTake(id)) {
      if (mine[0][legacyQueue] && !mine[0][legacyGuard]) toast('旧录音正在别处处理或无法加锁，请关闭旧版后重试。',true);
      continue;
    }
    let asking = false;
    try { asking = await resolveOnePick(id); } catch { /* 这一条下次再来，别的照常 */ }
    finally { if (!asking) unlockTake(id); } // 只有问的面板开着时，锁交给面板：交完、删完才放
  }
}
const pickCanAsk = () => !choice && typeof document !== 'undefined' && document.body;
/** 拿着锁，再读一次手机里最新的：已经交走、删掉的不碰；该问的开面板问（返回真）；其余按定好的或默认的种类交。 */
async function resolveOnePick(id) {
  const fresh = await pickRows(id);
  if (!fresh.some(row => row.pick) || choice?.id === id || settling.has(id)) return false;
  const chosen = fresh.find(row => !row.pick);
  if (!chosen && fresh[0][legacyQueue]) return recoverLegacy(id,fresh);
  if (!chosen && fresh.some(row => row.pick === 'rec')) {
    if (!pickCanAsk()) return false;
    await setStage(id, 'ask');
    const durationMs = fresh.reduce((sum, row) => sum + (row.durationMs || 0), 0);
    return askKind({ id, [legacyQueue]:fresh[0][legacyQueue], owner: fresh[0].owner, durationMs, segments: fresh.length, recovered: true });
  }
  if (!chosen) {
    // 问着的时候页面没了（ask），或已经是待归类（hold）：都留在这台设备上等本人选，不按默认交。
    if (fresh.some(row => row.pick !== 'hold')) await setStage(id, 'hold');
    return false;
  }
  // 有段已经定了种类：上次点了「完成」，改到一半页面没了。剩下几段按同一种补齐，不然传一半，剩下的会被当成别的种类拒收。
  settling.add(id);
  try {
    const mode = await setPick(id, chosen.mode, chosen.labels || []);
    if (mode) toast(KIND_SAVED[mode]);
  } finally { settling.delete(id); }
  return false;
}
// 选好种类以后往网站传的进度，画在录音页的卡片上：第几段 / 共几段。
const uploadProgress = new Map();
function progressLabel(id) {
  const step = uploadProgress.get(id);
  return step ? (step.total > 1 ? `正在上传 ${step.done}/${step.total} 段` : '正在上传') : '';
}
function showProgress(id) {
  try {
    for (const day of ui.days) for (const item of day.items) if (item.id === id) {
      item.status_label = progressLabel(id) || item.status_label;
      item.uploadPct = uploadProgress.has(id) ? Math.round(100 * uploadProgress.get(id).done / uploadProgress.get(id).total) : null;
    }
    if (libraryRoot() && !libraryRoot().hidden) paintList();
  } catch { /* 画进度出了错也不能挡住上传 */ }
}
/** 拿整份待传队列和导入进度核对一遍。三样都成立才核对：读之前这个人网站核实过（before）、整份队列读出来了（raw 没滤过）、
 *  读完还是同一个人而且仍然核实着。身份没核实时本人的段会被 outboxMine 滤掉，那种空名单不能当成「都传完了」。 */
function tellTransfers(before, raw) {
  const owner = voiceOwner();
  if (!before || before !== owner || !voiceCanSend(owner)) return false;
  const saved = new Set(raw.map(row => row.id));
  return transferOutbox(owner, [...raw, ...[...heldRows.values()].filter(row => !saved.has(row.id))]); // 只在内存里的段也算没传完
}
async function localCards() {
  // 读成功了才告诉进度窗口：没读出来不能当成「都传完了」。
  const sure = voiceCanSend(voiceOwner()) ? voiceOwner() : '';
  const stored = await loginOutboxRows().then(raw => { tellTransfers(sure, raw); return outboxKept(outboxMine(raw)); }).catch(() => []);
  const rows = [...stored.filter(row => !heldRows.has(row.id)), ...heldRows.values()];
  const byId = new Map();
  for (const row of rows) {
    if (row.owner !== voiceOwner() || row.finish || heldVoices.has(row.recordingId) || rec?.id === row.recordingId) continue;
    const known = byId.get(row.recordingId);
    if (known) { known.duration_ms += row.durationMs || 0; continue; }
    const sending = liveTakes.has(row.recordingId) || uploadProgress.has(row.recordingId);
    const unsafe = row.pick && row[legacyQueue] && (!row[legacyGuard] || row.pick === 'incomplete');
    const parked = Boolean(row.pick) && !unsafe && !sending && choice?.id !== row.recordingId && !settling.has(row.recordingId);
    const waitText = row.textOnly && !row.noteId; // 按住说话没转成字的：原声只在这台设备暂存，转好、存进碎碎念就清掉
    byId.set(row.recordingId, {
      [legacyQueue]:row[legacyQueue], id: row.recordingId,
      mode: row.pick ? 'other' : row.mode || 'note', source: sourceNow(), title: row.title || (row.pick ? '录音' : ''),
      started_at: row.startedAt || Date.now(), duration_ms: row.durationMs || 0, business_day: row.businessDay || dailyNotesToday(),
      status: sending || row.pick ? 'transcribing' : 'failed',
      status_label: row.pick === 'incomplete' ? '旧录音分段不完整，原声已保留，未归类'
        : unsafe ? '旧录音未能确认隔离，请关闭旧版、腾出空间后重试'
        : parked ? '待归类 · 原声在这台设备上'
        : row.pick ? '录好了，正在选种类' : sending ? progressLabel(row.recordingId) || '正在上传'
        : row.snapshot ? '只有中断前的部分原声，可点重试转文字'
        : heldRows.has(row.id) && row.textOnly ? '原声未完整存入本机，请腾出空间后重试'
        : row.refused ? '网站没收：' + (row.refused.message || '原因不明') + '。原声在这台设备上，可点重试'
        : row.waiting ? (row.textOnly ? '文字存好就清掉这段临时原声' : '等碎碎念存好再归档')
        : waitText ? (row.noSpeech ? '没听清，原声暂存在这台设备上' : '还没转成文字，原声暂存在这台设备上，可点重试') : '还没传上去',
      ...(parked ? { pendingKind: true } : {}),
      ...(row.imported ? { imported: true } : {}),
      preview: row.text || '', audio_store: 'none', audio_bytes: 0,
      drive_state: 'none', segment_count: 0, version: 0, localOnly: Boolean(row.localOnly), sending: sending && !row.pick,
      localPending: !row.localOnly,
    });
  }
  return [...byId.values()];
}
// 几处同时要补传时排队，后一次只会看到前一次没传完的，同一段不重复发。retry 是人点了「重试」的那一条：网站以前不收的也再试一次。
let flushing = Promise.resolve();
function flushOutbox(retry = '') {
  const run = () => sendOutbox(retry);
  flushing = flushing.then(run, run);
  return flushing;
}
// 没传成的过一会儿自己再补，不用等人来点：20 秒、40 秒……最长 5 分钟一次；网站说了要等多久（限流）就至少等那么久。
let againTimer = 0, againMs = 20000;
function flushAgain(again, waitMs = 0, soonMs = Infinity) {
  clearTimeout(againTimer);
  if (!again) { againMs = 20000; return; }
  // soonMs：有段到点就该再传（网站收回卡住的转写），不用等越拉越长的间隔。
  againTimer = setTimeout(() => { void flushOutbox().then(sent => { if (sent) void refresh(false); }); }, Math.max(waitMs, Math.min(againMs, soonMs)));
  againMs = Math.min(5 * 60 * 1000, againMs * 2);
}
/** 网站明确不收（格式不对、已删、和已存的那份不一样）：记下原因，不再自己重发，原声留在这台设备上，人点「重试」才再试。 */
async function refuseRow(row, error) {
  if (heldRows.has(row.id)) heldRows.set(row.id, { ...row, refused: { code: error?.code || '', message: error?.message || '网站没收', at: Date.now() } });
  await outboxPut({ ...row, refused: { code: error?.code || '', message: error?.message || '网站没收', at: Date.now() } }).catch(() => {});
}
// 网站说「这一段正在识别」时，原声已经在网站上了。先不再发原声，只看这一条录音的状态：
// 识别完了，或过了网站收回卡住转写的时间（10 分钟），再发这一段一次。
const BUSY_STALE_MS = 10.5 * 60 * 1000;
const busySince = new Map();
async function stillBusy(row) {
  const since = busySince.get(row.id);
  if (!since || Date.now() - since >= BUSY_STALE_MS) return false;
  try {
    // 直接问网站：网慢时普通读取会拿手机里存的那份顶上，那份说明不了网站现在转完没有。
    const item = await inTime(REGISTER_MS, signal => apiNetwork('/recordings/' + row.recordingId, { headers: authHeaders(), signal }));
    if (!Array.isArray(item?.segments)) return true; // 看不懂的答复：先不重发
    // 网站上没有这一段（比如那次「正忙」其实没收下）就照常传。
    return ['recording', 'transcribing'].includes(item.segments.find(one => one.seq === row.seq)?.status);
  } catch (error) { return passing(error); }
}
/** 按住说话留下的临时原声（textOnly）。文字已经存好的（带碎碎念编号、上面核对过）：清掉。
 *  还没有文字的：在这里重试转字，转好就存进今天的碎碎念（编号就是这次说话的编号，重试多少次都是同一条），存好才清掉原声。
 *  没听清的（noSpeech）不自己重试，等本人点「重试」或删掉。转不了、存不上的抛出去，照补传的规矩过一会儿再试。 */
async function settleTextOnly(row, retry = '') {
  if (heldRows.has(row.id)) throw new Error('请腾出本机空间再重试');
  if (row.noteId) { await outboxDelete(row.id,row); return true; }
  if ((row.noSpeech || row.snapshot) && row.recordingId !== retry) return false;
  const text = row.retryText || await inTime(REGISTER_MS, () => transcribeBlob(row.blob, row.durationMs || 1, row.owner));
  if (!voiceCanSend(row.owner) || droppedVoices.has(row.recordingId)) return false;
  if (!text) {
    await outboxPut({ ...row, noSpeech: true }).catch(() => {});
    if (row.recordingId === retry) toast('还是没听清。原声还暂存在这台设备上，不要了可以删掉。', true);
    return false;
  }
  const notes = await import('./daily-notes-controller.mjs');
  await recordingHeaders(row.owner);
  const date = row.retryDay || dailyNotesToday();
  Object.assign(row,{retryText:text,retryDay:date});
  await outboxPut(row);
  if (!voiceCanSend(row.owner) || droppedVoices.has(row.recordingId)) return false;
  try { await notes.saveRecordedNote(row.recordingId, text, date); }
  catch (error) {
    // 网站先核对相同 save_id 的原请求，才检查新增日期。网络错误必须原样重放，明确未新增才允许下次改用今天。
    if (error?.code === 'NOTES_TODAY_ONLY') delete row.retryDay;
    throw error;
  }
  await outboxDelete(row.id,row);
  if (voiceCanSend(row.owner)) await labelRecordedNote(row.recordingId, row.labels || []);
  toast('刚才那段话转好了，已存进碎碎念。', false, false, voiceSavedSignal());
  return true;
}
/** 这一轮要补传的：还没选种类的先定下来（问一次或按默认），再数每条有几段要传，好在卡片上画进度。 */
async function rowsToSend(retry) {
  if (heldRows.size) await storeHeld();
  await retryLegacyProtection();
  await retryDrops();
  let rows = await outboxReady().catch(() => []);
  if (rows.some(row => row.pick)) {
    await resolvePicks(rows).catch(() => {});
    rows = await outboxReady().catch(() => []);
  }
  // 一条里还有没定种类的段（在问、拿不到锁、定到一半）：整条先不传。传一半就会收尾，剩下的被当成别的种类拒收（2026-12-17）。
  const unpicked = new Set([
    ...rows.filter(row => !heldRows.has(row.id)),...heldRows.values()].filter(row => row.pick).map(row => row.recordingId));
  rows = [...rows.filter(row => !heldRows.has(row.id) && !unpicked.has(row.recordingId)), ...[...heldRows.values()].filter(row => !row.finish)]
    .filter(row => !unpicked.has(row.recordingId) && !settling.has(row.recordingId) && !heldVoices.has(row.recordingId)); // 正在定种类、等转字的：改写完再传
  for (const row of rows) {
    if (row.finish || row.refused && row.recordingId !== retry) continue;
    const step = uploadProgress.get(row.recordingId) || { done: 0, total: 0 };
    step.total++;
    uploadProgress.set(row.recordingId, step);
  }
  return rows;
}
async function sendOutbox(retry = '') {
  // 网站限流说了要等：等到点再来，人点了重试的那一条除外。
  if (limitLeft() && !retry) { flushAgain(true, limitLeft()); return 0; }
  const rows = await rowsToSend(retry);
  // 旧库已明确选好的保护记录也要拿锁后重读，防止两个新版页同时登记和上传。
  const locked = new Set();
  try {
    for (const id of new Set(rows.filter(row => row[legacyGuard]).map(row => row.recordingId))) {
      if (await claimTake(id)) locked.add(id);
    }
    const fresh = locked.size ? await outboxAll() : [];
    const selected = fresh.filter(row => locked.has(row.recordingId) && KIND_CHOICES.includes(row[legacyGuard]?.stage));
    return await sendRows(retry,[...rows.filter(row => !row[legacyGuard]),...selected],locked);
  } finally { for (const id of locked) unlockTake(id); }
}
/** 补传前给网站登记这一条。导入的带一句来源，网站记下来；旧网站不认识这一句也照常登记。
 *  升级前选的、还没登记的那几条，本机那份名单认得出是导入的。 */
async function registerOutboxRow(row) {
  const body = {
    id: row.recordingId, mode: row.mode || 'note', source: sourceNow(), started_at: row.startedAt,
    duration_ms: row.durationMs || 0, title: row.title || null,
  };
  if (row.text) body.transcript = row.text;
  if (row.noteId) body.note_entry_id = row.noteId;
  if (row.mode === 'diary' && row.businessDay) {
    body.business_day = row.businessDay;
    body.day_basis = 'manual';
  }
  const imported = body.mode === 'long' && Boolean(row.imported || importedBefore(row.recordingId));
  await inTime(REGISTER_MS, signal => recordingPost(row.owner, '/recordings', { body, signal,
    ...(imported ? { headers: { 'X-Recording-Origin': 'import' } } : {}) }));
  if (imported) noteImportedRecording(row.recordingId);
}
// 收过尾、网站还在排队转文字的。头一次算有进展，之后每轮只是去问一声，没变就不算：一次导入好几条时，免得列表一直重读。
const waitingFinish = new Set();
async function sendRows(retry,rows,locked) {
  let sent = 0, again = false, waitMs = 0, soonMs = Infinity;
  // 同一轮里一个编号只登记一次；登记没成的，这条后面几段这一轮就不再试。
  const registered = new Map();
  transferRound(retry);
  const missed = async (error, row) => {
    if (isRequestAbort(error) || error?.code === 'RECORDING_OWNER_CHANGED') return;
    noteLimit(error);
    if (row && error?.code === 'SEGMENT_BUSY') busySince.set(row.id, Date.now());
    if (row) transferMissed(row.recordingId, error, passing(error));
    if (passing(error)) {
      again = true; waitMs = Math.max(waitMs, error?.retryAfterMs || 0);
      if (row?.refused) { const { refused, ...rest } = row; await outboxPut(rest).catch(() => {}); } // 人点了重试、这回只是暂时没成：交回自动补传
    }
    else if (row) await refuseRow(row, error);
  };
  for (const row of rows) {
    if (row.finish || !voiceCanSend(row.owner)) continue;
    if (row.refused && row.recordingId !== retry) continue;
    const wasLocal = row.localOnly;
    try {
      // 带着碎碎念编号的都先核对那一条，存的时候没归档成功的也一样。
      if (row.noteId && !await heldNoteSaved(row) || droppedVoices.has(row.recordingId)) continue;
      if (row.textOnly) { if (await settleTextOnly(row, retry)) sent++; continue; }
      if (await stillBusy(row)) { again = true; soonMs = Math.min(soonMs, busySince.get(row.id) + BUSY_STALE_MS - Date.now()); continue; }
      if (row.localOnly && registered.has(row.recordingId) && !registered.get(row.recordingId)) continue;
      if (row.localOnly && !registered.get(row.recordingId)) {
        registered.set(row.recordingId, false);
        await registerOutboxRow(row);
        registered.set(row.recordingId, true);
      }
      row.localOnly = false;
      // 旧待传段没有测量值，补传时直接读取保存的音频。已关联碎碎念的按住录音只需归档。
      const level = row.level ?? (row.noteId ? undefined : null);
      if (uploadProgress.has(row.recordingId)) showProgress(row.recordingId);
      transferSegment(row.recordingId, row.blob?.size || 0);
      const saved = await uploadSegment(row.recordingId, row.seq, row.blob, row.startMs || 0, row.durationMs || 1, level, row.noSpeech, row.mode, row.owner,
        row.direct);
      if (heldRows.delete(row.id)) { paintHeldNotice(); await outboxDelete(row.id,row).catch(() => {}); } // 只在内存里的：手机里多半没有这一行
      else await outboxDelete(row.id,row);
      busySince.delete(row.id);
      sent++;
      transferSegmentDone(row.recordingId, row.blob?.size || 0);
      const step = uploadProgress.get(row.recordingId);
      if (step) { step.done++; showProgress(row.recordingId); }
      // 录的时候在面板里选的标签：补传上去、字进了碎碎念，这时贴上。录完再选的随手记进了碎碎念，碎碎念页马上重读。
      if (voiceCanSend(row.owner) && (row.labels?.length || row.direct && saved?.note_entry_id)) await labelRecordedNote(saved?.note_entry_id, row.labels);
    } catch (error) {
      // 登记过了、段没传成：下次不用再登记。
      if (droppedVoices.has(row.recordingId)) continue; // 等答复时本人删掉了：不再写回手机
      if (wasLocal && !row.localOnly) await outboxPut(row).catch(() => {});
      await missed(error, row); /* 下次再传 */
    }
  }
  const stored = (await outboxReady().catch(() => [])).filter(row => !row[legacyGuard]);
  if (locked.size) stored.push(...(await outboxAll()).filter(row => locked.has(row.recordingId) && KIND_CHOICES.includes(row[legacyGuard]?.stage)));
  const left = [...stored.filter(row => !heldRows.has(row.id)), ...heldRows.values()]; // 内存里还没传的段也算没传完，不拿残缺的收尾
  const pending = new Set(left.filter(row => !row.finish).map(row => row.recordingId));
  for (const row of left) {
    if (!row.finish || !voiceCanSend(row.owner) || pending.has(row.recordingId) || row.refused && row.recordingId !== retry) continue;
    try {
      const saved = await finishOnServer(row.recordingId, row.owner);
      transferSite(row.recordingId, saved);
      const known = waitingFinish.has(row.recordingId);
      if (finished(saved)) { await outboxDelete(row.id,row); heldRows.delete(row.id); paintHeldNotice(); } // 收尾标记也在内存里时，收完撤掉「先别关」
      else if (saved?.status !== 'organizing') again = true;
      waitingFinish[finished(saved) ? 'delete' : 'add'](row.recordingId);
      if (finished(saved) || !known) sent++;
    } catch (error) { await missed(error, row); /* 下次再结束 */ }
  }
  uploadProgress.clear();
  flushAgain(again, Math.max(waitMs, limitLeft()), soonMs);
  return sent;
}

/** 录完再选那块面板上的几样：换种类、贴标签、完成（关掉也算完成）。 */
function choiceAction(action, target) {
  const c = choice;
  if (!c) return false;
  // 垃圾桶（2026-12-17）：先问「不要这段？」。问着的时候下面那块面板点不到；「取消」回到选种类；「确认」才删。
  if (action === 'kind-drop') { c.dropping = true; paintChoice(); return true; }
  if (action === 'drop-yes') { if (c.dropping) void dropChoice(c); return true; }
  if (action === 'drop-no') { c.dropping = false; paintChoice(); return true; }
  if (!['kind', 'kind-done', 'kind-later'].includes(action)) return false;
  if (c.dropping) return true;
  if (action === 'kind') chooseKind(target.dataset.mode);
  else if (action === 'kind-done' && c.mode) void settleKind(c);
  else void parkChoice(c);
  return true;
}
/** 全屏录音页和待归类卡片上的几样（2026-12-20）。 */
function screenAction(action, target) {
  if (action === 'listen-local') void listenLocal(target);
  else if (action === 'captions-retry') retryCaptions();
  else if (action === 'captions-toggle') toggleCaptionText(target);
  else if (action === 'rec-rename') void nameTake();
  else if (action === 'classify') void classifyPending(target.dataset.id, target.dataset.mode);
  else return false;
  return true;
}
// 打开选文件的窗口。上一批还在读文件时先不开，说一声。
function pickImportFiles() {
  if (importBusy()) { toast('上一批还在处理，稍等一下再导入', true); return false; }
  const input = libraryRoot()?.querySelector('.rl-import-file');
  if (!input) return false;
  input.click();
  return true;
}
/** 进度窗口里点「查看录音」：回到录音库，筛到「导入」，打开这一条。 */
async function viewImported(id) {
  clearSelection();
  Object.assign(ui, { filter: 'all', source: state.me?.login ? 'import' : 'all', label: '', labelEdit: '' });
  if (ui.query || ui.deleted) { Object.assign(ui, { query: '', deleted: false, before: '', days: [], loaded: false }); delete libraryRoot()?.dataset.rlReady; }
  await openLibrary();
  const root = libraryRoot();
  if (root && root.dataset.rlReady === '1') {
    const select = root.querySelector('select.rl-source');
    if (select) { select.innerHTML = sourceOptions(); select.classList.toggle('is-on', ui.source !== 'all'); }
    paintList();
  }
  if (!findItem(id)) await refresh(false);
  // 网站没记下它是导入的（比如登记时网站还是旧版）：别让「导入」这个筛选把它藏起来。
  const found = findItem(id);
  if (found && ui.source === 'import' && recordingOrigin(found) !== 'import') {
    ui.source = 'all';
    const select = libraryRoot()?.querySelector('select.rl-source');
    if (select) { select.value = 'all'; select.classList.remove('is-on'); }
    paintList();
  }
  if (found) void openItem(id);
  else toast('这条录音不在最近 30 天的列表里，可能已经删掉了', true);
}
function recordingSettings(event) {
  if (event.isTrusted && window.__haoduoyuRecordingSettings === true) window.chrome?.webview?.postMessage('recording-settings');
}
function returnToRecordingList() {
  const audio = audioNode();
  const row = libraryRoot()?.querySelector('.rl-list-play[data-current]');
  if (!wide() && audio?.dataset?.seq && !audio.error && row && row.dataset.id === ui.detail?.id) {
    audio.pause();
    listPlayback = true;
    applyDetailChrome();
    row.focus({preventScroll:true});
  } else {
    const keep = !wide() ? ui.selected : '';
    clearSelection();
    if (keep) ui.selected = keep;
    paintList();
    if (keep) libraryRoot()?.querySelector('.rl-item.is-selected')?.scrollIntoView?.({block:'nearest'});
  }
}
function openListRow(action,id) {
  if (action === 'list-play') {
    if (ui.detail?.id === id && ui.selected === id && (canPlay(ui.detail) || ui.detail.pendingKind)) playFromList();
    else void openItem(id, undefined, true);
    return;
  }
  if (action === 'open') {
    if (listPlayback && ui.detail?.id === id && ui.selected === id) {
      listPlayback = false;
      applyDetailChrome();
    } else void openItem(id);
    return;
  }
}
const FILTER_ACTIONS = new Set([
  'filters', 'filter', 'browse-by', 'toggle-pop', 'pick-date', 'pick-source',
  'pick-tag', 'diary-earlier', 'diary-month-pick', 'history-more', 'index-more', 'clear-filters',
]);
function toggleFilterTag(tag) {
  if (!tag) ui.selectedTags = [];
  else if (tag === UNTAGGED_KEY) ui.selectedTags = ui.selectedTags.includes(UNTAGGED_KEY) ? [] : [UNTAGGED_KEY];
  else {
    const next = ui.selectedTags.filter(t => t !== UNTAGGED_KEY);
    ui.selectedTags = next.includes(tag) ? next.filter(t => t !== tag) : [...next, tag];
  }
  ui.pop = '';
  clearSelection();
  paintList();
  if (ui.indexAvailable) void loadIndexPage(false);
}
function resetLibraryFilters() {
  Object.assign(ui, {
    query: '', source: 'all', selectedDate: '', selectedTags: [], pop: '', diaryEarlier: false,
    historyQueryKey: '', indexQueryKey: '',
  });
  const input = libraryRoot()?.querySelector('.rl-search');
  if (input) input.value = '';
  clearSelection();
  void refresh(false);
}
function filterList(action, target) {
  if (action === 'filters') {
    target.setAttribute('aria-expanded', String(target.getAttribute('aria-expanded') !== 'true'));
  } else if (action === 'filter') {
    const mode = target.dataset.mode === 'diary' ? 'diary' : 'long';
    clearSelection();
    Object.assign(ui, { filter: mode, selectedDate: '', selectedTags: [], pop: '', diaryEarlier: false, indexFacets: null, indexQueryKey: '' });
    paintList();
    if (state.me?.login && !ui.deleted) {
      void loadIndexPage(false, true).then(ok => {
        if (!ok && mode === 'long' && state.historyRecordings) void loadHistoryPage(false);
      });
    }
  } else if (action === 'browse-by') {
    Object.assign(ui, { browseBy: target.dataset.by === 'tag' ? 'tag' : 'date', selectedDate: '', selectedTags: [], pop: '' });
    clearSelection();
    paintList();
    if (ui.indexAvailable) void loadIndexPage(false);
  } else if (action === 'toggle-pop') {
    const which = target.dataset.pop || '';
    ui.pop = ui.pop === which ? '' : which;
    paintList(false);
  } else if (action === 'pick-date') {
    const val = target.dataset.date || '';
    ui.pop = ui.filter === 'long' && val.length === 4 && ui.selectedDate !== val ? 'date' : '';
    ui.selectedDate = val;
    clearSelection();
    paintList();
    if (ui.indexAvailable) void loadIndexPage(false);
    else if (ui.filter === 'long' && state.historyRecordings && state.me?.login && !ui.deleted) {
      ui.historyQueryKey = '';
      void loadHistoryPage(false);
    }
  } else if (action === 'pick-source') {
    ui.source = target.dataset.source || 'all';
    ui.pop = '';
    transferPaintButton();
    clearSelection();
    paintList();
    if (ui.indexAvailable) void loadIndexPage(false);
  } else if (action === 'pick-tag') {
    toggleFilterTag(target.dataset.tag || '');
  } else if (action === 'diary-earlier') {
    ui.diaryEarlier = true;
    paintList(false);
    if (ui.indexAvailable) void loadIndexPage(false);
  } else if (action === 'diary-month-pick') {
    ui.selectedDate = target.dataset.month || ui.diaryMonth || '';
    ui.pop = '';
    clearSelection();
    paintList();
    if (ui.indexAvailable) void loadIndexPage(false);
  } else if (action === 'index-more') {
    void loadIndexPage(true);
  } else if (action === 'history-more') {
    void loadHistoryPage(true);
  } else if (action === 'clear-filters') {
    resetLibraryFilters();
  }
}
function onClick(event) {
  const target = event.target.closest?.('[data-rl-action]');
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  const action = target.dataset.rlAction;
  if (action === 'desktop-settings') return recordingSettings(event);
  const id = target.dataset.id || ui.selected;
  if (action === 'notes') {
    const day = target.dataset.day;
    if (ui.expanded.has(day)) ui.expanded.delete(day); else ui.expanded.add(day);
    paintList();
    return;
  }
  if (action === 'reload') { void refresh(false); return; }
  if (FILTER_ACTIONS.has(action)) return filterList(action, target);
  if (action === 'import') { pickImportFiles(); return; }
  if (transferAction(action, target)) return;
  if (labelAction(action, target, id)) return;
  if (action === 'nav-record') { toggleNavRecording(); return; }
  if (action === 'close-sheet' || action === 'cancel') { closeSheet(); closeDialog(); return; }
  if (choiceAction(action, target)) return;
  if (action === 'lecture-start') { if (lecture) paintLecture(); else startLecture(); return; }
  if (action === 'confirm-hint') { void openLibrary(); return; }
  if (screenAction(action, target)) return;
  if (action === 'open-library') { void openLibrary(); return; }
  if (lecture && ['pause', 'stop'].includes(action)) {
    lectureCommand(action === 'stop' ? 'finish' : lecture.paused ? 'resume' : 'pause', { id: lecture.id });
    return;
  }
  if (rec?.mode === 'pick' && ['pause','stop','discard'].includes(action) && !target.closest('.rl-full')) return;
  if (action === 'discard') { void discardRecording(); return; }
  if (action === 'pause') { void togglePause(); return; }
  if (action === 'stop') { void stopRecording(); return; }
  if (action === 'collapse') { collapseTakePanel(target); return; }
  if (action === 'list-play' || action === 'open') return openListRow(action,id);
  if (action === 'back') { returnToRecordingList(); return; }
  if (action === 'tab') { ui.tab = target.dataset.tab === 'text' ? 'text' : 'ai'; paneKey = ''; paintPane(); return; }
  if (action === 'confirm-content') {
    if (busy) return;
    busy = true;
    void api('/recordings/' + id + '/confirm', { method: 'POST' }).then(async saved => {
      if (ui.detail?.id === id) { ui.detail = saved; paneKey = ''; paintPane(); }
      toast(saved.status_label, saved.status === 'failed');
      await refresh(false);
    }).catch(error => toast(error.message, true)).finally(() => { busy = false; });
    return;
  }
  if (organizeAction(action, id)) return;
  if (action === 'retry' || action === 'reorganize') { void retryItem(id); return; }
  if (action === 'delete') { askDelete(id); return; }
  if (action === 'confirm-delete' && pendingDelete) { void removeItem(pendingDelete); return; }
  if (action === 'restore') { void restoreItem(id); return; }
  if (action === 'more') { void refresh(true); return; }
  if (action === 'deleted') {
    // 两边的内容不混着显示，等读到了再画。
    Object.assign(ui,{deleted:!ui.deleted,before:'',days:[],archive:[],loaded:false,readError:false,more:false});
    clearSelection();
    paintList();
    void refresh(false);
    return;
  }
  if (action === 'play') { togglePlay(); return; }
  if (action === 'skip') { seekBy(Number(target.dataset.delta) || 0); return; }
  if (action === 'speed') { cycleSpeed(); return; }
  if (action === 'seek') { seekBar(target, event); return; }
  if (action === 'outline') { seekTo(Number(target.dataset.offset)/1000); return; }
  if (action === 'copy') { void copyDetail(); return; }
  if (action === 'find-todos') { findTodos(); return; }
  if (action === 'local-transcribe') {
    if (!state.me?.login) return;
    const detail=target.closest('.rl-detail') ? ui.detail : null;
    const urls=canPlay(detail) && !detail.deleted_at ? detail.segments.map(seg=>audioSource(detail,seg)) : [];
    if (detail && (!urls.length||urls.some(url=>!url))) { toast('原声不完整，请先核对录音库。',true); return; }
    openLocalTranscription({title:detail?itemTitle(detail):'',urls});return;
  }
  if (action === 'download') { void downloadAudio(target); return; }
  if (action === 'rename') { void rename(id); return; }
}
function audioNode() {
  return document.getElementById('rl-audio');
}
function togglePlay() {
  const audio = audioNode();
  if (!audio || !canPlay(ui.detail)) { toast('暂无原声', true); return; }
  if (!audio.paused) { audio.pause(); return; }
  const from = audio.error && ui.detail.driveAudio ? placedMs(audio, ui.detail) : 0;
  if (audio.error) delete audio.dataset.seq;
  if (!audio.dataset.seq || audio.ended) armPlayback(audio, ui.detail, from);
  void audio.play().catch(error => {
    if (error.name !== 'AbortError' && audio.isConnected) toast('原声暂时无法播放，请稍后重试',true,true);
  });
}
function seekBy(seconds) {
  const audio = audioNode();
  if (!audio || !ui.detail) return;
  seekTo(Math.max(0, placedMs(audio, ui.detail) / 1000 + seconds), audio.paused);
}
function seekTo(seconds, paused = false) {
  const audio = audioNode();
  if (!audio || !canPlay(ui.detail) || ui.detail.unknownTiming || !Number.isFinite(seconds)) return;
  armPlayback(audio, ui.detail, seconds*1000);
  if (!paused) void audio.play().catch(() => {});
  paintPlayerTime();
}
function seekBar(target, event) {
  const audio = audioNode();
  const bar = target.closest('.rl-bar');
  const duration = ui.detail?.duration_ms || 0;
  if (!audio || !bar || !duration) return;
  const rect = bar.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  seekTo(ratio * duration / 1000, audio.paused && !!audio.dataset.seq);
}
function cycleSpeed() {
  const index = SPEEDS.indexOf(ui.speed);
  ui.speed = SPEEDS[(index + 1) % SPEEDS.length];
  const audio = audioNode();
  if (audio) { audio.defaultPlaybackRate = ui.speed; audio.playbackRate = ui.speed; }
  paintPlayerTime();
}
async function copyDetail() {
  const detail = ui.detail;
  if (!detail) return;
  const text = ui.tab === 'text' || !tabbed(detail) ? (detail.transcript || '') : (detail.markdown || detail.transcript || '');
  try { await navigator.clipboard.writeText(text); toast('已复制'); }
  catch { toast('没有复制成功', true); }
}
let downloading = false;
async function downloadAudio(button) {
  const detail = ui.detail, owner = recordingOwner();
  if (!canPlay(detail)) return toast('暂无原声',true);
  if (downloading) return toast('已有原声在下载，请稍等');
  const label = button.innerHTML;
  const index = button.dataset.part == null ? null : Number(button.dataset.part);
  downloading = button.disabled = true;
  try {
    // 改名、重试等写入回执不带摘要。只在缺少只读清单或页面打开时尚未传完时补查。
    const current = index == null && !detail.readOnly && !detail.audio_complete
      ? await resolveRecording(detail,{headers:authHeaders()}) : detail;
    if (!canPlay(current)) return toast('原声暂不可用，请重新打开录音',true);
    const {blob,filename} = await prepareAudio(current,itemTitle(current),audioSource,index,message => {
      if (owner !== recordingOwner()) throw new Error('登录状态已变化');
      button.textContent = message;
    });
    if (owner !== recordingOwner()) return;
    if (await saveAudio(blob,filename) === false) toast('已取消下载');
  } catch (error) {
    if (owner === recordingOwner()) toast(error?.message || '下载没有完成，请重试',true,true);
  } finally {
    downloading = button.disabled = false;
    button.innerHTML = label;
  }
}
async function rename(id) {
  const detail = ui.detail;
  if (!detail || detail.id !== id || detail.readOnly || id.startsWith('archive:')) return;
  const title = window.prompt('改个名字', itemTitle(detail));
  if (title == null) return;
  const owner = recordingOwner();
  const sameUser = () => owner === recordingOwner();
  const {query, deleted} = ui, version = detail.version, deletedAt = detail.deleted_at ?? null;
  const {current, options} = beginDetailRequest(id);
  renameSignal = options.signal;
  const stillHere = () => {
    if (current()) return true;
    // 离开整个页面时不会触发切标签的 clearHeader，只标记本次详情已失效。
    if (detailController?.signal === options.signal) detailController.abort();
    return false;
  };
  const unconfirmed = '没能确认改名是否成功，请刷新录音库后核对。';
  let saved, failure;
  try {
    saved = await api('/recordings/' + id, { method: 'PATCH', body: { version, title: clip(title, 40) } });
  } catch (error) {
    failure = isRequestAbort(error) ? unconfirmed : error?.message;
  }
  if (!sameUser()) return;
  const here = stillHere();
  if (saved?.id !== id || typeof saved.title !== 'string' || !Number.isSafeInteger(saved.version) || saved.version <= version) {
    if (here) renameSignal = null;
    toast(failure || unconfirmed, true);
    return;
  }
  // 改名回执属于列表。即使已返回或切条，也只替换这一行的名字和版本，不重画详情。
  const matchingRow = () => {
    if (ui.query !== query || ui.deleted !== deleted || (saved.deleted_at ?? null) !== deletedAt) return;
    // 搜索或翻页后详情可能仍在，列表没有这一行就只核对回执，不把它插回列表。
    const row = allItems().find(item => item.id === id) ?? saved;
    if (row.version <= saved.version && (row.deleted_at ?? null) === deletedAt) return row;
  };
  const row = matchingRow();
  if (!row) return;
  if (row.version < saved.version) {
    Object.assign(row, { title: saved.title, version: saved.version });
    paintList(false);
  }
  if (!here || row.title !== saved.title) return;
  const next = state.diaryPage ? await resolveRecordingAudio(saved, options, detail) : saved;
  if (!sameUser() || !stillHere() || matchingRow()?.title !== saved.title) return;
  renameSignal = null;
  displayDetail(next);
  await refresh(false, () => sameUser() && current(next) && matchingRow()?.title === saved.title);
}

export function install() {
  registerRecordingLibrary({ openSheet, navClock, taking: () => Boolean(rec || starting), archiveHeld, holdVoice, linkVoice, releaseVoice,
    flushVoices: flushOutbox, ensureTab, render, clearHeader, keepForLogin: loginKeepTake, search: searchLibrary, autoOrganize });
  watchOrganizing(paintOrganizing, organizedDone, paintServerOrganizing);
  if (installed || typeof document === 'undefined') return;
  installed = true;
  installTransfers({
    importSource: () => ui.source === 'import',
    owner: () => state.me?.login ? voiceOwner() : '', verified: owner => owner === voiceOwner() && voiceCanSend(owner),
    organizing: id => Boolean(organizeRunning(id)), metrics: applyRecordingMetrics,
    read: id => apiNetwork('/recordings/' + encodeURIComponent(id), { headers: authHeaders(), silent: true }),
    retry: id => { void flushOutbox(id).then(() => refresh(false)).catch(() => {}); },
    resume: () => { void flushOutbox().then(sent => { if (sent) void refresh(false); }).catch(() => {}); },
    view: id => { void viewImported(id); }, again: files => { void importFiles(files, { again: true }); },
    shown: () => Boolean(state.recordingLibrary && libraryRoot() && !libraryRoot().hidden && state.page === 'notes'),
  });
  if (hasLectureBridge()) {
    observePhoneCaptions();
    window.__haoduoyuLecture = receiveLecture;
    window.addEventListener('haoduoyu:lecture-reset', () => {
      closeLocalTranscription();
      clearTimeout(phoneTimer);
      if (lecture) document.getElementById('rl-rec-layer')?.remove();
      state.lectureActive = false; lecture = null; phoneRows = []; ui.days = []; ui.detail = null;
      closeSheet(); closeDialog();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) lectureCommand('snapshot'); });
    if (state.lectureScope) lectureCommand('snapshot');
  }
  guardRecordGesture();
  document.addEventListener('click', onClick);
  document.addEventListener('submit', onSubmit);
  document.addEventListener('selectionchange', watchSelection);
  onNoteSuggestRepaint(paintTodoFinder);
  window.addEventListener('online', () => { if (state.recordingLibrary) void refresh(false); });
  document.addEventListener('visibilitychange', onTakeVisibility);
  window.addEventListener('pagehide', () => { if (rec) void keepSlice(rec); });
  // 有声音只在内存里（手机存不进去）：关页面前浏览器先问一句。
  window.addEventListener('beforeunload', event => {
    if (mustStay()) { event.preventDefault(); event.returnValue = ''; }
  });
  window.addEventListener('resize', applyDetailChrome);
  const root = document.querySelector('#daily-notes');
  if (root && state.recordingLibrary) ensureTab(root);
}

// Windows 只在打开宿主录音库时读取摘要，不把播放地址、正文或本机文件传给宿主。
let desktopCache;
function catalogScope() {
  if (!state.me?.id || !state.recordingLibrary || runtime.siteLoginLeaving) throw new Error('录音库未就绪');
  return recordingOwner() + ':' + Boolean(state.diaryPage);
}
async function desktopCatalog(scope) {
  const site = new Map(), seen = new Set();
  let partial = false, failed = false, nextBefore = '';
  async function readSite() {
    let before = '';
    // 宿主首次打开最多读两页；更早的记录按需翻页加载，不做全量预取。
    do {
      if (scope !== catalogScope()) throw new Error('身份已变化');
      seen.add(before);
      const data = await api('/recordings' + (before ? '?before=' + encodeURIComponent(before) : ''),
        {headers:authHeaders(), cache:'no-store'});
      for (const day of data.days) for (const item of day.items) {
        if (!item.deleted_at && !site.has(item.id)) site.set(item.id,item);
      }
      if (!data.more) { nextBefore = ''; return; }
      before = data.before || '';
    } while (before && !seen.has(before) && seen.size < 2);
    nextBefore = before && !seen.has(before) ? before : '';
    partial = true;
  }
  const budget = {remaining:2};
  const [,archive,local] = await Promise.all([
    readSite().catch(() => { partial = failed = true; }),
    state.diaryPage ? archiveRows({},undefined,undefined,budget).catch(() => { partial = failed = true; return []; }) : [],
    localCards()
  ]);
  if (scope !== catalogScope()) throw new Error('身份已变化');
  for (const row of local) if (!site.has(row.id)) site.set(row.id,row);
  const archivePartial = Boolean(budget.partial);
  return {rows:combineRecordings([...site.values()],archive), site, archive, seen, nextBefore,
    archivePartial, partial:partial || archivePartial, failed};
}
async function desktopCatalogMore(catalog, scope, cursor) {
  const before = typeof cursor === 'string' && cursor ? cursor : catalog.nextBefore;
  if (!before || catalog.seen?.has(before)) return catalog;
  catalog.seen.add(before);
  const data = await api('/recordings?before=' + encodeURIComponent(before), {headers:authHeaders(), cache:'no-store'});
  if (scope !== catalogScope()) throw new Error('身份已变化');
  for (const day of data.days || []) for (const item of day.items || []) {
    if (!item.deleted_at && !catalog.site.has(item.id)) catalog.site.set(item.id, item);
  }
  catalog.nextBefore = data.more && data.before && !catalog.seen.has(data.before) ? data.before : '';
  catalog.rows = combineRecordings([...catalog.site.values()], catalog.archive || []);
  catalog.partial = Boolean(catalog.nextBefore) || Boolean(catalog.archivePartial);
  return catalog;
}
function formatDesktopItem(row, labelled) {
  return {
    id: row.id, source: row.source, mode: row.pendingKind ? 'pending' : row.mode, title: itemTitle(row),
    business_day: row.business_day, created_at: row.created_at ?? row.started_at, duration_ms: row.duration_ms,
    status: row.status, status_label: row.status_label || '', preview: String(row.preview || '').slice(0, 180),
    localOnly: Boolean(row.localOnly), archive_id: row.archiveId || linkedFolder(row) || '',
    origin: recordingOrigin(row), labels: labelled && row.mode === 'long' ? labelsOf(row.id) : [],
    can_label: labelled && canLabel(row),
  };
}
async function recordingIndexPaged(scope, {mode, earlier, offset}) {
  const m = mode === 'diary' ? 'diary' : 'long';
  const off = Number.isInteger(offset) && offset >= 0 ? offset : 0;
  const params = new URLSearchParams({ mode: m, limit: '25', offset: String(off) });
  if (m === 'diary' && earlier) params.set('earlier', '1');
  const data = await api('/recordings/index?' + params, { headers: authHeaders(), cache: 'no-store' });
  if (scope !== catalogScope()) throw new Error('身份已变化');
  const rows = (data?.items || []).map(r => normalizeIndexItem(r, m)).filter(Boolean);
  const next = typeof data?.next === 'number' ? data.next : null;
  if (desktopCache?.scope === scope) {
    const cat = await desktopCache.job.catch(() => null);
    if (cat?.site) {
      for (const r of rows) if (!cat.site.has(r.id)) cat.site.set(r.id, r);
      cat.rows = combineRecordings([...cat.site.values()], cat.archive || []);
    }
  }
  const owner = recordingOwner(), login = Boolean(state.me?.login);
  if (login && (!labelsReady(owner) || labelsFailed(owner))) await loadLabels(owner, authHeaders()).catch(() => {});
  if (scope !== catalogScope()) throw new Error('身份已变化');
  const labelled = login && labelsReady(owner) && !labelsFailed(owner);
  return {
    partial: next != null, next, next_before: '',
    labels: labelled ? 'ready' : login ? 'failed' : 'none',
    label_choices: labelled ? labelChoices().slice(0, 24) : [],
    import: login, transfers: login ? transferBrief() : null,
    items: rows.map(row => formatDesktopItem(row, labelled)),
  };
}
export async function recordingIndex({more = false, before = '', mode = '', earlier = false, offset = null} = {}) {
  const scope = catalogScope();
  if (mode === 'long' || mode === 'diary' || offset != null) {
    return recordingIndexPaged(scope, { mode: mode || 'long', earlier: Boolean(earlier), offset: Number(offset) || 0 });
  }
  if (desktopCache?.scope !== scope || desktopCache.until < Date.now()) {
    const entry = desktopCache = {scope,until:Infinity,job:desktopCatalog(scope)};
    entry.job.then(data => { entry.until = Date.now() + (data.failed ? 3000 : 30000); }, () => { entry.until = 0; });
  }
  let catalog = await desktopCache.job;
  if (scope !== catalogScope()) throw new Error('身份已变化');
  if ((more || before) && catalog.site) {
    catalog = await desktopCatalogMore(catalog, scope, before);
    if (desktopCache?.scope === scope) desktopCache.until = Date.now() + 30000;
  }
  const {rows, partial, nextBefore = ''} = catalog;
  const owner = recordingOwner(), login = Boolean(state.me?.login);
  if (login && (!labelsReady(owner) || labelsFailed(owner))) await loadLabels(owner, authHeaders()).catch(() => {});
  if (scope !== catalogScope()) throw new Error('身份已变化');
  const labelled = login && labelsReady(owner) && !labelsFailed(owner);
  return {
    partial, next: nextBefore ? rows.length : null, next_before: nextBefore,
    labels: labelled ? 'ready' : login ? 'failed' : 'none',
    label_choices: labelled ? labelChoices().slice(0, 24) : [],
    import: login, transfers: login ? transferBrief() : null,
    items: rows.map(row => formatDesktopItem(row, labelled)),
  };
}
/** Windows 原生录音库给一条长录音贴上（add）或撕掉（remove）一个标签。走的就是网页自己那条保存：先读最新的再改。 */
export async function recordingLabels({id, add = '', remove = ''} = {}) {
  const scope = catalogScope(), owner = recordingOwner();
  if (!state.me?.login || typeof id !== 'string' || !id) throw new Error('请先登录');
  const labels = await changeLabels(id, {add:String(add).slice(0,LABEL_MAX + 8), remove:String(remove)}, owner, authHeaders());
  if (scope !== catalogScope()) throw new Error('身份已变化');
  if (libraryRoot() && !libraryRoot().hidden) paintLabels();
  return {id,labels,choices:labelChoices().slice(0,24)};
}
/** Windows 原生录音库忽略一条长录音的小鱼标签建议。 */
export async function dismissRecordingLabelSuggestion({id, label = ''} = {}) {
  const scope = catalogScope(), owner = recordingOwner();
  if (!state.me?.login || typeof id !== 'string' || !id) throw new Error('请先登录');
  await dismissSuggestion(id, String(label || '').trim(), authHeaders(), owner);
  if (scope !== catalogScope()) throw new Error('身份已变化');
  if (libraryRoot() && !libraryRoot().hidden) paintLabels();
  return {id, label: String(label || '').trim()};
}
/** Windows 原生录音库顶栏上的进度：正在传几个、百分之几、几个要处理。只读，不碰上传。 */
export function recordingTransfers() {
  catalogScope();
  return state.me?.login ? transferBrief(true) : null;
}
/** 打开网页录音库。transfers：顺手打开导入进度窗口；pick：再打开选文件的窗口（要宿主带着「本人点的」这层许可来叫才开得了，
 *  开不了也没关系，进度窗口里的「导入录音」就在眼前）。旧客户端不带这两样，照旧只打开录音库。 */
export async function openRecordingTools({transfers = false, pick = false} = {}) {
  const scope = catalogScope();
  clearSelection();
  Object.assign(ui, {
    filter: 'long', browseBy: 'date', selectedDate: '', selectedTags: [],
    diaryMonth: '', diaryEarlier: false, pop: '', source: 'all', label: '', labelEdit: '', query: '', deleted: false,
  });
  await openLibrary();
  if (scope !== catalogScope() || !libraryRoot() || libraryRoot().hidden) throw new Error('请重新打开录音库');
  let shown = false, picker = false;
  if ((transfers || pick) && state.me?.login) {
    if (libraryRoot().dataset.rlReady !== '1') render(document.querySelector('#daily-notes'));
    shown = transferOpen();
    if (pick && !importBusy()) picker = pickImportFiles();
  }
  return {opened:true,transfers:shown,picker};
}
async function locateOpenedRecording(detail, scope) {
  if (!detail || scope !== catalogScope()) return;
  const mode = detail.mode === 'diary' ? 'diary' : 'long';
  const day = isoDayOf(detail);
  ui.filter = mode;
  ui.deleted = Boolean(detail.deleted_at);
  if (mode === 'diary' && day) {
    ui.diaryMonth = day.slice(0, 7);
    const cutoff = shiftDaysIso(dailyNotesToday(), -29);
    if (day < cutoff) {
      ui.selectedDate = day;
      ui.diaryEarlier = true;
    }
  }
  if (!ui.deleted && state.me?.login) {
    await loadIndexPage(false);
    if (scope !== catalogScope()) return;
    if (day && !visibleItems().some(item => item.id === detail.id)) {
      ui.selectedDate = day;
      if (mode === 'diary') ui.diaryEarlier = true;
      await loadIndexPage(false);
      if (scope !== catalogScope()) return;
    }
  }
  if (libraryRoot()?.classList) paintList(false);
}
// 已由碎碎念的本人接口确认过来源，只向单条录音接口要详情。
export async function openNoteRecording(id) {
  if (!state.me?.login || !state.recordingLibrary || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('请重新进入录音库');
  const scope = catalogScope();
  await openRecordingTools();
  if (scope !== catalogScope()) throw new Error('身份已变化');
  await openItem(id);
  if (ui.detail?.id === id && scope === catalogScope()) await locateOpenedRecording(ui.detail, scope);
  return {opened:ui.detail?.id === id && scope === catalogScope()};
}
export async function openRecording({id, download = false} = {}) {
  const scope = catalogScope();
  await recordingIndex();
  const row = (await desktopCache?.job)?.rows.find(item => item.id === id);
  if (!row || scope !== catalogScope()) throw new Error('请刷新录音库');
  await openRecordingTools();
  if (scope !== catalogScope()) throw new Error('身份已变化');
  await openItem(id,row);
  const opened = ui.detail?.id === id && scope === catalogScope();
  if (opened) await locateOpenedRecording(ui.detail, scope);
  if (opened && download === true) {
    const button = libraryRoot()?.querySelector('.rl-pane [data-rl-action="download"]:not([data-part])');
    if (button) void downloadAudio(button);
    else toast('暂无原声，请等上传完成后重试',true);
  }
  return {opened};
}
