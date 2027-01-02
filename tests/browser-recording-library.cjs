// 本地合成浏览器回归：验证 >500 条统一索引 facets=1、最老年月/唯一标签直达未加载项、按(账号,录音,标签)隔离忽略与重开、宽窄屏。
const { createServer } = require('node:http');
const { readFileSync, mkdirSync } = require('node:fs');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const root = resolve(__dirname, '..');
const audio = readFileSync(resolve(__dirname, 'fixtures/history-playback-synthetic.mp3'));
const screenshotDir = process.env.SCREENSHOT_DIR || resolve(process.env.HOME, 'private/round287');

// 构造 520 条合成长录音（第 519 条在 2021-03 且带唯一标签「考古」，第 520 条无日期，均不在首屏 25 条内）
const allLong = [];
for (let i = 1; i <= 518; i++) {
  const day = `2026-12-${String(31 - (i % 28)).padStart(2, '0')}`;
  allLong.push({
    id: `rec-long-${i}`, kind: 'site', mode: 'long', source: 'web', origin: 'haoduoyu',
    title: `合成长录音 ${i}`, date: day, duration_ms: 120000, status: 'done',
    labels: i % 2 === 0 ? ['读书'] : [], preview: `合成预览 ${i}`,
  });
}
allLong.push({
  id: 'history:11111111-1111-4111-8111-111111111111', kind: 'history', mode: 'long', source: 'haoduoyu', origin: 'haoduoyu',
  title: '合成最老历史古诗', original_title: '20210315_raw_poem.mp3', date: '2021-03-15',
  duration_ms: 150000, status: 'done', labels: ['考古'], play: '11111111-1111-4111-8111-111111111111', extension: '.mp3',
});
allLong.push({
  id: 'history:22222222-2222-4222-8222-222222222222', kind: 'history', mode: 'long', source: 'haoduoyu', origin: 'haoduoyu',
  title: '合成无日期历史', original_title: 'undated_clip.mp3', date: null, undated: true, raw_date_hint: '日期待核',
  duration_ms: 60000, status: 'done', labels: [], play: '22222222-2222-4222-8222-222222222222', extension: '.mp3',
});

const labelsState = {
  items: { 'history:11111111-1111-4111-8111-111111111111': ['考古'], 'rec-long-2': ['读书'] },
  origins: {},
};
const dismissedByRecord = new Map();
const indexCalls = [];
const detailCalls = [];
const suggestionCalls = [];

function computeFacets() {
  return {
    total: allLong.length,
    years: [{ year: '2026', count: 518 }, { year: '2021', count: 1 }],
    months: [{ month: '2026-12', count: 518 }, { month: '2021-03', count: 1 }],
    sources: [{ source: 'haoduoyu', count: 520 }],
    tags: [{ label: '读书', count: 259 }, { label: '考古', count: 1 }],
    untagged: 260,
    undated: 1,
  };
}

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>录音库520条合成测试</title>
<link rel="stylesheet" href="/public/tokens.css">
<link rel="stylesheet" href="/public/workbench.css">
<style>body{margin:0;padding:16px;background:#faf9f5;font-family:system-ui,sans-serif}</style>
</head><body>
<div id="notes-host"><section id="notes-recordings"></section></div><div id="toasts"></div><div id="toast-root"></div>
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
    } catch { res.writeHead(404); res.end('not found'); }
    return;
  }
  if (path === '/api/v1/recordings' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: { failed_count: 0, more: false, days: [] } }));
    return;
  }
  if (path === '/api/v1/recordings/index' && req.method === 'GET') {
    const mode = url.searchParams.get('mode') || 'long';
    const year = url.searchParams.get('year') || '';
    const month = url.searchParams.get('month') || '';
    const undated = url.searchParams.get('undated') === '1';
    const tags = (url.searchParams.get('tags') || '').split(',').filter(Boolean);
    const untagged = url.searchParams.get('untagged') === '1';
    const facets = url.searchParams.get('facets') === '1';
    const offset = Number(url.searchParams.get('offset') || 0);
    const limit = Number(url.searchParams.get('limit') || 25);
    indexCalls.push({ mode, year, month, undated, tags, untagged, facets, offset });
    let rows = mode === 'diary' ? [
      { id: 'rec-diary-1', kind: 'site', mode: 'diary', source: 'app', title: '合成日记早段', date: '2026-12-31', duration_ms: 45000, status: 'done' },
      { id: 'rec-diary-2', kind: 'site', mode: 'diary', source: 'app', title: '合成日记晚段', date: '2026-12-31', duration_ms: 60000, status: 'done' },
    ] : allLong.filter(r => {
      if (undated) return !r.date;
      if (month) return r.date && r.date.startsWith(month);
      if (year) return r.date && r.date.startsWith(year);
      if (untagged) return !(labelsState.items[r.id]?.length || r.labels?.length);
      if (tags.length) return tags.every(t => (labelsState.items[r.id] || r.labels || []).includes(t));
      return true;
    });
    const page = rows.slice(offset, offset + limit);
    const next = offset + limit < rows.length ? offset + limit : null;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: { items: page, next, ...(facets ? { facets: computeFacets() } : {}) } }));
    return;
  }
  if (path.startsWith('/api/v1/history-recordings/details/')) {
    const id = path.split('/').pop();
    detailCalls.push('history:' + id);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      data: {
        title: '合成最老历史古诗',
        original_title: '20210315_raw_poem.mp3',
        summary: '合成最老历史总结。',
        transcript: '00:00 合成最老历史转写。',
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
    const dis = [...(dismissedByRecord.get(id) || [])];
    const all = [{ label: '写作', existing: true }, { label: '复盘', existing: true }];
    const applied = labelsState.items[id] || [];
    const remaining = all.filter(s => !dis.includes(s.label) && !applied.includes(s.label));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: { id, suggestions: remaining, applied, dismissed: dis, basis: 'title' } }));
    return;
  }
  if (path === '/api/v1/recordings/label-suggestions/dismiss' && req.method === 'POST') {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      if (!dismissedByRecord.has(body.id)) dismissedByRecord.set(body.id, new Set());
      dismissedByRecord.get(body.id).add(body.label);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { id: body.id, dismissed: [...dismissedByRecord.get(body.id)] } }));
    });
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.rl-rail .rl-facet-btn');

    // 1. 首屏仅拉 25 条，但左侧已含全库最老年份 2021年 与 日期未定
    assert.equal(indexCalls.length, 1);
    assert.equal(indexCalls[0].facets, true);
    const railText = await page.locator('.rl-rail').innerText();
    assert.match(railText, /2021年/);
    assert.match(railText, /日期未定/);

    // 2. 点击最老年份 2021年 -> 3月，不重复拉 facets=1，直达未加载的第 519 条
    await page.locator('.rl-rail [data-date="2021"]').click();
    await page.waitForSelector('.rl-rail [data-date="2021-03"]');
    await page.locator('.rl-rail [data-date="2021-03"]').click();
    await page.waitForFunction(() => document.body.innerText.includes('合成最老历史古诗'));
    assert.equal(indexCalls[indexCalls.length - 1].facets, false);

    // 3. 打开第 519 条，验证细粒度忽略：忽略「写作」后同条仍可处理「复盘」并确认
    await page.locator('[data-rl-action="open"]', { hasText: '合成最老历史古诗' }).click();
    await page.waitForSelector('.rl-sug-accept');
    assert.match(await page.locator('.rl-sug-accept').innerText(), /写作/);
    await page.locator('.rl-sug-skip').click();
    await page.waitForFunction(() => document.querySelector('.rl-sug-accept')?.textContent?.includes('复盘'));
    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: resolve(screenshotDir, 'A-desktop.png'), fullPage: false });
    await page.locator('.rl-sug-accept').click();
    await page.waitForFunction(() => !document.querySelector('.rl-suggestion'));

    // 4. 切换按标签，点击唯一标签「考古」直达第 519 条
    await page.locator('[data-rl-action="browse-by"][data-by="tag"]').click();
    await page.waitForSelector('.rl-rail [data-tag="考古"]');
    await page.locator('.rl-rail [data-tag="考古"]').click();
    await page.waitForFunction(() => document.body.innerText.includes('合成最老历史古诗'));

    // 5. 刷新重开验证：已忽略的「写作」不再出现，已采纳的「复盘」保留
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.rl-rail [data-date="2021"]');
    await page.locator('.rl-rail [data-date="2021"]').click();
    await page.waitForFunction(() => document.body.innerText.includes('合成最老历史古诗'));
    await page.locator('[data-rl-action="open"]', { hasText: '合成最老历史古诗' }).click();
    await page.waitForSelector('.rl-detail');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.rl-suggestion').count(), 0);
    assert.match(await page.locator('.rl-detail').innerText(), /复盘/);

    // 6. 手机端（390x844）验证
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.on('pageerror', e => errors.push(e.message));
    await mobile.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await mobile.waitForSelector('.rl-tool-btn');
    await mobile.screenshot({ path: resolve(screenshotDir, 'A-mobile.png'), fullPage: false });

    assert.deepEqual(errors, []);
    console.log('BROWSER_520_INDEX_OK', { indexCalls: indexCalls.length, detailCalls: detailCalls.length, suggestionCalls: suggestionCalls.length });
  } finally {
    await browser.close();
    server.close();
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
