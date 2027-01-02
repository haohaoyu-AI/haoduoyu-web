import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RECENT_DAYS,
  expandRecentDays,
  hasOlderInRecent,
  inRecentWindow,
  monthsBetween,
  recentWindow,
} from '../web/diary-recent.mjs';
import {diaryList, diaryShell, monthLabel, pickerSheet} from '../web/pages/diary.mjs';
import {listMonths} from '../web/diary-monthly.mjs';
import {djPlaceKeep, djPlaceTake} from '../web/diary-place.mjs';

test('最近30天窗口：元旦跨年、跨月、闰年与非闰年边界准确', () => {
  const jan1 = recentWindow('2027-01-01');
  assert.equal(jan1.days, 30);
  assert.equal(jan1.from, '2026-12-03');
  assert.equal(jan1.to, '2027-01-01');
  assert.deepEqual(jan1.months, ['2026-12', '2027-01']);

  const jan2 = recentWindow('2027-01-02');
  assert.equal(jan2.from, '2026-12-04');
  assert.equal(jan2.to, '2027-01-02');
  assert.deepEqual(jan2.months, ['2026-12', '2027-01']);

  // 闰年 2028-03-01 含今天滚动 30 天：2028-02-01 ~ 2028-03-01（含 2028-02-29）
  const leap = recentWindow('2028-03-01');
  assert.equal(leap.from, '2028-02-01');
  assert.equal(leap.to, '2028-03-01');
  assert.deepEqual(leap.months, ['2028-02', '2028-03']);
  assert.equal(inRecentWindow('2028-02-29', leap.from, leap.to), true);
  assert.equal(inRecentWindow('2028-01-31', leap.from, leap.to), false);

  // 非闰年 2027-03-01 含今天滚动 30 天：2027-01-31 ~ 2027-03-01（跨 3 个月）
  const nonLeap = recentWindow('2027-03-01');
  assert.equal(nonLeap.from, '2027-01-31');
  assert.equal(nonLeap.to, '2027-03-01');
  assert.deepEqual(nonLeap.months, ['2027-01', '2027-02', '2027-03']);
});

test('按需向前翻：识别更早记录并在空白档期自动跨过', () => {
  const {from} = recentWindow('2027-01-01'); // 2026-12-03
  assert.equal(hasOlderInRecent(from, {datedRows: [{date: '2026-12-03'}]}), false);
  assert.equal(hasOlderInRecent(from, {datedRows: [{date: '2026-12-02'}]}), true);
  assert.equal(hasOlderInRecent(from, {voiceDays: ['2026-11-28']}), true);
  assert.equal(hasOlderInRecent(from, {heartDays: ['2026-11-20']}), true);
  assert.equal(hasOlderInRecent(from, {monthlyMonths: ['2026-11']}), true);
  assert.equal(hasOlderInRecent(from, {monthlyMonths: ['2026-12']}), false);

  // 常规扩 30 天
  assert.equal(expandRecentDays(RECENT_DAYS, '2027-01-01', ['2026-11-25']), 60);
  // 空白档期：最早更早记录在 2026-09-01，自动扩到包含该天
  const jumped = expandRecentDays(RECENT_DAYS, '2027-01-01', ['2026-09-01']);
  assert.ok(jumped > 60);
  assert.equal(recentWindow('2027-01-01', jumped).from, '2026-09-01');
});

test('渲染与版面：默认最近30天保留原版面、绝不加日记录音页签、预留 D 挂载槽', () => {
  assert.equal(monthLabel('recent'), '最近30天');
  assert.deepEqual(listMonths('recent', '2027-01-01'), []);
  assert.deepEqual(monthsBetween('2026-11-15', '2027-01-02'), ['2026-11', '2026-12', '2027-01']);

  const shell = diaryShell();
  assert.match(shell, /<div class="dj-timepost-slot" data-dj-slot="timepost" data-dj-timepost><\/div>/);
  assert.doesNotMatch(shell, /日记录音/);

  const sheet = pickerSheet({years: ['2027', '2026'], year: '2027', month: '01', hasUndated: false});
  assert.match(sheet, /data-dj="recentmonths"[^>]*>最近30天</);

  // 元旦空当天 + 跨月列表 + 继续查看更早的记录
  const html = diaryList({scoring: null, titling: null}, {
    month: 'recent',
    today: {date: '2027-01-01', meta: {title: '', score: null, canTitle: true, canScore: true}, voice: false, preview: '', line: '今天还没录'},
    items: [
      {monthly: {month: '2026-12'}, date: '2026-12-31', preview: '十二月总结'},
      {date: '2026-12-31', id: '', title: '岁末手记', score: 9, preview: '把今年最后一页写完', voice: true},
      {date: '2026-11-30', id: '', title: '十一月末', score: 8, preview: '十一月最后一天', voice: false},
    ],
    warnings: [],
    pending: false,
    next: 30,
  });
  assert.match(html, /is-today/);
  assert.match(html, /今天还没录/);
  assert.match(html, /<div class="dj-mh">2026年12月<\/div>/);
  assert.match(html, /<div class="dj-mh">2026年11月<\/div>/);
  assert.match(html, /继续查看更早的记录/);
});

test('位置记忆支持 recent 状态保存与恢复', () => {
  const map = new Map();
  globalThis.sessionStorage = {
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  };
  const now = Date.UTC(2027, 0, 1, 8, 0, 0);
  assert.equal(djPlaceKeep('owner-a', {step: 101, mode: 'list', month: 'recent', scroll: 120, limit: 30}, now), true);
  const taken = djPlaceTake('owner-a', 101, now + 1000, {opened: now, reopened: true});
  assert.equal(taken?.month, 'recent');
  assert.equal(taken?.scroll, 120);
  delete globalThis.sessionStorage;
});
