// 日记的顺序（少字版 PR 2，2026-12-16）：两个箭头，亮的是现在的顺序，记在这台手机上。
// 进来的单子都是新的在前；旧的在上时有日期的倒过来，没日期的照旧放最后。
export const ordered = (items, order) => order === 'asc' ? [...items.filter(item => item.date).reverse(), ...items.filter(item => !item.date)] : items;
const withHit = (items, hit) => hit && !items.some(item => item.date === hit.date) ? [hit, ...items] : items;

// 手机里搜到的：先并上今天、去重，再排一次，最后取前 limit 篇；「查看更多」只往后接，不往前插。
export function localSearchPage({items = [], complete = false, partial = '', hit = null, order = 'desc', limit}) {
  const all = ordered(withHit(items, hit), order);
  return {items: all.slice(0, limit), total: all.length, next: all.length > limit ? limit : null, partial: complete ? '' : partial, sortable: true};
}
// 网站上搜到的：还没翻完时只有前几页，倒过来也不是最旧的，这时不排、不放排序按钮。
export function siteSearchPage(found, hit, order) {
  const merged = withHit(found.items, hit), sortable = found.next == null;
  return {...found, items: sortable ? ordered(merged, order) : merged, sortable,
    ...(found.total == null ? {} : {total: found.total + merged.length - found.items.length})};
}
