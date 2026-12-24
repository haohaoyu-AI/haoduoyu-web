import test from 'node:test';
import assert from 'node:assert/strict';
import { writerData } from '../src/review-writers.mjs';
import { renderContentReviewContent } from '../web/pages/content-review.mjs';
import { writerRow, metrics, selectRows, compareWriters, writerName } from '../shared/writer-performance.mjs';
import { extract, retention, preflight } from '../scripts/import-review-writers.mjs';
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
  assert.equal(rows.find((r) => r.id === 'b').writer, '待核实');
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

test('写手排行榜 · 两号逐篇重算中位数、率和名次，排序与下钻不分账号', () => {
  const rows = [];
  for (const [account, n, reads, impressions, verdict] of [
    ['V字', 8, 100, 1000, '扑'],
    ['Z极客', 2, 1000, 2000, '爆'],
  ]) {
    for (let i = 0; i < n; i++)
      rows.push(
        writerRow(
          {
            ...base,
            account,
            id: account + i,
            platform_article_id: String(i),
            first: { reads, impressions, age_hours: account === 'V字' ? 26 : 40.5, likes: 2, comments: 0 },
            verdict,
          },
          { writer: 'Claude', kind: '仿写', topic: '社会' },
        ),
      );
  }
  for (let i = 0; i < 10; i++)
    rows.push(
      writerRow({ ...base, id: 'b' + i, first: { reads: 120, age_hours: 24 } }, { writer: '反重力', kind: '自选' }),
    );
  rows.push(writerRow({ ...base, id: 'c', first: { reads: 9000, age_hours: 25 } }, { writer: 'Gemini网页版' }));
  rows.push(writerRow({ ...base, id: 'd' }, { writer: 'Gemini网页版' }));
  const selected = selectRows(rows, filters),
    groups = compareWriters(selected);
  assert.equal(groups.length, 3);
  assert.equal(groups.find((g) => g.writer === '反重力').rank, 1);
  const gem = groups.find((g) => g.writer === 'Gemini网页版');
  assert.equal(gem.rank, undefined);
  assert.equal(gem.m.缺样本.value, 1);
  const { m, rank } = groups.find((g) => g.writer === 'Claude');
  assert.equal(rank, 2);
  assert.equal(m.有效.value, 10);
  assert.equal(m.阅读中位数.value, 100);
  assert.equal(m.平均阅读.value, 280);
  assert.equal(m.采样中位小时.value, 26);
  assert.equal(m.总展现.value, 12000);
  assert.equal(m['爆文率%'].value, 20);
  assert.equal(m['扑文率%'].value, 80);
  assert.equal(m['估算阅读率%'].note, '2800 / 12000');
  assert.equal(m['估算阅读率%'].value, (2800 * 100) / 12000);
  assert.deepEqual(
    m.爆.list.map((r) => r.id),
    ['Z极客0', 'Z极客1'],
  );
  const parts = compareWriters(selected, { axis: 'kind' });
  assert.equal(
    parts.reduce((n, g) => n + g.m.有效.list.length, 0),
    21,
  );
  assert.equal(parts.find((g) => g.writer === 'Claude').m.阅读中位数.list.length, 10);
  const html = renderContentReviewContent({ articles: [] }, { account: 'V字', secondary: 'writers', filters: {} });
  // 2026-12-24 起排行榜跟着顶上的账号走（事项 197）：账号条和别的页一样显示，占位也写明是哪个号。
  assert.match(html, /正在读取 V字 的写手排行榜/);
  assert.match(html, /data-review-account="V字"[^>]*aria-pressed="true"/);
});

test('12月24日三天两号轮换，每人每号一仿两原创，按实际 writer 和 kind 识别', () => {
  const people = ['Gemini网页版', 'Claude', '反重力 gemini-4-neon-high'];
  const inputs = [];
  for (let day = 0; day < 3; day++) {
    const data = {};
    for (const [account, slots] of [
      ['V字', ['v1', 'v2', 'g1']],
      ['Z极客', ['z1', 'z2', 'g2']],
    ]) {
      slots.forEach(
        (slot, i) =>
          (data[slot] = {
            account,
            pgc_id: String(100 + day * 10 + i),
            writer: people[(day + i) % 3],
            kind: i ? '自选' : '仿写',
            saved: '2026-12-' + (24 + day) + 'T08:00+08:00',
            writer_model: i === 1 ? 'gemini-4-neon-high' : undefined,
          }),
      );
    }
    inputs.push({ file: 'runs/2026-12-' + (24 + day) + '/state.json', data });
  }
  const { records, issues } = preflight(inputs);
  assert.deepEqual(issues, []);
  assert.equal(records.length, 18);
  const rows = records.map((r) => writerRow({}, r));
  for (const account of ['V字', 'Z极客'])
    for (const name of people.map(writerName)) {
      const own = rows.filter((r) => r.account === account && r.writer === name);
      assert.deepEqual(own.map((r) => r.kind).sort(), ['仿写', '原创', '原创']);
    }
  assert.equal(rows.find((r) => r.source_key === 'v1').writer, 'Gemini网页版');
  assert.equal(rows.find((r) => r.source_key === 'z1').writer, 'Gemini网页版');
  assert.equal(rows.find((r) => r.source_key === 'g2').writer, '反重力');
  assert.ok(rows.some((r) => r.source_key === 'g1' && r.writer === 'Claude'));
  assert.equal(
    writerRow({ ...base, source_chat: 'Claude' }, { source_key: 'g1', writer_model: 'gemini-4-neon-high' }).writer,
    '待核实',
  );
  assert.equal(writerRow(base, { writer: 'Claude' }).writer_model, undefined);
  assert.equal(
    preflight([...inputs, { file: 'runs/2026-12-24/别批/state.json', data: inputs[0].data }]).issues.length,
    6,
  );
});

test('组合筛选按北京实发小时、日期与周末，待发、只有存稿时间和空样本不能冒充', () => {
  const data = {
    writer: 'Claude',
    writer_model: 'm1',
    planned_writer: '反重力',
    kind: '自选',
    topic: '社会',
    risks: [{ type: '作者自声明' }, { type: '图片疑似AI' }],
  };
  const rows = ['2026-11-06T15:59:59Z', '2026-11-06T16:00:00Z', '2026-11-07T16:00:00Z'].map((published_at, i) =>
    writerRow({ ...base, id: String(i), published_at }, data),
  );
  rows.push(writerRow({ ...base, publish_status: 'pending', draft_saved_at: '2026-11-06T16:00:00Z' }, data));
  const f = {
    start: '2026-11-07',
    end: '2026-11-07',
    weekday: '周六',
    weekPart: '周末',
    slot: '00–06',
    hour: '00时',
    writer: 'Claude',
    kind: '原创',
    topic: '社会',
    writer_model: 'm1',
    risk: '图片疑似AI',
    takeoverText: '接替',
  };
  const hit = selectRows(rows, f);
  assert.deepEqual(
    hit.map((r) => r.id),
    ['1'],
  );
  assert.equal(hit[0].time, '2026-11-07 00:00');
  assert.equal(rows[3].hour, undefined);
  assert.equal(selectRows(rows, { ...f, risk: '审核未通过' }).length, 0);
  const [g] = compareWriters(hit, { axis: 'weekday' });
  assert.equal(g.category, '周六');
  assert.equal(g.m.有效.value, 0);
  assert.equal(g.m.缺样本.value, 1);
  assert.equal(g.m.阅读中位数.value, null);
  assert.equal(g.m['爆文率%'].value, null);
  assert.equal(g.m.爆.value, null);
  assert.equal(g.rank, undefined);
});

test('核实的归档按旧稿 UUID 关联，source_chat 仅提示，不用其中的人名归因', async () => {
  const input = {
    articles: [{ ...base, source_chat: 'Claude' }],
    snapshots: [],
    archives: [
      {
        legacy_id: 'a',
        association_status: 'ambiguous',
        payload_json: '{"writer":"反重力"}',
        verified_json: '{"writer":true}',
      },
    ],
  };
  const read = async () => (await writerData({ all: async () => [] }, 'owner', input)).rows[0];
  assert.equal((await read()).writer, '待核实');
  assert.match((await read()).history, /旧来源线索/);
  input.archives[0].association_status = 'matched';
  assert.equal((await read()).writer, '反重力');
  assert.equal((await read()).writer_model, undefined);
});

test('改题 · 缺原题时两处备选都能独立命中，只忽略四种开头的角度标签', () => {
  const rows = ['中外交锋', '引用外媒', '身份反差', '细节引大案'].map((tag, i) => {
    const title = '示例第' + i + '篇：谁拿到了奖？';
    const alternate = '  【' + tag + '】  ' + title + '　';
    const article = { ...base, title, alternate_titles: i % 2 ? [alternate] : ['另一条'] };
    const draft = { alternate_titles: i % 2 ? [] : [alternate] };
    const row = writerRow(article, draft);
    assert.equal(row.original, null);
    assert.equal(row.final, title);
    assert.equal(row.titleChange, '备选');
    assert.equal((i % 2 ? article : draft).alternate_titles[0], alternate);
    return row;
  });
  const m = metrics(selectRows(rows, filters));
  assert.equal(m.备选.value, 4);
  assert.equal(m['标题覆盖%'].value, 100);
  assert.deepEqual(
    m.备选.list.map((r) => r.final),
    rows.map((r) => r.final),
  );
  assert.equal(writerRow(base, { alternate_titles: ['其他稿件'] }).titleChange, '待补');
});

test('改题 · 原题与备选同文时原题优先，内部前缀只影响比较，原始显示不变', () => {
  for (const tag of [
    '二哈claude仿',
    '二哈claude原创',
    '二哈反重力仿',
    '二哈反重力原创',
    'Gemini网页版',
    '二哈opus原创',
    'Claude版',
  ]) {
    const raw = '　（' + tag + '）  （上）山村的早晨！ ';
    const article = {
      ...base,
      title: '（上）山村的早晨！',
      original_draft_title: raw,
      alternate_titles: ['【中外交锋】（上）山村的早晨！'],
    };
    const row = writerRow(article);
    assert.equal(row.titleChange, '原题', tag);
    assert.equal(row.original, raw);
    assert.equal(row.final, article.title);
    assert.equal(row.writer, '待核实');
    assert.equal(row.kind, undefined);
  }
  assert.equal(writerRow(base, { title: '终题', alternate_titles: ['终题'] }).titleChange, '原题');
  assert.equal(
    writerRow(base, { title: '其他', alternate_titles: ['（二哈Claude仿） 【中外交锋】 终题'] }).titleChange,
    '备选',
  );
  assert.equal(
    writerRow({ ...base, publish_status: 'pending' }, { alternate_titles: ['【中外交锋】终题'] }).titleChange,
    '待补',
  );
});

test('改题 · 普通括号、未知标签、标点、内文空白、大小写和真实改写均有意义', () => {
  for (const [initial, final] of [
    ['（特别报道）出发', '出发'],
    ['【中外交锋现场】出发', '出发'],
    ['【新闻】出发', '出发'],
    ['（Claude谈旅行）出发', '出发'],
    ['出【中外交锋】发', '出发'],
    ['出发！', '出发!'],
    ['今天，出发', '今天出发'],
    ['今天 出发', '今天出发'],
    ['A计划', 'a计划'],
    ['明天出发', '今天出发'],
  ]) {
    const article = { ...base, title: final };
    const d = { title: initial, alternate_titles: ['【中外交锋】' + initial] };
    assert.equal(writerRow(article, d).titleChange, '改题来源待补', initial);
    assert.equal(writerRow(article, { ...d, manual_title: true }).titleChange, '人工改题');
  }
  assert.equal(writerRow({ ...base, title: '【引用外媒】' }, { title: '（Claude版）' }).titleChange, '待补');
});

test('实际主笔与类型只认交稿字段，标题标记、稿位和模型均不替代证据', () => {
  for (const [writer, kind, name, expected] of [
    ['反重力 gemini-4-neon-high', '自选', '反重力', '原创'],
    ['Claude Opus 4.6', '仿写', 'Claude', '仿写'],
    [' Gemini 网页版 ', ' 仿写 ', 'Gemini网页版', '仿写'],
    ['反重力', ' 自选 ', '反重力', '原创'],
    ['Claude', '原创', 'Claude', '原创'],
    ['  ', undefined, '待核实', undefined],
  ]) {
    const r = writerRow(base, {
      writer,
      kind,
      title: '（二哈opus原创）终题',
      writer_model: 'gemini-4-neon-high',
      source_key: 'v1',
    });
    assert.equal(r.writer, name);
    assert.equal(r.kind, expected);
    assert.equal(r.writer_model, 'gemini-4-neon-high');
  }
});

test('率与千读互动 · 无有效分母显示空值，合计仅用对应样本，真实零保留', () => {
  const measure = (...samples) => metrics(samples.map((sample) => ({ live: true, sample })));
  const empty = measure({ reads: 0, impressions: 0, likes: 0, comments: 0 });
  for (const k of ['采用率%', '估算阅读率%', '爆文率%', '扑文率%', '千读赞', '千读评', '平均保留%', '事实疑点率%'])
    assert.equal(empty[k].value, null, k);
  assert.equal(empty.总展现.value, 0);
  assert.equal(empty.平均阅读.value, 0);
  const mixed = measure(
    { reads: 0, impressions: 100, likes: 5, comments: 3 },
    { reads: 40, impressions: 0, likes: 0, comments: null },
    { reads: 10, impressions: null, likes: null, comments: 0 },
    { reads: null, impressions: 5 },
    { reads: -1, impressions: 8 },
  );
  assert.equal(mixed.有效.value, 3);
  assert.equal(mixed['估算阅读率%'].value, 0);
  assert.equal(mixed['估算阅读率%'].note, '0 / 100');
  assert.equal(mixed['千读赞'].note, '0 / 40');
  assert.equal(mixed['千读评'].note, '0 / 10');
  assert.equal(mixed['千读评'].value, 0);
  assert.equal(mixed['千读评'].list.length, 1);
});
