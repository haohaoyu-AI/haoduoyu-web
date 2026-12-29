import {labelMatches} from './note-label-pins.mjs';
// 卡片样式按标签名挑几种常见的，其余标签都是普通卡片。只改这张表即可增减。
const CARD_KINDS = [
  [/^(?:大小便|大便|小便|排便|排尿|便便)(?:记录)?$/, 'weekly'],   // 按周数次数：本周几条、每天分布、和上周比
  [/^(?:重要|重要信息|重要事项|置顶)$/, 'pinned'],          // 钉住：保留图钉和强调色
];
export function noteCardKind(label) {
  return CARD_KINDS.find(([pattern]) => pattern.test(label || ''))?.[1] || 'plain';
}

// 老版本接口会拿分类补显示名。只有实际标签能进卡片。
export function cardLabels(row) {
  return row.labels ?? (row.label ? [row.label] : []);
}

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
