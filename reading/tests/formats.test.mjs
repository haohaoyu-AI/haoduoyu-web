import test from 'node:test'
import assert from 'node:assert/strict'
import { openDocument } from '../formats/index.mjs'
import { relativePath } from '../formats/archive.mjs'
import { createHash } from 'node:crypto'
import { nestedEpub, sampleEpub } from './formats-fixtures.mjs'
import { comicEpub } from './pictures-fixtures.mjs'
import { layByTitle, pageToc } from '../formats/toc.mjs'
import { above, chapterFor, numberIn, rowAt, rowsOf, searchRows, unfolded } from '../ui/contents.mjs'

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

// 目录分层只加在旁边。下面几本的章名、段落，用网站 346（1321f2bb）的代码切出来算过摘要，一个字都不能变。
const volumes = ['书名：长卷', '目录', '第一卷 风起', '第一章 退潮', '第二章 灯塔', '第二卷 归港', '第三章 来信', '第一卷 风起', '第一章 退潮', '潮水退了。', '第二章 灯塔', '灯亮着。'.repeat(8000),
  '第二卷 归港', '卷首的话。', '第三章 来信', '信到了。', '第一节 上', '第一回到家。', '番外 一', '后来的事。', '第三部手机', '他买了第三部手机。', '后记', '写完了。'].join('\n')
const anchored = { '书/目录/toc.xhtml': `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
    <li><span>上编</span><ol><li><a href="../正文/晨.xhtml">晨<b>间</b></a><ol><li><a href="../正文/晨.xhtml#s1">一</a></li><li><a href="../正文/晨.xhtml#s2">二</a></li></ol></li></ol></li>
    <li><a href="../正文/插图.xhtml">插图</a></li>
    <li>下编<ol><li><a href="../正文/晚.xhtml#p2">晚间</a></li></ol></li>
    <li><a href="../正文/没有.xhtml">缺页</a></li></ol></nav><nav epub:type="landmarks"><ol><li><a href="../正文/晨.xhtml">正文</a></li></ol></nav></body></html>`,
  '书/正文/晨.xhtml': '<html><body><h1>晨间</h1><h2 id="s1">一</h2><p>天亮了。</p><p>船出去了。</p><h2 id="s2">二</h2><p>灯灭了。</p></body></html>' }
const digest = chapters => createHash('sha256').update(JSON.stringify(chapters)).digest('hex').slice(0, 16)
const outline = doc => doc.toc.map(row => '　'.repeat(row.level) + row.title + ' ' + row.chapter)
test('Adding levels to the contents never changes how chapters and paragraphs are cut', async () => {
  const books = {
    nav: [nestedEpub({ lines: 3 }), '卷.epub'], ncx: [nestedEpub({ lines: 3, ncx: true }), '卷.epub'], volumes: [volumes, '卷.txt'],
    anchored: [sampleEpub(anchored), '锚.epub'], sample: [sampleEpub(), '样.epub'],
  }
  const cut = {}
  for (const [name, [value, file]] of Object.entries(books)) {
    const { chapters } = await read(value, file)
    cut[name] = chapters.length + ' ' + digest(chapters)
  }
  assert.deepEqual(cut, {
    nav: '86 02af56d6fd07ffcc', ncx: '86 02af56d6fd07ffcc', volumes: '10 737649dc643823c2', anchored: '3 828b5bf44c706ed1', sample: '2 e7cb301737a8fab5',
  })
})
test('Volumes, chapters and sections in an EPUB 2 or 3 contents become levels', async () => {
  for (const ncx of [false, true]) {
    const doc = await read(nestedEpub({ each: 2, lines: 2, ncx }), '卷.epub')
    assert.deepEqual(outline(doc), ['海上長卷 0', '第一卷 風起 1', '　第一章 燈塔 1', '　第二章 補網 2', '第二卷 長信 3', '　第三章 來信 3', '　　上篇 來信 4', '　　下篇 大霧 5',
      '　第四章 大霧 6', '　　上篇 大霧 7', '　　下篇 聽雨 8', '第三卷 舊網 9', '　第五章 聽雨 10', '　第六章 夜航 11', '第四卷 遠行 12', '　第七章 退潮 12', '　第八章 燈塔 13',
      '第五卷 歸港 14', '　第九章 補網 14', '　第十章 來信 15'])
  }
})
test('Unlinked headings group what is below them, entries without text are dropped, flat books stay flat', async () => {
  const doc = await epub(anchored)
  assert.deepEqual(outline(doc), ['上编 0', '　晨间 0', '　　一 0', '　　二 1', '下编 2', '　晚间 2'])
  assert.equal('toc' in await epub(), false)
  assert.equal('toc' in await read('第一章 甲\n一。\n第二章 乙\n二。', '平.txt'), false)
  // 目录只有一层，卷名也混在里面时，按标题分。
  const flat = await epub({ '书/目录/toc.xhtml': `<html><body><nav role="doc-toc"><ol><li><a href="../正文/晨.xhtml">第一卷 晨</a></li><li><a href="../正文/晨.xhtml#first">第一章 船</a></li>
    <li><a href="../正文/晚.xhtml">第二章 灯</a></li></ol></nav></body></html>` })
  assert.deepEqual(outline(flat), ['第一卷 晨 0', '　第一章 船 0', '　第二章 灯 1'])
  // 卷名和章名写在一行、指的文件又不存在的，不留一个点不动的卷名。
  const lost = await epub({ '书/目录/toc.xhtml': `<html><body><nav role="doc-toc"><ol><li><a href="../正文/晨.xhtml">第一卷 晨</a></li><li><a href="../正文/晨.xhtml#first">第一章 船</a></li>
    <li><a href="../正文/晚.xhtml">第二章 灯</a></li><li><a href="../正文/没有.xhtml">第三卷 夜 第九章 星</a></li></ol></nav></body></html>` })
  assert.deepEqual(outline(lost), outline(flat))
})
test('TXT headings are layered by volume, chapter and section', async () => {
  const doc = await read(volumes, '卷.txt')
  assert.deepEqual(outline(doc), ['正文 0', '第一卷 风起 1', '　第一章 退潮 1', '　第二章 灯塔 2', '　第二章 灯塔（2） 3', '第二卷 归港 4', '　第三章 来信 5', '　　第一节 上 6', '　番外 一 7', '　第三部手机 8', '后记 9'])
  // 卷名写在每一章前面的，只列一次。
  assert.deepEqual(layByTitle([['第一卷 风起 第一章 甲'], ['第一卷 风起 第二章 乙'], ['第二卷 第三章 丙']].map((titles, chapter) => ({ titles, chapter }))).map(r => r.level + r.title),
    ['0第一卷 风起', '1第一章 甲', '1第二章 乙', '0第二卷', '1第三章 丙'])
})
test('A comic reads its own contents only when asked, one entry per page counts as none', async () => {
  const nav = hrefs => new TextEncoder().encode('<html><body><nav role="doc-toc"><ol>' + hrefs.map((n, i) => `<li><a href="html/${String(n).padStart(4, '0')}.xhtml">第 ${i + 1} 话</a></li>`).join('') + '</ol></nav></body></html>')
  const comic = async hrefs => read(comicEpub({ pages: 20, extra: hrefs ? { 'OPS/nav.xhtml': nav(hrefs) } : {}, linked: !!hrefs }), '漫画.epub')
  assert.deepEqual((await (await comic([1, 8, 15])).loadToc()), [0, 7, 14].map((chapter, i) => ({ title: `第 ${i + 1} 话`, chapter, level: 0 })))
  assert.equal(await (await comic(Array.from({ length: 20 }, (_, i) => i + 1))).loadToc(), null)
  assert.equal(await (await comic(null)).loadToc(), null)
  assert.equal(pageToc([], 10), null)
})
test('The contents list folds volumes, finds the current chapter and searches titles and numbers', () => {
  const toc = [['第一卷 風起', 0, 0], ['第一章 燈塔', 0, 1], ['第二章 退潮', 1, 1], ['第二卷 歸港', 2, 0], ['第三章 來信', 2, 1], ['上', 2, 2], ['下', 3, 2], ['第十二章 尾', 4, 1]]
    .map(([title, chapter, level]) => ({ title, chapter, level }))
  const chapters = toc.slice(0, 5).map(() => ({ title: '某' })), rows = rowsOf(chapters, toc)
  assert.deepEqual(rows.map(r => [r.up, r.kids]), [[-1, true], [0, false], [0, false], [-1, true], [3, true], [4, false], [4, false], [3, false]])
  assert.deepEqual([0, 1, 2, 3, 4].map(i => rowAt(rows, i)), [1, 2, 5, 6, 7])
  assert.deepEqual(above(rows, 5), [3, 4])
  assert.deepEqual(unfolded(rows, new Set()), [0, 3])
  assert.deepEqual(unfolded(rows, new Set([3])), [0, 3, 4, 7])
  const simple = text => text.replace('燈', '灯').replace('歸', '归'), find = words => searchRows(rows, chapters, words, simple).map(r => r.i + (r.nth ? '节' : ''))
  assert.deepEqual([find('灯塔'), find('燈塔'), find('第二卷归港'), find('12'), find('4'), find(' '), find('没有')], [['1'], ['1'], ['3'], ['7'], ['6节'], [], []])
  assert.deepEqual(['第十二章', '第一百零三回', '第２０章', '第二十卷', '第一二三章', '序章', '第一千二百章'].map(numberIn), [12, 103, 20, 20, 123, null, 1200])
  // 打数字回车：先认章号，没有这个章号才当第几节；第二卷和第二章都有时去第二章；几卷都有第一章时按第几节。
  assert.deepEqual([1, 2, 12, 4, 5, 99].map(n => chapterFor(rows, chapters, n)), [0, 1, 4, 3, 4, undefined])
  const again = ['第一章 甲', '第二章 乙', '第一章 丙', '第二章 丁'].map((title, chapter) => ({ title, chapter, level: 0 }))
  assert.deepEqual([1, 2, 3].map(n => chapterFor(rowsOf(again, again), again, n)), [0, 1, 2])
  assert.deepEqual(rowsOf([{ title: '甲' }, { title: '乙' }]).map(r => [r.title, r.level, r.kids]), [['甲', 0, false], ['乙', 0, false]])
})
