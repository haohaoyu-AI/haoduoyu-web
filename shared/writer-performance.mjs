export const riskTypes = ['平台正文AI提示', '图片疑似AI', '作者自声明', '仅推荐给粉丝', '审核未通过', '违规处罚'];
export const dimensions = {
  account: '账号',
  writer: '实际主笔',
  writer_model: '型号',
  kind: '来源',
  topic: '题材',
  title_type: '标题类型',
  pattern: '文章套路',
  slot: '实发时段',
  skill: '技能包',
  edit: '改稿幅度',
};
export const beijing = (t) =>
  !t ? '' : t.length === 10 ? t : new Date(Date.parse(t) + 28800000).toISOString().slice(0, 16).replace('T', ' ');
export function writerName(s) {
  const key = s?.trim().toLowerCase().replace(/\s/g, '');
  return (
    {
      __proto__: null,
      claude: 'Claude',
      antigravity: '反重力',
      反重力: '反重力',
      geminiweb: 'Gemini网页版',
      gemini网页版: 'Gemini网页版',
    }[key] ||
    s?.trim() ||
    '待补'
  );
}
export function writerRow(a, d = {}, now = Date.now()) {
  const published =
    !!a.published_at && (!a.publish_status || a.publish_status === 'published') && Date.parse(a.published_at) <= now;
  const time = published ? beijing(a.published_at) : '';
  const mature = published && now - Date.parse(a.published_at) >= 86400000;
  const sample = mature ? a.first : null;
  const writer = writerName(d.writer);
  const original = d.title || a.original_draft_title;
  const titleChange =
    !published || !original
      ? '待补'
      : a.title === original
        ? '原题'
        : (d.alternate_titles || a.alternate_titles)?.includes(a.title)
          ? '备选'
          : d.manual_title
            ? '人工改题'
            : '改题来源待补';
  return {
    ...d,
    account: a.account || d.account,
    id: a.id,
    pgc_id: d.pgc_id || a.platform_article_id,
    writer,
    takeover: d.takeover ?? (d.planned_writer && d.writer ? writerName(d.planned_writer) !== writer : null),
    original,
    titleChange,
    final: published ? a.title : null,
    url: a.url,
    time,
    published,
    pending:
      !published &&
      !d.discard_reason &&
      (a.publish_status === 'pending' || !!d.pending || Date.parse(a.published_at) > now),
    delivery: beijing(d.delivered_at || a.draft_saved_at).slice(0, 10),
    slot: time.length > 10 ? ['00–06', '06–12', '12–18', '18–24'][Math.floor(+time.slice(11, 13) / 6)] : null,
    topic: d.topic || a.topic_category,
    title_type: d.title_type || a.title_pattern,
    edit: d.retention == null ? '待补' : d.retention >= 0.9 ? '轻改' : d.retention >= 0.6 ? '中改' : '大改',
    sample,
    verdict: sample ? d.verdict || a.verdict : null,
    basis: d.basis || a.basis,
  };
}
export function selectRows(rows, { start, end, ...filters }) {
  const inside = (t) => !!t && t >= start && t <= end;
  return rows
    .filter((r) => Object.keys(dimensions).every((k) => !filters[k] || (r[k] || '待补') === filters[k]))
    .map((r) => ({ ...r, submitted: inside(r.delivery), live: inside(r.time.slice(0, 10)) }))
    .filter((r) => r.submitted || r.live);
}
// Every cell carries exactly the rows used to calculate it.
export function metrics(rows) {
  const sent = rows.filter((r) => r.submitted),
    live = rows.filter((r) => r.live),
    valid = live.filter((r) => r.sample);
  const judged = valid.filter((r) => ['爆', '中', '扑'].includes(r.verdict));
  const out = {};
  const cell = (k, list, value = list.length, note = '') => (out[k] = { list, value, note });
  const ratio = (k, list, n, d, scale = 100) => cell(k, list, d ? (n * scale) / d : null, n + ' / ' + d);
  const sum = (list, key) => list.reduce((s, r) => s + r.sample[key], 0);
  const used = sent.filter((r) => r.published);
  cell('交稿', sent, sent.length || !live.length ? sent.length : null);
  cell(
    '交稿日待补',
    live.filter((r) => !r.delivery),
  );
  cell('已发', used, out.交稿.value === null ? null : used.length);
  cell(
    '待发',
    sent.filter((r) => r.pending),
  );
  ratio('采用率%', sent, used.length, sent.length);
  cell('实发', live);
  cell('有效', valid);
  const exposed = valid.filter((r) => r.sample.impressions != null);
  const total = sum(exposed, 'impressions');
  cell('总展现', exposed, exposed.length ? total : null);
  const reads = valid.map((r) => r.sample.reads).sort((a, b) => a - b),
    n = reads.length;
  cell('平均阅读', valid, n ? sum(valid, 'reads') / n : null, sum(valid, 'reads') + ' / ' + n);
  cell('阅读中位数', valid, n ? (reads[Math.floor(n / 2)] + reads[Math.floor((n - 1) / 2)]) / 2 : null);
  cell(
    '最高阅读',
    valid.filter((r) => r.sample.reads === reads.at(-1)),
    reads.at(-1) ?? null,
  );
  for (const [k, v] of [
    ['万读', 10000],
    ['十万读', 100000],
  ])
    cell(
      k,
      valid.filter((r) => r.sample.reads >= v),
    );
  for (const k of ['爆', '中', '扑'])
    cell(
      k,
      judged.filter((r) => r.verdict === k),
    );
  for (const k of ['爆', '扑']) ratio(k + '文率%', judged, out[k].value, judged.length);
  ratio('估算阅读率%', exposed, sum(exposed, 'reads'), total);
  for (const [k, v] of [
    ['千读赞', 'likes'],
    ['千读评', 'comments'],
  ]) {
    const list = valid.filter((r) => r.sample[v] != null);
    ratio(k, list, sum(list, v), sum(list, 'reads'), 1000);
  }
  cell(
    '明确弃稿',
    sent.filter((r) => r.discard_reason),
  );
  ratio('标题覆盖%', live, live.filter((r) => r.titleChange !== '待补').length, live.length);
  for (const k of ['原题', '备选', '人工改题', '改题来源待补'])
    cell(
      k,
      live.filter((r) => r.titleChange === k),
    );
  const edited = live.filter((r) => r.retention != null);
  ratio('正文覆盖%', live, edited.length, live.length);
  ratio(
    '平均保留%',
    edited,
    edited.reduce((s, r) => s + r.retention, 0),
    edited.length,
  );
  const audited = sent.filter((r) => r.audit);
  ratio('审稿覆盖%', sent, audited.length, sent.length);
  for (const [k, key] of [
    ['事实疑点', 'suspect'],
    ['确认错误', 'error'],
  ]) {
    cell(
      k,
      audited.filter((r) => r.audit[key]),
      audited.length ? audited.filter((r) => r.audit[key]).length : null,
    );
    ratio(k + '率%', audited, out[k].list.length, audited.length);
  }
  ratio('核查覆盖%', rows, rows.filter((r) => r.risks).length, rows.length);
  for (const k of riskTypes)
    cell(
      k,
      rows.filter((r) => r.risks?.some((e) => e.type === k)),
      rows.some((r) => r.risks) ? rows.filter((r) => r.risks?.some((e) => e.type === k)).length : null,
    );
  cell(
    '未核查',
    rows.filter((r) => !r.risks),
  );
  cell(
    '已查无提示',
    rows.filter((r) => r.risks?.length === 0),
  );
  return out;
}
