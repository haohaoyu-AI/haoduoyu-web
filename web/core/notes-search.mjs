// 在放大镜里认明确说出的条件。保留剩下的词，仍按原来的空格分词、逐字匹配。
import {dailyNotesToday, validDailyNotesDate} from './daily-notes-state.mjs';
import {itemKey, matchesAll, searched} from './search-match.mjs';
import {labelMatches} from '../note-label-pins.mjs';
import {searchTerms, tidySearch} from '../../shared/search-terms.mjs';

const dayMs = 86400000;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const two = n => String(n).padStart(2,'0');
const monthNumbers = ['一','二','三','四','五','六','七','八','九','十','十一','十二'];
const datePattern = new RegExp(
  String.raw`(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?!\d)|(?:(\d{4}年|前年|去年|今年)\s*)?(\d{1,2}|[一二三四五六七八九十]{1,2})月(?:(\d{1,2})[号日])?|\d{4}年|前年|去年|今年` +
  String.raw`|上个?月|这个?月|本月|上周|本周|这周|上星期|这星期|最?近\s*(\d{1,3})\s*天|前天|昨天|今天`, 'u');
function calendarRange(text, today) {
  const year = Number(today.slice(0,4)), month = Number(today.slice(5,7));
  const ms = Date.parse(today + 'T00:00:00Z');
  const date = text.match(datePattern);
  if (!date) return null;
  const [raw,y,m,d,cnYear,cnMonth,cnDay,days] = date;
  let start, end;
  if (days || /天$/.test(raw)) {
    const offset = days ? 0 : ['今天','昨天','前天'].indexOf(raw);
    end = iso(ms - offset * dayMs);
    start = iso(ms - (offset + (days ? Number(days) - 1 : 0)) * dayMs);
  } else if (/周|星期/.test(raw)) {
    const monday = ms - ((new Date(ms).getUTCDay()+6)%7 + (raw.startsWith('上') ? 7 : 0)) * dayMs;
    start = iso(monday); end = iso(monday + 6 * dayMs);
  } else {
    const yearPart = cnYear || raw;
    let yyyy = y || (/^\d{4}年/.test(yearPart) ? yearPart.slice(0,4) : year - (yearPart === '去年' ? 1 : yearPart === '前年' ? 2 : 0));
    let mm = m || cnMonth;
    if (/^(上|这|本)个?月$/.test(raw)) {
      mm = month - (raw.startsWith('上') ? 1 : 0);
      if (!mm) { yyyy--; mm = 12; }
    }
    if (!mm) { start = yyyy + '-01-01'; end = yyyy + '-12-31'; }
    else {
      if (!/^\d+$/.test(mm)) mm = monthNumbers.indexOf(mm) + 1;
      const prefix = yyyy + '-' + two(mm) + '-';
      start = prefix + two(d || cnDay || 1);
      if (!validDailyNotesDate(start)) return {invalid:true};
      const last = new Date(start + 'T00:00:00Z');
      last.setUTCMonth(last.getUTCMonth()+1, 0);
      end = d || cnDay ? start : iso(last);
    }
  }
  if (!validDailyNotesDate(start) || !validDailyNotesDate(end) || end < start) return {invalid:true};
  return {raw, start, end};
}

export function noteSearchQuery(input, today = dailyNotesToday(), known = []) {
  let text = tidySearch(input), label = '';
  const first = /(?:第一次|首次|最早)提[到及]/.test(text);
  if (first) text = text.replace(/(?:我(?:是)?(?:什么时候)?)?(?:第一次|首次|最早)提[到及](?:过|了)?的?/, ' ')
    .replace(/(?:是?在?什么时候|是?在?哪一?天)?[？?。]*$/, '');
  text = text.replace(/(?:[#＃]|标签\s*[:：]\s*)(?:[「“"]([^」”"]+)[」”"]|([^\s#＃,，。！？]+))[#＃]?/u,
    (_,quoted,plain) => { label = quoted || plain; return ' '; });
  const range = calendarRange(text, today);
  if (range?.invalid) return null;
  let start = range?.start || '', end = range?.end || '';
  if (range) {
    const at = text.indexOf(range.raw), after = text.slice(at + range.raw.length);
    const rest = after.replace(/^\s*(?:到|至|~|～|—)\s*/, '');
    const through = after !== rest && calendarRange(rest,
      /^(?:\d{1,2}|[一二三四五六七八九十]{1,2})月/.test(rest) ? start : today);
    if (through?.invalid) return null;
    if (through && rest.startsWith(through.raw)) {
      if (through.end < start) return null;
      end = through.end;
      text = text.slice(0, at) + ' ' + rest.slice(through.raw.length);
    } else text = text.replace(range.raw, ' ');
  }
  text = text.trim().replace(/^(?:请)?(?:帮我)?(?:找一下|找找|查一下|搜索|搜一下|查找)\s*/, '')
    .replace(/^(?:我在|在)\s+(?:的)?\s*|^的\s*/, '').trim();
  if (!label) {
    text = text.replace(/(?:^|\s)(?:[「“"]([^」”"]+)[」”"]|([^\s，,]+?))的?\s*标签(?:里|下|中)?(?:的)?/u,
      (_,quoted,plain) => { label = quoted || plain; return ' '; });
  }
  if (!label && range) {
    const [name, ...rest] = text.split(' ');
    if (rest.length && ['生活','工作', ...known].includes(name)) { label = name; text = rest.join(' '); }
  }
  if (!range && !label && !first) return null;
  const words = text.trim().replace(/^(?:里的|下的|中的|的)?(?:碎碎念)?\s*(?:(?:关于|包含|提到|记录)(?:过|了)?(?:的)?)?\s*/, '')
    .replace(/[，,。？?]+$/u, '').replace(/^[「“"](.+)[」”"]$/, '$1').trim();
  if (!range && !label && !words || [...label].length > 32 || label !== label.trim()) return null;
  return {start, end, label, first, words};
}

// 取消一个条件时只改对应字段。余下的词可能也像日期或标签，不要再把它当条件解析一次。
export function withoutNoteFilter(query, key) {
  const next = {...query};
  if (key === 'date') next.start = next.end = '';
  if (key === 'label') next.label = '';
  if (key === 'first') next.first = false;
  const {start,end,label,first,words} = next;
  const date = start === end ? start : start + ' 至 ' + end;
  const tag = label && '#' + (/\s/.test(label) ? '「' + label + '」' : label);
  const active = start || label || first && words;
  return {text:active ? [date,tag,first && '第一次提到',words].filter(Boolean).join(' ') : words, query:active ? next : null};
}

const chronological = (a,b) => a.date.localeCompare(b.date) || String(a.created_at || '').localeCompare(b.created_at || '') ||
  itemKey(a).localeCompare(itemKey(b));
export function noteSearchResults({noteQuery, local, remote, edges}, labelsOf) {
  const {start, end, first, label, words} = noteQuery, terms = searchTerms(words);
  const found = new Map();
  for (const [key,item] of remote) if (!local?.held.has(key)) found.set(key,item);
  for (const item of local?.rows || []) {
    if (!['life','work','legacyLife','legacyWork'].includes(item.source) || start && (item.date < start || item.date > end)) continue;
    const key = itemKey(item), edge = edges[item.source];
    if (!local.held.has(key) && (found.has(key) || edge === null || edge && (first || searched(item, edges)))) continue;
    if (label && !labelMatches(labelsOf(item), label) || terms.length && !matchesAll(item.text, terms)) continue;
    found.set(key, item);
  }
  const sorted = [...found.values()].sort(chronological);
  return first ? sorted.slice(0, 1) : sorted.reverse();
}

// 正向查找时，只需接着翻还可能有更早结果的来源。同一天要比到创建时间。
export function earlierNoteSources(next, best) {
  if (!best) return next;
  return Object.fromEntries(Object.entries(next).filter(([, [date, created]]) =>
    date < best.date || date === best.date && created && created <= best.created_at));
}
