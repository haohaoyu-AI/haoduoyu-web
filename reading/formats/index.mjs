import { MiB, openText, titleText } from './text.mjs'
import { openEpub, openPictures } from './epub.mjs'
import { openPdf } from './pdf.mjs'

const formats = new Map([
  ['text/plain', 'txt'], ['application/epub+zip', 'epub'], ['application/pdf', 'pdf'],
])

export async function openDocument(blob, { name = blob?.name || '', signal } = {}) {
  signal?.throwIfAborted()
  if (!blob?.size || !blob.arrayBuffer) throw new Error('文件为空，无法打开。')
  if (blob.size > 128 * MiB) throw new Error('书籍最大支持 128 MiB。')

  const filename = String(name).split(/[\\/]/u).pop().trim()
  const extension = /\.([^.]+)$/u.exec(filename)?.[1].toLowerCase()
  const format = extension || formats.get(blob.type?.split(';')[0])
  const title = titleText(filename.replace(/\.(?:epub|txt|pdf)$/iu, '')) || '未命名书籍'
  if (format && !['txt', 'epub', 'pdf'].includes(format)) {
    throw new Error('请选择 EPUB、TXT 或 PDF 书籍。')
  }
  if (format === 'txt' && blob.size > 16 * MiB) throw new Error('TXT 最大支持 16 MiB。')

  if (format === 'epub') {
    const slice = async (from, to) => new Uint8Array(await blob.slice(from, to + 1).arrayBuffer())
    // 目录读不出来时不在这里下结论，交给下面按整本检查，给出确切原因。
    const comic = await openPictures(slice, blob.size, title, signal).catch(error => { signal?.throwIfAborted(); void error; return null })
    if (comic) return comic
  }
  const bytes = new Uint8Array(await blob.arrayBuffer())
  signal?.throwIfAborted()
  const header = new TextDecoder().decode(bytes.subarray(0, 1024))
  if (format === 'pdf' || (!format && header.includes('%PDF-'))) {
    if (!header.includes('%PDF-')) throw new Error('PDF 文件头无效。')
    return openPdf(bytes, title, signal)
  }
  if (format === 'epub' || (!format && header.startsWith('PK\x03\x04'))) {
    return openEpub(bytes, title, signal)
  }
  if (bytes.length > 16 * MiB) throw new Error('TXT 最大支持 16 MiB。')
  return openText(bytes, title, signal)
}

// 云盘里的图片书不整本下载。range(from, to) 只取一段；返回 null 说明不是图片书，要整本取回来再打开。
export async function openRemotePictures(range, size, name, signal) {
  const title = titleText(name.replace(/\.epub$/iu, '')) || '未命名书籍'
  return openPictures(range, size, title, signal)
}
