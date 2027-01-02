// 完整 Worker + 打包首页（不进日记页、不手调函数）：
// 验证拒权 0 通知/0 请求、首访断网重连补发、双端并发授权单封合计 1 次。
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import worker from '../dist/server/index.js';
import { fixture } from './harness.mjs';

const require = createRequire(import.meta.url);
const pwPath = process.env.PLAYWRIGHT || '/var/lib/orca-mobile/.local/tools/pwnode/node_modules/playwright';
const { chromium } = require(pwPath);

async function startSeededServer(t) {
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

  const nowTs = Date.now();
  const sundayPayload = JSON.stringify({
    date: '2026-12-27', text: '周日完成日记整理。', version: 1,
    updated_at: Date.parse('2026-12-27T23:48:00+08:00'),
  });
  await app.db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,status,response_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(`diary-input:${owner}`, 'day-line:2026-12-27', 'seed-sunday', 200, sundayPayload, nowTs).run();

  const week = '2026-12-21';
  const weekPayload = JSON.stringify({ week, markdown: '## 本周回顾\n\n周一上午准时送达。', version: 1 });
  await app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(`weekly:${owner}:${week}:000000000001`, `user:${owner}`, 'diary.weekly', week, weekPayload, nowTs).run();

  const [cName, cVal] = sess.cookie.split('=');
  return { origin, cookie: { name: cName, value: cVal, url: origin } };
}

function makeInitScript(permission) {
  return ({ perm }) => {
    window.__notifs = [];
    function FakeNotif(title, opts) { window.__notifs.push({ title, body: opts?.body, tag: opts?.tag }); }
    Object.defineProperty(FakeNotif, 'permission', { get: () => perm });
    FakeNotif.requestPermission = async () => perm;
    window.Notification = FakeNotif;
  };
}

async function run() {
  const cleanups = [];
  const t = { after(fn) { cleanups.push(fn); } };
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  try {
    // 1. 拒权：首页不进日记页 -> 0 通知、0 timepost 请求
    const s1 = await startSeededServer(t);
    const ctxDenied = await browser.newContext();
    await ctxDenied.addCookies([s1.cookie]);
    await ctxDenied.addInitScript(makeInitScript('denied'), { perm: 'denied' });
    const pDenied = await ctxDenied.newPage();
    const deniedReqs = [];
    pDenied.on('request', req => { if (req.url().includes('/assistant/timepost-state') || req.url().includes('/assistant/weekly')) deniedReqs.push(req.url()); });
    await pDenied.goto(s1.origin + '/', { waitUntil: 'networkidle' });
    await pDenied.waitForTimeout(400);
    const deniedNotifs = await pDenied.evaluate(() => window.__notifs);
    assert.equal(deniedNotifs.length, 0, '拒权时不得触发任何通知');
    assert.equal(deniedReqs.length, 0, '拒权时不得发起任何 timepost 请求');
    await ctxDenied.close();

    // 2. 首访断网 -> 恢复联网 online 补发 1 次
    const ctxOff = await browser.newContext();
    await ctxOff.addCookies([s1.cookie]);
    await ctxOff.addInitScript(makeInitScript('granted'), { perm: 'granted' });
    const pOff = await ctxOff.newPage();
    let blockState = true;
    await pOff.route('**/api/v1/assistant/timepost-state', route => {
      if (blockState) return route.abort('failed');
      return route.continue();
    });
    await pOff.goto(s1.origin + '/', { waitUntil: 'networkidle' });
    await pOff.waitForTimeout(400);
    assert.equal((await pOff.evaluate(() => window.__notifs)).length, 0, '首访断网时不得发通知');
    blockState = false;
    await pOff.evaluate(() => window.dispatchEvent(new Event('online')));
    await pOff.waitForFunction(() => window.__notifs.length === 1, null, { timeout: 5000 });
    const offNotifs = await pOff.evaluate(() => window.__notifs);
    assert.equal(offNotifs.length, 1, '恢复联网后应补发 1 条通知');
    assert.equal(offNotifs[0].tag, 'weekly:2026-12-21');
    await ctxOff.close();

    // 3. 双端并发授权打开首页（不进日记页）-> 单封合计恰好 1 次
    const s2 = await startSeededServer(t);
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    await Promise.all([ctxA.addCookies([s2.cookie]), ctxB.addCookies([s2.cookie])]);
    await Promise.all([
      ctxA.addInitScript(makeInitScript('granted'), { perm: 'granted' }),
      ctxB.addInitScript(makeInitScript('granted'), { perm: 'granted' }),
    ]);
    const [pA, pB] = await Promise.all([ctxA.newPage(), ctxB.newPage()]);
    await Promise.all([
      pA.goto(s2.origin + '/', { waitUntil: 'networkidle' }),
      pB.goto(s2.origin + '/', { waitUntil: 'networkidle' }),
    ]);
    await pA.waitForTimeout(600);
    const [nA, nB] = await Promise.all([pA.evaluate(() => window.__notifs), pB.evaluate(() => window.__notifs)]);
    assert.equal(nA.length + nB.length, 1, `双端并发授权首页单封合计应为 1 次，实际 A=${nA.length}, B=${nB.length}`);
    await Promise.all([ctxA.close(), ctxB.close()]);

    console.log('R287_TIMEPOST_HOMEPAGE_E2E_OK', {
      deniedNotifs: deniedNotifs.length,
      deniedReqs: deniedReqs.length,
      offlineRecoveredNotifs: offNotifs.length,
      dualDeviceTotal: nA.length + nB.length,
    });
  } finally {
    for (const fn of cleanups.reverse()) await fn().catch(() => {});
  }
}

run().catch(err => { console.error(err); process.exit(1); });
