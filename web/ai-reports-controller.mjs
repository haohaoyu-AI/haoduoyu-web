import {loadExperimentsPanel} from './experiments-panel-controller.mjs';
import {updateRoute} from './core/router.mjs';
import {api} from './core/api.mjs';
import {runtime,state} from './core/state.mjs';
import {dailyNotesToday,validDailyNotesDate} from './core/daily-notes-state.mjs';
import {renderWeeklyReview} from './pages/review-weekly.mjs';
import {paintAiReports,paintAiCalendar,reportDay,reportShownDay,paintAiReportTimeline,paintAiReportDayHead}
  from './pages/ai-reports.mjs';

const AI_DAILY_TABS = Object.freeze(['reports', 'weekly']);
let sequence = 0, registered = false, selectedDate = '', visibleMonth = '', pageSession = null;
// Reports read for the timeline, and the work day opened from it ('' shows the list).
let allReports = null, openReportDay = '';

function selectDailyTab(name) {
  if (!AI_DAILY_TABS.includes(name)) name = 'reports'; // 旧链接里的一页纸、待拍板都落到日报。
  state.aiDailyTab = name;
  const root = document.querySelector('#ai-reports');
  if (!root) return;
  root.dataset.aiTab = name; // The day calendar is for reminders; reports use the timeline.
  for (const button of root.querySelectorAll('[data-ai-daily-tab]'))
    button.setAttribute('aria-pressed', String(button.dataset.aiDailyTab === name));
  for (const panel of root.querySelectorAll('[data-ai-daily-panel]'))
    panel.hidden = panel.dataset.aiDailyPanel !== name;
  if (name === 'weekly') void loadWeekly();
}

// 周报: the weekly reviews Grok writes into 内容复盘, read the same way and shown newest first.
let weeklyRead = null;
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
async function loadWeekly({silent = false} = {}) {
  const root = document.querySelector('#ai-reports');
  const box = root?.querySelector('#ai-weekly-list'), status = root?.querySelector('#ai-weekly-status');
  if (!box || !silent && weeklyRead?.session === runtime.sessionEpoch && weeklyRead.loaded) return;
  const session = runtime.sessionEpoch, current = () => session === runtime.sessionEpoch && state.page === 'ai-reports';
  const previous = weeklyRead;
  weeklyRead = {session, loaded:false};
  if (!silent) { status.textContent = '正在读取周报…'; status.classList?.add?.('hdy-wait'); }
  try {
    const reports = await readAllReviewReports(current);
    if (!reports || !current()) return;
    const html = renderWeeklyReview({reports}, {account: state.account || 'V字', now: new Date().toISOString()});
    const live = document.querySelector('#ai-reports #ai-weekly-list');
    if (!live) return;
    if (!silent || previous?.html !== html) live.innerHTML = html;
    const shown = document.querySelector('#ai-reports #ai-weekly-status');
    shown?.classList?.remove?.('hdy-wait'); shown.textContent = html ? '' : '还没有周报，小小鱼每周日写。';
    weeklyRead = {session, loaded:true, html};
  } catch (error) {
    weeklyRead = null;
    const shown = document.querySelector('#ai-reports #ai-weekly-status');
    if (!silent && current()) { shown?.classList?.remove?.('hdy-wait'); shown.textContent = error.message || '周报读取失败，请稍后重试。'; }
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

export async function loadAiReports({resetDate = false, silent = false, signal} = {}) {
  registerAiReportEvents();
  const session = runtime.sessionEpoch;
  if (pageSession !== session || resetDate) {
    pageSession = session; allReports = null; openReportDay = ''; weeklyRead = null;
    selectedDate = validDailyNotesDate(state.aiDailyDate) ? state.aiDailyDate : dailyNotesToday();
    visibleMonth = selectedDate.slice(0,7);
  }
  if (!selectedDate) selectedDate = dailyNotesToday();
  if (!visibleMonth) visibleMonth = selectedDate.slice(0,7);
  const ticket = ++sequence;
  const current = () => !signal?.aborted && ticket === sequence && session === runtime.sessionEpoch && state.page === 'ai-reports';
  if (!silent && !allReports) paintAiReportTimeline([], visibleMonth, {loading:true});
  if (!silent) selectDailyTab(state.aiDailyTab);
  const report = readAllAiReports(api, current).then(items => {
    if (current() && items) { allReports = items; paintReports(); }
  }).catch(error => {
    if (current()) paintAiReportTimeline([], visibleMonth, {error:error.message || '读取失败，请稍后重试。'});
  });
  void loadExperimentsPanel({silent});
  const weekly = silent && state.aiDailyTab === 'weekly' ? loadWeekly({silent}) : null;
  await Promise.all([report, weekly]);
}

/** The timeline for the visible month, or the opened work day's reports in reading view. */
function paintReports() {
  if (!allReports) return;
  const root = document.querySelector('#ai-reports');
  root?.classList.toggle('ai-report-day-open', Boolean(openReportDay));
  if (!openReportDay) { paintAiReportDayHead(''); paintAiReportTimeline(allReports, visibleMonth); return; }
  paintAiReports(sortAiReports(allReports.filter(row => reportShownDay(row) === openReportDay)), '', false, selectedDate, visibleMonth);
  paintAiReportDayHead(openReportDay);
}
function moveMonth(offset) {
  const d = new Date(visibleMonth + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + offset);
  if (!Number.isFinite(d.getTime())) return;
  const next = d.toISOString().slice(0, 7);
  if (validDailyNotesDate(next + '-01')) { visibleMonth = next; openReportDay = ''; paintAiCalendar(selectedDate, visibleMonth); paintReports(); }
}
function registerAiReportEvents() {
  if (registered) return;
  registered = true;
  document.addEventListener('click', event => {
    if (state.page !== 'ai-reports') return;
    const tab = event.target.closest?.('[data-ai-daily-tab]')?.dataset.aiDailyTab;
    if (tab) {
      selectDailyTab(tab); updateRoute();
    } else if (event.target.closest?.('[data-openai-diary-refresh]')) void loadAiReports();
    else if (event.target.closest?.('[data-ai-report-month]')) moveMonth(Number(event.target.closest('[data-ai-report-month]').dataset.aiReportMonth));
    else if (event.target.closest?.('[data-ai-report-open],[data-ai-report-back]')) {
      openReportDay = event.target.closest('[data-ai-report-open]')?.dataset.aiReportOpen || '';
      paintReports(); document.querySelector('#ai-report-dayhead')?.scrollIntoView?.({block:'nearest'});
    }
    else {
      const day = event.target.closest?.('[data-ai-report-select]')?.dataset.aiReportSelect;
      if (day && validDailyNotesDate(day)) { selectedDate = day; visibleMonth = day.slice(0,7);
        state.aiDailyDate = day; updateRoute(); void loadAiReports(); }
    }
  });
}
