import test from 'node:test';
import assert from 'node:assert/strict';
import {planDeskBooks} from '../ui/desk.mjs';

const mk=(id,title,progress=0,manual='')=>({id,title,short:title,author:'作者',manual,now:{progress,at:progress?100:0}});

test('planDeskBooks: 突出在读、折叠已读、按保存队列排序接下来读',()=>{
  const shelf=[
    mk('b1','正在读的书',54),
    mk('b2','已读完甲',100),
    mk('b3','待读甲',0),
    mk('b4','待读乙',0),
    mk('b5','已读完乙',100)
  ];
  const {active,finished,queue}=planDeskBooks(shelf,shelf[0],{},['b4','b3']);
  assert.equal(active.id,'b1');
  assert.deepEqual(finished.map(b=>b.id),['b2','b5']);
  assert.deepEqual(queue.map(b=>b.id),['b4','b3']);
});
