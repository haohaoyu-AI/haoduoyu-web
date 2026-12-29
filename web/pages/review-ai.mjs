import {e} from '../core/dom.mjs';
import {enrichArticles} from '../../shared/review-analytics.mjs';
import {experiments, patternStats, ruleNames} from '../../shared/review-experiments.mjs';
import {renderReviewMarkdown} from '../core/review-markdown.mjs';

export const AI_FEATURE_LABELS = {weekly:'周报', titles:'标题归类', benchmarks:'爆文拆解', diagnosis:'单篇文章分析', body:'大小便周小结',
  todo:'待办和碎碎念', recording:'录音整理', diary:'一句话总结今天', transcribe:'录音转文字', realtime:'实时字幕'};
const PROVIDERS = {openai:'OpenAI', claude:'Claude', gemini:'Gemini', compatible:'兼容服务'};
export const AI_EFFORT_LABELS = [['','模型默认'],['low','低'],['medium','中'],['high','高']];
const known = value => value !== null && value !== undefined && Number.isFinite(value);
const reads = value => !known(value) ? '—' : value >= 10000 ? `${(value / 10000).toFixed(1)} 万` : Math.round(value).toLocaleString('zh-CN');
const rate = value => known(value) ? `${value.toFixed(1)}%` : '—';
const busy = (ai, key) => ai?.busy === key;
// Patterns are often recorded as bare rule codes ("T3"); show the rule's own words first and the code after.
const nameCache = new WeakMap();
function namesOf(data) {
  const books = data?.playbooks;
  if (!Array.isArray(books)) return new Map();
  if (!nameCache.has(books)) nameCache.set(books, ruleNames(books));
  return nameCache.get(books);
}
function patternHtml(pattern, names) {
  return names.has(pattern) ? `${e(names.get(pattern))} <small class="review-pattern-code">${e(pattern)}</small>` : e(pattern);
}
const button = (label, action, attrs = '', kind = 'btn small') =>
  `<button class="${kind}" type="button" data-ai-action="${action}" ${attrs}>${e(label)}</button>`;

/** Model and effort for one run only; the saved defaults stay as they are. */
function onceOptions(ai, feature) {
  if (ai?.options !== feature) return '';
  const models = ai.models?.length ? ai.models : [];
  return `<div class="review-ai-once" role="group" aria-label="仅这一次的模型和强度"><label>模型<select class="input" data-ai-once="model">
    <option value="">按设置</option>${models.map(id => `<option value="${e(id)}"${ai.once?.model === id
      ? ' selected' : ''}>${e(id)}</option>`).join('')}</select></label>
    <label>强度<select class="input" data-ai-once="effort"><option value="">按设置</option>${AI_EFFORT_LABELS.slice(1).map(([id,label]) =>
      `<option value="${id}"${ai.once?.effort === id ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
    <span class="review-note">${ai.modelsError ? e(ai.modelsError) : models.length ? '只对这一次生效' : '正在读取模型列表…'}</span></div>`;
}
function runControls(ai, feature, label) {
  const working = busy(ai, feature);
  return `<div class="review-ai-run">${button(working ? '正在生成…' : label, 'run', `data-ai-feature="${feature}"${working || ai?.busy ? ' disabled' : ''}`,
    'btn small primary')}
    ${button('⚙', 'options', `data-ai-feature="${feature}" aria-label="这一次用别的模型或强度" aria-expanded="${ai?.options === feature}"`, 'btn small review-ai-gear')}
    ${onceOptions(ai, feature)}</div>`;
}
function notice(ai, feature) {
  const message = ai?.messages?.[feature];
  return message ? `<p class="review-ai-message${message.error ? ' is-error' : ''}" role="${message.error ? 'alert' : 'status'}">${e(message.text)}</p>` : '';
}
function unavailable(ai) {
  if (!ai || ai.status === 'loading') return '<p class="review-note hdy-wait" role="status">正在读取 AI 结果…</p>';
  if (ai.status === 'error') return `<p class="review-ai-message is-error" role="alert">${e(ai.error || 'AI 结果读取失败')} ${button('重试', 'reload')}</p>`;
  if (!ai.data?.configured) return '<p class="review-note">还没有能用的钥匙，到「设置 → API 管理」里添加。</p>';
  return '';
}
function evidenceLine(live) {
  if (!live.n_with) return live.tagged ? `已有 ${live.tagged} 篇用了这条，数据还没满 24 小时。` : '还没有文章标明用了这条。';
  const compare = live.n_without ? `；同期没用的 ${live.n_without} 篇：阅读 ${reads(live.reads_without)}，点击率 ${rate(live.ctr_without)}` : '';
  return `用了的 ${live.n_with} 篇：阅读中位数 ${reads(live.reads_with)}，点击率 ${rate(live.ctr_with)}${compare}。`;
}
function ruleCard(rule, ai) {
  const working = ai?.busy === 'rule:' + rule.rule_id, canWrite = Boolean(rule.playbook.content_hash);
  const attrs = `data-rule-id="${e(rule.rule_id)}" data-playbook-id="${e(rule.playbook.id)}"${working || ai?.busy || !canWrite ? ' disabled' : ''}`;
  const trial = rule.status === 'trial', live = rule.live;
  const actions = trial ? `${button('采纳', 'rule-status', `data-status="kept" ${attrs}`, 'btn small primary')}
      ${button('放弃', 'rule-status', `data-status="dropped" ${attrs}`)}${live.ready ? '' : '<span class="review-note">样本还少，建议先继续观察</span>'}`
    : `${button('同意试验', 'rule-status', `data-status="trial" ${attrs}`, 'btn small primary')}${button('不采纳', 'rule-status', `data-status="dropped" ${attrs}`)}`;
  const progress = trial ? `<div class="review-exp-progress"><span class="review-exp-bar"><i class="review-exp-fill review-exp-fill-${Math.min(6,
    live.n_with)}"></i></span>
      <strong>${live.n_with}/${live.needed} 篇</strong>${live.ready ? '<span class="review-exp-ready">可以下结论</span>' : ''}</div>
      <p class="review-exp-evidence">${e(evidenceLine(live))}</p>` : '';
  return `<article class="review-exp-card${trial ? ' is-trial' : ''}"><p class="review-exp-text">${e(rule.text || rule.rule_id)}</p>${progress}
    <div class="review-exp-actions">${actions}</div><span
      class="review-exp-id">${e(rule.rule_id)} · ${e(rule.playbook.account)} v${e(rule.playbook.version)}</span></article>`;
}
/** The experiment loop: suggestions waiting for a yes or no, then trials with live numbers. */
export function renderExperiments(data, vm, {compact = false} = {}) {
  const ai = vm.ai, rows = enrichArticles(data, {account: vm.account});
  const rules = experiments(data.playbooks, rows, {explicit: ai?.data?.candidates || {}});
  const waiting = rules.filter(rule => rule.status === 'candidate').slice(0, 8), running = rules.filter(rule => rule.status === 'trial');
  if (compact && !waiting.length && !running.length) return '';
  const message = ai?.messages?.rules;
  const group = (title, hint, items, none) => `<div class="review-exp-group"><h3>${title} <small>${items.length} 条</small></h3>${items.length
    ? `<p class="review-note">${hint}</p><div class="review-exp-list">${items.map(rule => ruleCard(rule,
      ai)).join('')}</div>` : `<p class="review-note">${none}</p>`}</div>`;
  return `<section class="review-exp" aria-label="小改试验"><div class="review-exp-head"><h2>小改试验</h2></div>
    ${message ? `<p class="review-ai-message${message.error ? ' is-error' : ''}" role="${message.error ? 'alert' : 'status'}">${e(message.text)}</p>` : ''}
    ${group('待你确认', '同意后进入试验；之后的文章标明用了它，数据会自动对比。', waiting, ai?.status === 'ready' ? '没有新的小改建议。' : '正在读取…')}
    ${group('进行中的试验', `每条攒够 ${running[0]?.live.needed ?? 6} 篇有数据的文章再下结论；阅读取发布后约 24 小时。`, running, '没有进行中的试验。')}</section>`;
}
function weeklySection(vm) {
  const ai = vm.ai;
  if (!ai || ai.status === 'loading') return '<p class="review-note hdy-wait">正在读取历史周报…</p>';
  if (ai.status === 'error') return `<p class="review-ai-message is-error" role="alert">${e(ai.error || '历史周报读取失败')} ${button('重试', 'reload')}</p>`;
  const reports = ai.data?.weekly || [];
  const body = report => `<div class="review-markdown review-weekly-body">${renderReviewMarkdown(report.summary_md || '')}</div>
    <p class="review-note">${e(report.period_start)} 至 ${e(report.period_end)} · ${e(report.model || '')}${report.effort
      ? ' · 强度' + e(AI_EFFORT_LABELS.find(([id]) => id === report.effort)?.[1] || '') : ''}</p>`;
  return `<details class="review-ai-block review-weekly-old"><summary>历史周报</summary>${reports.length ? reports.map(report => `<details
      class="review-weekly-old"><summary>${e(report.period_start)} 至 ${e(report.period_end)}</summary>${body(report)}</details>`).join('') :
      '<p class="review-note">暂无历史周报。</p>'}</details>`;
}
function patternSection(data, vm) {
  const ai = vm.ai, gate = unavailable(ai), rows = enrichArticles(data, {account: vm.account});
  const labels = ai?.data?.titles || {}, stats = patternStats(rows, labels), pending = ai?.data?.pending?.titles || 0, names = namesOf(data);
  const article = item => `<li><a class="review-title-button" href="?${e(new URLSearchParams({page:'review', account:vm.account,
    review_section:'articles', review_article:item.id}))}">${e(item.title || '未命名文章')}</a>
    <span class="review-note">阅读 ${e(reads(item.reads))}${item.verdict ? ' · ' + e(item.verdict) : ''}</span></li>`;
  // A pattern name alone is abstract, so every pattern leads with its best-read real title and opens to all of them.
  const block = item => { const best = item.articles[0], few = item.count < 3;
    const code = item.code && !names.has(item.pattern);
    return `<details class="review-pattern-item"><summary><span class="review-pattern-name">${patternHtml(item.pattern, names)}${code
      ? ` <small class="review-pattern-code">${e(item.code)}</small>` : ''}${few ? ' <small class="review-pattern-code">样本少</small>' : ''}</span>
      <span class="review-pattern-figures"><span><b>${item.count}</b> 篇</span><span>阅读中位数 <b>${e(reads(item.reads))}</b></span>
      <span>点击率 <b>${e(rate(item.ctr))}</b></span><span>爆款 <b>${item.hits}</b></span></span>
      <span class="review-pattern-example">例：${e(best?.title || '未命名文章')}<span class="review-note">（阅读 ${e(reads(best?.reads))}）</span></span></summary>
      <ul class="review-pattern-articles">${item.articles.map(article).join('')}</ul></details>`; };
  const table = stats.length ? `<div class="review-pattern-list">${stats.map(block).join('')}</div>
    <p class="review-note">每个套路下面的“例”是其中阅读最高的一篇，点开可以看全部文章。只统计有 24 小时数据的文章；少于 3 篇的套路仅供参考。</p>`
    : '<p class="review-note">还没有归类好的标题。</p>';
  return `<section class="review-ai-block" aria-label="标题套路"><div class="review-ai-head"><h2>标题套路</h2>
    <span class="review-note">${pending ? `${pending} 篇还没归类` : '全部已归类'}</span></div>
    ${gate || (pending ? runControls(ai, 'titles', `归类 ${Math.min(pending, 60)} 篇`) : '')}${notice(ai, 'titles')}${table}</section>`;
}
// Decisions are made in the daily reminders with the bot, so this panel only keeps the archive of past weekly reports.
export function renderReportReview(data, vm) {
  return `<div class="review-weekly-page">${weeklySection(vm)}</div>`;
}
/** Shown above the benchmark library: what the AI made of each headline. */
export function benchmarkAiBar(vm) {
  const ai = vm.ai, gate = unavailable(ai), pending = ai?.data?.pending?.benchmarks || 0;
  return `<div class="review-ai-block review-ai-bar"><div class="review-ai-head"><h2>爆文拆解</h2>
    <span class="review-note">${gate ? '' : pending ? `${pending} 篇未拆解` : '全部已拆解'}</span></div>
    ${gate || (pending ? runControls(ai, 'benchmarks', `拆解 ${Math.min(pending, 30)} 篇`) : '')}${notice(ai, 'benchmarks')}</div>`;
}
/** Every analysed headline, most-read first, so the next imitation can be picked from the list. */
export function renderBenchmarkBreakdown(data, vm) {
  const notes = vm.ai?.data?.benchmarks || {}, accounts = new Map((data.benchmarkAccounts || []).map(item => [String(item.id), item.name]));
  const used = new Set((data.articles || []).map(row => row.reference_article_id).filter(Boolean).map(String));
  const items = (data.benchmarkArticles || []).filter(item => notes[item.id]).sort((a, b) => (b.reads ?? 0) - (a.reads ?? 0)).slice(0, 30);
  const safe = value => { try { const url = new URL(String(value)); return ['http:','https:'].includes(url.protocol) ? url.href : ''; } catch { return ''; } };
  const list = items.map(item => { const url = safe(item.url), title = e(item.title || '未命名文章');
    return `<li class="review-breakdown-item"><div class="review-breakdown-title">${url ? `<a href="${e(url)}" target="_blank"
      rel="noopener noreferrer">${title}</a>` : title}
      <span class="review-note">${e(accounts.get(String(item.benchmark_account_id)) || '')} · 阅读 ${e(reads(item.reads))}${used.has(String(item.id))
        ? ' · 已仿写' : ''}</span></div>
      ${benchmarkAiNote(vm, item.id)}</li>`; }).join('');
  return `${benchmarkAiBar(vm)}${list ? `<ul class="review-breakdown-list">${list}</ul>` : ''}`;
}
export function benchmarkAiNote(vm, id) {
  const note = vm.ai?.data?.benchmarks?.[id];
  if (!note) return '';
  const part = (label, value) => value ? `<span><b>${label}</b>${e(value)}</span>` : '';
  return `<div class="review-ai-note">${part('套路', note.pattern)}${part('钩子', note.hook)}${part('题材', note.topic)}${part('可套用', note.template)}</div>`;
}
export function titlePattern(vm, row, data) {
  const own = row.title_pattern, label = own || vm.ai?.data?.titles?.[row.id], names = namesOf(data);
  const shown = names.has(label) ? names.get(label) : label, origin = own ? '已登记的标题套路' : 'AI 归类';
  return label ? `<span class="review-pattern-tag${own ? '' : ' is-ai'}" title="${e(origin + (shown === label ? '' : '：' + label))}">${e(shown)}</span>` : '';
}
/** 设置 → API 管理 →「用量与上限」：每天最多调用几次、常用词、最近运行。选哪家、用什么模型在 ai-feature-rows.mjs。 */
const runTime = value => value ? new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', month:'2-digit', day:'2-digit', hour:'2-digit',
  minute:'2-digit', hourCycle:'h23'}).format(new Date(value)) : '';
const RUN_STATUS = {succeeded:'成功', failed:'失败', running:'进行中'};
function runRow(run) {
  const failed = run.status === 'failed', used = [PROVIDERS[run.provider], run.model, run.effort &&
    '强度' + (AI_EFFORT_LABELS.find(([id]) => id === run.effort)?.[1] || run.effort)].filter(Boolean).join(' · ');
  const notes = [run.notice, run.message, run.effort_ignored ? '这个模型不支持强度，已忽略' : ''].filter(Boolean).join('；');
  return `<li><div><b>${e(AI_FEATURE_LABELS[run.feature] || run.feature)}</b><span class="${failed ? 'ai-run-failed' : 'muted'}">${
    RUN_STATUS[run.status] || e(run.status)}</span><time>${e(runTime(run.started_at))}</time></div>
    <small>${e(used)}${known(run.input_tokens) ? ` · 输入 ${run.input_tokens} / 输出 ${run.output_tokens ?? '—'}` : ''}</small>${
    notes ? `<p class="${failed ? 'ai-run-failed' : ''}">${e(notes)}</p>` : ''}</li>`;
}
function recentRuns(runs, {notices = [], runsOpen = false}) {
  const switches = notices.slice(0, 5).map(item => `<li>${e(item.text)} <time>${e(runTime(item.at))}</time></li>`).join('');
  return `<details id="ai-runs" class="settings-fold settings-row"${runsOpen ? ' open' : ''}><summary>最近运行</summary>
    ${switches ? `<h3>换过服务</h3><ul class="ai-switches">${switches}</ul>` : ''}
    ${runs.length ? `<ul class="ai-runs">${runs.map(runRow).join('')}</ul>` : '<p class="muted">最近三天没有运行记录。</p>'}</details>`;
}
export function renderAiSettings(ai, extra = {}) {
  const box = html => `<section id="ai-settings" class="card panel ai-settings" aria-label="用量与上限"><h2>用量与上限</h2>${html}</section>`;
  if (!ai || ai.status === 'loading') return box('<p class="hdy-wait" role="status">正在读取…</p>');
  if (ai.status === 'error') return box(`<p role="alert">${e(ai.error || '读取失败')}</p>${button('重试', 'reload')}`);
  const data = ai.data, draft = ai.draft || data.settings, message = ai.messages?.settings, saving = ai.busy === 'settings';
  return box(`<p class="ai-today">今天用了 <b>${data.usage.used}</b> / ${data.usage.limit} 次${data.transcription?.minutes
      ? `，本月录音转文字约 ${data.transcription.minutes} 分钟` : ''}</p>
    <details id="ai-usage-edit"${extra.usageOpen||ai.dirty||saving||message?.error?' open':''}><summary class="ai-settings-line">修改调用上限和常用词</summary>
    <form id="ai-settings-form"><label class="ai-settings-limit">每天最多调用几次<input class="input" type="number" min="0" max="200" step="1"
      inputmode="numeric" data-ai-setting="daily_limit" value="${known(draft.daily_limit) ? draft.daily_limit : ''}"></label>
    <label class="ai-settings-limit ai-settings-words">常用词（转文字时照着写）<textarea class="input" rows="3" maxlength="500"
      data-ai-setting="vocabulary" placeholder="人名、专有名词，用顿号或换行隔开">${e(draft.vocabulary || '')}</textarea></label>
    <div class="form-actions"><button class="btn primary" type="submit"${saving || !ai.dirty ? ' disabled' : ''}>${saving ? '正在保存…' : '保存'}</button>
    <span role="${message?.error ? 'alert' : 'status'}" class="${message?.error ? 'ai-run-failed' : 'muted'}">${e(message?.text || (ai.dirty
      ? '有未保存的修改' : ''))}</span></div></form></details>${recentRuns(data.runs || [], extra)}`);
}
