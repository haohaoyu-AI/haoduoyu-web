import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiedCitations} from '../citations.mjs';

const book={id:'local-test',title:'江畔来信'};
const chapters=[{title:'江畔',paragraphs:['江边停着一条船。']},{title:'灯塔',paragraphs:['潮水退了，','灯亮了。水深 1.25 米。']}];
const check=(quote,chapter='2 章 灯塔')=>verifiedCitations(quote+' [1]\n\n出处\n[1] 《江畔来信》第 '+chapter,book,chapters);
test('编号逐条核对本章连续原文，允许换行、标点与宽度差异',()=>{
  for(const quote of ['潮水退了，灯亮了。','引用：“潮 水退了,\n灯亮了!”','「水深１．２５米」'])
    assert.match(check(quote).sources.get('[1]').href,/&book=local-test$/);
  for(const quote of ['「潮水涨了，灯亮了。」','「江边停着一条船。」','水深125米','见原文','「灯亮了」','「潮水退了」 [1] 「说错了的句子」'])
    assert.equal(check(quote),null,quote);
  assert.equal(check('潮水退了','1 章 江畔'),null);
  assert.equal(check('潮水退了','2 章 江畔'),null);
  assert.equal(verifiedCitations('旧回答 [1]',book,chapters),null);
});
