import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {renderAiReports} from '../web/pages/ai-reports.mjs';
import {renderWeeklyReview} from '../web/pages/review-weekly.mjs';
import {renderReportReview} from '../web/pages/review-ai.mjs';
import {renderContentReviewContent} from '../web/pages/content-review.mjs';
import {normalizeReviewData} from '../web/core/review-data.mjs';
import {diaryDay} from '../web/pages/diary.mjs';
import {voiceKey} from '../shared/diary-voice.mjs';

function luminance(hex) {
  const linear = hex.match(/../g).map(pair => parseInt(pair, 16) / 255)
    .map(s => s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}
function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('第 2 条：内容复盘爆/中/扑数据色在素描和各旧皮肤下区分清楚，且实心与浅底标签均达 AA 对比度', async () => {
  const tokens = await readFile(new URL('../public/tokens.css', import.meta.url), 'utf8');
  const reviewCss = await readFile(new URL('../public/review.css', import.meta.url), 'utf8');

  const warmBlock = tokens.split('/* Content review:')[1].split('/* Device skins.')[0];
  const blocks = [['warm', warmBlock]];
  for (const skin of ['sketch', 'night', 'plain', 'journal']) {
    blocks.push([skin, tokens.split(`:root[data-skin="${skin}"] {`)[1].split('}')[0]]);
  }

  for (const [skin, block] of blocks) {
    const vars = Object.fromEntries(
      [...block.matchAll(/--review-data-([a-z-]+):#([a-f0-9]{6});/g)].map(m => [m[1], m[2]])
    );
    for (const key of ['hit', 'middle', 'flop', 'on-solid']) {
      assert.ok(vars[key], `${skin} defines --review-data-${key}`);
    }
    // 爆、中、扑三色互不相同，素描下「爆」不再落回墨黑按钮色 #23211e
    assert.equal(new Set([vars.hit, vars.middle, vars.flop]).size, 3, `${skin} keeps 3 distinct verdict colors`);
    if (skin === 'sketch') assert.notEqual(vars.hit, '23211e', 'sketch hit is warm terracotta, not ink black');

    for (const role of ['hit', 'middle', 'flop']) {
      assert.ok(contrast(vars['on-solid'], vars[role]) >= 4.5, `${skin} solid ${role} meets AA`);
      assert.ok(contrast(vars[`${role}-ink`], vars[`${role}-bg`]) >= 4.5, `${skin} pill ${role} meets AA`);
    }
  }

  // 散点图、文章明细、子面板统一读取 --review-data-*，不再把 --trend-hit 绑到 --skin-accent
  assert.doesNotMatch(reviewCss, /--trend-hit:\s*var\(--skin-accent/);
  // 漏斗诊断「卡在哪」四类提示各自有区分样式
  for (const selector of [
    '#content-review .review-funnel-tag',
    '#content-review .review-funnel-tag.is-impressions',
    '#content-review .review-funnel-tag.is-completion_rate',
    '#content-review .review-funnel-ok',
  ]) {
    assert.ok(reviewCss.includes(selector), `missing CSS rule ${selector}`);
  }
});

test('第 3 条：内容复盘顶部账号切换与功能导航在排版和样式上分层区分，且保留原有无障碍语义', async () => {
  const reviewCss = await readFile(new URL('../public/review.css', import.meta.url), 'utf8');
  const data = normalizeReviewData({
    articles: [{id: 'a1', account: 'V字', title: '合成文章', published_at: '2026-12-16T04:00:00Z', publish_status: 'published'}],
    snapshots: [{id: 's1', article_id: 'a1', snapshot_date: '2026-12-16', age_hours: 24, reads: 320, ctr: 6.5, impressions: 5000}],
  });
  const html = renderContentReviewContent(data, {
    account: 'V字', now: '2026-12-17T02:00:00Z', filters: {}, secondary: 'articles', article: '', loading: false, error: '',
  });
  assert.match(html, /class="page-tabs segmented review-account-tabs" role="group" aria-label="切换账号"/);
  assert.match(html, /class="review-secondary-tabs" role="tablist" aria-label="内容复盘"/);
  assert.match(reviewCss, /#content-review\.review-list-fullscreen \.review-secondary-bar\s*\{[^}]*display:none/);
  // 顶栏纵向分两层：账号切换只显示两个等宽选项与实心选中胶囊，功能导航改为底线标签栏
  assert.match(reviewCss, /#content-review \.review-secondary-bar:has\(> \.review-account-tabs\)\s*\{[^}]*flex-direction:column/);
  assert.doesNotMatch(reviewCss, /\.review-account-tabs::before/);
  assert.match(reviewCss, /\.review-account-tabs\.page-tabs\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.equal((html.match(/data-review-account=/g) || []).length, 2);
  assert.match(reviewCss, /#content-review \.review-secondary-tabs button\[aria-selected="true"\]\s*\{[^}]*border-bottom-color:var\(--color-primary\)/);
});

test('第 4 条：AI 日报移除底部「历史周报」折叠入口，保留周报标签页与历史周报数据能力', async () => {
  const html = renderAiReports();
  assert.doesNotMatch(html, /ai-experiments|历史周报/);
  const controllerSource = await readFile(new URL('../web/ai-reports-controller.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(controllerSource, /loadExperimentsPanel/);

  // 顶部「周报」标签页和历史周报渲染数据层完好保留
  assert.match(html, /data-ai-daily-tab="weekly"/);
  const weeklyHtml = renderWeeklyReview({
    reports: [
      {id: 'w2', account: 'V字', period_type: 'weekly', period_start: '2026-12-07', period_end: '2026-12-13', summary_md: '最新合成周报'},
      {id: 'w1', account: 'V字', period_type: 'weekly', period_start: '2026-11-30', period_end: '2026-12-06', summary_md: '往期合成周报'},
    ],
  }, {account: 'V字', now: '2026-12-17T02:00:00Z'});
  assert.match(weeklyHtml, /最新合成周报/);
  assert.match(weeklyHtml, /往期周复盘（1 份）/);
  const keptArchive = renderReportReview({}, {
    account: 'V字',
    ai: {status: 'ready', data: {account: 'V字', weekly: [{period_start: '2026-12-07', period_end: '2026-12-13', summary_md: '保留的历史周报数据'}]}},
  });
  assert.match(keptArchive, /保留的历史周报数据/);
});

test('第 5 条：日记页清楚区分录音总结、带细竖线的录音原文折叠行与当天碎碎念', async () => {
  const workbenchCss = await readFile(new URL('../public/workbench.css', import.meta.url), 'utf8');
  const longText = Array.from({length: 16}, (_, i) => `合成录音正文第${i + 1}句，记录今天傍晚散步与复盘细节。`).join('');
  const key = voiceKey(longText);
  const body = `# 2026年12月16日 星期三 · 7分 · 合成小结
## 得到大脑当天语音速记原文

**🎙 录音 · 12月16日 20:12**

${longText}

## 网站当天碎碎念汇总

**01:06**

- 第一条合成碎碎念。

**12:38**

- 第二条合成碎碎念。
`;
  const voices = {[key]: [{title: '阶段收尾', points: ['合成要点一', '合成要点二']}]};
  const html = diaryDay({date: '2026-12-16', today: '2026-12-17'}, {
    entries: [{id: 'e1', date: '2026-12-16', title: '合成小结', score: 7, body, voices}],
    recordings: [],
    warnings: [],
  });

  // 1. 「录音总结」单独一块、默认打开，每段仍写着时间
  assert.match(html, /<details class="dj-block" data-block="sum" open><summary><h2>录音总结<\/h2><\/summary>[\s\S]*?<time>20:12<\/time>/);
  assert.match(html, /<div class="dj-sum"><h4>阶段收尾<\/h4><ul><li>合成要点一<\/li><li>合成要点二<\/li><\/ul><\/div>/);
  // 2. 下方改为「录音原文」折叠行，正文包在 .dj-orig-body 内供左侧细竖线样式承载
  assert.match(html, /<details class="dj-orig" data-orig="[^"]+"><summary>看原文<\/summary><div class="dj-orig-body"><p>合成录音正文第1句/);
  assert.match(workbenchCss, /\.dj-orig-body\s*\{[^}]*border-left:1\.5px solid var\(--color-divider-strong\)/);
  // 3. 碎碎念只有一块，排在录音原文后面，各条保留各自时间
  assert.equal((html.match(/data-block="notes"/g) || []).length, 1);
  assert.ok(html.indexOf('dj-orig-body') < html.indexOf('data-block="notes"'));
  assert.ok(html.indexOf('data-block="notes"') < html.indexOf('<time>01:06</time>'));
  assert.ok(html.indexOf('<time>01:06</time>') < html.indexOf('<time>12:38</time>'));
});
