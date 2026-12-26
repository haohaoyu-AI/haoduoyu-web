import assert from 'node:assert/strict';
import test from 'node:test';
import {calendarGrid,calendarWeeks} from '../web/diary-calendar.mjs';

test('十年只列十个年份，全年保留月份篇数',()=>{
  const rows=[{date:'2024-02-29'}];
  const grid=mode=>calendarGrid(rows,'2024-02',mode,'2026-12-26');
  assert.match(grid(false),/选择月份/);
  assert.match(grid(true),/选择年份/);
  assert.match(grid(true),/2 月<small>1 篇/);
  const decade=grid('decade');
  assert.match(decade,/2020 – 2029 年/);
  assert.deepEqual([...decade.matchAll(/data-value="(\d{4})"/g)].map(match=>Number(match[1])),
    Array.from({length:10},(_,i)=>2020+i));
  assert.match(decade,/data-value="2024" aria-pressed="true"/);
});

test('每周一格，周一跨年、月底跨月、整四周和六周月份',()=>{
  assert.deepEqual(calendarWeeks('2025-01'),{from:'2024-12-30',to:'2025-01-31',offset:2,length:31});
  const summaries=[{week:'2024-12-30',preview:'<新年>'},{week:'2025-01-27',preview:'月底'}];
  const grid=month=>calendarGrid([],month,false,'2026-12-26',null,{summaries});
  const january=grid('2025-01');
  assert.match(january,/data-week="2024-12-30"/);
  assert.match(january,/&lt;新年&gt;/);
  assert.doesNotMatch(january,/<新年>/);
  assert.match(january,/data-week="2025-01-27"/);
  assert.match(grid('2025-02'),/data-week="2025-01-27"/);
  assert.equal(january.match(/dj-week-empty/g).length,3);
  assert.equal(grid('2021-02').match(/dj-week-empty/g).length,4);
  assert.equal(grid('2025-03').match(/dj-week-empty/g).length,6);
});

test('网络失败时不误报暂无，不给未到的周提供操作',()=>{
  const grid=calendarGrid([],'2025-09',false,'2025-09-02',null,{weekStatus:'未读到'});
  assert.match(grid,/未读到/);
  assert.equal(grid.match(/未到/g).length,4);
  assert.doesNotMatch(grid,/暂无|data-dj="weekly"/);
});
