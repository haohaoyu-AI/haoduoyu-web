// 宽窄屏浏览器走查：年度草稿（元旦首开拆信封、翻页、收起重读）+ B/D 槽位事件对接（切月/返回无漏卡无重复）。
// 仅使用合成数据，不改真实年稿、不访问外网、不触发真实推送。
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
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>时间来信年度草稿测试</title>
<style>body{margin:0;padding:16px;background:#fff;font:14px/1.6 system-ui,sans-serif}#diary{max-width:860px;margin:0 auto}</style>
</head><body>
<section id="diary" data-mode="list">
  <div class="dj-tools" hidden></div>
  <div class="dj-timepost-slot" data-dj-slot="timepost" data-dj-timepost></div>
  <div class="dj-results"></div>
</section>
<script type="module">
import { attachDiaryTimepost } from '/web/diary-timepost.mjs';
const diary = document.getElementById('diary');
let nowIso = '2027-01-04T09:00:00+08:00';
window.__setNow = (iso) => { nowIso = iso; };
window.__emitDiary = (type, detail) => {
  diary.dispatchEvent(new CustomEvent(type, { detail: { root: diary, owner: 'synth-annual', today: '2027-01-04', ...detail } }));
};
window.__bridge = attachDiaryTimepost(diary, () => ({
  nowMs: Date.parse(nowIso),
  sundayDiaryReady: true,
  enableAnnual: true,
  weekly: { week: '2026-12-28', version: 1, title: '合成跨年周', markdown: '## 合成跨年周\\n\\n周日整理后送达的合成周小结。' },
  monthly: { month: '2026-12', version: 1, title: '合成十二月', markdown: '## 合成十二月\\n\\n合成月小结正文。' },
  yearly: {
    year: '2026',
    version: 1,
    title: '致走过这一年的你',
    markdown: '## 壹 · 合成足迹\\n\\n第一页合成年度内容。\\n\\n---\\n\\n## 贰 · 合成原话\\n\\n> 「合成年度原话。」\\n\\n—— 小鱼 于元旦',
  },
}));
window.__emitDiary('diary:mounted', { mode: 'list', month: 'recent' });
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
      reducedMotion: 'reduce',
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));

    await page.goto(origin, { waitUntil: 'networkidle' });
    await page.waitForSelector('.tp-tile.tp-year');

    // 验证 B/D 槽位切换月份与进入日详情再返回：无漏卡、无重复
    await page.evaluate(() => window.__emitDiary('diary:rendered', { mode: 'list', month: '2026-12' }));
    assert.equal(await page.locator('.tp-book').count(), 1, '切月后不应重复挂载');
    await page.evaluate(() => window.__emitDiary('diary:rendered', { mode: 'day', month: '2026-12' }));
    assert.equal(await page.locator('[data-dj-slot="timepost"]').isHidden(), true, '日详情模式应隐藏槽位');
    await page.evaluate(() => window.__emitDiary('diary:rendered', { mode: 'list', month: 'recent' }));
    assert.equal(await page.locator('[data-dj-slot="timepost"]').isVisible(), true, '返回列表应恢复展示');
    assert.equal(await page.locator('.tp-tile').count(), 3, '应完整展示周/月/年三张卡片');

    if (shotsDir) await page.screenshot({ path: resolve(shotsDir, `annual-${label}-home.png`), fullPage: true });

    // 点击年度卡 -> 进入元旦首次打开拆信封场景 -> 点击拆开 -> 翻页 -> 收起重读
    await page.click('.tp-tile.tp-year');
    await page.waitForSelector('.tp-stage.tp-greet');
    if (shotsDir && label === 'wide') await page.screenshot({ path: resolve(shotsDir, `annual-${label}-greet.png`), fullPage: true });

    await page.click('.tp-goldbtn');
    await page.waitForSelector('.tp-page');
    assert.ok((await page.textContent('.tp-pnav')).includes('1 / 2'));
    await page.click('[data-tp-page="1"]');
    assert.ok((await page.textContent('.tp-pnav')).includes('2 / 2'));
    await page.click('[data-tp-close]');
    await page.waitForSelector('.tp-tile.tp-year.tp-read');
    assert.ok((await page.textContent('.tp-tile.tp-year .tp-action')).includes('再次阅读'));
    assert.equal(errors.length, 0, `${label}: 存在页面报错 ${errors.join('; ')}`);

    await ctx.close();
  }
  console.log('browser-diary-timepost-annual: wide & narrow passed');
} finally {
  if (browser) await browser.close();
  server.close();
}
