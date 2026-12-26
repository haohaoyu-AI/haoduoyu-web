// Only the original literary text is redistributed. The two mirror formats
// have different headers (and sometimes different Unicode compositions).
const start = /^\*\*\* START OF (?:THIS|THE) PROJECT GUTENBERG EBOOK [^\n]+\*\*\*[ \t]*$/im
const end = /^\*\*\* END OF (?:THIS|THE) PROJECT GUTENBERG EBOOK [^\n]+\*\*\*[ \t]*$/im

export function extractBody(text, number) {
  const raw = text.replace(/\r\n?/g, '\n')
  const opening = start.exec(raw.slice(0, 8192))
  const closing = end.exec(raw)
  if (!opening || !closing || opening.index >= closing.index) throw new Error('书源缺少首尾标记')
  const header = raw.slice(0, opening.index)
  const found = /\[ebook #(\d+)\]/i.exec(header) || /EBOOK (\d+) \*\*\*/i.exec(opening[0])
  if (found?.[1] !== String(number)) throw new Error('书源编号不符')
  const body = raw.slice(opening.index + opening[0].length, closing.index)
    .split(/^End of (?:the )?Project Gutenberg/im, 1)[0]
    .trim().normalize('NFC')
  if (!body || /project gutenberg|\0/i.test(body)) throw new Error('书源正文格式有误')
  return body
}

export async function fingerprint(body) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

// Certain older transcriptions wrap prose at a fixed number of columns.
// A blank line, indentation, short line, or heading ends the previous run.
// Verse is excluded so that its original line breaks survive.
const wrappedProse = new Set([
  24264, 23950, 23962, 23863, 25192, 24226, 25376, 23817, 24137, 27292, 23835, 25225,
  23949, 25248, 30460, 23876, 25365, 25362, 23850, 24136, 25245, 24239, 25168
])
const numberTitle = /^第[〇○零一二三四五六七八九十百\d]+[卷回章篇幕](?:[ \t　：:]|$)/u

function reflow(text) {
  const output = []
  let wrap = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || /^-{4,}$/.test(line)) {
      wrap = false
      continue
    }
    const heading = numberTitle.test(line) || /^楔子[ \t　]/.test(line)
    if (wrap && !heading && !/^\s/u.test(raw)) output[output.length - 1] += line
    else output.push(line)
    wrap = !heading && raw.length >= 25 && raw.length <= 46
  }
  return output.join('\n')
}

// Preserve wording while adapting an edition's headings to the TXT reader.
export function formatBook(body, number) {
  let text = body.replace(/^(?:Produced by [^\n]*|Language: Chinese)\n+/i, '')
  if ([30460, 43009, 52276].includes(number)) {
    text = text.replace(/^Title:[^\n]+\n+Author:[^\n]+\n+/, '')
  }
  if (number === 24264) {
    // Chapter titles 3–11 were separated by rules. Chapter 45 has a repeated title.
    text = text.replace(/^-{4,}$/gm, '')
      .replace(/^(第[一二三四五六七八九十]+回)\s*\n\s*([^\n]{10,24})$/gm, '$1　$2')
      .replace(/^(第四十五回[^\n]+)\s+\1$/m, '$1')
  }
  if (number === 52323) {
    text = text.slice(text.indexOf('\n001\n') + 1)
      .replace(/^(\d{3})\s+([^\d]+?)\n作者：/gm, (_, n, title) =>
        '第' + n + '篇　' + title.replaceAll('\n', '') + '\n作者：')
  }
  if (number === 51828) {
    let volume = ''
    let story = 0
    text = text.replace(/^卷([一二三四五六七八九十]+)$|^〈([^〉\n]+)〉$/gm, (_, part, title) => {
      if (part) {
        volume = '卷' + part
        return ''
      }
      return '第' + (++story) + '篇　' + volume + ' · ' + title
    })
  }
  if (number === 23839) text = text.slice(text.indexOf('學而第一'))
  if ([23839, 23864, 24047, 25365].includes(number)) {
    text = text.replace(/^(\S{1,5})第([一二三四五六七八九十]+)$/gm, '第$2篇　$1')
  }
  let section = 0
  const heading = title => '第' + (++section) + '篇　' + title
  if (number === 24226) {
    text = text.replace(/^史記\n+司馬遷著\n+本紀\n+/, '').replace(/^史記 (.+)$/gm, (_, title) => heading(title))
  }
  if (number === 23835) text = text.replace(/^隋唐演義\n+/, '')
  if (number === 23817) text = text.replace(/^閱微草堂筆記\n+紀曉嵐 著\n+/, '')
  if (number === 23876) text = text.replace(/^徐霞客遊記\n+徐霞客著\n+/, '')
  if (number === 24136) text = text.replace(/^左傳\n+左丘明著\n+/, '')
  if (number === 23949) text = text.replace(/^茶經\/唐 陸羽\n+/, '')
  if (number === 23873) {
    text = text.replace(/^國風\n+周南\n+1\. +/, '第1篇　國風 · 周南 · ')
      .replace(/^(\d+) *\. +/gm, '第$1篇　')
  }
  if (number === 24028) text = text.replace(/^東坡樂府卷([一二三])/gm, '第$1卷　')
  if (number === 43009) text = text.replace(/^古詩十九首之([一二三四五六七八九十]+)/gm, '第$1篇　')
  if (number === 52276) text = text.replace(/^第([一二三四])折$/gm, '第$1幕')
  if (number === 30460) text = text.replace(/^出師表 \/ 諸葛亮\n+/, '').replace(/^[前後]出師表$/gm, heading)
  if (number === 23876) text = text.replace(/^\S{1,8}日記\S{0,4}$/gm, heading)
  if (number === 24136) text = text.replace(/^\S公\S{1,5}年$/gm, heading)
  if (number === 25168) text = text.replace(/^〈[^〉\n]{1,20}〉$/gm, heading)
  if (number === 25501) {
    // The 32nd hexagram goes straight into the first line of text.
    text = text.replace(/^第三十二卦\n+(?=恆：)/m, '第三十二章　恆卦\n')
      .replace(/^第 *([一二三四五六七八九十]+) *卦\n+([^\n]{1,4})$/gm, '第$1章　$2卦')
      .replace(/^《易經﹒繫辭上傳》\n+(?=《易經﹒繫辭上傳》 第一章)/m, '')
      .replace(/^(《易經﹒[^》\n]+》)\n+第一章$/gm, '$1 第一章')
      .replace(/^《易經﹒[^》\n]+》(?: 第一章)?$/gm, heading)
  }
  if (number === 24239) text = text.replace(/^(第[一二三四五六七八九十]+卷)\s*\n([^\n]{1,24})$/gm, '$1　$2')
  if (number === 25288) text = text.replace(/^\S{2,3}經$/gm, heading)
  if (number === 23949) text = text.replace(/^[一二三四五六七八九十]之.$/gm, heading)
  if (number === 23849) text = text.replace(/^第(\d+)齣/gm, '第$1幕')
  if (number === 27292) text = text.replace(/^卷([一二三四五六七八九十]+)/gm, '第$1卷')
  if (number === 25225) {
    // The mirror adds separate appendices after the final essay of volume 12.
    text = text.replace(/^古文觀止\n+/, '').split(/^附錄A‧/m, 1)[0]
      .replace(/^卷[一二三四五六七八九十]+‧.+$/gm, heading)
  }
  text = text.replace(/^第([〇○零一二三四五六七八九十百]+)回/gm, line => line.replaceAll('○', '〇'))
  return wrappedProse.has(number) ? reflow(text) : text.trim()
}
