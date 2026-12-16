import test from 'node:test';
import assert from 'node:assert/strict';
import {paintAiDailyReminders, renderAiReports} from '../web/pages/ai-reports.mjs';

function withReminderDom(t) {
  const previous = globalThis.document;
  // The 待拍板 card starts hidden, as renderAiReports writes it.
  const elements = new Map([['.ai-decision-top', {hidden: true, dataset: {}}]]);
  const root = {querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, {});
    return elements.get(selector);
  }};
  globalThis.document = {querySelector: () => root};
  t.after(() => { globalThis.document = previous; });
  return {
    hidden: () => elements.get('.ai-decision-top').hidden,
    open: () => elements.get('.ai-decision-top').open,
    html: () => (elements.get('#ai-decision-title')?.innerHTML || '') + (elements.get('#ai-reminder-list')?.innerHTML || ''),
    status: () => elements.get('#ai-reminder-status')?.textContent
  };
}

// 待拍板 shows only the 待你拍板 items of a reminder, rendered with the same safe Markdown as before.
const ask = (...items) => '**昨天做了什么**\n- 合成：其他段落不显示\n**待你拍板**\n' + items.map((text, i) => `${i + 1}. ${text}`).join('\n') +
  '\n已按你的决定执行：合成：不显示';
test('the 待拍板 panel renders only the decision items, with bold and lists', t => {
  const dom = withReminderDom(t);
  assert.match(renderAiReports(), /class="[^"]*\bai-decision-top\b/);
  paintAiDailyReminders({items: [{summary: ask('**日期字段**：2030-01-01', '核对原文')}]});
  const html = dom.html();
  assert.match(html, /<li class="ai-report-markdown"><p><strong>日期字段<\/strong>：2030-01-01<\/p><\/li>/);
  assert.match(html, /核对原文/);
  assert.match(html, /待拍板 <b>2<\/b>/);
  assert.doesNotMatch(html, /其他段落不显示|已按你的决定执行|\*\*日期字段/);
  assert.equal(dom.hidden(), false, 'something waits, so the card shows');
});

for (const heading of ['**待你拍板事项**', '三、待你拍板']) {
  test(`an open question under ${heading} keeps the decision card visible`, t => {
    const dom = withReminderDom(t);
    paintAiDailyReminders({items: [{summary: heading + '\n1. 周报换图吗？'}]});
    assert.equal(dom.hidden(), false);
    assert.match(dom.html(), /待拍板 <b>1<\/b>[\s\S]*周报换图吗？/);
  });
}

test('decision links and markup use the existing escaped-text Markdown policy', t => {
  const dom = withReminderDom(t);
  paintAiDailyReminders({items: [{summary: ask('[资料](https://example.com/a?x=1&y=2)', '[危险](javascript:alert(1))',
    '<img src=x onerror=alert(1)> <script>alert(1)</script>')}]});
  const html = dom.html();
  assert.match(html, /href="https:\/\/example.com\/a\?x=1&amp;y=2" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<script\b|<img\b|href="javascript:/);
});

test('plain decision text and incomplete markers remain readable', t => {
  const dom = withReminderDom(t);
  paintAiDailyReminders({items: [{summary: ask('原文 <内容> 未闭合 **标记')}]});
  assert.match(dom.html(), /<p>原文 &lt;内容&gt; 未闭合 \*\*标记<\/p>/);
  assert.equal(dom.status(), '');
});

test('the card stays folded while loading and on an empty day; a failed read still shows', t => {
  const dom = withReminderDom(t);
  paintAiDailyReminders(null, '', true);
  assert.equal(dom.status(), '正在读取工作提醒…');
  assert.equal(dom.html(), '');
  assert.equal(dom.hidden(), true, 'no flash of an empty card while reading');
  paintAiDailyReminders({items: []});
  assert.equal(dom.status(), '');
  assert.match(dom.html(), /待拍板 · 0/);
  assert.doesNotMatch(dom.html(), /ai-decision-how/, '空的时候不再写一句「没有待拍板」');
  assert.equal(dom.hidden(), false);
  assert.equal(dom.open(), false);
  paintAiDailyReminders(null, '读取失败 <原样>');
  assert.equal(dom.status(), '读取失败 <原样>');
  assert.equal(dom.html(), '待拍板');
  assert.equal(dom.open(), true);
  assert.equal(dom.hidden(), false, 'a failed read is shown, not mistaken for an empty day');
});

test('answered questions and a reminder without a 待你拍板 section fold the card; one open question brings it back', t => {
  const dom = withReminderDom(t);
  paintAiDailyReminders({items: [{summary: ask('合成：换标题（已采纳）', '合成：改规则 — 待定')}]});
  assert.equal(dom.open(), false, 'every question already answered');
  assert.match(dom.html(), /待拍板 · 0/);
  paintAiDailyReminders({items: [{summary: '合成：另一种写法，没有单列那一节\n- 一条'}]});
  assert.equal(dom.open(), false, 'no 待你拍板 section: the details stay in AI汇报');
  assert.match(dom.html(), /待拍板 · 0/);
  paintAiDailyReminders({items: [{summary: ask('合成：要不要补图')}, {summary: '合成：另一种写法'}]});
  assert.equal(dom.hidden(), false);
  // As before: the open question, then the note pointing the other reminder to AI汇报.
  assert.match(dom.html(), /待拍板 <b>1<\/b>[\s\S]*要不要补图[\s\S]*详细内容在「AI汇报」/);
});

test('a reload keeps the card as it was until the answer arrives', t => {
  const dom = withReminderDom(t);
  paintAiDailyReminders({items: [{summary: ask('合成：要不要补图')}]});
  paintAiDailyReminders(null, '', true);
  assert.equal(dom.hidden(), false, 'an open card does not jump away while reading');
  assert.equal(dom.status(), '正在读取工作提醒…');
  paintAiDailyReminders({items: [{summary: ask('合成：要不要补图（已采纳）')}]});
  assert.equal(dom.open(), false, 'answered meanwhile: now it folds');
  assert.equal(dom.status(), '');
});

test('repeated rendering preserves every source field, order and summary bytes', t => {
  const dom = withReminderDom(t);
  const rows = Object.freeze([
    Object.freeze({id: 'one', date: '2030-01-01', source_key: 'synthetic:one', summary: ask('第一条')}),
    Object.freeze({id: 'two', date: '2030-01-01', source_key: 'synthetic:two', summary: ask('第二条')})
  ]);
  const data = Object.freeze({date: '2030-01-01', items: rows});
  const before = JSON.stringify(data);
  paintAiDailyReminders(data);
  const first = dom.html();
  paintAiDailyReminders(data);
  assert.equal(dom.html(), first);
  assert.equal(JSON.stringify(data), before);
  assert.ok(first.indexOf('第一条') < first.indexOf('第二条'));
  assert.equal((first.match(/<li class="ai-report-markdown"/g) || []).length, 2);
});

test('leaving the page before a reminder render is harmless', t => {
  const previous = globalThis.document;
  globalThis.document = {querySelector: () => null};
  t.after(() => { globalThis.document = previous; });
  assert.doesNotThrow(() => paintAiDailyReminders({items: [{summary: '# 不应插入其他页面'}]}));
});

test('a 待你拍板 line that only says there is nothing to decide is not counted as a decision', t => {
  const dom = withReminderDom(t);
  paintAiDailyReminders({items: [{summary: '**昨天做了什么**\n- 发文\n**待你拍板**\n1. 今天没有要你拍板的事'}]});
  assert.doesNotMatch(dom.html(), /<b>1<\/b>/);
  assert.equal(dom.open(), false, 'nothing to decide, so the card folds away');
  paintAiDailyReminders({items: [{summary: '**待你拍板**\n1. 今天没有要你拍板的事\n2. 要不要补一张图？'}]});
  assert.match(dom.html(), /待拍板 <b>1<\/b>/);
  assert.match(dom.html(), /要不要补一张图/);
  assert.equal(dom.hidden(), false);
});
