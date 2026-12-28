import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contextOf,gather,nearby,lastPart,mentions,pickOld,readSoFar,sentenceEnd,sentenceStart} from '../ui/known.mjs';

const book=[
  {title:'第一章',paragraphs:['阿海把船拴好。','老周说，潮要来了。阿海点点头。']},
  {title:'第二章',paragraphs:['灯塔亮了。','守塔的是老周的弟弟。','阿海后来才知道，凶手就是他。']},
  {title:'第三章',paragraphs:['结局在这里。']}
];
const size=read=>read.map(c=>[c.chapter,c.lines.length]);
test('只算真正停留过的段落，且不超过现在停的地方',()=>{
  assert.deepEqual(readSoFar(book,'',{chapter:2,paragraph:0}),[],'没有记录就是没有，不按位置去猜');
  assert.deepEqual(readSoFar(book,'0:0-1',null),[]);
  assert.deepEqual(size(readSoFar(book,'0:0-1;1:0-1',{chapter:1,paragraph:2})),[[0,2],[1,2]]);
  // 往后看过又翻回来：停在哪就到哪，后面看过的也不带。
  assert.deepEqual(size(readSoFar(book,'0:0-1;1:0-2;2:0',{chapter:1,paragraph:0})),[[0,2],[1,1]]);
  assert.deepEqual(readSoFar(book,'1:0-2',{chapter:0,paragraph:1}),[]);
  // 跳过去的那一章不算，段落编号仍是原章里的。
  const skipped=readSoFar(book,'0:1;2:0',{chapter:2,paragraph:0});
  assert.deepEqual(skipped.map(c=>[c.chapter,c.at]),[[0,[1]],[2,[0]]]);
  assert.deepEqual(readSoFar(book,'0:0-900;77:1',{chapter:80,paragraph:0}).map(c=>c.at),[[0,1]],'记录比书长也不出错');
});
test('前面短、后面长的一章，也只到停留过的那段',()=>{
  const uneven=[{title:'夜',paragraphs:[...Array(70).fill('「嗯。」'),'凶手就是管家。'+'雨'.repeat(4000),'尾声。']}];
  const text=JSON.stringify(readSoFar(uneven,'0:0-66',{chapter:0,paragraph:66}));
  assert.ok(!text.includes('凶手'));
  assert.equal(readSoFar(uneven,'0:0-66',{chapter:0,paragraph:66})[0].lines.length,67);
});
test('正选着字的那段只取到这句话为止',()=>{
  const read=readSoFar(book,'0:0-1',{chapter:1,paragraph:2,end:7});
  assert.deepEqual(read.at(-1).lines,['阿海后来才知道']);
  assert.ok(!JSON.stringify(read).includes('凶手'));
});
test('选中一句：没读完的段落只带到这句为止，读完的才带整段',()=>{
  const lines=['阿满推门进来。他看见桌上的信，愣住了。信是他自己写的。','第二段在后面。结局在这里。'],never=()=>false,always=()=>true;
  const pick=(quote,paragraph=0)=>({quote,paragraph,start:lines[paragraph].indexOf(quote.split('\n')[0])});
  assert.equal(contextOf(lines,pick('桌上的信'),never,always),'阿满推门进来。他看见桌上的信，愣住了。');
  assert.equal(contextOf(lines,pick('桌上的信'),never,never),'他看见桌上的信，愣住了。','没从头看下来的，前面也不带');
  assert.equal(contextOf(lines,pick('桌上的信'),always,always),lines[0]);
  assert.equal(contextOf(lines,pick('愣住了。'),never,always),'阿满推门进来。他看见桌上的信，愣住了。','选到句末不带后一句');
  assert.equal(contextOf(lines,pick('信是他自己写的。\n第二段'),never,always),lines[0]+'\n第二段在后面。');
  assert.equal(contextOf(lines,{quote:'章名',paragraph:null,start:null},always,always),'');
  assert.equal(sentenceEnd('他说：「走吧。」然后走了。',6),8,'连着收尾的引号');
  assert.equal(sentenceEnd('字'.repeat(900),10),130,'没有标点的长段不会一直带下去');
  assert.equal(sentenceEnd('Mr. Lee left. She stayed.',7),13);
});
test('英文选到句末不带后一句；小数点不算句末',()=>{
  const line='He left. She stayed at 3.14 am. The end.',at=word=>line.indexOf(word)+word.length;
  assert.equal(line.slice(0,sentenceEnd(line,at('left.'))),'He left.');
  assert.equal(line.slice(0,sentenceEnd(line,at('left. '))),'He left. ');
  assert.equal(line.slice(0,sentenceEnd(line,at('3.'))),'He left. She stayed at 3.14 am.');
  const said='“Go.” Then he ran.';
  assert.equal(said.slice(0,sentenceEnd(said,4)),'“Go.”');
  assert.equal(line.slice(sentenceStart(line,at('stayed')-3)),'She stayed at 3.14 am. The end.');
  assert.equal(sentenceStart('他说：「走吧。」然后走了。',9),8);
  assert.equal(contextOf([line],{quote:'She stayed at 3.14 am.',paragraph:0,start:9},()=>false,()=>true),'He left. She stayed at 3.14 am.');
});
test('这段前面跳着没看的，不带；找到的位置仍指着原文',()=>{
  const read=readSoFar(book,'0:0',{chapter:0,paragraph:1,from:9,end:14});
  assert.deepEqual(read[0].lines,['阿海把船拴好。','阿海点点头']);
  assert.deepEqual(mentions(read,'阿海').spots.map(s=>[s.paragraph,s.start]),[[0,0],[1,9]]);
});
test('最后一段按原文顺序、带章名、不超过字数',()=>{
  const read=readSoFar(book,'0:0-1;1:0-1',{chapter:1,paragraph:1}),text=lastPart(read,400);
  assert.ok(!text.includes('……'));
  assert.match(lastPart(readSoFar(book,'1:0,2',{chapter:1,paragraph:2}),400),/灯塔亮了。\n……\n阿海后来/,'中间没看的地方标出来');
  assert.ok(text.indexOf('【第一章】')<text.indexOf('【第二章】'));
  assert.ok(text.endsWith('守塔的是老周的弟弟。'));
  const long=[{title:'长',lines:Array(50).fill('字'.repeat(300))}];
  assert.ok(lastPart(long,1000).length<1100);
  assert.ok(lastPart([{title:'长',lines:['字'.repeat(9000)]}],1000).length<1100);
});
test('名字在哪出现过：给总数、最早和最近几处，能指回原文；英文按整词找',()=>{
  const read=readSoFar(book,'0:1;1:0-2',{chapter:1,paragraph:2}),{count,spots}=mentions(read,'老周');
  assert.equal(count,2);
  assert.deepEqual(spots.map(s=>[s.chapter,s.paragraph,s.start]),[[0,1,0],[1,1,4]]);
  assert.equal(mentions(read,'王五').count,0);assert.equal(mentions(read,'  ').count,0);
  const many=mentions([{chapter:0,title:'一',lines:Array.from({length:20},(_,i)=>i+'阿海')}],'阿海');
  assert.deepEqual([many.count,many.spots.length,many.spots[0].paragraph,many.spots.at(-1).paragraph],[20,8,0,19]);
  const english=[{chapter:0,title:'One',lines:['Annabel left.','ann came back.']}];
  assert.deepEqual(mentions(english,'Ann').spots.map(s=>s.paragraph),[1]);
  assert.ok(mentions([{chapter:0,title:'一',lines:['前'.repeat(500)+'。阿海来了。'+'后'.repeat(500)]}],'阿海').spots[0].text.length<240);
});
test('一天一条不变，换一条不重复，全看过才回头',()=>{
  const lines=Array.from({length:17},(_,i)=>i);
  assert.equal(pickOld(lines,'2026-12-28'),pickOld(lines,'2026-12-28'));
  assert.equal(new Set(lines.map((_,i)=>pickOld(lines,'2026-12-28',i))).size,17);
  assert.equal(pickOld([],'2026-12-28'),null);assert.equal(pickOld([5],'2026-12-28',9),5);
});

test('别处划过的：够像才给，按少见的词排，不拿套话凑数',()=>{
  const lines=['赶海的日子要看月亮，上山的日子要看云。','我们都是这样的人，没有什么可以说的。','月亮升起来的时候，他还在路上。','The patient reader finds the harbour lights.'].map(text=>({text}));
  assert.deepEqual(nearby(lines,'镇上的人都说，赶海要看月亮').map(l=>l.text),[lines[0].text]);
  assert.deepEqual(nearby(lines,'我们这样的人没有什么可以说'),[]);
  assert.deepEqual(nearby(lines,'harbour lights').map(l=>l.text),[lines[3].text]);
  assert.deepEqual(nearby([],'赶海看月亮'),[]);
  assert.equal(nearby([{text:'旧网',thought:'赶海看月亮的日子'}],'赶海要看月亮').length,1,'想法里写过的也算');
});
test('一页总结的材料：按章排好，装不下时想法全留、划线隔着取，并说明取了多少',()=>{
  const items=Array.from({length:400},(_,i)=>({title:'第'+Math.floor(i/40)+'章',text:'划过的一句话'.repeat(8)+i,thought:i%50?'':'想法'+i}));
  const small=gather(items.slice(0,3));
  assert.equal(small.used,3);
  assert.equal(small.text.split('【第0章】').length,2,'同一章只写一次章名');
  assert.match(small.text,/我的想法：想法0/);
  const big=gather(items,9000);
  assert.ok(big.text.length<=9000&&big.used<400&&big.all===400);
  for(let i=0;i<400;i+=50)assert.ok(big.text.includes('想法'+i),'想法 '+i);
  assert.equal(gather([]).text,'');
});
