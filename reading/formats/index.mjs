import { MiB, openText, titleText } from './text.mjs'
import { openEpub } from './epub.mjs'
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
