import test from 'node:test';
import assert from 'node:assert/strict';
import {askNote,buildShelf,match,parseName,progressOf,shortTitle} from '../ui/shelf.mjs';
import {readTable,verdicts} from '../ui/covers.mjs';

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
    ['《潮汐笔记》','潮汐笔记'],['潮汐笔记：一位研究者在东南沿海三十年的观察记录','潮汐笔记：一位研究者在东南沿海三十年的观察记录'],['潮汐笔记：远行','潮汐笔记：远行'],['潮汐笔记','潮汐笔记'],['1984','1984'],['[某组][海岛(完全版)]卷01','海岛(完全版) 卷01'],['[某组] [海岛][03]','海岛 03'],['[海岛][01]','[海岛][01]'],['[海岛][完全版]卷01','[海岛][完全版]卷01'],['[海岛]卷01','[海岛]卷01'],['（无题）','（无题）'],['','']])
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

// 下面几条说的都是同一套漫画：单行本和完全版卷号一样。微信读书里有几卷完全版漏写了版本，看着和单行本一样。
const plainOnes=['01','03','06','07','08','15'],fullOnes=['01','02','04','05','09'];
const comics=[...fullOnes.map(n=>['完'+n,`[Ann][海岛(完全版)]卷${n}.epub`]),...plainOnes.map(n=>['单'+n,`[Ann][海岛]卷${n}.epub`])]
  .map(([key,name],i)=>({key,...file('',name),id:'local-'+i.toString(16).padStart(64,'0')}));
const idOf=Object.fromEntries(comics.map(c=>[c.key,c.id]));
const mine=(n,title,more)=>read('CB_'+n,title,'小舟',more);
const uploads=[mine('p01','海岛 - 卷01'),mine('f01','[Ann][海岛(完全版)]卷01'),mine('f02','[Ann][海岛(完全版)]卷02'),mine('q03','海岛 - 卷03',{progress:80,state:'在读'}),
  ...['06','07','08'].map(n=>mine('q'+n,'海岛 - 卷'+n,{progress:100,state:'读完'})),mine('f09','海岛完全版 - 卷09'),mine('p15','海岛 - 卷15')];
const opened=Object.fromEntries(comics.map(c=>[c.id,{title:'海岛 - 卷'+c.key.slice(1),author:'小舟'}]));
const table=books=>readTable({kind:'haoduoyu-reading-covers',version:1,books,reads:{}});
const proof=verdicts(table({[idOf.完01]:{read:'CB_f01'},[idOf.完02]:{read:'CB_f02'},[idOf.完09]:{read:'CB_f09'},[idOf.单01]:{read:'CB_p01'},[idOf.单15]:{read:'CB_p15'},
  ...Object.fromEntries(['03','06','07','08'].map(n=>[idOf['单'+n],{skip:'CB_q'+n}]))}));
const state=(more={})=>{
  const shelf=buildShelf({drive:comics,weread:uploads,...more});
  return Object.fromEntries(comics.map(c=>{const b=shelf.find(x=>x.id===c.id);return [c.key,b.read?'并 '+b.read.id.slice(3):b.maybe.length?'问 '+b.maybe.map(r=>r.id.slice(3)).join():'分'];}));
};
const asking={完01:'问 f01',完02:'问 f02',完04:'分',完05:'分',完09:'问 f09',单01:'问 p01',单03:'问 q03',单06:'问 q06',单07:'问 q07',单08:'问 q08',单15:'问 p15'};
test('自己传进微信读书的漫画：没有核对结果时，打开过也只问；核对过是同一版的才自动并，另一版的绝不并',()=>{
  assert.deepEqual(state(),asking,'没打开过');
  assert.deepEqual(state({meta:opened}),asking,'打开过，没有核对结果');
  assert.deepEqual(state({checked:proof}),asking,'核对过、没打开过：作者还不知道，也只问');
  assert.deepEqual(state({meta:opened,checked:proof}),{完01:'并 f01',完02:'并 f02',完04:'分',完05:'分',完09:'并 f09',单01:'并 p01',单03:'问 q03',单06:'问 q06',单07:'问 q07',单08:'问 q08',单15:'并 p15'});
  // 没并上的，微信读书的进度不会算到这本头上，那条记录自己还在书架上。
  const shelf=buildShelf({drive:comics,weread:uploads,meta:opened,checked:proof}),three=shelf.find(b=>b.id===idOf.单03);
  assert.equal(progressOf(three,null).progress,0);
  assert.equal(progressOf(shelf.find(b=>b.id==='weread-CB_q03'),null).progress,80);
});
test('本人选过的最先：核对结果再怎么说都不变，也不被清掉',()=>{
  const links={[idOf.单03]:'CB_q03',[idOf.单15]:'',[idOf.完01]:'',[idOf.完04]:'CB_f09'};
  for(const more of [{},{meta:opened},{checked:proof},{meta:opened,checked:proof}]){
    const now=state({links,...more});
    assert.deepEqual([now.单03,now.单15,now.完01,now.完04],['并 q03','分','分','并 f09']);
  }
  assert.deepEqual(links,{[idOf.单03]:'CB_q03',[idOf.单15]:'',[idOf.完01]:'',[idOf.完04]:'CB_f09'});
});
test('正式出版的书照旧按书名作者合；看着是另一版的不合，只说封面不用的照合',()=>{
  const book=file('a','潮汐笔记 - 小舟.epub'),weread=[read('7','潮汐笔记','小舟')];
  const one=row=>{const [b]=buildShelf({drive:[book],weread,checked:row&&verdicts(table({[book.id]:row}))||undefined});return [b.read?.id,b.maybe?.map(r=>r.id),b.maybe&&askNote(b,weread[0],verdicts(table({[book.id]:row})))];};
  assert.deepEqual(one(),['7',undefined,undefined]);
  assert.deepEqual(one({skip:'7'}),[undefined,['7'],'封面看着是另一版']);
  assert.deepEqual(one({skip:'7',only:'cover'}),['7',undefined,undefined]);
  assert.deepEqual(one({skip:'7',only:'别的'}),[undefined,['7'],'封面看着是另一版'],'only 只认 cover');
  assert.deepEqual(one({skip:'8'}),['7',undefined,undefined]);
  // 自己传的那条只说封面不用：仍要核对过才并，问的时候不说是另一版。
  const [own]=buildShelf({drive:[book],weread:[read('CB_7','潮汐笔记','小舟')],checked:verdicts(table({[book.id]:{skip:'CB_7',only:'cover'}}))});
  assert.deepEqual([own.read,own.maybe[0].id,askNote(own,own.maybe[0],verdicts(table({[book.id]:{skip:'CB_7',only:'cover'}})))],[undefined,'CB_7','']);
});
test('微信读书里两条同名，只核对过其中一条：核对过的并到那一条，没核对过的那本只问，也不挡着它',()=>{
  const weread=[mine('p01','海岛 - 卷01',{progress:30}),mine('f01','海岛 - 卷01',{progress:60}),mine('p01b','海岛 - 卷01')],two=[idOf.单01,idOf.完01];
  const go=(books,more={})=>{
    const shelf=buildShelf({drive:comics.filter(c=>two.includes(c.id)),weread,meta:opened,checked:verdicts(table(books)),...more});
    return two.map(id=>{const b=shelf.find(x=>x.id===id);return b.read?'并 '+b.read.id.slice(3):b.maybe.length?'问 '+b.maybe.map(r=>r.id.slice(3)).join():'分';});
  };
  assert.deepEqual(go({}),['问 p01,f01,p01b','问 p01,f01,p01b']);
  // 已经并给那一本的，不再拿来问另一本。
  assert.deepEqual(go({[idOf.单01]:{read:'CB_p01'}}),['并 p01','问 f01,p01b']);
  assert.deepEqual(go({[idOf.完01]:{read:'CB_f01'}}),['问 p01,p01b','并 f01']);
  assert.deepEqual(go({[idOf.单01]:{read:'CB_p01'},[idOf.完01]:{read:'CB_f01'}}),['并 p01','并 f01']);
  // 两本都说是同一条，不替本人选；看着是另一版的不并；本人选过的照旧最先。
  assert.deepEqual(go({[idOf.单01]:{read:'CB_p01'},[idOf.完01]:{read:'CB_p01'}}).filter(x=>x.startsWith('并')),[]);
  assert.equal(go({[idOf.单01]:{skip:'CB_p01'}})[0].startsWith('问'),true);
  assert.deepEqual(go({[idOf.单01]:{read:'CB_p01'}},{links:{[idOf.单01]:'CB_p01b'}})[0],'并 p01b');
});
test('正式出版的书，核对的是甲、名字却更像乙：不并给乙，只问',()=>{
  const id='local-'+'c'.repeat(64),book={id,name:'山海集（插图版） - 小舟.epub',format:'epub',size:9},reads=[read('11','山海集（插图版）','小舟'),read('12','山海集（注释版）','小舟')];
  const go=(proved,links={})=>{
    const one=buildShelf({drive:[book],weread:reads,meta:{[id]:{title:'山海集（注释版）',author:'小舟'}},checked:proved?verdicts(table({[id]:{read:proved}})):new Map(),links}).find(b=>b.id===id);
    return one.read?'并 '+one.read.id:'问 '+one.maybe.map(r=>r.id).sort().join();
  };
  assert.equal(go(''),'问 11,12');
  for(const proved of ['11','12'])assert.equal(go(proved),'问 '+proved);
  assert.equal(go('11',{[id]:'12'}),'并 12');
  // 核对的那条书名对不上这个文件，另一条却完全对得上。
  const other=[read('21','远山集','小舟'),read('22','山海集','小舟')],plainBook={...book,name:'山海集 - 小舟.epub'};
  const [first]=buildShelf({drive:[plainBook],weread:other,meta:{[id]:{title:'山海集',author:'小舟'}},checked:verdicts(table({[id]:{read:'21'}}))});
  assert.equal(first.read,undefined);
  assert.ok(first.maybe.some(r=>r.id==='22'));
  // 自己传过一份（书名就是文件名，没有作者），又读过正式出版的：核对的是自己传的那份，两条都给挑。
  const own=[read('CB_1','山海集 - 小舟.epub',''),read('22','山海集','小舟')],pick=links=>buildShelf({drive:[plainBook],weread:own,meta:{},checked:verdicts(table({[id]:{read:'CB_1'}})),links}).find(b=>b.id===id);
  assert.deepEqual(pick({}).maybe.map(r=>r.id).sort(),['22','CB_1']);
  for(const id2 of ['22','CB_1'])assert.equal(pick({[id]:id2}).read.id,id2);
  assert.deepEqual(pick({[id]:''}).maybe,[]);
  // 同一本还放了一份 PDF：像 22 的不止一份，也不悄悄并给 PDF，两份都问。
  const pdf='local-'+'f'.repeat(64),pair=(links={},rows={[id]:{read:'CB_1'}})=>Object.fromEntries(buildShelf({drive:[plainBook,{...plainBook,id:pdf,name:'山海集 - 小舟.pdf',format:'pdf'}],weread:own,meta:{},checked:verdicts(table(rows)),links}).filter(b=>!b.bodyless).map(b=>[b.id===id?'epub':'pdf',b.read?'并 '+b.read.id:'问 '+b.maybe.map(r=>r.id).sort()]));
  assert.deepEqual(pair(),{epub:'问 22,CB_1',pdf:'问 22,CB_1'});
  assert.deepEqual(pair({[pdf]:'22'}),{epub:'问 CB_1',pdf:'并 22'},'主人选过的照旧');
  assert.deepEqual(pair({},{[id]:{read:'CB_1'},[pdf]:{read:'22'}}),{epub:'问 CB_1',pdf:'并 22'},'看图核对过的照旧');
});
test('核对过是同一版的，一边漏写了版次也合；书名、作者、卷号有一样对不上就不合',()=>{
  const go=(name,inner,title,{author='小舟',by='小舟',read:proved='CB_1'}={})=>{
    const f=file('a',name+'.epub'),checked=verdicts(table({[f.id]:{read:proved}}));
    const b=buildShelf({drive:[f],weread:[read('CB_1',title,by)],meta:{[f.id]:{title:inner,author}},checked}).find(x=>x.id===f.id);
    return b.read?'并':b.maybe.length?'问':'分';
  };
  assert.equal(go('[Ann][海岛(完全版)]卷03','海岛 - 卷03','海岛 - 卷03'),'并');
  assert.equal(go('[Ann][海岛]卷03','海岛 - 卷03','海岛完全版 - 卷03'),'并');
  assert.equal(go('潮汐笔记（插图版）-小舟','潮汐笔记','潮汐笔记'),'并');
  assert.equal(go('[Ann][海岛(完全版)]卷03','海岛 - 卷03','海岛 - 卷03',{read:'CB_2'}),'问');
  assert.equal(go('[Ann][海岛(完全版)]卷03','海岛 - 卷03','海岛 - 卷04'),'分');
  assert.equal(go('[Ann][海岛(完全版)]卷03','海岛 - 卷03','海岛 - 卷03',{by:'林间客'}),'分');
  assert.equal(go('[Ann][海岛(完全版)]卷03','海岛 - 卷03','海岛 - 卷03',{author:''}),'问');
  assert.equal(go('[Ann][海岛(完全版)]卷03','海岛 - 卷03','山岛 - 卷03'),'分');
  assert.equal(go('[Ann][海岛(完全版)]卷03','海岛 - 卷03','海岛爱藏版 - 卷03'),'分','两边都写了又不同');
});
test('版本词：两边写的不同不是一本，只有一边写了不自动并，单行本算普通版，完整版算完全版',()=>{
  const go=(a,b,id='1')=>match({title:a,titles:[a],file:a,author:'小舟'},read(id,b,'小舟'));
  for(const kind of ['完全版','爱藏版','文库版','豪华版','新装版','典藏版','珍藏版','彩色版']){
    assert.equal(go(`海岛（${kind}）卷01`,`海岛（${kind}）卷01`),'same',kind);
    assert.equal(go(`海岛（${kind}）`,'海岛'),'maybe',kind);
    assert.equal(go('海岛',`海岛（${kind}）`),'maybe',kind);
    assert.equal(go(`海岛（${kind}）`,'海岛（单行本）'),'',kind);
    assert.equal(go(`[Ann][海岛(${kind})]卷01`,'海岛 - 卷01','CB_1'),'maybe','自己传的多半漏写 '+kind);
    assert.equal(go('[Ann][海岛]卷01',`海岛${kind} - 卷01`,'CB_1'),'','文件名没写就是单行本 '+kind);
    if(kind!=='爱藏版')assert.equal(go(`海岛（${kind}）卷01`,'海岛（爱藏版）卷01'),'',kind);
  }
  assert.equal(go('海岛（单行本）卷01','海岛（单行本）卷01'),'same');
  assert.equal(go('[Ann][海岛(完整版)]卷01','海岛完全版 - 卷01','CB_1'),'maybe');
  assert.equal(go('潮汐笔记（第三版）','潮汐笔记（第3版）'),'maybe');
  assert.equal(go('潮汐笔记（第三版）','潮汐笔记（第2版）'),'');
  // 出版社和扫描版这些说明不是版次。
  for(const note of ['灯塔出版社','扫描版','精校版'])assert.equal(match({title:'潮汐笔记',titles:['潮汐笔记'],file:`潮汐笔记（${note}）`,author:'小舟'},read('1','潮汐笔记','小舟')),'same',note);
});
test('文件名和书里写的书名在版本、卷号上打架时只问，连核对过的也只问；只有一边写了卷号也只问',()=>{
  const go=(name,inner,titles)=>{
    const f=file('a',name+'.epub'),weread=titles.map((t,i)=>read(String(i),t,'小舟'));
    const b=buildShelf({drive:[f],weread,meta:{[f.id]:{title:inner,author:'小舟'}},checked:verdicts(table({[f.id]:{read:'0'}}))}).find(x=>x.id===f.id);
    return [b.read?.id||'',(b.maybe||[]).map(r=>r.id).join(),b.maybe?.length?askNote(b,b.maybe[0],new Map()):''];
  };
  const clash='文件名和书里写的不一样，看清是不是同一本';
  assert.deepEqual(go('[Ann][海岛]卷03','海岛 - 卷05',['海岛 - 卷03']),['','0',clash]);
  assert.deepEqual(go('[Ann][海岛]卷03','海岛 - 卷05',['海岛 - 卷07']),['','',''],'两个卷号都对不上');
  assert.deepEqual(go('[Ann][海岛]卷02','海岛 完全版 - 卷02',['海岛完全版 - 卷02']),['','0',clash]);
  assert.deepEqual(go('[Ann][海岛(完全版)]卷02','海岛 爱藏版 - 卷02',['海岛完全版 - 卷02']),['','0',clash]);
  assert.deepEqual(go('海岛 卷02','海岛',['海岛']),['','0','']);
  assert.deepEqual(go('海岛（上）','海岛',['海岛']),['','0','']);
  assert.deepEqual(go('海岛 第二卷','海岛 第二卷',['海岛 第二卷'])[0],'0');
  assert.deepEqual(go('01 潮汐笔记 - 小舟','潮汐笔记',['潮汐笔记'])[0],'0','开头的序号不是卷号');
});
test('文件名和书里写的书名完全不沾边时，正式出版的书也只问；外文、拼音文件名和作者写在前面的照合',()=>{
  const go=name=>{const f=file('a',name+'.epub');return buildShelf({drive:[f],weread:[read('7','潮汐笔记','小舟')],meta:{[f.id]:{title:'潮汐笔记',author:'小舟'}}}).find(b=>b.id===f.id);};
  assert.deepEqual([go('海岛来信-小舟').read,go('海岛来信-小舟').maybe[0].id],[undefined,'7']);
  for(const name of ['chaoxi','Tide Notes - 小舟','小舟 - 潮汐笔记','[小舟]潮汐笔记'])assert.equal(go(name).read?.id,'7',name);
});
test('文件名写的是另一本、书里却和某条记录一样：两个文件都问，不让另一个悄悄占去；核对过的、本人选过的不受影响',()=>{
  const good=file('a','潮汐笔记 - 小舟.txt'),odd=file('b','北方来信.epub'),meta={[odd.id]:{title:'潮汐笔记',author:'小舟'}};
  const go=(id,{links={},checked=new Map(),seen=meta}={})=>{
    const shelf=buildShelf({drive:[good,odd],weread:[read(id,'潮汐笔记','小舟')],meta:seen,links,checked});
    return [good,odd].map(f=>{const b=shelf.find(x=>x.id===f.id);return b.read?'并':b.maybe.length?'问':'分';}).join('');
  };
  assert.equal(go('7',{seen:{}}),'并分','没打开过，还不知道书里写的是什么');
  assert.equal(go('7'),'问问');
  assert.equal(go('7',{links:{[odd.id]:''}}),'并分');
  assert.equal(go('7',{links:{[odd.id]:'7'}}),'分并');
  assert.equal(go('7',{checked:verdicts(table({[odd.id]:{skip:'7'}}))}),'并分');
  assert.equal(go('CB_7'),'问问');
  assert.equal(go('CB_7',{checked:verdicts(table({[good.id]:{read:'CB_7'}}))}),'并分');
});
test('版次说明：微信读书可能漏写时提醒一句，看着是另一版的注明；另一版的排在后面',()=>{
  const shelf=buildShelf({drive:comics,weread:uploads,meta:opened}),by=key=>shelf.find(b=>b.id===idOf[key]);
  const note=(key,map)=>askNote(by(key),by(key).maybe[0],map);
  assert.equal(note('单03',new Map()),'微信读书里可能漏写了版本，看清是不是同一版');
  assert.equal(note('单03',proof),'封面看着是另一版');
  assert.equal(note('完01',new Map()),'');
  const f=file('a','潮汐笔记.epub'),two=[read('CB_1','潮汐笔记','小舟'),read('CB_2','潮汐笔记','小舟')];
  const [b]=buildShelf({drive:[f],weread:two,checked:verdicts(table({[f.id]:{skip:'CB_1'}}))});
  assert.deepEqual(b.maybe.map(r=>r.id),['CB_2']);
  assert.equal(askNote(b,two[1],new Map()),'','不分卷、没写版本的普通书不啰嗦');
});
test('文件名写了完全版、书里漏写时，书架和短书名都看得出来，不和单行本重名',()=>{
  const drive=[comics[0],comics.find(c=>c.key==='单03')];
  const [full,one]=buildShelf({drive,meta:opened});
  assert.deepEqual([full.title,full.short,one.title],['海岛 - 卷01（完全版）','海岛 - 卷01（完全版）','海岛 - 卷03']);
  const both=buildShelf({drive:comics,meta:opened});
  assert.equal(new Set(both.map(b=>b.title)).size,comics.length);
  assert.deepEqual(both.filter(b=>[idOf.完01,idOf.单01].includes(b.id)).map(b=>b.title),['海岛 - 卷01（完全版）','海岛 - 卷01'],'两版的 01 都打开过，仍分得清');
  assert.ok(both.filter(b=>comics.find(c=>c.id===b.id).key[0]==='完').every(b=>/完全版/.test(b.title)&&/完全版/.test(b.short)));
  const local=[{id:'local-x',name:'[Ann][海岛(文库版)]卷02.epub',title:'海岛 - 卷02',author:'小舟',format:'epub'}];
  assert.equal(buildShelf({local})[0].title,'海岛 - 卷02（文库版）');
  assert.equal(shortTitle('海岛 卷02（完全版全彩收藏，豆瓣评分9.9）'),'海岛 卷02（完全版）');
  assert.equal(shortTitle('海岛 卷02：完全版读者盛赞的赶海故事，附赠手绘地图'),'海岛 卷02（完全版）');
  assert.equal(shortTitle('海岛 卷02（完全版）'),'海岛 卷02（完全版）');
});
test('文件名里横线后面是卷号或版本时不当成作者',()=>{
  for(const [name,title,author] of [['海岛 - 卷03.epub','海岛 - 卷03',''],['海岛 01 - 完全版.epub','海岛 01 - 完全版',''],['《海岛》完全版 01.epub','海岛 完全版 01',''],
    ['海岛 01 (完全版) (旧书摊).epub','海岛 01（完全版）',''],['海岛 - 卷03 - 小舟.epub','海岛 - 卷03','小舟']])assert.deepEqual(parseName(name),{title,author},name);
});
test('核对表：格式不对的一条不作数，来路不明的整张不作数',()=>{
  const id='local-'+'a'.repeat(64),book=n=>'local-'+String(n).repeat(64);
  assert.deepEqual([...verdicts(table({[id]:{read:'CB_1'},[book(1)]:{skip:22},[book(2)]:{read:'a b'},[book(3)]:{read:{}},[book(4)]:null,[book(5)]:'x','别的':{read:'CB_1'},
    [book(6)]:{skip:'CB_2',only:'cover'},[book(7)]:{skip:'CB_2',only:true},[book(8)]:{read:'CB_3',skip:'CB_3'}}))],
    [[id,{read:'CB_1'}],[book(1),{skip:'22'}],[book(7),{skip:'CB_2'}],[book(8),{skip:'CB_3'}]]);
  const books={[id]:{read:'CB_1'}};
  for(const bad of [null,undefined,'x',[],{books},{kind:'haoduoyu-reading-covers',books},{kind:'haoduoyu-reading-covers',version:2,books},{kind:'别的',version:1,books},{kind:'haoduoyu-reading-covers',version:1,books:[{read:'CB_1'}]}])
    assert.equal(verdicts(readTable(bad)).size,0,JSON.stringify(bad));
  assert.equal(verdicts(undefined).size,0);
});
test('核对结果后到时只重新归一次，不重比；一本书变了只重比那一本',()=>{
  let reads=0;
  const watched=uploads.map(r=>new Proxy(r,{get(target,key){if(key==='author')reads++;return target[key];}}));
  buildShelf({drive:comics,weread:watched,meta:opened});
  const first=reads;
  reads=0;
  const shelf=buildShelf({drive:comics,weread:watched,meta:opened,checked:proof});
  assert.equal(shelf.filter(b=>b.read&&!b.bodyless).length,5);
  assert.ok(first>20&&reads<=uploads.length*2,'比过 '+first+'，后来又看了 '+reads);
  reads=0;
  buildShelf({drive:comics,weread:watched,meta:{...opened,[idOf.完04]:{title:'海岛 卷4',author:'小舟'}},checked:proof});
  assert.ok(reads<first/2,'只重比改了的那本 '+reads);
});
