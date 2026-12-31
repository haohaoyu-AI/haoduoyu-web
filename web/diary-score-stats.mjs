import {diaryHeading} from './diary-text.mjs';

const weekday = date => '周' + '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()];
const monthOf = date => date.slice(0, 7);
const yearOf = date => date.slice(0, 4);
const round2 = n => Math.round(n * 100) / 100;
export const avgText = n => n == null || !Number.isFinite(n) ? '—' : n.toFixed(2);
export const scoreText = score => Number.isInteger(score) ? String(score) : Number(score).toFixed(1);
export const dayLabel = date => Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日 ' + weekday(date);
export const monthLabel = month => month.slice(0, 4) + '年' + Number(month.slice(5)) + '月';

export function validScore(score) {
  if (score == null || score === '') return false;
  const n = Number(score);
  return Number.isFinite(n) && n >= 1 && n <= 10 && Math.round(n * 10) === n * 10;
}
export const isHalfScore = score => validScore(score) && !Number.isInteger(Number(score));

// 网站后写的整数分不能盖掉日记里原来的半分；其余日子仍按网站分优先。
export function pickDayScore(archive, site) {
  if (isHalfScore(archive)) return Number(archive);
  if (validScore(site)) return Number(site);
  if (validScore(archive)) return Number(archive);
  return null;
}

function newestRows(rows) {
  return [...rows || []].sort((a, b) => (b.date || '').localeCompare(a.date || '') ||
    (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

export function collectScoreDays(rows, siteItems, titleFor = () => undefined) {
  const archive = new Map(), titles = new Map(), ids = new Map();
  for (const row of newestRows(rows)) {
    if (!row?.date) continue;
    if (!titles.has(row.date) && row.title && !/^补记 /.test(row.title)) titles.set(row.date, diaryHeading(row.title));
    if (!ids.has(row.date) && row.id) ids.set(row.date, row.id);
    if (!archive.has(row.date) && validScore(row.score)) archive.set(row.date, Number(row.score));
  }
  const site = new Map();
  for (const item of siteItems || []) if (item?.date && validScore(item.score)) site.set(item.date, Number(item.score));
  const days = [];
  for (const date of [...new Set([...archive.keys(), ...site.keys()])].sort()) {
    const score = pickDayScore(archive.get(date), site.get(date));
    if (score == null) continue;
    days.push({date, score, title: titleFor(date) ?? titles.get(date) ?? '', id: ids.get(date) || ''});
  }
  return days;
}

export function averageOf(days) {
  return days.length ? days.reduce((sum, day) => sum + day.score, 0) / days.length : null;
}

function highOf(days) {
  if (!days.length) return null;
  const high = Math.max(...days.map(day => day.score));
  const hit = [...days].reverse().find(day => day.score === high);
  return {score: high, date: hit.date, count: days.filter(day => day.score === high).length};
}

export function monthScoreStats(days, month) {
  const list = days.filter(day => monthOf(day.date) === month);
  return {month, days: list.length, average: averageOf(list), high: highOf(list), items: list};
}

export function latestScoreMonth(days, today) {
  const last = [...days].reverse().find(day => !today || day.date <= today);
  return last ? monthOf(last.date) : (today || '').slice(0, 7);
}

function groupBy(days, keyOf) {
  const map = new Map();
  for (const day of days) {
    const key = keyOf(day);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(day);
  }
  return map;
}

export function monthCompareRows(days) {
  const months = [...groupBy(days, day => monthOf(day.date)).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  return months.map(([month, list], index) => {
    const average = averageOf(list), prev = index ? averageOf(months[index - 1][1]) : null;
    const delta = prev == null ? null : round2(average - prev);
    return {month, days: list.length, average, prevMonth: index ? months[index - 1][0] : null, delta};
  });
}

export function yearScoreGroups(days) {
  const years = [...groupBy(days, day => yearOf(day.date)).entries()].sort((a, b) => b[0].localeCompare(a[0]));
  const months = monthCompareRows(days);
  return years.map(([year, list]) => ({
    year, days: list.length, average: averageOf(list),
    months: months.filter(row => row.month.startsWith(year)).sort((a, b) => b.month.localeCompare(a.month))
  }));
}

export function scoreDistribution(days) {
  const counts = new Map();
  for (const day of days) counts.set(day.score, (counts.get(day.score) || 0) + 1);
  return [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([score, count]) => ({score, days: count}));
}

export function recentScoreDays(days, limit = 30) {
  return days.slice(-limit);
}

export function buildScoreStats(days, today) {
  const months = monthCompareRows(days);
  const ranked = [...months].sort((a, b) => b.average - a.average || b.month.localeCompare(a.month));
  return {
    days: days.length, average: averageOf(days),
    from: days[0]?.date || null, to: days.at(-1)?.date || null,
    months: months.length, highMonth: ranked[0] || null, lowMonth: ranked.at(-1) || null,
    years: yearScoreGroups(days), distribution: scoreDistribution(days),
    recent: recentScoreDays(days), latestMonth: latestScoreMonth(days, today)
  };
}

const TONES = [[0, '#8ea4bb'], [4, '#9aafc4'], [5, '#c5d0b8'], [6, '#f0e6c8'],
  [7, '#f7ddba'], [8, '#f1c4b5'], [9, '#d97862'], [10, '#c45c4a']];
export function scoreTone(score) {
  const n = Math.max(0, Math.min(10, Number(score) || 0));
  let i = 0;
  while (i < TONES.length - 2 && n > TONES[i + 1][0]) i++;
  const [a, ca] = TONES[i], [b, cb] = TONES[i + 1] || TONES[i];
  if (a === b) return ca;
  const t = (n - a) / (b - a), mix = (x, y) => Math.round(x + (y - x) * t);
  const hex = c => [1, 3, 5].map(k => parseInt(c.slice(k, k + 2), 16));
  const [r1, g1, b1] = hex(ca), [r2, g2, b2] = hex(cb);
  return '#' + [mix(r1, r2), mix(g1, g2), mix(b1, b2)].map(v => v.toString(16).padStart(2, '0')).join('');
}

export function calendarCells(month) {
  const start = month + '-01', offset = (new Date(start + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const [year, m] = month.split('-').map(Number), length = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return {offset, length};
}
