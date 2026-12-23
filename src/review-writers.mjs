import { stable, digest, fail } from './security.mjs';
import { enrichArticles } from '../shared/review-analytics.mjs';
import { writerRow, riskTypes } from '../shared/writer-performance.mjs';
const namespace = (owner) => 'review-writers:' + owner;
const key = (account, id) => JSON.stringify([account, 'toutiao', id]);
const encode = (v) => JSON.stringify(stable(v));
const str = (v) => typeof v === 'string' && v.trim() && v.length <= 500;
const stamp = (v) => str(v) && /T.*(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const fields =
  'account pgc_id final_pgc_id draft_version final_version title writer planned_writer writer_model image_editor reviewer kind pattern topic title_type skill discard_reason basis verdict'.split(
    ' ',
  );
const checks = {
  delivered_at: stamp,
  pending: (v) => typeof v === 'boolean',
  takeover: (v) => typeof v === 'boolean',
  manual_title: (v) => typeof v === 'boolean',
  retention: (v) => typeof v === 'number' && v >= 0 && v <= 1,
  alternate_titles: (v) => Array.isArray(v) && v.every(str),
  audit: (v) => v && typeof v.suspect === 'boolean' && typeof v.error === 'boolean' && Object.keys(v).length === 2,
  risks: (v) =>
    Array.isArray(v) &&
    v.every(
      (e) => riskTypes.includes(e?.type) && str(e.quote) && str(e.source) && stamp(e.at) && Object.keys(e).length === 4,
    ),
};
export async function saveWriter(store, owner, { record, apply = false }) {
  const bad = (field) => {
    throw fail(400, 'VALIDATION_ERROR', '请检查写手资料 ' + field);
  };
  if (
    typeof apply !== 'boolean' ||
    !['V字', 'Z极客'].includes(record?.account) ||
    !str(record.pgc_id) ||
    record.pgc_id.trim() !== record.pgc_id
  )
    bad('account / pgc_id');
  for (const [k, v] of Object.entries(record))
    if (!(fields.includes(k) ? str(v) : Object.hasOwn(checks, k) && checks[k](v))) bad(k);
  if (record.verdict && (!['爆', '中', '扑'].includes(record.verdict) || !record.basis)) bad('verdict');
  const actor = namespace(owner),
    id = key(record.account, record.pgc_id);
  const prior = await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?', actor, id);
  const old = JSON.parse(prior?.response_json || '{}');
  const conflicts = Object.keys(record).filter((k) => Object.hasOwn(old, k) && encode(old[k]) !== encode(record[k]));
  const next = { ...record, ...old };
  if (old.risks && record.risks) {
    next.risks = [...new Map([...old.risks, ...record.risks].map((e) => [encode(e), e])).values()];
    if (conflicts.includes('risks')) conflicts.splice(conflicts.indexOf('risks'), 1);
  }
  const missing = [
    'writer',
    'writer_model',
    'delivered_at',
    'title',
    'kind',
    'pattern',
    'topic',
    'title_type',
    'skill',
    'audit',
    'retention',
    'risks',
  ].filter((k) => next[k] == null);
  if (next.final_pgc_id && next.final_pgc_id !== next.pgc_id) {
    const link = await store.get(
      "SELECT key FROM idempotency WHERE actor=? AND key<>? AND json_extract(response_json,'$.account')=? AND json_extract(response_json,'$.final_pgc_id')=?",
      actor,
      id,
      next.account,
      next.final_pgc_id,
    );
    if (link) conflicts.push('final_pgc_id');
  }
  const linked = await store.get(
    "SELECT a.id FROM matrix_review_articles a LEFT JOIN idempotency r ON r.actor='review-publication:'||a.user_id AND r.key=a.id " +
      "WHERE a.user_id=? AND a.platform='toutiao' AND a.account=? AND json_extract(r.response_json,'$.canonical_id') IS NULL " +
      "AND (a.platform_article_id IN (?,?) OR json_extract(r.response_json,'$.draft_platform_article_id')=?) LIMIT 1",
    owner,
    next.account,
    next.pgc_id,
    next.final_pgc_id || null,
    next.pgc_id,
  );
  if (!linked) missing.push('review_article');
  const serialized = encode(next),
    changed = !conflicts.length && serialized !== prior?.response_json;
  if (apply && changed)
    store.queue(
      'INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?) ON CONFLICT(actor,key) DO UPDATE SET request_hash=excluded.request_hash,response_json=excluded.response_json',
      actor,
      id,
      digest(serialized),
      serialized,
      new Date().toISOString(),
    );
  return { changed, applied: apply && changed, missing, conflicts };
}
export async function writerData(store, owner, data) {
  const records = new Map(
    (await store.all('SELECT key,response_json FROM idempotency WHERE actor=?', namespace(owner))).map((r) => [
      r.key,
      JSON.parse(r.response_json),
    ]),
  );
  const saved = new Map();
  for (const report of data.reports || [])
    for (const [id, v] of Object.entries(report.verdicts || {})) {
      const k = key(report.account, id);
      if (!saved.has(k) || saved.get(k).date < report.created_at)
        saved.set(k, {
          verdict: v.verdict,
          basis: '复盘报告 ' + report.period_start + ' · ' + v.reason,
          date: report.created_at,
        });
    }
  const first = new Map();
  for (const s of data.snapshots) {
    if (!(s.age_hours >= 24 && Number.isFinite(s.reads) && s.reads >= 0)) continue;
    const old = first.get(s.article_id);
    if (!old || s.age_hours < old.age_hours || (s.age_hours === old.age_hours && s.snapshot_date < old.snapshot_date))
      first.set(s.article_id, s);
  }
  const rows = [],
    claimed = new Set();
  const articles = enrichArticles(data).filter((a) => ['V字', 'Z极客'].includes(a.account) && a.platform === 'toutiao');
  const primary = new Set(articles.map((a) => key(a.account, a.platform_article_id)));
  // Explicit draft→publication mappings can arrive before the publication itself.
  const links = new Map(),
    superseded = new Set();
  for (const [id, d] of records) {
    if (!d.final_pgc_id || d.final_pgc_id === d.pgc_id) continue;
    const target = key(d.account, d.final_pgc_id);
    if (!primary.has(target)) continue;
    links.set(target, links.has(target) ? null : id);
  }
  for (const [target, id] of links)
    if (id && articles.some((a) => key(a.account, a.platform_article_id) === id && a.publish_status === 'pending'))
      superseded.add(id);
  for (const a of articles) {
    const id = key(a.account, a.platform_article_id),
      draft = key(a.account, a.draftId);
    if (superseded.has(id)) continue;
    const alias = a.draftId && !primary.has(draft) ? draft : links.get(id);
    const linked =
      alias && (!primary.has(alias) || superseded.has(alias)) && !claimed.has(alias) ? records.get(alias) : null;
    if (linked) claimed.add(alias);
    const d = { ...records.get(id), ...linked };
    if (linked) d.final_pgc_id = a.platform_article_id;
    if (linked?.risks && records.get(id)?.risks)
      d.risks = [...new Map([...linked.risks, ...records.get(id).risks].map((e) => [encode(e), e])).values()];
    const original = saved.get(key(a.account, a.id));
    if (original) {
      d.verdict = original.verdict;
      d.basis = original.basis;
    }
    claimed.add(id);
    const b = a.verdict_basis,
      s = first.get(a.id);
    const basis = a.verdict
      ? '同号' +
        (b.method === 'fixed_thresholds' ? '临时固定门槛' : '近30篇分位') +
        ' · 高 ' +
        b.high_threshold +
        ' / 低 ' +
        b.low_threshold +
        ' · 原判样本 ' +
        a.sample24h.age_hours +
        'h'
      : null;
    rows.push(
      writerRow(
        {
          ...a,
          basis,
          first: s && {
            age_hours: s.age_hours,
            reads: s.reads,
            impressions: s.impressions,
            likes: s.likes,
            comments: s.comments,
          },
        },
        d,
      ),
    );
  }
  for (const [id, d] of records) if (!claimed.has(id)) rows.push(writerRow({}, d));
  return { rows };
}
