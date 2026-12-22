// 全局搜索的字怎么拆：网页和网站用同一份。几个词用空格隔开，每个词都要找到。
export const SEARCH_LENGTH = 60;
const TERMS = 8;
export const tidySearch = value => typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, SEARCH_LENGTH) : '';
export function searchTerms(value) {
  const words = tidySearch(value).split(' ').filter(Boolean);
  // 词太多时，后面的当成一整段来找，不悄悄丢掉。
  const kept = words.length > TERMS ? [...words.slice(0, TERMS - 1), words.slice(TERMS - 1).join(' ')] : words;
  return [...new Map(kept.map(word => [word.toLowerCase(), word])).values()];
}
/** 一共几个字（不算空格）。少于 2 个字不去问网站。 */
export const searchSize = terms => terms.reduce((sum, term) => sum + [...term].length, 0);
