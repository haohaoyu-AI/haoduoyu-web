import {e} from './core/dom.mjs';
import {avgText, scoreText, dayLabel, monthLabel, scoreTone, calendarCells, monthScoreStats} from './diary-score-stats.mjs';

const btn = (value, text, attrs = '') =>
  `<button type="button" data-dj="scores" data-value="${e(value)}" ${attrs}>${text}</button>`;
const deltaText = delta => delta == null ? '—' : (delta > 0 ? '↑' : delta < 0 ? '↓' : '→') + Math.abs(delta).toFixed(2);

function overview(month, stats) {
  const high = stats.high;
  return `<div class="ds-over">
    <div><span>本月平均</span><b>${avgText(stats.average)}</b><small>${monthLabel(month)}</small></div>
    <div><span>有分天数</span><b>${stats.days}</b><small>只按有分的日子算</small></div>
    <div><span>本月最高</span><b>${high ? scoreText(high.score) : '—'}</b>
      <small>${high ? e(dayLabel(high.date)) + (high.count > 1 ? ' 等' + high.count + '天' : '') : '还没有分数'}</small></div>
  </div>`;
}

function legend() {
  return `<p class="ds-legend">${[['低','#9aafc4'],['5','#c5d0b8'],['6','#f0e6c8'],['7','#f7ddba'],
    ['8','#f1c4b5'],['9','#d97862']].map(([n, c]) => `<i style="background:${c}"></i>${n}`).join('')}</p>`;
}

function dayCell(date, day, today, selected) {
  const n = Number(date.slice(8)), score = day?.score;
  const tone = score == null ? '' : ` style="--ds-p:${scoreTone(score)}"`;
  const mark = [date === today ? 'aria-current="date"' : '', date === selected ? 'aria-pressed="true"' : 'aria-pressed="false"'];
  return `<button type="button" class="ds-day${score == null ? '' : ' has-score'}" data-dj="scores" data-value="day:${date}"
    ${mark.join(' ')}${tone} aria-label="${date}${score == null ? '' : ' ' + scoreText(score) + '分'}">
    <span>${n}</span>${score == null ? '<i>·</i>' : `<b>${scoreText(score)}</b>`}</button>`;
}

function calendar(month, days, today, selected) {
  const byDate = new Map(days.map(day => [day.date, day]));
  const {offset, length} = calendarCells(month);
  const years = [...new Set(days.map(day => day.date.slice(0, 4)))];
  if (!years.includes(month.slice(0, 4))) years.push(month.slice(0, 4));
  years.sort();
  const yearOpts = years.map(year => `<option value="${year}"${year === month.slice(0, 4) ? ' selected' : ''}>${year}年</option>`);
  const monthOpts = Array.from({length: 12}, (_, i) => {
    const value = String(i + 1).padStart(2, '0');
    return `<option value="${value}"${value === month.slice(5) ? ' selected' : ''}>${i + 1}月</option>`;
  });
  let cells = [...'一二三四五六日'].map(s => `<span>周${s}</span>`).join('') + '<i></i>'.repeat(offset);
  for (let i = 1; i <= length; i++) cells += dayCell(month + '-' + String(i).padStart(2, '0'), byDate.get(month + '-' +
    String(i).padStart(2, '0')), today, selected);
  return `<div class="ds-nav">${btn('prev', '‹', 'aria-label="上一月"')}
    <label>年<select data-score-year aria-label="选择年份">${yearOpts.join('')}</select></label>
    <label>月<select data-score-month aria-label="选择月份">${monthOpts.join('')}</select></label>
    ${btn('next', '›', 'aria-label="下一月"')}</div>
    <div class="ds-cal">${cells}</div>${legend()}`;
}

function detail(day) {
  if (!day) return '<p class="ds-detail">点一个月历上的日子，看当天分数和标题。</p>';
  return `<div class="ds-detail"><p><b>${e(dayLabel(day.date))}</b> · ${scoreText(day.score)} 分</p>
    <p>${day.title ? '「' + e(day.title) + '」' : '这天还没有标题'}</p>
    ${btn('open:' + day.date, '打开这天的日记')}</div>`;
}

function monthRows(groups) {
  return groups.map(group => `<section class="ds-year"><h3>${group.year}年
    <small>年平均 ${avgText(group.average)} · ${group.days} 天有分</small></h3>
    ${group.months.map(row => `<button type="button" class="ds-month" data-dj="scores" data-value="month:${row.month}">
      <span class="ds-m">${Number(row.month.slice(5))}月</span>
      <span class="ds-n">${row.days}天</span>
      <span class="ds-bar" aria-hidden="true"><i style="width:${Math.max(0, Math.min(100, row.average / 10 * 100))}%"></i></span>
      <span class="ds-a">${avgText(row.average)}</span>
      <span class="ds-d">${deltaText(row.delta)}</span></button>`).join('')}</section>`).join('');
}

function compare(stats) {
  const high = stats.highMonth, low = stats.lowMonth;
  return `<section class="ds-block"><h2>各月平均分对比</h2>
    <p class="ds-sum">共 ${stats.months} 个月
      ${high ? ' · 最高 ' + e(monthLabel(high.month)) + ' ' + avgText(high.average) : ''}
      ${low ? ' · 最低 ' + e(monthLabel(low.month)) + ' ' + avgText(low.average) : ''}</p>
    <div class="ds-scale"><span>0</span><span>5</span><span>10</span></div>
    ${monthRows(stats.years)}</section>`;
}

function globalBlock(stats) {
  const max = Math.max(1, ...stats.distribution.map(row => row.days));
  const range = stats.from ? monthLabel(stats.from.slice(0, 7)) + ' 至今' : '还没有评分';
  return `<section class="ds-block"><h2>全局统计</h2>
    <p class="ds-sum">${e(range)} · ${stats.days} 天有分 · 总平均 ${avgText(stats.average)}</p>
    ${stats.distribution.map(row => `<div class="ds-dist"><span>${scoreText(row.score)} 分</span>
      <i style="width:${row.days / max * 100}%"></i><b>${row.days}天</b></div>`).join('')}</section>`;
}

function trend(stats, selected) {
  const max = 10;
  return `<section class="ds-block"><h2>最近 30 个有分日</h2>
    <div class="ds-trend">${stats.recent.map(day => `<button type="button" data-dj="scores" data-value="bar:${day.date}"
      class="${day.date === selected ? 'is-on' : ''}" style="--h:${day.score / max * 100}%;--ds-p:${scoreTone(day.score)}"
      aria-label="${day.date} ${scoreText(day.score)}分"><i></i><span>${Number(day.date.slice(8))}</span></button>`).join('')}</div>
  </section>`;
}

export function scoreStatsView({days, month, today, selected, stats}) {
  const monthStats = monthScoreStats(days, month);
  const current = days.find(day => day.date === selected) || null;
  return `<div class="dj-sheet-back" data-dj="scores" data-value="close"></div>
    <section class="dj-scores" role="dialog" aria-modal="true" aria-label="打分统计">
    <header><button type="button" data-dj="scores" data-value="close" aria-label="关闭统计">×</button>
      <strong>打分统计</strong>${btn('latest', '回到最近')}</header>
    ${overview(month, monthStats)}${calendar(month, days, today, selected)}${detail(current)}
    ${compare(stats)}${globalBlock(stats)}${trend(stats, selected)}</section>`;
}
