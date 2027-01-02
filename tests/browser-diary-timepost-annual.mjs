// 宽窄屏浏览器走查（#665 年度草稿）：从应用首页进入 #diary，不注入 opts.yearly，
// 直接经真实后端 yearly() 处理器按需读取 /assistant/yearly?year=2026，验证：
// 1. 元旦首次拆信翻页、收起重读防重；2. 空稿不弹；3. 跨账号拒绝；4. 无全年日记全量加载。
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { createRequire } from 'node:module';
import { yearly, timepostState } from '../src/diary-weekly.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const root = resolve(new URL('../', import.meta.url).pathname);
const shotsDir = process.env.SHOTS || '';
const mime = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

// 本地合成 audit 表（模拟真实 D1 matrix_audit，按账号 userId 隔离）
const rows = new Map();
let metaRev = 1;
rows.set('yearly:101:2026:000000000001', {
  id: 'yearly:101:2026:000000000001',
  detail_json: JSON.stringify({
    year: '2026',
    version: 1,
    markdown: '## 壹 · 合成足迹\n\n第一页合成年度内容。\n\n---\n\n## 贰 · 合成原话\n\n> 「合成年度原话。」\n\n—— 小鱼 于元旦',
  }),
});

const fakeDb = {
  prepare(sql) {
    let bound = [];
    const run = () => {
      if (sql.includes('FROM matrix_control')) return { first: { revision: metaRev } };
      if (sql.startsWith('UPDATE matrix_control')) { metaRev++; return { meta: { changes: 1 } }; }
      if (sql.includes('SELECT detail_json FROM matrix_audit WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1')) {
        const [lo, hi] = bound;
        const m = [...rows.values()].filter(r => r.id >= lo && r.id < hi).sort((a, b) => b.id.localeCompare(a.id));
        return { first: m[0] || null };
      }
      if (sql.includes('INSERT INTO matrix_audit')) {
        rows.set(bound[0], { id: bound[0], detail_json: bound[4] });
        return { meta: { changes: 1 } };
      }
      return { first: null, results: [] };
    };
    const stmt = { bind(...a) { bound = a; return stmt; }, first: async () => run().first, all: async () => ({ results: [] }), run: async () => run(), _exec: run };
    return stmt;
  },
  async batch(stmts) { return stmts.map(s => s._exec()); },
};

const appHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>好多鱼 · 年度草稿首页入口</title>
<style>body{margin:0;padding:16px;background:#fff;font:14px/1.6 system-ui,sans-serif}main{max-width:860px;margin:0 auto}nav{display:flex;gap:12px;margin-bottom:14px}</style>
</head><body>
<nav><a href="#home" id="nav-home">首页</a><a href="#diary" id="nav-diary">日记</a></nav>
<main id="app"></main>
<script type="module">
import { wireDiaryTimepost } from '/web/diary-timepost.mjs';
const fetcher = async (path, init = {}) => {
  const res = await fetch('/api' + path, {
    method: init.method || 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Synth-User': window.__user || '101' },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return (await res.json()).data;
};
window.__wire = wireDiaryTimepost(document, () => ({
  nowMs: Date.parse('2027-01-01T09:00:00+08:00'),
  fetcher,
  skipPermissionPrompt: true,
}));
const app = document.getElementById('app');
function renderRoute() {
  if (location.hash !== '#diary') { app.innerHTML = '<section id="home-view"><h1>首页</h1></section>'; return; }
  app.innerHTML = '<section id="diary" data-mode="list"><div class="dj-timepost-slot" data-dj-slot="timepost" data-dj-timepost></div><div class="dj-results"></div></section>';
  const diary = document.getElementById('diary');
  diary.dispatchEvent(new CustomEvent('diary:mounted', {
    bubbles: true,
    detail: { root: diary, owner: 'synth-' + (window.__user || '101'), today: '2027-01-01', month: 'recent', mode: 'list' },
  }));
}
window.addEventListener('hashchange', renderRoute);
renderRoute();
</script></body></html>`;

const apiLog = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': mime['.html'] }); res.end(appHtml); return;
  }
  if (url.pathname.startsWith('/api/assistant/')) {
    apiLog.push(url.pathname + url.search);
    const uid = Number(req.headers['x-synth-user'] || 101);
    const grant = { userId: uid, session: 'sess-' + uid };
    const subPath = url.pathname.replace('/api', '') + url.search;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const wReq = new Request('https://local.test' + subPath, {
      method: req.method,
      headers: req.headers['content-type'] ? { 'Content-Type': req.headers['content-type'] } : {},
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    if (url.pathname === '/api/assistant/yearly') {
      const r = await yearly(fakeDb, wReq, grant);
      res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(await r.text()); return;
    }
    if (url.pathname === '/api/assistant/timepost-state') {
      const r = await timepostState(fakeDb, wReq, grant);
      res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(await r.text()); return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ data: { version: 0, markdown: '' } })); return;
  }
  if (url.pathname.startsWith('/web/') || url.pathname.startsWith('/shared/')) {
    try {
      const data = await readFile(resolve(root, '.' + url.pathname));
      res.writeHead(200, { 'Content-Type': mime[extname(url.pathname)] || 'application/octet-stream' });
      res.end(data); return;
    } catch { /* 404 */ }
  }
  res.writeHead(404); res.end('not found');
});

await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

let browser;
try {
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  browser = await chromium.launch();

  for (const [label, width, height] of [['wide', 1280, 800], ['narrow', 390, 844]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));

    // 1. 账号 101（有年稿）：从首页进入 #diary -> 自动读取 /assistant/yearly?year=2026
    await page.goto(origin + '#home', { waitUntil: 'networkidle' });
    await page.click('#nav-diary');
    await page.waitForSelector('.tp-tile.tp-year');
    assert.ok(apiLog.some(p => p === '/api/assistant/yearly?year=2026'), '应按需请求 /assistant/yearly?year=2026');
    assert.ok(!apiLog.some(p => p.includes('/assistant/days')), '禁止触发全年日记或 /assistant/days 加载');

    if (shotsDir) await page.screenshot({ path: resolve(shotsDir, `annual-${label}-home.png`), fullPage: true });

    // 2. 宽屏（设备 1 首次打开）：元旦拆信 -> 翻页 1/2 -> 2/2 -> 收起重读并写入跨端状态；
    //    窄屏（设备 2 同账号）：自动同步跨端已读状态，不再重复弹首次拆信，直接进入翻页重读。
    if (label === 'wide') {
      await page.click('.tp-tile.tp-year');
      await page.waitForSelector('.tp-stage.tp-greet');
      if (shotsDir) await page.screenshot({ path: resolve(shotsDir, `annual-${label}-greet.png`), fullPage: true });
      await page.click('.tp-goldbtn');
    } else {
      await page.waitForSelector('.tp-tile.tp-year.tp-read');
      await page.click('.tp-tile.tp-year');
    }
    await page.waitForSelector('.tp-page');
    assert.ok((await page.textContent('.tp-pnav')).includes('1 / 2'));
    await page.click('[data-tp-page="1"]');
    assert.ok((await page.textContent('.tp-pnav')).includes('2 / 2'));
    await page.click('[data-tp-close]');
    await page.waitForSelector('.tp-tile.tp-year.tp-read');
    assert.ok((await page.textContent('.tp-tile.tp-year .tp-action')).includes('再次阅读'));
    assert.equal(errors.length, 0);
    await ctx.close();
  }

  // 3. 账号 202（无年稿 / 跨账号隔离）：空稿不弹，绝看不到账号 101 的年稿
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const page2 = await ctx2.newPage();
  await page2.addInitScript(() => { window.__user = '202'; });
  await page2.goto(origin + '#home', { waitUntil: 'networkidle' });
  await page2.click('#nav-diary');
  await page2.waitForTimeout(300);
  assert.equal(await page2.locator('.tp-tile.tp-year').count(), 0, '空稿或跨账号不得弹出年卡');
  await ctx2.close();

  console.log('browser-diary-timepost-annual (real yearly route & home entry): passed');
} finally {
  if (browser) await browser.close();
  server.close();
}
