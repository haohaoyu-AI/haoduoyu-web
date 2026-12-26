// Entirely synthetic books, generated in memory. No downloads or user data.
import { strToU8, zipSync } from 'fflate'

export function sampleEpub(overrides = {}) {
  const files = {
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="书/目录/book.opf"/></rootfiles></container>',
    '书/目录/book.opf': `<package xmlns:dc="http://purl.org/dc/elements/1.1/">
      <metadata><dc:title>潮汐笔记</dc:title><dc:creator>小舟</dc:creator></metadata>
      <manifest>
        <item id="nav" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>
        <item id="b" href="../正文/晚.xhtml" media-type="application/xhtml+xml"/>
        <item id="a" href="../正文/%E6%99%A8.xhtml#first" media-type="application/xhtml+xml"/>
      </manifest>
      <spine><itemref idref="a"/><itemref idref="b"/></spine>
    </package>`,
    '书/目录/toc.xhtml': `<html xmlns:epub="http://www.idpf.org/2007/ops">
      <body><nav epub:type="toc"><ol>
        <li><a href="../正文/晨.xhtml">清晨的小船</a></li>
        <li><a href="../正文/晚.xhtml#p2">傍晚的渔灯</a></li>
      </ol></nav></body></html>`,
    '书/正文/晨.xhtml': `<html><head><title>上篇</title></head><body>
      <h1 id="first">清晨的小船</h1>
      <p>天刚亮，一只小船从浅湾里划出来。</p>
      <p>船桨在水里轻轻一转，<em>金色的波纹</em>就散开了。</p>
    </body></html>`,
    '书/正文/晚.xhtml': `<html><head><title>下篇</title></head><body>
      <p id="p2">傍晚，堤岸上的孩子们开始数渔灯。</p>
      <p>海上亮起一盏，天上也亮起一盏。</p>
    </body></html>`,
    ...overrides,
  }
  const entries = { mimetype: [strToU8('application/epub+zip'), { level: 0 }] }
  for (const [name, text] of Object.entries(files)) {
    if (text !== null) entries[name] = strToU8(text)
  }
  return zipSync(entries)
}

export function samplePdf() {
  // Valid, two-page PDF using GB-EUC-H (GB2312), no embedded font.
  const page = stream => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 480]
    /Resources << /Font << /F1 5 0 R >> >> /Contents ${stream} 0 R >>`
  function content(heading, line, number) {
    const drawing = [
      '0.98 0.97 0.94 rg 0 0 360 480 re f',
      '0.15 0.35 0.35 rg 32 330 296 1 re f',
      'BT /F1 22 Tf 32 354 Td <' + heading + '> Tj ET',
      'BT /F1 14 Tf 32 292 Td <' + line + '> Tj ET',
      'BT /F1 12 Tf 32 30 Td <' + number + '> Tj ET',
    ].join('\n')
    return '<< /Length ' + drawing.length + ' >>\nstream\n' + drawing + '\nendstream'
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    page(7), page(8),
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /GB-EUC-H /DescendantFonts [6 0 R] >>',
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light
       /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>`,
    content('c7e5b3bfb5c4d0a1b4ac', 'c2fdcfc2c0b4a3acb6c1d2bbbbe1b6f9a1a3', 'b5dad2bbd2b3'),
    content('b0f8cdedb5c4d3e6b5c6', 'b7adb5bdcfc2d2bbd2b3a3acbaa3c3e6c9cfd3d0c1cbd0c7b9e2a1a3', 'b5dab6fed2b3'),
    '<< /Title <FEFF542C89C16D7798CE> /Author <FEFF5C0F821F> >>',
  ]
  let data = '%PDF-1.7\n'
  const offsets = []
  for (const object of objects) {
    offsets.push(data.length)
    data += offsets.length + ' 0 obj\n' + object + '\nendobj\n'
  }
  const start = data.length
  data += 'xref\n0 10\n0000000000 65535 f \n'
  for (const offset of offsets) data += String(offset).padStart(10, '0') + ' 00000 n \n'
  data += 'trailer\n<< /Size 10 /Root 1 0 R /Info 9 0 R >>\nstartxref\n' + start + '\n%%EOF\n'
  return strToU8(data)
}
