import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID, randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handleContentReview} from '../src/content-review.mjs';
import {digest} from '../src/security.mjs';
import {normalizeReviewData} from '../web/core/review-data.mjs';
import {renderContentReviewContent} from '../web/pages/content-review.mjs';
import {renderWeeklyReview} from '../web/pages/review-weekly.mjs';

function fixture(t) {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON');
  t.after(() => sql.close());
  const journal = JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8'));
  for (const {tag} of journal.entries) {
    for (const statement of readFileSync(new URL('../drizzle/' + tag + '.sql', import.meta.url), 'utf8')
      .split('--> statement-breakpoint').map(value => value.trim()).filter(Boolean)) sql.exec(statement);
  }
  const db = {prepare(text) {
    let values = [];
    return {bind(...args) { values = args; return this; },
      async first() { return sql.prepare(text).get(...values) || null; },
      async all() { return {results: sql.prepare(text).all(...values)}; },
      async run() { const result = sql.prepare(text).run(...values); return {meta: {changes: Number(result.changes)}}; }};
  }, async batch(statements) {
    sql.exec('BEGIN');
    try { for (const statement of statements) await statement.run(); sql.exec('COMMIT'); }
    catch (error) { sql.exec('ROLLBACK'); throw error; }
  }};
  const owner = randomUUID(), origin = 'http://localhost';
  sql.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(owner, 'owner', 'synthetic', new Date().toISOString());
  sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
    .run(digest(randomBytes(32).toString('hex')), owner, new Date(Date.now() + 60000).toISOString());
  sql.exec('INSERT INTO matrix_control(id,initialized) VALUES(1,1)');
  const env = {DAILY_NOTES_OWNER_ID: owner, PUBLIC_BUSINESS_MODE: '1'};
  async function call(path, method = 'GET', data) {
    const headers = new Headers({Origin: origin, 'X-Public-Business': '1'});
    if (data !== undefined) headers.set('Content-Type', 'application/json');
    const request = new Request(origin + '/api/v1/review/' + path, {method, headers, body: data === undefined ? undefined : JSON.stringify(data)});
    try {
      const response = await handleContentReview(db, request, new URL(request.url).pathname.slice('/api/v1'.length), env, origin);
      return {status: response.status, ...await response.json()};
    } catch (error) {
      if (!error.status) throw error;
      return {status: error.status, error: {code: error.code, message: error.message}};
    }
  }
  return {sql, call};
}

test('content review and weekly report views follow the selected account', () => {
  const data = normalizeReviewData({
    articles: [
      {id: 'v', account: 'V字', title: 'V字专文', published_at: '2026-11-01'},
      {id: 'z', account: 'Z极客', title: 'Z极客专文', published_at: '2026-11-02'}
    ],
    reports: [
      {id: 'vr', account: 'V字', period_type: 'weekly', period_start: '2026-10-26', period_end: '2026-11-01', summary_md: 'V字周报正文。'},
      {id: 'zr', account: 'Z极客', period_type: 'weekly', period_start: '2026-10-26', period_end: '2026-11-01', summary_md: 'Z极客周报正文。'}
    ]
  });
  const view = account => ({account, secondary: 'articles', filters: {group: '@table'}, article: '', loading: false, error: '', now: '2026-11-02T04:00:00Z'});
  const z = renderContentReviewContent(data, view('Z极客'));
  assert.match(z, /Z极客专文/);
  assert.doesNotMatch(z, /V字专文/);
  const v = renderContentReviewContent(data, view('V字'));
  assert.match(v, /V字专文/);
  assert.doesNotMatch(v, /Z极客专文/);
  const weekly = account => renderWeeklyReview(data, {account, now: '2026-11-10T04:00:00Z'});
  assert.match(weekly('Z极客'), /Z极客周报正文/);
  assert.doesNotMatch(weekly('Z极客'), /V字周报正文/);
  assert.match(weekly('V字'), /V字周报正文/);
  assert.doesNotMatch(weekly('V字'), /Z极客周报正文/);
});

test('Z极客 can read and write review articles, snapshots, tags and daily reports without touching V字', async t => {
  const {sql, call} = fixture(t);
  const vArticle = randomUUID(), zArticle = randomUUID();
  const vSnapshot = randomUUID(), zSnapshot = randomUUID();
  const vReport = randomUUID(), zReport = randomUUID();
  const savedV = await call('articles/' + vArticle, 'PUT', {account: 'V字', title: 'V字原文', published_at: '2026-11-01'});
  assert.equal(savedV.status, 201);
  assert.equal(savedV.data.account, 'V字');
  const savedZ = await call('articles/' + zArticle, 'PUT', {account: 'Z极客', title: 'Z极客原文', published_at: '2026-11-02'});
  assert.equal(savedZ.status, 201, JSON.stringify(savedZ));
  assert.equal(savedZ.data.account, 'Z极客');
  assert.equal((await call('snapshots/' + vSnapshot, 'PUT', {article_id: vArticle, snapshot_date: '2026-11-02', reads: 11})).status, 201);
  assert.equal((await call('snapshots/' + zSnapshot, 'PUT', {article_id: zArticle, snapshot_date: '2026-11-03', reads: 22})).status, 201);
  const daily = {period_type: 'daily', period_start: '2026-11-02', period_end: '2026-11-02', summary_md: '一句。'};
  assert.equal((await call('reports/' + vReport, 'PUT', {...daily, account: 'V字', summary_md: 'V字日报。'})).status, 201);
  const zDaily = await call('reports/' + zReport, 'PUT', {...daily, account: 'Z极客', summary_md: 'Z极客日报。'});
  assert.equal(zDaily.status, 201, JSON.stringify(zDaily));
  assert.equal(zDaily.data.account, 'Z极客');
  const zTags = await call('ai/tags', 'PUT', {account: 'Z极客', tags: {[zArticle]: {'标题套路': '数字冲突'}}});
  assert.equal(zTags.status, 200, JSON.stringify(zTags));
  assert.equal(zTags.data.account, 'Z极客');
  assert.equal(zTags.data.tags[zArticle]['标题套路'], '数字冲突');
  assert.equal((await call('ai/tags', 'PUT', {account: 'Z极客', tags: {[vArticle]: {'标题套路': '不该写上'}}})).status, 400);

  const zArticles = await call('articles?account=' + encodeURIComponent('Z极客'));
  assert.deepEqual(zArticles.data.items.map(row => row.title), ['Z极客原文']);
  const vArticles = await call('articles?account=' + encodeURIComponent('V字'));
  assert.deepEqual(vArticles.data.items.map(row => row.title), ['V字原文']);
  assert.deepEqual((await call('snapshots?account=' + encodeURIComponent('Z极客'))).data.items.map(row => row.id), [zSnapshot]);
  assert.deepEqual((await call('snapshots?account=' + encodeURIComponent('V字'))).data.items.map(row => row.reads), [11]);
  assert.deepEqual((await call('reports?account=' + encodeURIComponent('Z极客'))).data.items.map(row => row.summary_md), ['Z极客日报。']);
  assert.deepEqual((await call('reports?account=' + encodeURIComponent('V字'))).data.items.map(row => row.summary_md), ['V字日报。']);
  assert.deepEqual((await call('ai/tags?account=' + encodeURIComponent('V字'))).data.tags, {});
  assert.equal((await call('ai/tags?account=' + encodeURIComponent('Z极客'))).data.tags[zArticle]['标题套路'], '数字冲突');

  const storedV = sql.prepare('SELECT account, title FROM matrix_review_articles WHERE id=?').get(vArticle);
  assert.equal(storedV.account, 'V字');
  assert.equal(storedV.title, 'V字原文');
  assert.equal(sql.prepare('SELECT reads FROM matrix_review_snapshots WHERE id=?').get(vSnapshot).reads, 11);
  assert.equal(sql.prepare('SELECT account, summary_md FROM matrix_review_reports WHERE id=?').get(vReport).summary_md, 'V字日报。');
});
