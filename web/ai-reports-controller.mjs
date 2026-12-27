import {updateRoute} from './core/router.mjs';
import {e} from './core/dom.mjs';
import {api} from './core/api.mjs';
import {runtime,state} from './core/state.mjs';
import {dailyNotesToday,validDailyNotesDate} from './core/daily-notes-state.mjs';
import {renderWeeklyReview} from './pages/review-weekly.mjs';
import {paintAiReports,reportDay,reportEntry,reportBody} from './pages/ai-reports.mjs';

const AI_DAILY_TABS = Object.freeze(['reports', 'weekly']);
let registered = false, reader = null;

function liveReader(view) {
  return view && reader === view && view.session === runtime.sessionEpoch && view.owner === state.me?.id &&
    state.page === 'ai-reports' && view.root === document.querySelector('#ai-reports');
}

function selectDailyTab(name) {
  if (!AI_DAILY_TABS.includes(name)) name = 'reports'; // 旧链接里的一页纸、待拍板都落到日报。
  state.aiDailyTab = name;
  const {root} = reader;
  root.dataset.aiTab = name;
  for (const button of root.querySelectorAll('[data-ai-daily-tab]'))
    button.setAttribute('aria-pressed', String(button.dataset.aiDailyTab === name));
  for (const panel of root.querySelectorAll('[data-ai-daily-panel]'))
    panel.hidden = panel.dataset.aiDailyPanel !== name;
  if (name === 'weekly') return loadWeekly();
}

async function readAllReviewReports(current) {
  const items = [];
  for (let offset = 0; ; offset += 100) {
    const data = await api('/review/reports?offset=' + offset);
    if (!current()) return null;
    if (!Array.isArray(data?.items) || typeof data.has_more !== 'boolean') throw new Error('周报读取不完整，请稍后重试。');
    items.push(...data.items);
    if (!data.has_more || !data.items.length) return items;
  }
}
async function loadWeekly({silent = false, signal} = {}) {
  const view = reader, account = state.account || 'V字';
  const box = view.root.querySelector('#ai-weekly-list'), status = view.root.querySelector('#ai-weekly-status');
  if (!box || !silent && view.weekly?.account === account) return;
  const previous = view.weekly;
  const request = view.weekly = {account};
  const current = () => liveReader(view) && view.weekly === request && account === (state.account || 'V字');
  if (previous?.account !== account) { box.innerHTML = ''; silent = false; }
  if (!silent) { status.textContent = '正在读取周报…'; status.classList.add('hdy-wait'); }
  try {
    const reports = await readAllReviewReports(() => current() && !signal?.aborted);
    if (!current()) return;
    if (!reports || signal?.aborted) { view.weekly = null; return; }
    const html = renderWeeklyReview({reports}, {account, now:new Date().toISOString(), writing:true});
    if (previous?.html !== html) box.innerHTML = html;
    request.html = html;
    status.classList.remove('hdy-wait');
    status.textContent = html ? '' : '还没有周报。';
  } catch (error) {
    if (!current()) return;
    view.weekly = null;
    status.classList.remove('hdy-wait');
    status.textContent = error.message || '周报读取失败，请稍后重试。';
  }
}

export function aiReportsYesterday(today = dailyNotesToday()) {
  const date = new Date(today + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function reportRank(author) {
  const value = String(author ?? '');
  if (/gpt/i.test(value)) return 0;
  if (/(?:^|[^a-z0-9])bot(?:$|[^a-z0-9])/i.test(value)) return 1;
  if (/gemini/i.test(value)) return 2;
  return 3;
}
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export function sortAiReports(items) {
  return [...items].sort((a, b) => reportRank(a.author) - reportRank(b.author) ||
    compareText(String(a.author ?? '').toLowerCase(), String(b.author ?? '').toLowerCase()) ||
    compareText(String(a.created_at ?? ''), String(b.created_at ?? '')) ||
    compareText(String(a.id ?? ''), String(b.id ?? '')));
}
export function reportsForDailyDate(items, date) {
  return sortAiReports(items.filter(row => reportDay(row) === aiReportsYesterday(date)));
}

// Reports are paginated by submission time, not work date, so read every page
// before filtering. This keeps all entries for a day, including later submissions.
export async function readAllAiReports(read, current = () => true) {
  const items = [], seen = new Set();
  for (let offset = 0; ; offset += 100) {
    const data = await read('/ai-reports?offset=' + offset);
    if (!current()) return null;
    if (!Array.isArray(data?.items) || typeof data.has_more !== 'boolean' ||
        data.items.length > 100 || data.has_more && data.items.length !== 100)
      throw new Error('汇报读取不完整，请稍后重试。');
    for (const row of data.items) if (!seen.has(row.id)) { seen.add(row.id); items.push(row); }
    if (!data.has_more) return items;
  }
}

function newReader(root) {
  const date = validDailyNotesDate(state.aiDailyDate) ? state.aiDailyDate : '';
  const month = (date || dailyNotesToday()).slice(0,7);
  root.querySelector('#ai-read-axis').value = 'work';
  root.querySelector('#ai-read-by').innerHTML = '<option value="">全部作者</option>';
  root.querySelector('#ai-read-query').value = '';
  root.querySelector('#ai-report-calendar').hidden = true;
  root.querySelector('#ai-weekly-list').innerHTML = '';
  root.querySelector('#ai-weekly-status').textContent = '';
  return {root, session:runtime.sessionEpoch, owner:state.me?.id, sequence:0, rows:null, byId:new Map(),
    month, range:date || month, axis:'work', author:'', query:'', error:''};
}

export async function loadAiReports({resetDate = false, silent = false, signal} = {}) {
  const root = document.querySelector('#ai-reports');
  if (signal?.aborted || !root || state.page !== 'ai-reports') return;
  registerAiReportEvents();
  if (!liveReader(reader) || resetDate) {
    reader = newReader(root);
    silent = false;
  }
  const view = reader, ticket = ++view.sequence;
  const current = () => liveReader(view) && !signal?.aborted && ticket === view.sequence;
  if (!view.rows) { view.error = ''; paintReports(); }
  const weekly = silent ? state.aiDailyTab === 'weekly' && loadWeekly({silent,signal}) : selectDailyTab(state.aiDailyTab);
  const report = readAllAiReports(api, current).then(items => {
    if (!current() || !items) return;
    if (!view.error && view.rows?.length === items.length && items.every(row => {
      const old = view.byId.get(row.id);
      return old && old.content === row.content && old.author === row.author && old.created_at === row.created_at;
    })) return;
    const expanded = new Set([...root.querySelectorAll('[data-ai-row][open]')].map(node => node.dataset.aiRow));
    const today = dailyNotesToday(), yesterday = aiReportsYesterday(today);
    // On the first morning of a month, keep yesterday reachable under its real work date.
    if (!view.rows && today.endsWith('-01') && view.range === today.slice(0,7) && view.axis === 'work' &&
        items.some(row => reportDay(row) === yesterday) && !items.some(row => reportDay(row) === today))
      view.range = view.month = yesterday.slice(0,7);
    view.rows = sortAiReports(items);
    view.byId = new Map(items.map(row => [row.id,row]));
    view.error = '';
    const names = new Set(view.rows.map(row => reportEntry(row).author));
    if (view.author) names.add(view.author);
    const authors = root.querySelector('#ai-read-by');
    authors.innerHTML = '<option value="">全部作者</option>' +
      [...names].map(name => `<option value="${e(name)}">${e(name)}</option>`).join('');
    authors.value = view.author;
    paintReports(expanded);
  }).catch(error => {
    if (!current()) return;
    view.error = error.message || '读取失败，请稍后重试。';
    if (view.rows) root.querySelector('#ai-report-list-status').textContent = view.error;
    else paintReports();
  });
  await Promise.all([report,weekly]);
}

function paintReports(expanded) {
  const {root,month,range,axis,query,author,rows,error} = reader;
  const date = range.length === 10 ? range : '';
  paintAiReports(rows || [], rows ? '' : error, !rows && !error, date, month, {axis,range,query,author,expanded});
  root.querySelector('[data-ai-clear]').hidden = !(query || author);
  root.querySelector('[data-ai-range]').textContent = date ? '整月' : range ? '全部月份' : '按月查看';
  for (const step of root.querySelectorAll('[data-ai-report-month]')) step.hidden = !range;
  const title = root.querySelector('#ai-report-date-title');
  if (!range) title.textContent = '全部月份';
  if (date) title.textContent += Number(date.slice(8)) + '日';
  title.setAttribute('aria-expanded', String(!root.querySelector('#ai-report-calendar').hidden));
}

function setRange(range, calendarOpen = false) {
  const view = reader;
  if (range) view.month = range.slice(0,7);
  view.range = range;
  view.root.querySelector('#ai-report-calendar').hidden = !calendarOpen;
  const date = range.length === 10 ? range : '';
  if ((state.aiDailyDate || '') !== date) { state.aiDailyDate = date; updateRoute(); }
  paintReports();
}

function moveMonth(offset) {
  const d = new Date(reader.month + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + offset);
  if (!Number.isFinite(d.getTime())) return;
  const next = d.toISOString().slice(0, 7);
  if (validDailyNotesDate(next + '-01')) setRange(next, !reader.root.querySelector('#ai-report-calendar').hidden);
}

function showReportBody(item) {
  const row = reader.byId.get(item.dataset.aiRow);
  if (row && item.open && !item.querySelector('.ai-report-markdown')) item.insertAdjacentHTML('beforeend', reportBody(row));
}

function toggleReports(button) {
  const items = reader.root.querySelectorAll('[data-ai-row]');
  const open = Boolean(reader.root.querySelector('[data-ai-row]:not([open])'));
  for (const item of items) { item.open = open; if (open) showReportBody(item); }
  button.textContent = open ? '全部收起' : '全部展开';
}

function reportClick(event) {
  if (!liveReader(reader)) return;
  const button = event.target.closest?.('button');
  if (!button) return;
  if (button.matches('[data-openai-diary-refresh]')) { void loadAiReports(); return; }
  if (!reader.root.contains(button)) return;
  const {aiDailyTab,aiReportMonth,aiReportSelect} = button.dataset;
  if (aiDailyTab) { void selectDailyTab(aiDailyTab); updateRoute(); }
  else if (aiReportMonth) moveMonth(Number(aiReportMonth));
  else if (validDailyNotesDate(aiReportSelect)) {
    setRange(aiReportSelect);
    reader.root.querySelector('#ai-report-date-title').focus({preventScroll:true});
  } else if (button.id === 'ai-report-date-title') {
    const calendar = reader.root.querySelector('#ai-report-calendar');
    if (!reader.range) setRange(reader.month, true);
    else { calendar.hidden = !calendar.hidden; button.setAttribute('aria-expanded', String(!calendar.hidden)); }
  } else if (button.matches('[data-ai-range]')) setRange(reader.range === reader.month ? '' : reader.month);
  else if (button.matches('[data-ai-unfold]')) toggleReports(button);
  else if (button.matches('[data-ai-clear]')) {
    reader.author = reader.query = '';
    reader.root.querySelector('#ai-read-by').value = '';
    reader.root.querySelector('#ai-read-query').value = '';
    setRange(reader.month);
  }
}

function registerAiReportEvents() {
  if (registered) return;
  registered = true;
  document.addEventListener('click', reportClick);
  document.addEventListener('change', ({target}) => {
    if (!liveReader(reader) || !reader.root.contains(target)) return;
    if (target.id === 'ai-read-by') reader.author = target.value;
    else if (target.id === 'ai-read-axis') reader.axis = target.value;
    else return;
    paintReports();
  });
  const search = ({target,isComposing}) => {
    if (isComposing || target.id !== 'ai-read-query' || !liveReader(reader) || !reader.root.contains(target)) return;
    const previous = reader.query;
    reader.query = target.value.trim();
    if (previous === reader.query) return;
    if (!previous && reader.query) setRange('');
    else if (!reader.query && !reader.range) setRange(reader.month);
    else paintReports();
  };
  document.addEventListener('input', search);
  document.addEventListener('compositionend', search);
  document.addEventListener('toggle', ({target}) => {
    if (!target.matches?.('[data-ai-row]') || !liveReader(reader) || !reader.root.contains(target)) return;
    showReportBody(target);
    // Expanding a whole month fires a native toggle for each entry. Count only once per frame.
    const view = reader;
    if (view.toggleFrame) return;
    view.toggleFrame = requestAnimationFrame(() => {
      view.toggleFrame = 0;
      if (!liveReader(view)) return;
      const folded = view.root.querySelector('[data-ai-row]:not([open])');
      view.root.querySelector('[data-ai-unfold]').textContent = folded ? '全部展开' : '全部收起';
    });
  }, true);
}
