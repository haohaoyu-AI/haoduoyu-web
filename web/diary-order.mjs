// 日记的顺序（少字版 PR 2，2026-12-16）：两个箭头，亮的是现在的顺序，记在这台手机上。
// 进来的单子都是新的在前；旧的在上时有日期的倒过来，没日期的照旧放最后。
export const ordered = (items, order) => order === 'asc' ? [...items.filter(item => item.date).reverse(), ...items.filter(item => !item.date)] : items;
const withHit = (items, hit) => hit && !items.some(item => item.date === hit.date) ? [hit, ...items] : items;

// 周稿按周日混排。还有下一页时，只展示到已翻到的末条日记或月稿，避免后面的周稿抢先出现。
// 同一天沿用原有的月、周、日顺序，旧的在上时整体反转。最后一页保留全部尾行，包括只有周稿的列表。
export function diaryTimeline(items, order, page) {
  const sorted = ordered(items,order);
  if (!page?.more) return sorted;
  const day = page.days.at(-1)?.date;
  let end = sorted.length;
  while (end && !sorted[end-1].monthly && sorted[end-1].date !== day) end--;
  // 月末恰好是周日（或本月、本周都算今天），同一天的周稿和月稿一起显示。
  if (end && sorted[end]?.date === sorted[end-1].date) end++;
  return sorted.slice(0,end);
}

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
