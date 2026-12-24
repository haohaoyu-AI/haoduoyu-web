import { stable, digest, fail } from './security.mjs';
import { enrichArticles } from '../shared/review-analytics.mjs';
import { writerRow, riskTypes, writerName, unknown } from '../shared/writer-performance.mjs';
import { reviewUuid } from './content-review-validation.mjs';
const namespace = (owner) => 'review-writers:' + owner;
const key = (account, id) => JSON.stringify([account, 'toutiao', id]);
const encode = (v) => JSON.stringify(stable(v));
const str = (v) => typeof v === 'string' && v.trim() && v.length <= 500;
const stamp = (v) => str(v) && /T.*(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const fields =
  'account pgc_id final_pgc_id draft_version final_version title writer planned_writer writer_model image_editor reviewer kind pattern topic title_type skill discard_reason basis verdict source source_date source_batch source_key'.split(
    ' ',
  );
const checks = {
  website_article_id: (v) => str(v) && reviewUuid.test(v),
  due: (v) =>
    v &&
    typeof v === 'object' &&
    Object.keys(v).every((k) =>
      ['snapshot_id', 'sampled_at', 'published_at', 'age_h', 'reads', 'label', 'basis'].includes(k),
    ) &&
    str(v.snapshot_id) &&
    reviewUuid.test(v.snapshot_id) &&
    stamp(v.sampled_at) &&
    stamp(v.published_at) &&
    Number.isFinite(v.age_h) &&
    v.age_h >= 24 &&
    Math.abs((Date.parse(v.sampled_at) - Date.parse(v.published_at)) / 3600000 - v.age_h) <= 0.051 &&
    Number.isSafeInteger(v.reads) &&
    v.reads >= 0 &&
    (!('label' in v || 'basis' in v) || (['爆', '中', '扑'].includes(v.label) && str(v.basis))),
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
  if (record.due && !record.website_article_id) bad('website_article_id');
  if (record.final_pgc_id && record.final_pgc_id !== record.final_pgc_id.trim()) bad('final_pgc_id');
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
  const linked = await store.all(
    "SELECT a.id,a.published_at,a.publish_status,a.platform_article_id,json_extract(r.response_json,'$.draft_platform_article_id') AS draft_id FROM matrix_review_articles a LEFT JOIN idempotency r ON r.actor='review-publication:'||a.user_id AND r.key=a.id " +
      "WHERE a.user_id=? AND a.platform='toutiao' AND a.account=? AND json_extract(r.response_json,'$.canonical_id') IS NULL " +
      "AND (a.platform_article_id IN (?,?) OR json_extract(r.response_json,'$.draft_platform_article_id')=?)",
    owner,
    next.account,
    next.pgc_id,
    next.final_pgc_id || null,
    next.pgc_id,
  );
  const target =
    linked.find((a) => a.platform_article_id === (next.final_pgc_id || next.pgc_id)) ||
    linked.find((a) => a.draft_id === next.pgc_id);
  if (!target) missing.push('review_article');
  if (
    next.final_pgc_id &&
    (!target ||
      target.platform_article_id !== next.final_pgc_id ||
      (target.draft_id && target.draft_id !== next.pgc_id && target.platform_article_id !== next.pgc_id))
  )
    conflicts.push('final_pgc_id');
  if (linked.some((a) => a !== target && a.publish_status !== 'pending')) conflicts.push('ambiguous_article');
  if (next.website_article_id && target?.id !== next.website_article_id) conflicts.push('website_article_id');
  if (next.due) {
    const first =
      target &&
      (await store.get(
        'SELECT id,age_hours,reads FROM matrix_review_snapshots WHERE user_id=? AND article_id=? AND age_hours>=24 AND reads IS NOT NULL ORDER BY age_hours,snapshot_date,id LIMIT 1',
        owner,
        target.id,
      ));
    if (!matchesDue(target, first, next.due)) conflicts.push('due');
  }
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
function matchesDue(a, s, due) {
  return (
    a &&
    s &&
    due &&
    s.id === due.snapshot_id &&
    s.reads === due.reads &&
    s.age_hours === Math.floor(due.age_h) &&
    Date.parse(a.published_at) === Date.parse(due.published_at)
  );
}
function history(a, d, archive) {
  // Only explicit, verified attribution on an unambiguous archive link is usable.
  const hints = [];
  if (a.source_chat) {
    const known = /^(Claude|反重力|Gemini网页版|Antigravity)$/i.test(a.source_chat.trim());
    hints.push('旧来源线索' + (known ? ' · ' + a.source_chat.trim() : '（待核实）'));
  }
  if (archive) {
    hints.push('已关联归档');
    if (archive.association_status === 'matched') {
      const record = JSON.parse(archive.payload_json),
        verified = JSON.parse(archive.verified_json);
      if (!d.title && str(record.original_title)) d.title = record.original_title;
      const writer = verified.writer === true ? record.writer : verified.writer;
      if (!d.writer && str(writer)) {
        d.writer = writer;
        if (verified.writer_model === true && str(record.writer_model)) d.writer_model = record.writer_model;
        hints.push('已核实归档主笔');
      }
    }
  }
  if (hints.length) d.history = hints.join(' · ');
}
// account：只算这一个号（稿件、补充资料都先限定到这个号再配对）。不传就是老样子，两个号都算。
// 配对用的键本来就带账号，所以「先限定再算」和「算完再挑」逐行相同（tests/writer-board-accounts.test.mjs 有核对）。
export async function writerData(store, owner, data, account = null) {
  const archives = new Map((data.archives || []).map((r) => [r.legacy_id, r]));
  const records = new Map(
    (await store.all('SELECT key,response_json FROM idempotency WHERE actor=?', namespace(owner)))
      .map((r) => [r.key, JSON.parse(r.response_json)])
      .filter(([, d]) => account === null || d.account === account),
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
  const articles = enrichArticles(data).filter(
    (a) => ['V字', 'Z极客'].includes(a.account) && a.platform === 'toutiao' && (account === null || a.account === account),
  );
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
  for (const id of links.values())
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
    history(a, d, archives.get(a.id));
    if (
      (d.website_article_id && d.website_article_id !== a.id) ||
      (linked?.writer && records.get(id)?.writer && writerName(linked.writer) !== writerName(records.get(id).writer))
    ) {
      d.writer = unknown;
      delete d.writer_model;
      d.history = '编号或主笔证据冲突，待核实';
    }
    const s = first.get(a.id);
    const due = matchesDue(a, s, d.due) ? d.due : null;
    if (due?.label) {
      d.verdict = due.label;
      d.basis = due.basis;
    }
    delete d.due;
    const original = saved.get(key(a.account, a.id));
    if (original) {
      d.verdict = original.verdict;
      d.basis = original.basis;
    }
    claimed.add(id);
    const b = a.verdict_basis;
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
            age_hours: due?.age_h ?? s.age_hours,
            sampled_at: due?.sampled_at,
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
