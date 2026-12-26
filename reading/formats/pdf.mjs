import { titleText } from './text.mjs'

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

  async function renderPage(index, canvas, cssWidth, renderSignal) {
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
    const title = titleText(metadata?.info?.Title) || fallback
    const author = titleText(metadata?.info?.Author)
    const chapters = Array.from({ length: document.numPages }, (_, index) => ({
      title: '第 ' + (index + 1) + ' 页', paragraphs: [],
    }))
    return { title, author, chapters, renderPage, close }
  } catch (error) {
    await close()
    signal?.throwIfAborted()
    if (error?.name === 'PasswordException') throw new Error('暂不支持需要密码的 PDF。')
    if (error instanceof RangeError) throw error
    throw new Error('无法读取 PDF，请确认文件完整。')
  }
}
