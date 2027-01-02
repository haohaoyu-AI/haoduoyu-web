import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UNDATED_KEY,
  UNTAGGED_KEY,
  computeDateFacets,
  computeDiaryMonths,
  computeSourceFacets,
  computeTagFacets,
  dayHeading,
  filterLibraryItems,
  findQuerySnippet,
  mergeLongRecordings,
  normalizeHistoryItem,
  periodLabel,
} from '../web/recording-library-model.mjs';

test('历史录音按原录制日期融入长录音，保留原标题与原件字段，去重且无日期兜底', () => {
  const live = [
    { id: 'r1', mode: 'long', title: '站内长录音', date: '2026-12-30', started_at: Date.parse('2026-12-30T08:00:00Z'), duration_ms: 120000, source: 'web' },
    { id: 'r2', mode: 'long', title: '关联过的', date: '2026-11-10', play: 'p-dup', duration_ms: 60000, source: 'web' },
  ];
  const history = [
    { title: '历史古诗', original_title: '20240616_raw.m4a', date: '2024-06-16', duration_ms: 3264000, play: 'p-1', extension: '.m4a', status: 'done' },
    { title: '重复项', date: '2026-11-10', play: 'p-dup', duration_ms: 60000 },
    { title: '无日期历史', date: null, raw_date_hint: '线索待核', duration_ms: 45000, play: 'p-undated', status: 'decode_anomaly' },
  ];
  const merged = mergeLongRecordings(live, history);
  assert.equal(merged.length, 4);
  assert.deepEqual(merged.map(x => x.id), ['r1', 'r2', 'history:p-1', 'history:p-undated']);
  const h1 = merged.find(x => x.id === 'history:p-1');
  assert.equal(h1.isHistory, true);
  assert.equal(h1.original_title, '20240616_raw.m4a');
  assert.equal(h1.extension, '.m4a');
  const hUndated = merged.find(x => x.id === 'history:p-undated');
  assert.equal(hUndated.date, '');
  assert.equal(hUndated.status, 'decode_anomaly');
});

test('跨来源统一检索、年份/非空月、无日期兜底、多标签与未标注筛选', () => {
  const items = mergeLongRecordings(
    [
      { id: 'a', mode: 'long', title: '如何把一本书读深', date: '2026-12-31', source: 'web', summary: '把读过的内容讲给别人听' },
      { id: 'b', mode: 'long', title: '苏东坡与他的朋友们', date: '2026-09-12', source: 'dedao', transcript: '从书信读苏东坡' },
      { id: 'c', mode: 'long', title: '年末复盘', date: '2026-12-03', source: 'web', imported: true },
    ],
    [
      { title: '古诗里的江南', original_title: 'jiangnan_2024', date: '2024-06-16', play: 'p-jn', duration_ms: 1000 },
      { title: '待定日期录音', date: null, play: 'p-none', duration_ms: 1000 },
    ],
  );
  const tagMap = new Map([
    ['a', ['读书', '复盘']],
    ['b', ['读书', '课程']],
    ['c', ['复盘']],
  ]);
  const labelsFn = id => tagMap.get(id) || [];

  // 年份与非空月
  const dateFacets = computeDateFacets(items);
  assert.deepEqual(dateFacets.years, [{ year: '2026', count: 3 }, { year: '2024', count: 1 }]);
  assert.deepEqual(dateFacets.monthsByYear('2026'), [
    { month: '2026-12', label: '12月', count: 2 },
    { month: '2026-09', label: '9月', count: 1 },
  ]);
  assert.equal(dateFacets.undated, 1);

  // 无日期兜底筛选
  const undated = filterLibraryItems(items, { mode: 'long', date: UNDATED_KEY, labelsFn });
  assert.deepEqual(undated.map(x => x.id), ['history:p-none']);

  // 多标签交集筛选
  const multi = filterLibraryItems(items, { mode: 'long', selectedTags: ['读书', '复盘'], labelsFn });
  assert.deepEqual(multi.map(x => x.id), ['a']);

  // 未标注筛选
  const untagged = filterLibraryItems(items, { mode: 'long', selectedTags: [UNTAGGED_KEY], labelsFn });
  assert.deepEqual(untagged.map(x => x.id), ['history:p-jn', 'history:p-none']);

  // 标签统计
  const tagFacets = computeTagFacets(items, ['读书', '课程', '复盘'], labelsFn);
  assert.equal(tagFacets.untagged, 2);
  assert.equal(tagFacets.tags.find(t => t.name === '读书').count, 2);

  // 跨来源搜原标题与可用正文
  const byOrig = filterLibraryItems(items, { mode: 'long', query: 'jiangnan', labelsFn });
  assert.deepEqual(byOrig.map(x => x.id), ['history:p-jn']);
  const byText = filterLibraryItems(items, { mode: 'long', query: '书信', labelsFn });
  assert.deepEqual(byText.map(x => x.id), ['b']);
  assert.match(findQuerySnippet(byText[0], '书信'), /书信/);

  // 来源列表：历史仅作为内部来源融入原始来源，不增加名为「历史」的筛选项
  const sources = computeSourceFacets(items);
  assert.deepEqual(sources.map(s => s.code), ['haoduoyu', 'dedao', 'import']);
});

test('日记录音最近30天、按月日及同日多段', () => {
  const diary = [
    { id: 'd1', mode: 'diary', title: '写给明年的自己', date: '2026-12-31', time: '21:46' },
    { id: 'd2', mode: 'diary', title: '年末散步', date: '2026-12-31', time: '17:12' },
    { id: 'd3', mode: 'diary', title: '更早的日记', date: '2026-11-20', time: '09:00' },
  ];
  const recent = filterLibraryItems(diary, { mode: 'diary', recent30: true, todayIso: '2027-01-01' });
  assert.deepEqual(recent.map(x => x.id), ['d1', 'd2']);
  const all = filterLibraryItems(diary, { mode: 'diary', recent30: false, todayIso: '2027-01-01' });
  assert.equal(all.length, 3);
  const byDay = filterLibraryItems(diary, { mode: 'diary', date: '2026-12-31', todayIso: '2027-01-01' });
  assert.equal(byDay.length, 2);
  assert.deepEqual(computeDiaryMonths(diary), ['2026-12', '2026-11']);
  assert.equal(dayHeading('2027-01-01', '2027-01-01'), '今天 · 1月1日');
  assert.equal(dayHeading('2026-12-31', '2027-01-01'), '昨天 · 12月31日');
  assert.equal(periodLabel('2026-12'), '2026年12月');
});
