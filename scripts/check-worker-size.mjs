// 合并前就查 Worker 多大。#608 合并后才发现超过发布程序的上限，网站 363 因此没发出去。
import {appendFile,readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// 和 .github/scripts/cloudflare-publish.mjs、scripts/deploy-review.mjs 的 INVALID_WORKER_BYTES 是同一条线。
export const rawLimit=10*1024*1024;
// Cloudflare 从 2026-09-04 起不再限制压缩后大小（免费版也是）。这条是我们自己留的线，沿用原来的 3 MiB。
export const gzipLimit=3*1024*1024;
// 几个 PR 各自检查都过，合在一起仍可能超，所以快到线时先提醒。
export const lowRoom=512*1024;

const n=value=>value.toLocaleString('en-US');
export function sizeReport(raw,gzip) {
  const rows=[['未压缩',raw,rawLimit],['压缩后（gzip）',gzip,gzipLimit]];
  return {
    ok:raw>0&&rows.every(([,size,limit])=>size<=limit),
    low:rawLimit-raw<lowRoom,
    lines:rows.map(([name,size,limit])=>`Worker ${name}：${n(size)} 字节，上限 ${n(limit)}，`+
      (size<=limit?`还剩 ${n(limit-size)}`:`超出 ${n(size-limit)}`))
  };
}
export async function checkWorkerSize(file) {
  const bytes=await readFile(file);
  return sizeReport(bytes.length,gzipSync(bytes).length);
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const file=process.argv[2]||fileURLToPath(new URL('../dist/server/index.js',import.meta.url));
  const report=await checkWorkerSize(file);
  console.log(report.lines.join('\n'));
  if(process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY,report.lines.map(line=>'- '+line).join('\n')+'\n');
  if(!report.ok) {
    console.error('::error::Worker 超过上限，合并后会发布不出去。先瘦身，不要放宽发布程序的上限。');
    process.exitCode=1;
  }else if(report.low)console.log('::warning::Worker 未压缩大小离上限不到 512 KiB，几个 PR 合在一起可能超。');
}
