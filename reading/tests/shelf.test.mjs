import test from 'node:test';
import assert from 'node:assert/strict';
import {buildShelf,match,parseName,progressOf,shortTitle} from '../ui/shelf.mjs';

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

test('「书名-作者」横线没有空格：书名、作者都吻合才自动合并，书名里的横线不拆',()=>{
  const drive=[file(1,'潮汐笔记-小舟.epub'),file(2,'山居四季（果园版）-阿禾.epub'),file(3,'北岸-南岸.epub'),file(4,'灯塔来信-小舟.epub'),file(5,'雾中-行船.epub')];
  const weread=[read('1','潮汐笔记','小舟'),read('2','山居四季（果园版）','[英]阿禾'),read('3','北岸','林间客'),read('4','灯塔来信','何远'),read('5','雾中-行船','何远')];
  const by=Object.fromEntries(buildShelf({drive,weread}).filter(b=>!b.bodyless).map(b=>[b.id.at(-1),b]));
  assert.deepEqual([by[1].read.id,by[1].title,by[1].author],['1','潮汐笔记','小舟']);
  assert.deepEqual([by[2].read.id,by[2].title],['2','山居四季（果园版）']);
  // 横线后面不是作者，或作者对不上：不合并，书名照文件名显示。
  assert.deepEqual([by[3].read,by[3].title,by[4].read,by[4].title],[undefined,'北岸-南岸',undefined,'灯塔来信-小舟']);
  assert.deepEqual([by[5].read,by[5].title,by[5].maybe.map(r=>r.id)],[undefined,'雾中-行船',['5']]);
  // 没有微信读书记录时，文件名原样显示。
  assert.deepEqual(buildShelf({drive}).map(b=>b.title)[0],'潮汐笔记-小舟');
  // 本人说过不是同一本，就不再合并、不再问；手动选过的按选的来。
  const refused=buildShelf({drive,weread,links:{[drive[0].id]:'',[drive[2].id]:'3'}});
  assert.deepEqual([refused.find(b=>b.id===drive[0].id).read,refused.find(b=>b.id===drive[0].id).maybe],[undefined,[]]);
  assert.equal(refused.find(b=>b.id===drive[2].id).read.id,'3');
});
test('漫画分卷：单行本和完全版各认各的，两个 01 不混，每卷最多问一本',()=>{
  // 云盘：单行本 6 卷、完全版 8 卷。微信读书里的写法有两种。
  const plainOnes=['01','03','06','07','08','15'],full=['01','02','04','05','09','10','11','12'];
  const drive=[...plainOnes.map((n,i)=>file('a'+i,`[某组][海岛]卷${n}.epub`)),...full.map((n,i)=>file('b'+i,`[某组][海岛(完全版)]卷${n}.epub`))]
    .map((f,i)=>({...f,id:'local-'+i}));
  const weread=[...plainOnes.map(n=>read('p'+n,`海岛 - 卷${n}`,'小舟')),
    ...full.map(n=>read('f'+n,['09','10','11'].includes(n)?`海岛完全版 - 卷${n}`:`[某组][海岛(完全版)]卷${n}`,'小舟'))];
  const want=[...plainOnes.map(n=>['p'+n]),...full.map(n=>['f'+n])];
  const ask=buildShelf({drive,weread}).filter(b=>!b.bodyless);
  assert.deepEqual(ask.map(b=>b.maybe.map(r=>r.id)),want);
  assert.ok(ask.every(b=>!b.read),'文件名里没有作者，只问不合');
  assert.equal(new Set(ask.map(b=>b.title)).size,14);
  // 打开过以后知道了作者，书名、卷号、版本都对上，才自动合并；书里写漏了「完全版」也不会认到单行本去。
  const meta=Object.fromEntries(drive.map(d=>[d.id,{title:'海岛 '+Number(/卷(\d+)/.exec(d.name)[1]),author:'小舟'}]));
  const known=buildShelf({drive,weread,meta}).filter(b=>!b.bodyless);
  assert.equal(new Set(known.map(b=>b.title)).size,14);
  for(const [i,b] of known.entries())assert.deepEqual([b.read?.id,...(b.maybe||[]).map(r=>r.id)].filter(Boolean),want[i],drive[i].name);
});
test('书名里的版次和年份不当成卷号',()=>{
  assert.equal(match({title:'潮汐观察',author:''},read('1','潮汐观察（第8版）','小舟')),'maybe');
  assert.equal(match({title:'1984',author:'小舟'},read('1','1984','小舟')),'same');
});
test('「[书名][卷号]」开头的括号是书名，不当组名去掉；真有组名的照样认得',()=>{
  const one=(title,read)=>match({title,author:'阿岸',file:title},{title:read,author:'阿岸'});
  assert.notEqual(one('[海岛][01]','[山岛][01]'),'same');
  assert.notEqual(one('[海岛][第01卷]','[山岛][第01卷]'),'same');
  assert.notEqual(one('[海岛][01]','01'),'same');
  assert.notEqual(one('[甲组][海岛][01]','[乙组][山岛][01]'),'same');
  assert.equal(one('[海岛][01]','[海岛][01]'),'same');
  assert.equal(one('[甲组][海岛(完全版)]卷01','海岛完全版 - 卷01'),'same');
  assert.equal(one('[甲组][海岛]卷01','[甲组][海岛]卷01'),'same');
});
test('书名后面的宣传语不显示，分得清版本的话留着',()=>{
  for(const [title,short] of [
    ['潮汐笔记（豆瓣评分9.9，赶海人必读，附赠手绘地图）','潮汐笔记'],
    ['潮汐笔记：一部写给每个赶海人的温柔之书，读者口碑力荐','潮汐笔记'],
    ['潮汐笔记【口碑力荐】','潮汐笔记'],['潮汐笔记 口碑力荐','潮汐笔记'],
    ['潮汐笔记（全三册）（豆瓣评分9.9，畅销百万册）','潮汐笔记（全三册）'],
    ['潮汐笔记（套装上下册，豆瓣高分推荐，读者盛赞）','潮汐笔记（套装上下册）'],
    ['潮汐笔记（下）（年度畅销，口碑力荐）','潮汐笔记（下）'],
    ['潮汐笔记（完全版，读者盛赞的赶海故事）','潮汐笔记（完全版）'],
    ['潮汐笔记（单行本）','潮汐笔记（单行本）'],['潮汐笔记（第8版）','潮汐笔记（第8版）'],
    ['潮汐笔记 卷03','潮汐笔记 卷03'],['海岛完全版 - 卷09','海岛完全版 - 卷09'],['潮汐笔记（卷三：远行）','潮汐笔记（卷三：远行）'],
    ['潮汐笔记：远行','潮汐笔记：远行'],['潮汐笔记','潮汐笔记'],['1984','1984'],['[某组][海岛(完全版)]卷01','海岛(完全版) 卷01'],['[某组] [海岛][03]','海岛 03'],['[海岛][01]','[海岛][01]'],['[海岛][完全版]卷01','[海岛][完全版]卷01'],['[海岛]卷01','[海岛]卷01'],['（无题）','（无题）'],['','']])
    assert.equal(shortTitle(title),short,title);
});
test('短书名只管显示：书名、编号、能不能合上都不变；两本变得一样时照原来的显示',()=>{
  const long='潮汐笔记（豆瓣评分9.9，赶海人必读）',book=file(1,'a.epub'),meta={[book.id]:{title:long,author:'小舟'}};
  const [one]=buildShelf({drive:[book],meta});
  assert.deepEqual([one.title,one.short,one.id],[long,'潮汐笔记',book.id]);
  assert.equal(match({title:long,author:'小舟'},read('7',long,'小舟')),'same');
  // 同一卷有两个组做的，组名才显示出来。
  const twins=buildShelf({drive:[file(1,'[甲组][海岛]卷01.epub'),file(2,'[乙组][海岛]卷01.epub'),file(3,'[甲组][海岛]卷02.epub')]});
  assert.deepEqual(twins.map(b=>b.short),['[甲组][海岛]卷01','[乙组][海岛]卷01','海岛 卷02']);
  const other='潮汐笔记（口碑力荐，附赠手绘地图）';
  const both=buildShelf({drive:[file(1,long+'.epub'),file(2,other+'.epub')]});
  assert.deepEqual(both.map(b=>b.short),[long,other]);
  // 只有划线的那本本来就标着，不算撞名。
  const apart=buildShelf({drive:[book],meta,weread:[read('7',other,'林间客')]});
  assert.deepEqual(apart.map(b=>b.short),['潮汐笔记','潮汐笔记']);
});
