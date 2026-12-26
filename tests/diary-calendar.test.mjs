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

test('月历只留七列，周小结独立列出跨月内容，按时间倒序且转义文字',()=>{
  assert.deepEqual(calendarWeeks('2025-01'),{from:'2024-12-30',to:'2025-01-31',offset:2,length:31});
  const summaries=[{week:'2024-12-30',preview:'<新年>'},{week:'2025-01-27',preview:'月底'}];
  const grid=(month,weeks=true)=>calendarGrid([],month,false,'2026-12-26',null,{summaries,weeks});
  const month=grid('2025-01',false);
  assert.match(month,/class="dj-days"/);
  assert.doesNotMatch(month,/dj-week-read|dj-week-empty|data-week=|周小结<\/span>/);
  assert.match(month,/data-value="weeks" aria-pressed="false">周小结/);
  const january=grid('2025-01');
  assert.match(january,/data-value="weeks" aria-pressed="true"/);
  assert.doesNotMatch(january,/dj-days|dj-stats|<新年>/);
  assert.match(january,/&lt;新年&gt;/);
  assert.match(january,/12月30日 – 1月5日/);
  assert.deepEqual([...january.matchAll(/data-week="([^"]+)"/g)].map(x=>x[1]),['2025-01-27','2024-12-30']);
  assert.match(grid('2025-02'),/data-week="2025-01-27"/);
  assert.equal(calendarWeeks('2021-02').length,28);
  assert.equal(calendarWeeks('2025-03').offset,5);
});

test('加载中、未读取、失败、空月、未来的周小结分别提示',()=>{
  const grid=(weekStatus,month='2025-09')=>calendarGrid([],month,false,'2025-09-02',null,{weeks:true,weekStatus});
  assert.match(grid('未读到'),/没读到/);
  assert.match(grid('读取中'),/正在读取/);
  assert.match(grid('未读取'),/连上网站/);
  assert.match(grid('暂无'),/还没有周小结/);
  assert.match(grid('未读取','2025-10'),/还没到/);
  assert.doesNotMatch(grid('未读到'),/还没有周小结|data-dj="weekly"/);
});
