// 测试用的最小录音文件：读得出真实时长（src/audio-duration.mjs），大小、内容可以指定。
// 长录音按文件里读出的时长预扣免费额度，乱填的字节读不出时长就不会去调模型。

const vint=n=>n<127?Buffer.from([0x80|n]):Buffer.from([0x10|n>>>24,n>>>16&0xFF,n>>>8&0xFF,n&0xFF]);
const element=(id,body)=>Buffer.concat([Buffer.from(id),vint(body.length),body]);
const uint=(n,bytes)=>{const out=Buffer.alloc(bytes);out.writeUIntBE(n,0,bytes);return out;};
function webmCluster(at,payload) {
  const block=element([0xA3],Buffer.concat([Buffer.from([0x81,0,0,0x80]),payload]));
  return element([0x1F,0x43,0xB6,0x75],Buffer.concat([element([0xE7],uint(at,4)),block]));
}
const WEBM_EMPTY=webmPieces(0,Buffer.alloc(1),1).length;
// 最后一块声音也是 fill：测试里拿文件最后一个字节当记号（第几段）。
function webmPieces(seconds,payload,fill) {
  const header=element([0x1A,0x45,0xDF,0xA3],element([0x42,0x82],Buffer.from('webm')));
  const info=element([0x15,0x49,0xA9,0x66],element([0x2A,0xD7,0xB1],uint(1e6,3)));
  // 最后一块声音从结尾往前一帧（读的时候加回 120 毫秒）。
  const last=Math.max(0,Math.round(seconds*1000)-120);
  return Buffer.concat([header,Buffer.from([0x18,0x53,0x80,0x67,0x01,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF]),info,
    webmCluster(0,payload),webmCluster(last,Buffer.from([fill]))]);
}
/** seconds 秒的 WebM；size 给了就补到正好这么多字节（不能小于 WEBM_MIN），fill 是声音块里的字节。 */
export function webm(seconds,{size=0,fill=1}={}) {
  let payload=Math.max(1,size-WEBM_EMPTY+1),out=webmPieces(seconds,Buffer.alloc(payload,fill),fill);
  // 长度字段 127 以上要多占 3 个字节：差多少补多少，试几次就对上。
  for(let i=0;i<4&&size>WEBM_EMPTY&&out.length!==size;i++) {
    payload=Math.max(1,payload+size-out.length);
    out=webmPieces(seconds,Buffer.alloc(payload,fill),fill);
  }
  return out;
}
export const WEBM_MIN=WEBM_EMPTY;

const box=(type,...parts)=>{
  const body=Buffer.concat(parts);
  const head=Buffer.alloc(8);
  head.writeUInt32BE(8+body.length);head.write(type,4,'latin1');
  return Buffer.concat([head,body]);
};
// mvhd / mdhd 第 0 版：版本和标记 4 字节、两个时间各 4 字节，然后是时间单位和总时长。
const clock=(type,scale,length,rest)=>box(type,Buffer.alloc(12),uint(scale,4),uint(length,4),Buffer.alloc(rest));
function mp4Pieces(seconds,payload) {
  const ms=Math.round(seconds*1000);
  return Buffer.concat([box('ftyp',Buffer.from('M4A \0\0\0\0isomM4A ')),
    box('moov',clock('mvhd',1000,ms,80),box('trak',box('mdia',clock('mdhd',1000,ms,4)))),box('mdat',payload)]);
}
const MP4_EMPTY=mp4Pieces(0,Buffer.alloc(0)).length;
/** seconds 秒的 MP4（安卓原生长录音那种）；size 给了就补到正好这么多字节（不能小于 MP4_MIN）。 */
export function mp4(seconds,{size=0,fill=1}={}) {
  return mp4Pieces(seconds,Buffer.alloc(Math.max(0,size-MP4_EMPTY),fill));
}
export const MP4_MIN=MP4_EMPTY;
