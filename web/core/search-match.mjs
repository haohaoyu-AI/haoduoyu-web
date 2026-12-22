// 全局搜索里只管字的那部分：对得上没有、截哪一段、哪几个字标出来。不碰页面，也不联网。
import {e} from './dom.mjs';

// 逐字变小写，长度不变，这样找到的位置在原文里也对得上。
const lower = text => [...String(text ?? '')].map(char => {
  const small = char.toLowerCase();
  return small.length === char.length ? small : char;
}).join('');
export const matchesAll = (text, terms) => {
  const small = lower(text);
  return terms.length > 0 && terms.every(term => small.includes(lower(term)));
};
export const matchesAny = (text, terms) => terms.some(term => lower(text).includes(lower(term)));
/** 太长就截第一个命中前后那一段，换行变空格。cut：开头本来就已经被截掉了。 */
export function searchExcerpt(text, terms, {size = 110, lead = 24, cut = false} = {}) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim(), chars = [...flat];
  if (chars.length <= size) return (cut ? '…' : '') + flat;
  const small = lower(flat), places = terms.map(term => small.indexOf(lower(term))).filter(at => at >= 0);
  const at = places.length ? [...flat.slice(0, Math.min(...places))].length : 0;
  const from = Math.max(0, Math.min(at - lead, chars.length - size));
  return (from || cut ? '…' : '') + chars.slice(from, from + size).join('').trim() + (from + size < chars.length ? '…' : '');
}
/** 找到的字包上 <mark>，其余照样转义。 */
export function markWords(text, terms) {
  const source = String(text ?? ''), small = lower(source), spans = [];
  for (const term of terms.map(lower).filter(Boolean)) {
    for (let at = small.indexOf(term); at >= 0; at = small.indexOf(term, at + term.length)) spans.push([at, at + term.length]);
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let html = '', end = 0;
  for (const [from, to] of spans) {
    if (to <= end) continue;
    const start = Math.max(from, end);
    html += e(source.slice(end, start)) + `<mark>${e(source.slice(start, to))}</mark>`;
    end = to;
  }
  return html + e(source.slice(end));
}
const newerFirst = (a, b) => a < b ? 1 : a > b ? -1 : 0;
export const itemKey = item => item.source + ':' + item.id;
export const itemDay = item => item.date || String(item.created_at || '').slice(0, 10);
const pageKey = item => item.source.startsWith('legacy') ? [item.date] :
  ['future', 'template'].includes(item.source) ? [item.created_at, item.id] : [item.date, item.created_at, item.id];
// 网站已经翻过的那一段：新到旧排，排在 edge 那条（含）前面的都翻过了；edge 是 null 就是全翻完了。
export function searched(item, edges) {
  if (!Object.hasOwn(edges, item.source)) return false;
  const edge = edges[item.source];
  if (!edge) return true;
  const key = pageKey(item).map(value => String(value ?? '')), at = key.findIndex((value, index) => value !== edge[index]);
  return at < 0 || key[at] > edge[at];
}
/**
 * 手机里的和网站的合在一起。还没传上去的改动（held）以手机里的为准；网站翻过的那一段里网站说没有，手机里的旧副本就不算。
 * 同样字的未来待办（每周 N 次会有好几条）只留一条。新的在前。
 */
export function mergeResults({local = {rows: [], held: new Set()}, remote = [], edges = {}, terms}) {
  const found = new Map();
  for (const item of remote) if (!local.held.has(itemKey(item))) found.set(itemKey(item), item);
  for (const item of local.rows) {
    const key = itemKey(item);
    if (!matchesAll(item.text + '\n' + (item.note || ''), terms)) continue;
    if (local.held.has(key) || !found.has(key) && !searched(item, edges)) found.set(key, item);
  }
  const same = new Set();
  return [...found.values()].sort((a, b) => newerFirst(itemDay(a), itemDay(b)) || newerFirst(a.created_at || '', b.created_at || ''))
    .filter(item => {
      if (item.source !== 'future') return true;
      const words = JSON.stringify([item.text, Boolean(item.completed)]);
      return !same.has(words) && Boolean(same.add(words));
    });
}
