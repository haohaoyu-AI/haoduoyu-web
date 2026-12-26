// Opt-in network check. Read a known book through the same code as the reader.
// No files are written. No cookies, account access or production API required.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { openText } from '../formats/text.mjs'
import { catalog } from './index.mjs'
import { getPublicBook } from './source.mjs'

const expectedChapters = new Map([
  ['lib-24264', 120], ['lib-23950', 120], ['lib-23962', 100], ['lib-23863', 71], ['lib-23835', 100],
  ['lib-51828', 496], ['lib-25192', 4], ['lib-52323', 320], ['lib-23839', 20],
  ['lib-25501', 69], ['lib-23873', 305], ['lib-25225', 222]
])

const selection = process.argv.slice(2)
const ids = new Set(selection.length ? selection : ['lib-23839'])
const selected = catalog.filter(book => ids.has(book.id))
assert.equal(selected.length, ids.size, '请提供书目中的编号，如 lib-24264。')
for (const [index, book] of selected.entries()) {
  if (index) await delay(2000)
  const response = await getPublicBook(book.id)
  if (!response.ok) throw new Error(book.title + ' ' + response.status + ' ' + await response.text())
  assert.match(response.headers.get('content-type'), /^text\/plain; charset=utf-8$/i)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  assert.doesNotMatch(text, /gutenberg|https?:\/\/|Produced by|^Author:|^Title:/im)
  const { chapters } = await openText(bytes, book.title)
  if (expectedChapters.has(book.id)) assert.equal(chapters.length, expectedChapters.get(book.id))
  assert.ok(chapters.length && chapters.every(c => c.paragraphs.length))
  console.log(book.id, book.title, bytes.length + ' 字节', chapters.length + ' 节', chapters[0].title, chapters.at(-1).title)
}
