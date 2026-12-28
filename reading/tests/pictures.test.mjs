import test from 'node:test';
import assert from 'node:assert/strict';
import {strToU8} from 'fflate';
import {openDocument,openRemotePictures} from '../formats/index.mjs';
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
test('本机导入的图片书也能打开；图片在加密清单里就说明是加密的',async()=>{
  assert.equal((await openDocument(new Blob([comicEpub({pages:12})]),{name:'x.epub'})).chapters.length,12);
  const seal=uri=>strToU8(`<encryption xmlns:enc="e"><enc:EncryptedData><enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData></enc:EncryptedData></encryption>`);
  const bytes=comicEpub({pages:12,extra:{'META-INF/encryption.xml':seal('OPS/html/0003.xhtml')}}),r=remote(bytes);
  await assert.rejects(openRemotePictures(r.range,bytes.length,'x.epub'),/加密/);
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
