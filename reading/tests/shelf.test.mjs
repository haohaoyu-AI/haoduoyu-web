import test from 'node:test';
import assert from 'node:assert/strict';
import {buildShelf,match,parseName,progressOf} from '../ui/shelf.mjs';

const read=(id,title,author,more)=>({id,title,author,marks:[],thoughts:[],progress:0,...more});
const file=(n,name)=>({id:'local-'+String(n).repeat(64),name,format:'epub',size:9});

test('文件名拆成书名和作者，拿不准的括号留在书名里',()=>{
  for(const [name,title,author] of [['潮汐笔记 - 小舟.txt','潮汐笔记','小舟'],['《潮汐笔记》小舟.epub','潮汐笔记','小舟'],
    ['潮汐笔记 (小舟) (旧书摊).epub','潮汐笔记','小舟'],['潮汐笔记 - 小舟 (example.org).epub','潮汐笔记','小舟'],
    ['潮汐笔记（增订版）.pdf','潮汐笔记（增订版）',''],['潮汐_笔记.epub','潮汐 笔记','']])assert.deepEqual(parseName(name),{title,author},name);
});
test('书名和作者都对上才自动合并；作者不同不合并也不问',()=>{
  const cloud=[file(1,'潮汐笔记 - 小舟.epub')];
  const same=buildShelf({drive:cloud,weread:[read('7','潮汐笔记','[中] 小舟 著')]});
  assert.equal(same.length,1);
  assert.equal(same[0].read.id,'7');
  const other=buildShelf({drive:cloud,weread:[read('7','潮汐笔记','林间客')]});
  assert.equal(other.length,2);
  assert.deepEqual(other[0].maybe,[]);
});
test('书里的书名带长串宣传语：文件名对得上照样合并，书架显示短书名；对不上就问一下',()=>{
  const long='潮汐笔记：一部写给每个赶海人的温柔之书，读者口碑力荐，附赠手绘地图';
  const book=file(1,'潮汐笔记 - 小舟.epub'),meta={[book.id]:{title:long,author:'小舟'}};
  const [merged,...rest]=buildShelf({drive:[book],meta,weread:[read('7','潮汐笔记','小舟')]});
  assert.equal(rest.length,0);
  assert.equal(merged.title,'潮汐笔记');
  assert.equal(merged.read.id,'7');
  for(const title of [long,'潮汐笔记 口碑力荐','潮汐笔记【全新修订】'])assert.equal(match({title,author:'小舟'},read('7','潮汐笔记','小舟')),'maybe',title);
  for(const title of [long,'潮汐笔记 口碑力荐'])assert.equal(match({title,author:'林间客'},read('7','潮汐笔记','小舟')),'',title);
  assert.equal(match({title:'潮汐笔记本',author:'小舟'},read('7','潮汐笔记','小舟')),'');
});
test('两个文件像同一本时不替本人选；选过以后按选的来',()=>{
  const drive=[file(1,'潮汐笔记 - 小舟.epub'),file(2,'潮汐笔记 - 小舟.epub')],weread=[read('7','潮汐笔记','小舟')];
  const before=buildShelf({drive,weread});
  assert.equal(before.length,3);
  assert.ok(before.slice(0,2).every(b=>b.maybe[0].id==='7'&&!b.read));
  const after=buildShelf({drive,weread,links:{[drive[1].id]:'7',[drive[0].id]:''}});
  assert.deepEqual(after.map(b=>b.read?.id||''),['','7']);
  assert.deepEqual(after[0].maybe,[]);
});
test('同一个文件在云盘和本机只算一本；只在微信读书里的书没有正文',()=>{
  const one=file(1,'潮汐笔记.epub');
  const shelf=buildShelf({drive:[one],local:[{id:one.id,title:'潮汐笔记',author:'小舟',format:'epub'}],weread:[read('8','山居四季','林间客')]});
  assert.equal(shelf.length,2);
  assert.deepEqual([shelf[0].local,shelf[0].cloud],[true,true]);
  assert.deepEqual([shelf[1].id,shelf[1].bodyless],['weread-8',true]);
});
test('进度取后动过的那边，没在站内读过就用微信读书的',()=>{
  const book={read:read('7','潮汐笔记','小舟',{progress:42,last:'2026-12-20',state:'在读'})};
  assert.equal(progressOf(book,null).progress,42);
  assert.equal(progressOf(book,{progress:50,updatedAt:Date.parse('2026-12-22')}).progress,50);
  assert.equal(progressOf(book,{progress:10,updatedAt:Date.parse('2026-12-01')}).progress,42);
});
test('两个文件里写的书名一样时都留着，用文件名区分，也不和同一条微信读书记录合并',()=>{
  const drive=[file(1,'海岛漫游 01（旧版）.epub'),file(2,'海岛漫游 01（新版）.epub')];
  const meta=Object.fromEntries(drive.map(d=>[d.id,{title:'海岛漫游 1',author:'小舟'}]));
  const shelf=buildShelf({drive,meta,weread:[read('9','海岛漫游 1','小舟')]});
  assert.deepEqual(shelf.map(b=>b.title),['海岛漫游 01（旧版）','海岛漫游 01（新版）','海岛漫游 1']);
  assert.ok(shelf.slice(0,2).every(b=>!b.read&&b.maybe.length===1));
});
test('本机导入的书和云盘里的书名相同时，也用文件名区分；以前导入的没记文件名，照旧显示',()=>{
  const local=[{id:'local-a',name:'小舟来信.epub',title:'潮汐笔记',author:'小舟',format:'epub'},{id:'local-b',title:'旧导入',author:'',format:'txt'}];
  assert.deepEqual(buildShelf({drive:[file(1,'潮汐笔记 - 小舟.txt')],local}).map(b=>b.title),['潮汐笔记','小舟来信','旧导入']);
});

test('同一卷的两个版本，书里写的书名一样时，书架上仍分得清',()=>{
  const two=(a,b)=>buildShelf({drive:[a,b].map((name,i)=>({id:'local-'+i,name,format:'epub',size:1})),
    meta:{'local-0':{title:'海岛漫游 1',author:'小舟'},'local-1':{title:'海岛漫游 1',author:'小舟'}}}).map(b=>b.title).sort();
  for(const [a,b] of [['海岛漫游 01.epub','海岛漫游 01 - 完全版.epub'],['海岛漫游 01 (旧书摊).epub','海岛漫游 01 (完全版) (旧书摊).epub'],
    ['《海岛漫游》01.epub','《海岛漫游》完全版 01.epub'],['海岛漫游 01.epub','海岛漫游 01 完全版.epub']]){
    const titles=two(a,b);
    assert.equal(new Set(titles).size,2,titles.join(' / '));
    assert.ok(titles.some(t=>t.includes('完全版')));
  }
});
