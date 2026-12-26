import { Inflate } from 'fflate'
import { MiB } from './text.mjs'

const encrypted = '暂不支持加密的 EPUB，请使用可直接阅读的版本。'
const damaged = 'EPUB 压缩包已损坏，或使用了不支持的压缩格式。'
function check(valid) {
  if (!valid) throw new Error(damaged)
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  return value
})

function unpack(data, entry) {
  let bytes = data
  if (entry.method === 8) {
    bytes = new Uint8Array(entry.size)
    let written = 0
    const stream = new Inflate(chunk => {
      check(written + chunk.length <= bytes.length)
      bytes.set(chunk, written)
      written += chunk.length
    })
    // Bound each inflate step even if the ZIP directory lies about expanded size.
    try {
      for (let i = 0; i < data.length; i += 4096) {
        stream.push(data.subarray(i, i + 4096), i + 4096 >= data.length)
      }
    } catch {
      throw new Error(damaged)
    }
    check(written === bytes.length)
  }
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255]
  check((~crc >>> 0) === entry.crc)
  return bytes
}

// Use only the classic ZIP subset allowed here. Read the directory before
// inflating anything, then extract just the OPF, navigation and spine text.
export function openArchive(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const u16 = index => view.getUint16(index, true)
  const u32 = index => view.getUint32(index, true)
  let end = bytes.length - 22
  const min = Math.max(0, end - 65535)
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  check(end >= min && !u32(end + 4) && u16(end + 8) === u16(end + 10))
  const count = u16(end + 10)
  const directory = u32(end + 16)
  check(count > 0 && directory + u32(end + 12) === end)
  if (count > 16000) throw new Error('EPUB 包内文件过多，请分卷后再打开。')

  const entries = new Map()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  function filename(start, length) {
    check(length > 0 && length <= 2048)
    try {
      return decoder.decode(bytes.subarray(start, start + length)).normalize('NFC')
    } catch {
      throw new Error('EPUB 包内文件名需要使用 UTF-8 编码。')
    }
  }
  let position = directory
  for (let i = 0; i < count; i++) {
    check(position + 46 <= end && u32(position) === 0x02014b50)
    const local = u32(position + 42)
    check(local + 30 <= directory && u32(local) === 0x04034b50)
    const flags = u16(position + 8) | u16(local + 6)
    const method = u16(position + 10)
    if ((flags & 0x2041) || method === 99) throw new Error(encrypted)
    check((method === 0 || method === 8) && method === u16(local + 8))
    const length = u16(position + 28)
    const name = filename(position + 46, length)
    check(length === u16(local + 26) && name === filename(local + 30, length))
    check(!/[\x00-\x1f\\:]/u.test(name) && !name.startsWith('/') && !name.split('/').includes('..'))
    if (/^META-INF\/(?:encryption|rights)\.xml$/iu.test(name)) throw new Error(encrypted)
    check(!entries.has(name))
    const start = local + 30 + length + u16(local + 28)
    const packed = u32(position + 20)
    const size = u32(position + 24)
    check(start + packed <= directory && (method === 8 || size === packed))
    entries.set(name, { start, packed, size, method, crc: u32(position + 16) })
    position += 46 + length + u16(position + 30) + u16(position + 32)
  }
  check(position === end)
  let expanded = 0
  let packed = 0
  return function read(path, limit = 8 * MiB) {
    const entry = entries.get(path)
    if (!entry) throw new Error('EPUB 缺少目录或正文文件。')
    expanded += entry.size
    packed += entry.packed
    if (entry.size > limit || entry.packed > limit + 65536 || expanded > 32 * MiB || packed > 34 * MiB) {
      throw new Error('EPUB 正文解压后过大，请分卷后再打开。')
    }
    return unpack(bytes.subarray(entry.start, entry.start + entry.packed), entry)
  }
}

// Resolve only in-memory archive paths, never file or web URLs.
export function relativePath(base, raw) {
  if (!raw || raw.length > 4096) return null
  let path
  try {
    path = decodeURIComponent(raw.trim().split(/[?#]/u, 1)[0]).normalize('NFC')
  } catch {
    return null
  }
  if (!path || path.startsWith('/') || /[\x00-\x1f\\:]/u.test(path)) return null
  const parts = base.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else if (part && part !== '.') {
      parts.push(part)
    }
  }
  return parts.join('/') || null
}
