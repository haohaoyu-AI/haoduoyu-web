// 全局搜索：待办、碎碎念、想法池一起搜。先翻手机里存着的，再问网站要更早的。
// 搜的字只在这次打开的内存里：不进地址、不进浏览器历史、不存进手机。
import {api, apiNetwork} from './core/api.mjs';
import {$, $$, e} from './core/dom.mjs';
import {bjtDate} from './core/format.mjs';
import {setDailyNotesRouteCategory, setDailyNotesRouteDate} from './core/daily-notes-state.mjs';
import {markSearchStep, openedFromSearch, takeSearchStep, updateRoute} from './core/router.mjs';
import {earlierNoteSources, noteSearchQuery, noteSearchResults, withoutNoteFilter} from './core/notes-search.mjs';
import {revealNoteText} from './notes-preview.mjs';
import {itemKey, markWords, mergeResults} from './core/search-match.mjs';
import {runtime, state} from './core/state.mjs';
import {touchMode, transitionRoute} from './core/touch-feedback.mjs';
import {renderShell} from './controller.mjs';
import {currentNotesView, selectNotesView, noteSearchLabels, rememberNotePosition} from './daily-notes-controller.mjs';
import {searchDiaryNext} from './diary-controller.mjs';
import {getOfflineRuntime} from './offline/runtime.mjs';
import {showIdea} from './pages/ideas.mjs';
import {searchBody, searchField, searchPanel, searchStatus} from './pages/search-results.mjs';
import {todoCompletedMode} from './pages/todo-preferences.mjs';
import {recordingLibraryHooks} from './recording-hooks.mjs';
import {closeModal, openModal} from './ui/modal.mjs';
import {toast} from './ui/toast.mjs';
import {searchSize, searchTerms, tidySearch} from '../shared/search-terms.mjs';

const TYPING_MS = 350, COMPOSING_MS = 900, PATIENT_MS = 15000, LOCAL_MS = 20000;
const HANZI = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]|[\ud840-\ud87f][\udc00-\udfff]/;
const freshHunt = () => ({q: '', terms: [], phase: 'empty', remote: new Map(), edges: {}, next: {}, open: new Set(), message: '', scroll: 0, focus: ''});
let hunt = null; // 这一次搜索，关掉面板也先留着：从结果点过去再返回时用
let huntPressed = false, huntLate = false;
const huntInput = () => $('#overlay #gs-input');
const sameHunt = search => hunt === search && search.epoch === runtime.sessionEpoch && state.me &&
  search.owner === state.me.id && search.login === state.me.login;

// ---- 开和关 ----
function huntCovered() {
  return Boolean($('#overlay')?.firstChild) ||
    $$('#rl-sheet-layer,#rl-rec-layer,#rl-dialog-layer,.review-drawer-overlay,dialog.writer-detail[open]').some(node => node.getClientRects().length);
}
function showPanel() {
  openModal('搜索', searchPanel);
  const modal = $('#overlay .modal');
  modal.classList.add('gs-modal'); modal.parentElement.classList.add('gs-backdrop');
  $('.modal-head > div', modal).insertAdjacentHTML('beforeend', searchField);
  const field = huntInput(), scroller = $('.modal-body', modal);
  scroller.addEventListener('click', event => {
    if (event.target.closest('[data-search-submit]') && hunt?.example && sameHunt(hunt)) {
      huntPressed = false;
      huntTyped();
      askNow();
      return;
    }
    const example = event.target.closest('[data-search-example]');
    if (example && hunt && sameHunt(hunt)) {
      field.value = example.textContent;
      hunt.example = true;
      paintHunt();
      field.focus({preventScroll:true});
      return;
    }
    const remove = event.target.closest('[data-note-search-remove]');
    if (!remove || !hunt?.noteQuery || !sameHunt(hunt)) return;
    const changed = withoutNoteFilter(hunt.noteQuery, remove.dataset.noteSearchRemove);
    field.value = changed.text;
    huntTyped(false, changed);
    field.focus({preventScroll:true});
    askNow();
  });
  field.addEventListener('input', event => huntTyped(event.isComposing));
  field.addEventListener('compositionend', () => huntTyped());
  field.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault(); huntTyped(); askNow();
    if (touchMode()) field.blur();
  });
  scroller.addEventListener('scroll', () => { if (hunt && scroller.isConnected) hunt.scroll = scroller.scrollTop; }, {passive: true});
  // 手指正按着某一条时先不换列表，免得点到别的上面。
  // 松手可能在面板外面（选字时拖出去了），所以在整个窗口上等。
  modal.addEventListener('pointerdown', () => {
    const held = new AbortController();
    huntPressed = true;
    for (const type of ['pointerup', 'pointercancel', 'blur'])
      window.addEventListener(type, () => { held.abort(); setTimeout(huntRelease, 60); }, {passive: true, signal: held.signal});
  }, {passive: true});
  huntPressed = huntLate = false;
  return field;
}
function huntRelease() {
  huntPressed = false;
  if (huntLate) paintHunt();
}
export function openSiteSearch() {
  if (!state.me || !$('.shell')) return;
  if (huntInput()) { huntInput().focus(); return; }
  if (huntCovered()) return;
  stopAsking();
  hunt = {...freshHunt(), epoch: runtime.sessionEpoch, owner: state.me.id, login: state.me.login,
    local: null, readAt: 0, request: null, timer: 0, step: 0, notesView: ''};
  showPanel().focus();
  void readPhone(hunt);
  paintHunt();
}
function stopAsking() {
  clearTimeout(hunt?.timer);
  hunt?.request?.abort();
  if (hunt) hunt.request = null;
}

// ---- 搜 ----
async function readPhone(search) {
  search.readAt = Date.now();
  const rows = await getOfflineRuntime()?.searchRows?.().catch(() => null);
  if (!sameHunt(search) || !rows) return;
  search.local = rows;
  paintHunt();
}
const huntItems = search => search.noteQuery ? noteSearchResults(search, noteSearchLabels) : search.terms.length ?
  mergeResults({local: search.local || undefined, remote: [...search.remote.values()],
  edges: search.edges, terms: search.terms}) : [];
function huntTyped(composing = false, changed = null) {
  const search = hunt, q = tidySearch(huntInput()?.value);
  if (!search || !sameHunt(search) || !huntInput() || !changed && !search.example && q === search.q) return;
  search.example = false;
  huntPressed = false; // 已经在打字了，手指不在列表上
  stopAsking();
  const noteQuery = state.me.login && (changed ? changed.query : noteSearchQuery(q, undefined, noteSearchLabels()));
  const terms = searchTerms(q), size = searchSize(terms), oneWord = size === 1 && HANZI.test(q);
  Object.assign(search, freshHunt(), {q, noteQuery, before:undefined, oneWord,
    terms:noteQuery ? searchTerms(noteQuery.words) : size > 1 || oneWord ? terms : [],
    phase:noteQuery ? 'wait' : !size ? 'empty' : size < 2 ? 'short' : 'wait'});
  if (Date.now() - search.readAt > LOCAL_MS) void readPhone(search);
  if (search.phase === 'wait') search.timer = setTimeout(() => void ask(search), composing ? COMPOSING_MS : TYPING_MS);
  paintHunt();
  const scroller = $('#overlay .modal-body');
  if (scroller) scroller.scrollTop = 0;
}
function askNow() {
  if (hunt?.phase !== 'wait' || hunt.request) return;
  clearTimeout(hunt.timer);
  void ask(hunt);
}
async function askNotes(search, before, request, current) {
  const query = search.noteQuery;
  // 只在明确问最早的一条时接着核实，限制每次的翻页次数，更多由人决定。
  for (let page = 0; page < 3; page++) {
    if (!current() || !huntInput()) return;
    search.before = before;
    const data = await apiNetwork('/note-entries/search', {method:'POST', body:{...query, before}, signal:request.signal, silent:true});
    if (!current()) return;
    for (const item of data.items) search.remote.set(itemKey(item), item);
    for (const name of Object.keys(before || {life:1, work:1, legacyLife:1, legacyWork:1}))
      search.edges[name] = data.next[name] || null;
    search.next = query.first ? earlierNoteSources(data.next, huntItems(search)[0]) : data.next;
    if (!query.first || !Object.keys(search.next).length) break;
    before = search.next;
  }
  if (before) search.open.add('note');
  search.phase = 'done';
}
async function ask(search, before) {
  if (!sameHunt(search) || !huntInput()) return;
  const request = search.request = new AbortController(), current = () => sameHunt(search) && search.request === request;
  search.before = before; search.phase = 'wait'; paintHunt();
  let tooLong = false;
  const timer = setTimeout(() => { tooLong = true; request.abort(); }, PATIENT_MS);
  try {
    if (globalThis.navigator?.onLine === false) throw Object.assign(new Error('没有连上网'), {code: 'NETWORK_UNAVAILABLE'});
    if (search.noteQuery) return await askNotes(search, before, request, current);
    const data = await api('/search', {method: 'POST', body: {q: search.q, ...(before ? {before} : {})}, signal: request.signal,
      context: {silent: true, controller: request}});
    if (!current()) return;
    for (const item of data.items) search.remote.set(itemKey(item), item);
    // 问过的每一类：翻到哪儿了，没有 next 就是全翻完了。
    for (const name of Object.keys(before || {todo: 1, future: 1, template: 1, life: 1, work: 1, legacyLife: 1, legacyWork: 1}))
      search.edges[name] = data.next[name] || null;
    search.next = data.next; search.phase = 'done';
    if (before) search.open = new Set(['todo', 'note', 'idea']);
  } catch (error) {
    if (!current() || error?.staleSession) return;
    const offline = tooLong || ['NETWORK_UNAVAILABLE', 'OFFLINE_NETWORK'].includes(error?.code);
    search.phase = offline ? 'offline' : 'error';
    search.message = error?.status === 429 ? '搜得太快了，等一会儿再试' : '网站没答上来';
  } finally {
    clearTimeout(timer);
    if (current()) { search.request = null; paintHunt(); }
  }
}
function noteSearchContext(search, more) {
  if (!search.noteQuery) return '';
  const {start,end,label,first} = search.noteQuery;
  const chip = (key, value) => `<button type="button" class="btn text" data-note-search-remove="${key}"
    aria-label="取消筛选：${e(value)}">${e(value)}<span aria-hidden="true">×</span></button>`;
  const filters = [start && chip('date',start === end ? start : start + ' 至 ' + end),
    label && chip('label','#' + label), first && chip('first','第一次提到')].filter(Boolean);
  const incomplete = first && more && search.phase === 'done' ? '还没查完，继续核对最早的一条。' : '';
  return '<div class="gs-note-filters">碎碎念' + filters.join('') + '</div>' + incomplete;
}
function paintHunt() {
  const search = hunt, results = $('#overlay #gs-results');
  if (!search || !sameHunt(search) || !results) return;
  if (huntPressed) { huntLate = true; return; }
  huntLate = false;
  const more = Object.keys(search.next).length > 0;
  const verifying = search.noteQuery?.first && (search.phase === 'wait' || more && search.phase === 'done');
  const items = verifying ? [] : huntItems(search);
  const shown = {...search, more, diary: state.diaryPage && search.q,
    recordings: state.recordingLibrary === true && search.q};
  const status = $('#overlay #gs-status'), text = searchStatus(shown, items.length);
  const body = verifying && search.phase === 'done' ?
    '<button type="button" class="btn gs-older" data-action="search-older" data-key="older">继续核对</button>' :
    searchBody(shown, items);
  const html = noteSearchContext(search, more) + body;
  if (status.innerHTML !== text) status.innerHTML = text;
  if (search.html !== html || !results.firstChild) {
    const key = results.contains(document.activeElement) ? document.activeElement.dataset.key : '';
    results.innerHTML = search.html = html;
    if (key) ($(`[data-key="${CSS.escape(key)}"]`, results) || $$('.gs-row', results).at(-1))?.focus({preventScroll: true});
  }
  results.setAttribute('aria-busy', String(search.phase === 'wait'));
}

// ---- 点开结果，返回时放回来 ----
function leaveFor(page, key, prepare) {
  const search = hunt;
  stopAsking();
  if (search.phase === 'wait') search.phase = 'stopped';
  Object.assign(search, {focus: key, scroll: $('#overlay .modal-body')?.scrollTop || 0, notesView: currentNotesView(),
    restoreNotes: rememberNotePosition(), step: markSearchStep()});
  state.page = page;
  prepare?.();
  updateRoute(true, {mode: 'search'});
  closeModal();
  return transitionRoute(() => {
    renderShell();
    window.scrollTo({top: 0, behavior: 'instant'});
  });
}
function openTodo(item) {
  leaveFor('todos', itemKey(item), () => {
    // 设了「隐藏已完成」时今日里看不到做完的，日历里都在。
    const hidden = item.completed && todoCompletedMode() === 'hide';
    state.todoPanel = item.source === 'todo' ? hidden ? 'history' : '' : item.source === 'future' ? 'future' : 'templates';
    state.todoDate = item.source === 'todo' && (hidden || item.date !== bjtDate()) ? item.date : '';
  });
  const id = CSS.escape(item.id);
  reveal(() => {
    if (item.source === 'todo') return $(`#todo-items [data-id="${id}"]`);
    if (item.source === 'template') return $(`#todo-template-items [data-template-id="${id}"]`);
    const box = $(`#todo-future-items :is([data-future-todo-id="${id}"],[data-future-extra-id="${id}"])`)?.closest('.daily-todo-row');
    // 每周 N 次的几条合成一行，编号可能是另一条的，认字。
    return box || $$('#todo-future-items .daily-todo-row').find(node => $('.daily-todo-text', node)?.textContent === item.text);
  });
}
function openNote(item) {
  const search = hunt;
  let marked = null, original = '';
  leaveFor('notes', itemKey(item), () => {
    selectNotesView('today');
    setDailyNotesRouteCategory(item.category === 'work' ? 'work' : 'life');
    setDailyNotesRouteDate(item.date);
  });
  reveal(() => {
    if (!sameHunt(search)) return null;
    const article = item.source.startsWith('legacy') ? $('#notes-legacy-saved') :
      $(`#daily-notes :is(#notes-entry-list,#notes-unpublished) [data-note-entry="${CSS.escape(item.id)}"]`);
    const body = article?.querySelector('.note-entry-reader');
    if (!body || !body.getClientRects().length) return null;
    if (body !== marked || body.textContent !== original) {
      marked = body; original = body.textContent;
      if (search.terms.length) body.innerHTML = markWords(original, search.terms);
      revealNoteText(body);
    }
    const hit = body.querySelector('mark');
    return hit && body.clientHeight > window.innerHeight * 0.55 ? hit : article;
  });
}
export function openSearchResult({target}) {
  const search = hunt, item = search && huntItems(search).find(row => itemKey(row) === target.dataset.key);
  if (!item || !sameHunt(search)) return;
  if (['todo', 'future', 'template'].includes(item.source)) openTodo(item);
  // 想法池那一页没有存进手机，断网时改看写下它的那一天。
  else if (item.idea && !search.noteQuery && search.phase !== 'offline') { leaveFor('ideas', itemKey(item)); reveal(() => showIdea(item.id)); }
  else openNote(item);
}
export function openSearchElsewhere({target}) {
  const search = hunt, {to, key} = target.dataset;
  if (!search?.q || !sameHunt(search)) return;
  if (to === 'diary' && state.diaryPage) leaveFor('diary', key, () => searchDiaryNext(search.q));
  if (to === 'recordings' && state.recordingLibrary === true) leaveFor('notes', key, () => {
    search.inLibrary = true;
    recordingLibraryHooks().search(search.q);
    selectNotesView('recordings');
  });
}
export function expandSearchGroup({target}) {
  const {group} = target.dataset, list = target.closest('.gs-group')?.querySelector('ul'), at = list?.children.length || 0;
  hunt?.open.add(group); huntPressed = false; paintHunt();
  $$(`[aria-labelledby="gs-${group}"] .gs-row`, $('#gs-results'))[at]?.focus({preventScroll: true});
}
export function searchOlder() {
  huntPressed = false;
  if (hunt && !hunt.request && Object.keys(hunt.next).length) void ask(hunt, hunt.next);
}
export function searchAgain() {
  huntPressed = false;
  if (hunt && !hunt.request && hunt.q) void ask(hunt, hunt.before);
}
/** 返回键：这一页是从搜索结果点开的，就回搜索结果。页里还盖着东西时先关那个。 */
export function backToResults() {
  if (!openedFromSearch() || $$('.dj-sheet:not([hidden]),.is-detail .rl-back,#notes-recordings [data-return-library]').length) return false;
  history.back();
  return true;
}
/** 浏览器退到了点开结果之前的那一条：交回「把结果放回来」；不是就是 null。画页面之前叫。 */
export function returningToResults() {
  const step = takeSearchStep(), search = hunt;
  revealing?.abort();
  if (!step || !search || search.step !== step || !sameHunt(search)) return null;
  search.step = 0;
  if (search.inLibrary) { search.inLibrary = false; recordingLibraryHooks().search(''); }
  selectNotesView(search.notesView);
  return () => {
    if (!sameHunt(search) || huntCovered()) return;
    const {scroll, focus} = search;
    search.restoreNotes?.();
    showPanel().value = search.q;
    search.html = '';
    paintHunt();
    $('#overlay .modal-body').scrollTop = scroll;
    // 放回刚才点的那条，不弹键盘。
    ($(`#gs-results [data-key="${CSS.escape(focus)}"]`) || $('#overlay .modal-head button')).focus({preventScroll: true});
    if (search.phase === 'stopped') void ask(search, search.before);
  };
}

// ---- 滚到那一条，亮一下 ----
let revealing = null;
function reveal(find) {
  revealing?.abort();
  const here = location.href, epoch = runtime.sessionEpoch, started = Date.now(), mine = revealing = new AbortController(), {signal} = mine;
  let shown = null, since = 0;
  // 人一动手就不再抢着滚。
  for (const type of ['pointerdown', 'wheel', 'keydown']) window.addEventListener(type, () => mine.abort(), {passive: true, signal});
  signal.addEventListener('abort', () => shown?.classList.remove('gs-found'), {once: true});
  const finish = () => mine.abort();
  function look() {
    if (signal.aborted) return;
    if (location.href !== here || !state.me || epoch !== runtime.sessionEpoch) { finish(); return; }
    const node = find();
    // 先画的是手机里的，网站的到了会整块换掉：换了就再滚一次。
    const box = node?.getClientRects()[0];
    // 上面又长出内容、把它挤出屏幕时也再滚一次。
    if (box && (node !== shown || box.bottom < 60 || box.top > window.innerHeight - 90)) {
      if (node !== shown) { shown = node; node.classList.add('gs-found'); }
      node.scrollIntoView({block: 'center', behavior: 'instant'});
      if (!since) { node.setAttribute('tabindex', '-1'); node.focus({preventScroll: true}); }
      since ||= Date.now();
    }
    if (since && Date.now() - since > 2600) { finish(); return; }
    if (!since && Date.now() - started > 12000) { finish(); toast('没找到这一条，可能刚改过或删掉了'); return; }
    setTimeout(look, 120);
  }
  setTimeout(look, 60);
}

// ---- 键盘 ----
const typingIn = node => Boolean(node?.closest?.('input:not([type=checkbox]):not([type=radio]):not([type=button]),textarea,select,[contenteditable=true]'));
/** Ctrl+K（苹果是 ⌘K）和 / 打开搜索；面板里上下键选结果。处理了就返回 true。 */
export function searchKey(event) {
  if (event.isComposing || event.keyCode === 229 || event.altKey) return false;
  const held = event.ctrlKey || event.metaKey, open = Boolean(huntInput());
  const wanted = held && !event.shiftKey && event.key?.toLowerCase() === 'k' || event.key === '/' && !held && !typingIn(event.target);
  if (wanted && state.me && (open || !huntCovered())) {
    event.preventDefault();
    openSiteSearch(); huntInput()?.select();
    return true;
  }
  if (!open || held || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return false;
  const rows = $$('#gs-results button:not(:disabled)'), at = rows.indexOf(document.activeElement);
  if (!rows.length || at < 0 && event.key !== 'ArrowDown') return false;
  const next = {ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1}[event.key];
  event.preventDefault();
  (next < 0 ? huntInput() : rows[Math.min(next, rows.length - 1)]).focus();
  return true;
}
