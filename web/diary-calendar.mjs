import {shiftDate} from './diary-data.mjs';
import {e} from './core/dom.mjs';
import {diaryHeading} from './diary-text.mjs';

const chosen = on => `aria-pressed="${on}"`;
const button = (value, text, attrs = '') => `<button type="button" data-dj="calendar" data-value="${value}" ${attrs}>${text}</button>`;
const weekday = date => '周' + '日一二三四五六'[new Date(date).getUTCDay()];

function scoreSummary(rated, titles, titleFor, title) {
  if (!rated.length) return '';
  const [date, score] = rated.at(-1), name = titleFor(date) ?? titles.get(date);
  const values = rated.map(pair => pair[1]), high = Math.max(...values);
  const average = (values.reduce((sum, n) => sum+n,0)/values.length).toFixed(2);
  return `<div class="dj-stats"><div>
    <span>最近评分 · ${Number(date.slice(5,7))}月${Number(date.slice(8))}日 ${weekday(date)}</span>
    <div><b>${score}</b> 分</div><small>${name ? '「'+e(name)+'」' : ''}</small>
    </div><div><span>${title}平均</span><div><b>${average}</b></div>
    <small>${rated.length} 天有分 · 最高 ${high} 分<span>（${values.filter(n=>n===high).length}天）</span></small></div></div>`;
}

// 月初、月末不足一周也保留一格，用周一的日期和周总结对应。
export function calendarWeeks(month) {
  const start = month + '-01', offset = (new Date(start).getUTCDay()+6)%7;
  const [year,m] = month.split('-').map(Number), length = new Date(Date.UTC(year,m,0)).getUTCDate();
  const from = shiftDate(start,-offset);
  return {from,to:shiftDate(start,length-1),offset,length};
}
function weekCell(week, today, summaries, status) {
  const summary = summaries.find(row => row.week === week);
  if (!summary) return `<span class="dj-week-empty">${week > today ? '未到' : status}</span>`;
  const preview = e(summary.preview || '查看全文');
  return `<button type="button" class="dj-week-read" data-dj="weekly" data-week="${week}"
    aria-label="${week} 起的周小结，${preview}" aria-haspopup="dialog"><span>${preview}</span></button>`;
}

// 一天多篇分别计篇数，均分只按打过分的日期算一次。所有统计和格子共用同一份读数。
export function calendarGrid(rows, month, yearView, today, selected,
  {summaries=[], weekStatus='暂无', heartDates=[], canOpenEmpty=false, scoreFor=()=>undefined, titleFor=()=>undefined} = {}) {
  const year = Number(month.slice(0,4)), m = Number(month.slice(5));
  const totals = Array(12).fill(0), days = new Set(), titles = new Map(), rated = [];
  const scores = new Map();
  for (const {date,score,title} of rows || []) {
    if (!date?.startsWith(year + '-')) continue;
    totals[Number(date.slice(5,7)) - 1]++;
    days.add(date);
    if (title && !titles.has(date) && !/^补记 /.test(title)) titles.set(date,diaryHeading(title));
    if (score != null && !scores.has(date)) scores.set(date,score);
  }
  const heart = new Set(heartDates);
  const count = n => rows ? n + ' 篇' : '目录未就绪';
  const title = yearView ? year + ' 年' : year + ' 年 ' + m + ' 月';
  let cells = '';
  const decade = yearView === 'decade', first = year - year%10;
  if (decade) {
    cells = Array.from({length:10},(_,i) => button(first+i,`${first+i} 年`,chosen(year === first+i))).join('');
  } else if (yearView) {
    cells = totals.map((n,i) => button(i+1, `${i+1} 月<small>${count(n)}</small>`, chosen(m === i+1))).join('');
  } else {
    cells = [...'一二三四五六日'].map(s => '<span>周'+s+'</span>').join('');
    const {from,offset,length} = calendarWeeks(month);
    cells += '<span>周小结</span>' + '<i></i>'.repeat(offset);
    for (let i=1; i<=length; i++) {
      const date = month + '-' + String(i).padStart(2,'0');
      const has = days.has(date), hasHeart = heart.has(date);
      const availability = date === today ? 'aria-current="date"' : date > today || !has && !hasHeart && !canOpenEmpty ? 'disabled' : '';
      const local = scoreFor(date), score = local === undefined ? scores.get(date) : local;
      const valid = date <= today && Number.isInteger(score) && score >= 1 && score <= 10;
      if (valid) rated.push([date,score]);
      const badge = valid ? `<b class="dj-rating">${score}</b>` : `<i>${has || hasHeart ? '●' : '·'}</i>`;
      const label = date + (has ? ' 有日记' : hasHeart ? ' 有心灵交流' : '') + (valid ? ' ' + score + '分' : '');
      cells += button(date,`<span>${i}</span>` + badge,`${chosen(date === selected)} aria-label="${label}"
        class="${has || hasHeart ? 'has-entry' : ''}" ${valid ? 'data-points="'+score+'"' : ''} ${availability}`);
      const remaining = (7 - (offset + i)%7)%7;
      if (!remaining || i === length) {
        const monday = shiftDate(from,Math.floor((offset + i - 1)/7)*7);
        cells += '<i></i>'.repeat(remaining) + weekCell(monday,today,summaries,weekStatus);
      }
    }
  }
  const heading = decade ? `${first} – ${first+9} 年` :
    button(yearView ? 'decade' : 'months',title + '<small>' + count(yearView ? totals.reduce((a,b)=>a+b,0) : totals[m-1]) + '</small>',
      `class="dj-calendar-title" aria-label="${title}，选择${yearView ? '年份' : '月份'}"`);
  const summary = scoreSummary(rated,titles,titleFor,title);
  return `<div class="dj-sheet-back" data-dj="unpick"></div><section class="dj-calendar" role="dialog" aria-modal="true" aria-label="日记日历">
    <header><button data-dj="unpick" aria-label="关闭日历">×</button>
      <div>${button('month','月历',chosen(!yearView))}${button('year','全年',chosen(Boolean(yearView)))}</div>${button(today,'今天')}</header>
    ${summary}
    <header>${button('prev','‹','aria-label="上一页"')}
      <strong aria-live="polite">${heading}</strong>
      ${button('next','›','aria-label="下一页"')}</header>
    <div class="${decade ? 'dj-months dj-decade' : yearView ? 'dj-months' : 'dj-days'}">${cells}</div></section>`;
}
