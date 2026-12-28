// 书里自带的封面。只看压缩包目录、书籍目录和封面那一张图，不整本取。拿不准就说没有，不猜。
import { openRemoteArchive, relativePath } from './archive.mjs'
import { container, locked, packagePath, sealed, walk } from './epub.mjs'
import { looksRight, sizeOf } from './image.mjs'
import { MiB } from './text.mjs'

// 一本书为了封面最多取这么多。目录大得出奇、或封面图太大的，就不要了。
export const most = 6 * MiB
const imageLimit = 4 * MiB
const pageTypes = ['application/xhtml+xml', 'text/html']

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
