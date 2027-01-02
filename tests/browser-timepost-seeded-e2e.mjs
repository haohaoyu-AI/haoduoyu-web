// Round 287 #666 有稿实测（真实本地 Worker + 普通登录无 MCP + 单封新周卡 + 静态 CSS 零 CSP + 双独立会话并发通知恰好 1 次）
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import worker from '../dist/server/index.js';
import { fixture } from './harness.mjs';

const require = createRequire(import.meta.url);
const pwPath = process.env.PLAYWRIGHT || '/var/lib/orca-mobile/.local/tools/pwnode/node_modules/playwright';
const { chromium } = require(pwPath);

async function run() {
  const cleanups = [];
  const t = { after(fn) { cleanups.push(fn); } };
  const app = await fixture(t);
  const sess = await app.login();
  const owner = (await app.request('/api/v1/auth/me', { session: sess })).data.id;

  const env = {
    DB: app.db,
    SITE_ORIGIN: '',
    LOGIN_REQUIRED: '1',
    PUBLIC_BUSINESS_MODE: '1',
    PUBLIC_BUSINESS_USER_ID: owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS: '[]',
    DAILY_NOTES_OWNER_ID: owner,
    MEMOS_OWNER_ID: owner,
    RECORDING_LIBRARY: '1',
    DIARY_PAGE: '1',
    HISTORY_RECORDINGS: '1',
  };

  let origin = '';
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', origin);
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      }
      env.SITE_ORIGIN = origin;
      const wReq = new Request(url.toString(), {
        method: req.method,
        headers,
        ...(body && !['GET', 'HEAD'].includes(req.method) ? { body } : {}),
      });
      const wRes = await worker.fetch(wReq, env, { waitUntil() {} });
      res.writeHead(wRes.status, Object.fromEntries(wRes.headers.entries()));
      res.end(Buffer.from(await wRes.arrayBuffer()));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String(err?.stack || err));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;

  const authHeaders = { Cookie: sess.cookie, 'X-CSRF-Token': sess.csrfToken, Origin: origin };
  const api = async (path, method = 'GET', body = null) => {
    const r = await fetch(origin + '/api/v1' + path, {
      method,
      headers: { ...authHeaders, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };

  try {
    const nowTs = Date.now();
    const sundayPayload = JSON.stringify({
      date: '2026-12-27',
      text: '周日23:48完成日记整理，准备迎接新一周。',
      version: 1,
      updated_at: Date.parse('2026-12-27T23:48:00+08:00'),
    });
    await app.db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,status,response_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(`diary-input:${owner}`, 'day-line:2026-12-27', 'seed-sunday', 200, sundayPayload, nowTs).run();

    const week = '2026-12-21';
    const weekPayload = JSON.stringify({
      week,
      markdown: '## 本周回顾\n\n周日 23:48 日记落盘后，周一上午准时送达这封周来信。',
      version: 1,
    });
    await app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(`weekly:${owner}:${week}:000000000001`, `user:${owner}`, 'diary.weekly', week, weekPayload, nowTs).run();

    const wCheck = await api(`/assistant/weekly?week=${week}`);
    assert.equal(wCheck.status, 200);
    assert.ok(wCheck.json?.data?.markdown?.includes('周日 23:48'), '真实 weekly 接口必须返回合成周报');

    const browser = await chromium.launch({ headless: true });
    const shotsDir = `${process.env.HOME}/private/round287/screenshots`;
    await mkdir(shotsDir, { recursive: true });

    try {
      const openDiaryFromHome = async (viewport, label, perm = 'granted') => {
        const ctx = await browser.newContext({ viewport });
        await ctx.addInitScript(({ permission }) => {
          window.__notifs = [];
          class FakeNotification {
            constructor(title, opts) { window.__notifs.push({ title, body: opts?.body || '', tag: opts?.tag || '' }); }
          }
          FakeNotification.permission = permission;
          FakeNotification.requestPermission = async () => permission;
          window.Notification = FakeNotification;
        }, { permission: perm });
        const [name, ...rest] = sess.cookie.split('=');
        await ctx.addCookies([{ name, value: rest.join('='), url: origin }]);
        const page = await ctx.newPage();
        const errors = [];
        const badApi = [];
        const cspErrors = [];
        page.on('pageerror', e => errors.push(String(e)));
        page.on('console', m => {
          if (m.type() === 'error' && /Content Security Policy|CSP/i.test(m.text())) cspErrors.push(m.text());
        });
        page.on('response', r => {
          if (r.url().includes('/api/v1/assistant/') && r.status() >= 400) {
            badApi.push(`${r.status()} ${r.url()}`);
          }
        });
        await page.goto(origin + '/', { waitUntil: 'networkidle' });
        await page.locator('[data-nav=diary]:visible').first().click();
        await page.waitForSelector('#diary', { timeout: 10000 });
        await page.waitForSelector('.tp-tile', { timeout: 10000 });
        await page.waitForTimeout(700);
        return { ctx, page, errors, badApi, cspErrors, label };
      };

      // 1. 两独立会话同时进入：单封新周卡，合计系统通知必须恰好 1 次且仅隐私通用文案
      const [wide, narrow] = await Promise.all([
        openDiaryFromHome({ width: 1280, height: 800 }, 'wide', 'granted'),
        openDiaryFromHome({ width: 390, height: 844 }, 'narrow', 'granted'),
      ]);

      await wide.page.screenshot({ path: `${shotsDir}/g-418-timepost-wide.png` });
      await narrow.page.screenshot({ path: `${shotsDir}/g-418-timepost-narrow.png` });

      const wideCards = await wide.page.locator('.tp-tile').count();
      const narrowCards = await narrow.page.locator('.tp-tile').count();
      assert.equal(wideCards, 1, `单封新周卡宽屏应展示 1 张，实际 ${wideCards}`);
      assert.equal(narrowCards, 1, `单封新周卡窄屏应展示 1 张，实际 ${narrowCards}`);

      const tileStyle = await wide.page.locator('.tp-tile').first().evaluate(el => {
        const cs = getComputedStyle(el);
        return { position: cs.position, borderRadius: cs.borderRadius, display: cs.display };
      });
      assert.equal(tileStyle.position, 'relative', '静态 CSS .tp-tile position 必须为 relative');
      assert.equal(tileStyle.borderRadius, '14px', '静态 CSS .tp-tile borderRadius 必须为 14px');
      assert.equal(tileStyle.display, 'flex', '静态 CSS .tp-tile display 必须为 flex');
      assert.equal(wide.cspErrors.length, 0, `宽屏零 CSP 报错: ${wide.cspErrors.join('; ')}`);
      assert.equal(narrow.cspErrors.length, 0, `窄屏零 CSP 报错: ${narrow.cspErrors.join('; ')}`);

      const wideNotifs = await wide.page.evaluate(() => window.__notifs);
      const narrowNotifs = await narrow.page.evaluate(() => window.__notifs);
      const allNotifs = [...wideNotifs, ...narrowNotifs];
      assert.equal(allNotifs.length, 1, `双独立会话并发进入单封新周卡，合计通知必须恰好 1 次，实际 ${allNotifs.length}`);
      assert.ok(!allNotifs[0].title.includes('23:48') && !allNotifs[0].body.includes('23:48') && !allNotifs[0].body.includes('回顾'),
        `通知文案必须仅隐私通用文案，不得泄露正文: ${JSON.stringify(allNotifs[0])}`);

      // 2. 拆开阅读 -> 收起 -> 重读 -> 另一端刷新同步 .tp-read 且不再提醒
      await wide.page.locator('.tp-tile').first().click();
      await wide.page.waitForSelector('.tp-stage', { timeout: 5000 });
      await wide.page.screenshot({ path: `${shotsDir}/g-418-timepost-reader.png` });
      const readerText = await wide.page.locator('.tp-stage').first().innerText();
      assert.ok(readerText.includes('回顾'), '阅读器应显示真实周报内容');
      await wide.page.locator('[data-tp-close]').first().click();
      await wide.page.waitForTimeout(300);
      await wide.page.locator('.tp-tile').first().click();
      await wide.page.waitForSelector('.tp-stage', { timeout: 5000 });
      await wide.page.locator('[data-tp-close]').first().click();
      await wide.page.waitForTimeout(300);

      await narrow.page.reload({ waitUntil: 'networkidle' });
      await narrow.page.locator('[data-nav=diary]:visible').first().click();
      await narrow.page.waitForSelector('.tp-tile.tp-read', { timeout: 10000 });
      await narrow.page.waitForTimeout(400);
      await narrow.page.screenshot({ path: `${shotsDir}/g-418-timepost-narrow-read.png` });
      const afterReadNotifs = await narrow.page.evaluate(() => window.__notifs.length);
      assert.equal(afterReadNotifs, 0, '刷新已读后不得再次提醒');

      // 3. 拒绝权限后，新月卡到账通知计数必须为 0
      const month = '2026-12';
      const monthPayload = JSON.stringify({ month, markdown: '## 十二月小结\n\n月报正文。', version: 1 });
      await app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
        .bind(`monthly:${owner}:${month}:000000000001`, `user:${owner}`, 'diary.monthly', month, monthPayload, nowTs).run();
      const deniedSess = await openDiaryFromHome({ width: 1280, height: 800 }, 'denied', 'denied');
      const deniedNotifs = await deniedSess.page.evaluate(() => window.__notifs.length);
      assert.equal(deniedNotifs, 0, '系统通知权限被拒绝时通知计数必须为 0');
      await deniedSess.ctx.close();

      assert.equal(wide.errors.length, 0, `宽屏零 pageerror: ${wide.errors.join('; ')}`);
      assert.equal(narrow.errors.length, 0, `窄屏零 pageerror: ${narrow.errors.join('; ')}`);
      assert.equal(wide.badApi.length, 0, `宽屏无 assistant 4xx/5xx: ${wide.badApi.join('; ')}`);
      assert.equal(narrow.badApi.length, 0, `窄屏无 assistant 4xx/5xx: ${narrow.badApi.join('; ')}`);

      console.log('R287_TIMEPOST_SEEDED_E2E_OK', {
        wideCards,
        narrowCards,
        tileStyle,
        totalNotifs: allNotifs.length,
        privacyNotice: allNotifs[0],
        afterReadNotifs,
        deniedNotifs,
      });

      await wide.ctx.close();
      await narrow.ctx.close();
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
    for (const fn of cleanups.reverse()) await fn();
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
