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
const allowed =
  'account pgc_id final_pgc_id draft_version final_version title writer planned_writer writer_model kind pattern topic title_type skill image_editor reviewer delivered_at alternate_titles manual_title takeover audit risks discard_reason pending verdict basis retention'.split(
    ' ',
  );
export function extract(data) {
  const records = [];
  function visit(v) {
    if (!v || typeof v !== 'object') return;
    if (!Array.isArray(v) && ('pgc_id' in v || 'writer' in v)) {
      const r = Object.fromEntries(allowed.filter((k) => v[k] != null && v[k] !== '').map((k) => [k, v[k]]));
      if (v.initial_blocks && v.final_blocks) {
        const value = retention(v.initial_blocks, v.final_blocks);
        if (value != null) r.retention = value;
      }
      records.push(r);
    } else Object.values(v).forEach(visit);
  }
  visit(data);
  return records;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv.includes('--apply'),
    url = process.env.WRITER_ORIGIN;
  const files = process.argv.slice(2).filter((i) => i !== '--apply');
  if (
    !files.length ||
    !url ||
    !process.env.ERHA_TOKEN ||
    new URL(url).protocol !== 'https:' ||
    new URL(url).origin !== url
  )
    throw Error('需要文件、HTTPS WRITER_ORIGIN 和 ERHA_TOKEN');
  for (const file of files) {
    const records = extract(JSON.parse(await readFile(file, 'utf8')));
    if (!records.length) {
      console.error(file, '未识别交稿记录');
      process.exitCode = 1;
    }
    for (const [index, record] of records.entries()) {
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
      console.log(
        JSON.stringify({ file, index, account: record.account, id: record.pgc_id, ...data, error: error?.message }),
      );
      if (!res.ok || data?.conflicts.length) process.exitCode = 1;
      if ([401, 403, 429].includes(res.status)) throw Error('权限或限流，请停止后检查');
      await wait(1100);
    }
  }
}
