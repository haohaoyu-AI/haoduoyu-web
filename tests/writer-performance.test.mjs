import test from 'node:test';
import assert from 'node:assert/strict';
import { writerData } from '../src/review-writers.mjs';
import { writerRow, metrics, selectRows } from '../shared/writer-performance.mjs';
import { extract, retention } from '../scripts/import-review-writers.mjs';
const filters = { start: '2026-11-04', end: '2026-11-04' };
const base = {
  account: 'V字',
  platform: 'toutiao',
  id: 'a',
  platform_article_id: '3',
  draftId: '1',
  title: '终题',
  published_at: '2026-11-03T16:01:00Z',
};
const record = {
  account: 'V字',
  pgc_id: '1',
  writer: 'Antigravity',
  planned_writer: 'Claude',
  title: '原题',
  alternate_titles: ['终题'],
  delivered_at: '2026-11-03T17:01:00Z',
  topic: '社会',
};
test('same account draft receipt survives retitle, across accounts never joins; earliest mature valid sample preserves zero', async () => {
  const store = { all: async () => [{ key: '["V字","toutiao","1"]', response_json: JSON.stringify(record) }] };
  const snapshots = [
    [40, 300],
    [23, 90],
    [24, null],
    [26, 0],
  ].map(([age_hours, reads]) => ({ age_hours, reads, article_id: 'a', impressions: 0, likes: 0 }));
  const { rows } = await writerData(store, 'owner', {
    articles: [base, { ...base, id: 'b', account: 'Z极客' }],
    snapshots,
  });
  assert.equal(rows.length, 2);
  const a = rows.find((r) => r.id === 'a');
  assert.equal(a.takeover, true);
  assert.equal(a.titleChange, '备选');
  assert.equal(a.sample.age_hours, 26);
  assert.equal(rows.find((r) => r.id === 'b').writer, '待补');
  const m = metrics(selectRows(rows, { ...filters, writer: '反重力', topic: '社会' }));
  assert.equal(m.有效.list[0].sample.reads, 0);
  assert.equal(m.平均阅读.value, 0);
  assert.equal(m['估算阅读率%'].value, null);
  assert.equal(m.已发.value, 1);
});
test('delivery cohort, pending and missing, evidence counts, paired denominators and drilldown', () => {
  const risk = { type: '图片疑似AI' };
  const rows = [
    writerRow({ ...base, publish_status: 'pending', first: { reads: 1 } }, record),
    writerRow(
      { ...base, first: { reads: 100, likes: 1, impressions: 500 }, verdict: '爆' },
      { ...record, risks: [risk, risk], audit: { suspect: true, error: false } },
    ),
    writerRow({ ...base, first: { reads: 300 } }, { ...record, delivered_at: '2026-11-02T12:00:00Z', risks: [] }),
    writerRow({ ...base, published_at: '2026-11-06' }, record),
  ];
  const m = metrics(selectRows(rows, filters));
  for (const [k, n] of Object.entries({
    交稿: 3,
    待发: 1,
    已发: 2,
    实发: 2,
    有效: 2,
    阅读中位数: 200,
    '爆文率%': 100,
    '估算阅读率%': 20,
    千读赞: 10,
    图片疑似AI: 1,
    未核查: 2,
    已查无提示: 1,
    确认错误: 0,
  })) {
    assert.equal(m[k].value, n, k);
    if (!['阅读中位数', '爆文率%', '估算阅读率%', '千读赞'].includes(k)) assert.equal(m[k].list.length, n);
  }
});
test('structured comparison excludes metadata, images and formatting', () => {
  const a = [
    { type: 'title', text: '初稿标题' },
    { type: 'body', text: '**你好世界** ![插图](abc)' },
  ];
  assert.equal(retention(a, [{ type: 'body', text: '你好世界' }]), 1);
  assert.equal(retention([], a), null);
  assert.deepEqual(extract({ runs: [{ ...record, secret: 'drop' }] }), [record]);
});
test('version link counts once, respects saved verdict, excludes scheduled and immature articles', async () => {
  const d = { ...record, final_pgc_id: '3', draft_version: 'v1', final_version: 'v3', verdict: '爆', basis: '外部' };
  const store = { all: async () => [{ key: '["V字","toutiao","1"]', response_json: JSON.stringify(d) }] };
  const data = {
    articles: [
      { ...base, draftId: null },
      { ...base, id: 'draft', platform_article_id: '1', publish_status: 'pending' },
    ],
    snapshots: [{ article_id: 'a', age_hours: 27, reads: 6000 }],
    reports: [{ account: 'V字', period_start: '2026-11-03', verdicts: { a: { verdict: '中', reason: '人工核对' } } }],
  };
  const { rows } = await writerData(store, 'owner', data);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].verdict, '中');
  assert.match(rows[0].basis, /人工核对/);
  assert.equal(rows[0].writer, '反重力');
  assert.equal(rows[0].final_version, 'v3');
  for (const hours of [-1, 23]) {
    const r = writerRow({ ...base, first: { reads: 0 } }, record, Date.parse(base.published_at) + hours * 3600000);
    assert.equal(r.sample, null);
    assert.equal(r.pending, hours < 0);
  }
});
