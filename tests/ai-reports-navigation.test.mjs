import test from 'node:test';
import assert from 'node:assert/strict';
import {state} from '../web/core/state.mjs';
import {sidebarNavigation, mobileNavigation, mobileSettingsMenu} from '../web/ui/workbench.mjs';
import {renderAiReports, paintAiReports, reportDay, reportShownDay} from '../web/pages/ai-reports.mjs';
import {readAllAiReports, aiReportsYesterday, sortAiReports, reportsForDailyDate} from '../web/ai-reports-controller.mjs';

test('AI reports are reachable in public and private desktop and mobile navigation', () => {
  for (const publicBusiness of [true, false]) {
    state.me = {id: 'test-user', publicBusiness};
    state.page = 'ai-reports';
    for (const html of [sidebarNavigation(), mobileNavigation()]) {
      assert.match(html, /data-nav="ai-reports"[^>]*aria-current="page"/);
      assert.doesNotMatch(html, /data-nav="(?:memos|reminders|undefined)"/);
    }
    assert.doesNotMatch(mobileSettingsMenu(), /data-nav="ai-reports"/);
    assert.match(mobileSettingsMenu(), /data-nav="settings"/);
    if (publicBusiness) assert.doesNotMatch(mobileSettingsMenu(), /data-action="logout"/);
  }
});

test('report reading page has no report entry controls and offers date navigation', () => {
  const html = renderAiReports();
  assert.doesNotMatch(html, /<(?:form|textarea)\b/i);
  // 2026-12-16 主人：一页纸、待拍板都去掉了，只剩日报和周报两个标签。
  assert.doesNotMatch(html, /<details\b/);
  assert.doesNotMatch(html, /待拍板|一页纸|ai-decision|ai-onepage|ai-reminder/);
  assert.doesNotMatch(html, /data-ai-daily-tab="(?:reminders|onepage)"/);
  assert.equal((html.match(/data-ai-daily-tab=/g) || []).length, 2);
  assert.doesNotMatch(html, /ai-report-(?:form|author|content|message|author-hint)/);
  assert.match(html, /id="ai-report-list-status"/);
  assert.match(html, /id="ai-report-list"/);
  assert.doesNotMatch(html, /id="ai-report-pagination"/);
  assert.doesNotMatch(html, /id="ai-report-date"|data-ai-report-today/);
  assert.match(html, /data-ai-report-month="-1"/);
  assert.match(html, /data-ai-report-month="1"/);
  for (const name of ['reports','weekly']) {
    assert.match(html, new RegExp(`data-ai-daily-tab="${name}"`));
    assert.match(html, new RegExp(`data-ai-daily-panel="${name}"`));
  }
  // 日报 opens first; 周报 sits beside it.
  assert.match(html, /data-ai-daily-tab="reports" aria-pressed="true"/);
  assert.match(html, /data-ai-daily-tab="weekly" aria-pressed="false"/);
  assert.match(html, /data-ai-daily-panel="weekly" hidden/);
  assert.doesNotMatch(html, /账号优化|当天工作提醒|前一天 AI 汇报/);
});

test('report reading distinguishes declared work dates from submission time and escapes text', () => {
  const elements = new Map();
  const root = {querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, {});
    return elements.get(selector);
  }};
  const originalDocument = globalThis.document;
  globalThis.document = {querySelector: () => root};
  try {
    paintAiReports([
      {id:'a',author:'dot小鱼', content:'2026-10-29\n完成 <script>alert(1)</script>', created_at:'2026-10-30T03:00:00Z'},
      {id:'b',author:'旧记录', content:'2026-02-30\n原文保留', created_at:'2026-10-30T03:00:00Z'}
    ], '', false, '2026-10-29', '2026-10', {expanded:new Set(['a','b'])});
    const html = elements.get('#ai-report-list').innerHTML;
    assert.doesNotMatch(html, /其他作者/);
    assert.match(html, /<strong class="ai-report-author ai-report-author--other">旧记录：<\/strong>/);
    assert.equal((html.match(/<details [^>]+ open>/g) || []).length, 2);
    assert.doesNotMatch(html, /2026-10-29/);
    assert.doesNotMatch(html, /<h3[^>]*>Grok bot<\/h3>/);
    assert.doesNotMatch(html, /<h3[^>]*>(?:Gemini|GPT)<\/h3>/);
    assert.match(html, /title="提交于 2026\/10\/30 11:00（北京时间）"/);
    assert.match(html, /<strong class="ai-report-author ai-report-author--other">dot小鱼：<\/strong>.*?<\/summary><div class="ai-report-markdown"><p>完成/);
    assert.match(html, /2026-02-30<br>原文保留/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>/);
  } finally { globalThis.document = originalDocument; }
});

test('report author is emphasized above four escaped, line-separated items', () => {
  const elements = new Map();
  const root = {querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, {});
    return elements.get(selector);
  }};
  const originalDocument = globalThis.document;
  globalThis.document = {querySelector: () => root};
  try {
    paintAiReports([{
      id:'one', author: 'ChatGPT-dot\u5c0f\u9c7c',
      content: '2026-10-29\n1. First\n2. Second\n3. <script>alert(1)</script>\n4. Fourth',
      created_at: '2026-10-30T03:00:00Z'
    }], '', false, '2026-10-29', '2026-10', {expanded:new Set(['one'])});
    const html = elements.get('#ai-report-list').innerHTML;
    assert.match(html, /<strong class="ai-report-author ai-report-author--gpt">ChatGPT-dot小鱼：<\/strong>.*?<\/summary><div class="ai-report-markdown"><ol start="1">/);
    assert.match(html, /<li>3\. &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/li>|<li>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/li>/);
    assert.doesNotMatch(html, /<script>/);
    assert.doesNotMatch(html, /\*\*ChatGPT-dot/);
  } finally { globalThis.document = originalDocument; }
});

test('AI daily keeps original authors and renders unmatched reports separately', () => {
  const elements = new Map();
  const root = {querySelector(selector) { if (!elements.has(selector)) elements.set(selector, {dataset:{}}); return elements.get(selector); }};
  const previous = globalThis.document; globalThis.document = {querySelector: () => root};
  try {
    const authors = ['Grok Bot-小小鱼', 'Gemini', 'ChatGPT-dot小鱼', '另一位作者'];
    paintAiReports(authors.map((author, i) => ({author, content: `内容 ${i}`, created_at:'2026-10-30T03:00:00Z'})), '', false, '2024-02-29');
    const html = elements.get('#ai-report-list').innerHTML;
    for (const author of authors) assert.match(html, new RegExp(author));
    assert.doesNotMatch(html, /其他作者/);
    assert.match(html, /<strong class="ai-report-author ai-report-author--other">另一位作者：<\/strong>/);
    assert.equal((html.match(/<details class="ai-read-item"/g) || []).length, authors.length);
    assert.match(elements.get('#ai-report-calendar').innerHTML, /data-ai-report-select="2024-02-29"/);
    assert.doesNotMatch(elements.get('#ai-report-calendar').innerHTML, /2024-02-30/);
  } finally { globalThis.document = previous; }
});

test('report errors and date navigation remain visible and actionable', () => {
  const elements = new Map();
  const root = {querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, {});
    return elements.get(selector);
  }};
  const originalDocument = globalThis.document;
  globalThis.document = {querySelector: () => root};
  try {
    paintAiReports([], 'Network error', false, '2026-10-29');
    assert.equal(elements.get('#ai-report-list-status').textContent, 'Network error');
    assert.equal(elements.get('#ai-report-date-title').textContent, '2026年10月');
    assert.match(elements.get('#ai-report-calendar').innerHTML, /data-ai-report-select="2026-10-29" aria-label="2026-10-29" aria-current="date"/);
  } finally { globalThis.document = originalDocument; }
});

test('declared work date takes precedence; otherwise use the Beijing submission date', () => {
  assert.equal(reportDay({content:'2026-10-29\nwork',created_at:'2026-10-30T03:00:00Z'}),'2026-10-29');
  // The timeline shows a report on the morning after the day it covers, like the day view.
  assert.equal(reportShownDay({content:'2026-10-29\nwork',created_at:'2026-10-30T03:00:00Z'}),'2026-10-30');
  assert.equal(reportShownDay({content:'2026-10-31\nwork',created_at:'2026-11-01T01:00:00Z'}),'2026-11-01','a month boundary moves with it');
  assert.equal(reportDay({content:'2026-02-30\nwork',created_at:'2026-10-29T17:00:00Z'}),'2026-10-30');
});

test('previous day crosses month, year and leap-day boundaries', () => {
  assert.equal(aiReportsYesterday('2026-10-30'), '2026-10-29');
  assert.equal(aiReportsYesterday('2026-01-01'), '2025-12-31');
  assert.equal(aiReportsYesterday('2024-03-01'), '2024-02-29');
});

test('selected day shows the prior work day without discarding other authors', () => {
  const rows = [
    {id:'old',author:'其他',content:'2025-12-31\n旧年汇报',created_at:'2026-01-02T00:00:00Z'},
    {id:'new',author:'Gemini',content:'2026-01-01\n当天汇报',created_at:'2026-01-02T00:00:00Z'}
  ];
  assert.deepEqual(reportsForDailyDate(rows, '2026-01-01').map(row => row.id), ['old']);
  assert.equal(rows.length, 2);
});

test('report order is GPT, BOT, GEMINI then other authors regardless of input order', () => {
  const rows = [
    {id:'g',author:'Gemini',created_at:'2026-10-29T08:00:00Z'},
    {id:'o',author:'Other',created_at:'2026-10-29T01:00:00Z'},
    {id:'b',author:'Grok Bot-小小鱼',created_at:'2026-10-29T03:00:00Z'},
    {id:'a',author:'ChatGPT-dot小鱼',created_at:'2026-10-29T09:00:00Z'},
    {id:'a2',author:'ChatGPT-dot小鱼',created_at:'2026-10-29T02:00:00Z'}
  ];
  const expected = ['a2','a','b','g','o'];
  assert.deepEqual(sortAiReports(rows).map(row => row.id), expected);
  assert.deepEqual(sortAiReports([...rows].reverse()).map(row => row.id), expected);
  assert.equal(rows[0].id, 'g');
});

test('reads all pages before selecting a day, including more than 100 reports', async () => {
  const first = Array.from({length:100}, (_, i) => ({id:String(i),content:'2026-10-29\nwork',created_at:'2026-10-30T03:00:00Z'}));
  const paths=[];
  const rows=await readAllAiReports(async path => { paths.push(path); return paths.length===1 ?
    {items:first,has_more:true} : {items:[{id:'100',content:'2026-10-29\nmore',created_at:'2026-10-30T03:00:00Z'}],has_more:false}; });
  assert.equal(rows.filter(row=>reportDay(row)==='2026-10-29').length,101);
  assert.deepEqual(paths,['/ai-reports?offset=0','/ai-reports?offset=100']);
});
