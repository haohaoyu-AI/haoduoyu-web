import { catalog } from './index.mjs'
import { extractBody, fingerprint, formatBook } from './edition.mjs'
import { fingerprints } from './fingerprints.mjs'

const entries = new Map(catalog.map(book => [book.id, Number(book.id.slice(4))]))
const maxBytes = 4 * 1024 * 1024
const headers = {
  'Content-Type': 'text/plain; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin'
}

// Generated text at Old Dominion University, original text at Waterloo.
// Only a catalog number reaches this function, never an incoming URL.
function mirrors(number) {
  const path = String(number).slice(0, -1).split('').join('/')
  return [
    'https://mirror.cs.odu.edu/gutenberg-epub/' + number + '/pg' + number + '.txt',
    'https://mirror.csclub.uwaterloo.ca/gutenberg/' + path + '/' + number + '/' + number + '-0.txt'
  ]
}

async function readText(response, signal) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('书源没有正文')
  const cancel = () => reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (response.status !== 200 || response.redirected || type !== 'text/plain' ||
        Number(response.headers.get('content-length')) > maxBytes) throw new Error('书源返回异常')
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let text = ''
    let bytes = 0
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > maxBytes) throw new Error('书源超过体积限制')
      text += decoder.decode(value, { stream: true })
    }
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export async function getPublicBook(id, { signal } = {}) {
  const number = entries.get(id)
  if (!number) return new Response('未找到这本书。', { status: 404, headers })
  let timedOut = false
  for (const url of mirrors(number)) {
    signal?.throwIfAborted()
    const timer = AbortSignal.timeout(9000)
    const attempt = signal ? AbortSignal.any([signal, timer]) : timer
    try {
      // Fresh server request. No browser cookies, referrer, search term, or identity.
      const response = await fetch(url, {
        signal: attempt, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { Accept: 'text/plain' },
        cf: { cacheEverything: true, cacheTtlByStatus: { 200: 604800, '300-599': 0 } }
      })
      const raw = await readText(response, attempt)
      attempt.throwIfAborted()
      const body = extractBody(raw, number)
      if (await fingerprint(body) !== fingerprints[number]) throw new Error('书源版本不符')
      attempt.throwIfAborted()
      return new Response(formatBook(body, number), { headers })
    } catch {
      signal?.throwIfAborted()
      timedOut = timer.aborted
    }
  }
  return timedOut
    ? new Response('取书超时，请稍后重试。', { status: 504, headers })
    : new Response('暂时未能取得经核对的正文，请稍后重试。', { status: 502, headers })
}
