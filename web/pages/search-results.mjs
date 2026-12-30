// 全局搜索的样子：输入框、分组的结果和各种状态。逻辑在 web/site-search.mjs。
import {e, icon} from '../core/dom.mjs';
import {bjtDate} from '../core/format.mjs';
import {searchExcerpt, itemKey, markWords, matchesAny} from '../core/search-match.mjs';
import {SEARCH_LENGTH} from '../../shared/search-terms.mjs';

export const SHOWN = 6;
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export function searchDay(date, today = bjtDate()) {
  if (date === today) return '今天';
  const day = `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
  return date.slice(0, 4) === today.slice(0, 4) ? `${day} ${WEEK[new Date(date + 'T00:00:00Z').getUTCDay()]}` : date.slice(0, 4) + '年' + day;
}
const isTodo = item => ['todo', 'future', 'template'].includes(item.source);
export function searchGroups(items) {
  return [
    ['todo', '待办', items.filter(isTodo)],
    ['note', '碎碎念', items.filter(item => !isTodo(item) && !item.idea)],
    ['idea', '想法池', items.filter(item => item.idea)],
  ].filter(([, , rows]) => rows.length);
}
function resultDay(item) {
  if (item.source === 'future') return '未来待办';
  if (item.source === 'template') return '常用';
  return `<time datetime="${e(item.date)}">${e(searchDay(item.date))}</time>`;
}
function resultRow(item, terms) {
  const inNote = item.note && matchesAny(item.note, terms);
  const meta = [resultDay(item), item.completed ? '已完成' : '', item.category === 'work' ? '工作' : ''].filter(Boolean).join(' · ');
  return `<li><button type="button" class="gs-row${item.completed ? ' is-done' : ''}" data-action="search-result" data-key="${e(itemKey(item))}">
<span class="gs-text">${markWords(searchExcerpt(item.text, terms, {cut: item.cut}), terms)}</span>${inNote ?
    `<span class="gs-note">备注：${markWords(searchExcerpt(item.note, terms, {size: 70, lead: 16}), terms)}</span>` : ''}
<span class="gs-meta">${meta}</span></button></li>`;
}
function resultGroup([id, label, rows], view) {
  const all = view.open.has(id), shown = all ? rows : rows.slice(0, SHOWN);
  return `<section class="gs-group" aria-labelledby="gs-${id}"><h3 id="gs-${id}">${label}<span>${rows.length}</span></h3>
<ul>${shown.map(item => resultRow(item, view.terms)).join('')}</ul>${shown.length < rows.length ?
    `<button type="button" class="gs-more" data-action="search-expand" data-group="${id}">还有 ${rows.length - shown.length} 条${label}</button>` : ''}</section>`;
}
function elsewhere(view) {
  const links = [view.diary && ['diary', 'diary', '在日记里搜'], view.recordings && ['recordings', 'mic', '在录音库里搜']].filter(Boolean);
  if (!links.length) return '';
  return `<section class="gs-group" aria-labelledby="gs-else"><h3 id="gs-else">日记和录音</h3><ul>${links.map(([to, glyph, label]) =>
    `<li><button type="button" class="gs-row gs-link" data-action="search-elsewhere" data-to="${to}" data-key="to:${to}">${icon(glyph, 18)}
<span class="gs-text">${label}「${e(view.q)}」</span>${icon('chev', 16)}</button></li>`).join('')}</ul></section>`;
}
const tryAgain = '<button type="button" class="btn small" data-action="search-again">再试一次</button>';
/** 结果上面那一行：正在找、找了多少、是不是只搜了这台设备。 */
export function searchStatus(view, count) {
  if (view.phase === 'empty') return '';
  if (view.phase === 'short') return count ? '只搜了这台设备上的，多写一个字再搜全部' : '再多写一个字';
  if (view.phase === 'offline') return `只搜了这台设备上的${count ? `，${count} 条` : ''}`;
  if (view.phase === 'error') return `${e(view.message || '网站没答上来')}。只搜了这台设备上的`;
  if (view.phase === 'wait') return count ? `这台设备上有 ${count} 条，正在找更早的…` : '正在找…';
  return count ? `${view.more ? '先找到' : '共'} ${count} 条` : '';
}
export function searchBody(view, items) {
  if (view.phase === 'empty') return view.example ?
    '<p class="gs-hint"><button type="button" class="btn" data-search-submit>搜索这组词</button></p>' :
    '<p class="gs-hint">试试 <button type="button" class="btn text" data-search-example>读书 笔记</button></p>';
  const failed = ['offline', 'error'].includes(view.phase), busy = view.phase === 'wait';
  const none = !items.length && !busy && !(view.phase === 'short' && !view.oneWord) ?
    `<p class="gs-hint">没有找到「${e(view.q)}」${view.more || failed ? '，更早的还没搜' : ''}</p>` : '';
  const older = view.more && !failed ?
    `<button type="button" class="btn gs-older" data-action="search-older" data-key="older" aria-disabled="${busy}">${busy ? '正在找…' : '再找更早的'}</button>` : '';
  return searchGroups(items).map(rows => resultGroup(rows, view)).join('') + none +
    (failed ? `<p class="gs-again">${tryAgain}</p>` : '') + older + elsewhere(view);
}
/** 输入框放在弹窗标题那一行，旁边就是关闭。 */
export const searchField = `<div class="gs-field" role="search">${icon('search', 20)}
<input id="gs-input" type="search" maxlength="${SEARCH_LENGTH}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"
aria-label="搜待办、碎碎念和想法" aria-controls="gs-results" placeholder="搜待办、碎碎念、想法"></div>`;
export const searchPanel = `<p id="gs-status" class="gs-status" role="status" aria-live="polite"></p><div id="gs-results" class="gs-results"></div>`;
