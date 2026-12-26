import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { catalog, searchCatalog } from '../library/index.mjs'
import { fingerprints } from '../library/fingerprints.mjs'
import { extractBody, fingerprint, formatBook } from '../library/edition.mjs'
import { getPublicBook } from '../library/source.mjs'
import { openText } from '../formats/text.mjs'

const sample = text => [
  'Title: 測試',
  'Release Date: Today [EBook #24264]',
  '*** START OF THIS PROJECT GUTENBERG EBOOK SAMPLE ***',
  text,
  "End of Project Gutenberg's sample",
  '*** END OF THIS PROJECT GUTENBERG EBOOK SAMPLE ***',
  'Trailing license'
].join('\r\n')

test('every catalog entry has exactly one verified source and a stable ID', () => {
  assert.deepEqual(Object.keys(fingerprints).sort(), catalog.map(b => b.id.slice(4)).sort())
  for (const book of catalog) {
    assert.match(book.id, /^lib-\d{5}$/)
    assert.ok(book.title && book.author && book.category && book.description)
    assert.match(fingerprints[book.id.slice(4)], /^[a-f0-9]{64}$/)
    assert.equal(searchCatalog(book.title)[0].id, book.id)
    assert.equal(searchCatalog(book.id)[0].id, book.id)
  }
  assert.deepEqual(searchCatalog('  '), catalog)
  assert.throws(() => { catalog[0].id = 'lib-00000' }, TypeError)
})

test('search accepts simplified, traditional, mixed, alternative titles and full-width digits', () => {
  for (const [query, id] of [
    ['《紅楼夢》 曹雪芹', 'lib-24264'], ['石頭記', 'lib-24264'],
    ['三國志演義 羅貫中', 'lib-23950'], ['吳承恩', 'lib-23962'], ['水滸傳', 'lib-23863'],
    ['聊齋志異 蒲松齡', 'lib-51828'], ['沈復', 'lib-25192'], ['唐詩３００首', 'lib-52323'],
    ['論語', 'lib-23839'], ['周易', 'lib-25501'], ['蘇軾', 'lib-24028']
  ]) assert.equal(searchCatalog(query)[0]?.id, id, query)
  assert.equal(searchCatalog('四大名著').length, 4)
  assert.ok(searchCatalog('詩詞').length >= 4)
  assert.deepEqual(searchCatalog('不存在的书名'), [])
  assert.deepEqual(searchCatalog('.*'), [])
  assert.deepEqual(searchCatalog(null), [])
})

test('edition framing and SHA-256 match across the two mirror formats', async () => {
  const body = '第一回　初見\n一行測試文字。'
  const raw = sample(body.replaceAll('\n', '\r\n'))
  assert.equal(extractBody(raw, 24264), body)
  const short = '*** START OF THE PROJECT GUTENBERG EBOOK 24264 ***\n' + body +
    '\n*** END OF THE PROJECT GUTENBERG EBOOK 24264 ***'
  assert.equal(extractBody(short, 24264), body)
  assert.equal(await fingerprint(body), createHash('sha256').update(body).digest('hex'))
  assert.throws(() => extractBody(raw, 23950), /编号/)
  assert.throws(() => extractBody(raw.split('*** END')[0], 24264), /标记/)
  assert.throws(() => extractBody(sample('Project Gutenberg'), 24264), /格式/)
})

test('reader gets full prose paragraphs, heading variants, poetry and story titles', async () => {
  const text = formatBook('Produced by Example\n\n第三回\n------\n一二三四五六七八九十\n' +
    '甲'.repeat(30) + '\n乙。\n　　下一段。\n第四十五回　測試\n------\n第四十五回　測試\n例句。', 24264)
  const { chapters } = await openText(new TextEncoder().encode(text), '测试')
  assert.equal(chapters.length, 2)
  assert.equal(chapters[0].title, '第三回 一二三四五六七八九十')
  assert.deepEqual(chapters[0].paragraphs, ['甲'.repeat(30) + '乙。', '下一段。'])
  assert.match(formatBook('第一二○回：測試\n結尾。', 23950), /^第一二〇回/)
  assert.match(formatBook('卷二\n\n〈故事〉\n\n正文。', 51828), /^第1篇　卷二 · 故事/)
  assert.equal(formatBook('詩集\n001\n詩題\n作者：甲\n上句\n下句', 52323),
    '第001篇　詩題\n作者：甲\n上句\n下句')
})

test('unlisted IDs never cause an outgoing request', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error() })
  for (const id of [undefined, 24264, 'lib-1', 'lib-24264?user=1', 'https://example.org', '../24264', '__proto__']) {
    assert.equal((await getPublicBook(id)).status, 404)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('only the two university URLs receive fresh requests, with no redirect or forwarded headers', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init })
    return calls.length === 1
      ? Response.redirect('https://example.org/redirect')
      : new Response(sample('不同版本的正文。'))
  })
  const response = await getPublicBook('lib-24264')
  assert.equal(response.status, 502)
  assert.doesNotMatch(await response.text(), /example|不同版本/)
  assert.deepEqual(calls.map(c => c.url), [
    'https://mirror.cs.odu.edu/gutenberg-epub/24264/pg24264.txt',
    'https://mirror.csclub.uwaterloo.ca/gutenberg/2/4/2/6/24264/24264-0.txt'
  ])
  for (const { init } of calls) {
    assert.equal(init.redirect, 'manual')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.deepEqual(init.headers, { Accept: 'text/plain' })
  }
})

test('oversized responses are cancelled before buffering, even without a size header', async t => {
  let cancelled = 0
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => {
    const first = requests++ === 0
    const headers = { 'Content-Type': 'text/plain' }
    if (first) headers['Content-Length'] = String(5 * 1024 * 1024)
    const stream = new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) },
      cancel() { cancelled++ }
    })
    return new Response(stream, { headers })
  })
  assert.equal((await getPublicBook('lib-24264')).status, 502)
  assert.equal(cancelled, 2)
})

test('cancelling a reader stops an in-progress body without retrying', async t => {
  const controller = new AbortController()
  let cancelled = false
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull() { setImmediate(() => controller.abort()) },
    cancel() { cancelled = true }
  }), { headers: { 'content-type': 'text/plain' } }))
  await assert.rejects(getPublicBook('lib-24264', { signal: controller.signal }), { name: 'AbortError' })
  assert.ok(cancelled)
  assert.equal(fetch.mock.callCount(), 1)
})

test('each mirror has a timeout and errors remain local', async t => {
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort())
  t.mock.method(globalThis, 'fetch', async (_, { signal }) => signal.throwIfAborted())
  const response = await getPublicBook('lib-24264')
  assert.equal(response.status, 504)
  assert.match(await response.text(), /超时/)
})
test('诗曲尾声留在本回，单独的尾声标题仍可分章',async()=>{
  const bytes=new TextEncoder().encode('第一回 故事\n上篇\n尾声：一只小舟，随风飘摇。天已明。\n第二回 新篇\n下篇\n尾声\n结束')
  const {chapters}=await openText(bytes,'合成测试')
  assert.equal(chapters.length,3)
  assert.equal(chapters[0].paragraphs[1],'尾声：一只小舟，随风飘摇。天已明。')
  assert.equal(chapters[2].title,'尾声')
})
test('分离排版时只取回经过字节核对的正文范围，镜像换版不会显示未核对的内容',async()=>{
  const {verifiedSlice}=await import('../library/source.mjs')
  const body=Buffer.from('合成篇目\r\n这是一段测试。')
  const bytes=Buffer.concat([Buffer.from('PRE'),body,Buffer.from('END')])
  const correct=[3,body.length,createHash('sha256').update(body).digest('hex')]
  assert.equal(Buffer.from(await verifiedSlice(bytes,[[3,99,correct[2]],correct])).toString(),body.toString())
  bytes[5]^=1
  assert.equal(await verifiedSlice(bytes,[correct]),undefined)
})
