import {e} from './core/dom.mjs';
import {calendarHeader} from './diary-calendar.mjs';
import {avgText, scoreText, dayLabel, monthLabel, scoreTone, monthScoreStats} from './diary-score-stats.mjs';

const btn = (value, text, attrs = '') =>
  `<button type="button" data-dj="scores" data-value="${e(value)}" ${attrs}>${text}</button>`;
const deltaText = delta => delta == null ? '—' : (delta > 0 ? '↑' : delta < 0 ? '↓' : '→') + Math.abs(delta).toFixed(2);
const shortDate = date => Number(date.slice(5,7)) + '月' + Number(date.slice(8)) + '日';

function overview(stats) {
  const high = stats.high;
  const caption = high ? shortDate(high.date) + (high.count > 1 ? ' 等' + high.count + '天' : '') : '还没有分数';
  return `<div class="ds-over">
    <div><span>本月平均</span><b>${avgText(stats.average)}</b></div>
    <div><span>有分天数</span><b>${stats.days}</b></div>
    <div><span>本月最高</span><b>${high ? scoreText(high.score) : '—'}</b><small>${caption}</small></div>
  </div>`;
}

function period(month, years, today) {
  const selected = month.slice(0,4), year = today.slice(0,4);
  const values = [...new Set([selected, year, ...years.map(row => row.year)])].sort();
  const yearOpts = values.map(y => `<option value="${y}"${y === selected ? ' selected' : ''}>${y}年</option>`);
  const monthOpts = Array.from({length:12}, (_, i) => {
    const value = String(i+1).padStart(2,'0');
    return `<option value="${value}"${value === month.slice(5) ? ' selected' : ''}>${i+1}月</option>`;
  });
  const arrow = (value,text,label,edge) => btn(value,text,`aria-label="${label}" ${month === edge ? 'disabled' : ''}`);
  return `<div class="ds-nav">${arrow('prev','‹','上一月','1000-01')}
    <div><select data-score-year aria-label="选择年份">${yearOpts.join('')}</select>
    <select data-score-month aria-label="选择月份">${monthOpts.join('')}</select></div>
    ${arrow('next','›','下一月','9999-12')}</div>`;
}

function detail(day, list) {
  if (!day) return '<p class="ds-empty">这个月还没有打分</p>';
  const crossYear = list[0].date.slice(0,4) !== list.at(-1).date.slice(0,4);
  const options = list.map(d => `<option value="${d.date}"${day.date === d.date ? ' selected' : ''}>${crossYear ? d.date : dayLabel(d.date)}</option>`);
  const label = `<b>${scoreText(day.score)} 分</b><span>${day.title ? e(day.title) : '打开日记'}</span><i aria-hidden="true">›</i>`;
  const title = '打开这天的日记，' + dayLabel(day.date) + '，' + scoreText(day.score) + ' 分，' + e(day.title);
  return `<div class="ds-detail"><select data-score-day aria-label="选择有分的日期">${options.join('')}</select>
    ${btn('open:'+day.date,label,`aria-label="${title}"`)}</div>`;
}

// 图形只用 SVG 数值属性，严格的页面样式策略下也能画出每根柱子。
function bar(ratio) {
  const width = Math.max(0,Math.min(100,ratio * 100));
  return `<svg class="ds-bar" aria-hidden="true"><rect width="${width}%" height="100%" rx="4"/></svg>`;
}

function monthRows(groups, year) {
  return groups.map(group => `<details class="ds-year"${group.year === year ? ' open' : ''}><summary>${group.year}年
    <small>年平均 ${avgText(group.average)} · ${group.days} 天有分</small></summary>
    ${group.months.map(row => `<button type="button" class="ds-month" data-dj="scores" data-value="month:${row.month}">
      <span>${Number(row.month.slice(5))}月</span><span class="ds-n">${row.days}天</span>
      ${bar(row.average/10)}
      <span>${avgText(row.average)}</span><span class="ds-d">${deltaText(row.delta)}</span></button>`).join('')}</details>`).join('');
}

function compare(stats, month) {
  const high = stats.highMonth, low = stats.lowMonth;
  return `<details class="ds-block"><summary>各月平均分对比<small>${stats.months} 个月</small></summary>
    <p class="ds-sum">最高 ${e(monthLabel(high.month))} ${avgText(high.average)}<br>最低 ${e(monthLabel(low.month))} ${avgText(low.average)}</p>
    <p class="ds-note">箭头表示和上一个有评分月份的差值。</p>
    ${monthRows(stats.years,month.slice(0,4))}</details>`;
}

function globalBlock(stats) {
  const max = Math.max(1, ...stats.distribution.map(row => row.days));
  return `<details class="ds-block"><summary>分数分布<small>总平均 ${avgText(stats.average)}</small></summary>
    <p class="ds-sum">${e(monthLabel(stats.from.slice(0,7)))} 至今 · ${stats.days} 天有分</p>
    ${stats.distribution.map(row => `<div class="ds-dist"><span>${scoreText(row.score)} 分</span>
      ${bar(row.days/max)}<b>${row.days}天</b></div>`).join('')}</details>`;
}

function scoreColumn(score) {
  const y = 100 - score * 10;
  return `<svg aria-hidden="true"><rect y="${y}%" width="100%" height="${100-y}%" fill="${scoreTone(score)}" rx="3"/></svg>`;
}

function trend(list, selected, recent) {
  if (!list.length) return '';
  const fmt = list[0].date.slice(0,4) === list.at(-1).date.slice(0,4) ? shortDate : date => date.slice(2).replaceAll('-','.');
  return `<section class="ds-chart"><div class="ds-heading"><h2>${recent ? '最近 ' + list.length + ' 个有分日' : '本月走势'}</h2>
    <span>${fmt(list[0].date)}${list.length > 1 ? ' – ' + fmt(list.at(-1).date) : ''}</span></div>
    <div class="ds-trend">${list.map(day => btn('bar:'+day.date,scoreColumn(day.score),
      `aria-pressed="${day.date === selected}" ` +
      `aria-label="${day.date} ${scoreText(day.score)}分" title="${dayLabel(day.date)} · ${scoreText(day.score)}分"`)).join('')}</div></section>`;
}

export function scoreStatsView({days, month, today, selected, stats, recent, partial}) {
  const current = monthScoreStats(days, month);
  const list = recent && stats ? stats.recent : current.items;
  const day = list.find(day => day.date === selected) || list.at(-1);
  return `<div class="dj-sheet-back" data-dj="unpick"></div>
    <section class="dj-scores" role="dialog" aria-modal="true" aria-label="打分统计">
      ${calendarHeader(today,'stats',{loading:!stats,recent})}
      ${!stats ? '<p class="ds-empty" role="status">正在读取分数…</p>' : `
      <div class="ds-content">
        ${period(month,stats.years,today)}
        ${partial ? '<p class="ds-note" role="status">部分记录未能更新，暂按已读到的分数统计。</p>' : ''}
        ${overview(current)}
        ${trend(list,day?.date,recent)}
        ${detail(day,list)}
        ${stats.days ? compare(stats,month) + globalBlock(stats) : ''}
      </div>`}
    </section>`;
}
