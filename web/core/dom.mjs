const $ = (q, root = document) => root.querySelector(q);
const $$ = (q, root = document) => [...root.querySelectorAll(q)];
const e = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const icons = {
  diary: '<path d="M6 3.5h10.5A1.5 1.5 0 0 1 18 5v15.5H7.5A1.5 1.5 0 0 1 6 19z"/><path d="M6 17h12M9.5 7.5h5M9.5 11h5"/>',
  chev: '<path d="M9.5 5l7 7-7 7"/>',
  cloud: '<path d="M7.5 18.5h9a4 4 0 0 0 .6-7.95A5.8 5.8 0 0 0 6 10a4.25 4.25 0 0 0 1.5 8.5z"/>',
  play: '<path d="M8.5 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13"/>',
  // 三条小鱼绕一圈（和 App 图标同一个形状），眼睛是挖空的。等待小标志用的也是它（public/style.css 的 --hdy-wait-mark）。
  fish: '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="' +
    'M16.8 6.9 16.8 6.6 16.8 6.2 16.7 5.8 16.6 5.4 16.4 5.1 16.1 4.7 15.7 4.4 15.3 4.1 14.9 3.8 14.4 3.6 13.9 3.4 13.3 3.3 ' +
    '12.7 3.2 12.1 3.2 11.6 3.3 11 3.5 10.5 3.7 10 3.9 9.6 4.2 9.2 4.6 8.9 5 8.6 5.4 8 5.3 7.4 5.2 6.7 5.1 5.9 5.2 5.1 5.4 ' +
    '4.3 5.8 3.5 6.4 4.4 6.4 5.1 6.6 5.8 6.9 6.4 7.3 6.9 7.7 7.4 8.2 7.9 8.7 8.3 9.3 8.8 9.9 8.8 9.4 8.8 8.9 8.8 8.4 8.8 ' +
    '7.8 8.8 7.3 8.9 6.7 9 6.1 9.4 6.2 9.9 6.3 10.3 6.4 10.6 6.5 11 6.6 11.4 6.6 11.7 6.7 12.1 6.8 12.4 6.8 12.8 6.9 13.1 ' +
    '6.9 13.4 7 13.8 7 14.1 7 14.4 7.1 14.8 7.1 15.1 7.1 15.4 7.1 15.8 7.1 16.1 7 16.5 7zM14.6 5.3a0.6 0.6 0 1 0 1.2 0a0.6 ' +
    '0.6 0 1 0 -1.2 0zM14 18.7 14.3 18.9 14.6 19.1 15 19.2 15.4 19.2 15.8 19.2 16.3 19.2 16.7 19.1 17.2 18.9 17.7 18.6 18.1 ' +
    '18.3 18.5 17.9 18.9 17.5 19.2 17 19.5 16.5 19.7 16 19.9 15.4 20 14.9 20 14.3 19.9 13.8 19.8 13.3 19.7 12.8 19.4 12.4 ' +
    '19.8 11.9 20.2 11.4 20.6 10.8 20.9 10.1 21.2 9.3 21.2 8.4 21.1 7.4 20.6 8.2 20.1 8.8 19.5 9.2 18.9 9.5 18.3 9.8 17.6 ' +
    '9.9 16.9 10 16.2 10.1 15.5 10.3 15.8 10.5 16.3 10.7 16.8 11 17.2 11.3 17.7 11.6 18.2 11.9 18.6 12.3 18.3 12.7 18 13 ' +
    '17.7 13.3 17.4 13.6 17.2 13.9 17 14.1 16.7 14.4 16.5 14.7 16.3 15 16.1 15.2 15.8 15.5 15.6 15.7 15.4 16 15.3 16.3 15.1 ' +
    '16.6 14.9 16.8 14.7 17.1 14.5 17.4 14.4 17.7 14.2 18 14.1 18.4zM15.6 18.2a0.6 0.6 0 1 0 1.2 0a0.6 0.6 0 1 0 -1.2 ' +
    '0zM5.2 10.4 4.9 10.5 4.6 10.7 4.3 11 4 11.3 3.8 11.7 3.6 12.1 3.5 12.6 3.5 13.1 3.4 13.6 3.5 14.2 3.6 14.7 3.8 15.2 4 ' +
    '15.8 4.3 16.3 4.7 16.7 5.1 17.1 5.5 17.5 6 17.8 6.5 18 7 18.1 7.5 18.2 8 18.2 8.1 18.8 8.4 19.4 8.7 20.1 9.2 20.7 9.7 ' +
    '21.3 10.5 21.8 11.4 22.1 11 21.4 10.8 20.6 10.7 19.9 10.7 19.2 10.8 18.5 11 17.9 11.2 17.2 11.5 16.5 11.8 15.9 11.4 ' +
    '16.1 10.9 16.3 10.5 16.6 10 16.9 9.5 17.2 9 17.4 8.4 17.5 8.3 17.1 8.2 16.7 8 16.3 7.9 15.9 7.8 15.6 7.7 15.2 7.5 14.9 ' +
    '7.4 14.5 7.3 14.2 7.2 13.9 7.1 13.6 6.9 13.3 6.8 13 6.7 12.7 6.5 12.4 6.4 12.1 6.2 11.8 6 11.5 5.8 11.2 5.6 10.9 5.4 ' +
    '10.7zM4 12.6a0.6 0.6 0 1 0 1.2 0a0.6 0.6 0 1 0 -1.2 0z' +
    '"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" \
height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  articles: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  chart: '<path d="M4 3v17h17M8 15l4-5 4 2 5-7"/>',
  settings: '<path d="m9 3-1 3-3 1-2 3 2 2v3l-1 2 3 3 3-1 2 2 3-1 1-3 3-1 2-3-2-2V9l1-2-3-3-3 1-2-2z"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 12 3 3 7-7"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-14 4h3m4 0h3"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  logout: '<path d="M9 4H4v16h5m5-12 4 4-4 4m-6-4h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 17v4h16v-4"/>',
  edit: '<path d="m15 4 5 5M4 20l5-1L21 7a3.5 3.5 0 0 0-5-5L4 14z"/>',
  link: '<path d="m9 15 6-6m-8 3-3 3a4 4 0 0 0 6 6l4-4m-4-10 4-4a4 4 0 0 1 6 6l-3 3"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  refresh: '<path d="M20 7a8 8 0 1 0 0 10M20 3v5h-5"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  key: '<circle cx="8" cy="8" r="5"/><path d="m12 12 9 9m-3-3 3-3m-6 0 3-3"/>',
  bulb: '<path d="M9 18h6m-5 3h4M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.6 1 2.5h6c0-.9.2-1.7 1-2.5A6 6 0 0 0 12 3z"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6m-3 0v3"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8"/>',
  // 少字版（2026-12-16）补的四个。sort 是两个箭头：亮着的那个就是现在的顺序（↓ 新的在上，↑ 旧的在上）。
  sort: '<path class="sort-new" d="M8 4v15m0 0-4-4m4 4 4-4"/><path class="sort-old" d="M16 20V5m0 0-4 4m4-4 4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.3" fill="currentColor" stroke="none"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/>' +
    '<circle cx="4.5" cy="18" r="1" fill="currentColor"/>'
};
const icon = (name, size = 17) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" \
stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.articles}</svg>`;
// 只放图标的按钮：读屏念 label，电脑悬停出 title，手机长按半秒出 tip（见 ui/icon-tip.mjs）。
// 碎碎念每条里面的按钮不要带 tip，那里长按另有用处。
const tipAttrs = (label, tip = label) => `aria-label="${e(label)}" title="${e(tip)}" data-tip="${e(tip)}"`;
// 日记、碎碎念时间轴共用的排序按钮。order 是 desc（新的在上）或 asc（旧的在上）。
const sortLabel = order => order === 'asc' ? ['旧的在上，点一下换成新的在上', '旧的在上'] : ['新的在上，点一下换成旧的在上', '新的在上'];
const sortButton = (order, attrs = '') => `<button type="button" class="icon-btn sort-btn" data-order="${order === 'asc' ? 'asc' : 'desc'}" ` +
  `${tipAttrs(...sortLabel(order))} ${attrs}>${icon('sort', 20)}</button>`;
/** 已经画好的排序按钮换方向（只改属性，不重画）。 */
function setSortButton(button, order) {
  const [label, tip] = sortLabel(order);
  button.dataset.order = order === 'asc' ? 'asc' : 'desc';
  button.setAttribute('aria-label', label); button.title = tip; button.dataset.tip = tip;
}
export {
  $,
  $$,
  e,
  icon,
  icons,
  setSortButton,
  sortButton,
  tipAttrs
};
