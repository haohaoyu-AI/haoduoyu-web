import {noteActions, notePreview} from './notes-preview.mjs';
import {labelMatches} from './note-label-pins.mjs';
import {storage} from './core/storage.mjs';

const VIEW_KEY = 'haoduoyu.notes.historyView';
let currentMode;

// 卡片样式按标签名挑几种常见的，其余标签都是普通卡片。只改这张表即可增减。
const CARD_KINDS = [
  [/^(?:大小便|大便|小便|排便|排尿|便便)(?:记录)?$/, 'weekly'],   // 按周数次数：本周几条、每天分布、和上周比
  [/^(?:重要|重要信息|重要事项|置顶)$/, 'pinned'],          // 钉住：保留图钉和强调色
];
export function noteCardKind(label) {
  return CARD_KINDS.find(([pattern]) => pattern.test(label || ''))?.[1] || 'plain';
}

export function historyModeFor() {
  return currentMode ?? (storage.get(VIEW_KEY) === 'cards' ? 'cards' : 'timeline');
}
export function rememberHistoryMode(mode) {
  if (!['cards', 'timeline'].includes(mode)) return;
  currentMode = mode;
  storage.set(VIEW_KEY, mode);
}

// 老版本接口会拿分类补显示名。只有实际标签能进卡片。
export function cardLabels(row) {
  return row.labels ?? (row.label ? [row.label] : []);
}

const WEEKDAY = ['一','二','三','四','五','六','日'];
const dayMs = 86400000;
const toDate = ms => new Date(ms).toISOString().slice(0, 10);
/** 这一天所在周的周一（日期都是北京时间的 YYYY-MM-DD）。 */
export function weekStart(date) {
  const ms = Date.parse(date + 'T12:00:00Z'), offset = (new Date(ms).getUTCDay() + 6) % 7;
  return toDate(ms - offset * dayMs);
}
export function weekDates(monday) {
  const ms = Date.parse(monday + 'T12:00:00Z');
  return Array.from({length: 7}, (_, i) => toDate(ms + i * dayMs));
}
/**
 * 把「日期 → 条目」按周数一数。只数 month 这个月里出现过的周；
 * days 里可以多带上相邻月份的记录，这样跨月的周和「上周」也数得完整。
 */
export function weeklyTally(days, shown, month, knownMonths = new Set([month]), today = '') {
  const count = date => (days.get(date) || []).filter(shown).length;
  const mondays = [...new Set([...days.keys()].filter(date => date.startsWith(month + '-') && count(date)).map(weekStart))];
  if (today.startsWith(month + '-') && !mondays.includes(weekStart(today))) mondays.push(weekStart(today));
  return mondays.sort().map(monday => {
    const dates = weekDates(monday), perDay = dates.map(date => knownMonths.has(date.slice(0, 7)) || (today && date > today) ? count(date) : null);
    const previous = weekDates(toDate(Date.parse(monday + 'T12:00:00Z') - 7 * dayMs));
    const previousKnown = previous.every(date => knownMonths.has(date.slice(0, 7)));
    return {monday, dates, perDay, total: perDay.includes(null) ? null : perDay.reduce((a, b) => a + b, 0),
      previous: previousKnown ? previous.map(count).reduce((a, b) => a + b, 0) : null};
  });
}

const node = (tag, className, text) => {
  const value = document.createElement(tag);
  if (className) value.className = className;
  if (text !== undefined) value.textContent = text;
  return value;
};
const md = date => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;

/** 一条碎碎念一张卡；点卡片打开那一天（和时间轴同一个阅读页）。 */
function noteCard(row, {kind, dayTitle, time, labels, mark, expanded}) {
  const card = node('article', 'notes-card' + (kind === 'pinned' ? ' is-pinned' : ''));
  card.dataset.historyEntry = row.entity_id;
  const open = node('button', 'notes-card-open');
  open.type = 'button'; open.dataset.historyOpen = row.date; open.dataset.historyItem = row.entity_id;
  const title = dayTitle(row.date), clock = time(row.updated_at);
  open.setAttribute('aria-label', title + ' ' + clock + '，打开这一天');
  const head = node('span', 'notes-card-head');
  if (kind === 'pinned') head.append(node('span', 'notes-card-pin', '📌'));
  head.append(node('span', 'notes-card-date', title), node('span', 'notes-card-time', clock));
  const tags = labels(row).join(' · ');
  const body = node('span', 'notes-card-text', row.text);
  open.append(head, body);
  if (tags) open.append(node('span', 'notes-card-foot', tags));
  card.append(open);
  notePreview(body, {after:open, open:expanded.has(row.entity_id),
    change:value => value ? expanded.add(row.entity_id) : expanded.delete(row.entity_id)});
  mark?.(card, row, row.date);
  if (row.source === 'note_entry') noteActions(card, row.entity_id.replace(/^note-entry:/, ''));
  return card;
}
function weekCard(week) {
  const card = node('article', 'notes-card notes-week-card');
  const end = week.dates[6], head = node('div', 'notes-card-head');
  head.append(node('span', 'notes-card-date', `${md(week.monday)}–${md(end)} 这一周`));
  const total = node('p', 'notes-week-total');
  total.append(node('b', '', week.total === null ? '—' : String(week.total)), document.createTextNode(week.total === null ? ' 跨月记录未读全' : ' 次记录'));
  if (week.previous !== null && week.total !== null) {
    const diff = week.total - week.previous;
    total.append(node('span', 'notes-week-diff', `上周 ${week.previous} 次 · ${diff === 0 ? '持平' : (diff > 0 ? '多 ' : '少 ') + Math.abs(diff) + ' 次'}`));
  }
  const max = Math.max(1, ...week.perDay), bars = node('div', 'notes-week-bars');
  bars.setAttribute('role', 'group'); bars.setAttribute('aria-label', '每天条数');
  week.dates.forEach((date, i) => {
    const value = week.perDay[i], cell = node(value ? 'button' : 'span', 'notes-week-day');
    if (value) { cell.type = 'button'; cell.dataset.historyOpen = date; }
    cell.setAttribute('aria-label', `周${WEEKDAY[i]} ${md(date)}：${value ?? '未知'} 次`);
    const bar = node('span', 'notes-week-bar'); bar.style.setProperty('--h', String(Math.round(value / max * 100)));
    cell.append(node('span', 'notes-week-count', value === null ? '—' : String(value)), bar, node('span', 'notes-week-name', WEEKDAY[i]));
    bars.append(cell);
  });
  card.append(head, total, bars);
  return card;
}

// 一条只放进一个组，所有标签仍显示在卡片上。筛选父标签时，子标签也归到这个组。
export function groupNoteCards(rows, label, labels = cardLabels) {
  const groups = new Map();
  const put = tag => {
    if (!groups.has(tag)) groups.set(tag, []);
    return groups.get(tag);
  };
  for (const row of rows) {
    const tags = labels(row);
    if (!labelMatches(tags, label)) continue;
    const tag = label || tags.find(name => noteCardKind(name) === 'pinned') ||
      tags.find(name => noteCardKind(name) === 'weekly') || tags[0] || '';
    put(tag).push(row);
    if (!label) for (const name of tags) if (noteCardKind(name) === 'weekly') put(name);
  }
  if (label && noteCardKind(label) === 'weekly') put(label);
  return groups;
}

export function paintNoteCards(list, {label, rows, monthDays, knownMonths, months, today, order, dayTitle, time, labels, mark, expanded}) {
  const groups = groupNoteCards(rows, label, labels);
  const direction = order === 'asc' ? 1 : -1;
  const rank = tag => ['pinned', 'weekly', 'plain'].indexOf(noteCardKind(tag));
  const sections = [];
  for (const tag of [...groups.keys()].sort((a,b) => rank(a) - rank(b) || a.localeCompare(b, 'zh-CN'))) {
    const kind = noteCardKind(tag), section = node('section', 'notes-card-group');
    section.dataset.cardLabel = tag;
    const wrap = node('div', 'notes-cards notes-cards-' + kind);
    if (kind === 'weekly') {
      const weeks = new Map();
      for (const month of months) {
        for (const week of weeklyTally(monthDays, row => labelMatches(labels(row), tag), month, knownMonths, today))
          weeks.set(week.monday, week);
      }
      wrap.append(...[...weeks.values()].sort((a,b) => direction * a.monday.localeCompare(b.monday)).map(weekCard));
    }
    const sorted = groups.get(tag).sort((a, b) => direction * (a.date.localeCompare(b.date) ||
      String(a.updated_at || '').localeCompare(String(b.updated_at || ''))));
    wrap.append(...sorted.map(row => noteCard(row, {kind, dayTitle, time, labels, mark, expanded})));
    if (wrap.childElementCount) {
      section.append(node('h3', 'notes-card-group-title', tag || '未加标签'), wrap);
      sections.push(section);
    }
  }
  list.replaceChildren(...sections);
  return rows;
}
