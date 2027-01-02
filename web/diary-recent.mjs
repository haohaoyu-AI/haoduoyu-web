import {shiftDate} from './diary-data.mjs';

export const RECENT_DAYS = 30;

/** 返回 from 到 to（含两端）覆盖的所有 YYYY-MM 月份，升序去重。 */
export function monthsBetween(from, to) {
  if (!from || !to || from > to) return [];
  let year = Number(from.slice(0,4)), month = Number(from.slice(5,7));
  const endYear = Number(to.slice(0,4)), endMonth = Number(to.slice(5,7));
  const out = [];
  while (year < endYear || year === endYear && month <= endMonth) {
    out.push(`${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}`);
    month++;
    if (month > 12) { month = 1; year++; }
  }
  return out;
}

/** 北京时间含今天滚动 N 天（默认 30 天）：[shiftDate(today, -(days - 1)), today]。 */
export function recentWindow(today, days = RECENT_DAYS) {
  const span = Math.max(RECENT_DAYS, Math.floor(Number(days) || RECENT_DAYS));
  const from = shiftDate(today, -(span - 1));
  return {from, to:today, days:span, months:monthsBetween(from, today)};
}

/** 列表里除「今天」外的过去日期是否落在最近窗口内。 */
export function inRecentWindow(date, from, today) {
  return typeof date === 'string' && date >= from && date < today;
}

/** 窗口之前是否还有更早的日记、录音、心灵交流或月小结。 */
export function hasOlderInRecent(from, {datedRows = [], voiceDays = [], heartDays = [], monthlyMonths = []} = {}) {
  if (!from) return false;
  if (datedRows.some(row => row.date && row.date < from)) return true;
  if (voiceDays.some(date => date && date < from)) return true;
  if (heartDays.some(date => date && date < from)) return true;
  const fromMonth = from.slice(0,7);
  if (monthlyMonths.some(month => month && month < fromMonth)) return true;
  return false;
}

/** 按需向前翻：默认再向前扩 30 天；若中间有空白档期，直接扩到下一条更早记录所在段，避免点一次什么也没露出来。 */
export function expandRecentDays(currentDays, today, olderDates = []) {
  const next = Math.max(RECENT_DAYS, Math.floor(Number(currentDays) || RECENT_DAYS)) + RECENT_DAYS;
  const nextFrom = shiftDate(today, -(next - 1));
  const before = olderDates.filter(d => typeof d === 'string' && d < shiftDate(today, -(currentDays - 1)));
  if (!before.length) return next;
  const newestOlder = before.reduce((max, d) => d > max ? d : max, '');
  if (!newestOlder || newestOlder >= nextFrom) return next;
  const diff = Math.round((Date.parse(today) - Date.parse(newestOlder)) / 86400000);
  return Math.max(next, diff + 1);
}
