import test from 'node:test';
import assert from 'node:assert/strict';
import {strToU8} from 'fflate';
import {openDocument,openRemotePictures} from '../formats/index.mjs';
import {openEpub} from '../formats/epub.mjs';
import {openRemoteArchive} from '../formats/archive.mjs';
import {sampleEpub} from './formats-fixtures.mjs';
import {comicEpub} from './pictures-fixtures.mjs';

function remote(bytes){
  const asked=[];
  return {asked,total:()=>asked.reduce((n,[a,b])=>n+b-a+1,0),range:async(from,to)=>{
    assert.ok(from>=0&&to<bytes.length&&from<=to,'范围越界');
    asked.push([from,to]);
    return bytes.slice(from,to+1);
  }};
}
test('一百多兆的图片书只读目录就能打开，不整本下载，页数和书名都对',async()=>{
  const bytes=comicEpub({pages:240,padding:500000}),r=remote(bytes);
  assert.ok(bytes.length>110*1048576);
  const doc=await openRemotePictures(r.range,bytes.length,'x.epub');
  assert.equal(doc.chapters.length,240);
  assert.equal(doc.title,'海岛漫游 1');
  assert.equal(doc.pictures,true);
  assert.ok(r.total()<1048576,'打开时读了 '+r.total());
  assert.ok(r.asked.length<=10,'请求次数 '+r.asked.length);
  doc.close();
});
test('网页都挨在一起时一次取完，之后翻页只取图',async()=>{
  const bytes=comicEpub({pages:180,padding:20000,spread:false}),r=remote(bytes);
  const doc=await openRemotePictures(r.range,bytes.length,'x.epub');
  assert.equal(doc.chapters.length,180);
  assert.ok(r.asked.length<=5,'请求次数 '+r.asked.length);
});
test('文字书和带插图的书不当成漫画；页数太少的也不算',async()=>{
  for(const bytes of [sampleEpub(),comicEpub({pages:4}),
    comicEpub({pages:30,html:n=>`<html><body><p>${'有字的一页。'.repeat(30)}</p><img src="../images/${String(n).padStart(4,'0')}.png"/></body></html>`})]){
    const r=remote(bytes);
    assert.equal(await openRemotePictures(r.range,bytes.length,'x.epub'),null);
  }
  const doc=await openDocument(new Blob([sampleEpub()]),{name:'x.epub'});
  assert.equal(doc.chapters.length,2);
  assert.equal(doc.pictures,undefined);
});
test('有字的绘本仍按文字书开，字和旧笔记都在；只有页码、版权页的漫画照旧按图开',async()=>{
  const pic=n=>`<img src="../images/${String(n).padStart(4,'0')}.png"/>`,page=words=>n=>`<html><body>${pic(n)}<p>${words(n)}</p></body></html>`;
  const open=async options=>{const bytes=comicEpub(options),r=remote(bytes);return openRemotePictures(r.range,bytes.length,'x.epub');};
  const long='后记里说起这本书是怎么画出来的。'.repeat(140);
  for(const [why,options] of [
    ['每页一图加三十多字',{pages:20,html:page(n=>`第${n}页。小熊提着灯走过木桥，桥下的水亮晶晶的，它停下来听了一会儿风声。`)}],
    ['八页，每页十来个字',{pages:8,html:page(n=>`小熊走到第${n}座桥边。`)}],
    ['八页里只有没抽到的那页有字',{pages:8,html:page(n=>n===2?'小熊出门了。':'')}],
    ['图多，但后面有很长的后记',{pages:60,html:page(n=>n===58?long:'')}]
  ]){
    assert.equal(await open(options),null,why);
    const doc=await openDocument(new Blob([comicEpub(options)]),{name:'x.epub'});
    assert.ok(!doc.pictures&&doc.chapters.some(c=>c.paragraphs.join('').length>4),why+'：字还在');
  }
  // 每页字数参差，抽几页会看走眼的：逐页数过再定，和整本打开时的结论一样。
  const lens=[48,62,0,52,55,60,41,0,58,49,45,66,0,45,0,61,50,57,0,46,63,54,0,59];
  assert.equal(await open({pages:24,html:page(n=>'灯'.repeat(lens[n-1]))}),null);
  assert.equal(await open({pages:24,html:page(n=>'lamp'.repeat(lens[n-1]/4))}),null,'外文一个字母只占一个字节');
  let seed=7;
  const random=()=>(seed=(seed*1103515245+12345)%2147483648)/2147483648;
  for(let k=0;k<90;k++){
    const pages=8+Math.floor(random()*30),mean=20+random()*25,size=Array.from({length:pages},()=>random()<.3?0:Math.round(random()*2.6*mean));
    const bytes=comicEpub({pages,w:4,h:4,html:n=>`<html><body>${pages===12&&n<4?'':pic(n)}<p>${'灯'.repeat(size[n-1])}</p></body></html>`});
    const whole=await openEpub(bytes,'x').then(()=>true,()=>false),r=remote(bytes);
    assert.equal(await openRemotePictures(r.range,bytes.length,'x.epub')===null,whole,'第 '+k+' 本，'+size.join());
  }
  for(const options of [{pages:60,html:page(n=>String(n))},{pages:60,html:page(n=>n===59?'版权所有，翻印必究。'.repeat(20):'')},{pages:8}])
    assert.equal((await open(options)).pictures,true);
});
test('本机导入的图片书也能打开；图片在加密清单里就说明是加密的',async()=>{
  assert.equal((await openDocument(new Blob([comicEpub({pages:12})]),{name:'x.epub'})).chapters.length,12);
  const seal=uri=>strToU8(`<encryption xmlns:enc="e"><enc:EncryptedData><enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData></enc:EncryptedData></encryption>`);
  const bytes=comicEpub({pages:12,extra:{'META-INF/encryption.xml':seal('OPS/html/0003.xhtml')}}),r=remote(bytes);
  await assert.rejects(openRemotePictures(r.range,bytes.length,'x.epub'),/加密/);
});
test('确认字数不多花流量：一般的漫画只看几页；样式长短不一的也只多取小网页，不碰图',async()=>{
  const pic=n=>`<img src="../images/${String(n).padStart(4,'0')}.png"/>`;
  for(const [html,most] of [[undefined,12],[n=>`<html><body>${pic(n)}<p>${n===1||n===180?'版'.repeat(300):n}</p></body></html>`,16],
    [n=>`<html><head><style>${'x'.repeat(n%3?0:240)}</style></head><body>${pic(n)}</body></html>`,90]]){
    const bytes=comicEpub({pages:180,padding:60000,...(html?{html}:{})}),r=remote(bytes);
    assert.equal((await openRemotePictures(r.range,bytes.length,'x.epub')).pictures,true);
    assert.ok(r.asked.length<=most,'请求 '+r.asked.length);
    assert.ok(r.total()<400000,'取了 '+r.total());
  }
});
test('目录损坏、内容对不上校验都会报错，不显示坏图',async()=>{
  const bytes=comicEpub({pages:12,padding:3000});
  await assert.rejects(openRemoteArchive(remote(bytes.slice(0,-30)).range,bytes.length-30),/损坏/);
  const zip=await openRemoteArchive(remote(bytes).range,bytes.length);
  const path='OPS/images/0005.png',good=await zip.read(path,1e6);
  const spoiled=bytes.slice(),at=Buffer.from(bytes).indexOf(Buffer.from(good.slice(0,2000)));
  spoiled[at+1500]^=255;
  await assert.rejects((await openRemoteArchive(remote(spoiled).range,bytes.length)).read(path,1e6),/损坏/);
  await assert.rejects(zip.read(path,100),/太大/);
  await assert.rejects(zip.read('没有',100),/缺少/);
});
