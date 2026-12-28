import { Inflate } from 'fflate'
import { MiB } from './text.mjs'

export const encrypted = '暂不支持加密的 EPUB，请使用可直接阅读的版本。'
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
  read.has = path => entries.has(path)
  return read
  function read(path, limit = 8 * MiB) {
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

// 按段读的压缩包：先取结尾的目录，之后要哪个文件才取哪一段。range(from, to) 返回这一段的字节，含两端。
export async function openRemoteArchive(range, size) {
  check(size >= 22)
  const from = Math.max(0, size - 65557)
  const tail = await range(from, size - 1)
  const last = new DataView(tail.buffer, tail.byteOffset, tail.length)
  let end = tail.length - 22
  while (end >= 0 && (last.getUint32(end, true) !== 0x06054b50 || end + 22 + last.getUint16(end + 20, true) !== tail.length)) end--
  check(end >= 0 && !last.getUint32(end + 4, true))
  const count = last.getUint16(end + 10, true)
  const start = last.getUint32(end + 16, true)
  const length = last.getUint32(end + 12, true)
  check(count > 0 && start + length === from + end && length <= 8 * MiB)
  if (count > 16000) throw new Error('EPUB 包内文件过多，请分卷后再打开。')
  const bytes = start >= from ? tail.subarray(start - from, start - from + length) : await range(start, start + length - 1)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const u16 = index => view.getUint16(index, true)
  const u32 = index => view.getUint32(index, true)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const entries = new Map()
  let position = 0
  for (let i = 0; i < count; i++) {
    check(position + 46 <= length && u32(position) === 0x02014b50)
    const flags = u16(position + 8)
    const method = u16(position + 10)
    if ((flags & 0x2041) || method === 99) throw new Error(encrypted)
    const long = u16(position + 28)
    check(position + 46 + long <= length)
    let name
    try {
      name = decoder.decode(bytes.subarray(position + 46, position + 46 + long)).normalize('NFC')
    } catch {
      throw new Error('EPUB 包内文件名需要使用 UTF-8 编码。')
    }
    check(long > 0 && !entries.has(name) && (method === 0 || method === 8))
    const entry = { local: u32(position + 42), packed: u32(position + 20), size: u32(position + 24), method, crc: u32(position + 16) }
    check(entry.local + 30 + long + entry.packed <= start && (method === 8 || entry.size === entry.packed))
    entries.set(name, entry)
    position += 46 + long + u16(position + 30) + u16(position + 32)
  }
  check(position === length)
  const order = [...entries.values()].sort((a, b) => a.local - b.local)
  order.forEach((entry, i) => { entry.end = i + 1 < order.length ? order[i + 1].local : start })
  function cutout(chunk, base, entry) {
    const at = entry.local - base
    const head = new DataView(chunk.buffer, chunk.byteOffset + at, 30)
    check(head.getUint32(0, true) === 0x04034b50 && head.getUint16(8, true) === entry.method)
    const data = at + 30 + head.getUint16(26, true) + head.getUint16(28, true)
    check(data + entry.packed <= chunk.length)
    return unpack(chunk.subarray(data, data + entry.packed), entry)
  }
  const find = path => {
    const entry = entries.get(path)
    if (!entry) throw new Error('EPUB 缺少目录或正文文件。')
    return entry
  }
  async function read(path, limit) {
    const entry = find(path)
    if (entry.size > limit || entry.packed > limit) throw new Error('这一页的文件太大，无法显示。')
    // 文件之间一般紧挨着。中间夹了别的数据时，也只多读一点点。
    const stop = Math.min(entry.end, entry.local + 30 + 4096 + entry.packed)
    return cutout(await range(entry.local, stop - 1), entry.local, entry)
  }
  // 很多小文件挨在一起时合成一段取，免得一页一次请求。每段最多 2 MiB，段数超过 limit 就不取，留到翻到时再取。
  async function readMany(paths, limit) {
    const wanted = [...new Set(paths)].map(path => ({ path, entry: find(path) })).sort((a, b) => a.entry.local - b.entry.local)
    const groups = []
    for (const item of wanted) {
      const group = groups.at(-1)
      if (group && item.entry.local - group.end <= 32 * 1024 && item.entry.end - group.from <= 2 * MiB) {
        group.items.push(item)
        group.end = item.entry.end
      } else groups.push({ from: item.entry.local, end: item.entry.end, items: [item] })
    }
    const found = new Map()
    if (groups.length > limit) return found
    for (const group of groups) {
      if (group.end - group.from > 2 * MiB) continue
      const chunk = await range(group.from, group.end - 1)
      for (const { path, entry } of group.items) found.set(path, cutout(chunk, group.from, entry))
    }
    return found
  }
  return { has: path => entries.has(path), size: path => find(path).size, read, readMany }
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
