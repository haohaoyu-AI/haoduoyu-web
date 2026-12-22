// 只读日记目录。一天多篇分别计数，录音占位和周总结不算日记。
export function calendarGrid(rows, month, yearView, today, selected, {heartDates=[], canOpenEmpty=false, scoreFor=()=>undefined} = {}) {
  const year = Number(month.slice(0,4)), m = Number(month.slice(5));
  const totals = Array(12).fill(0), days = new Set();
  const scores = new Map();
  for (const {date,score} of rows || []) {
    if (!date?.startsWith(year + '-')) continue;
    totals[Number(date.slice(5,7)) - 1]++;
    days.add(date);
    if (score != null && !scores.has(date)) scores.set(date,score);
  }
  const heart = new Set(heartDates);
  const count = n => rows ? n + ' 篇' : '目录未就绪';
  const button = (value, text, attrs = '') => `<button type="button" data-dj="calendar" data-value="${value}" ${attrs}>${text}</button>`;
  const chosen = on => `aria-pressed="${on}"`;
  const title = yearView ? year + ' 年' : year + ' 年 ' + m + ' 月';
  let cells = '';
  if (yearView) {
    cells = totals.map((n,i) => button(i+1, `${i+1} 月<small>${count(n)}</small>`, chosen(m === i+1))).join('');
  } else {
    cells = [...'一二三四五六日'].map(s => '<span>'+s+'</span>').join('');
    cells += '<i></i>'.repeat((new Date(Date.UTC(year,m-1,1)).getUTCDay()+6)%7);
    for (let i=1; i<=new Date(Date.UTC(year,m,0)).getUTCDate(); i++) {
      const date = month + '-' + String(i).padStart(2,'0');
      const has = days.has(date), hasHeart = heart.has(date);
      const availability = date === today ? 'aria-current="date"' : date > today || !has && !hasHeart && !canOpenEmpty ? 'disabled' : '';
      const local = scoreFor(date), score = local === undefined ? scores.get(date) : local;
      const rated = Number.isInteger(score) && score >= 1 && score <= 10;
      const tone = score >= 8 ? 'high' : score >= 5 ? 'mid' : 'low';
      const badge = rated ? `<small class="dj-rating ${tone}">${score}分</small>` : '';
      const label = date + (has ? ' 有日记' : hasHeart ? ' 有心灵交流' : '') + (rated ? ' ' + score + '分' : '');
      cells += button(date,i + badge,`${chosen(date === selected)} aria-label="${label}"
        class="${has || hasHeart ? 'has-entry' : ''}" ${availability}`);
    }
  }
  return `<div class="dj-sheet-back" data-dj="unpick"></div><section class="dj-calendar" role="dialog" aria-modal="true" aria-label="日记日历">
    <header><button data-dj="unpick" aria-label="关闭日历">×</button>
      <div>${button('month','月历',chosen(!yearView))}${button('year','全年',chosen(yearView))}</div>${button(today,'今天')}</header>
    <header>${button('prev','‹','aria-label="上一页"')}
      <strong aria-live="polite">${title}<small>${count(yearView ? totals.reduce((a,b)=>a+b,0) : totals[m-1])}</small></strong>
      ${button('next','›','aria-label="下一页"')}</header>
    <div class="${yearView ? 'dj-months' : 'dj-days'}">${cells}</div></section>`;
}
