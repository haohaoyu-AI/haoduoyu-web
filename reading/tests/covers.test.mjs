import test from 'node:test';
import assert from 'node:assert/strict';
import {strToU8,zipSync} from 'fflate';
import {epubCover,most} from '../formats/cover.mjs';
import {looksRight,sizeOf,tooBig} from '../formats/image.mjs';
import {places,plausible,readTable,verdicts} from '../ui/covers.mjs';
import {comicEpub,picture} from './pictures-fixtures.mjs';
import {coverBook,photo} from './covers-fixtures.mjs';

function remote(bytes){
  const asked=[];
  return {asked,total:()=>asked.reduce((n,[a,b])=>n+b-a+1,0),range:async(from,to)=>{
    assert.ok(from>=0&&to<bytes.length&&from<=to,'范围越界');
    asked.push([from,to]);
    return bytes.slice(from,to+1);
  }};
}
const find=async bytes=>epubCover(remote(bytes).range,bytes.length);
const same=(found,image)=>assert.deepEqual(Buffer.from(found.bytes),Buffer.from(image));

test('标明的封面：新旧两种写法、写成文件名、指向一张网页都认得',async()=>{
  const art=photo(1);
  for(const how of ['property','meta','meta-href','guide','svg-page'])same(await find(coverBook({how,art})),art);
  const found=await find(coverBook({how:'property',art}));
  assert.deepEqual([found.type,found.width,found.height,found.sure],['image/png',300,420,true]);
});
test('没标明时，第一页就是一张整图才算；第一页有字、两张图、横图、小图都不算',async()=>{
  const art=photo(2);
  const plain=await find(coverBook({how:'first',art}));
  same(plain,art);
  assert.equal(plain.sure,false);
  for(const [why,options] of [['有一段字',{how:'first',art,words:'这一页除了图还写了一整段话，看起来是正文，不是封面。'}],['两张图',{how:'first',art,twice:true}],
    ['横图',{how:'first',art:photo(3,420,300)}],['小图标',{how:'first',art:photo(3,60,84)}],['什么都没有',{how:'none',art}]])
    assert.equal(await find(coverBook(options)),null,why);
});
test('标了封面但图不像样，就看下一处；标的文件不在、加了密、不是图也不猜',async()=>{
  const art=photo(4);
  same(await find(coverBook({how:'property',art:photo(5,800,200),page:art})),art);
  assert.equal(await find(coverBook({how:'meta',art,lost:true})),null);
  assert.equal(await find(coverBook({how:'property',art:strToU8('<svg/>'.repeat(20))})),null);
  assert.equal(await find(coverBook({how:'property',art,locked:true})),null);
});
test('一百多兆的漫画只取目录和一张图；没标封面的用第一页',async()=>{
  const bytes=comicEpub({pages:240,padding:500000,w:200,h:300}),r=remote(bytes);
  const found=await epubCover(r.range,bytes.length);
  assert.equal(found.width,200);
  assert.ok(r.total()<800000,'取了 '+r.total());
  assert.ok(r.asked.length<=6,'请求 '+r.asked.length);
});
test('取多少有上限：图太大不要，也不会一直取下去',async()=>{
  const bytes=coverBook({how:'property',art:picture(1,5*1048576,300,420)}),r=remote(bytes);
  assert.equal(await epubCover(r.range,bytes.length),null);
  assert.ok(r.total()<=200000&&r.total()<most);
});
test('坏文件当作没有封面；断网和取消要原样报出来，不能记成没有',async()=>{
  const bytes=coverBook({how:'property',art:photo(1)});
  assert.equal(await find(bytes.slice(0,bytes.length-30)),null);
  assert.equal(await find(strToU8('这不是压缩包'.repeat(30))),null);
  assert.equal(await find(coverBook({how:'property',art:photo(1),broken:true})),null);
  await assert.rejects(epubCover(async()=>{throw new TypeError('断网');},bytes.length),/断网/);
  let n=0;
  const big=comicEpub({pages:20,padding:100000,w:200,h:300});
  await assert.rejects(epubCover(async(a,b)=>{if(++n>2)throw new TypeError('半路断了');return big.slice(a,b+1);},big.length),/半路断了/);
  const stop=new AbortController();
  stop.abort();
  await assert.rejects(epubCover(remote(bytes).range,bytes.length,stop.signal),e=>e.name==='AbortError');
});
test('只看开头就知道图多大：PNG、JPEG、GIF、WebP',()=>{
  assert.deepEqual(sizeOf(picture(1,0,300,420)),{type:'image/png',width:300,height:420});
  const jpeg=Buffer.from('ffd8ffe000104a46494600010100000100010000ffdb0004aabbffc2001108059c03e803011100021100031100'.padEnd(120,'0'),'hex');
  assert.deepEqual(sizeOf(jpeg),{type:'image/jpeg',width:1000,height:1436});
  const pad=b=>Buffer.concat([b,Buffer.alloc(30)]);
  assert.deepEqual(sizeOf(pad(Buffer.from('GIF89a\x2c\x01\xa4\x01','latin1'))),{type:'image/gif',width:300,height:420});
  const webp=(kind,rest)=>pad(Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'+kind,'latin1'),Buffer.from(rest,'hex')]));
  assert.deepEqual(sizeOf(webp('VP8 ','00000000'+'000000'+'9d012a'+'2c01a401')),{type:'image/webp',width:300,height:420});
  assert.deepEqual(sizeOf(webp('VP8X','0a000000'+'00000000'+'2b0100'+'a30100')),{type:'image/webp',width:300,height:420});
  assert.deepEqual(sizeOf(webp('VP8L','00000000'+'2f'+'2bc16800')),{type:'image/webp',width:300,height:420});
  for(const bad of [Buffer.alloc(40),Buffer.from('<html>'.repeat(9)),Buffer.from('ffd8ffd9'.padEnd(80,'0'),'hex')])assert.equal(sizeOf(bad),null);
  assert.ok(looksRight({width:300,height:420}));
  assert.ok(!looksRight({width:30000,height:42000},true));
  assert.deepEqual([{width:12000,height:14000},{width:4000,height:6000},null].map(tooBig),[true,false,false],'几百 KB 也能撑开成一亿多像素，先看尺寸');
});

const id='local-'+'1'.repeat(64),url=n=>'https://cdn.weread.qq.com/fake/'+n+'.jpg';
test('先后次序：微信读书对得上的、东京核对过的、书里自带的',()=>{
  const book={id,format:'epub',read:{id:'7',cover:url(1)}};
  assert.deepEqual(places(book),[url(1),'']);
  assert.deepEqual(places(book,{books:{[id]:{url:url(2)}},reads:{7:url(3)}}),[url(3),url(2),''],'有新地址就用新的');
  assert.deepEqual(places({id,format:'epub'},{books:{[id]:{url:url(2)}}}),[url(2),''],'拿不准是不是同一本时，用核对过的');
  assert.deepEqual(places({id,format:'epub'}),['']);
  assert.deepEqual(places({id:'weread-7',bodyless:true,read:{id:'7',cover:url(1)}}),[url(1)],'没有正文的书没有自带封面');
  assert.deepEqual(places(book,{books:{[id]:{url:url(1)}}}),[url(1),''],'同一个地址不找两遍');
});
test('自己传进微信读书的书：核对过就用，没核对过先看手头这份文件；版本不同的不用',()=>{
  const book={id,format:'epub',read:{id:'CB_7',cover:url(1)}};
  assert.deepEqual(places(book),['',url(1)]);
  assert.deepEqual(places(book,{books:{[id]:{url:url(1)}}}),[url(1),'']);
  assert.deepEqual(places(book,{books:{[id]:{skip:'CB_7'}}}),['']);
  assert.deepEqual(places(book,{books:{[id]:{skip:'CB_8'}}}),['',url(1)],'只管写明的那一条');
  assert.deepEqual(places({id:'weread-CB_7',bodyless:true,read:book.read}),[url(1)]);
});
test('封面不跟着进度走：核对过的同一版是另外一条，或者是本人点的合并，微信读书那张排最后',()=>{
  const book={id,format:'epub',chosen:true,read:{id:'7',cover:url(1)}};
  assert.deepEqual(places(book,{books:{[id]:{url:url(2),read:'9'}}}),[url(2),'',url(1)],'核对过的是别的一条');
  assert.deepEqual(places({...book,chosen:undefined},{books:{[id]:{url:url(2),read:'9'}}}),[url(2),'',url(1)],'自动合上的也一样');
  assert.deepEqual(places(book),['',url(1)],'本人点的、没核对过');
  assert.deepEqual(places(book,{books:{[id]:{url:url(1),read:'7'}}}),[url(1),''],'本人点的、核对过正是这条');
  assert.deepEqual(places(book,{books:{[id]:{skip:'7',only:'cover'}}}),[''],'只说封面不用');
  assert.deepEqual(places({...book,chosen:undefined},{books:{[id]:{skip:'7',only:'cover'}}}),['']);
  assert.deepEqual(places({...book,read:{id:'CB_7',cover:url(1)}},{books:{[id]:{url:url(2),read:'9'}}}),[url(2),'',url(1)]);
  for(const bad of [{books:[1]},{books:'x'},{books:{[id]:null}},{books:{[id]:'x'}}])assert.deepEqual(places({...book,chosen:undefined},bad),[url(1),''],JSON.stringify(bad));
});
test('主人看过图否掉的每一条都不当封面，先后不影响；进度并到哪条不变，别的记录、别的书照旧',()=>{
  const row=(...no)=>({books:{[id]:{skip:'7',only:'cover',no}}}),linked=(n,at=n)=>({id,format:'epub',chosen:true,read:{id:String(n),cover:url(at)}});
  for(const no of [['7','8'],['8','7'],[8,7]])for(const n of [7,8])assert.deepEqual(places(linked(n),row(...no)),[''],no+' 并到 '+n);
  assert.deepEqual(places(linked(8),{...row('7','8'),reads:{8:url(5)}}),[''],'换过的新地址也不用');
  assert.deepEqual(places(linked(9),row('7','8')),['',url(9)],'没否的那条照旧');
  assert.deepEqual(places(linked(9,8),row('7','8')),['',url(8)],'只认编号，不牵连同一张图的别的记录');
  assert.deepEqual(places({...linked(8),id:'local-'+'2'.repeat(64)},row('7','8')),['',url(8)],'别的书照旧');
  assert.deepEqual(places({id:'weread-8',bodyless:true,read:{id:'8',cover:url(8)}},row('7','8')),[url(8)],'它自己那张卡片照旧');
  // 换用了另一条，进度还并在否掉的那条上：另一条取不到时，也不拿否掉的垫底。
  assert.deepEqual(places(linked(8),{books:{[id]:{url:url(9),read:'9',skip:'8',only:'cover',no:['7','8']}}}),[url(9),'']);
  assert.deepEqual(places(linked(8),{books:{[id]:{url:url(9),read:'9',skip:'7',only:'cover',no:['7','8']}}}),[url(9),'']);
  // 老表没有 no，照原来的；写坏了当没写。
  for(const no of [undefined,null,'8',{8:1},[null],[]])assert.deepEqual(places(linked(8),{books:{[id]:{skip:'7',only:'cover',no}}}),['',url(8)],JSON.stringify(no));
  // 只管封面：合不合、进度归哪条，有没有 no 都一样。
  const table=no=>readTable({kind:'haoduoyu-reading-covers',version:1,books:{[id]:{skip:'CB_7',...no}},reads:{}});
  assert.deepEqual(verdicts(table({no:['CB_7','8']})),verdicts(table({})));
});
test('没有书名的通用底图、不像地址的都不用',()=>{
  for(const bad of ['https://weread-1.file.myqcloud.com/app/assets/bookcover/book_cover_default_imported_02.png','javascript:1','',null,7,'https://cdn.weread.qq.com/'+'x'.repeat(220)])
    assert.deepEqual(places({id,bodyless:true,read:{id:'7',cover:bad}}),[],String(bad));
});
test('空白页不当封面；大片留白的只有标明是封面才用',()=>{
  const fill=(n,at)=>Uint8ClampedArray.from({length:n*4},(_,i)=>i%4===3?255:at(Math.floor(i/4)));
  assert.equal(plausible(fill(100,()=>255),true),false);
  assert.equal(plausible(fill(100,()=>90),true),false);
  const title=fill(100,i=>i<8?20:255);
  assert.equal(plausible(title,true),true);
  assert.equal(plausible(title,false),false);
  assert.equal(plausible(fill(100,i=>i*2),false),true);
});
