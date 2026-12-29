import './old-browser.mjs'
import { titleText } from './text.mjs'
import { pageToc } from './toc.mjs'

const assets = new URL('./pdfjs/', import.meta.url)
const aborted = () => new DOMException('已取消阅读。', 'AbortError')

function sizeCanvas(page, canvas, width) {
  const original = page.getViewport({ scale: 1 })
  const height = width * original.height / original.width
  if (!(width > 0 && width <= 8192 && height > 0 && height <= 32768)) {
    throw new Error('PDF 页面的尺寸不合适，请缩小后再试。')
  }
  const ratio = Math.min(globalThis.devicePixelRatio || 1, 2, 8192 / Math.max(width, height),
    Math.sqrt(8_000_000 / (width * height)))
  canvas.width = Math.max(1, Math.round(width * ratio))
  canvas.height = Math.max(1, Math.round(height * ratio))
  canvas.style.width = width + 'px'
  canvas.style.height = height + 'px'
  return page.getViewport({ scale: width * ratio / original.width })
}

export async function openPdf(bytes, fallback, signal) {
  const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs')
  signal?.throwIfAborted()
  if (assets.origin !== globalThis.location?.origin) throw new Error('PDF 资源必须来自当前网站。')
  pdf.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', assets).href
  const loading = pdf.getDocument({
    data: bytes,
    cMapUrl: new URL('cmaps/', assets).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    iccUrl: new URL('iccs/', assets).href,
    wasmUrl: new URL('wasm/', assets).href,
    useWasm: false, // Use the local JS decoders under the site's strict CSP.
    enableXfa: false,
    maxImageSize: 36_000_000,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
  })
  let closing
  let active
  let displayed
  let document
  function close() {
    if (!closing) {
      signal?.removeEventListener('abort', close)
      active?.cancel()
      if (displayed) {
        displayed.width = displayed.height = 0
        displayed = null
      }
      closing = loading.destroy().catch(() => {})
    }
    return closing
  }

  // 一页的文字，按 PDF 自带的换行拼好。扫描版没有文字层，返回空串。
  async function pageText(index) {
    const page = await document.getPage(index + 1)
    const { items } = await page.getTextContent()
    return items.map(item => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('')
  }

  // 当封面用的第一页，画在自己的小画布上，不碰正在看的那一页。
  async function firstPage(width) {
    if (closing) throw aborted()
    const page = await document.getPage(1)
    const original = page.getViewport({ scale: 1 })
    const canvas = globalThis.document.createElement('canvas')
    canvas.width = Math.round(width)
    canvas.height = Math.min(4096, Math.max(1, Math.round(width * original.height / original.width)))
    await page.render({ canvas, viewport: page.getViewport({ scale: width / original.width }), annotationMode: pdf.AnnotationMode.DISABLE }).promise
    return { canvas, letters: (await pageText(0).catch(() => '')).replace(/\s/gu, '').length }
  }
  // PDF 自带的书签大纲。点开目录才读，一次只问几条，翻页不用排在它后面等。没有或读不出就按页码。
  let table
  async function readOutline() {
    const rows = [], links = [], known = new Map()
    const flat = (items, level) => {
      for (const item of items) {
        if (rows.length >= 5000) return
        rows.push({ item, level })
        if (item.items?.length && level < 8) flat(item.items, level + 1)
      }
    }
    flat(await document.getOutline() || [], 0)
    async function pageOf(dest) {
      if (typeof dest === 'string') dest = await document.getDestination(dest)
      const at = dest?.[0]
      if (Number.isInteger(at)) return at
      if (!at || !Number.isInteger(at.num)) return undefined
      const key = at.num + ' ' + at.gen
      if (!known.has(key)) known.set(key, document.getPageIndex(at))
      return known.get(key)
    }
    let next = 0
    async function work() {
      while (next < rows.length && !closing) {
        const i = next++
        const chapter = await pageOf(rows[i].item.dest).catch(() => undefined)
        const ok = Number.isInteger(chapter) && chapter >= 0 && chapter < document.numPages
        links[i] = { title: titleText(rows[i].item.title), level: rows[i].level, chapter, empty: !ok }
      }
    }
    await Promise.all(Array.from({ length: 4 }, work))
    return closing ? null : pageToc(links, document.numPages)
  }
  const loadToc = () => table ??= readOutline().catch(() => null)

  async function renderPage(index, canvas, cssWidth, renderSignal, layer) {
    if (closing) throw aborted()
    renderSignal?.throwIfAborted()
    if (!Number.isInteger(index) || index < 0 || index >= document.numPages) {
      throw new RangeError('PDF 页码超出了范围。')
    }
    // Only one visible page. A newer zoom or page change supersedes a
    // pending getPage() as well as a render already running on the canvas.
    active?.cancel()
    let page, task, cancelled = false
    function cancel() {
      cancelled = true
      task?.cancel()
    }
    active = { cancel }
    renderSignal?.addEventListener('abort', cancel, { once: true })
    try {
      page = await document.getPage(index + 1)
      if (cancelled) throw aborted()
      if (displayed && displayed !== canvas) displayed.width = displayed.height = 0
      const viewport = sizeCanvas(page, canvas, cssWidth)
      displayed = canvas
      task = page.render({ canvas, viewport, annotationMode: pdf.AnnotationMode.DISABLE })
      await task.promise
      if (cancelled) throw aborted()
      if (layer) {
        // 透明的文字盖在页面图上，选字、复制和问书童都从这里取。取不到文字时照样能看。
        const scale = cssWidth / page.getViewport({ scale: 1 }).width
        layer.style.setProperty('--total-scale-factor', String(scale))
        try {
          await new pdf.TextLayer({ textContentSource: await page.getTextContent(), container: layer,
            viewport: page.getViewport({ scale }) }).render()
        } catch { layer.replaceChildren() }
        layer.style.width = canvas.style.width
        layer.style.height = canvas.style.height
        if (cancelled) throw aborted()
      }
    } catch (error) {
      if (cancelled || closing) throw aborted()
      throw error
    } finally {
      renderSignal?.removeEventListener('abort', cancel)
      if (active?.cancel === cancel) active = null
      page?.cleanup()
    }
  }

  signal?.addEventListener('abort', close, { once: true })
  try {
    document = await loading.promise
    signal?.throwIfAborted()
    if (!document.numPages || document.numPages > 20000) throw new RangeError('PDF 页数需在 1 到 20000 之间。')
    const metadata = await document.getMetadata().catch(() => null)
    signal?.throwIfAborted()
    // 浏览器从空白页打印 PDF 时会把占位地址当成书名。保留用户给文件起的名字。
    const supplied = titleText(metadata?.info?.Title)
    const title = !supplied || /^about:blank(?:[#?].*)?$/i.test(supplied) ? fallback : supplied
    const author = titleText(metadata?.info?.Author)
    const chapters = Array.from({ length: document.numPages }, (_, index) => ({
      title: '第 ' + (index + 1) + ' 页', paragraphs: [],
    }))
    // 抽几页看有没有文字。整本都没有，就是扫描版。
    let letters = 0
    const step = Math.max(1, Math.floor(document.numPages / 6))
    for (let i = 0; i < document.numPages && letters < 20; i += step) {
      letters += (await pageText(i).catch(() => '')).replace(/\s/gu, '').length
      signal?.throwIfAborted()
    }
    return { title, author, chapters, renderPage, pageText, firstPage, loadToc, scanned: letters < 20, close }
  } catch (error) {
    await close()
    signal?.throwIfAborted()
    if (error?.name === 'PasswordException') throw new Error('暂不支持需要密码的 PDF。')
    if (error instanceof RangeError) throw error
    throw new Error('无法读取 PDF，请确认文件完整。')
  }
}
