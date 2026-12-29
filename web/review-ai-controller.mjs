import {recentArticles} from '../shared/review-analytics.mjs';
import {reviewPublishState} from '../shared/review-publish-state.mjs';
import {patternStats} from '../shared/review-experiments.mjs';
import {captureLogin} from './core/state.mjs';
import {apiNetwork} from './core/api.mjs';

// One shared view of the AI state for the review page, the reminders page and settings.
let aiLogin=captureLogin();
let ai = {status:'idle', messages:{}}, account = '', ticket = 0, aiReadDone = false, aiReadContext = null;
// 每个账号最近一次读到的 AI 结果（只在内存里，换登录就清空）：换号时先摆这个账号自己的，不会露出另一个账号的。
const aiByAccount = new Map();
const listeners = new Set();
const emit = () => { for (const listener of listeners) listener(); };
const request = (path, options = {}) => apiNetwork(path, {...options, suppressAuthRedirect:true});
export function reviewAiView() {
  if (!aiLogin()) resetReviewAi();
  return ai;
}
export function watchReviewAi(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function resetReviewAi() {
  aiLogin = captureLogin();
  ticket++; ai = {status:'idle', messages:{}};
  account = ''; aiReadDone = false; aiReadContext = null; aiByAccount.clear();
}

export function withReviewArticles(summary, page, account) {
  if (summary?.account !== account || !Array.isArray(page?.articles) || !Number.isSafeInteger(page.readRevision)) return null;
  if (!page.articles.every(row => row.account === account && 'reads_24h' in row && 'verdict' in row)) return null;
  const {article_stats, ...data} = summary;
  const titles = page.articles.filter(row => !row.title_pattern && !data.titles[row.id]).length;
  const published = page.articles.filter(row => reviewPublishState(row) === 'published').sort(recentArticles);
  return {...data, patterns:patternStats(published,data.titles), pending:{...data.pending,titles}};
}

export async function loadReviewAi(nextAccount = 'V字', {force = false, silent = false, context, page} = {}) {
  reviewAiView();
  // 能不能直接用，看结果里写的是哪个账号；正在读的那次要是已经跟着别的页取消了，就不算在读。
  const mine = ai.data?.account === nextAccount;
  const inFlight = ai.status === 'loading' && !aiReadContext?.controller?.signal.aborted;
  if (!force && account === nextAccount && (inFlight || ai.status === 'ready' && mine && aiReadDone)) return;
  if (!mine) {
    const saved = aiByAccount.get(nextAccount);
    ai = saved ? {...ai, status:'ready', data:saved, error:''} : {...ai, status:'idle', data:undefined, error:''};
  }
  account = nextAccount; aiReadDone = false; aiReadContext = context || null;
  const current = ++ticket, quiet = ai.status === 'ready';
  if (!quiet) ai = {...ai, status:'loading'};
  if (!quiet || !mine) emit();
  try {
    // 内容复盘把这一页的取消信号带进来：换页时和主资料一起取消。
    const path = '/review/ai?account=' + encodeURIComponent(nextAccount), options = context ? {context} : {};
    let data = await request(path, page ? {...options, headers:{'X-Review-Articles':'page'}} : options);
    if (page && data?.article_stats === 'page') {
      const rows = await page;
      if (current !== ticket || !aiLogin()) return;
      data = withReviewArticles(data,rows,nextAccount) || await request(path,options);
    }
    if (current !== ticket || !aiLogin()) return;
    aiReadDone = true;
    if (data?.account) aiByAccount.set(data.account, data);
    if (silent && quiet && JSON.stringify(data) === JSON.stringify(ai.data)) return;
    ai = {...ai, status:'ready', data, error:'', ...(ai.dirty ? {} : {draft:structuredClone(data.settings)})};
  } catch (error) {
    if (current !== ticket || !aiLogin()) return;
    // 换页取消的不算出错：回到没读过（摆着的是这个账号自己的就留着），下次进来再读。
    if (error.name === 'AbortError') { if (!quiet) { ai = {...ai, status:'idle'}; emit(); } return; }
    ai = quiet ? ai : {...ai, status:'error', error:error.message || 'AI 结果读取失败'};
  }
  emit();
}
async function loadModels() {
  if (ai.models?.length || ai.modelsLoading) return;
  const same = aiLogin;
  ai = {...ai, modelsLoading:true, modelsError:''}; emit();
  try {
    const data = await request('/review/ai/models');
    if (same !== aiLogin || !same()) return;
    ai = {...ai, models:data.models || [], modelsLoading:false};
  } catch (error) {
    if (same !== aiLogin || !same()) return;
    ai = {...ai, models:[], modelsLoading:false, modelsError:error.message || '模型列表读取失败，可稍后再试'};
  }
  emit();
}
const say = (key, text, error = false) => { ai = {...ai, messages:{...ai.messages, [key]:text ? {text, error} : null}}; };
const done = {titles:data => data.labelled ? `已归类 ${data.labelled} 篇${data.remaining ? `，还剩 ${data.remaining} 篇` : ''}。` : '没有需要归类的标题。',
  benchmarks:data => data.done ? `已拆解 ${data.done} 篇${data.remaining ? `，还剩 ${data.remaining} 篇` : ''}。` : '没有需要拆解的爆文。'};
async function runFeature(feature, once = {}) {
  if (ai.busy || !done[feature]) return;
  const same = aiLogin;
  ai = {...ai, busy:feature, options:''}; say(feature, ''); emit();
  try {
    const body = {account, ...(once.model ? {model:once.model} : {}), ...(once.effort ? {effort:once.effort} : {})};
    const result = await request('/review/ai/' + feature, {method:'POST', body});
    if (same !== aiLogin || !same()) return;
    say(feature, done[feature](result));
  } catch (error) {
    if (same !== aiLogin || !same()) return;
    say(feature, error.message || '没有完成，请稍后重试。', true);
  }
  ai = {...ai, busy:'', once:{}};
  await loadReviewAi(account, {force:true});
}
async function changeRule(target, context) {
  const same = aiLogin;
  const id = target.dataset.ruleId, status = target.dataset.status;
  const playbook = context.playbooks().find(item => String(item.id) === target.dataset.playbookId);
  if (!playbook?.content_hash || ai.busy) return;
  ai = {...ai, busy:'rule:' + id}; say('rules', ''); emit();
  try {
    const saved = await request('/review/rules/' + encodeURIComponent(id), {method:'PATCH',
      body:{account:playbook.account, playbook_id:playbook.id, expected_hash:playbook.content_hash, save_id:crypto.randomUUID(), status}});
    if (same !== aiLogin || !same()) return;
    context.applyPlaybook(saved);
    say('rules', status === 'trial' ? '已进入试验。之后用了这条的文章会自动对比。' : status === 'kept' ? '已采纳，记入规则。' : '已放弃这条。');
  } catch (error) {
    if (same !== aiLogin || !same()) return;
    say('rules', error.status === 409 ? '规则刚刚被更新过，已重新读取，请再点一次。' : error.message || '没有保存，请重试。', true);
    if (error.status === 409) context.reload?.();
  }
  ai = {...ai, busy:''}; emit();
}
/** Clicks on any [data-ai-action] control. `context` supplies the page's playbooks and how to store an updated one. */
export function reviewAiClick(target, context = {}) {
  if (!aiLogin()) { resetReviewAi(); return false; }
  const action = target.dataset.aiAction, feature = target.dataset.aiFeature;
  if (action === 'reload') { void loadReviewAi(account || context.account, {force:true}); return true; }
  if (action === 'options') { ai = {...ai, options:ai.options === feature ? '' : feature, once:{}}; emit(); void loadModels(); return true; }
  if (action === 'run') { void runFeature(feature, ai.options === feature ? ai.once : {}); return true; }
  if (action === 'rule-status') { void changeRule(target, context); return true; }
  return false;
}
/** Change events from the one-off selectors and the settings form. Returns true when handled. */
export function reviewAiInput(target) {
  if (!aiLogin()) return false;
  if (target.dataset.aiOnce) { ai = {...ai, once:{...ai.once, [target.dataset.aiOnce]:target.value}}; return true; }
  const key = target.dataset.aiSetting;
  if (!key || !ai.data) return false;
  const draft = structuredClone(ai.draft || ai.data.settings);
  if (key === 'daily_limit') draft.daily_limit = target.value === '' ? NaN : Number(target.value); // 空着不当成 0
  else draft.vocabulary = target.value;
  ai = {...ai, draft, dirty:true}; say('settings', '');
  return true;
}
export async function saveReviewAiSettings() {
  if (!reviewAiView().draft || ai.busy) return;
  if (!Number.isInteger(ai.draft.daily_limit) || ai.draft.daily_limit < 0 || ai.draft.daily_limit > 200) { say('settings', '每日上限请填 0 到 200 的整数', true);
    emit(); return; }
  const sent = ai.draft, session = aiLogin; // 只交这一块的两项；每个功能用哪家另外存
  ai = {...ai, busy:'settings'}; say('settings', ''); emit();
  try {
    const saved = await request('/review/ai/settings', {method:'PUT', body:{daily_limit:sent.daily_limit, vocabulary:sent.vocabulary || ''}});
    if (session !== aiLogin || !session()) return;
    const withSettings = data => ({...data, settings:saved.settings, usage:{...data?.usage, limit:saved.settings.daily_limit}});
    // 设置不分账号：各账号留着的那份也一起换成新的。
    for (const [name, data] of aiByAccount) aiByAccount.set(name, withSettings(data));
    // 保存的时候又改了几个字：留着，还能再存。
    const later = ai.draft !== sent;
    ai = {...ai, dirty:later, draft:later ? ai.draft : structuredClone(saved.settings), data:withSettings(ai.data)};
    say('settings', later ? '' : '已保存');
  } catch (error) { if (session !== aiLogin || !session()) return; say('settings', error.message || '保存失败，请重试', true); }
  ai = {...ai, busy:''}; emit();
}
