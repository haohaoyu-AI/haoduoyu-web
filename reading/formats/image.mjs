// 认图片、看尺寸。单独一个小文件，书架取封面时不用连带把读书的程序也载进来。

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
// 四千万像素以上的不解码：文件再小，解开也要上百兆内存，手机受不了。
export const tooBig = size => !!size && size.width * size.height > 40e6
// 封面是竖着的，或差不多方的。横的多半是插图、题花，太小的多半是图标。
export const looksRight = (size, sure) => !!size && size.width >= 120 && size.height >= 160 && !tooBig(size) &&
  size.width / size.height >= (sure ? 0.4 : 0.5) && size.width / size.height <= (sure ? 1.1 : 0.9)
