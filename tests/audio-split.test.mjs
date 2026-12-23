// 导入录音的切段：全部是编出来的帧。切开以后一帧不少、一帧不重，时长接得上。
import test from 'node:test';
import assert from 'node:assert/strict';
import {IMPORT_MAX_MS,importType,mp3Frame,splitAudio,wavBlob} from '../web/audio-split.mjs';

const file=(bytes,name,type='')=>Object.assign(new Blob(bytes,{type}),{name});
const bytesOf=async blob=>new Uint8Array(await blob.arrayBuffer());
const chained=parts=>{let at=0;for(const part of parts){assert.equal(part.startMs,at);assert.ok(part.durationMs>0);at+=part.durationMs;}return at;};
const never=()=>assert.fail('不该走解码那条路');

// MPEG-2 Layer III、8 kbps、16 kHz 单声道：一帧 36 字节、36 毫秒。每帧里写上自己的序号。
const small=i=>{const frame=new Uint8Array(36);frame.set([0xff,0xf3,0x18,0xc0]);new DataView(frame.buffer).setUint32(8,i);return frame;};
test('mp3：按 10 分钟切，去掉开头的资料和总长说明，一帧不少',async()=>{
  assert.deepEqual(mp3Frame(new DataView(small(0).buffer),0),{size:36,ms:36,side:9});
  const id3=new Uint8Array(10+300);id3.set([0x49,0x44,0x33,4,0,0,0,0,2,44]);id3.set([0xff,0xf3,0x18,0xc0],50); // 封面图里碰巧像一帧
  const info=small(0);info.set([...'Info'].map(c=>c.charCodeAt(0)),13);
  const count=Math.round(25*60000/36),frames=Array.from({length:count},(_,i)=>small(i+1));
  const parts=await splitAudio(file([id3,info,...frames,new Uint8Array(128).fill(1)],'周会.MP3'),never);
  assert.equal(parts.length,3);assert.ok(Math.abs(chained(parts)-count*36)<=1);
  assert.ok(parts.every(part=>part.durationMs<=600000&&part.blob.type==='audio/mpeg'));
  const joined=new Uint8Array(await new Blob(parts.map(part=>part.blob)).arrayBuffer()),view=new DataView(joined.buffer);
  assert.equal(joined.length,count*36);
  for(let i=0;i<count;i+=997)assert.equal(view.getUint32(i*36+8),i+1);
  await assert.rejects(splitAudio(file([new Uint8Array(5000)],'坏.mp3'),never),/读不出来/);
});
test('mp3 码率高：每段不超过上传上限',async()=>{
  const frame=new Uint8Array(1044);frame.set([0xff,0xfb,0xe0,0x00]);assert.equal(mp3Frame(new DataView(frame.buffer),0).size,1044);
  const parts=await splitAudio(file(Array(12500).fill(frame),'高码率.mp3'),never);
  assert.equal(parts.length,2);assert.ok(parts.every(part=>part.blob.size<12*1024*1024));assert.equal(parts.reduce((sum,part)=>sum+part.blob.size,0),12500*1044);
});

// ---- 编一个 m4a：先放声音，目录在最后，还夹一条没用的视频轨 ----
const u32=(...values)=>{const view=new DataView(new ArrayBuffer(values.length*4));values.forEach((value,i)=>view.setUint32(i*4,value));return new Uint8Array(view.buffer);};
const join=(...items)=>{const out=new Uint8Array(items.reduce((sum,item)=>sum+item.length,0));let at=0;for(const item of items){out.set(item,at);at+=item.length;}return out;};
const text=value=>Uint8Array.from(value,c=>c.charCodeAt(0));
const box=(name,...items)=>{const body=join(...items);return join(u32(body.length+8),text(name),body);};
const stsd=box('stsd',u32(0,1),box('mp4a',new Uint8Array(28).fill(7),box('esds',new Uint8Array(20).fill(9))));
function m4a(sizes,{perChunk=[3,5],wide=false,scale=16000,delta=1024}={}) {
  const frames=sizes.map((size,i)=>{const frame=new Uint8Array(size);frame.fill(i%251);new DataView(frame.buffer).setUint32(0,i);return frame;});
  const ftyp=box('ftyp',text('M4A '),u32(0)),offsets=[],counts=[],pieces=[];
  let at=ftyp.length+8;
  for(let i=0,chunk=0;i<frames.length;chunk++) {
    const group=frames.slice(i,i+perChunk[chunk%perChunk.length]),gap=new Uint8Array(chunk%2?6:0); // 声音中间隔着别的数据
    offsets.push(at);counts.push(group.length);pieces.push(...group,gap);at+=group.reduce((sum,frame)=>sum+frame.length,0)+gap.length;i+=group.length;
  }
  const rules=counts.flatMap((n,i)=>i&&counts[i-1]===n?[]:[[i+1,n,1]]);
  const stbl=box('stbl',stsd,box('stts',u32(0,2,1,delta/2,frames.length-1,delta)),box('stsc',u32(0,rules.length,...rules.flat())),box('stsz',u32(0,0,frames.length),u32(...sizes)),
    wide?box('co64',u32(0,offsets.length,...offsets.flatMap(offset=>[0,offset]))):box('stco',u32(0,offsets.length,...offsets)));
  const track=(kind,table)=>box('trak',box('mdia',box('mdhd',u32(0,0,0,scale,0,0)),box('hdlr',u32(0,0),text(kind),u32(0,0,0)),box('minf',table)));
  const bytes=join(ftyp,box('mdat',...pieces),box('moov',box('mvhd',new Uint8Array(100)),track('vide',box('stbl')),track('soun',stbl)));
  return {bytes,frames};
}
function readM4a(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length),name=at=>String.fromCharCode(...bytes.subarray(at+4,at+8));
  const inside=(from,to,want)=>{for(let at=from;at<to;at+=view.getUint32(at))if(name(at)===want)return [at+8,at+view.getUint32(at)];assert.fail('没有 '+want);};
  const path=names=>names.reduce(([from,to],want)=>inside(from,to,want),[0,bytes.length]);
  const stbl=['moov','trak','mdia','minf','stbl'],[sizes]=path([...stbl,'stsz']),[chunks]=path([...stbl,'stco']),[rule]=path([...stbl,'stsc']),[times]=path([...stbl,'stts']);
  const count=view.getUint32(sizes+8),[mdat,end]=path(['mdat']);let at=view.getUint32(chunks+8);
  assert.equal(at,mdat);assert.deepEqual([view.getUint32(chunks+4),view.getUint32(rule+12)],[1,count]);
  let ticks=0,timed=0;for(let i=0;i<view.getUint32(times+4);i++){timed+=view.getUint32(times+8+i*8);ticks+=view.getUint32(times+8+i*8)*view.getUint32(times+12+i*8);}
  assert.equal(timed,count);assert.equal(view.getUint32(path(['moov','trak','mdia','mdhd'])[0]+16),ticks);
  const [from,to]=path([...stbl,'stsd']);assert.deepEqual(bytes.slice(from-8,to),stsd,'编码说明原样带过去');
  const frames=Array.from({length:count},(_,i)=>{const size=view.getUint32(sizes+12+i*4);at+=size;return bytes.subarray(at-size,at);});
  assert.equal(at,end);return {frames,ticks};
}
for(const wide of [false,true])test(`m4a（${wide?'64':'32'} 位位置）：只搬声音那一轨，每段都是完整的文件，拼起来一帧不差`,async()=>{
  const sizes=Array.from({length:21000},(_,i)=>8+i*7%40),{bytes,frames}=m4a(sizes,{wide});
  const parts=await splitAudio(file([bytes],'新录音.m4a'),never),seen=[];let ticks=0;
  assert.equal(parts.length,3);chained(parts);
  for(const part of parts){assert.equal(part.blob.type,'audio/mp4');const read=readM4a(await bytesOf(part.blob));seen.push(...read.frames);ticks+=read.ticks;}
  assert.equal(seen.length,frames.length);assert.equal(ticks,20999*1024+512);
  assert.ok(seen.every((frame,i)=>Buffer.compare(frame,frames[i])===0));
});

test('读不出目录的 m4a、别的格式走解码；太长、太大、空的说清楚',async()=>{
  const decoded=[{blob:wavBlob(new Float32Array([0,1,-1,2])),startMs:0,durationMs:1000}],decode=async()=>decoded;
  for(const name of ['坏的.m4a','老的.amr','课.flac'])assert.equal(await splitAudio(file([new Uint8Array(500)],name),decode),decoded);
  const wav=new DataView(await decoded[0].blob.arrayBuffer());
  assert.deepEqual([wav.byteLength,wav.getUint32(24,true),wav.getInt16(46,true),wav.getInt16(48,true),wav.getInt16(50,true)],[52,16000,32767,-32767,32767]);
  await assert.rejects(splitAudio(file([],'空.mp3'),never),/空的/);
  await assert.rejects(splitAudio(file([new Uint8Array(9)],'长.wav'),async()=>[{blob:decoded[0].blob,startMs:IMPORT_MAX_MS,durationMs:1}]),/3 小时/);
  await assert.rejects(splitAudio(file([new Uint8Array(9)],'多.wav'),async()=>Array(25).fill(decoded[0])),/太大/);
  assert.deepEqual(['a.M4A','a.mp3','a.opus','a.wav','a.txt'].map(name=>importType({name})),['audio/mp4','audio/mpeg','audio/ogg','audio/wav','']);
  assert.equal(importType({name:'录音',type:'audio/x-m4a'}),'audio/mp4');
});
