import {e,icon} from './core/dom.mjs';
import {validDailyNotesDate} from './core/daily-notes-state.mjs';

// 北京业务日已经是日历日期。在 UTC 里做日历运算，不受手机时区或夏令时影响。
// 上月拼出相同日号再做精确匹配，3 月 31 日不能被 JS 自动进位到 3 月 3 日。
export function revisitDates(today, rows) {
  if (!validDailyNotesDate(today)) return [];
  const pastWeek = new Date(Date.parse(today) - 7 * 86400000).toISOString().slice(0,10);
  const month = new Date(today.slice(0,7)+'-01');
  month.setUTCMonth(month.getUTCMonth()-1);
  const pastMonth = month.toISOString().slice(0,7)+today.slice(7);
  const days = new Map();
  for (const row of rows) {
    const date = row.date;
    if (typeof date !== 'string' || date >= today) continue;
    const label = date === pastWeek ? '上周' : date === pastMonth ? '上月' :
      date.slice(4) === today.slice(4) ? date.slice(0,4) : '';
    if (!label || !validDailyNotesDate(date)) continue;
    // 与日记列表一致，同日多篇先预览主篇，点开仍看整天。
    const former = days.get(date);
    if (!former || (/^补记 /.test(former.row.title) && !/^补记 /.test(row.title))) {
      days.set(date,{date,label,row});
    }
  }
  return [...days.values()].sort((a,b)=>b.date.localeCompare(a.date));
}

export function revisitStrip(days, selected, story) {
  if (!days.length) return '';
  const expanded = Boolean(selected);
  const current = days.find(d=>d.date===selected) || days[0];
  const button = `<button type="button" class="dj-memory-head" data-dj="revisit" aria-expanded="${expanded}">
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"
      stroke-linecap="round" stroke-linejoin="round"><path d="M3 5v5h5M3 10a9 9 0 1 1 2 8m7-11v5l3 2"/></svg>
    时光回顾<span></span><small>${days.length} 天</small>${icon('chev',14)}</button>`;
  if (!expanded) return `<section class="dj-memories">${button}</section>`;
  const {date} = current;
  const number = days.indexOf(current);
  const step = (delta, name) => `<button type="button" data-dj="recall" data-step="${delta}" data-date="${days[number + delta]?.date || ''}"
    aria-label="${name}" ${days[number + delta] ? '' : 'disabled'}>${icon('chev',14)}</button>`;
  const points = days.map(d=>`<button type="button" data-dj="recall" data-date="${d.date}"
    aria-label="${d.date} ${d.label}" aria-pressed="${d.date === date}" tabindex="${d.date === date ? 0 : -1}">${d.label}<i></i></button>`).join('');
  return `<section class="dj-memories is-open">${button}
    <div class="dj-memory-rail" role="group" aria-label="选择回顾日期">
      ${step(-1,'查看较近的日期')}<div class="dj-memory-points">${points}</div>${step(1,'查看更早的日期')}
    </div>
    <button type="button" class="dj-memory-story" data-dj="day" data-date="${date}">
      <span><strong>${e(story.title || '无标题')}</strong><time datetime="${date}">${date.replaceAll('-','.')}</time></span>
      ${story.preview ? `<span class="dj-memory-preview">${e(story.preview)}</span>` : ''}
      <small>读全文 ${icon('chev',12)}</small>
    </button></section>`;
}

// 原生按钮本身处理回车和空格。方向键沿可读日期移动，避免遍历没有日记的年份。
export function revisitKey(event) {
  const node = event.target.closest?.('.dj-memory-points button');
  if (!node || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const points = node.parentElement;
  const targets = {Home:points.firstElementChild,End:points.lastElementChild,
    ArrowLeft:node.previousElementSibling || points.lastElementChild, ArrowRight:node.nextElementSibling || points.firstElementChild};
  if (!Object.hasOwn(targets,event.key)) return;
  event.preventDefault();
  targets[event.key].click();
}

// 只移动时间轴，不让 scrollIntoView 带动整张日记列表上下滚。
export function restoreRevisit(root, focus) {
  const point = root.querySelector('.dj-memory-points [aria-pressed="true"]');
  if (point) {
    const rail = point.parentElement;
    const {left,width} = point.getBoundingClientRect();
    const bounds = rail.getBoundingClientRect();
    if (left < bounds.left || left + width > bounds.right) rail.scrollLeft += left - bounds.left - (bounds.width - width)/2;
  }
  if (!focus) return;
  let target = point;
  if (focus === 'head') target = root.querySelector('.dj-memory-head');
  if (focus === 'story') target = root.querySelector('.dj-memory-story');
  if (focus === '-1' || focus === '1') target = root.querySelector(`[data-dj="recall"][data-step="${focus}"]:not(:disabled)`) || point;
  target?.focus({preventScroll:true});
}

export function revisitFocus(node) {
  if (!node?.closest?.('.dj-memories')) return;
  if (node.matches('.dj-memory-head')) return 'head';
  if (node.matches('.dj-memory-story')) return 'story';
  return node.dataset.step || 'point';
}
