import test from 'node:test';
import assert from 'node:assert/strict';
import {digits,progress,words} from '../ui/timer.mjs';

const at=1_800_000_000_000,row=(more={})=>({at,session:{status:'running',planned_seconds:1500,focused_seconds:60,...more}});
test('剩多少按过了多久算，不靠一秒一秒数',()=>{
  assert.deepEqual(progress(row(),at),{done:60,left:1440});
  assert.deepEqual(progress(row(),at+600_000),{done:660,left:840});
  // 合上电脑三小时再打开：到点就停在计划的时长，不多记。
  assert.deepEqual(progress(row(),at+3*3600_000),{done:1500,left:0});
  // 停着不走；本机时钟被往回拨，也不会变成负的。
  assert.deepEqual(progress(row({status:'paused'}),at+600_000),{done:60,left:1440});
  assert.deepEqual(progress(row(),at-600_000),{done:60,left:1440});
  // 不限时的没有「还剩」，最多记一天，和网站一样。
  assert.deepEqual(progress(row({planned_seconds:null}),at+60_000),{done:120,left:null});
  assert.equal(progress(row({planned_seconds:null}),at+48*3600_000).done,86400);
});
test('写给人看的时间',()=>{
  assert.deepEqual([0,59,60,1500,3600,5400].map(words),['不到 1 分钟','不到 1 分钟','1 分钟','25 分钟','1 小时','1 小时 30 分']);
  assert.deepEqual([0,.2,59.5,61,1500,3661].map(digits),['00:00','00:01','01:00','01:01','25:00','1:01:01']);
});
