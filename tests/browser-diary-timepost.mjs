// 独立合成环境从应用日记入口走查（不依赖 #665）：
// 1. 通过真实路由从首页进入 #diary，经 wireDiaryTimepost 监听 diary:mounted/diary:rendered 挂载到 [data-dj-slot="timepost"]；
// 2. 接通合成 /assistant/weekly 与 /assistant/monthly 实际接口读取；
// 3. 验证周日 1 月 3 日 23:48 整理后周一 4 日上午才呈现周卡、切月与进日详情返回无漏卡无重复、隐私通知、翻页重读、授权关闭与宽窄屏布局。
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const root = resolve(new URL('../', import.meta.url).pathname);
const shotsDir = process.env.SHOTS || '';
const mime = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

const synthWeekly = {
  week: '2026-12-28',
  version: 1,
  markdown: '## 合成周小结标题\n\n这一周的合成测试正文第一段。\n\n> 「合成引用段落，用于验证书页排版。」\n\n—— 合成落款',
};
const synthMonthly = {
  month: '2026-12',
  version: 1,
  markdown: '## 合成月小结第一页\n\n十二月合成测试第一页正文。\n\n---\n\n## 合成月小结第二页\n\n十二月合成测试第二页正文。',
};

const appShellHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>好多鱼 · 应用日记入口测试</title>
<style>body{margin:0;padding:16px;background:#fff;font:14px/1.6 system-ui,sans-serif}main{max-width:860px;margin:0 auto}nav{display:flex;gap:12px;margin-bottom:14px}</style>
</head><body>
<nav><a href="#home" id="nav-home">首页</a><a href="#diary" id="nav-diary">日记</a></nav>
<main id="app"></main>
<script type="module">
import { wireDiaryTimepost } from '/web/diary-timepost.mjs';

let currentNowIso = '2027-01-04T09:00:00+08:00';
window.__setNow = (iso) => { currentNowIso = iso; };

const apiFetcher = async (path) => {
  const res = await fetch('/api' + path);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const json = await res.json();
  return json.data;
};

window.__wire = wireDiaryTimepost(document, () => ({
  nowMs: Date.parse(currentNowIso),
  sundayDiaryReady: true,
  fetcher: apiFetcher,
  skipPermissionPrompt: true,
}));

const app = document.getElementById('app');
function renderRoute() {
  if (location.hash !== '#diary') {
    app.innerHTML = '<section id="home-view"><h1>首页</h1><p>合成应用首页</p></section>';
    return;
  }
  app.innerHTML = '<section id="diary" class="dj" data-mode="list">' +
    '<div class="dj-tools" hidden></div>' +
    '<div class="dj-timepost-slot" data-dj-slot="timepost" data-dj-timepost></div>' +
    '<div class="dj-results"><p>合成日记列表</p></div>' +
    '</section>';
  const diary = document.getElementById('diary');
  diary.dispatchEvent(new CustomEvent('diary:mounted', {
    bubbles: true,
    detail: { root: diary, owner: 'synth-user', today: '2027-01-04', month: 'recent', mode: 'list' },
  }));
}
window.__emitDiary = (mode, month = 'recent') => {
  const diary = document.getElementById('diary');
  if (!diary) return;
  diary.dataset.mode = mode;
  diary.dispatchEvent(new CustomEvent('diary:rendered', {
    bubbles: true,
    detail: { root: diary, owner: 'synth-user', today: '2027-01-04', month, mode },
  }));
};
window.addEventListener('hashchange', renderRoute);
renderRoute();
</script></body></html>`;

const apiCalls = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': mime['.html'] });
    res.end(appShellHtml);
    return;
  }
  if (url.pathname === '/api/assistant/weekly') {
    apiCalls.push(url.pathname + url.search);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ data: url.searchParams.get('week') === '2026-12-28' ? synthWeekly : { week: url.searchParams.get('week'), markdown: '', version: 0 } }));
    return;
  }
  if (url.pathname === '/api/assistant/monthly') {
    apiCalls.push(url.pathname + url.search);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ data: url.searchParams.get('month') === '2026-12' ? synthMonthly : { month: url.searchParams.get('month'), markdown: '', version: 0 } }));
    return;
  }
  if (url.pathname.startsWith('/web/') || url.pathname.startsWith('/shared/')) {
    try {
      const data = await readFile(resolve(root, '.' + url.pathname));
      res.writeHead(200, { 'Content-Type': mime[extname(url.pathname)] || 'application/octet-stream' });
      res.end(data);
      return;
    } catch { /* 404 */ }
  }
  res.writeHead(404);
  res.end('not found');
});

await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

let browser;
try {
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  browser = await chromium.launch();

  for (const [label, width, height] of [['wide', 1280, 800], ['narrow', 390, 844]]) {
    const ctx = await browser.newContext({
      viewport: { width, height },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));

    // 1. 从首页进入日记
    await page.goto(origin + '#home', { waitUntil: 'networkidle' });
    await page.waitForSelector('#home-view');
    await page.click('#nav-diary');
    await page.waitForSelector('.tp-tile.tp-week');
    await page.waitForSelector('.tp-tile.tp-month');

    // 验证实际接口被调用
    assert.ok(apiCalls.some(c => c.includes('/api/assistant/weekly?week=2026-12-28')), '应请求周小结接口');
    assert.ok(apiCalls.some(c => c.includes('/api/assistant/monthly?month=2026-12')), '应请求月小结接口');

    // 验证宽屏双列、窄屏单列、无横向溢出
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, `${label}: 出现横向溢出`);
    const cols = await page.evaluate(() => getComputedStyle(document.querySelector('.tp-pair')).gridTemplateColumns.split(' ').length);
    assert.equal(cols, label === 'wide' ? 2 : 1);

    // 验证切月、进入日详情、返回列表、返回首页再进日记：无漏卡、无重复
    await page.evaluate(() => window.__emitDiary('list', '2026-12'));
    assert.equal(await page.locator('.tp-book').count(), 1);
    await page.evaluate(() => window.__emitDiary('day', '2026-12'));
    assert.equal(await page.locator('[data-dj-slot="timepost"]').isHidden(), true);
    await page.evaluate(() => window.__emitDiary('list', 'recent'));
    assert.equal(await page.locator('[data-dj-slot="timepost"]').isVisible(), true);
    assert.equal(await page.locator('.tp-tile').count(), 2);

    // 验证周日 1 月 3 日 23:48 不呈现周卡，周一 4 日上午才呈现
    await page.evaluate(() => {
      window.__setNow('2027-01-03T23:48:00+08:00');
      window.__emitDiary('list', 'recent');
    });
    assert.equal(await page.locator('.tp-tile.tp-week').count(), 0, '周日 23:48 不应呈现周卡');
    await page.evaluate(() => {
      window.__setNow('2027-01-04T08:00:00+08:00');
      window.__emitDiary('list', 'recent');
    });
    await page.waitForSelector('.tp-tile.tp-week');

    if (shotsDir) await page.screenshot({ path: resolve(shotsDir, `wm-${label}-home.png`), fullPage: true });

    // 点开隐私通知 -> 点通知打开周小结 -> 收起变为「再次阅读」
    await page.click('[data-tp-toggle-notice]');
    const noticeText = await page.textContent('.tp-notice');
    assert.ok(noticeText.includes('上周的日记小结已经备好'));
    assert.ok(!noticeText.includes('合成周小结标题'));
    await page.click('.tp-notice');
    await page.waitForSelector('.tp-page');
    await page.click('[data-tp-close]');
    await page.waitForSelector('.tp-tile.tp-week.tp-read');
    assert.ok((await page.textContent('.tp-tile.tp-week .tp-action')).includes('再次阅读'));

    // 月小结翻页 1/2 -> 2/2 -> 收起
    await page.click('.tp-tile.tp-month');
    await page.waitForSelector('.tp-pnav');
    assert.ok((await page.textContent('.tp-pnav')).includes('1 / 2'));
    await page.click('[data-tp-page="1"]');
    assert.ok((await page.textContent('.tp-pnav')).includes('2 / 2'));
    if (shotsDir && label === 'narrow') await page.screenshot({ path: resolve(shotsDir, `wm-${label}-reader.png`), fullPage: true });
    await page.click('[data-tp-close]');

    // 关闭提醒开关 -> 隐藏看通知按钮
    await page.click('[data-tp-toggle-pref]');
    assert.equal(await page.locator('[data-tp-toggle-notice]').count(), 0);
    assert.equal(errors.length, 0, `${label}: 页面报错 ${errors.join('; ')}`);

    await ctx.close();
  }
  console.log('browser-diary-timepost (app diary entry): wide & narrow passed');
} finally {
  if (browser) await browser.close();
  server.close();
}
