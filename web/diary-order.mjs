// 日记的顺序（少字版 PR 2，2026-12-16）：两个箭头，亮的是现在的顺序，记在这台手机上。
// 进来的单子都是新的在前；旧的在上时有日期的倒过来，没日期的照旧放最后。
export const ordered = (items, order) => order === 'asc' ? [...items.filter(item => item.date).reverse(), ...items.filter(item => !item.date)] : items;
const withHit = (items, hit) => hit && !items.some(item => item.date === hit.date) ? [hit, ...items] : items;

// 记住的顺序只用在一次就拿全的结果上；没拿全时照网站的新到旧，不放排序钮。
// 「查看更多」永远只往下接，翻页过程中绝不自动重排；翻完以后要换顺序由人自己点。
// 返回的 order 是这一页实际的顺序，排序钮照它亮。

// 手机里搜到的：日记本存全了才照记住的顺序（先并上今天、去重，再排一次，最后取前 limit 篇）；
// 还没存全（正在问网站、断网）就照新到旧。
// 正在问网站时先不给「查看更多」：网站第一页回来会换掉这张单子，先展开了再缩回去，读到的位置就丢了。
export function localSearchPage({items = [], complete = false, partial = '', hit = null, order = 'desc', limit}) {
  const shown = complete ? order : 'desc', all = ordered(withHit(items, hit), shown), asking = !complete && partial === 'loading';
  return {items: all.slice(0, limit), total: all.length, next: !asking && all.length > limit ? limit : null, partial: complete ? '' : partial,
    sortable: complete, order: shown};
}
// 网站上搜到的：一次就拿全的照记住的顺序；要翻页的（found.paged）一直照网站的新到旧往下接，
// 翻完才放排序钮，人点了才换（found.order）；还没翻完不放排序钮。
export function siteSearchPage(found, hit, order) {
  const merged = withHit(found.items, hit), done = found.next == null;
  const shown = !done ? 'desc' : found.paged ? found.order || 'desc' : order;
  return {...found, items: ordered(merged, shown), sortable: done, order: shown,
    ...(found.total == null ? {} : {total: found.total + merged.length - found.items.length})};
}
