import test from 'node:test';
import assert from 'node:assert/strict';
import {audioSeconds} from '../src/audio-duration.mjs';
import {fromHex,toBase64} from '../src/recording-audio.mjs';
import {randomBytes} from 'node:crypto';
import {webm,mp4} from './audio-fixtures.mjs';

const box=(type,...parts)=>{
  const body=Buffer.concat(parts),head=Buffer.alloc(8);
  head.writeUInt32BE(8+body.length);head.write(type,4,'latin1');
  return Buffer.concat([head,body]);
};
const u32=(...values)=>Buffer.concat(values.map(value=>{const out=Buffer.alloc(4);out.writeUInt32BE(value);return out;}));
// Safari 网页录音那种分片 MP4：mvhd、mdhd 写 0，每个分片带起点（tfdt）和每个样本的时长（44.1 kHz 的 AAC 一帧 1024）。
function fragmented(frames,{tfdt=true}={}) {
  const clock=type=>box(type,Buffer.alloc(12),u32(44100,0),Buffer.alloc(type==='mvhd'?80:4));
  const moov=box('moov',clock('mvhd'),box('trak',box('mdia',clock('mdhd'))),box('mvex',box('trex',u32(0,1,1,1024,0,0))));
  const out=[box('ftyp',Buffer.from('iso5\0\0\0\0iso6mp41')),moov];
  for(let start=0;start<frames;start+=10) {
    const count=Math.min(10,frames-start);
    const trun=box('trun',u32(0x000301,count,0),...Array.from({length:count},()=>u32(1024,20)));
    const parts=[box('tfhd',u32(0x020000,1)),...(tfdt?[box('tfdt',u32(0,start*1024))]:[]),trun];
    out.push(box('moof',box('mfhd',u32(0,start/10+1)),box('traf',...parts)),box('mdat',Buffer.alloc(count*20,7)));
  }
  return Buffer.concat(out);
}

test('读录音文件里的真实时长：WebM 看最后一个簇，MP4 看总时长或最后一个分片；读不出的回 null',()=>{
  assert.equal(audioSeconds(webm(180),'audio/webm'),180);
  assert.equal(audioSeconds(webm(600,{size:1_300_000}),'audio/webm'),600);
  assert.equal(audioSeconds(mp4(300),'audio/mp4'),300);
  assert.equal(audioSeconds(mp4(300)),300); // 没给类型也认得出 ftyp
  // 分片 MP4：有起点的只读最后一片，没有起点的从头累加，结果一样。
  const frames=Math.ceil(95*44100/1024);
  assert.ok(Math.abs(audioSeconds(fragmented(frames),'audio/mp4')-frames*1024/44100)<1e-9);
  assert.ok(Math.abs(audioSeconds(fragmented(frames,{tfdt:false}),'audio/mp4')-frames*1024/44100)<1e-9);
  // 录到一半被打断、文件尾没写完：照样读得出（只会更短，不会更长）。
  const full=webm(120,{size:4000});
  for(const cut of [1,3,40])assert.ok(audioSeconds(full.subarray(0,full.length-cut),'audio/webm')<=120);
  // 读不出：不是录音、太短、两条轨道的 MP4。
  for(const bad of [Buffer.alloc(0),Buffer.alloc(15,1),Buffer.alloc(4000,7),Buffer.from('not a recording at all, just text')])
    assert.equal(audioSeconds(bad,'audio/webm'),null);
  const twoTracks=Buffer.concat([box('ftyp',Buffer.from('M4A \0\0\0\0')),box('moov',box('mvhd',Buffer.alloc(12),u32(1000,5000),Buffer.alloc(80)),
    box('trak',box('mdia',box('mdhd',Buffer.alloc(12),u32(1000,5000),Buffer.alloc(4)))),box('trak',box('mdia',box('mdhd',Buffer.alloc(12),u32(1000,9e6),Buffer.alloc(4)))))]);
  assert.equal(audioSeconds(twoTracks,'audio/mp4'),null);
  assert.equal(audioSeconds(Buffer.alloc(64),'audio/ogg'),null);
});

test('临时库交回的十六进制（大写、小写，单数、双数个字节）解回原样的原声，再打包成 base64',()=>{
  for(const size of [0,1,2,3,4,5,7,8,9,65535,65536,65537,240_001]) {
    const raw=randomBytes(size);
    for(const hex of [raw.toString('hex').toUpperCase(),raw.toString('hex')]) {
      const bytes=fromHex(hex);
      assert.ok(Buffer.isBuffer(bytes));
      assert.deepEqual(bytes,raw);
      assert.equal(toBase64(bytes),raw.toString('base64'));
    }
  }
  // 从一大块中间切出来的一段也照样打包（不多带前后的字节）。
  const big=randomBytes(64),part=big.subarray(5,37);
  assert.equal(toBase64(part),Buffer.from(part).toString('base64'));
});
