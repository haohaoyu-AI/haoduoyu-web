// Entirely synthetic books, generated in memory. No downloads or user data.
import { strToU8, zipSync } from 'fflate'

export function sampleEpub(overrides = {}, title = '潮汐笔记', author = '小舟') {
  const files = {
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="书/目录/book.opf"/></rootfiles></container>',
    '书/目录/book.opf': `<package xmlns:dc="http://purl.org/dc/elements/1.1/">
      <metadata><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator></metadata>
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

// 带层级目录的长书：卷、章、节。卷名多半单独占一页，没有正文；第三卷有卷首语；第二卷的章里还分节。全是现编的。
const digits = '一二三四五六七八九'
export function hanNumber(n) {
  if (n >= 100) return digits[Math.floor(n / 100) - 1] + '百' + (n % 100 ? (n % 100 < 10 ? '零' : n % 100 < 20 ? '一' : '') + hanNumber(n % 100) : '')
  return n < 10 ? digits[n - 1] : (n < 20 ? '' : digits[Math.floor(n / 10) - 1]) + '十' + (n % 10 ? digits[n % 10 - 1] : '')
}
const volumeNames = ['風起', '長信', '舊網', '遠行', '歸港']
const chapterNames = ['退潮', '燈塔', '補網', '來信', '大霧', '聽雨', '夜航']
const tale = ['潮水退到很远的地方，滩涂上留下弯弯曲曲的水痕。', '老周把船拴好，坐在石阶上等天亮，手里的灯晃了一下，又稳住了。', '镇上的人都说，赶海要看月亮，读书也要看月亮。',
  '孩子们在堤上跑来跑去，数着远处的渔灯，数到二十就乱了，只好重新开始。', '他想起很多年前父亲说过的话：慢一点，海不会跑。']
export function nestedEpub({ volumes = 5, each = 12, lines = 9, ncx = false, title = '海上長卷' } = {}) {
  const files = {}, spine = [], tree = []
  const page = (name, body) => {
    files['OPS/' + name] = `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body>${body}</body></html>`
    spine.push(name)
  }
  page('copyright.xhtml', '<p>这一页是版权说明，目录里没有列。</p>')
  let n = 0
  for (let v = 1; v <= volumes; v++) {
    const name = '第' + hanNumber(v) + '卷 ' + volumeNames[(v - 1) % 5], kids = []
    page(`v${v}.xhtml`, `<h1>${name}</h1>` + (v === 3 ? '<p>卷首语：旧网补好，还能再用三年。</p>' : ''))
    for (let c = 0; c < each; c++) {
      n++
      const label = '第' + hanNumber(n) + '章 ' + chapterNames[n % 7], file = `c${n}.xhtml`, sections = v === 2 ? ['上', '下'] : []
      const body = (from, count) => Array.from({ length: count }, (_, i) => `<p>${label.slice(0, -3)}第${from + i + 1}段。${tale[(n + i) % 5]}${tale[(n + i * 2 + 1) % 5]}</p>`).join('')
      page(file, `<h2 id="top">${label}</h2>` + body(0, lines) + sections.map((s, i) => `<h3 id="s${i + 1}">${s}篇 ${chapterNames[(n + i) % 7]}</h3>` + body(lines * (i + 1), lines)).join(''))
      kids.push({ title: label, href: file + '#top', kids: sections.map((s, i) => ({ title: `${s}篇 ${chapterNames[(n + i) % 7]}`, href: `${file}#s${i + 1}` })) })
    }
    // 第四卷在目录里只是一行字，没有链接。
    tree.push({ title: name, href: v === 4 && !ncx ? '' : `v${v}.xhtml`, kids })
  }
  const list = items => '<ol>' + items.map(i => `<li>${i.href ? `<a href="${i.href}">${i.title}</a>` : `<span>${i.title}</span>`}${i.kids?.length ? list(i.kids) : ''}</li>`).join('') + '</ol>'
  const points = items => items.map(i => `<navPoint><navLabel><text>${i.title}</text></navLabel><content src="${i.href}"/>${points(i.kids || [])}</navPoint>`).join('')
  files['OPS/toc'] = ncx ? `<ncx><navMap>${points(tree)}</navMap></ncx>` : `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><h1>目录</h1>${list(tree)}</nav></body></html>`
  files['OPS/book.opf'] = `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>${title}</dc:title><dc:creator>小舟</dc:creator></metadata><manifest>
    <item id="toc" href="toc" media-type="${ncx ? 'application/x-dtbncx+xml' : 'application/xhtml+xml'}"${ncx ? '' : ' properties="nav"'}/>${spine.map((f, i) => `<item id="f${i}" href="${f}" media-type="application/xhtml+xml"/>`).join('')}
    </manifest><spine${ncx ? ' toc="toc"' : ''}>${spine.map((_, i) => `<itemref idref="f${i}"/>`).join('')}</spine></package>`
  files['META-INF/container.xml'] = '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'
  return zipSync({ mimetype: [strToU8('application/epub+zip'), { level: 0 }], ...Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])) })
}

// 带书签大纲的文字 PDF。outline：[{title, page, kids}]，page 从 1 起。三种写法轮着用：直接指页、起了名字的、写成动作的。
export function outlinePdf({ pages = 60, outline = [] } = {}) {
  const objects = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  const put = text => objects.push(text)
  const hex = text => '<FEFF' + Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('') + '>'
  const refs = []
  for (let n = 1; n <= pages; n++) {
    const drawing = `BT /F1 20 Tf 32 420 Td (Harbour atlas, page ${n}) Tj ET\nBT /F1 12 Tf 32 380 Td (Boats leave with the tide and come back with the light. Sheet ${n}.) Tj ET`
    const stream = put('<< /Length ' + drawing.length + ' >>\nstream\n' + drawing + '\nendstream')
    refs.push(put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 480] /Resources << /Font << /F1 3 0 R >> >> /Contents ${stream} 0 R >>`))
  }
  const named = []
  let count = 0
  function level(items, parent) {
    const ids = items.map(() => put(''))
    for (const [i, item] of items.entries()) {
      const at = `[${refs[item.page - 1]} 0 R /XYZ 0 480 0]`, way = count++ % 3
      if (way === 1) named.push([`d${named.length}`.padStart(8, '0'), at])
      const kids = item.kids?.length ? level(item.kids, ids[i]) : null
      objects[ids[i] - 1] = `<< /Title ${hex(item.title)} /Parent ${parent} 0 R ${way === 0 ? '/Dest ' + at : way === 1 ? `/Dest (${named.findLast(([, to]) => to === at)[0]})` : `/A << /S /GoTo /D ${at} >>`}` +
        `${i ? ` /Prev ${ids[i - 1]} 0 R` : ''}${i + 1 < ids.length ? ` /Next ${ids[i + 1]} 0 R` : ''}${kids ? ` /First ${kids[0]} 0 R /Last ${kids.at(-1)} 0 R /Count ${kids.length}` : ''} >>`
    }
    return ids
  }
  let tail = ''
  if (outline.length) {
    const root = put(''), top = level(outline, root)
    objects[root - 1] = `<< /Type /Outlines /First ${top[0]} 0 R /Last ${top.at(-1)} 0 R /Count ${top.length} >>`
    const names = put(`<< /Names [${named.sort((a, b) => a[0] < b[0] ? -1 : 1).map(([name, at]) => `(${name}) ${at}`).join(' ')}] >>`)
    tail = ` /Outlines ${root} 0 R /Names << /Dests ${names} 0 R >>`
  }
  objects[0] = '<< /Type /Catalog /Pages 2 0 R' + tail + ' >>'
  objects[1] = `<< /Type /Pages /Kids [${refs.map(r => r + ' 0 R').join(' ')}] /Count ${pages} >>`
  let data = '%PDF-1.7\n'
  const offsets = objects.map((object, i) => {
    const at = data.length
    data += i + 1 + ' 0 obj\n' + object + '\nendobj\n'
    return at
  })
  const start = data.length
  data += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('')
  return strToU8(data + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`)
}
// 合成的文字 PDF：一页三十行，看得出第几行。
export function tallPdf(pages=3,height=594,rows=30){
  const objects=['','','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],put=text=>objects.push(text),refs=[];
  for(let n=1;n<=pages;n++){
    const drawn=Array.from({length:rows},(_,i)=>`BT /F1 12 Tf 32 ${height-40-i*Math.floor((height-80)/rows)} Td (Row ${i+1} on sheet ${n}: boats leave with the tide) Tj ET`).join('\n');
    const words=put('<< /Length '+drawn.length+' >>\nstream\n'+drawn+'\nendstream');
    refs.push(put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 ${height}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${words} 0 R >>`));
  }
  objects[0]='<< /Type /Catalog /Pages 2 0 R >>';
  objects[1]=`<< /Type /Pages /Kids [${refs.map(n=>n+' 0 R').join(' ')}] /Count ${pages} >>`;
  let data='%PDF-1.7\n';
  const offsets=objects.map((body,i)=>{const at=data.length;data+=i+1+' 0 obj\n'+body+'\nendobj\n';return at;}),start=data.length;
  data+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.map(at=>String(at).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(data,'latin1');
}
