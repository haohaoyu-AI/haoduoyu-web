import assert from 'node:assert/strict';
import test from 'node:test';
import {calendarGrid,calendarWeeks} from '../web/diary-calendar.mjs';

test('打开详情后没有另存的分数就沿用归档分数，有单独评分时优先使用',()=>{
  const rows=[{date:'2025-09-30',score:8},{date:'2025-09-29',score:4},{date:'2025-09-28'}];
  const grid=calendarGrid(rows,'2025-09',false,'2026-12-26',null,{scoreFor:date=>date==='2025-09-29'?10:null});
  assert.match(grid,/data-value="2025-09-30"[^>]*data-points="8"/);
  assert.match(grid,/data-value="2025-09-29"[^>]*data-points="10"/);
  assert.doesNotMatch(grid,/data-value="2025-09-28"[^>]*data-points=/);
  assert.match(grid,/9\.00/);
  assert.doesNotMatch(grid,/最近评分/);
});

test('月历保留半分，并按分数着色',()=>{
  const rows=[{date:'2025-09-07',score:6.5},{date:'2025-09-09',score:7.5}];
  const grid=calendarGrid(rows,'2025-09',false,'2026-12-26');
  assert.match(grid,/data-points="6.5"/);
  assert.match(grid,/data-points="7.5"/);
  assert.match(grid,/7\.00/);
  assert.doesNotMatch(grid,/最近评分/);
});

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

test('周日格里的书签不占额外一列，跨月共用同一个周一，只标已写周，转义提示文字',()=>{
  assert.deepEqual(calendarWeeks('2025-01'),{from:'2024-12-30',to:'2025-01-31',offset:2,length:31});
  const summaries=[{week:'2024-12-30',markdown:'<新年>',preview:'<新年>'},{week:'2025-01-27',markdown:'月底',preview:'月底'}];
  const grid=month=>calendarGrid([],month,false,'2026-12-26',null,{summaries});
  const january=grid('2025-01');
  assert.doesNotMatch(january,/dj-week-empty|dj-week-heading|<新年>|data-value="weeks"/);
  assert.match(january,/&lt;新年&gt;/);
  assert.match(january,/2024-12-30 至 2025-01-05 周小结/);
  assert.match(january,/data-value="2025-01-05"[^]*?<\/button><button type="button" class="dj-week-tag"/);
  assert.deepEqual([...january.matchAll(/data-week="([^"]+)"/g)].map(x=>x[1]),['2024-12-30','2025-01-27']);
  assert.match(grid('2025-02'),/data-week="2025-01-27"/);
  assert.equal(calendarWeeks('2021-02').length,28);
  assert.equal(calendarWeeks('2025-03').offset,5);
  assert.equal(grid('2025-03').match(/data-value="2025-03-../g).length,31);
});

test('未读到时单独提示，空周和未来不加小结标签',()=>{
  const grid=calendarGrid([],'2025-09',false,'2025-09-02',null,{weekStatus:'未读到',summaries:[{week:'2025-09-01',markdown:'  '},{week:'2025-09-08',markdown:'未来'}]});
  assert.match(grid,/未读到/);
  assert.doesNotMatch(grid,/data-dj="weekly"|暂无/);
});

test('年度总结书签只在有权限的全年视图出现，空年可写，月小结仍各归各月',()=>{
  const today='2025-03-17',monthlies=new Map([['2024-12',{month:'2024-12',markdown:'月稿',preview:'月末'}]]);
  const show=(month,mode,canOpenYear=true)=>calendarGrid([],month,mode,today,null,{monthlies,canOpenYear});
  const historical=show('2024-12',true);
  assert.equal(historical.match(/data-dj="yearly"/g).length,1);
  assert.match(historical,/class="dj-year-tag" data-dj="yearly" data-year="2024"\s+aria-label="2024年 年度总结" aria-haspopup="dialog"/);
  assert.match(historical,/data-dj="monthly" data-month="2024-12"/);
  assert.match(show('2025-03',true),/data-dj="yearly" data-year="2025"/);
  assert.match(show('2021-07',true),/data-dj="yearly" data-year="2021"/);
  for (const html of [show('2026-01',true),show('2024-12',false),show('2025-03','decade'),show('2025-03',true,false)])
    assert.doesNotMatch(html,/data-dj="yearly"/);
});
