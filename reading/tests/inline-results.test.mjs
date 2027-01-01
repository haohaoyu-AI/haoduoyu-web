import test from 'node:test';
import assert from 'node:assert/strict';
import {numbered,decodeRow,rowKeys,cacheRows} from '../ui/inline-results.mjs';

test('缺行保留原编号，错号、乱序、重复、合行不猜',()=>{
  assert.deepEqual([...numbered('【1】甲\n【3】丙',3)],[[0,'甲'],[2,'丙']]);
  for(const text of ['【1】甲\n【1】乙','【3】丙\n【2】乙','【4】丁','【0】甲','【1】甲【2】乙','【01】甲','甲'])
    assert.equal(numbered(text,3).size,0);
});
test('智能略是成功，必译略和非段尾讲解才需补发',()=>{
  assert.equal(decodeRow('略',false,{mode:'智能'}),null);
  assert.equal(decodeRow('略',true,{}),undefined);
  assert.equal(decodeRow('略',false,{chosen:['逐句翻译']}),undefined);
  assert.equal(decodeRow('解 背景',false,{chosen:['段落讲解']},false),undefined);
  assert.equal(decodeRow('略',false,{chosen:['知识拓展']}),null);
});
test('账号、章节、模型、偏好、上下文与原文均参与隔离，缺权限无键',async()=>{
  const key=(scope={},model='a',prefs={},before='前',textContent='正文')=>rowKeys(
    {scope:'one',bookId:'book',chapter:0,...scope},model,{},prefs,
    [{parentElement:{},previousElementSibling:{textContent:before},textContent}]);
  const groups=await Promise.all([key(),key({scope:'two'}),key({chapter:1}),key({bookId:'other'}),
    key({},'b'),key({},'a',{mode:'智能'}),key({},'a',{},'旧'),key({},'a',{},'前','改')]);
  assert.equal(new Set(groups.flat()).size,groups.length);
  assert.deepEqual(await key({scope:null}),[]);
});
test('最多缓存256项，存储被禁用仍可运行',()=>{
  let saved;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>saved,setItem:(_,v)=>saved=v}});
  try{
    cacheRows(Array.from({length:300},(_,i)=>[String(i),'译文']));
    assert.equal(cacheRows().size,256);
    assert.equal(cacheRows().has('0'),false);
    assert.equal(cacheRows([],Date.now()+8*86400000).size,0);
    globalThis.localStorage.getItem=()=>{throw Error();};
    assert.equal(cacheRows().size,0);
  }finally{delete globalThis.localStorage;}
});
