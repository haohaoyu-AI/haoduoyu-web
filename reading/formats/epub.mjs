import { SaxesParser } from 'saxes'
import { encrypted, openArchive, relativePath } from './archive.mjs'
import { addText, chapterList, MiB, titleText } from './text.mjs'

function xmlText(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    throw new Error('无法识别 EPUB 内的文字编码。')
  }
}

// A stream of XML tokens only. Do not instantiate a browser document, follow
// processing instructions, resolve external entities or load styles/images.
function walk(bytes, visitor) {
  const parser = new SaxesParser({ position: false })
  Object.assign(parser.ENTITIES, {
    nbsp: ' ', emsp: '　', ensp: ' ', thinsp: ' ', shy: '', hellip: '…', ndash: '–',
    mdash: '—', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', copy: '©', middot: '·',
  })
  const parents = []
  parser.on('doctype', value => {
    if (value.includes('[')) throw new Error('EPUB 不能使用自定义 XML 实体。')
  })
  parser.on('error', () => { throw new Error('EPUB 的目录或章节不是有效的 XML。') })
  parser.on('opentag', node => {
    if (parents.length >= 128) throw new Error('EPUB 的文档层级过深。')
    const tag = node.name.split(':').pop().toLowerCase()
    visitor.open?.(tag, node.attributes, parents.at(-1))
    parents.push(tag)
  })
  parser.on('closetag', () => visitor.close?.(parents.pop()))
  if (visitor.text) {
    parser.on('text', visitor.text)
    parser.on('cdata', visitor.text)
  }
  parser.write(xmlText(bytes)).close()
}

// 很多书只混淆了内嵌字体，正文照样能读。只有目录或正文本身在加密清单里才算打不开。
function locked(read) {
  const files = new Set()
  if (!read.has('META-INF/encryption.xml')) return files
  walk(read('META-INF/encryption.xml', 2 * MiB), {
    open(tag, attrs) {
      if (tag === 'cipherreference') files.add(relativePath('', attrs.URI))
    },
  })
  return files
}

function readPackage(read) {
  let path
  walk(read('META-INF/container.xml', 256 * 1024), {
    open(tag, attrs) {
      if (tag === 'rootfile' && !path) path = relativePath('', attrs['full-path'])
    },
  })
  if (!path) throw new Error('找不到 EPUB 的书籍目录。')

  const manifest = new Map()
  const authors = []
  const spine = []
  let tocId, nav, title, field, value
  walk(read(path, 2 * MiB), {
    open(tag, attrs, parent) {
      if (parent === 'metadata' && (tag === 'title' || tag === 'creator')) {
        field = tag
        value = ''
      } else if (tag === 'item' && parent === 'manifest' && attrs.id) {
        const file = relativePath(path, attrs.href)
        const type = attrs['media-type']
        manifest.set(attrs.id, { file, type })
        if (attrs.properties?.split(/\s+/u).includes('nav')) nav = file
      } else if (tag === 'spine') {
        tocId = attrs.toc
      } else if (tag === 'itemref' && parent === 'spine' && attrs.idref) {
        spine.push({ id: attrs.idref, linear: attrs.linear !== 'no' })
      }
    },
    text(part) {
      if (field && value.length < 512) value += part
    },
    close(tag) {
      if (tag !== field) return
      if (tag === 'title') title ||= titleText(value)
      else if (authors.length < 8) authors.push(titleText(value))
      field = null
    },
  })
  const linear = spine.filter(item => item.linear)
  const items = (linear.length ? linear : spine).map(item => manifest.get(item.id))
  return { title, author: authors.filter(Boolean).join('、'), items, nav, ncx: manifest.get(tocId)?.file }
}

function labelsFromToc(path, read, ncx) {
  const labels = new Map()
  if (!path) return labels
  const stack = []
  let inToc = false
  let label = null
  let target = null
  function remember(href, text) {
    const file = relativePath(path, href)
    const title = titleText(text)
    if (!file || !title) return
    if (!labels.has(file)) labels.set(file, { title, fragments: new Map() })
    const hash = href.indexOf('#')
    if (hash < 0) return
    try {
      const id = decodeURIComponent(href.slice(hash + 1))
      if (id) labels.get(file).fragments.set(id, title)
    } catch {
      // The file-level label is still usable when a fragment is malformed.
    }
  }
  walk(read(path, 2 * MiB), {
    open(tag, attrs) {
      if (ncx) {
        if (tag === 'navpoint') stack.push({})
        if (tag === 'navlabel') label = ''
        if (tag === 'content' && stack.length) {
          remember(attrs.src, stack.at(-1).label)
        }
      } else {
        if (tag === 'nav') inToc = attrs['epub:type']?.split(/\s+/u).includes('toc') || attrs.role === 'doc-toc'
        if (tag === 'a' && inToc) {
          label = ''
          target = attrs.href
        }
      }
    },
    text(text) {
      if (label !== null && label.length < 512) label += text
    },
    close(tag) {
      if (tag === 'nav') inToc = false
      if (tag === 'navpoint') stack.pop()
      if (tag === 'navlabel' && stack.length) {
        stack.at(-1).label = label
        label = null
      }
      if (tag === 'a' && label !== null && !ncx) {
        remember(target, label)
        label = null
      }
    },
  })
  return labels
}

const skip = new Set('script style noscript template iframe object embed svg math canvas audio video form rt rp'.split(' '))
const blocks = new Set('article aside blockquote br dd div dl dt figcaption figure footer header hr li main ol p pre section table td th tr ul'.split(' '))
const heading = /^h[1-6]$/u

function readChapters(bytes, labels, book, pictures) {
  let paragraphs = []
  let ignored = 0
  let inBody = false
  let inTitle = false
  let firstHeading = ''
  let headingTag
  let label = labels?.title
  let docTitle = ''
  let block = ''
  function flush(tag) {
    const value = block.replace(/[\t\r\n ]+/gu, ' ').trim()
    block = ''
    if (!value) return
    if (heading.test(tag) && !paragraphs.length && !firstHeading && value.length <= 200) {
      firstHeading = value
      headingTag = tag
    } else addText(paragraphs, value)
  }

  function finish() {
    if (!paragraphs.length) return
    const title = titleText(firstHeading) || label || titleText(docTitle) || '第 ' + (book.chapters.length + 1) + ' 章'
    if (paragraphs.length > 1 && paragraphs[0] === title) paragraphs.shift()
    book.add(title, paragraphs)
    firstHeading = ''
    headingTag = label = null
    paragraphs = []
  }
  walk(bytes, {
    open(tag, attrs) {
      if (tag === 'img' || tag === 'image') pictures.count++
      if (ignored || skip.has(tag) || attrs.hidden !== undefined || attrs['aria-hidden'] === 'true') {
        ignored++
        return
      }
      if (tag === 'body') inBody = true
      if (tag === 'title' && !inBody) inTitle = true
      if (!inBody) return
      // One XHTML spine item can contain several chapters with TOC anchors.
      const anchor = labels?.fragments.get(attrs.id || attrs['xml:id'] || (tag === 'a' && attrs.name))
      if (anchor || blocks.has(tag) || heading.test(tag)) flush()
      if (anchor || tag === headingTag) finish()
      if (anchor) label = anchor
    },
    text(value) {
      if (ignored) return
      if (inTitle && docTitle.length < 512) docTitle += value
      if (inBody) block += value
    },
    close(tag) {
      if (ignored) {
        ignored--
        return
      }
      if (tag === 'title') inTitle = false
      if (inBody && (blocks.has(tag) || heading.test(tag) || tag === 'body')) flush(tag)
      if (tag === 'body') inBody = false
    },
  })
  finish()
}

export async function openEpub(bytes, fallback, signal) {
  const archive = openArchive(bytes)
  const closed = locked(archive)
  const read = (path, limit) => {
    if (closed.has(path)) throw new Error(encrypted)
    return archive(path, limit)
  }
  const { title, author, items, nav, ncx } = readPackage(read)
  const labels = labelsFromToc(nav || ncx, read, !nav)
  if (items.length > 10000) throw new Error('EPUB 章节太多，请分卷后再打开。')
  const book = chapterList()
  const pictures = { count: 0 }
  let lastYield = performance.now()
  for (const item of items) {
    if (!item?.file) throw new Error('EPUB 的章节路径无效，无法读取外部文件。')
    if (item.file === nav || !['application/xhtml+xml', 'text/html'].includes(item.type)) continue
    if (performance.now() - lastYield > 12) {
      await new Promise(resolve => setTimeout(resolve, 0))
      lastYield = performance.now()
    }
    signal?.throwIfAborted()
    readChapters(read(item.file), labels.get(item.file), book, pictures)
  }
  // 漫画和扫描版常带几行版权页文字。平均每张图不到 30 字，就当作图片书说明白，不打开一本空书。
  const letters = book.chapters.reduce((n, ch) => n + ch.paragraphs.reduce((m, p) => m + p.length, 0), 0)
  if (!book.chapters.length || (pictures.count >= 10 && letters < pictures.count * 30)) {
    throw new Error('这本主要是图片（漫画或扫描版），书房只能读文字，暂时打不开。')
  }
  return { title: title || fallback, author, chapters: book.chapters }
}
