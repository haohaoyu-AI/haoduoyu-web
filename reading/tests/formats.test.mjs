import test from 'node:test'
import assert from 'node:assert/strict'
import { openDocument } from '../formats/index.mjs'
import { relativePath } from '../formats/archive.mjs'
import { sampleEpub } from './formats-fixtures.mjs'

const read = (value, name, signal) => openDocument(new Blob([value]), { name, signal })
const epub = changes => read(sampleEpub(changes), '样例.epub')

test('UTF-8 BOM, CRLF, metadata, chapter headings and inline text', async () => {
  const doc = await read('\ufeff书名：春水\r\n作者：周舟\r\n序言\n　你好。\r第一章 看海\n明天。\n第１２章\n晚安。', '标题.TXT')
  assert.deepEqual(doc, {
    title: '春水', author: '周舟',
    chapters: [
      { title: '序言', paragraphs: ['你好。'] },
      { title: '第一章 看海', paragraphs: ['明天。'] },
      { title: '第１２章', paragraphs: ['晚安。'] },
    ],
  })
})

test('GB18030, multi-byte supplementary character and filename fallback', async () => {
  const bytes = Uint8Array.of(0xd6, 0xd0, 0xce, 0xc4, 0x90, 0x30, 0x81, 0x30)
  const doc = await read(bytes, '一本小书.txt')
  assert.equal(doc.title, '一本小书')
  assert.equal(doc.chapters[0].paragraphs[0], '中文\u{10000}')
})

test('Unbroken prose is split without splitting surrogate pairs or losing text', async () => {
  const story = '云'.repeat(999) + '𠀀' + '潮来潮往。'.repeat(10000)
  const result = await read(story, '没有换行.txt')
  const lines = result.chapters.flatMap(ch => ch.paragraphs)
  assert(result.chapters.length > 1)
  assert(lines.every(line => line.length <= 1000 && line.isWellFormed()))
  assert.equal(lines.join(''), story)
})

test('Volume headings survive consecutive titles and very short lines are bounded', async () => {
  const doc = await read('第一卷\n第一章\n第一回到家。\n' + '风\n'.repeat(2999), '船.txt')
  assert.equal(doc.chapters[0].title, '第一卷 · 第一章')
  assert.equal(doc.chapters[0].paragraphs[0], '第一回到家。')
  assert.equal(doc.chapters.length, 3)
  assert.equal(doc.chapters[2].paragraphs.length, 1000)
})

test('The spine takes priority over manifest order and resolves Chinese paths and nav labels', async () => {
  const doc = await epub()
  assert.equal(doc.title, '潮汐笔记')
  assert.equal(doc.author, '小舟')
  assert.deepEqual(doc.chapters, [
    { title: '清晨的小船', paragraphs: ['天刚亮，一只小船从浅湾里划出来。', '船桨在水里轻轻一转，金色的波纹就散开了。'] },
    { title: '傍晚的渔灯', paragraphs: ['傍晚，堤岸上的孩子们开始数渔灯。', '海上亮起一盏，天上也亮起一盏。'] },
  ])
})

test('EPUB 2 NCX provides a missing title, only linear chapters are read', async () => {
  const doc = await epub({
    '书/目录/book.opf': `<package><manifest>
      <item id="nav" href="./toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="b" href="../正文/晚.xhtml" media-type="application/xhtml+xml"/>
      <item id="a" href="../正文/晨.xhtml" media-type="application/xhtml+xml"/>
      </manifest><spine toc="nav"><itemref idref="a" linear="no"/><itemref idref="b"/></spine></package>`,
    '书/目录/toc.ncx': `<ncx><navMap><navPoint>
      <navLabel><text>第九回</text></navLabel><content src="../正文/晚.xhtml#p2"/>
      </navPoint></navMap></ncx>`,
  })
  assert.equal(doc.title, '样例')
  assert.equal(doc.chapters.length, 1)
  assert.equal(doc.chapters[0].title, '第九回')
})

test('TOC fragments and repeated top-level headings open chapters inside the same spine item', async () => {
  const doc = await epub({
    '书/目录/toc.xhtml': '<html><body><nav role="doc-toc"><a href="../正文/晨.xhtml#%E6%B5%B7">海</a><a href="../正文/晨.xhtml#帆">帆</a></nav></body></html>',
    '书/正文/晨.xhtml': '<html><body><p id="海">海天一色。</p><div id="帆">远处的帆。</div></body></html>',
    '书/正文/晚.xhtml': '<html><body><h1>渔船</h1><h2>小节</h2><p>回到码头。</p><h1>落日</h1><p>天边的云。</p></body></html>',
  })
  assert.deepEqual(doc.chapters, [
    { title: '海', paragraphs: ['海天一色。'] },
    { title: '帆', paragraphs: ['远处的帆。'] },
    { title: '渔船', paragraphs: ['小节', '回到码头。'] },
    { title: '落日', paragraphs: ['天边的云。'] },
  ])
})

test('Markup, resources, script and ruby readings stay out of body text', async () => {
  const doc = await epub({
    '书/正文/晨.xhtml': `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "https://invalid.test/book.dtd">
      <html><head><title>上篇</title><style>body { display: none }</style></head><body>
      <script src="https://invalid.test/book.js">nothing()</script><p hidden="">隐藏</p>
      <p><ruby>字<rt>zì</rt></ruby>句&amp;标点<br/>第二行&nbsp;文字。</p>
      <div><p>段落 <a href="https://invalid.test/">链接</a>。</p></div>
      <iframe>外站</iframe><svg><title>插图</title></svg></body></html>`,
  })
  assert.deepEqual(doc.chapters[0].paragraphs, ['字句&标点', '第二行 文字。', '段落 链接。'])
})

test('Archive resolution stays within the archive root', () => {
  const base = 'OPS/package.opf'
  assert.equal(relativePath(base, './正文/%E4%B9%A6.xhtml#p2'), 'OPS/正文/书.xhtml')
  for (const path of ['//invalid.test', 'https://invalid.test', '/a/b', '../%2E%2E/a', 'C:\\book', '%2Fa']) {
    assert.equal(relativePath(base, path), null)
  }
})

const sealed = (method, uri) => `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData><enc:EncryptionMethod Algorithm="${method}"/><enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData></enc:EncryptedData></encryption>`

test('Obfuscated embedded fonts do not stop a readable book from opening', async () => {
  for (const method of ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']) {
    const doc = await epub({ 'META-INF/encryption.xml': sealed(method, '书/fonts/song.ttf'), '书/fonts/song.ttf': 'x' })
    assert.equal(doc.chapters.length, 2)
  }
  // 混淆了几十个字体的书，加密清单很长，也照样能开。
  const many = '<encryption>' + sealed('http://www.idpf.org/2008/embedding', '书/fonts/song.ttf').replace(/<\/?encryption[^>]*>/g, '').repeat(60) + '</encryption>'
  assert.equal((await epub({ 'META-INF/encryption.xml': many })).chapters.length, 2)
})

test('A comic with a few words of copyright text is explained instead of opening empty', async () => {
  const page = '<html><body>' + '<div><img src="p.jpg"/></div>'.repeat(30) + '<p>版权所有</p></body></html>'
  await assert.rejects(epub({ '书/正文/晨.xhtml': page, '书/正文/晚.xhtml': page }), /主要是图片/u)
  const prose = '<html><body>' + ('<div><img src="p.jpg"/></div><p>' + '有图也有字。'.repeat(20) + '</p>').repeat(12) + '</body></html>'
  assert.equal((await epub({ '书/正文/晨.xhtml': prose })).chapters.length, 2)
})

test('Encrypted, damaged, incomplete and empty EPUBs fail with an explanation', async () => {
  const zip = sampleEpub()
  zip[6] |= 1
  await assert.rejects(read(zip, '加密.epub'), /加密/u)
  for (const file of ['书/正文/晨.xhtml', '书/目录/book.opf', '书/目录/toc.xhtml']) {
    await assert.rejects(epub({ 'META-INF/encryption.xml': sealed('http://www.w3.org/2001/04/xmlenc#aes128-cbc', encodeURI(file)) }), /加密/u)
  }
  await assert.rejects(epub({ '书/正文/晨.xhtml': null }), /缺少/u)
  await assert.rejects(epub({ '书/正文/晨.xhtml': '<html><body>坏章节</html>' }), /XML/u)
  await assert.rejects(epub({ '书/正文/晨.xhtml': '<!DOCTYPE html [<!ENTITY x "a">]><html/>' }), /实体/u)
  await assert.rejects(epub({ '书/正文/晨.xhtml': '<html/>', '书/正文/晚.xhtml': '<html/>' }), /主要是图片/u)
  await assert.rejects(read(zip.subarray(0, 10), '不完整.epub'), /损坏/u)
})

test('Per-chapter expanded byte limit rejects a large chapter before extracting it', async () => {
  await assert.rejects(epub({ '书/正文/晨.xhtml': 'x'.repeat(8 * 1024 * 1024 + 1) }), /过大/u)
})

test('The actual expanded size and CRC must agree with the directory', async () => {
  // The first non-mimetype entry is container.xml.
  const zip = sampleEpub()
  const view = new DataView(zip.buffer, zip.byteOffset, zip.length)
  const first = view.getUint32(zip.length - 6, true)
  const container = first + 46 + view.getUint16(first + 28, true)
  const size = view.getUint32(container + 24, true)
  view.setUint32(container + 24, size - 1, true)
  await assert.rejects(read(zip, '错误体积.epub'), /损坏/u)
  view.setUint32(container + 24, size, true)
  zip[container + 16] ^= 1
  await assert.rejects(read(zip, '错误校验值.epub'), /损坏/u)
})

test('File limits, empty input, bad types, binary data, malformed PDF and cancellation', async () => {
  const fake = { size: 17 * 1024 * 1024, arrayBuffer() { assert.fail('must check before reading') } }
  await assert.rejects(openDocument(fake, { name: '大书.txt' }), /16 MiB/u)
  await assert.rejects(openDocument({ ...fake, size: fake.size * 8 }, { name: '大书.epub' }), /128 MiB/u)
  await assert.rejects(read('', '空白.txt'), /为空/u)
  await assert.rejects(read('abc', '其他.docx'), /请选择/u)
  await assert.rejects(read('binary\x00', '其他.txt'), /纯文本/u)
  await assert.rejects(read('bad', '一本书.pdf'), /文件头/u)
  await assert.rejects(read('abc', '书.txt', AbortSignal.abort()), { name: 'AbortError' })
  const controller = new AbortController()
  const pending = read('慢慢读。\n'.repeat(100000), '长篇.txt', controller.signal)
  setTimeout(() => controller.abort(), 0)
  await assert.rejects(pending, { name: 'AbortError' })
})
