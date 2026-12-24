export const riskTypes = ['平台正文AI提示', '图片疑似AI', '作者自声明', '仅推荐给粉丝', '审核未通过', '违规处罚'];
export const dimensions = {
  writer: '实际主笔',
  writer_model: '模型版本',
  kind: '仿写 / 原创',
  takeoverText: '实际接替',
  source: '来源 / 对标',
  risk: '平台风险',
  hour: '实发小时',
  weekday: '星期',
  weekPart: '工作日 / 周末',
  topic: '题材',
  title_type: '标题类型',
  pattern: '文章套路',
  slot: '实发时段',
  skill: '技能包',
  edit: '改稿幅度',
};
export const beijing = (t) =>
  !t ? '' : t.length === 10 ? t : new Date(Date.parse(t) + 28800000).toISOString().slice(0, 16).replace('T', ' ');
export const unknown = '待核实';
export const axes = {
  kind: '仿写 / 原创',
  slot: '实发时段',
  hour: '实发小时',
  weekday: '星期',
  weekPart: '周一至五 / 周末',
  topic: '题材',
};
export function writerName(s) {
  if (typeof s !== 'string' || !s.trim() || /^(未知|待补|待核实|unknown)$/i.test(s.trim())) return unknown;
  // Only the explicit writer field can name a byline. Never classify from a model or slot.
  const name = s.trim();
  if (/^(反重力|antigravity)(?:[ （(]+(?:gemini|claude)[-a-z0-9. ]*[）)]?)?$/i.test(name)) return '反重力';
  if (/^gemini\s*(?:网页版|web)$/i.test(name)) return 'Gemini网页版';
  if (/^claude(?:[ （(]+(?:sonnet|opus|haiku)[-a-z0-9. ]*[）)]?)?$/i.test(name)) return 'Claude';
  return name;
}
function publicationTime(time) {
  if (!time) return {};
  const day = new Date(time.slice(0, 10) + 'T00:00:00Z').getUTCDay();
  return {
    weekday: '周' + '日一二三四五六'[day],
    weekPart: day === 0 || day === 6 ? '周末' : '周一至五',
    hour: time.length > 10 ? time.slice(11, 13) + '时' : null,
    slot: time.length > 10 ? ['00–06', '06–12', '12–18', '18–24'][Math.floor(+time.slice(11, 13) / 6)] : null,
  };
}
export function dimensionValues(r, k) {
  if (k === 'risk')
    return r.risks?.length ? [...new Set(r.risks.map((i) => i.type))] : [r.risks ? '已查无提示' : '未核查'];
  return [r[k] || unknown];
}

// Comparison only. Keep stored titles, punctuation, body whitespace and publication matching untouched.
const titleMarker =
  /^(?:（(?:二哈claude仿|二哈claude原创|二哈反重力仿|二哈反重力原创|Gemini网页版|二哈opus原创|Claude版)）|【(?:中外交锋|引用外媒|身份反差|细节引大案)】)\s*/iu;
function titleText(value) {
  let text = typeof value === 'string' ? value.trim() : '';
  while (titleMarker.test(text)) text = text.replace(titleMarker, '');
  return text;
}
function titleOrigin(article, draft, original) {
  const final = titleText(article.title),
    primary = titleText(original);
  if (!final) return '待补';
  if (primary === final) return '原题';
  for (const choices of [draft.alternate_titles, article.alternate_titles]) {
    if (Array.isArray(choices) && choices.some((choice) => titleText(choice) === final)) return '备选';
  }
  if (draft.manual_title === true) return '人工改题';
  return primary ? '改题来源待补' : '待补';
}

export function writerRow(a, d = {}, now = Date.now()) {
  const published =
    !!a.published_at && (!a.publish_status || a.publish_status === 'published') && Date.parse(a.published_at) <= now;
  const time = published ? beijing(a.published_at) : '';
  const mature = published && now - Date.parse(a.published_at) >= 86400000;
  const sample = mature ? a.first : null;
  const writer = writerName(d.writer);
  const plan = writerName(d.planned_writer);
  const takeover = d.takeover ?? (plan !== unknown && writer !== unknown ? plan !== writer : null);
  const original = d.title || a.original_draft_title || (a.publish_status === 'pending' ? a.title : null);
  const titleChange = published ? titleOrigin(a, d, original) : '待补';
  const kind = typeof d.kind === 'string' ? d.kind.trim() || undefined : undefined;
  return {
    ...d,
    account: a.account || d.account,
    id: a.id,
    pgc_id: d.pgc_id || a.platform_article_id,
    writer,
    takeover,
    takeoverText: takeover == null ? null : takeover ? '接替' : '未接替',
    kind: kind === '自选' ? '原创' : kind,
    source: d.source || a.sample_title || a.sample_url || (a.reference_article_id ? '关联对标' : null),
    sample_url: a.sample_url,
    ...publicationTime(time),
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
    topic: d.topic || a.topic_category,
    title_type: d.title_type || a.title_pattern,
    edit: d.retention == null ? null : d.retention >= 0.9 ? '轻改' : d.retention >= 0.6 ? '中改' : '大改',
    sample,
    verdict: sample ? d.verdict || a.verdict : null,
    basis: d.basis || a.basis,
  };
}
export function selectRows(rows, { start, end, ...filters }) {
  const inside = (t) => !!t && t >= start && t <= end;
  return rows
    .filter((r) => Object.keys(dimensions).every((k) => !filters[k] || dimensionValues(r, k).includes(filters[k])))
    .map((r) => ({ ...r, submitted: inside(r.delivery), live: inside(r.time.slice(0, 10)) }))
    .filter((r) => r.submitted || r.live);
}
// Every cell carries exactly the rows used to calculate it.
export function metrics(rows) {
  const count = (v) => Number.isFinite(v) && v >= 0;
  const sent = rows.filter((r) => r.submitted),
    live = rows.filter((r) => r.live),
    valid = live.filter((r) => count(r.sample?.reads));
  const judged = valid.filter((r) => ['爆', '中', '扑'].includes(r.verdict));
  const out = {};
  const cell = (k, list, value = list.length, note = '') => (out[k] = { list, value, note });
  const ratio = (k, list, n, d, scale = 100) =>
    cell(k, list, count(n) && count(d) && d > 0 ? (n * scale) / d : null, (n ?? '—') + ' / ' + d);
  const sum = (list, key) => list.reduce((s, r) => s + r.sample[key], 0);
  const used = sent.filter((r) => r.published);
  cell('全部稿件', rows);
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
  cell(
    '缺样本',
    live.filter((r) => !count(r.sample?.reads)),
  );
  const aged = valid.filter((r) => Number.isFinite(r.sample.age_hours));
  const ages = aged.map((r) => r.sample.age_hours).sort((a, b) => a - b);
  cell('采样中位小时', aged, median(ages), ages.length ? '范围 ' + ages[0] + '–' + ages.at(-1) + ' 小时' : '');
  const exposed = valid.filter((r) => count(r.sample.impressions));
  const total = sum(exposed, 'impressions');
  cell('总展现', exposed, exposed.length ? total : null);
  const reads = valid.map((r) => r.sample.reads).sort((a, b) => a - b),
    n = reads.length;
  cell('平均阅读', valid, n ? sum(valid, 'reads') / n : null, sum(valid, 'reads') + ' / ' + n);
  cell('阅读中位数', valid, median(reads));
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
      n ? undefined : null,
    );
  for (const k of ['爆', '中', '扑'])
    cell(
      k,
      judged.filter((r) => r.verdict === k),
      judged.length ? undefined : null,
    );
  for (const k of ['爆', '扑']) ratio(k + '文率%', judged, out[k].value, judged.length);
  const paired = exposed.filter((r) => r.sample.impressions > 0);
  ratio('估算阅读率%', paired, sum(paired, 'reads'), total);
  for (const [k, v] of [
    ['千读赞', 'likes'],
    ['千读评', 'comments'],
  ]) {
    const list = valid.filter((r) => r.sample.reads > 0 && count(r.sample[v]));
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

function median(sorted) {
  const n = sorted.length;
  return n ? (sorted[Math.floor(n / 2)] + sorted[Math.floor((n - 1) / 2)]) / 2 : null;
}

// One group per actual writer. A breakdown partitions the same article set, never per-account aggregates.
export function compareWriters(rows, { axis, sort = '阅读中位数', direction = -1 } = {}) {
  const groups = new Map();
  for (const row of rows) {
    const category = axis ? dimensionValues(row, axis)[0] : '';
    const key = JSON.stringify([row.writer, category]);
    if (!groups.has(key)) groups.set(key, { writer: row.writer, category, items: [] });
    groups.get(key).items.push(row);
  }
  const result = [...groups.values()];
  for (const group of result) group.m = metrics(group.items);
  result.sort((a, b) => {
    const x = a.m[sort].value,
      y = b.m[sort].value;
    return x == null || y == null ? Number(x == null) - Number(y == null) : (x - y) * direction;
  });
  // Rank only the default reading metric. Ties share a position. No aggregate score.
  const eligible = result.filter((g) => g.writer !== unknown && g.m.有效.value >= 10);
  if (!axis && sort === '阅读中位数' && direction === -1)
    eligible.forEach((g, i) => {
      g.rank = i && g.m[sort].value === eligible[i - 1].m[sort].value ? eligible[i - 1].rank : i + 1;
    });
  if (eligible.some((g) => g.rank)) result.sort((a, b) => Number(!a.rank) - Number(!b.rank));
  return result;
}
