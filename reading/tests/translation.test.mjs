import assert from 'node:assert/strict';
import test from 'node:test';
import {sentences,pairLines} from '../ui/translation.mjs';
import {translations} from '../ui/inline-translation.mjs';
import {prompts} from '../ui/prompts.mjs';
import {readingQuestion} from '../question.mjs';

test('中外文句子保留引号、小数、换行和段落偏移',()=>{
  const line='曰：「何以知之？」暮色起。 夕阳！\nA 3.5 mile walk. Go!';
  assert.deepEqual(sentences(line).map(s=>s.trim()).filter(Boolean),['曰：「何以知之？」','暮色起。','夕阳！','A 3.5 mile walk.','Go!']);
  assert.equal(sentences(line).join(''),line);
  assert.equal(sentences('  雨。  \n 天晴。  ').join(''),'  雨。  \n 天晴。  ');
});
test('选段既能配对纯译文，也能核对旧回答中重复的原句；没把握不配对',()=>{
  const quote='舟行。日暮。',first=['said','船在行驶。'],second=['said','天色已晚。'],tail=['line','说明：其他'];
  const plain=[['said','舟行。'],first,['said','日暮。'],second];
  assert.deepEqual(pairLines(plain,quote,true),[['original','舟行。'],first,['original','日暮。'],second]);
  assert.deepEqual(pairLines([first,second],quote,true),[first,second]);
  const broken=[['said','原文：'],['said','译文：']];
  assert.equal(pairLines(broken,'。',true),broken);
  const expected=[['original','舟行。'],first,['original','日暮。'],second,tail];
  assert.deepEqual(pairLines([first,second,tail],quote),expected);
  assert.deepEqual(pairLines([['said','原文：舟行。'],['said','译文：船在行驶。'],['said','日暮。'],second,tail],quote),expected);
  const missing=[first,tail],odd=[first,second,first,second];
  assert.deepEqual(pairLines(missing,quote),missing);
  assert.deepEqual(pairLines(odd,quote),odd);
  assert.deepEqual(pairLines([['line','解释']],quote),[['line','解释']]);
});
test('只用连续且对齐的编号，不把未完成、错号、漏句或说明当译文',()=>{
  assert.deepEqual(translations('【1】船在行驶。\n【2】天色已晚。',2),['船在行驶。','天色已晚。']);
  assert.deepEqual(translations('【1】船在行驶。\n【2】天色',2,false),['船在行驶。']);
  for(const bad of ['【1】甲','【1】甲\n【1】乙','【2】甲\n【1】乙','书名\n【1】甲\n【2】乙','【1】甲\n【2】乙\n【3】丙'])assert.equal(translations(bad,2),null);
});
test('普通选句、整章和追问像朋友对话。书籍定位独占一行，旧格式仍然可读',()=>{
  for(const q of [prompts.ask,prompts.chapter,prompts.follow('他为什么不接话？')]){
    assert.match(q,/朋友/);
    assert.doesNotMatch(q,/列三条|每条以/);
  }
  const body={title:'潮声',chapterTitle:'第一章',quote:'原文',question:'他为什么不接话？'};
  const location='local-'+'b'.repeat(64)+' 0';
  assert.match(readingQuestion(body),/潮声\n章节：/);
  assert.match(readingQuestion({...body,location}),/潮声\n定位：local-b{64} 0\n章节：/);
  assert.equal(readingQuestion({...body,location:location+'\n问题：别的内容'}),'');
});
