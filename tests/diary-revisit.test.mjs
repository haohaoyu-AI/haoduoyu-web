import test from 'node:test';
import assert from 'node:assert/strict';
import {revisitDates, revisitStrip} from '../web/diary-revisit.mjs';

const sample = (...dates) => dates.map((date,id)=>({date,id,title:'测试日记'}));
const dates = (today,...items) => revisitDates(today,sample(...items)).map(item=>[item.label,item.date]);

test('时光回顾在跨年时按上周、上月、往年排列，只列有记录的同一日',()=>{
  assert.deepEqual(dates('2026-01-03','2025-01-03','2026-01-03',null,'2024-01-03','2025-12-03','2025-12-27',
    '2024-01-02','2025-12-27','2027-01-03','2025-01-04'),[
    ['上周','2025-12-27'],['上月','2025-12-03'],['2025','2025-01-03'],['2024','2024-01-03']
  ]);
});
test('大小月、闰日没有对应的日期时跳过，不向附近补位',()=>{
  assert.deepEqual(dates('2024-03-31','2024-02-29','2024-02-31','2024-03-02','2024-03-24'),[['上周','2024-03-24']]);
  assert.deepEqual(dates('2024-02-29','2024-01-29','2023-02-28','2023-02-29','2020-02-29'),[['上月','2024-01-29'],['2020','2020-02-29']]);
  assert.deepEqual(dates('2023-02-29','2020-02-29'),[]);
  assert.equal(revisitStrip([],null), '');
});
test('同一天主篇优先，只展开一段内容，入口带原日期，不向页面插入原始标记',()=>{
  const data = sample('2026-12-20','2026-12-20','2026-11-27','2025-12-27');
  data[0].title='补记 测试';
  const days = revisitDates('2026-12-27',data);
  assert.equal(days.length,3);
  assert.equal(days[0].row.id,1);
  const folded = revisitStrip(days,null);
  assert.match(folded,/aria-expanded="false"/);
  assert.doesNotMatch(folded,/data-date|测试日记/);
  const html = revisitStrip(days,'2026-11-27',{title:'<b>测试</b>',preview:'<span>内容</span>'});
  assert.match(html,/data-dj="day" data-date="2026-11-27"/);
  assert.match(html,/&lt;b&gt;测试/);
  assert.match(html,/&lt;span&gt;内容/);
  assert.equal((html.match(/aria-pressed="true"/g)||[]).length,1);
  assert.equal((html.match(/data-dj="day"/g)||[]).length,1);
});
