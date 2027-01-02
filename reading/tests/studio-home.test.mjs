import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBooklists,pickHomeBooks,sortShelfBooks} from '../ui/studio-home.mjs';

const makeBook=(i,extra={})=>({
  id:'b-'+i,
  title:`合成书${String(i).padStart(3,'0')}`,
  short:`合成书${String(i).padStart(3,'0')}`,
  author:`作者${String(i%7)}`,
  cloud:i%2===0,
  local:i%3===0,
  now:{progress:i===0?54:i<=5?i*12:0,at:1000-i},
  ...extra
});

test('pickHomeBooks: 108 本书只选 1 本正在读 + 另 5 本最近阅读，不平铺首页',()=>{
  const shelf=Array.from({length:108},(_,i)=>makeBook(i));
  const {hero,recent}=pickHomeBooks(shelf);
  assert.equal(hero.id,'b-0');
  assert.equal(recent.length,5);
  assert.deepEqual(recent.map(b=>b.id),['b-1','b-2','b-3','b-4','b-5']);
  assert.ok(!recent.some(b=>b.id===hero.id));
});

test('sortShelfBooks: 支持最近阅读、最近添加、阅读进度、按作者、按书名 5 种排序',()=>{
  const books=[
    makeBook(1,{title:'乙书',author:'张三',now:{progress:20,at:300}}),
    makeBook(2,{title:'甲书',author:'李四',now:{progress:85,at:100}}),
    makeBook(3,{title:'丙书',author:'安安',now:{progress:50,at:200}})
  ];
  const added=new Map([['b-1',1],['b-2',3],['b-3',2]]);
  assert.deepEqual(sortShelfBooks(books,'recent',added).map(b=>b.id),['b-1','b-3','b-2']);
  assert.deepEqual(sortShelfBooks(books,'added',added).map(b=>b.id),['b-2','b-3','b-1']);
  assert.deepEqual(sortShelfBooks(books,'progress',added).map(b=>b.id),['b-2','b-3','b-1']);
  assert.deepEqual(sortShelfBooks(books,'author',added).map(b=>b.id),['b-3','b-2','b-1']);
  assert.deepEqual(sortShelfBooks(books,'title',added).map(b=>b.id),['b-3','b-2','b-1']);
});

test('buildBooklists: 保留系列分组与来源分类',()=>{
  const shelf=[
    makeBook(1,{title:'海岛 卷01',cloud:true}),
    makeBook(2,{title:'海岛 卷02',cloud:true}),
    makeBook(3,{title:'散文集',cloud:false,local:true,read:{id:'w1',marks:[{text:'好句'}],thoughts:[]}})
  ];
  const lists=buildBooklists(shelf,()=>null);
  assert.ok(lists.some(l=>l.kind==='系列'&&l.books.length===2));
  assert.ok(lists.some(l=>l.id==='src:cloud'&&l.books.length===2));
  assert.ok(lists.some(l=>l.id==='src:weread'&&l.books.length===1));
  assert.ok(lists.some(l=>l.id==='src:local'&&l.books.length===1));
});
