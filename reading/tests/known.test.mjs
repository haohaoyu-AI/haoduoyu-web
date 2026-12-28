import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lastPart,mentions,pickOld,readSoFar} from '../ui/known.mjs';

const book=[
  {title:'第一章',paragraphs:['阿海把船拴好。','老周说，潮要来了。阿海点点头。']},
  {title:'第二章',paragraphs:['灯塔亮了。','守塔的是老周的弟弟。','阿海后来才知道，凶手就是他。']},
  {title:'第三章',paragraphs:['结局在这里。']}
];
test('只到读过的最远处，读到一半的那段和后面的都不带',()=>{
  assert.deepEqual(readSoFar(book,null),[]);
  assert.deepEqual(readSoFar(book,{chapter:1,offset:0}).map(c=>c.lines.length),[2]);
  const half=readSoFar(book,{chapter:1,offset:.6});
  assert.deepEqual(half.map(c=>c.lines.length),[2,2]);
  assert.ok(!JSON.stringify(half).includes('凶手'));
  assert.deepEqual(readSoFar(book,{chapter:1,offset:1}).map(c=>c.lines.length),[2,3]);
  // 正在看的那段算读过，后一段仍不算。
  assert.deepEqual(readSoFar(book,{chapter:0,offset:.1},{chapter:1,paragraph:1}).map(c=>[c.chapter,c.lines.length]),[[0,2],[1,2]]);
  assert.deepEqual(readSoFar(book,{chapter:9,offset:1}).length,3);
});
test('翻回前面看时，后面读过的章节仍算读过，中间不会漏',()=>{
  const read=readSoFar(book,{chapter:2,offset:1},{chapter:0,paragraph:0});
  assert.deepEqual(read.map(c=>c.lines.length),[2,3,1]);
});
test('最后一段按原文顺序、带章名、不超过字数',()=>{
  const read=readSoFar(book,{chapter:1,offset:.6}),text=lastPart(read,400);
  assert.ok(text.indexOf('【第一章】')<text.indexOf('【第二章】'));
  assert.ok(text.endsWith('守塔的是老周的弟弟。'));
  const long=[{title:'长',lines:Array(50).fill('字'.repeat(300))}];
  assert.ok(lastPart(long,1000).length<1100);
  assert.ok(lastPart([{title:'长',lines:['字'.repeat(9000)]}],1000).length<1100);
});
test('名字在哪出现过：给总数、最早和最近几处，能指回原文；英文按整词找',()=>{
  const read=readSoFar(book,{chapter:1,offset:1}),{count,spots}=mentions(read,'老周');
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
