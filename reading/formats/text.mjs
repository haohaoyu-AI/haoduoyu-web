// Titles and paragraphs are plain strings. Callers should always use textContent.
import { titleToc } from './toc.mjs'

export const MiB = 1024 * 1024

export function titleText(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/\s+/gu, ' ').trim().slice(0, 200).replace(/[\ud800-\udbff]$/u, '')
}

// Keep paragraphs short enough to lay out on mobile even for files with no line breaks.
export function addText(paragraphs, raw) {
  const text = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu, '').trim()
  const boundary = /[。！？…；.!?;\s]/u
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + 1000, text.length)
    if (end < text.length) {
      for (let i = end; i > start + 600; i--) {
        if (boundary.test(text[i - 1])) {
          end = i
          break
        }
      }
      if (/[\ud800-\udbff]/u.test(text[end - 1])) end--
    }
    const chunk = text.slice(start, end).trim()
    if (chunk) paragraphs.push(chunk)
    if (paragraphs.length > 250000) throw new Error('单章段落太多，请分卷后再打开。')
    start = end
  }
}

function decode(bytes) {
  let encoding = 'utf-8'
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le'
  if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be'
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030', { fatal: true }).decode(bytes)
    } catch {
      throw new Error('无法识别文本编码，请另存为 UTF-8 或 GB18030 再打开。')
    }
  }
}

const chapterNumber = /^第[〇○零一二三四五六七八九十百千万萬亿億两兩廿卅壹贰叁肆伍陆柒捌玖拾佰仟\d０-９\s]+[章节節回卷篇部集幕话話]/u
const namedChapter = /^(?:前言|序(?:章|言|幕)?|楔子|引子|开篇|尾声|尾聲|终章|終章|后记|後記|跋|附录|附錄|番外[\d一二三四五六七八九十]*)(?:$|[\s：:（(·—-])/u
const englishChapter = /^(?:chapter|part|book)\s+(?:[ivxlcdm]+|\d+)\b|^(?:prologue|epilogue)\b/iu

function isHeading(line) {
  if (line.length > 96) return false
  // A verse coda inside a chapter can have a complete stanza on the same line.
  if (/^尾[声聲][：:].+[。！？!?]/u.test(line)) return false
  const title = line.replace(/^[【［\[《]/u, '')
  if (/[。！？!?]$/u.test(title) && !/[：:\s]/u.test(title)) return false
  return chapterNumber.test(title) || namedChapter.test(title) || englishChapter.test(title)
}

// The reader lays out one chapter at a time. Bound both the amount of text
// and the number of DOM nodes needed, including for a single huge spine item.
export function chapterList() {
  const chapters = []
  let total = 0
  function add(title, paragraphs) {
    total += paragraphs.length
    if (total > 400000) throw new Error('正文段落太多，请分卷后再打开。')
    let characters = 0
    let part = 0
    let chapter
    for (const paragraph of paragraphs) {
      if (!chapter || characters >= 24000 || chapter.paragraphs.length >= 1000) {
        if (chapters.length >= 10000) throw new Error('章节太多，请分卷后再打开。')
        part++
        chapter = { title: part === 1 ? title : title + '（' + part + '）', paragraphs: [] }
        chapters.push(chapter)
        characters = 0
      }
      chapter.paragraphs.push(paragraph)
      characters += paragraph.length
    }
  }
  return { chapters, add }
}

export async function openText(bytes, fallback, signal) {
  const text = decode(bytes)
  if (text.includes('\0')) throw new Error('这个文件似乎不是纯文本。')
  const { chapters, add } = chapterList()
  let title = fallback
  let author = ''
  let heading = '正文'
  // 连着的几行标题会合成一个章名。拆开的那几行另记着，只用来给目录分层。
  let titles = []
  const heads = []
  const chapter = (name, body, lines) => {
    heads.push({ chapter: chapters.length, titles: lines.length ? lines : [name] })
    add(name, body)
  }
  let paragraphs = []
  let offset = 0
  let nextYield = 256 * 1024
  for (const match of text.matchAll(/[^\r\n\u2028\u2029]+/gu)) {
    if (match.index >= nextYield) {
      await new Promise(resolve => setTimeout(resolve, 0))
      signal?.throwIfAborted()
      nextYield = match.index + 256 * 1024
    }
    const line = match[0].trim()
    if (!line) continue
    if (offset++ < 6 && !paragraphs.length && !chapters.length && heading === '正文' && line.length <= 200) {
      const meta = /^(书名|書名|作者)\s*[：:]\s*(.+)$/u.exec(line)
      if (meta) {
        if (meta[1] === '作者') author = titleText(meta[2])
        else title = titleText(meta[2]) || fallback
        continue
      }
    }
    if (isHeading(line)) {
      if (paragraphs.length) {
        chapter(heading, paragraphs, titles)
        paragraphs = []
        heading = '正文'
        titles = []
      }
      const next = titleText(line)
      if (heading !== '正文' && next.length + heading.length < 198) {
        heading += ' · ' + next
        titles.push(next)
      } else {
        if (heading !== '正文') chapter('正文', [heading], [])
        heading = next
        titles = [next]
      }
      continue
    }
    addText(paragraphs, line)
  }
  if (paragraphs.length) chapter(heading, paragraphs, titles)
  else if (heading !== '正文') chapter('正文', [heading], [])
  if (!chapters.length) throw new Error('没有找到可以阅读的正文。')
  const toc = titleToc(heads, chapters)
  return { title, author, chapters, ...(toc ? { toc } : {}) }
}
