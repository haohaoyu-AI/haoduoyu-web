import { SaxesParser } from 'saxes'
import { encrypted, openArchive, openRemoteArchive, relativePath } from './archive.mjs'
import { addText, chapterList, MiB, titleText } from './text.mjs'
import { linkToc, pageToc } from './toc.mjs'

export { container, locked, packagePath, sealed, walk }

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
  parser.on('closetag', () => {
    const tag = parents.pop()
    visitor.close?.(tag)
  })
  if (visitor.text) {
    parser.on('text', visitor.text)
    parser.on('cdata', visitor.text)
  }
  parser.write(xmlText(bytes)).close()
}

const sealed = 'META-INF/encryption.xml'
// 很多书只混淆了内嵌字体，正文照样能读。只有目录或正文本身在加密清单里才算打不开。
function locked(bytes) {
  const files = new Set()
  if (bytes) walk(bytes, {
    open(tag, attrs) {
      if (tag === 'cipherreference') files.add(relativePath('', attrs.URI))
    },
  })
  return files
}

const container = 'META-INF/container.xml'
function packagePath(bytes) {
  let path
  walk(bytes, {
    open(tag, attrs) {
      if (tag === 'rootfile' && !path) path = relativePath('', attrs['full-path'])
    },
  })
  if (!path) throw new Error('找不到 EPUB 的书籍目录。')
  return path
}

function readPackage(bytes, path) {
  const manifest = new Map()
  const authors = []
  const spine = []
  let tocId, nav, title, field, value, rtl = false
  walk(bytes, {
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
        rtl = attrs['page-progression-direction'] === 'rtl'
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
  const pictures = [...manifest.values()].filter(item => item.type?.startsWith('image/')).length
  return { title, author: authors.filter(Boolean).join('、'), items, pictures, rtl, nav, ncx: manifest.get(tocId)?.file }
}

// labels 决定章节怎么切、叫什么，规则一个字都不能改。links 另记一份带层级的目录，只用来显示。
function readToc(path, bytes, ncx) {
  const labels = new Map()
  const links = []
  if (!path) return { labels, links }
  const stack = []
  let inToc = false
  let label = null
  let target = null
  // EPUB 3 的目录是一层套一层的列表。卷名常常没有链接，只是一行字。
  const items = []
  let depth = 0
  function plain() {
    const item = items.at(-1)
    if (!item || item.done) return
    item.done = true
    const title = titleText(item.text)
    if (title) links.push({ title, level: depth - 1 })
  }
  function aim(link, href) {
    link.file = relativePath(path, href)
    const hash = String(href).indexOf('#')
    try {
      if (hash >= 0) link.id = decodeURIComponent(String(href).slice(hash + 1))
    } catch { /* 认不出锚点就指向整个文件 */ }
  }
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
  walk(bytes, {
    open(tag, attrs) {
      if (ncx) {
        if (tag === 'navpoint') {
          links.push({ title: '', level: stack.length })
          stack.push({ link: links.at(-1) })
        }
        if (tag === 'navlabel') label = ''
        if (tag === 'content' && stack.length) {
          remember(attrs.src, stack.at(-1).label)
          aim(stack.at(-1).link, attrs.src)
        }
      } else {
        if (tag === 'nav') {
          inToc = attrs['epub:type']?.split(/\s+/u).includes('toc') || attrs.role === 'doc-toc'
          items.length = depth = 0
        }
        if (inToc && (tag === 'ol' || tag === 'ul')) {
          plain()
          depth++
        }
        if (inToc && tag === 'li') items.push({ text: '', done: false })
        if (tag === 'a' && inToc) {
          label = ''
          target = attrs.href
          if (items.length) items.at(-1).done = true
        }
      }
    },
    text(text) {
      if (label !== null && label.length < 512) label += text
      if (inToc && label === null && items.length && !items.at(-1).done && items.at(-1).text.length < 512) items.at(-1).text += text
    },
    close(tag) {
      if (inToc && tag === 'li') {
        plain()
        items.pop()
      }
      if (inToc && (tag === 'ol' || tag === 'ul')) depth--
      if (tag === 'nav') inToc = false
      if (tag === 'navpoint') stack.pop()
      if (tag === 'navlabel' && stack.length) {
        stack.at(-1).label = label
        stack.at(-1).link.title = titleText(label)
        label = null
      }
      if (tag === 'a' && label !== null && !ncx) {
        remember(target, label)
        links.push({ title: titleText(label), level: Math.max(0, depth - 1) })
        aim(links.at(-1), target)
        label = null
      }
    },
  })
  return { labels, links }
}

const skip = new Set('script style noscript template iframe object embed svg math canvas audio video form rt rp'.split(' '))
const blocks = new Set('article aside blockquote br dd div dl dt figcaption figure footer header hr li main ol p pre section table td th tr ul'.split(' '))
const heading = /^h[1-6]$/u

// spots 记下每个锚点从第几章开始，给目录用。
function readChapters(bytes, labels, book, pictures, spots) {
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
      const id = attrs.id || attrs['xml:id'] || (tag === 'a' && attrs.name)
      const anchor = labels?.fragments.get(id)
      if (anchor || blocks.has(tag) || heading.test(tag)) flush()
      if (anchor || tag === headingTag) finish()
      if (anchor) {
        label = anchor
        if (!spots.has(id)) spots.set(id, book.chapters.length)
      }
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
  const closed = locked(archive.has(sealed) && archive(sealed, 2 * MiB))
  const read = (path, limit) => {
    if (closed.has(path)) throw new Error(encrypted)
    return archive(path, limit)
  }
  const path = packagePath(read(container, 256 * 1024))
  const { title, author, items, nav, ncx } = readPackage(read(path, 2 * MiB), path)
  const { labels, links } = readToc(nav || ncx, (nav || ncx) && read(nav || ncx, 2 * MiB), !nav)
  if (items.length > 10000) throw new Error('EPUB 章节太多，请分卷后再打开。')
  const book = chapterList()
  const pictures = { count: 0 }
  // 每个文件从第几章开始、到第几章为止。
  const places = new Map()
  let lastYield = performance.now()
  for (const item of items) {
    if (!item?.file) throw new Error('EPUB 的章节路径无效，无法读取外部文件。')
    if (item.file === nav || !['application/xhtml+xml', 'text/html'].includes(item.type)) continue
    if (performance.now() - lastYield > 12) {
      await new Promise(resolve => setTimeout(resolve, 0))
      lastYield = performance.now()
    }
    signal?.throwIfAborted()
    const place = { from: book.chapters.length, spots: new Map() }
    readChapters(read(item.file), labels.get(item.file), book, pictures, place.spots)
    place.to = book.chapters.length
    if (!places.has(item.file)) places.set(item.file, place)
  }
  // 图片书说明白，不打开一本空书。
  if (onlyPictures(lettersOf(book), pictures.count)) {
    throw new Error('这本主要是图片（漫画或扫描版），书房只能读文字，暂时打不开。')
  }
  const toc = linkToc(links.map(({ title, level, file, id }) => {
    const place = places.get(file)
    const chapter = place && (place.spots.get(id) ?? place.from)
    return { title, level, chapter, empty: !place || chapter >= place.to }
  }), book.chapters)
  return { title: title || fallback, author, chapters: book.chapters, ...(toc ? { toc } : {}) }
}

const pageTypes = ['application/xhtml+xml', 'text/html']
const imageTypes = [[/^\xff\xd8\xff/, 'image/jpeg'], [/^\x89PNG\r\n\x1a\n/, 'image/png'], [/^GIF8[79]a/, 'image/gif'], [/^RIFF[^]{4}WEBP/, 'image/webp']]
const imageLimit = 20 * MiB
// 一页里的图片地址和文字。只认包内的相对路径，外部地址一律不取。
function readPage(bytes, file) {
  const images = [], lines = []
  let inBody = false, text = ''
  walk(bytes, {
    open(tag, attrs) {
      if (tag === 'body') inBody = true
      if (!inBody || (tag !== 'img' && tag !== 'image')) return
      const path = relativePath(file, tag === 'img' ? attrs.src : attrs['xlink:href'] || attrs.href)
      if (path && images.length < 8) images.push(path)
    },
    text(value) { if (inBody && text.length < 4000) text += value },
    close(tag) {
      if (inBody && blocks.has(tag) || heading.test(tag) || tag === 'body') {
        const line = text.replace(/\s+/gu, ' ').trim()
        text = ''
        if (line) lines.push(line)
      }
    },
  })
  return { images, lines }
}

// 漫画和扫描版常带几行版权页文字。平均每张图不到 30 字，就当作图片书。整本打开和按页打开用的是同一条规则。
const lettersOf = book => book.chapters.reduce((n, ch) => n + ch.paragraphs.reduce((m, p) => m + p.length, 0), 0)
const onlyPictures = (letters, pictures) => !letters || (pictures >= 10 && letters < pictures * 30)
function countPage(bytes) {
  const book = chapterList(), pictures = { count: 0 }
  readChapters(bytes, undefined, book, pictures)
  return { letters: lettersOf(book), pictures: pictures.count }
}

// 漫画和扫描版：每页一张图。只读目录，翻到哪页取哪页，不把整本放进内存。不是图片书时返回 null，按文字书打开。
export async function openPictures(source, size, fallback, signal) {
  // 书籍目录一般在文件最前面，和压缩包结尾的清单同时取，少等一个来回。
  const first = Math.min(size, 96 * 1024)
  const head = source(0, first - 1)
  head.catch(() => {})
  const range = async (from, to) => to < first ? (await head).subarray(from, to + 1) : source(from, to)
  const archive = await openRemoteArchive(range, size)
  const closed = locked(archive.has(sealed) && await archive.read(sealed, 2 * MiB))
  const read = async (path, limit) => {
    if (closed.has(path)) throw new Error(encrypted)
    return archive.read(path, limit)
  }
  const path = packagePath(await read(container, 256 * 1024))
  const { title, author, items, pictures, rtl, nav, ncx } = readPackage(await read(path, 2 * MiB), path)
  const pages = items.filter(item => item?.file && pageTypes.includes(item.type) && item.file !== nav && archive.has(item.file))
  if (pages.length < 5 || pages.length > 10000 || pictures < pages.length * 0.8) return null
  const weight = pages.reduce((n, item) => n + archive.size(item.file), 0) / pages.length
  if (weight > 6000) return null
  signal?.throwIfAborted()
  if (pages.some(item => closed.has(item.file))) throw new Error(encrypted)
  const known = new Map(), counts = new Map()
  const parse = (file, bytes) => {
    const page = readPage(bytes, file)
    known.set(file, page)
    counts.set(file, countPage(bytes))
    return page
  }
  const load = async file => known.get(file) || parse(file, await read(file, 512 * 1024))
  const loadAll = async files => {
    const missing = files.filter(file => !known.has(file))
    for (const [file, bytes] of await archive.readMany(missing, 4)) parse(file, bytes)
    await Promise.all(missing.map(load))
  }
  for (const [file, bytes] of await archive.readMany(pages.map(item => item.file), 4)) parse(file, bytes)
  // 先看几页确实是图，再确认字够少，免得把绘本和带插图的短文集当成漫画，字和旧笔记就没了。
  const sized = pages.map(item => ({ file: item.file, size: archive.size(item.file) })).sort((a, b) => b.size - a.size)
  const sample = [...new Set([0.1, 0.3, 0.5, 0.7, 0.9].map(at => pages[Math.floor(at * pages.length)].file))]
  await loadAll([...sample, sized.at(-1).file])
  if (sample.filter(file => known.get(file).images.length).length < Math.min(4, sample.length)) return null
  // 字数不靠抽样猜。网页有多大，最多就装得下多少字：装不下的，一页不用多取；可能够的，从最大的网页读起，读到有准数为止。
  for (;;) {
    const unread = sized.filter(({ file }) => !counts.has(file))
    const read = [...counts.values()].reduce((sum, page) => ({ letters: sum.letters + page.letters, pictures: sum.pictures + page.pictures }), { letters: 0, pictures: 0 })
    if (!unread.length) {
      if (!onlyPictures(read.letters, read.pictures)) return null
      break
    }
    const shell = Math.min(...sized.filter(({ file }) => counts.has(file)).map(({ file, size }) => size - counts.get(file).letters))
    const most = unread.reduce((n, { size }) => n + Math.max(0, size - shell), read.letters)
    if (pages.length > 20 && most < pages.length * 24) break
    if (read.letters > pages.length * 60) return null
    signal?.throwIfAborted()
    await loadAll(unread.slice(0, 8).map(({ file }) => file))
  }
  signal?.throwIfAborted()

  let active, displayed, closing = false
  // 内存里只留前后几页的原图，解码后的大图画完就放掉。
  const kept = new Map()
  function images(index) {
    const old = kept.get(index)
    if (old) return old
    const job = (async () => {
      const page = await load(pages[index].file)
      const files = page.images.filter(file => archive.has(file))
      const parts = await Promise.all(files.map(async file => {
        const bytes = await read(file, imageLimit)
        const head = String.fromCharCode(...bytes.subarray(0, 16))
        const type = imageTypes.find(([sign]) => sign.test(head))?.[1]
        if (!type) throw new Error('这一页的图片格式不支持。')
        return new Blob([bytes], { type })
      }))
      return { parts, lines: page.lines }
    })()
    kept.set(index, job)
    job.catch(() => kept.delete(index))
    return job
  }
  function trim(index) {
    for (const key of kept.keys()) if (key < index - 1 || key > index + 2) kept.delete(key)
  }
  async function renderPage(index, canvas, cssWidth, renderSignal, layer, fit) {
    if (closing) throw new DOMException('已取消阅读。', 'AbortError')
    active?.abort()
    const turn = active = new AbortController()
    const stop = () => turn.abort()
    renderSignal?.addEventListener('abort', stop, { once: true })
    const bitmaps = []
    try {
      trim(index)
      const { parts, lines } = await images(index)
      turn.signal.throwIfAborted()
      if (!parts.length) {
        canvas.hidden = true
        layer?.classList.add('page-words')
        layer?.append(...(lines.length ? lines : ['这一页没有图片']).map(line => {
          const p = layer.ownerDocument.createElement('p')
          p.textContent = line
          return p
        }))
      } else {
        for (const part of parts) {
          bitmaps.push(await createImageBitmap(part))
          turn.signal.throwIfAborted()
        }
        const wide = Math.max(...bitmaps.map(b => b.width))
        const high = bitmaps.reduce((n, b) => n + b.height * wide / b.width, 0)
        if (!(wide > 0 && high > 0)) throw new Error('这一页的图片无法显示。')
        // 标准大小时整页放进屏幕，放大后再按宽度滚动。
        const width = fit ? Math.min(cssWidth, fit * wide / high) : cssWidth
        const height = width * high / wide
        const ratio = Math.min(globalThis.devicePixelRatio || 1, 3, 8192 / Math.max(width, height), Math.sqrt(8_000_000 / (width * height)))
        if (displayed && displayed !== canvas) displayed.width = displayed.height = 0
        displayed = canvas
        canvas.width = Math.max(1, Math.round(width * ratio))
        canvas.height = Math.max(1, Math.round(height * ratio))
        canvas.style.width = width + 'px'
        canvas.style.height = height + 'px'
        const pen = canvas.getContext('2d')
        pen.imageSmoothingQuality = 'high'
        let top = 0
        for (const bitmap of bitmaps) {
          const tall = bitmap.height * canvas.width / bitmap.width
          pen.drawImage(bitmap, 0, top, canvas.width, tall)
          top += tall
        }
      }
      // 看着这页时把下一页备好。
      if (index + 1 < pages.length) void images(index + 1).catch(() => {})
    } finally {
      for (const bitmap of bitmaps) bitmap.close()
      renderSignal?.removeEventListener('abort', stop)
      if (active === turn) active = null
    }
  }
  function close() {
    if (closing) return
    closing = true
    signal?.removeEventListener('abort', close)
    active?.abort()
    kept.clear()
    if (displayed) displayed.width = displayed.height = 0
  }
  signal?.addEventListener('abort', close, { once: true })
  // 第几话、第几卷：点开目录才去取，打开书时不多等一次。没有或取不到就按页码。
  let table
  const loadToc = () => table ??= (async () => {
    const file = nav || ncx
    if (!file || !archive.has(file)) return null
    const { links } = readToc(file, await read(file, 2 * MiB), !nav)
    const at = new Map(pages.map((item, i) => [item.file, i]).reverse())
    return pageToc(links.map(({ title, level, file }) => ({ title, level, chapter: at.get(file), empty: !at.has(file) })), pages.length)
  })().catch(() => { table = null; return null })
  return { title: title || fallback, author, pictures: true, scanned: true, rtl, renderPage, loadToc, close,
    chapters: pages.map((_, i) => ({ title: '第 ' + (i + 1) + ' 页', paragraphs: [] })) }
}
