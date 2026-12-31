import assert from 'node:assert/strict';
import test from 'node:test';
import {diaryShell} from '../web/pages/diary.mjs';
import {calendarGrid} from '../web/diary-calendar.mjs';
import {collectScoreDays, pickDayScore, buildScoreStats, monthScoreStats, yearScoreGroups,
  monthCompareRows, scoreDistribution, recentScoreDays, latestScoreMonth, avgText} from '../web/diary-score-stats.mjs';
import {scoreStatsView} from '../web/diary-score-view.mjs';

const day = (date, score, title = '') => ({date, score, title, id: date});

test('半分不被网站整数分盖掉，无分日不按 0 分计入平均', () => {
  assert.equal(pickDayScore(7.5, 8), 7.5);
  assert.equal(pickDayScore(6, 8), 8);
  assert.equal(pickDayScore(6.5, null), 6.5);
  const days = collectScoreDays([
    {id: 'a', date: '2025-09-07', title: '小黑来家', score: 6.5},
    {id: 'b', date: '2025-09-08', title: '空白', score: null},
    {id: 'c', date: '2025-09-09', title: '踩坑川妹', score: 7}
  ], [{date: '2025-09-09', score: 8}, {date: '2025-09-10', score: 6}]);
  assert.deepEqual(days.map(item => [item.date, item.score]), [
    ['2025-09-07', 6.5], ['2025-09-09', 8], ['2025-09-10', 6]
  ]);
  assert.equal(avgText(monthScoreStats(days, '2025-09').average), '6.83');
});

test('同一天多篇只取一次分，目录按新到旧取先出现的那篇', () => {
  const days = collectScoreDays([
    {id: '2', date: '2024-03-06', title: '面试', score: 7},
    {id: '1', date: '2024-03-06', title: '周处', score: 6}
  ], []);
  assert.deepEqual(days, [{date: '2024-03-06', score: 7, title: '面试', id: '2'}]);
});

test('月统计给出平均、有分天数和最高分日期；打开时落到最近有分月', () => {
  const days = [day('2026-11-30', 7), day('2026-12-01', 8), day('2026-12-03', 8), day('2026-12-13', 5)];
  const month = monthScoreStats(days, '2026-12');
  assert.equal(month.days, 3);
  assert.equal(avgText(month.average), '7.00');
  assert.equal(month.high.score, 8);
  assert.equal(month.high.date, '2026-12-03');
  assert.equal(latestScoreMonth(days, '2026-12-31'), '2026-12');
});

test('年平均按天数加权，较上月对比跳过没有分数的月份', () => {
  const days = [day('2026-01-01', 6), day('2026-01-02', 8), day('2026-03-01', 5),
    day('2025-12-01', 10), day('2025-12-02', 10), day('2025-12-03', 10)];
  const years = yearScoreGroups(days);
  assert.equal(years[0].year, '2026');
  assert.equal(avgText(years[0].average), '6.33');
  const march = monthCompareRows(days).find(row => row.month === '2026-03');
  assert.equal(march.prevMonth, '2026-01');
  assert.equal(march.delta, -2);
  assert.equal(monthCompareRows(days)[0].delta, null);
});

test('分布只列出出现过的分值，含半分；最近走势取最后 30 个有分日', () => {
  const days = [day('2025-08-05', 7.5), day('2025-09-07', 6.5), day('2025-09-08', 6), day('2025-09-09', 6)];
  assert.deepEqual(scoreDistribution(days), [
    {score: 6, days: 2}, {score: 6.5, days: 1}, {score: 7.5, days: 1}
  ]);
  const many = Array.from({length: 35}, (_, i) => day('2026-01-' + String(i + 1).padStart(2, '0'), 6));
  assert.equal(recentScoreDays(many).length, 30);
  assert.equal(recentScoreDays(many)[0].date, '2026-01-06');
});

test('统计页只读，顶部没有最近评分大卡片，默认展示当前月概览', () => {
  const days = [day('2026-12-28', 8, '签合同了'), day('2026-12-30', 7, 'Claude被封')];
  const stats = buildScoreStats(days, '2026-12-31');
  const html = scoreStatsView({days, month: '2026-12', today: '2026-12-31', selected: '2026-12-30', stats});
  assert.match(html, /本月平均/);
  assert.match(html, /有分天数/);
  assert.match(html, /回到最近/);
  assert.match(html, /7 分/);
  assert.match(html, /Claude被封/);
  assert.match(html, /打开这天的日记/);
  assert.doesNotMatch(html, /最近评分/);
  assert.doesNotMatch(html, /data-dj="score"/);
  assert.doesNotMatch(html, /type="range"/);
  assert.equal(stats.latestMonth, '2026-12');
  assert.equal(avgText(stats.average), '7.50');
});

test('截至参照口径：只除以有分天数，分布含 6.5 与 7.5', () => {
  const sample = [
    ...Array.from({length: 6}, (_, i) => day('2024-01-' + String(i + 1).padStart(2, '0'), 4)),
    ...Array.from({length: 2}, (_, i) => day('2025-09-0' + (7 + i * 2), 6.5)),
    ...Array.from({length: 6}, (_, i) => day('2025-08-' + String(5 + i).padStart(2, '0'), 7.5)),
    day('2024-03-01', 9), day('2024-03-02', 9)
  ];
  const stats = buildScoreStats(sample, '2026-12-28');
  assert.equal(stats.days, 16);
  assert.equal(stats.distribution.find(row => row.score === 6.5).days, 2);
  assert.equal(stats.distribution.find(row => row.score === 7.5).days, 6);
  assert.equal(stats.distribution.some(row => row.score === 5), false);
});

test('日记只有一个日历与统计入口，保留年月选择和搜索',()=>{
  const shell=diaryShell();
  assert.equal(shell.match(/data-dj="calendar"/g)?.length,1);
  assert.match(shell,/打开日历与打分统计/);
  assert.match(shell,/data-dj="pick"/);
  assert.match(shell,/data-dj="find"/);
  assert.doesNotMatch(shell,/data-dj="scores"/);
});

test('月历和统计共用视图切换和半分规则，详情折叠且没有重复月历',()=>{
  const today='2026-02-01', month='2026-01', date='2026-01-18';
  const rows=[{date,score:7.5,title:'合成的月份'}], site=[{date,score:6}];
  const days=collectScoreDays(rows,site);
  const stats=buildScoreStats(days,today);
  const calendar=calendarGrid(rows,month,false,today,'',{scoreFor:key=>key===date?6:undefined});
  const panel=scoreStatsView({days,month,today,stats});
  for(const html of [calendar,panel]) {
    assert.match(html,/7\.50/);
    for(const tab of ['month','year','stats']) assert.equal(html.split('data-value="'+tab+'"').length,2);
    assert.equal(html.match(/aria-modal="true"/g)?.length,1);
    assert.doesNotMatch(html,/style="/);
  }
  assert.match(calendar,/data-value="month" aria-pressed="true"/);
  assert.match(panel,/data-value="stats" aria-pressed="true"/);
  assert.equal(panel.match(/<details class="ds-block">/g)?.length,2);
  assert.doesNotMatch(panel,/ds-cal|dj-days|ds-day/);
  assert.match(panel,/height="75%"/);
  assert.match(panel,/data-value="open:2026-01-18"/);
  const empty=scoreStatsView({days,month:'2026-02',today,stats});
  assert.match(empty,/这个月还没有打分/);
  assert.doesNotMatch(empty,/data-value="(?:bar|open):/);
});

test('最近走势跨年时显示两个年份，能返回按月查看',()=>{
  const today='2026-01-01', days=[day('2025-12-30',8,'甲'),day(today,7,'乙')];
  const html=scoreStatsView({days,month:'2026-01',today,recent:true,stats:buildScoreStats(days,today)});
  assert.match(html,/25\.12\.30 – 26\.01\.01/);
  assert.match(html,/data-value="current"/);
  assert.match(html,/value="2025-12-30">2025-12-30/);
});
