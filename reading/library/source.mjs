import ranges from './ranges.json' with { type: 'json' }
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
export function mirrors(number) {
  const path = String(number).slice(0, -1).split('').join('/')
  return [
    'https://mirror.cs.odu.edu/gutenberg-epub/' + number + '/pg' + number + '.txt',
    'https://mirror.csclub.uwaterloo.ca/gutenberg/' + path + '/' + number + '/' + number + '-0.txt'
  ]
}

async function readBytes(response, signal) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('书源没有正文')
  const cancel = () => reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (response.status !== 200 || response.redirected || type !== 'text/plain' ||
        Number(response.headers.get('content-length')) > maxBytes) throw new Error('书源返回异常')
    const chunks = []
    let bytes = 0
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) {
        const data = new Uint8Array(bytes)
        let at = 0
        for (const part of chunks) { data.set(part, at); at += part.byteLength }
        return data
      }
      bytes += value.byteLength
      if (bytes > maxBytes) throw new Error('书源超过体积限制')
      chunks.push(value)
    }
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

// The checked ranges contain only the literary text (no mirror framing). Verify
// the actual bytes before returning them. A changed preface takes the normal path.
export async function verifiedSlice(bytes, entries) {
  for (const [offset, length, hash] of entries) {
    if (offset < 0 || length <= 0 || offset + length > bytes.byteLength) continue
    const body = bytes.subarray(offset, offset + length)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
    if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') === hash) return body
  }
}

export async function getPublicBook(id, { signal, localLayout = false } = {}) {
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
      const bytes = await readBytes(response, attempt)
      attempt.throwIfAborted()
      if (localLayout) {
        const body = await verifiedSlice(bytes, ranges[number] || [])
        attempt.throwIfAborted()
        if (body) return new Response(body, { headers: { ...headers, 'X-Reading-Layout': 'local' } })
      }
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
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
