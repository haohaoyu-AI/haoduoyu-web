// Run with node tests/formats-browser.mjs after installing Playwright Chromium.
// Bundle in memory. Every browser request is intercepted, including workers.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { basename } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { sampleEpub, samplePdf } from './formats-fixtures.mjs'

const origin = 'https://reader.test'
const base = new URL('../', import.meta.url)
const assets = new URL('node_modules/pdfjs-dist/', base)
const result = await build({
  absWorkingDir: fileURLToPath(base), entryPoints: ['formats/index.mjs'],
  bundle: true, format: 'esm', target: 'es2022', splitting: true,
  minify: true, outdir: '/reading', write: false,
})
const scripts = new Map(result.outputFiles.map(file => ['/reading/' + basename(file.path), file.contents]))
const bad = []
const requests = []
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const page = await context.newPage()
  const workers = []
  page.on('worker', worker => workers.push(worker.url()))
  page.on('pageerror', error => bad.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') bad.push(message.text())
  })
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    requests.push(path)
    const headers = {
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; worker-src 'self'; object-src 'none'",
    }
    if (url.origin === origin) {
      if (path === '/reading/') {
        return route.fulfill({ headers, contentType: 'text/html', body: '<!doctype html><canvas></canvas>' })
      }
      let body = scripts.get(path)
      let contentType = 'text/javascript'
      if (path === '/reading/pdfjs/pdf.worker.min.mjs') {
        body = await readFile(new URL('legacy/build/pdf.worker.min.mjs', assets))
      }
      if (/^\/reading\/pdfjs\/(cmaps|standard_fonts|iccs|wasm)\/[\w.-]+$/u.test(path)) {
        body = await readFile(new URL(path.slice('/reading/pdfjs/'.length), assets))
        if (!path.endsWith('.js')) contentType = 'application/octet-stream'
      }
      if (body) return route.fulfill({ headers, contentType, body: Buffer.from(body) })
    }
    bad.push(url.href)
    return route.abort()
  })
  await page.goto(origin + '/reading/')
  const book = await page.evaluate(async ({ epub, pdf }) => {
    const { openDocument } = await import('./index.js')
    const open = (data, name) => openDocument(new Blob([new Uint8Array(data)]), { name })
    const text = await open(epub, '测试.epub')
    const loaded = await open(pdf, '测试.pdf')
    const canvas = document.querySelector('canvas')
    await loaded.renderPage(0, canvas, 360)
    const firstWidth = canvas.width
    function ink() {
      const pixels = canvas.getContext('2d').getImageData(0, 85, 360, 56).data
      return pixels.filter((value, i) => i % 4 === 0 && value < 160).length
    }
    const darkPixels = ink()
    const cancelled = new AbortController()
    const first = loaded.renderPage(1, canvas, 440, cancelled.signal).catch(error => error.name)
    cancelled.abort()
    const reason = await first
    await loaded.renderPage(1, canvas, 540)
    const secondWidth = canvas.width
    const older = loaded.renderPage(0, canvas, 360).catch(error => error.name)
    await loaded.renderPage(1, canvas, 400)
    const superseded = await older
    await loaded.close()
    await loaded.close()
    const afterClose = await loaded.renderPage(1, canvas, 480).catch(error => error.name)
    const controller = new AbortController()
    const loading = openDocument(new Blob([new Uint8Array(pdf)]), {
      name: 'cancel.pdf', signal: controller.signal,
    }).catch(error => error.name)
    controller.abort()
    return {
      text: text.chapters[0].paragraphs, title: loaded.title, author: loaded.author,
      pages: loaded.chapters.length, firstWidth, secondWidth, reason, darkPixels,
      closedWidth: canvas.width, afterClose, superseded, loadAbort: await loading,
    }
  }, {
    epub: [...sampleEpub({
      '书/正文/晨.xhtml': `<html><head><link rel="stylesheet" href="https://invalid.test/style"/></head>
        <body><p>本地阅读<img src="https://invalid.test/image"/></p>
        <script>fetch("https://invalid.test/script")</script>
        <iframe src="https://invalid.test/frame"></iframe></body></html>`,
    })],
    pdf: [...samplePdf()],
  })
  assert.deepEqual(bad, [])
  assert.deepEqual(workers, [origin + '/reading/pdfjs/pdf.worker.min.mjs'])
  assert.equal(page.workers().length, 0)
  assert(requests.includes('/reading/pdfjs/pdf.worker.min.mjs'))
  assert(requests.includes('/reading/pdfjs/cmaps/GB-EUC-H.bcmap'))
  assert(book.darkPixels > 120, 'Chinese heading should render on canvas')
  assert.deepEqual(book, {
    text: ['本地阅读'], title: '听见海风', author: '小舟',
    pages: 2, firstWidth: 360, secondWidth: 540, reason: 'AbortError',
    darkPixels: book.darkPixels, closedWidth: 0, afterClose: 'AbortError',
    superseded: 'AbortError', loadAbort: 'AbortError',
  })
  console.log('EPUB no external requests · PDF CJK, zoom, cancel, close passed.', requests)
} finally {
  await browser.close()
}
