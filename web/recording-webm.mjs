// Chrome MediaRecorder 的 Segment、Cluster 长度可能未知。只读取单轨 Opus，
// 重新写一份时间轴和文件头，旧索引、轨道编号以外的元数据不参与拼接。
function element(data, at) {
  function vint(id) {
    const width = Math.clz32(data[at]) - 23;
    if (width > (id ? 4 : 8) || at + width > data.length) throw new Error();
    let value = data[at++] & (id ? 255 : 255 >> width);
    for (let i=1; i<width; i++) value = value * 256 + data[at++];
    return value;
  }
  const id = vint(true), width = Math.clz32(data[at]) - 23, size = vint(false);
  const unknown = size === 2 ** (7*width) - 1;
  if (unknown && ![0x18538067,0x1f43b675].includes(id) || !unknown && at+size > data.length) throw new Error();
  return {id, body:at, end:unknown ? data.length : at+size};
}
function child(data, parent, id) {
  for (let at=parent.body; at<parent.end;) {
    const item = element(data,at);
    if (item.end > parent.end) throw new Error();
    if (item.id === id) return item;
    at = item.end;
  }
}
function opusMs(data, at) {
  const toc = data[at], config = toc >> 3;
  const ms = config < 12 ? [10,20,40,60][config & 3] : config < 16 ? [10,20][config & 1] : 2.5 * 2 ** (config & 3);
  const duration = ms * [1,2,2,data[at+1] & 63][toc & 3];
  if (!duration || duration > 120) throw new Error();
  return duration;
}
function uint(value) {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0,value);
  return new Uint8Array(view.buffer);
}

export async function joinWebm(files, verify) {
  let header, tracks, config, elapsed = 0;
  const clusters = [];
  for (const [index,file] of files.entries()) {
    const before = elapsed;
    const data = new Uint8Array(await file.arrayBuffer()), view = new DataView(data.buffer);
    const ebml = element(data,0), segment = element(data,ebml.end);
    if (ebml.id !== 0x1a45dfa3 || segment.id !== 0x18538067 || segment.end !== data.length) return;
    const list = child(data,segment,0x1654ae6b), track = child(data,list,0xae);
    const codec = child(data,track,0x63a2);
    if (!codec || child(data,{...list,body:track.end},0xae)) return;
    const info = data.subarray(codec.body,codec.end);
    if (String.fromCharCode(...info.slice(0,8)) !== 'OpusHead' || config && config !== String(info)) return;
    config = String(info);
    header ||= data.slice(0,ebml.end);
    tracks ||= data.slice(list.body,list.end);
    let packets = 0, base = 0, start = 0, end = 0;
    const flush = () => {
      if (end > start) {
        clusters.push(uint(0x1f43b675), uint(0x10000000+6+end-start), Uint8Array.of(0xe7,0x84), uint(base), data.subarray(start,end));
      }
    };
    for (let at=segment.body; at<segment.end;) {
      const item = element(data,at);
      // 逐个读块，遇到下一个 Cluster 自然结束上一个未知长度的 Cluster。
      if (item.id === 0x1f43b675) { at = item.body; continue; }
      if (item.id === 0xa3 || item.id === 0xa0) {
        const block = item.id === 0xa3 ? item : child(data,item,0xa1);
        if (!block || block.body+4 >= block.end || data[block.body] !== 0x81 || data[block.body+3] & 6) return;
        if (at !== end || elapsed-base >= 30000) {
          flush();
          start = at;
          base = Math.round(elapsed);
        }
        view.setInt16(block.body+1,Math.round(elapsed)-base);
        end = item.end;
        elapsed += opusMs(data,block.body+4);
        if (item.id === 0xa0) {
          const pad = child(data,item,0x75a2);
          if (pad) {
            let ns = 0;
            for (const byte of data.subarray(pad.body,pad.end)) ns = ns*256 + byte;
            if (ns > 120000000) return;
            elapsed -= ns / 1e6;
          }
        }
        packets++;
      }
      at = item.end;
    }
    if (!packets) return;
    verify(index,elapsed-before);
    flush();
  }
  const duration = new DataView(new ArrayBuffer(8));
  duration.setFloat64(0,elapsed);
  return new Blob([header,uint(0x18538067),Uint8Array.of(1,255,255,255,255,255,255,255),
    uint(0x1549a966),Uint8Array.of(0x9c,0x2a,0xd7,0xb1,0x83,0x0f,0x42,0x40,
      0x4d,0x80,0x82,72,68,0x57,0x41,0x82,72,68,0x44,0x89,0x88), duration,
    uint(0x1654ae6b),uint(0x10000000+tracks.length),tracks,...clusters],{type:'audio/webm'});
}
