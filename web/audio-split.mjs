// 导入的录音按 10 分钟切段。mp3、m4a 只按原来的数据切开，不重新压缩；其他格式先解码，再存成 16k 单声道 WAV。
const PART_MS = 600000, PART_BYTES = 11.5 * 1024 * 1024, MAX_PARTS = 24, WAV_RATE = 16000, WAV_PART_MS = 300000;
export const IMPORT_MAX_MS = 180 * 60 * 1000;
const FILE_TYPES = {mp3:'audio/mpeg', m4a:'audio/mp4', mp4:'audio/mp4', webm:'audio/webm', ogg:'audio/ogg', oga:'audio/ogg', opus:'audio/ogg',
  wav:'audio/wav', wave:'audio/wav'};
const problem = message => Object.assign(new Error(message), {importProblem:true});
export function importType(file) {
  const ext = /\.([a-z0-9]+)$/i.exec(file.name || '')?.[1]?.toLowerCase() || '', mime = String(file.type || '').split(';')[0].toLowerCase();
  return FILE_TYPES[ext] || ({'audio/mp3':'audio/mpeg', 'audio/x-m4a':'audio/mp4', 'video/mp4':'audio/mp4', 'audio/x-wav':'audio/wav'})[mime] ||
    (Object.values(FILE_TYPES).includes(mime) ? mime : '');
}
const read = async (file, at, size) => new DataView(await file.slice(at, at + size).arrayBuffer());
const tag = (view, at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

// ---- 按时长和大小分组：units 是一帧一帧的 {at,size,ms} ----
function groupUnits(units) {
  const parts = [];
  let part = null, start = 0;
  for (const {at, size, ms} of units) {
    if (!part || part.ms + ms > PART_MS || part.bytes + size > PART_BYTES) {
      if (part) start += part.ms;
      parts.push(part = {startMs:start, ms:0, bytes:0, runs:[], count:0});
    }
    const last = part.runs.at(-1);
    if (last && last[1] === at) last[1] = at + size; else part.runs.push([at, at + size]);
    part.ms += ms; part.bytes += size; part.count++;
  }
  return parts;
}
function placed(part, blob) {
  const startMs = Math.round(part.startMs);
  return {blob, startMs, durationMs:Math.max(1, Math.round(part.startMs + part.ms) - startMs)};
}

// ---- mp3 ----
const MP3_RATES = {3:[44100,48000,32000], 2:[22050,24000,16000], 0:[11025,12000,8000]};
const MP3_BITS = {1:[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320], 2:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160]};
export function mp3Frame(view, at) {
  if (at + 4 > view.byteLength) return null;
  const head = view.getUint32(at);
  const version = head >>> 19 & 3, layer = head >>> 17 & 3, bits = head >>> 12 & 15, rate = head >>> 10 & 3;
  if (head >>> 21 !== 0x7ff || version === 1 || layer !== 1 || !bits || bits === 15 || rate === 3) return null;
  const mpeg1 = version === 3, hz = MP3_RATES[version][rate], kbps = MP3_BITS[mpeg1 ? 1 : 2][bits];
  return {size:Math.floor((mpeg1 ? 144000 : 72000) * kbps / hz) + (head >>> 9 & 1), ms:(mpeg1 ? 1152 : 576) * 1000 / hz,
    side:mpeg1 ? (head >>> 6 & 3) === 3 ? 17 : 32 : (head >>> 6 & 3) === 3 ? 9 : 17};
}
async function splitMp3(file) {
  const view = new DataView(await file.arrayBuffer()), units = [];
  let at = 0;
  if (view.byteLength > 10 && tag(view, 0).startsWith('ID3'))
    at = 10 + [6,7,8,9].reduce((sum, i) => sum * 128 + (view.getUint8(i) & 127), 0) + (view.getUint8(5) & 16 ? 10 : 0);
  while (at < view.byteLength - 4) {
    const frame = mp3Frame(view, at);
    // 找第一帧时要连着两帧都对，免得把封面图里的数据当成声音。
    if (!frame || !units.length && at + frame.size + 4 < view.byteLength && !mp3Frame(view, at + frame.size)) { at++; continue; }
    if (at + frame.size > view.byteLength) break;
    // 第一帧常是只写总长的说明，切开以后长度不对，去掉。
    const info = !units.length && frame.size > frame.side + 8 && ['Xing','Info'].includes(tag(view, at + 4 + frame.side));
    if (!info) units.push({at, size:frame.size, ms:frame.ms});
    at += frame.size;
  }
  if (units.length < 10) throw problem('这个 mp3 读不出来');
  return groupUnits(units).map(part => placed(part, new Blob(part.runs.map(([from, to]) => file.slice(from, to)), {type:'audio/mpeg'})));
}

// ---- m4a：读出每一帧在哪，再给每段配一份新的目录 ----
function* boxes(view, from = 0, to = view.byteLength) {
  for (let at = from; at + 8 <= to;) {
    let size = view.getUint32(at), head = 8;
    if (size === 1) { size = Number(view.getBigUint64(at + 8)); head = 16; }
    if (!size) size = to - at;
    if (size < head || at + size > to) return;
    yield {name:tag(view, at + 4), at, body:at + head, end:at + size};
    at += size;
  }
}
function dig(view, box, ...names) {
  let found = box;
  for (const name of names) {
    found = [...boxes(view, found.body, found.end)].find(item => item.name === name);
    if (!found) return null;
  }
  return found;
}
async function movieBox(file) {
  for (let at = 0; at + 8 <= file.size;) {
    const head = await read(file, at, 16), short = head.getUint32(0);
    const size = short === 1 && head.byteLength === 16 ? Number(head.getBigUint64(8)) : short || file.size - at;
    if (size < 8) break;
    if (tag(head, 4) === 'moov') return size > 64 * 1024 * 1024 ? null : read(file, at, size);
    at += size;
  }
  return null;
}
function trackFrames(view, stbl) {
  const table = name => dig(view, stbl, name), stts = table('stts'), stsc = table('stsc'), stsz = table('stsz');
  const wide = table('co64'), chunks = wide || table('stco');
  if (!stts || !stsc || !stsz || !chunks) return [];
  const u32 = at => view.getUint32(at), same = u32(stsz.body + 4), count = u32(stsz.body + 8), frames = [];
  let run = 0, left = 0, delta = 0, rule = 0, index = 0;
  const rules = u32(stsc.body + 4), total = u32(chunks.body + 4), runs = u32(stts.body + 4);
  for (let chunk = 1; chunk <= total && index < count; chunk++) {
    while (rule + 1 < rules && u32(stsc.body + 8 + (rule + 1) * 12) <= chunk) rule++;
    let at = wide ? Number(view.getBigUint64(chunks.body + 8 + (chunk - 1) * 8)) : u32(chunks.body + 8 + (chunk - 1) * 4);
    for (let n = u32(stsc.body + 12 + rule * 12); n && index < count; n--, index++) {
      while (!left && run < runs) { left = u32(stts.body + 8 + run * 8); delta = u32(stts.body + 12 + run * 8); run++; }
      if (left) left--;
      const size = same || u32(stsz.body + 12 + index * 4);
      frames.push({at, size, delta});
      at += size;
    }
  }
  return frames;
}
const bytesOf = (...items) => {
  const out = new Uint8Array(items.reduce((sum, item) => sum + item.length, 0));
  let at = 0;
  for (const item of items) { out.set(item, at); at += item.length; }
  return out;
};
const numbers = values => {
  const view = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((value, i) => view.setUint32(i * 4, value));
  return new Uint8Array(view.buffer);
};
const num = (...values) => numbers(values);
const named = (name, ...items) => {
  const body = bytesOf(...items);
  return bytesOf(num(body.length + 8), Uint8Array.from(name, char => char.charCodeAt(0)), body);
};
const MATRIX = num(0x10000,0,0, 0,0x10000,0, 0,0,0x40000000);
function movie(frames, scale, stsd, offset) {
  const ticks = frames.reduce((sum, frame) => sum + frame.delta, 0), times = [];
  for (const {delta} of frames) if (times.at(-1)?.[1] === delta) times.at(-1)[0]++; else times.push([1, delta]);
  const stbl = named('stbl', stsd, named('stts', num(0, times.length), numbers(times.flat())), named('stsc', num(0, 1, 1, frames.length, 1)),
    named('stsz', num(0, 0, frames.length), numbers(frames.map(frame => frame.size))), named('stco', num(0, 1, offset)));
  const minf = named('minf', named('smhd', num(0, 0)), named('dinf', named('dref', num(0, 1), named('url ', num(1)))), stbl);
  const mdia = named('mdia', named('mdhd', num(0, 0, 0, scale, ticks, 0x55c40000)),
    named('hdlr', num(0, 0, 0x736f756e, 0, 0, 0), new Uint8Array(1)), minf);
  const trak = named('trak', named('tkhd', num(7, 0, 0, 1, 0, ticks, 0, 0, 0, 0x01000000), MATRIX, num(0, 0)), mdia);
  return named('moov', named('mvhd', num(0, 0, 0, scale, ticks, 0x10000, 0x01000000, 0, 0), MATRIX, num(0, 0, 0, 0, 0, 0, 2)), trak);
}
const FTYP = named('ftyp', Uint8Array.from('M4A ', char => char.charCodeAt(0)), num(0), Uint8Array.from('M4A mp42isom', char => char.charCodeAt(0)));
async function readM4a(file) {
  const view = await movieBox(file), moov = view && [...boxes(view)][0];
  const track = moov && [...boxes(view, moov.body, moov.end)].filter(box => box.name === 'trak').find(box => {
    const hdlr = dig(view, box, 'mdia', 'hdlr');
    return hdlr && tag(view, hdlr.body + 8) === 'soun';
  });
  const mdhd = track && dig(view, track, 'mdia', 'mdhd'), stbl = track && dig(view, track, 'mdia', 'minf', 'stbl'), stsd = stbl && dig(view, stbl, 'stsd');
  const scale = mdhd ? view.getUint32(mdhd.body + (view.getUint8(mdhd.body) === 1 ? 20 : 12)) : 0;
  const frames = stsd && scale ? trackFrames(view, stbl) : [];
  if (!frames.length || frames.some(frame => !frame.size || frame.at + frame.size > file.size)) return null;
  const table = new Uint8Array(view.buffer, stsd.at, stsd.end - stsd.at);
  return {view, track, frames, table, scale, stbl};
}
async function splitM4a(file) {
  const info = await readM4a(file);
  if (!info) return null;
  const {frames, table, scale} = info;
  let first = 0;
  return groupUnits(frames.map(({at, size, delta}) => ({at, size, ms:delta * 1000 / scale}))).map(part => {
    const own = frames.slice(first, first += part.count), size = movie(own, scale, table, 0).length;
    const head = bytesOf(FTYP, movie(own, scale, table, FTYP.length + size + 8), num(part.bytes + 8), Uint8Array.from('mdat', char => char.charCodeAt(0)));
    return placed(part, new Blob([head, ...part.runs.map(([from, to]) => file.slice(from, to))], {type:'audio/mp4'}));
  });
}

// ---- 解码后存成 WAV ----
export function wavBlob(samples) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVEfmt ');
  [[16,16],[24,WAV_RATE],[28,WAV_RATE * 2],[40,samples.length * 2]].forEach(([at, value]) => view.setUint32(at, value, true));
  [[20,1],[22,1],[32,2],[34,16]].forEach(([at, value]) => view.setUint16(at, value, true));
  text(36, 'data');
  samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, value)) * 32767, true));
  return new Blob([view], {type:'audio/wav'});
}
async function decodeToWav(file) {
  if (file.size > 80 * 1024 * 1024) throw problem('这种格式的文件太大，请先转成 mp3 或 m4a 再导入');
  let audio;
  try { audio = await new OfflineAudioContext(1, 1, WAV_RATE).decodeAudioData(await file.arrayBuffer()); }
  catch { throw problem('这个文件打不开，请转成 mp3 或 m4a 再导入'); }
  const step = WAV_RATE * WAV_PART_MS / 1000, tracks = Array.from({length:audio.numberOfChannels}, (_, i) => audio.getChannelData(i)), parts = [];
  for (let at = 0; at < audio.length; at += step) {
    const mixed = new Float32Array(Math.min(step, audio.length - at));
    for (const track of tracks) for (let i = 0; i < mixed.length; i++) mixed[i] += track[at + i] / tracks.length;
    parts.push({blob:wavBlob(mixed), startMs:at * 1000 / WAV_RATE, durationMs:Math.max(1, Math.round(mixed.length * 1000 / WAV_RATE))});
  }
  return parts;
}
/** 切好的几段：[{blob,startMs,durationMs}]，同一个文件的几段都是同一种格式。读不了、太长的抛出能直接给人看的话。 */
export async function splitAudio(file, decode = decodeToWav) {
  if (!file.size) throw problem('这个文件是空的');
  if (file.size > 400 * 1024 * 1024) throw problem('文件超过 400 MB，请先压缩或分开再导入');
  const type = importType(file);
  let parts = type === 'audio/mpeg' ? await splitMp3(file) : type === 'audio/mp4' ? await splitM4a(file) : null;
  parts ||= await decode(file);
  const last = parts.at(-1);
  if (!last) throw problem('这个文件里没有声音');
  if (last.startMs + last.durationMs > IMPORT_MAX_MS) throw problem('录音超过 3 小时，请分开再导入');
  if (parts.length > MAX_PARTS) throw problem('这段录音太大，请转成小一点的 mp3 或 m4a 再导入');
  return parts;
}

// 复用导入时的 MP4 样本表。不同段的平均码率可变，解码参数必须相同。
function aacConfig(table) {
  const view = new DataView(table.buffer, table.byteOffset, table.length);
  if (view.getUint32(12) !== 1 || tag(view,20) !== 'mp4a') return;
  const esds = [...boxes(view,52)].find(box => box.name === 'esds');
  if (!esds) return;
  let at = esds.body + 4;
  function descriptor(id) {
    if (view.getUint8(at++) !== id) return 0;
    let size = 0;
    for (let n = 0; n < 4; n++) {
      const byte = view.getUint8(at++);
      size = size * 128 + (byte & 127);
      if (byte < 128) return at + size <= esds.end ? size : 0;
    }
  }
  if (!descriptor(3) || view.getUint8(at+2) & 224) return;
  at += 3;
  if (!descriptor(4) || view.getUint8(at) !== 0x40) return;
  at += 13;
  const size = descriptor(5);
  if (size) return String(table.slice(at, at+size));
}

export async function joinM4a(files, verify) {
  const samples = [], data = [];
  let config, scale, table, bytes = 0;
  for (const [index,file] of files.entries()) {
    const info = await readM4a(file);
    if (!info) return;
    const {view, track, frames, stbl} = info;
    const codec = aacConfig(info.table);
    if (!codec || config && (codec !== config || scale !== info.scale)) return;
    config = codec;
    scale = info.scale;
    table ||= info.table;
    const sizes = dig(view, stbl, 'stsz');
    if (frames.length !== view.getUint32(sizes.body+8) || frames.some(frame => !frame.delta)) return;
    // 部分编码器用编辑列表跳过开头的预热帧。只有边界正好落在整帧时才能直接去掉。
    const edit = dig(view, track, 'edts', 'elst');
    let first = 0;
    if (edit) {
      if (view.getUint8(edit.body) || view.getUint32(edit.body+4) !== 1) return;
      let skip = view.getInt32(edit.body+12);
      while (skip > 0 && first < frames.length) skip -= frames[first++].delta;
      if (skip || first === frames.length) return;
    }
    let start, end, ticks = 0;
    for (const frame of frames.slice(first)) {
      ticks += frame.delta;
      if (frame.at < end) return;
      if (frame.at !== end) {
        if (end) data.push(file.slice(start,end));
        start = frame.at;
      }
      end = frame.at + frame.size;
      samples.push(frame);
      bytes += frame.size;
    }
    data.push(file.slice(start,end));
    verify(index,ticks*1000/scale);
  }
  if (bytes + 8 >= 2 ** 32 || samples.reduce((n,f) => n + f.delta, 0) >= 2 ** 32) return;
  const offset = FTYP.length + movie(samples, scale, table, 0).length + 8;
  return new Blob([FTYP, movie(samples, scale, table, offset), num(bytes+8,0x6d646174), ...data], {type:'audio/mp4'});
}
