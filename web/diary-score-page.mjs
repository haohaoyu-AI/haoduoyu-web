import {$} from './core/dom.mjs';
import {currentBook, checkBook} from './diary-book.mjs';
import {knownTitle, readScoreTable} from './diary-meta.mjs';
import {collectScoreDays, buildScoreStats} from './diary-score-stats.mjs';
import {scoreStatsView} from './diary-score-view.mjs';

async function loadDays(view) {
  const [site,bookFailed] = await Promise.all([readScoreTable(view.signal), checkBook().then(() => false, () => true)]);
  if (!site || view.signal.aborted) return;
  const days = collectScoreDays(currentBook()?.rows || [], site.items, knownTitle).filter(day => day.date <= view.today);
  return {days, stats:buildScoreStats(days,view.today), partial:bookFailed || site.partial};
}

function paint(view,focus) {
  const sheet = $('.dj-sheet',view.root), s = view.scores;
  if (!s) return;
  sheet.innerHTML = scoreStatsView({...s,today:view.today});
  sheet.hidden = false;
  document.body.classList.add('dj-picking');
  wireSelects(view,sheet);
  $(focus,sheet)?.focus({preventScroll:true});
}

function shiftMonth(month,step) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + step);
  return date.toISOString().slice(0,7);
}

function wireSelects(view,sheet) {
  const s = view.scores;
  $('[data-score-year]',sheet)?.addEventListener('change', event =>
    pickMonth(view,event.target.value + s.month.slice(4),'[data-score-year]'));
  $('[data-score-month]',sheet)?.addEventListener('change', event =>
    pickMonth(view,s.month.slice(0,5) + event.target.value,'[data-score-month]'));
  $('[data-score-day]',sheet)?.addEventListener('change', event => pickDay(view,event.target.value,'[data-score-day]'));
}

function pickMonth(view,month,focus) {
  Object.assign(view.scores,{month,selected:'',recent:false});
  paint(view,focus);
}

function pickDay(view,date,focus) {
  const prior = $('.ds-content',view.root).scrollTop;
  const folds = () => [...view.root.querySelectorAll('.ds-content details')];
  const expanded = folds().map(row => row.open);
  Object.assign(view.scores,{selected:date,month:date.slice(0,7)});
  paint(view,focus);
  folds().forEach((row,i) => { row.open = expanded[i]; });
  $('.ds-content',view.root).scrollTop = prior;
}

export async function openScoreStats(view,month) {
  const s = view.scores = {days:[],month:month || view.today.slice(0,7),selected:view.scoreChoice || view.jump};
  const statsTab = '[data-value="stats"]';
  if (view.scoreTable) {
    Object.assign(s,view.scoreTable);
    return paint(view,statsTab);
  }
  paint(view,statsTab);
  const request = view.scoreLoad ??= loadDays(view);
  const data = await request;
  if (view.signal.aborted || !view.root.isConnected) return;
  // 切到月历时也要清掉失败请求。旧弹窗的回执不能清掉新弹窗的请求。
  if (view.scoreLoad === request) {
    view.scoreLoad = null;
    if (data && !data.partial) view.scoreTable = data;
  }
  if (view.scores !== s || !data) return;
  Object.assign(s,data);
  const active = document.activeElement;
  const close = active?.matches('.dj-scores header [data-dj="unpick"]');
  paint(view,close ? 'header [data-dj="unpick"]' : statsTab);
}

export function closeScoreStats(view,keep = false) {
  view.scoreChoice = keep ? view.scores?.selected : '';
  view.scores = null;
  if (!keep) view.scoreLoad = view.scoreTable = null;
}

export function scoreStatsAction(view,value) {
  const s = view.scores;
  if (!s?.stats) return;
  if (value === 'latest') {
    Object.assign(s,{month:s.stats.latestMonth,selected:s.stats.to,recent:true});
    return paint(view,'[data-value="current"]');
  }
  if (value === 'current') {
    s.recent = false;
    return paint(view,'[data-value="latest"]');
  }
  if (value === 'prev' || value === 'next') {
    return pickMonth(view,shiftMonth(s.month,value === 'prev' ? -1 : 1),'[data-value="' + value + '"]');
  }
  if (value.startsWith('month:')) return pickMonth(view,value.slice(6),'[data-score-month]');
  if (value.startsWith('bar:')) return pickDay(view,value.slice(4),'[data-value="' + value + '"]');
}
