import test from 'node:test';
import assert from 'node:assert/strict';
import {historyHeading,historyMonthRange} from '../web/history-recordings.mjs';

test('历史录音按整月查询，含闰日及跨年边界', () => {
  assert.deepEqual(historyMonthRange(2024,2),['2024-02-01','2024-02-29']);
  assert.deepEqual(historyMonthRange(1900,2),['1900-02-01','1900-02-28']);
  assert.deepEqual(historyMonthRange(2025,12),['2025-12-01','2025-12-31']);
  assert.deepEqual(historyMonthRange(2026,1),['2026-01-01','2026-01-31']);
});

test('只拆 AI 标题末尾的日期，不修改原题、手改标题、下载标题或已有日期', () => {
  const row = {result_status:'ready',original_title:'原始记录',download_title:'原始记录',title:'读书会20240229',date:'2024-02-29'};
  assert.deepEqual(historyHeading(row),{title:'读书会',date:'2024-02-29',source:['原题 · 原始记录']});
  assert.equal(historyHeading({...row,download_title:row.title}).title,row.title);
  assert.equal(historyHeading({...row,result_status:'needs_review'}).title,row.title);
  const changed = historyHeading({...row,date:'2024-03-01'});
  assert.equal(changed.date,'2024-03-01');
  assert.match(changed.source[1],/待核.*2024-02-29/);
});

test('待核、冲突、无日期均不从建议标题推断日期', () => {
  const row = {result_status:'ready',original_title:'原题',download_title:'原题',title:'讨论20241230',date:null};
  assert.equal(historyHeading(row).date,'日期待核');
  assert.equal(historyHeading({...row,group:'clue',clue_dates:['2024-01-01']}).date,'日期待核 · 2024-01-01');
  const conflict = historyHeading({...row,group:'conflict',clue_dates:['2024-01-01','2024-02-01'],raw_date_hint:'两条记录'});
  assert.equal(conflict.date,'日期冲突待核 · 2024-01-01 / 2024-02-01');
  assert.ok(conflict.source.includes('日期线索 · 两条记录'));
});
