import {reviewPromptVersionsMigrationTag,validateReviewPromptVersionsMigrationSource} from './migration-contract.mjs';
import {openaiReviewMigrationTag,validateOpenaiReviewMigrationSource} from './migration-contract.mjs';
import { readFile,writeFile,mkdir,rm,cp } from 'node:fs/promises';
import { resolve,dirname,relative } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { frontendBundle } from './frontend-build.mjs';
import { cloudflareConfig } from './cloudflare-config.mjs';
import {workerBuildOptions} from './worker-build.mjs';
import {articleMigrationTag,validateMigrationSource,labelMigrationTag,validateLabelMigrationSource,labelSetsMigrationTag,validateLabelSetsMigrationSource,labelArchivesMigrationTag,validateLabelArchivesMigrationSource,aiReportsMigrationTag,validateAiReportsMigrationSource} from './migration-contract.mjs';
import {buildStampedShell} from './service-worker-build.mjs';
import {reviewMigrationTag,validateReviewMigrationSource,reviewAttributionMigrationTag,validateReviewAttributionMigrationSource,reviewResourcesMigrationTag,validateReviewResourcesMigrationSource,reviewLegacyExtensionsMigrationTag,validateReviewLegacyExtensionsMigrationSource,reviewDraftStatusMigrationTag,validateReviewDraftStatusMigrationSource,reviewArchiveMigrationTag,validateReviewArchiveMigrationSource} from './migration-contract.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const publicRoot=resolve(root,'public'),dist=resolve(root,'dist');
const args=process.argv.slice(2);
assert.ok(args.length<=1&&(!args.length||/^--target=(platform|cloudflare)$/.test(args[0])),
  'Usage: node scripts/build.mjs [--target=platform|--target=cloudflare]');
const target=args[0]?.slice('--target='.length)||'platform';
const runtime=JSON.parse(await readFile(resolve(root,'runtime.json'),'utf8'));
const standalone=target==='cloudflare'?cloudflareConfig(runtime,process.env):null;
await writeFile(resolve(publicRoot,'app.js'),await frontendBundle(root));
const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',json:'application/json; charset=utf-8',svg:'image/svg+xml',txt:'text/plain; charset=utf-8',webmanifest:'application/manifest+json; charset=utf-8'};
const assets={};
for(const name of ['index.html','app.js','tinyasr-local.html','tinyasr-local.js','tinyasr-local.css','tinyasr-engine-worker.js','tinyasr-license.txt','native-record-pcm.js','skin-init.js','tokens.css','style.css','memos.css','glass.css','workbench.css','review.css','mobile.css','sw-update.css','offline.css','manifest.webmanifest','openapi.json','favicon.svg','robots.txt','llms.txt']) {
  assets[name]={type:types[name.split('.').at(-1)],content:await readFile(resolve(publicRoot,name),'utf8')};
}
for (const name of ['icon-192.png', 'icon-512.png']) {
  assets[name] = {type:'image/png', encoding:'base64', content:(await readFile(resolve(publicRoot,name))).toString('base64')};
}
// 四态、两个版本的入口和三个独立头像均需嵌入 Worker，旧缓存页面继续使用第一版入口。
for (const name of ['buddy-rest-1.webp', 'buddy-aya-1.webp', 'buddy-erha-1.webp', 'buddy-both-1.webp',
  'buddy-thumb-1.webp', 'buddy-thumb-2.webp', 'buddy-avatar-aya.webp', 'buddy-avatar-erha.webp',
  'buddy-avatar-shutong.webp']) {
  assets[name] = {type:'image/webp', encoding:'base64', content:(await readFile(resolve(publicRoot,name))).toString('base64')};
}
assets['api-docs']={type:types.html,content:await readFile(resolve(publicRoot,'api-docs.html'),'utf8')};
assets.privacy={type:types.html,content:await readFile(resolve(publicRoot,'privacy.html'),'utf8')};
const shell=buildStampedShell({indexHtml:assets['index.html'].content,
  swSource:await readFile(resolve(publicRoot,'sw.js'),'utf8'),
  assets:Object.fromEntries(Object.entries(assets).filter(([name])=>(name.endsWith('.css')&&name!=='tinyasr-local.css')||
    ['app.js','native-record-pcm.js','skin-init.js','favicon.svg','manifest.webmanifest'].includes(name)).map(([name,asset])=>['/'+name,asset.content]))});
assets['index.html'].content=shell.indexHtml;assets['sw.js']={type:types.js,content:shell.swSource};
await writeFile(resolve(publicRoot,'index.html'),shell.indexHtml);
await writeFile(resolve(publicRoot,'sw.js'),shell.swSource);
for(const asset of Object.values(assets)) {
  const bytes=Buffer.from(asset.content,asset.encoding || 'utf8');
  asset.etag='\"'+createHash('sha256').update(bytes).digest('hex')+'\"';
  asset.length=bytes.length;
}
await writeFile(resolve(root,'src/assets.generated.mjs'),'export const assets='+JSON.stringify(assets)+';\n');
if(target==='platform') {
  const manifest=JSON.parse(await readFile(resolve(root,'.openai/hosting.json'),'utf8'));
  if(manifest.project_id) {
    assert.match(manifest.project_id,/^appgprj_/);
    assert.notEqual(manifest.project_id,'appgprj_6ac1907e61a48191a067ce3c30b21265','This standalone project must not target the preserved old site');
  }
  assert.equal(manifest.d1,'DB');assert.equal(manifest.r2,null);assert.ok(!manifest.static);
}
const journal=JSON.parse(await readFile(resolve(root,'drizzle/meta/_journal.json'),'utf8'));
assert.deepEqual(journal.entries.map(entry=>entry.tag),['0000_lively_stellaris','0001_daily_todos','0002_todo_templates','0003_todo_recovery_preferences','0004_daily_notes',articleMigrationTag,'0006_long_term_memos','0007_work_daily_notes','0008_workbench_updates','0009_unscheduled_todos','0010_note_labels',labelMigrationTag,labelSetsMigrationTag,labelArchivesMigrationTag,aiReportsMigrationTag,reviewMigrationTag,reviewAttributionMigrationTag,reviewResourcesMigrationTag,reviewLegacyExtensionsMigrationTag,'0019_todo_notes_archives',openaiReviewMigrationTag,reviewPromptVersionsMigrationTag,'0022_daily_scores','0023_unscheduled_todo_notes','0024_review_article_diagnoses','0025_unscheduled_todo_period','0026_unscheduled_todo_recurrence','0027_unscheduled_todo_due',reviewDraftStatusMigrationTag,reviewArchiveMigrationTag,'0030_diary_titles','0031_private_one_page','0032_focus_widget_tags','0033_recordings','0034_drive_archive','0035_audit_bootstrap_index','0036_buddy_chat'],'Only reviewed migrations are allowed');
let tables=0;
for(const [idx,entry] of journal.entries.entries()) {
  assert.equal(entry.idx,idx);
  const sql=await readFile(resolve(root,'drizzle',entry.tag+'.sql'),'utf8');
  if(entry.tag==='0019_todo_notes_archives') {
    assert.deepEqual(sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean), [
      "ALTER TABLE `matrix_todos` ADD `note` text NOT NULL DEFAULT '';",
      'ALTER TABLE `matrix_todo_templates` ADD `archived_at` text;'
    ]);
    continue;
  }
  if(entry.tag==='0027_unscheduled_todo_due') {
    assert.equal(sql.trim(),"ALTER TABLE `matrix_unscheduled_todos` ADD `due_date` text CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]');");
    continue;
  }
  if(entry.tag==='0026_unscheduled_todo_recurrence') {
    assert.equal(sql.trim(),"ALTER TABLE `matrix_unscheduled_todos` ADD `recurrence` text CHECK (recurrence IS NULL OR recurrence IN ('week','month'));");
    continue;
  }
  if(entry.tag==='0025_unscheduled_todo_period') {
    assert.equal(sql.trim(),"ALTER TABLE `matrix_unscheduled_todos` ADD `period` text CHECK (period IS NULL OR period GLOB '[0-9][0-9][0-9][0-9]-W[0-9][0-9]' OR period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]');");
    continue;
  }
  if(entry.tag==='0023_unscheduled_todo_notes') {
    assert.equal(sql.trim(),"ALTER TABLE `matrix_unscheduled_todos` ADD `note` text NOT NULL DEFAULT '';");
    continue;
  }
  if(entry.tag===reviewPromptVersionsMigrationTag) { validateReviewPromptVersionsMigrationSource(entry.tag,sql); tables++; continue; }
  if(entry.tag===openaiReviewMigrationTag) { validateOpenaiReviewMigrationSource(entry.tag,sql); tables+=2; continue; }
  if(entry.tag===reviewResourcesMigrationTag) { validateReviewResourcesMigrationSource(entry.tag,sql); tables+=4; continue; }
  if(entry.tag===reviewArchiveMigrationTag) { validateReviewArchiveMigrationSource(entry.tag,sql); tables+=6; continue; }
  if(entry.tag===reviewDraftStatusMigrationTag) { validateReviewDraftStatusMigrationSource(entry.tag,sql); continue; }
  if(entry.tag===reviewLegacyExtensionsMigrationTag) { validateReviewLegacyExtensionsMigrationSource(entry.tag,sql); continue; }
  if(entry.tag===reviewAttributionMigrationTag) { validateReviewAttributionMigrationSource(entry.tag,sql); continue; }
  if(entry.tag===reviewMigrationTag) { validateReviewMigrationSource(entry.tag,sql); tables+=4; continue; }
  if(entry.tag===aiReportsMigrationTag) { validateAiReportsMigrationSource(entry.tag,sql); tables++; continue; }
  if(entry.tag===labelMigrationTag) { validateLabelMigrationSource(entry.tag,sql); tables++; continue; }
  if(entry.tag===labelSetsMigrationTag) { validateLabelSetsMigrationSource(entry.tag,sql); tables++; continue; }
  if(entry.tag===labelArchivesMigrationTag) { validateLabelArchivesMigrationSource(entry.tag,sql); tables++; continue; }
  if(idx===5) {
    validateMigrationSource(entry.tag,sql);
    assert.equal(entry.tag,articleMigrationTag);
    continue; // The reviewed rebuild preserves 16 logical tables; its temporary CREATEs are not additions.
  }
  for(const statement of sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean)) {
    if(idx===3&&['ALTER TABLE `matrix_todos` ADD `deleted_at` text;',
      'ALTER TABLE `matrix_todo_template_links` ADD `created_with_todo` integer DEFAULT 1 NOT NULL;'].includes(statement)) continue;
    assert.match(statement,idx>=32?/^CREATE (?:TABLE|(?:UNIQUE )?INDEX) IF NOT EXISTS\s+`matrix_/:/^CREATE (?:TABLE|(?:UNIQUE )?INDEX)\s+`matrix_/,
      'Only matrix schema belongs in this database');
    assert.ok(!/\b(?:INSERT|DELETE|DROP|UPDATE|ALTER)\b/i.test(statement.replace(/ON (?:UPDATE|DELETE) (?:no action|cascade)/gi,'')),
      'Migrations contain no business rows or destructive changes');
    if(statement.startsWith('CREATE TABLE')) tables++;
  }
}
assert.equal(tables,57);
assert.equal(relative(root,dist),'dist','Build output must remain inside this project');
const output=target==='platform'?dist:resolve(dist,'cloudflare');
const entry=target==='platform'?resolve(output,'server/index.js'):resolve(output,'index.js');
await rm(output,{recursive:true,force:true});await mkdir(dirname(entry),{recursive:true});
await build(workerBuildOptions(root,entry));
if(target==='platform') {
  await mkdir(resolve(output,'.openai'),{recursive:true});
  await cp(resolve(root,'.openai/hosting.json'),resolve(output,'.openai/hosting.json'));
  await cp(resolve(root,'drizzle'),resolve(output,'.openai/drizzle'),{recursive:true});
  await writeFile(resolve(output,'server/wrangler.json'),JSON.stringify({name:'haoduoyu-matrix-new',main:'index.js',...runtime,d1_databases:[{binding:'DB',database_name:'site-creator-d1',database_id:'00000000-0000-4000-8000-000000000000'}]},null,2)+'\n');
} else {
  await mkdir(resolve(output,'migrations'),{recursive:true});
  for(const {tag} of journal.entries) await cp(resolve(root,'drizzle',tag+'.sql'),resolve(output,'migrations',tag+'.sql'));
  const file=standalone.configured?'wrangler.json':'wrangler.template.json';
  await writeFile(resolve(output,file),JSON.stringify(standalone.config,null,2)+'\n');
}
const worker=await import(pathToFileURL(entry).href+'?build='+Date.now());
assert.equal(typeof worker.default?.fetch,'function');
console.log(target==='platform'?`Built independent Sites Worker: DB only, ${journal.entries.length} reviewed migrations, ${tables} matrix tables, no legacy tables or R2 binding.`:
  `Built standalone Cloudflare Worker and ${journal.entries.length} reviewed migrations locally; `+(standalone.configured?'configuration supplied.':'unconfigured template only.')+' No resources created or deployed.');
