// 目录的层级：卷、章、节。只整理标题，不碰章节怎么切、段落怎么编号，旧笔记和进度都靠那个。
// 排好的目录是一行一条 {title, chapter, level}，chapter 是正文里的第几章，level 从 0 起。分不出层级的不给，照旧平铺。
const number = '[〇○零一二三四五六七八九十百千万萬亿億两兩廿卅壹贰叁肆伍陆柒捌玖拾佰仟\\d０-９\\s]+'
const apart = '(?=$|[\\s：:·—\\-、.．（(《【「])'
const pattern = text => new RegExp('^[【［\\[《]?(?:' + text + ')', 'iu')
// 数字越小越靠外。「第三部手机」「第一篇文章」不是分卷，后面要断开才算；「第一卷风起」常连着写，不用断开。
const ranks = [
  [1, pattern('第' + number + '部(?:分|曲)?' + apart + '|book\\s+(?:[ivxlcdm]+|\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\b')],
  [2, pattern('第' + number + '卷|卷' + number.replace('\\s', '') + apart + '|[上中下前后後][卷部篇册冊编編]' + apart + '|part\\s+(?:[ivxlcdm]+|\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\b')],
  [3, pattern('第' + number + '[篇集幕编編辑輯]' + apart)],
  [4, pattern('第' + number + '[章回话話]|chapter\\s+(?:[ivxlcdm]+|\\d+)\\b')],
  [5, pattern('第' + number + '[节節]')],
]
const chapterRank = 4
const closing = /^(?:后记|後記|跋|附录|附錄|致谢|致謝|参考文献|參考文獻)/u
export const rankOf = title => ranks.find(([, form]) => form.test(title))?.[0] ?? null

// 有的 TXT 每一章都把卷名写在前面：「第一卷 风起 第三章 开端」。
const inner = new RegExp('[\\s·:：—-]+(?=第' + number + '[卷部篇集章回话話节節])', 'u')
function pieces(title) {
  const parts = title.split(inner).filter(Boolean)
  const order = parts.map(rankOf)
  return parts.length > 1 && order.every((rank, i) => rank && (!i || rank > order[i - 1])) && order[0] < chapterRank ? parts : [title]
}
// 连着的几行标题里，从里往外挑出一层套一层的那几行：「第一卷 · 第一章」。夹在中间、下面没有正文的标题不单列。
function chain(titles) {
  const parts = titles.flatMap(pieces)
  const out = [parts.at(-1)]
  let least = rankOf(out[0]) ?? chapterRank
  for (let i = parts.length - 2; i >= 0; i--) {
    const rank = rankOf(parts[i])
    if (rank && rank < least) {
      out.unshift(parts[i])
      least = rank
    }
  }
  return out.length > 1 ? out : [titles.join(' · ')]
}

/** 按标题分层。heads 是有标题的那些章：{chapter, titles, empty}，titles 是连着的几行标题，empty 说这一条下面没有自己的正文。 */
export function layByTitle(heads) {
  const out = []
  const open = []
  const close = rank => { while (open.length && open.at(-1).rank >= rank) open.pop() }
  for (const { chapter, titles, empty = false } of heads) {
    const parts = chain(titles)
    for (const [i, title] of parts.entries()) {
      const rank = rankOf(title)
      const last = i === parts.length - 1
      if (!last && open.some(o => o.rank === rank && o.title === title)) {
        close(rank + 1)
        continue
      }
      close(rank ?? (closing.test(title) ? 0 : chapterRank))
      out.push({ title, chapter, level: open.length, empty: empty && last })
      if (rank) open.push({ rank, title })
    }
  }
  return out
}

// 去掉没有正文、下面也没有东西的，卷名没有正文时指向它下面第一章，层级接紧。
function tidy(rows) {
  const kept = []
  for (let i = rows.length - 1; i >= 0; i--) {
    const next = kept.at(-1)
    if (!rows[i].empty) kept.push(rows[i])
    else if (next && next.level > rows[i].level && rows[i].title) kept.push({ ...rows[i], chapter: next.chapter })
  }
  const depth = []
  return kept.reverse().map(({ title, chapter, level }) => {
    while (depth.length && depth.at(-1) >= level) depth.pop()
    depth.push(level)
    return { title, chapter, level: depth.length - 1 }
  })
}
// 目录里没提到的章（太长被分成几段的、版权页之类）补在前一条后面，一章也不少。
function fill(rows, chapters) {
  const last = new Map(rows.map((row, i) => [row.chapter, i]))
  const out = []
  const missing = (from, level) => {
    for (let i = from; i < chapters.length && !last.has(i); i++) out.push({ title: chapters[i].title, chapter: i, level })
  }
  missing(0, 0)
  for (const [i, row] of rows.entries()) {
    out.push(row)
    if (last.get(row.chapter) === i) missing(row.chapter + 1, rows[i + 1]?.level > row.level ? row.level + 1 : row.level)
  }
  return out
}
const layered = rows => rows.some(row => row.level > 0)

/** TXT：标题自己写着第几卷、第几章。 */
export function titleToc(heads, chapters) {
  const rows = tidy(layByTitle(heads))
  return layered(rows) ? fill(rows, chapters) : undefined
}
/** EPUB：书里带的目录。links 按书里的先后：{title, chapter, level, empty}。只有一层时，再按标题认一次卷。 */
export function linkToc(links, chapters) {
  const named = links.filter(link => link.title)
  let rows = tidy(named)
  if (!layered(rows)) rows = tidy(layByTitle(named.map(({ title, chapter, empty }) => ({ chapter, titles: [title], empty }))))
  return layered(rows) ? fill(rows, chapters) : undefined
}
/** 图片书、PDF：只列目录里有的，不按页补齐。每页一条的等于没有目录。 */
export function pageToc(links, pages) {
  let rows = tidy(links.filter(link => link.title))
  if (!layered(rows)) rows = tidy(layByTitle(rows.map(({ title, chapter }) => ({ chapter, titles: [title] }))))
  return rows.length > 1 && (layered(rows) || rows.length < pages * 0.8) ? rows : null
}
