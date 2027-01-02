// Round 287 #666 有稿实测（真实本地 Worker + 普通登录无 MCP + 合成周日23:48日记/周报/月报 + 双独立会话并发）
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

  const authHeaders = {
    Cookie: sess.cookie,
    'X-CSRF-Token': sess.csrfToken,
    Origin: origin,
  };
  const api = async (path, method = 'GET', body = null) => {
    const r = await fetch(origin + '/api/v1' + path, {
      method,
      headers: { ...authHeaders, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };

  try {
    // 1. 造合成数据：周日 2026-12-27 23:48 日记（写入真实 matrix_idempotency）、
    //    以及 2026-12-21 周报与 2026-12 月报（写入真实 matrix_audit 表）
    const nowTs = Date.now();
    const sundayPayload = JSON.stringify({
      date: '2026-12-27',
      text: '周日23:48完成日记整理，准备迎接新一周。',
      version: 1,
      updated_at: Date.parse('2026-12-27T23:48:00+08:00'),
    });
    await app.db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,status,response_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(`diary-input:${owner}`, 'day-line:2026-12-27', 'seed-sunday', 200, sundayPayload, nowTs).run();
    const dayLineCheck = await api('/assistant/day-line?date=2026-12-27');
    assert.equal(dayLineCheck.status, 200, '普通登录读取周日 23:48 日记一句话总结必须 200');
    assert.ok(dayLineCheck.json?.data?.text?.includes('23:48'), '真实 day-line 接口必须返回周日 23:48 记录');
    const week = '2026-12-21';
    const month = '2026-12';
    const weekPayload = JSON.stringify({
      week,
      markdown: '## 本周回顾\n\n周日 23:48 日记落盘后，周一上午准时送达这封周来信。',
      version: 1,
    });
    const monthPayload = JSON.stringify({
      month,
      markdown: '## 十二月小结\n\n跨年之后，十二月月小结按时送达，可拆信翻页与重读。',
      version: 1,
    });
    await app.db.batch([
      app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
        .bind(`weekly:${owner}:${week}:000000000001`, `user:${owner}`, 'diary.weekly', week, weekPayload, nowTs),
      app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
        .bind(`monthly:${owner}:${month}:000000000001`, `user:${owner}`, 'diary.monthly', month, monthPayload, nowTs),
    ]);

    // 先核实真实接口都能读到有稿数据
    const wCheck = await api(`/assistant/weekly?week=${week}`);
    const mCheck = await api(`/assistant/monthly?month=${month}`);
    assert.equal(wCheck.status, 200);
    assert.ok(wCheck.json?.data?.markdown?.includes('周日 23:48'), '真实 weekly 接口必须返回合成周报');
    assert.equal(mCheck.status, 200);
    assert.ok(mCheck.json?.data?.markdown?.includes('十二月小结'), '真实 monthly 接口必须返回合成月报');

    // 2. 双独立会话从真实首页 / 进入日记页，拦截系统 Notification 计数（不发真实通知）
    const browser = await chromium.launch({ headless: true });
    const shotsDir = `${process.env.HOME}/private/round287/screenshots`;
    await mkdir(shotsDir, { recursive: true });

    try {
      const openDiaryFromHome = async (viewport, label) => {
        const ctx = await browser.newContext({ viewport });
        await ctx.addInitScript(() => {
          window.__notifs = [];
          class FakeNotification {
            constructor(title, opts) { window.__notifs.push({ title, opts }); }
          }
          FakeNotification.permission = 'granted';
          FakeNotification.requestPermission = async () => 'granted';
          window.Notification = FakeNotification;
        });
        const [name, ...rest] = sess.cookie.split('=');
        await ctx.addCookies([{ name, value: rest.join('='), url: origin }]);
        const page = await ctx.newPage();
        const errors = [];
        const badApi = [];
        page.on('pageerror', e => errors.push(String(e)));
        page.on('response', r => {
          if (r.url().includes('/api/v1/assistant/') && r.status() >= 400) {
            badApi.push(`${r.status()} ${r.url()}`);
          }
        });
        await page.goto(origin + '/', { waitUntil: 'networkidle' });
        await page.locator('[data-nav=diary]:visible').first().click();
        await page.waitForSelector('#diary', { timeout: 10000 });
        await page.waitForSelector('.tp-tile', { timeout: 10000 });
        await page.waitForTimeout(500);
        return { ctx, page, errors, badApi, label };
      };

      // 双独立会话并发打开
      const [wide, narrow] = await Promise.all([
        openDiaryFromHome({ width: 1280, height: 800 }, 'wide'),
        openDiaryFromHome({ width: 390, height: 844 }, 'narrow'),
      ]);

      await wide.page.screenshot({ path: `${shotsDir}/g-418-timepost-wide.png` });
      await narrow.page.screenshot({ path: `${shotsDir}/g-418-timepost-narrow.png` });

      const wideCards = await wide.page.locator('.tp-tile').count();
      const narrowCards = await narrow.page.locator('.tp-tile').count();
      assert.ok(wideCards >= 2, `宽屏应展示周卡与月卡，实际 ${wideCards}`);
      assert.ok(narrowCards >= 2, `窄屏应展示周卡与月卡，实际 ${narrowCards}`);

      // 验证重读：点开第一张卡 -> 验证正文 -> 收起 -> 再次点开重读
      await wide.page.locator('.tp-tile').first().click();
      await wide.page.waitForSelector('.tp-stage', { timeout: 5000 });
      await wide.page.screenshot({ path: `${shotsDir}/g-418-timepost-reader.png` });
      const readerText = await wide.page.locator('.tp-stage').first().innerText();
      assert.ok(readerText.includes('回顾') || readerText.includes('小结'), '阅读器应显示真实周/月报内容');
      await wide.page.locator('[data-tp-close]').first().click();
      await wide.page.waitForTimeout(300);
      // 再次点击重读
      await wide.page.locator('.tp-tile').first().click();
      await wide.page.waitForSelector('.tp-stage', { timeout: 5000 });
      await wide.page.locator('[data-tp-close]').first().click();
      await wide.page.waitForTimeout(300);

      // 另一端（窄屏）刷新日记页，验证跨端已读状态同步
      await narrow.page.reload({ waitUntil: 'networkidle' });
      await narrow.page.locator('[data-nav=diary]:visible').first().click();
      await narrow.page.waitForSelector('.tp-tile.tp-read', { timeout: 10000 });
      await narrow.page.screenshot({ path: `${shotsDir}/g-418-timepost-narrow-read.png` });

      // 验证切月：切到其他月份再切回，卡片不重复不丢失
      const monthBtn = wide.page.locator('.dj-month-btn, [data-dj-month], button:has-text("最近30天")').first();
      if (await monthBtn.count()) {
        await monthBtn.click();
        await wide.page.waitForTimeout(250);
        await wide.page.keyboard.press('Escape');
        await wide.page.waitForTimeout(250);
      }
      const cardsAfterSwitch = await wide.page.locator('.tp-tile').count();
      assert.equal(cardsAfterSwitch, wideCards, '切月/返回后卡片数量不得重复或丢失');

      const wideNotifs = await wide.page.evaluate(() => window.__notifs.length);
      const narrowNotifs = await narrow.page.evaluate(() => window.__notifs.length);
      const totalNotifs = wideNotifs + narrowNotifs;

      assert.equal(wide.errors.length, 0, `宽屏零 pageerror: ${wide.errors.join('; ')}`);
      assert.equal(narrow.errors.length, 0, `窄屏零 pageerror: ${narrow.errors.join('; ')}`);
      assert.equal(wide.badApi.length, 0, `宽屏无 assistant 4xx/5xx: ${wide.badApi.join('; ')}`);
      assert.equal(narrow.badApi.length, 0, `窄屏无 assistant 4xx/5xx: ${narrow.badApi.join('; ')}`);

      console.log('R287_TIMEPOST_SEEDED_E2E_OK', {
        wideCards,
        narrowCards,
        cardsAfterSwitch,
        wideNotifs,
        narrowNotifs,
        totalNotifs,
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
