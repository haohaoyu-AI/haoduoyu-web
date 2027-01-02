import {diaryBookmark} from './diary-bookmarks.mjs';
import {shiftDate} from './diary-data.mjs';
import {e} from './core/dom.mjs';
import {pickDayScore, validScore, scoreText} from './diary-score-stats.mjs';

const chosen = on => `aria-pressed="${on}"`;
const button = (value, text, attrs = '') => `<button type="button" data-dj="calendar" data-value="${value}" ${attrs}>${text}</button>`;

export function calendarHeader(today, tab, {loading, recent} = {}) {
  const stats = tab === 'stats';
  const action = recent ? '<button type="button" data-dj="scores" data-value="current" aria-label="只看所选月份的走势">按月</button>' :
    `<button type="button" data-dj="scores" data-value="latest" aria-label="回到最近有分的日期" ${loading ? 'disabled' : ''}>最近</button>`;
  return `<header class="dj-calendar-tabs"><button type="button" data-dj="unpick" aria-label="关闭日历与统计">×</button>
    <div role="group" aria-label="日记视图">
      ${button('month','月历',chosen(tab === 'month'))}${button('year','全年',chosen(tab === 'year'))}
      <button type="button" data-dj="scores" data-value="stats" ${chosen(stats)}>统计</button>
    </div>${stats ? action : button(today,'今天')}</header>`;
}

function scoreSummary(rated, title) {
  if (!rated.length) return '';
  const values = rated.map(pair => pair[1]), high = Math.max(...values);
  const highDays = rated.filter(pair => pair[1] === high), lastHigh = highDays.at(-1)[0];
  const average = (values.reduce((sum, n) => sum+n,0)/values.length).toFixed(2);
  const when = Number(lastHigh.slice(5,7)) + '月' + Number(lastHigh.slice(8)) + '日';
  return `<div class="dj-stats"><div>
    <span>${title}平均</span><div><b>${average}</b></div>
    <small>${rated.length} 天有分</small>
    </div><div><span>最高分</span><div><b>${scoreText(high)}</b></div>
    <small>${when}${highDays.length > 1 ? ' 等' + highDays.length + '天' : ''}</small></div></div>`;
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
  if (!row?.markdown?.trim() || week > today) return day;
  const range = week+' 至 '+shiftDate(week,6);
  return `<div class="dj-sunday">${day}<button type="button" class="dj-week-tag" data-dj="weekly" data-week="${week}"
    aria-label="${range} 周小结" aria-haspopup="dialog" title="${e(row.preview || range+' 周小结')}">${diaryBookmark(false)}</button></div>`;
}
function monthTag(month, monthlies) {
  const row = monthlies?.get(month);
  if (!row?.markdown?.trim()) return '';
  const label = month.slice(0,4)+'年'+Number(month.slice(5))+'月 月小结';
  return `<button type="button" class="dj-month-tag" data-dj="monthly" data-month="${month}"
    aria-label="${label}" aria-haspopup="dialog" title="${e(row.preview || label)}">${diaryBookmark(true)}</button>`;
}
// 固定入口也能写第一份年稿。翻日历时不查年稿目录或正文。
function yearTag(year) {
  return `<button type="button" class="dj-year-tag" data-dj="yearly" data-year="${year}"
    aria-label="${year}年 年度总结" aria-haspopup="dialog">${diaryBookmark(true)}年度总结</button>`;
}

// 一天多篇分别计篇数，均分只按打过分的日期算一次。所有统计和格子共用同一份读数。
export function calendarGrid(rows, month, yearView, today, selected,
  {summaries=[], monthlies, monthFailed=false, weekStatus='暂无', heartDates=[], canOpenEmpty=false, canOpenYear=false, scoreFor=()=>undefined} = {}) {
  const year = Number(month.slice(0,4)), m = Number(month.slice(5));
  const totals = Array(12).fill(0), days = new Set(), rated = [];
  const scores = new Map();
  for (const {date,score} of rows || []) {
    if (!date?.startsWith(year + '-')) continue;
    totals[Number(date.slice(5,7)) - 1]++;
    days.add(date);
    if (validScore(score) && !scores.has(date)) scores.set(date,score);
  }
  const heart = new Set(heartDates);
  const count = n => rows ? n + ' 篇' : '目录未就绪';
  const title = yearView ? year + ' 年' : year + ' 年 ' + m + ' 月';
  let cells = '';
  const decade = yearView === 'decade', first = year - year%10;
  if (decade) {
    cells = Array.from({length:10},(_,i) => button(first+i,`${first+i} 年`,chosen(year === first+i))).join('');
  } else if (yearView) {
    cells = totals.map((n,i) => {
      const tile = button(i+1, `${i+1} 月<small>${count(n)}</small>`, chosen(m === i+1));
      const tag = monthTag(year+'-'+String(i+1).padStart(2,'0'),monthlies);
      return tag ? `<div class="dj-month-cell">${tile}${tag}</div>` : tile;
    }).join('');
  } else {
    cells = [...'一二三四五六日'].map(s => '<span>周'+s+'</span>').join('');
    const {from,offset,length} = calendarWeeks(month);
    cells += '<i></i>'.repeat(offset);
    for (let i=1; i<=length; i++) {
      const date = month + '-' + String(i).padStart(2,'0');
      const has = days.has(date), hasHeart = heart.has(date);
      const availability = date === today ? 'aria-current="date"' : date > today || !has && !hasHeart && !canOpenEmpty ? 'disabled' : '';
      // 和列表、详情取同一份分数。单日接口返回 null 表示从没单独打过分。
      const score = pickDayScore(scores.get(date),scoreFor(date));
      const valid = date <= today && validScore(score);
      if (valid) rated.push([date,score]);
      const badge = valid ? `<b class="dj-rating">${scoreText(score)}</b>` : `<i>${has || hasHeart ? '●' : '·'}</i>`;
      const label = date + (has ? ' 有日记' : hasHeart ? ' 有心灵交流' : '') + (valid ? ' ' + scoreText(score) + '分' : '');
      const tone = valid ? `data-points="${score}" data-tone="${Math.round(score)}"` : '';
      const day = button(date,`<span>${i}</span>` + badge,`${chosen(date === selected)} aria-label="${label}"
        class="${has || hasHeart ? 'has-entry' : ''}" ${tone} ${availability}`);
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
  const summary = scoreSummary(rated,title);
  const tag = !yearView ? monthTag(month,monthlies) : !decade && canOpenYear && year <= Number(today.slice(0,4)) ? yearTag(year) : '';
  const body = decade ? 'dj-months dj-decade' : yearView ? 'dj-months' : 'dj-days';
  const failed = [!yearView && weekStatus === '未读到' && '周小结',monthFailed && '月小结'].filter(Boolean);
  const warning = failed.length ? `<p class="dj-week-error" role="status">${failed.join('、')}暂未读到，请重新打开日历。</p>` : '';
  return `<div class="dj-sheet-back" data-dj="unpick"></div><section class="dj-calendar" role="dialog" aria-modal="true" aria-label="日记日历">
    ${calendarHeader(today,yearView ? 'year' : 'month')}
    <header class="dj-period">${button('prev','‹','aria-label="上一页"')}
      <strong aria-live="polite">${heading}${tag}</strong>
      ${button('next','›','aria-label="下一页"')}</header>
    <div class="dj-calendar-area"><div class="dj-calendar-body">
      ${summary}<div class="${body}">${cells}</div>${warning}</div></div></section>`;
}

// 量出实际的月份格，让带着评分的整个月历缩进该格，或从该格展开。外框和两个导航栏不参与缩放。
// 旧内容只作动画背景，不响应按键和触摸。连点时先撤掉旧动画，始终以最新点击为准。
export function calendarTransition(sheet, month, folding) {
  const before = sheet.querySelector('.dj-calendar-body');
  if (!before?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const tile = '.dj-months [data-value="'+Number(month.slice(5))+'"]';
  const area = before.getBoundingClientRect();
  const start = folding ? area : before.querySelector(tile)?.getBoundingClientRect();
  if (!start?.width) return;
  return done => {
    const after = sheet.querySelector('.dj-calendar-body');
    const end = (folding ? after.querySelector(tile) : after)?.getBoundingClientRect();
    if (!end?.width) return;
    const small = folding ? end : start, big = folding ? start : end;
    const transform = `translate(${small.left-big.left}px,${small.top-big.top}px) scale(${small.width/big.width},${small.height/big.height})`;
    // 小屏可能滚过一段或有六行日期，保留旧页实际位置与高度。
    const origin = after.getBoundingClientRect();
    Object.assign(before.style,{top:(area.top-origin.top)+'px',height:area.height+'px',width:area.width+'px'});
    before.inert = true;
    before.setAttribute('aria-hidden','true');
    after.after(before);
    const monthly = folding ? before : after, yearly = folding ? after : before;
    const options = {duration:280, easing:folding ? 'cubic-bezier(.22,.72,.2,1)' : 'cubic-bezier(.8,0,.78,.28)',
      direction:folding ? 'normal' : 'reverse', fill:'both'};
    const zoom = monthly.animate([{transform:'none',opacity:1},{offset:.7,opacity:.9},{transform,opacity:0}],options);
    const fade = yearly.animate([{opacity:0},{opacity:1}],options);
    zoom.onfinish = () => { zoom.cancel(); fade.cancel(); before.remove(); done(); };
    return () => {
      zoom.onfinish = null;
      zoom.cancel();
      fade.cancel();
      before.remove();
    };
  };
}
