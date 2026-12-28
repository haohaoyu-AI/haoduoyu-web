import {api} from './core/api.mjs';
import {captureLogin} from './core/state.mjs';

/** The label whose history view shows the weekly summary card. */
export const BODY_SUMMARY_LABEL = '大小便记录';
const STATS = [['bowel','排便'],['normal','正常'],['loose','偏稀'],['hard','偏硬'],['accidents','漏出'],['discomfort','不舒服']];
const REFRESH_MS = 5 * 60000;
const blankSummary = () => ({data:null, loadedAt:0, loading:null, busy:'', error:'', contextOpen:false, card:null, current:captureLogin()});
let view = blankSummary();

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const short = date => `${Number(date.slice(5,7))}/${Number(date.slice(8))}`;
const time = stamp => {
  const value = Date.parse(stamp);
  return Number.isFinite(value) ? new Date(value + 8 * 3600000).toISOString().slice(5,16).replace('T',' ').replace('-','/') : '';
};

/** Shown above the history list only while the label filter is the bowel/bladder label. */
export function paintBodySummary(root, label) {
  if (!view.current()) {
    view.card?.replaceChildren();
    view = blankSummary();
  }
  const section = root.querySelector('#body-summary');
  if (!section) return;
  const wasHidden = section.hidden;
  section.hidden = label !== BODY_SUMMARY_LABEL;
  if (section.hidden) return;
  view.card = section; // 切走再回来，页面换了一张新卡片；读取、生成结束时画到这张上
  if (!view.loading && (!view.data || Date.now() - view.loadedAt > REFRESH_MS)) return void load(section);
  // Other history repaints leave the card alone, so a background note being typed is not lost.
  if (wasHidden || !section.childElementCount) draw(section);
}

/** 当前页面上那张小结卡片；还没画过新的就用发起时那张。 */
const card = section => view.card || section;
async function load(section) {
  const {current} = view;
  view.error = '';
  view.loading = (async () => {
    try {
      const data = await api('/body-summary');
      if (!current()) return;
      view.data = data; view.loadedAt = Date.now();
      // Opening the page is enough: last week's summary is written the first time it is missing.
      if (view.data.configured && !view.data.last) await generate(section, 'last', false);
    } catch (error) { if (current()) view.error = error.message || '小结读取失败'; }
    finally { if (current()) { view.loading = null; draw(card(section)); } }
  })();
  draw(section);
}
async function generate(section, week, redo) {
  const {current} = view;
  if (!current() || view.busy) return;
  view.busy = week; view.error = ''; draw(card(section));
  try {
    const saved = await api('/body-summary', {method:'POST', body:{week, redo}});
    if (!current()) return;
    view.data = {...view.data, [week]:saved};
  } catch (error) { if (current()) view.error = error.message || '生成失败，请稍后再试'; }
  finally { if (current()) { view.busy = ''; draw(card(section)); } }
}
async function saveContext(section, text) {
  const {current} = view;
  if (!current() || view.busy) return;
  view.busy = 'context'; view.error = ''; draw(card(section));
  try {
    const saved = await api('/body-summary/context', {method:'PUT', body:{text}});
    if (!current()) return;
    view.data = {...view.data, context:saved.text}; view.contextOpen = false;
  } catch (error) { if (current()) view.error = error.message || '保存失败'; }
  finally { if (current()) { view.busy = ''; draw(card(section)); } }
}

/** This week's summary once it exists, otherwise last week's. */
function shown(data) {
  const current = data?.current, last = data?.last;
  return current && !current.empty ? current : last;
}
function stats(summary) {
  const row = el('div', 'body-summary-stats'), compare = [];
  // The comparison line appears only when the server had at least two whole weeks of earlier notes to average.
  const weeks = summary.previous_weeks >= 2 ? summary.previous_weeks : 0;
  for (const [key, name] of STATS) {
    const value = summary.stats?.[key];
    if (value === null || value === undefined) continue;
    const chip = el('span', 'body-summary-stat');
    chip.append(el('span', '', name), el('b', '', `${value} 次`));
    row.append(chip);
    const before = weeks ? summary.previous?.[key] : null;
    if (before !== null && before !== undefined) compare.push(`${name} ${Math.round(before)}`);
  }
  return compare.length ? [row, el('p', 'body-summary-compare', `前 ${weeks} 周平均每周：${compare.join(' · ')}`)] : [row];
}
function body(summary) {
  const nodes = [];
  if (summary.alerts?.length) {
    const box = el('div', 'body-summary-alert'); box.setAttribute('role', 'alert');
    box.append(el('strong', '', '建议联系医生'), ...summary.alerts.map(text => el('p', '', text)));
    nodes.push(box);
  }
  nodes.push(el('p', 'body-summary-headline', summary.headline), ...stats(summary));
  for (const part of summary.sections || []) {
    const block = el('div', 'body-summary-section'), list = el('ul');
    list.append(...part.points.map(point => el('li', '', point)));
    block.append(el('h4', '', part.title), list); nodes.push(block);
  }
  return nodes;
}
function contextEditor(section) {
  const {current} = view;
  const details = el('details', 'body-summary-context');
  details.open = view.contextOpen;
  details.addEventListener('toggle', () => { if (current()) view.contextOpen = details.open; });
  const area = el('textarea', 'input'); area.maxLength = 600; area.rows = 3; area.value = view.data?.context || '';
  area.placeholder = '写给 AI 的背景：长期情况、你的习惯说法等。只用于生成小结。';
  const save = el('button', 'btn text', view.busy === 'context' ? '保存中…' : '保存说明');
  save.type = 'button'; save.disabled = Boolean(view.busy);
  save.addEventListener('click', () => current() && saveContext(section, area.value));
  details.append(el('summary', '', '背景说明'), area, save);
  return details;
}
function draw(section) {
  const {current} = view;
  const data = view.data, summary = shown(data);
  const head = el('div', 'body-summary-head'), title = el('h3', '', '大小便周小结');
  const meta = el('span', 'body-summary-meta', summary ?
    `${short(summary.week_start)}–${short(summary.week_end)}${summary.complete ? '' : ' · 本周未完'}` : '');
  head.append(title, meta);
  const parts = [head];
  if (data?.configured) parts.push(el('p', 'body-summary-how', 'AI 每周自动整理一次，打开就有，不用点；点「更新到今天」会重新生成本周的。'));
  if (view.loading && !data) parts.push(el('p', 'body-summary-note hdy-wait', '正在读取…'));
  else if (data && !data.configured) {
    parts.push(el('p', 'body-summary-note', data.paused || '当前没有可用的 AI，暂时不能生成小结。'));
    if (summary && !summary.empty) parts.push(...body(summary));
  }
  else if (view.busy === 'last' || view.busy === 'current') parts.push(el('p', 'body-summary-note hdy-wait', '正在整理记录，大约需要半分钟…'));
  else if (summary?.empty) parts.push(el('p', 'body-summary-note', '这一周没有相关记录。'));
  else if (summary) parts.push(...body(summary));
  if (view.error) parts.push(el('p', 'body-summary-error', view.error));
  if (data?.configured) {
    const actions = el('div', 'body-summary-actions');
    const refresh = el('button', 'btn text', '更新到今天'); refresh.type = 'button'; refresh.disabled = Boolean(view.busy || view.loading);
    refresh.addEventListener('click', () => current() && generate(section, 'current', true));
    const stamp = summary?.generated_at ? el('span', 'body-summary-meta', `生成于 ${time(summary.generated_at)}`) : null;
    actions.append(...[stamp, refresh].filter(Boolean));
    parts.push(actions, contextEditor(section));
  }
  parts.push(el('p', 'body-summary-foot', '只整理你写下的记录，不是诊断。'));
  section.replaceChildren(...parts);
}
