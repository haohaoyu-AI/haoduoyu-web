import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

// Only paragraphs explicitly marked as body may participate. Never upload the text.
function grams(blocks) {
  const out = new Map();
  for (const b of blocks.filter((b) => b.type === 'body')) {
    const text = Array.from(b.text.replace(/!\[[^\]]*\]\([^)]*\)|<[^>]*>/g, '').replace(/[^\p{L}\p{N}]/gu, ''));
    for (let i = 2; i < text.length; i++) {
      const k = text.slice(i - 2, i + 1).join('');
      out.set(k, (out.get(k) || 0) + 1);
    }
  }
  return out;
}
export function retention(before, after) {
  const a = grams(before),
    b = grams(after);
  if (!a.size || !b.size) return null;
  let retained = 0,
    total = 0;
  for (const [k, n] of a) {
    retained += Math.min(n, b.get(k) || 0);
    total += n;
  }
  return retained / total;
}
const allowed = (
  'account pgc_id final_pgc_id draft_version final_version title writer planned_writer writer_model kind pattern topic title_type skill ' +
  'image_editor reviewer delivered_at alternate_titles manual_title takeover audit risks discard_reason pending verdict basis retention source ' +
  'source_date source_batch source_key website_article_id due'
).split(' ');
function normalize(v) {
  const r = Object.fromEntries(allowed.filter((k) => v[k] != null && v[k] !== '').map((k) => [k, v[k]]));
  if (v.initial_blocks && v.final_blocks) {
    const value = retention(v.initial_blocks, v.final_blocks);
    if (value != null) r.retention = value;
  }
  if (!r.delivered_at && v.saved) r.delivered_at = v.saved;
  if (!r.image_editor && v.image_planner) r.image_editor = v.image_planner;
  if (!r.source && v.sample_title) r.source = v.sample_title;
  return r;
}
export function extract(data) {
  const records = [];
  function visit(v) {
    if (!v || typeof v !== 'object') return;
    if (!Array.isArray(v) && ('pgc_id' in v || 'writer' in v)) records.push(normalize(v));
    else Object.values(v).forEach(visit);
  }
  visit(data);
  return records;
}
const identity = (account, id) => JSON.stringify([account, id]);
const sameTime = (a, b) =>
  [a, b].every((t) => typeof t === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(t)) && Date.parse(a) === Date.parse(b);
function dueEvidence(p, s) {
  const b = s.body;
  if (
    !b ||
    !p.website_article_id ||
    !p.website_snapshot_id ||
    s.uuid !== p.website_snapshot_id ||
    b.article_id !== p.website_article_id ||
    !sameTime(p.sampled_at, s.sampled_at) ||
    !sameTime(p.published_at, s.published) ||
    p.status !== '已发布'
  )
    return null;
  const elapsed = (Date.parse(s.sampled_at) - Date.parse(s.published)) / 3600000;
  if (
    elapsed < 24 ||
    !Number.isFinite(s.age_h) ||
    Math.abs(elapsed - s.age_h) > 0.051 ||
    Math.floor(elapsed) !== b.age_hours ||
    !Number.isSafeInteger(b.reads) ||
    b.reads < 0 ||
    s.read !== b.reads
  )
    return null;
  const due = {
    snapshot_id: s.uuid,
    sampled_at: s.sampled_at,
    published_at: s.published,
    age_h: s.age_h,
    reads: b.reads,
  };
  if (['爆', '中', '扑'].includes(s.label)) {
    due.label = s.label;
    due.basis = '满期原判 · 同号 ' + (s.of ?? '未知') + ' 篇 · 高 ' + (s.high ?? '未知') + ' / 低 ' + (s.low ?? '未知');
  }
  return due;
}
// A conflict holds back the whole candidate. No title/slot/alias guesses.
export function preflight(inputs) {
  const records = [],
    issues = [],
    drafts = new Map(),
    progress = new Map(),
    samples = new Map();
  function index(map, key, value) {
    const items = map.get(key) || [];
    if (!items.some((i) => JSON.stringify(i) === JSON.stringify(value))) items.push(value);
    map.set(key, items);
  }
  for (const { file, data } of inputs) {
    const path = file.replaceAll('\\', '/');
    if (path.endsWith('due-samples.json')) {
      for (const [id, s] of Object.entries(data)) if (s?.account) index(samples, identity(s.account, id), s);
    } else if (data.articles && ('V字' in data.articles || 'Z极客' in data.articles)) {
      for (const account of ['V字', 'Z极客'])
        for (const [id, p] of Object.entries(data.articles[account] || {})) index(progress, identity(account, id), p);
    } else {
      const state = /(?:^|\/)state\.json$/.test(path);
      const dated = path.match(/(?:^|\/)(\d{4}-\d\d-\d\d)(?:\/([^/]+))?\/state\.json$/);
      const entries = state
        ? Object.entries(data).flatMap(([slot, v]) =>
            extract(v).map((r) => ({
              ...(dated ? { source_date: dated[1] } : {}),
              ...(dated?.[2] ? { source_batch: dated[2] } : {}),
              source_key: slot,
              ...r,
            })),
          )
        : extract(data);
      if (!entries.length) issues.push({ file, reason: '没有可识别的交稿记录' });
      for (const r of entries) {
        if (!['V字', 'Z极客'].includes(r.account) || typeof r.pgc_id !== 'string' || !r.pgc_id.trim()) {
          issues.push({ file, slot: r.source_key, reason: '待核实账号或字符串编号' });
          continue;
        }
        index(drafts, identity(r.account, r.pgc_id), r);
      }
    }
  }
  const visited = new Set();
  for (const [key, group] of drafts) {
    const [r] = group;
    const target = identity(r.account, r.final_pgc_id || r.pgc_id);
    const pp = progress.get(target) || [],
      ss = samples.get(target) || [];
    visited.add(target);
    const issue = (reason) => issues.push({ account: r.account, pgc_id: r.pgc_id, reason });
    if (group.length !== 1 || pp.length > 1 || ss.length > 1) {
      issue('待核实重复交稿、进度或采样');
      continue;
    }
    const [p] = pp,
      [s] = ss;
    if (p) {
      if (
        ['source_date', 'source_batch', 'source_key', 'website_article_id'].some((k) => p[k] && r[k] && p[k] !== r[k])
      ) {
        issue('待核实来源日期、批次、稿位或文章编号');
        continue;
      }
      if (p.website_article_id) r.website_article_id = p.website_article_id;
      if (s) {
        const due = dueEvidence(p, s);
        if (!due) {
          issue('待核实满期时间或快照关联');
          continue;
        }
        r.due = due;
      } else if (p.website_snapshot_id) issue('缺少满期文件');
    } else if (s) {
      issue('缺少同账号进度核对');
      continue;
    }
    records.push(r);
  }
  for (const k of new Set([...progress.keys(), ...samples.keys()]))
    if (!visited.has(k)) {
      const [account, pgc_id] = JSON.parse(k);
      issues.push({ account, pgc_id, reason: '缺少交稿记录或需明确换号' });
    }
  return { records, issues };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv.includes('--apply'),
    offline = process.argv.includes('--offline'),
    url = process.env.WRITER_ORIGIN;
  const files = process.argv.slice(2).filter((i) => !['--apply', '--offline'].includes(i));
  if (!files.length || (offline && apply)) throw Error('请提供文件，离线预检不能写入');
  if (
    !offline &&
    (!url || !process.env.ERHA_TOKEN || new URL(url).protocol !== 'https:' || new URL(url).origin !== url)
  )
    throw Error('需要 HTTPS WRITER_ORIGIN 和 ERHA_TOKEN，或用 --offline 离线核对');
  const { records, issues } = preflight(
    await Promise.all(files.map(async (file) => ({ file, data: JSON.parse(await readFile(file, 'utf8')) }))),
  );
  if (issues.length || !records.length) process.exitCode = 1;
  for (const issue of issues) console.log(JSON.stringify(issue));
  if (offline) console.log(JSON.stringify({ mode: 'offline', records }));
  else if (!apply || !issues.length)
    for (const record of records) {
      const res = await fetch(url + '/api/v1/review/writers', {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + process.env.ERHA_TOKEN,
          Origin: url,
          'X-Public-Business': '1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ record, apply }),
      });
      const { data, error } = await res.json();
      console.log(JSON.stringify({ account: record.account, id: record.pgc_id, ...data, error: error?.message }));
      if (!res.ok || data?.conflicts.length) process.exitCode = 1;
      if ([401, 403, 429].includes(res.status)) throw Error('权限或限流，请停止后检查');
      await wait(1100);
    }
}
