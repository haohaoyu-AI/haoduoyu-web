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
// 日期和周小结各自可点击。月底最后一周不满七天时，周日位置仍能打开跨月小结。
function sundayCell(day,week,today,summaries) {
  const row = summaries.find(item => item.week === week);
  if (!row || week > today) return day;
  const range = week+' 至 '+shiftDate(week,6);
  return `<div class="dj-sunday">${day}<button type="button" class="dj-week-tag" data-dj="weekly" data-week="${week}"
    aria-label="${range} 周小结" aria-haspopup="dialog" title="${e(row.preview || range+' 周小结')}"><span>小结</span></button></div>`;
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
    cells += '<i></i>'.repeat(offset);
    for (let i=1; i<=length; i++) {
      const date = month + '-' + String(i).padStart(2,'0');
      const has = days.has(date), hasHeart = heart.has(date);
      const availability = date === today ? 'aria-current="date"' : date > today || !has && !hasHeart && !canOpenEmpty ? 'disabled' : '';
      const local = scoreFor(date), score = local === undefined ? scores.get(date) : local;
      const valid = date <= today && Number.isInteger(score) && score >= 1 && score <= 10;
      if (valid) rated.push([date,score]);
      const badge = valid ? `<b class="dj-rating">${score}</b>` : `<i>${has || hasHeart ? '●' : '·'}</i>`;
      const label = date + (has ? ' 有日记' : hasHeart ? ' 有心灵交流' : '') + (valid ? ' ' + score + '分' : '');
      const day = button(date,`<span>${i}</span>` + badge,`${chosen(date === selected)} aria-label="${label}"
        class="${has || hasHeart ? 'has-entry' : ''}" ${valid ? 'data-points="'+score+'"' : ''} ${availability}`);
      const remaining = (7 - (offset+i)%7)%7;
      if (!remaining || i === length) {
        const monday = shiftDate(from,Math.floor((offset+i-1)/7)*7);
        if (remaining) cells += day + '<i></i>'.repeat(remaining-1);
        cells += sundayCell(remaining ? '' : day,monday,today,summaries);
      } else cells += day;
    }
  }
  const heading = decade ? `${first} – ${first+9} 年` :
    button(yearView ? 'decade' : 'months',title + '<small>' + count(yearView ? totals.reduce((a,b)=>a+b,0) : totals[m-1]) + '</small>',
      `class="dj-calendar-title" aria-label="${title}，选择${yearView ? '年份' : '月份'}"`);
  const summary = scoreSummary(rated,titles,titleFor,title);
  const body = decade ? 'dj-months dj-decade' : yearView ? 'dj-months' : 'dj-days';
  const tabs = button('month','月历',chosen(!yearView)) + button('year','全年',chosen(Boolean(yearView)));
  const warning = !yearView && weekStatus === '未读到' ? '<p class="dj-week-error" role="status">周小结暂未读到，请重新打开月历。</p>' : '';
  return `<div class="dj-sheet-back" data-dj="unpick"></div><section class="dj-calendar" role="dialog" aria-modal="true" aria-label="日记日历">
    <header><button data-dj="unpick" aria-label="关闭日历">×</button>
      <div>${tabs}</div>${button(today,'今天')}</header>
    ${summary}
    <header>${button('prev','‹','aria-label="上一页"')}
      <strong aria-live="polite">${heading}</strong>
      ${button('next','›','aria-label="下一页"')}</header>
    <div class="${body}">${cells}</div>${warning}</section>`;
}
