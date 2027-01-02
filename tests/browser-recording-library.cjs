// 本地合成浏览器回归：验证录音库合并找回、多标签、小鱼建议、日记录音、宽窄屏分栏与手机点入。
const { createServer } = require('node:http');
const { readFileSync, mkdirSync } = require('node:fs');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const root = resolve(__dirname, '..');
const audio = readFileSync(resolve(__dirname, 'fixtures/history-playback-synthetic.mp3'));
const screenshotDir = process.env.SCREENSHOT_DIR || resolve(process.env.HOME, 'private/round287');

const labelsState = {
  items: { 'rec-long-1': ['读书'], 'rec-long-2': ['读书', '复盘'] },
  origins: { 'rec-long-2': 'import' },
};
const dismissedCalls = [];
const suggestionCalls = [];
const detailCalls = [];

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>录音库合成测试</title>
<link rel="stylesheet" href="/public/tokens.css">
<link rel="stylesheet" href="/public/workbench.css">
<style>body{margin:0;padding:16px;background:#faf9f5;font-family:system-ui,sans-serif}</style>
</head><body>
<div id="notes-host"><section id="notes-recordings"></section></div>
<script type="module">
import { state } from '/web/core/state.mjs';
import { install } from '/web/recording-library.mjs';
import { recordingLibraryHooks } from '/web/recording-hooks.mjs';
state.me = { id: 'owner-1', login: true, role: 'owner', recordingScope: 'owner-1' };
state.page = 'notes';
state.notesTab = 'recordings';
state.recordingLibrary = true;
state.historyRecordings = true;
state.diaryPage = false;
install();
recordingLibraryHooks().render(document.getElementById('notes-host'));
</script>
</body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const path = url.pathname;
  if (path === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }
  if (path.startsWith('/web/') || path.startsWith('/public/') || path.startsWith('/shared/')) {
    try {
      const file = readFileSync(resolve(root, '.' + path));
      const ct = path.endsWith('.css') ? 'text/css' : path.endsWith('.mjs') || path.endsWith('.js') ? 'application/javascript' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': ct + '; charset=utf-8' });
      res.end(file);
    } catch {
      res.writeHead(404); res.end('not found');
    }
    return;
  }
  if (path === '/api/v1/recordings' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      data: {
        failed_count: 0,
        more: false,
        days: [
          {
            day: '2026-12-31',
            label: '2026-12-31',
            items: [
              { id: 'rec-long-1', mode: 'long', source: 'web', title: '合成长录音一', business_day: '2026-12-31', started_at: Date.parse('2026-12-31T09:10:00Z'), duration_ms: 120000, status: 'done', preview: '合成预览一' },
              { id: 'rec-diary-1', mode: 'diary', source: 'app', title: '合成日记早段', business_day: '2026-12-31', started_at: Date.parse('2026-12-31T08:15:00Z'), duration_ms: 45000, status: 'done', preview: '早段预览' },
              { id: 'rec-diary-2', mode: 'diary', source: 'app', title: '合成日记晚段', business_day: '2026-12-31', started_at: Date.parse('2026-12-31T21:30:00Z'), duration_ms: 60000, status: 'done', preview: '晚段预览' },
            ],
          },
          {
            day: '2026-12-28',
            label: '2026-12-28',
            items: [
              { id: 'rec-long-2', mode: 'long', source: 'web', title: '合成导入长录音', business_day: '2026-12-28', started_at: Date.parse('2026-12-28T20:16:00Z'), duration_ms: 180000, status: 'done', preview: '合成复盘内容' },
            ],
          },
        ],
      },
    }));
    return;
  }
  if (path === '/api/v1/history-recordings' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      data: {
        next: null,
        items: [
          { title: '合成历史古诗', original_title: '20240616_raw_poem.mp3', date: '2024-06-16', duration_ms: 150000, play: '11111111-1111-4111-8111-111111111111', extension: '.mp3', status: 'done' },
          { title: '合成无日期历史', original_title: 'undated_clip.mp3', date: null, raw_date_hint: '日期待核', duration_ms: 60000, play: '22222222-2222-4222-8222-222222222222', extension: '.mp3', status: 'done' },
        ],
      },
    }));
    return;
  }
  if (path.startsWith('/api/v1/history-recordings/details/')) {
    const id = path.split('/').pop();
    detailCalls.push('history:' + id);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      data: {
        title: '合成历史古诗',
        original_title: '20240616_raw_poem.mp3',
        summary: '合成历史总结片段。',
        transcript: '00:00 合成历史转写第一句。\n00:10 合成历史转写第二句。',
      },
    }));
    return;
  }
  if (path.startsWith('/api/v1/history-recordings/audio/')) {
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length, 'Accept-Ranges': 'bytes' });
    res.end(audio);
    return;
  }
  if (path === '/api/v1/recordings/labels' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: labelsState }));
    return;
  }
  if (path === '/api/v1/recordings/labels' && req.method === 'PUT') {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      labelsState.items[body.id] = body.labels || [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { id: body.id, labels: labelsState.items[body.id] } }));
    });
    return;
  }
  if (path === '/api/v1/recordings/label-suggestions' && req.method === 'GET') {
    const id = url.searchParams.get('id');
    suggestionCalls.push(id);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      data: {
        id,
        suggestions: [{ label: '写作', existing: true, reason: 'title', score: 0.9 }],
        applied: labelsState.items[id] || [],
        dismissed: [],
        basis: 'title',
      },
    }));
    return;
  }
  if (path === '/api/v1/recordings/label-suggestions/dismiss' && req.method === 'POST') {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', () => {
      dismissedCalls.push(JSON.parse(raw || '{}'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { ok: true } }));
    });
    return;
  }
  if (path.startsWith('/api/v1/recordings/rec-')) {
    const id = path.split('/').pop();
    detailCalls.push(id);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      data: {
        id,
        mode: id.includes('diary') ? 'diary' : 'long',
        source: 'web',
        title: id === 'rec-long-1' ? '合成长录音一' : '合成录音详情',
        business_day: '2026-12-31',
        started_at: Date.parse('2026-12-31T09:10:00Z'),
        duration_ms: 120000,
        status: 'done',
        markdown: '合成 AI 总结内容。',
        transcript: '00:00 合成文字稿第一段。',
        segments: [{ seq: 0, url: '/api/v1/history-recordings/audio/11111111-1111-4111-8111-111111111111', duration_ms: 120000 }],
      },
    }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ data: {} }));
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    // 1. Desktop 1280x800
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', e => { errors.push(e.message); console.error('PAGEERROR:', e.message); });
    page.on('console', m => { if (m.type() === 'error') console.error('CONSOLE:', m.text()); });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('.rl-kind-tabs button', { timeout: 5000 });

    const tabTexts = await page.locator('.rl-kind-tabs button').allTextContents();
    assert.deepEqual(tabTexts, ['长录音', '日记录音']);

    // Verify historical recording merged + undated fallback
    await page.waitForFunction(() => document.body.innerText.includes('合成历史古诗') && document.body.innerText.includes('日期未定'));
    // Verify no batch detail or suggestion fetches before opening an item
    assert.equal(detailCalls.length, 0);
    assert.equal(suggestionCalls.length, 0);

    // Open historical item -> on-demand detail + single-item suggestion
    await page.locator('[data-rl-action="open"]', { hasText: '合成历史古诗' }).click();
    await page.waitForSelector('.rl-detail', { timeout: 5000 });
    assert.equal(detailCalls.length, 1);
    await page.waitForSelector('.rl-suggestion');
    assert.equal(suggestionCalls.length, 1);
    const detailText = await page.locator('.rl-detail').innerText();
    assert.match(detailText, /原标题：20240616_raw_poem\.mp3/);
    assert.match(detailText, /小鱼建议/);

    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: resolve(screenshotDir, 'A-desktop.png'), fullPage: false });

    // Dismiss suggestion
    await page.locator('.rl-sug-skip').click();
    await page.waitForFunction(() => !document.querySelector('.rl-suggestion'));
    assert.equal(dismissedCalls.length, 1);

    // Switch to 按标签 & verify 未标注
    await page.locator('[data-rl-action="browse-by"][data-by="tag"]').click();
    await page.waitForSelector('.rl-tag-untagged');

    // Switch to 日记录音 & verify same-day multi-segment
    await page.locator('[data-rl-action="filter"][data-mode="diary"]').click();
    await page.waitForFunction(() => document.body.innerText.includes('合成日记早段') && document.body.innerText.includes('合成日记晚段'));

    // 2. Mobile 390x844
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.on('pageerror', e => errors.push(e.message));
    await mobile.goto(baseUrl, { waitUntil: 'networkidle' });
    await mobile.waitForSelector('.rl-kind-tabs button');
    await mobile.waitForFunction(() => document.body.innerText.includes('合成长录音一'));
    await mobile.screenshot({ path: resolve(screenshotDir, 'A-mobile.png'), fullPage: false });

    // Tap into detail on mobile -> back button visible
    await mobile.locator('[data-rl-action="open"]', { hasText: '合成长录音一' }).click();
    await mobile.waitForSelector('.rl-back');
    await mobile.locator('.rl-back').click();

    assert.deepEqual(errors, []);
    console.log('BROWSER_RECORDING_LIBRARY_OK', { detailCalls, suggestionCalls, dismissedCalls });
  } finally {
    await browser.close();
    server.close();
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
