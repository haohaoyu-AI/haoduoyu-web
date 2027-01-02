// 真实本地 Worker + 打包后的 public/index.html & public/app.js 端到端实测（#665 年度草稿）：
// 不使用测试壳、不手动挂载、不拦截伪造接口；合成普通网页登录点击「日记」，验证：
// 1. 首开拆信翻页、收起重读、跨端防重；2. 空稿不弹；3. 未授权/跨账号拒绝；4. 无全年日记全量加载。
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import worker from '../dist/server/index.js';
import { fixture } from './harness.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const hardTimeout = setTimeout(() => { console.error('real-worker-annual-e2e: TIMEOUT'); process.exit(1); }, 120000);
hardTimeout.unref();
const root = resolve(new URL('../', import.meta.url).pathname);
const shotsDir = process.env.SHOTS || '';
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
};

const requestLog = [];
let env;
const server = http.createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, env.SITE_ORIGIN);
    if (url.pathname.startsWith('/api/')) requestLog.push(`${incoming.method} ${url.pathname}${url.search}`);
    const chunks = [];
    for await (const c of incoming) chunks.push(c);
    const body = Buffer.concat(chunks);
    const resp = await worker.fetch(new Request(env.SITE_ORIGIN + incoming.url, {
      method: incoming.method,
      headers: incoming.headers,
      ...(body.length ? { body } : {}),
    }), env);
    outgoing.writeHead(resp.status, Object.fromEntries(resp.headers));
    outgoing.end(Buffer.from(await resp.arrayBuffer()));
  } catch (err) {
    outgoing.writeHead(500); outgoing.end(String(err));
  }
});

await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const app = await fixture(null, { origin });
const db = app.db;
const ownerRow = await db.prepare('SELECT id, username FROM matrix_users LIMIT 1').first();
const ownerId = ownerRow.id;
env = {
  DB: db, SITE_ORIGIN: origin, LOGIN_REQUIRED: '1', PUBLIC_BUSINESS_MODE: '1',
  PUBLIC_BUSINESS_USER_ID: ownerId, DAILY_NOTES_OWNER_ID: ownerId, MEMOS_OWNER_ID: ownerId,
  PUBLIC_BUSINESS_ACCOUNT_IDS: '[]', RECORDING_LIBRARY: '1', DIARY_PAGE: '1',
  DRIVE_ARCHIVE_PRIVATE_READ: '1', DRIVE_ARCHIVE_SYNC_TOKEN: randomBytes(32).toString('hex'),
};

// 写入合成 2026 年度总结（按 #629 契约存于 matrix_audit）
await db.prepare(
  'INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)'
).bind(
  `yearly:${ownerId}:2026:000000000001`,
  `user:${ownerId}`,
  'diary.yearly',
  '2026',
  JSON.stringify({
    year: '2026',
    version: 1,
    markdown: '## 壹 · 真实Worker合成足迹\n\n第一页合成年度内容。\n\n---\n\n## 贰 · 真实Worker合成原话\n\n> 「合成年度原话。」\n\n—— 小鱼 于元旦',
  }),
  '2027-01-01T00:00:00.000Z'
).run();

// 验证未授权直接访问 /api/v1/assistant/yearly?year=2026 被拒绝（403）
const unauth = await worker.fetch(new Request(`${origin}/api/v1/assistant/yearly?year=2026`), env);
assert.ok([401, 403].includes(unauth.status), `未授权访问年度总结应返回 401/403，实际 ${unauth.status}`);

let browser;
try {
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  browser = await chromium.launch();

  // 设备 1（宽屏）：真实首页登录 -> 点击「日记」 -> 首开拆信 -> 翻页 -> 收起重读
  const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
  const page1 = await ctx1.newPage();
  const errors1 = [], cspErrors = [];
  page1.on('pageerror', e => errors1.push(String(e)));
  page1.on('console', m => { if (/Content Security Policy|Refused to apply/i.test(m.text())) cspErrors.push(m.text()); });

  await page1.goto(origin, { waitUntil: 'networkidle' });
  await page1.fill('#username', 'synthetic-admin');
  await page1.fill('#password', 'Integration-only-password-2026!');
  await page1.click('#login-form button[type=submit]');
  await page1.waitForSelector('.shell[data-user]');
  assert.equal((await ctx1.request.get(`${origin}/api/v1/assistant/yearly?year=2026`, { headers: { 'X-Diary-Owner': 'wrong-owner' } })).status(), 403);
  await page1.locator('[data-nav=diary]:visible').first().click();
  await page1.waitForSelector('.tp-tile.tp-year', { timeout: 15000 });

  // 核实真实 CSP 下静态样式生效、无 CSP 报错
  assert.equal(cspErrors.length, 0, `CSP 报错: ${cspErrors.join('; ')}`);
  const styles = await page1.evaluate(() => {
    const book = getComputedStyle(document.querySelector('.tp-book'));
    const tile = getComputedStyle(document.querySelector('.tp-tile.tp-year'));
    return { bookBg: book.backgroundColor, tileBg: tile.backgroundColor, tileRadius: tile.borderRadius };
  });
  assert.equal(styles.bookBg, 'rgb(245, 241, 232)', 'tp-book 静态背景样式未生效');
  assert.equal(styles.tileBg, 'rgb(99, 40, 33)', 'tp-tile.tp-year 静态背景样式未生效');
  assert.equal(styles.tileRadius, '14px', 'tp-tile.tp-year 圆角样式未生效');

  assert.ok(requestLog.some(r => r.includes('GET /api/v1/assistant/yearly?year=2026')), '应真实请求 /api/v1/assistant/yearly?year=2026');
  assert.ok(!requestLog.some(r => r.includes('/assistant/days')), '禁止请求 /assistant/days');
  if (shotsDir) await page1.screenshot({ path: resolve(shotsDir, 'real-worker-annual-wide-home.png'), fullPage: true });

  await page1.click('.tp-tile.tp-year');
  await page1.waitForSelector('.tp-stage.tp-greet');
  if (shotsDir) await page1.screenshot({ path: resolve(shotsDir, 'real-worker-annual-wide-greet.png'), fullPage: true });
  await page1.click('.tp-goldbtn');
  await page1.waitForSelector('.tp-page');
  assert.ok((await page1.textContent('.tp-pnav')).includes('1 / 2'));
  await page1.click('[data-tp-page="1"]');
  assert.ok((await page1.textContent('.tp-pnav')).includes('2 / 2'));
  await page1.click('[data-tp-close]');
  await page1.waitForSelector('.tp-tile.tp-year.tp-read');
  assert.ok((await page1.textContent('.tp-tile.tp-year .tp-action')).includes('再次阅读'));
  assert.equal(errors1.length, 0, `device1 pageerror: ${errors1.join('; ')}`);
  await ctx1.close();

  // 设备 2（窄屏）：独立上下文重新登录 -> 同步跨端已读状态 -> 直接进阅读器不重复弹拆信
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
  const page2 = await ctx2.newPage();
  await page2.goto(origin, { waitUntil: 'networkidle' });
  await page2.fill('#username', 'synthetic-admin');
  await page2.fill('#password', 'Integration-only-password-2026!');
  await page2.click('#login-form button[type=submit]');
  await page2.waitForSelector('.shell[data-user]');
  await page2.locator('[data-nav=diary]:visible').first().click();
  await page2.waitForSelector('.tp-tile.tp-year.tp-read', { timeout: 15000 });
  if (shotsDir) await page2.screenshot({ path: resolve(shotsDir, 'real-worker-annual-narrow-read.png'), fullPage: true });
  await page2.click('.tp-tile.tp-year');
  await page2.waitForSelector('.tp-page');
  await ctx2.close();

  // 空稿验证：删除合成年稿后重新进入日记 -> 不弹年卡
  await db.prepare('DELETE FROM matrix_audit WHERE id = ?').bind(`yearly:${ownerId}:2026:000000000001`).run();
  const ctx3 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const page3 = await ctx3.newPage();
  await page3.goto(origin, { waitUntil: 'networkidle' });
  await page3.fill('#username', 'synthetic-admin');
  await page3.fill('#password', 'Integration-only-password-2026!');
  await page3.click('#login-form button[type=submit]');
  await page3.waitForSelector('.shell[data-user]');
  await page3.locator('[data-nav=diary]:visible').first().click();
  await page3.waitForTimeout(800);
  assert.equal(await page3.locator('.tp-tile.tp-year').count(), 0, '空稿时不得弹出年卡');
  await ctx3.close();

  console.log('real-worker-annual-e2e: ALL PASSED', { yearlyCalls: requestLog.filter(r => r.includes('yearly')), stateCalls: requestLog.filter(r => r.includes('timepost-state')) });
} finally {
  if (browser) await browser.close().catch(() => {});
  server.closeAllConnections?.();
  await new Promise(r => server.close(r));
  await app.mf?.dispose?.().catch(() => {});
  clearTimeout(hardTimeout);
}
