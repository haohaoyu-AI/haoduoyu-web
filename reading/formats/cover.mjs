// 书里自带的封面。只看压缩包目录、书籍目录和封面那一张图，不整本取。拿不准就说没有，不猜。
import { openRemoteArchive, relativePath } from './archive.mjs'
import { container, locked, packagePath, sealed, walk } from './epub.mjs'
import { MiB } from './text.mjs'

// 一本书为了封面最多取这么多。目录大得出奇、或封面图太大的，就不要了。
export const most = 6 * MiB
const imageLimit = 4 * MiB
const pageTypes = ['application/xhtml+xml', 'text/html']

// 从文件开头认图片，并读出宽和高。解码以前先看尺寸，免得一张小文件撑开成几亿像素。
export function sizeOf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const text = (from, length) => String.fromCharCode(...bytes.subarray(from, from + length))
  const found = (type, width, height) => width > 0 && height > 0 ? { type, width, height } : null
  if (bytes.length < 30) return null
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return found('image/png', view.getUint32(16), view.getUint32(20))
  if (/^GIF8[79]a$/.test(text(0, 6))) return found('image/gif', view.getUint16(6, true), view.getUint16(8, true))
  if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') {
    const kind = text(12, 4), u24 = at => bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16
    if (kind === 'VP8X') return found('image/webp', u24(24) + 1, u24(27) + 1)
    if (kind === 'VP8L') {
      const packed = view.getUint32(21, true)
      return found('image/webp', (packed & 0x3fff) + 1, (packed >>> 14 & 0x3fff) + 1)
    }
    return kind === 'VP8 ' ? found('image/webp', view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff) : null
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null
    const mark = bytes[at + 1]
    if (mark === 0xff) { at++; continue }
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) return found('image/jpeg', view.getUint16(at + 7), view.getUint16(at + 5))
    if (mark === 0xda || mark === 0xd9) return null
    at += mark === 0x01 || mark >= 0xd0 && mark <= 0xd8 ? 2 : 2 + view.getUint16(at + 2)
  }
  return null
}
// 封面是竖着的，或差不多方的。横的多半是插图、题花，太小的多半是图标。
export const looksRight = (size, sure) => !!size && size.width >= 120 && size.height >= 160 && size.width * size.height <= 40e6 &&
  size.width / size.height >= (sure ? 0.4 : 0.5) && size.width / size.height <= (sure ? 1.1 : 0.9)

// 书籍目录里标明的封面，按可靠的先后排。有的标的是图，有的标的是一张网页。
function covers(bytes, path) {
  const items = new Map(), spine = []
  let named, guide
  walk(bytes, {
    open(tag, attrs, parent) {
      if (tag === 'meta' && parent === 'metadata' && attrs.name?.toLowerCase() === 'cover') named ||= attrs.content
      else if (tag === 'item' && parent === 'manifest' && attrs.id) {
        items.set(attrs.id, { file: relativePath(path, attrs.href), type: attrs['media-type'] || '', cover: attrs.properties?.split(/\s+/u).includes('cover-image') })
      } else if (tag === 'reference' && parent === 'guide' && attrs.type?.toLowerCase() === 'cover') guide ||= relativePath(path, attrs.href)
      else if (tag === 'itemref' && parent === 'spine') spine.push(attrs.idref)
    },
  })
  const all = [...items.values()].filter(item => item.file)
  const byName = named && (items.get(named) || all.find(item => item.file === relativePath(path, named)))
  const first = spine.map(id => items.get(id)).find(item => item?.file)
  return [all.find(item => item.cover), byName, guide && all.find(item => item.file === guide)].filter(item => item?.file).map(item => ({ ...item, sure: true }))
    .concat(first ? [{ ...first, sure: false }] : [])
}
// 一页里只有一张图、几乎没有字，才算「整页就是一张图」。
function onlyImage(bytes, file) {
  const images = new Set()
  let inBody = false, skip = 0, letters = 0
  walk(bytes, {
    open(tag, attrs) {
      if (tag === 'body') inBody = true
      if (skip || tag === 'style' || tag === 'script' || tag === 'title') skip++
      if (inBody && !skip && (tag === 'img' || tag === 'image')) images.add(relativePath(file, tag === 'img' ? attrs.src : attrs['xlink:href'] || attrs.href))
    },
    text(value) { if (inBody && !skip) letters += value.replace(/\s/gu, '').length },
    close() { if (skip) skip-- },
  })
  return images.size === 1 && letters <= 20 ? [...images][0] : null
}

/**
 * 从 EPUB 里取封面图。range(from, to) 给出这一段字节，含两端。
 * 有就返回 {bytes, type, width, height, sure}；sure 是书里明确标了封面，不是照第一页推的。
 * 没有、拿不准、文件坏了都返回 null。range 自己报的错（断网、被取消）原样抛出，那是没取到，不是没有。
 */
export async function epubCover(source, size, signal) {
  let spent = 0, lost
  const take = async (from, to) => {
    signal?.throwIfAborted()
    spent += to - from + 1
    if (spent > most) throw new Error('为了封面取得太多了')
    try { return await source(from, to) } catch (error) { lost = error || new Error('没有取到'); throw lost }
  }
  try {
    // 书籍目录多半在文件最前面，和结尾的清单同时取，少等一个来回。
    const first = Math.min(size, 48 * 1024), head = take(0, first - 1)
    head.catch(() => {})
    const range = async (from, to) => to < first ? (await head).subarray(from, to + 1) : take(from, to)
    const archive = await openRemoteArchive(range, size)
    const closed = locked(archive.has(sealed) && await archive.read(sealed, MiB))
    const read = async (path, limit) => closed.has(path) ? null : archive.read(path, limit)
    const path = packagePath(await read(container, 256 * 1024))
    const tried = new Set()
    for (const { file, type, sure } of covers(await read(path, 2 * MiB), path)) {
      let image = file
      if (pageTypes.includes(type)) {
        const page = archive.has(file) && archive.size(file) <= 64 * 1024 && await read(file, 64 * 1024)
        image = page && onlyImage(page, file)
      } else if (!type.startsWith('image/')) continue
      if (!image || tried.has(image) || !archive.has(image) || archive.size(image) > imageLimit) continue
      tried.add(image)
      const bytes = await read(image, imageLimit), found = bytes && sizeOf(bytes)
      if (looksRight(found, sure)) return { ...found, bytes, sure }
    }
    return null
  } catch {
    signal?.throwIfAborted()
    if (lost) throw lost
    return null
  }
}
