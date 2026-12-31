import {api} from './core/api.mjs';
import {$} from './core/dom.mjs';
import {currentBook, checkBook} from './diary-book.mjs';
import {knownTitle} from './diary-meta.mjs';
import {collectScoreDays, buildScoreStats, latestScoreMonth} from './diary-score-stats.mjs';
import {scoreStatsView} from './diary-score-view.mjs';

async function loadSiteMonths(view) {
  const months = new Set((currentBook()?.rows || []).map(row => row.date?.slice(0, 7)).filter(Boolean));
  months.add(view.today.slice(0, 7));
  const items = [];
  for (const month of months) {
    try {
      const data = await api('/daily-scores?month=' + encodeURIComponent(month), {signal: view.signal});
      items.push(...(data.items || []));
    } catch { /* 这一月没读到就先用日记里的分数 */ }
  }
  return items;
}

async function loadSiteScores(view) {
  try {
    const data = await api('/daily-scores?all=1', {signal: view.signal});
    return data.items || [];
  } catch {
    return loadSiteMonths(view);
  }
}

async function loadDays(view) {
  await checkBook().catch(() => {});
  const site = await loadSiteScores(view);
  return collectScoreDays(currentBook()?.rows || [], site, knownTitle);
}

function paint(view) {
  const sheet = $('.dj-sheet', view.root), s = view.scores;
  if (!s) return;
  const stats = buildScoreStats(s.days, view.today);
  sheet.innerHTML = scoreStatsView({days: s.days, month: s.month, today: view.today, selected: s.selected, stats});
  sheet.hidden = false;
  document.body.classList.add('dj-picking');
  wireSelects(view);
}

function shiftMonth(month, step) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + step);
  return date.toISOString().slice(0, 7);
}

function wireSelects(view) {
  const sheet = $('.dj-sheet', view.root);
  sheet.querySelector('[data-score-year]')?.addEventListener('change', event => {
    if (!view.scores) return;
    view.scores.month = event.target.value + view.scores.month.slice(4);
    paint(view);
  });
  sheet.querySelector('[data-score-month]')?.addEventListener('change', event => {
    if (!view.scores) return;
    view.scores.month = view.scores.month.slice(0, 5) + event.target.value;
    paint(view);
  });
}

function pickDay(view, date) {
  view.scores.selected = date;
  view.scores.month = date.slice(0, 7);
  paint(view);
  $('.ds-day[data-value="day:' + date + '"]', view.root)?.scrollIntoView({block: 'nearest'});
}

export async function openScoreStats(view) {
  view.calendar = null;
  view.scores = {days: [], month: view.today.slice(0, 7), selected: ''};
  const sheet = $('.dj-sheet', view.root);
  sheet.innerHTML = '<section class="dj-scores" role="dialog" aria-label="打分统计"><p class="ds-detail">正在读取分数…</p></section>';
  sheet.hidden = false;
  document.body.classList.add('dj-picking');
  const days = await loadDays(view);
  if (!view.scores) return;
  const latest = [...days].reverse().find(day => day.date <= view.today);
  view.scores.days = days;
  view.scores.month = latestScoreMonth(days, view.today);
  view.scores.selected = latest?.date || '';
  paint(view);
}

export function closeScoreStats(view) {
  if (!view.scores) return false;
  view.scores = null;
  return true;
}

export function scoreStatsAction(view, value, openDay) {
  if (!value) return openScoreStats(view);
  if (!view.scores) return;
  if (value === 'close') return;
  if (value === 'latest') {
    const latest = [...view.scores.days].reverse().find(day => day.date <= view.today);
    view.scores.month = latestScoreMonth(view.scores.days, view.today);
    view.scores.selected = latest?.date || '';
    return paint(view);
  }
  if (value === 'prev' || value === 'next') {
    view.scores.month = shiftMonth(view.scores.month, value === 'prev' ? -1 : 1);
    return paint(view);
  }
  if (value.startsWith('month:')) {
    view.scores.month = value.slice(6);
    view.scores.selected = '';
    paint(view);
    $('.dj-scores', view.root)?.scrollTo({top: 0});
    return;
  }
  if (value.startsWith('day:') || value.startsWith('bar:')) return pickDay(view, value.slice(4));
  if (value.startsWith('open:')) return openDay(value.slice(5));
}
