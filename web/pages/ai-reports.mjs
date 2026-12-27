import {e,icon} from '../core/dom.mjs';
import {dailyNotesToday,validDailyNotesDate} from '../core/daily-notes-state.mjs';
import {day as bjDay,reviewDateTime} from '../core/review-data.mjs';
import {renderSafeMarkdown} from '../core/safe-markdown.mjs';

export function renderAiReports() {
  return `<section id="ai-reports" aria-label="AI 日报">
    <div class="ai-board">
      <section class="ai-panel ai-report-panel" aria-labelledby="ai-report-panel-title">
      <header class="ai-panel-head"><h2 id="ai-report-panel-title">汇报</h2>
      <div class="page-tabs segmented ai-daily-tabs" role="group" aria-label="汇报类型">
        <button class="btn" type="button" data-ai-daily-tab="reports" aria-pressed="true">日报</button>
        <button class="btn" type="button" data-ai-daily-tab="weekly" aria-pressed="false">周报</button>
      </div></header>
      <section data-ai-daily-panel="reports">
      <div class="ai-read-filters">
        <select class="input" id="ai-read-axis" aria-label="按哪种日期查看">
          <option value="work">工作日期</option><option value="submitted">提交日期</option>
        </select>
        <select class="input" id="ai-read-by" aria-label="按作者筛选"><option value="">全部作者</option></select>
        <label class="ai-read-search">${icon('search')}<input class="input" id="ai-read-query" type="search"
          placeholder="跨月搜标题、正文或署名" aria-label="跨月搜标题、正文或署名" autocomplete="off"></label>
      </div>
      <div class="ai-calendar-layout">
        <button class="btn ai-calendar-step" type="button" data-ai-report-month="-1" aria-label="上个月">‹</button>
        <button type="button" id="ai-report-date-title" aria-expanded="false" aria-controls="ai-report-calendar" title="选择日期"></button>
        <button class="btn ai-calendar-step" type="button" data-ai-report-month="1" aria-label="下个月">›</button>
        <button type="button" class="ai-read-action" data-ai-range>全部月份</button>
      </div>
      <div id="ai-report-calendar" hidden></div>
      <div class="ai-read-tools"><p id="ai-report-list-status" role="status"></p>
        <button type="button" class="ai-read-action" data-ai-clear hidden>清除筛选</button>
        <button type="button" class="ai-read-action" data-ai-unfold hidden>全部展开</button>
      </div>
      <div id="ai-report-list"></div>
      </section>
      <section data-ai-daily-panel="weekly" hidden>
        <p class="ai-weekly-note">二哈每周日北京时间 20:00 整理写作技能包升级草案，标明「等主人确认」。主人确认、改动生效后，二哈会在同一份周报里补记生效步骤。</p>
        <p id="ai-weekly-status" role="status"></p>
        <div id="ai-weekly-list" class="content-review"></div></section>
      </section>
    </div>
  </section>`;
}

export function reportContent(value) {
  const content = String(value ?? '');
  const firstLine = content.split(/\r?\n/, 1)[0];
  if (!validDailyNotesDate(firstLine)) return {workDate: null, body: content};
  return {workDate: firstLine, body: content.slice(firstLine.length).replace(/^\r?\n/, '')};
}

export function reportDay(row) {
  return reportContent(row.content).workDate || bjDay(row.created_at);
}

// Legacy morning-view helper. The reader itself groups by the actual work or submission day.
export function reportShownDay(row) {
  const day = reportDay(row);
  return day ? new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) : '';
}

// Only explicit known names are mapped. Unrecognized historical names remain visible.
export function reportGroup(author) {
  const name = String(author ?? '').trim().toLowerCase();
  if (['grok bot', 'grok bot-小小鱼'].includes(name)) return 'Grok bot';
  if (name === 'gemini') return 'Gemini';
  if (['gpt', 'chatgpt', 'chatgpt-dot小鱼'].includes(name)) return 'GPT';
  return '其他作者';
}

export function reportAuthorClass(author) {
  const colors = {'Grok bot': 'grok', Gemini: 'gemini', GPT: 'gpt', '其他作者': 'other'};
  return `ai-report-author ai-report-author--${colors[reportGroup(author)]}`;
}

export function paintAiCalendar(selectedDate, visibleMonth = selectedDate.slice(0,7), selector = '#ai-reports', daysWithReports = new Set()) {
  const root = document.querySelector(selector);
  if (!root) return;
  root.querySelector('#ai-report-date-title').textContent = `${Number(visibleMonth.slice(0, 4))}年${Number(visibleMonth.slice(5, 7))}月`;
  const first = new Date(`${visibleMonth}-01T00:00:00Z`);
  const end = new Date(first);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  let calendar = '<div class="ai-calendar-grid">' + ['日','一','二','三','四','五','六'].map(d => `<span>${d}</span>`).join('');
  calendar += '<span></span>'.repeat(first.getUTCDay());
  for (let day = 1; day <= end.getUTCDate(); day++) {
    const date = `${visibleMonth}-${String(day).padStart(2, '0')}`;
    calendar += `<button type="button" class="btn text" data-ai-report-select="${date}" aria-label="${date}" ` +
      `${date === selectedDate ? 'aria-current="date"' : ''}${daysWithReports.has(date) ? ' data-has-report' : ''}>${day}</button>`;
  }
  root.querySelector('#ai-report-calendar').innerHTML = calendar + '</div>';
}

const WEEKDAYS = ['周日','周一','周二','周三','周四','周五','周六'];
export function reportDayTitle(date) {
  return `${Number(date.slice(5,7))}月${Number(date.slice(8))}日 ${WEEKDAYS[new Date(date + 'T00:00:00Z').getUTCDay()]}`;
}

// Keep explicit titles intact, including punctuation. For untitled text stop at the first sentence or line.
export function reportPreview(markdown) {
  let first = '', code = false;
  for (const line of String(markdown ?? '').split(/[\r\n\u2028\u2029]/)) {
    if (/^\s*```/.test(line)) { code = !code; continue; }
    if (code || !line.trim()) continue;
    const heading = line.trim().match(/^(?:#{1,6}\s+|标题[：:]\s*)(.+)$/);
    if (first && (!heading || /^#{2,}/.test(line.trim()))) continue;
    const text = (heading?.[1] || line.trim()).replace(/^(?:[-*+>]\s+|\d+[.)]\s+|\d+、\s*)/, '')
      .replace(/\[([^\[\]]+)\]\([^()]*\)/g, '$1').replace(/\*\*|__|`/g, '').trim();
    if (heading && text) return text;
    if (!first && text) {
      if (/^(?:\*\*.*\*\*|__.*__)$/.test(line.trim())) return text;
      first = text.match(/^.*?(?:[。！？!?]+|\.(?=\s|$)|$)/u)[0];
    }
  }
  return first || '查看原文';
}

// Read pages return immutable rows. Keep derived text only for the lifetime of those rows.
const reportFields = new WeakMap();
export function reportEntry(row) {
  if (reportFields.has(row)) return reportFields.get(row);
  const {body,workDate} = reportContent(row.content), title = reportPreview(body);
  const stamp = reviewDateTime(row.created_at), submitted = stamp.slice(0,10);
  const author = String(row.author || '未署名');
  const entry = {author,body,title,workDate,work:workDate || submitted,submitted,stamp,
    search:[author,title,body].join('\n').toLowerCase()};
  reportFields.set(row, entry);
  return entry;
}

export function reportDays(items, {axis = 'work', author = '', query = ''} = {}) {
  const days = new Map(), keyword = query.trim().toLowerCase();
  for (const row of items) {
    const entry = reportEntry(row);
    if (author && entry.author !== author || keyword && !entry.search.includes(keyword)) continue;
    const date = axis === 'submitted' ? entry.submitted : entry.work;
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(row);
  }
  return days;
}

function reportAvatar(author) {
  const name = author.trim();
  const who = name === '阿雅' ? 'aya' : ['二哈','二哈写作'].includes(name) ? 'erha' : '';
  const image = who ? `<img src="/buddy-avatar-${who}.webp" alt="" loading="lazy" width="36" height="36">` : '';
  return `<span class="ai-read-face" aria-hidden="true">${e(String.fromCodePoint(name.codePointAt(0) || 63))}${image}</span>`;
}

export function reportBody(row) {
  return `<div class="ai-report-markdown">${renderSafeMarkdown(reportEntry(row).body)}</div>`;
}

function reportCard(row, axis, open) {
  const {author,workDate,title,stamp,submitted} = reportEntry(row);
  const time = stamp ? stamp.slice(11) : '';
  const work = !workDate ? '未写工作日期' : axis === 'submitted' && submitted !== workDate ? `工作日 ${workDate}` : '';
  const full = submitted && axis !== 'submitted' && submitted !== workDate;
  const stampText = full && workDate?.slice(0,4) === submitted.slice(0,4) ? stamp.slice(5) : stamp;
  const meta = [work, submitted ? `${full ? stampText : time} 提交` : '提交时间未知'].filter(Boolean)
    .map(text => `<span>${e(text)}</span>`).join('');
  const hint = stamp ? `提交于 ${stamp.replaceAll('-', '/')}（北京时间）` : '提交时间未知';
  return `<details class="ai-read-item" data-ai-row="${e(row.id)}"${open ? ' open' : ''}>` +
    `<summary title="${e(hint)}">${reportAvatar(author)}<span class="ai-read-copy"><span class="ai-read-meta">` +
    `<strong class="${reportAuthorClass(author)}">${e(author)}：</strong>${meta}</span>` +
    `<span class="ai-read-title">${e(title)}</span></span>${icon('chev')}</summary>${open ? reportBody(row) : ''}</details>`;
}

export function paintAiReports(items, error = '', loading = false, selectedDate = dailyNotesToday(), visibleMonth = selectedDate.slice(0,7), options = {}) {
  const root = document.querySelector('#ai-reports');
  if (!root) return;
  const {axis,range = '',expanded = new Set()} = options, days = reportDays(items, options);
  paintAiCalendar(selectedDate, visibleMonth, '#ai-reports', new Set(days.keys()));
  const dates = [...days.keys()].filter(day => day.startsWith(range)).sort().reverse();
  const count = dates.reduce((n, day) => n + days.get(day).length, 0);
  const empty = !items.length ? '还没有日报。' : options.query || options.author ? '没有找到符合条件的日报。' :
    range.length === 10 ? '这天没有日报。' : '这个月还没有日报。';
  root.querySelector('#ai-report-list-status').textContent = error || (loading ? '正在读取日报…' : count ? `${count} 份 · 北京时间` : empty);
  const toggle = root.querySelector('[data-ai-unfold]');
  toggle.hidden = !count || loading || Boolean(error);
  toggle.textContent = expanded.size && dates.every(day => days.get(day).every(row => expanded.has(row.id))) ? '全部收起' : '全部展开';
  root.querySelector('#ai-report-list').innerHTML = loading || error ? '' : dates.map(date => {
    const heading = date ? (range ? '' : date.slice(0,4) + '年') + reportDayTitle(date) : '日期未知';
    return `<section class="ai-read-day"><h3>${e(heading)}</h3>` +
      days.get(date).map(row => reportCard(row, axis, expanded.has(row.id))).join('') + '</section>';
  }).join('');
}
