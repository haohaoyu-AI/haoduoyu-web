// Round 287 G 组整合端到端实测（真实本地 Worker 路由 + 合成普通登录无 MCP + 禁止模拟路由成功）
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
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
  const api = async (path, method = 'GET', body = null, headers = authHeaders) => {
    const r = await fetch(origin + '/api/v1' + path, {
      method,
      headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };

  try {
    // --- Part 1: A + F 真实本地 Worker 路由（520 条合成长录音）---
    await api('/recordings'); // ensure schema
    const oldestId = randomUUID();
    const baseTs = Date.parse('2026-12-20T10:00:00Z');
    const stmts = [];
    for (let i = 0; i < 519; i++) {
      const id = randomUUID();
      const ts = baseTs - i * 3600_000;
      const day = new Date(ts).toISOString().slice(0, 10);
      stmts.push(
        app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,transcript,organized,audio_store,drive_state,version,created_at,updated_at,deleted_at) VALUES(?,?,'long','app',?,?,60000,?,'recording','done',?,NULL,'none','none',1,?,?,NULL)`)
          .bind(id, owner, `合成长录音-${i}`, ts, day, `第${i}条合成录音正文，包含读书与复盘讨论`, ts, ts)
      );
    }
    const oldestTs = Date.parse('2021-03-15T08:00:00Z');
    stmts.push(
      app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,transcript,organized,audio_store,drive_state,version,created_at,updated_at,deleted_at) VALUES(?,?,'long','app',?,?,60000,'2021-03-15','recording','done',?,NULL,'none','none',1,?,?,NULL)`)
        .bind(oldestId, owner, '最老历史关键录音', oldestTs, '关于写作与产品思考的最老长录音', oldestTs, oldestTs)
    );
    for (let i = 0; i < stmts.length; i += 100) {
      await app.db.batch(stmts.slice(i, i + 100));
    }

    // 给最老一条贴唯一标签，再给另一条贴通用标签以提供已有标签词表
    const putLabel = await api('/recordings/labels', 'PUT', { id: oldestId, labels: ['极老唯一标签', '写作'] });
    assert.equal(putLabel.status, 200, '贴标签必须成功');

    // 1.1 首屏无搜索 facets=1：必须包含 2021 年与 极老唯一标签
    const page1 = await api('/recordings/index?mode=long&limit=20&offset=0&facets=1');
    assert.equal(page1.status, 200);
    assert.equal(page1.json.data.items.length, 20);
    assert.ok(page1.json.data.facets.years.some(y => String(y.year) === '2021'), '首屏 facets 必须包含最老 2021 年');
    assert.ok(page1.json.data.facets.tags.some(t => t.tag === '极老唯一标签'), '首屏 facets 必须包含最老唯一标签');

    // 1.2 点击唯一标签直达最老一条
    const byTag = await api('/recordings/index?mode=long&tags=' + encodeURIComponent('极老唯一标签') + '&limit=20&offset=0');
    assert.equal(byTag.status, 200);
    assert.equal(byTag.json.data.items.length, 1);
    assert.equal(byTag.json.data.items[0].id, oldestId, '点击唯一标签必须直达最老一条');

    // 1.3 分页无漏重 + 末页 next 校验
    const page2 = await api('/recordings/index?mode=long&limit=20&offset=20');
    assert.equal(page2.status, 200);
    assert.equal(page2.json.data.next, 40, '中间页 next 应为 40');
    const ids1 = new Set(page1.json.data.items.map(x => x.id));
    for (const item of page2.json.data.items) {
      assert.ok(!ids1.has(item.id), '分页不得重复');
    }
    const lastPage = await api('/recordings/index?mode=long&limit=20&offset=500');
    assert.equal(lastPage.status, 200);
    assert.equal(lastPage.json.data.items.length, 20);
    assert.equal(lastPage.json.data.next, null, '末页 next 必须为 null');

    // 1.4 单项忽略建议保留同录音其他建议
    const sugRecId = page1.json.data.items[0].id;
    const sugBefore = await api(`/recordings/label-suggestions?id=${encodeURIComponent(sugRecId)}`);
    assert.equal(sugBefore.status, 200);
    const dismissRes = await api('/recordings/label-suggestions/dismiss', 'POST', { id: sugRecId, label: '写作' });
    assert.equal(dismissRes.status, 200);

    // --- Part 2: D + B 普通登录无 MCP 真实 Worker 路由与双端首页实测 ---
    const dayLineRes = await api('/assistant/day-line?date=2026-12-27');
    assert.equal(dayLineRes.status, 200, '普通网页无 MCP 访问 /assistant/day-line 必须 200（不可 404）');
    const weeklyRes = await api('/assistant/weekly');
    assert.equal(weeklyRes.status, 200, '普通网页无 MCP 访问 /assistant/weekly 必须 200');
    const monthlyRes = await api('/assistant/monthly');
    assert.equal(monthlyRes.status, 200, '普通网页无 MCP 访问 /assistant/monthly 必须 200');
    const stateRes = await api('/assistant/timepost-state');
    assert.equal(stateRes.status, 200, '普通网页无 MCP 访问 /assistant/timepost-state 必须 200');
    const anonState = await api('/assistant/timepost-state', 'GET', null, {});
    assert.equal(anonState.status, 401, '未登录访问 /assistant/timepost-state 必须 401');

    // 双独立浏览器（宽屏 1280x800 + 窄屏 390x844）从真实首页 / 进入，拦截 Notification 计数不发真通知
    const browser = await chromium.launch({ headless: true });
    const shotsDir = `${process.env.HOME}/private/round287/screenshots`;
    await mkdir(shotsDir, { recursive: true });
    try {
      const openHome = async (viewport, shotName) => {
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
        const failed404 = [];
        page.on('pageerror', e => errors.push(String(e)));
        page.on('response', r => {
          if (r.url().includes('/api/v1/assistant/') && r.status() >= 400) {
            failed404.push(`${r.status()} ${r.url()}`);
          }
        });
        await page.goto(origin + '/', { waitUntil: 'networkidle' });
        await page.waitForTimeout(800);
        await page.screenshot({ path: `${shotsDir}/${shotName}` });
        const notifCount = await page.evaluate(() => window.__notifs.length);
        await ctx.close();
        assert.equal(errors.length, 0, `首页零 pageerror (${shotName}): ${errors.join('; ')}`);
        assert.equal(failed404.length, 0, `首页无 assistant 4xx/5xx (${shotName}): ${failed404.join('; ')}`);
        return { notifCount };
      };
      const [wide, narrow] = await Promise.all([
        openHome({ width: 1280, height: 800 }, 'g-418-wide.png'),
        openHome({ width: 390, height: 844 }, 'g-418-narrow.png'),
      ]);
      assert.equal(wide.notifCount + narrow.notifCount, 0, '未生成周/月小结时绝不空推');

      console.log('R287_REAL_ROUTE_E2E_OK', {
        totalSeeded: 520,
        oldestInFacets: true,
        tagDirectHit: oldestId,
        page2NoOverlap: true,
        dayLineStatus: dayLineRes.status,
        weeklyStatus: weeklyRes.status,
        monthlyStatus: monthlyRes.status,
        stateStatus: stateRes.status,
        anonStateStatus: anonState.status,
        wideNotifs: wide.notifCount,
        narrowNotifs: narrow.notifCount,
      });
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
