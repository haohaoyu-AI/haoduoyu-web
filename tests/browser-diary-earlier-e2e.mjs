// 完整 Worker 实测：日记录音「查看更早的录音 ↓」(>30天同日多条)、月份筛选、
// 宽窄屏点指定项回听与手机返回列表仍选中原条并可见，产出双端截图。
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
    DB: app.db, SITE_ORIGIN: '', LOGIN_REQUIRED: '1', PUBLIC_BUSINESS_MODE: '1',
    PUBLIC_BUSINESS_USER_ID: owner, PUBLIC_BUSINESS_ACCOUNT_IDS: '[]',
    DAILY_NOTES_OWNER_ID: owner, MEMOS_OWNER_ID: owner,
    RECORDING_LIBRARY: '1', DIARY_PAGE: '1', HISTORY_RECORDINGS: '1',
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
        method: req.method, headers,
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
  t.after(() => new Promise(r => server.close(r)));

  const oldDay = '2025-11-10';
  const idA = '11111111-1111-4111-8111-111111111111';
  const idB = '22222222-2222-4222-8222-222222222222';
  const tA = Date.parse('2025-11-10T09:15:00+08:00');
  const tB = Date.parse('2025-11-10T21:30:00+08:00');
  const sql = `INSERT INTO matrix_recordings
    (id,user_id,mode,source,business_day,title,status,transcript,duration_ms,
     audio_store,drive_state,started_at,created_at,updated_at,version,deleted_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`;
  await app.db.prepare(sql).bind(idA, owner, 'diary', 'app', oldDay, '早间旧日记', 'done', '早上散步记录', 60000, 'none', 'none', tA, tA, tA, 1).run();
  await app.db.prepare(sql).bind(idB, owner, 'diary', 'app', oldDay, '晚间旧日记', 'done', '晚上复盘记录', 90000, 'none', 'none', tB, tB, tB, 1).run();

  // 1. 先核实入库并对当前账户可见
  const authHeaders = { Cookie: sess.cookie, 'X-CSRF-Token': sess.csrfToken, Origin: origin };
  const idxRecent = await (await fetch(origin + '/api/v1/recordings/index?mode=diary&limit=25', { headers: authHeaders })).json();
  assert.equal(idxRecent.data.items.length, 0, '默认最近30天不应包含 2025-11-10 旧日记');
  const idxEarlier = await (await fetch(origin + '/api/v1/recordings/index?mode=diary&limit=25&earlier=1', { headers: authHeaders })).json();
  assert.equal(idxEarlier.data.items.length, 2, 'earlier=1 应返回同日 2 条旧日记录音');

  const [cName, cVal] = sess.cookie.split('=');
  const cookie = { name: cName, value: cVal, url: origin };
  const shotDir = '/tmp/r287-diary-earlier-shots';
  await mkdir(shotDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  try {
    // 2. 宽屏 (1280x800)：点更早 -> 校验请求带 earlier=1 -> 2 条可见 -> 点第 2 条选中 -> 月份筛选
    const ctxWide = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctxWide.addCookies([cookie]);
    const pWide = await ctxWide.newPage();
    const indexUrls = [];
    pWide.on('request', req => { if (req.url().includes('/api/v1/recordings/index')) indexUrls.push(req.url()); });
    await pWide.goto(origin + '/?page=notes', { waitUntil: 'networkidle' });
    await pWide.locator('.library-link:visible, [data-notes-view="recordings"]:visible').first().click();
    await pWide.locator('[data-rl-action="filter"][data-mode="diary"]').waitFor({ state: 'visible', timeout: 8000 });
    await pWide.locator('[data-rl-action="filter"][data-mode="diary"]').click();
    await pWide.locator('[data-rl-action="diary-earlier"]').waitFor({ state: 'visible', timeout: 5000 });
    await pWide.locator('[data-rl-action="diary-earlier"]').click();
    await pWide.locator(`.rl-item[data-id="${idB}"]`).waitFor({ state: 'visible', timeout: 5000 });
    assert.ok(indexUrls.some(u => u.includes('mode=diary') && u.includes('earlier=1')), '点击更早后必须发出带 earlier=1 的索引请求');
    assert.equal(await pWide.locator('.rl-item').count(), 2, '宽屏点击更早后应显示同日 2 条');
    await pWide.locator(`.rl-item[data-id="${idB}"]`).click();
    await pWide.locator(`.rl-item[data-id="${idB}"].is-selected`).waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await pWide.locator(`.rl-item[data-id="${idA}"].is-selected`).count(), 0);
    await pWide.screenshot({ path: `${shotDir}/desktop-diary-earlier-selected.png` });

    // 月份筛选
    await pWide.locator('[data-rl-action="toggle-pop"][data-pop="date"]').click();
    await pWide.locator('[data-rl-action="diary-month-pick"]').click();
    await pWide.locator(`.rl-item[data-id="${idB}"]`).waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await pWide.locator('.rl-item').count(), 2, '按月份筛选应显示同日 2 条');
    await ctxWide.close();

    // 3. 窄屏 (390x844)：点更早 -> 点第 2 条进入详情 -> 点返回 -> 列表仍可见且第 2 条保持 is-selected
    const ctxMob = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctxMob.addCookies([cookie]);
    const pMob = await ctxMob.newPage();
    await pMob.goto(origin + '/?page=notes', { waitUntil: 'networkidle' });
    await pMob.locator('.library-link:visible, [data-notes-view="recordings"]:visible').first().click();
    await pMob.locator('[data-rl-action="filter"][data-mode="diary"]').waitFor({ state: 'visible', timeout: 8000 });
    await pMob.locator('[data-rl-action="filter"][data-mode="diary"]').click();
    await pMob.locator('[data-rl-action="diary-earlier"]').click();
    await pMob.locator(`.rl-item[data-id="${idB}"]`).waitFor({ state: 'visible', timeout: 5000 });
    await pMob.locator(`.rl-item[data-id="${idB}"]`).click();
    await pMob.locator('[data-rl-action="back"]').waitFor({ state: 'visible', timeout: 5000 });
    await pMob.locator('[data-rl-action="back"]').click();
    await pMob.locator(`.rl-item[data-id="${idB}"].is-selected`).waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await pMob.locator('.rl-item').count(), 2, '手机返回列表后仍可见同日 2 条');
    assert.equal(await pMob.locator(`.rl-item[data-id="${idA}"].is-selected`).count(), 0);
    await pMob.screenshot({ path: `${shotDir}/mobile-diary-earlier-back-selected.png` });
    await ctxMob.close();

    console.log('R287_DIARY_EARLIER_E2E_OK', {
      earlierRequestSent: true,
      wideCount: 2,
      mobileBackSelectedId: idB,
      shots: [`${shotDir}/desktop-diary-earlier-selected.png`, `${shotDir}/mobile-diary-earlier-back-selected.png`],
    });
  } finally {
    for (const fn of cleanups.reverse()) await fn().catch(() => {});
  }
}

run().catch(err => { console.error(err); process.exit(1); });
