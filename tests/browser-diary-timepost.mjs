// 宽窄屏浏览器走查：时间来信周/月卡片、隐私通知、翻页阅读、收起重读、提醒开关与响应式布局。
// 仅使用本机合成数据，绝不访问外网、绝不触发真实推送。
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const root = resolve(new URL('../', import.meta.url).pathname);
const shotsDir = process.env.SHOTS || '';

const mime = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

const harnessHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>时间来信测试</title>
<style>body{margin:0;padding:16px;background:#fff;font:14px/1.6 system-ui,sans-serif}#host{max-width:860px;margin:0 auto}</style>
</head><body><div id="host"></div>
<script type="module">
import { mountDiaryTimepost } from '/web/diary-timepost.mjs';
window.__tp = mountDiaryTimepost(document.getElementById('host'), {
  owner: 'synth-user',
  nowMs: Date.parse('2027-01-04T09:00:00+08:00'),
  sundayDiaryReady: true,
  weekly: {
    week: '2026-12-28',
    version: 1,
    title: '合成周小结标题',
    markdown: '## 合成周小结标题\\n\\n这一周的合成测试正文第一段。\\n\\n> 「合成引用段落，用于验证书页排版。」\\n\\n—— 合成落款',
  },
  monthly: {
    month: '2026-12',
    version: 1,
    title: '合成月小结标题',
    markdown: '## 合成月小结第一页\\n\\n十二月合成测试第一页正文。\\n\\n---\\n\\n## 合成月小结第二页\\n\\n十二月合成测试第二页正文。',
  },
});
</script></body></html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': mime['.html'] });
    res.end(harnessHtml);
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
const { port } = server.address();
const origin = `http://127.0.0.1:${port}`;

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

    await page.goto(origin, { waitUntil: 'networkidle' });
    await page.waitForSelector('.tp-tile.tp-week');
    await page.waitForSelector('.tp-tile.tp-month');

    // 检查无横向溢出
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, `${label}: 出现横向溢出`);

    // 检查宽屏双列、窄屏单列
    const cols = await page.evaluate(() => getComputedStyle(document.querySelector('.tp-pair')).gridTemplateColumns.split(' ').length);
    if (label === 'wide') assert.equal(cols, 2, '宽屏应为双列');
    else assert.equal(cols, 1, '窄屏应为单列');

    if (shotsDir) await page.screenshot({ path: resolve(shotsDir, `wm-${label}-home.png`), fullPage: true });

    // 点开隐私通知：仅通用文案
    await page.click('[data-tp-toggle-notice]');
    const noticeText = await page.textContent('.tp-notice');
    assert.ok(noticeText.includes('上周的日记小结已经备好'), '应展示通用隐私文案');
    assert.ok(!noticeText.includes('合成周小结标题'), '隐私通知不得泄露标题');

    // 点通知打开周小结阅读器 -> 收起 -> 卡片变为「再次阅读」
    await page.click('.tp-notice');
    await page.waitForSelector('.tp-page');
    assert.ok((await page.textContent('.tp-page')).includes('合成周小结标题'));
    await page.click('[data-tp-close]');
    await page.waitForSelector('.tp-tile.tp-week.tp-read');
    assert.ok((await page.textContent('.tp-tile.tp-week .tp-action')).includes('再次阅读'));

    // 点开月小结 -> 翻页 1/2 -> 2/2 -> 读完收起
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
    assert.equal(errors.length, 0, `${label}: 存在页面报错 ${errors.join('; ')}`);

    await ctx.close();
  }
  console.log('browser-diary-timepost: wide & narrow passed');
} finally {
  if (browser) await browser.close();
  server.close();
}
