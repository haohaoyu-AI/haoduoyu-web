import {calendarGrid,calendarWeeks,calendarTransition} from './diary-calendar.mjs';
import {openScoreStats,closeScoreStats,scoreStatsAction} from './diary-score-page.mjs';
import {api,apiNetwork} from './core/api.mjs';
import {$, e, icon} from './core/dom.mjs';
import {dailyNotesToday,validDailyNotesDate} from './core/daily-notes-state.mjs';
import {runtime,state} from './core/state.mjs';
import {diaryOrderKey, savedOrder, saveOrder} from './core/sort-order.mjs';
import {diaryTimeline, localSearchPage, ordered, siteSearchPage} from './diary-order.mjs';
import {beginModalRequests} from './core/requests.mjs';
import {getOfflineRuntime} from './offline/runtime.mjs';
import {openModal, closeModal} from './ui/modal.mjs';
import {toast} from './ui/toast.mjs';
import {dayData, diaryList as siteSearch, inputPath, shiftDate, todayCopy, todayHit, reviewDiaryVoice} from './diary-data.mjs';
import {archiveAllowed, bookEra, checkBook, checkVoiceDays, currentBook, hasVoiceDay, loadTexts, openBook, openTexts, openVoiceDays, rowsOfDay, rowsOfMonth,
  searchBook, undatedRows, voiceDayList, withText, withVoiceOnlyDays} from './diary-book.mjs';
import {localCopies, localFirst} from './core/local-first.mjs';
import {announceSlow,audioPosition,audioSource,canPlay,learnDuration,recordingMessage} from './drive-recordings.mjs';
import {previewMs,wireSeek} from './audio-seek.mjs';
import {diaryDraft,diaryDraftOwner} from './diary-drafts.mjs';
import {diaryEditorBody,wireDiaryEditor,wireDraftReader} from './diary-editor.mjs';
import {diaryHeading,readingBody} from './diary-text.mjs';
import {diaryExcerpt} from './diary-preview.mjs';
import {revisitDates,revisitStrip,revisitKey,revisitFocus,restoreRevisit} from './diary-revisit.mjs';
import {monthlyBook,calendarMonths,listMonths,openMonthly} from './diary-monthly.mjs';
import {openYearly} from './diary-yearly.mjs';
import {diaryPreview} from './diary-segments.mjs';
import {knownScore, knownTitle, knownTitles, metaOf, onMetaChange, readMeta, readMonthScores, restoreMeta, saveScore, saveTitle, titleProblem,
  waiting, watchShown} from './diary-meta.mjs';
import {dayLineBlock, dayLineRow, dayRest, diaryDay, diaryList, diarySearch, audioTime, daySegments, metaLine, monthLabel, orderButton,
  pickerSheet} from './pages/diary.mjs';
import {openWeekly,moveVoice,onWeeklyChange,readWeeklies,weeklyBetween,weekliesLoaded} from './diary-weekly.mjs';
import {readHeart,readHeartDates} from './diary-heart.mjs';
import {dayLineSource,readDayLine,readDayLines,writeDayLine} from './diary-line.mjs';
import {djPlaceForget,djPlaceKeep,djPlaceReopened,djPlaceTake} from './diary-place.mjs';
import {RECENT_DAYS,expandRecentDays,hasOlderInRecent,inRecentWindow,recentWindow} from './diary-recent.mjs';
export {diaryShell} from './pages/diary.mjs';

let current, pendingDay, pendingSearch = '';
const todayKey = () => 'diary/today/' + state.me?.recordingScope, PAGE = 50, offlineText = '没连上网站，先看手机里存的', FIRST_YEAR = 2016, ROW = 44;
// 列表换月份时，今天那一行一分钟内读过的就直接用。
const RECENT_MS = 60000;
function active(view) {
  return view === current && state.page === 'diary' && view.root.isConnected;
}
const draftOwner = () => diaryDraftOwner(state.me,getOfflineRuntime()?.state);
function sameOwner(view) {
  return view.owner && state.diaryPage && view.epoch === runtime.sessionEpoch && view.owner === draftOwner();
}
const canReadHeart = view => sameOwner(view) && state.me?.login && !state.me.offlineIdentity;
const canReadDayHeart = view => canReadHeart(view) && validDailyNotesDate(view.date) && view.date <= view.today;
const heartDates = view => canReadHeart(view) ? view.heartDates : [];
function readHeartPart(view,signal) {
  if (!canReadHeart(view) || !signal || signal.aborted) return;
  const current = () => active(view) && !signal.aborted && canReadHeart(view);
  if (view.mode === 'list') {
    void readHeartDates(signal).then(({dates}) => {
      // 旧页面或未准备好的目录可能没有 dates。保留现有目录，月稿抵达后的重绘仍能用。
      if (!current() || !Array.isArray(dates) || !dates.every(validDailyNotesDate)) return;
      view.heartDates = dates;
      redraw(view);
      if (view.calendar) renderCalendar(view);
    }).catch(() => {});
  } else if (view.mode === 'day' && canReadDayHeart(view)) {
    const {date} = view;
    void readHeart(date,signal).then(({items}) => {
      if (!current() || view.date !== date) return;
      view.heartDay = {date,items};
      view.heartFailure = '';
      redraw(view);
    }).catch(() => {
      if (!current() || view.date !== date) return;
      view.heartFailure = date;
      redraw(view);
    });
  }
}
// 一句话总结今天：和心灵交流一样，只有主人自己登录着、连着网站时才读。一天记一份，正在给昨天写的时候翻到今天，两边互不相干。
function readLinePart(view,signal) {
  if (!canReadDayHeart(view) || view.mode !== 'day' || !signal || signal.aborted) return;
  const {date} = view;
  void readDayLine(date,signal).then(line => {
    if (!active(view) || signal.aborted || !canReadHeart(view) || view.lines.get(date)?.busy) return;
    view.lines.set(date,line);
    if (view.date === date) redraw(view);
  }).catch(() => {});
}
// 目录、录音和心灵交流可能分批到达。每次打开列表只查已列出的日期，追加一页只补新露出的。
// 只用网页会话读已保存的一句话。没读到、离线或没有这句时，保留原话预览。
async function readListLines(view, data) {
  if (!canReadHeart(view) || data.month === 'none') return;
  const {signal,askedLines:asked} = view;
  const current = () => !signal.aborted && view.askedLines === asked && active(view) && canReadHeart(view);
  const dates = data.items.filter(item => !item.weekly && !item.monthly).map(item => item.date);
  if (data.month === 'recent' || data.month === 'all' || view.today.startsWith(data.month)) dates.unshift(view.today);
  if (data.revisit && view.revisit?.open) dates.push(view.revisit.date);
  const fresh = [...new Set(dates)].filter(date => !asked.has(date) && validDailyNotesDate(date) && date <= view.today);
  fresh.forEach(date => asked.add(date));
  for (let i=0; i<fresh.length; i+=60) {
    if (!current()) return;
    const batch = fresh.slice(i,i+60);
    const {items} = await readDayLines(batch,signal);
    if (!current()) return;
    let changed = false;
    for (const line of items) {
      const old = view.lines.get(line.date);
      if (!batch.includes(line.date) || old?.busy || old?.version >= line.version) continue;
      view.lines.set(line.date,line);
      changed = true;
    }
    if (changed) drawView(view);
  }
}

// 这一天的内容没读齐（正文在路上、录音没读出来、还是手机里存的那份）时先不给按钮，免得只拿一部分去写。
function lineData(view, {entries, parts, pending, warnings}) {
  const line = canReadHeart(view) ? view.lines.get(view.date) : null;
  return line && {...line, canWrite:Boolean(line.busy) || view.fresh && !pending && !warnings.length &&
    !entries.some(item => item.waiting || item.missing) && Boolean(dayLineSource(parts))};
}
async function writeLine(view) {
  // 放着录音时页面上可能还是旧的那份，交给 AI 的照现在读到的来。
  const {date, epoch, lines} = view, line = lines.get(date), source = view.mode === 'day' ? dayLineSource(composeView(view).parts) : '';
  if (!canReadDayHeart(view) || !line || line.busy || !source) return;
  const busy = {...line, busy:true, error:''};
  const mine = () => canReadHeart(view) && epoch === runtime.sessionEpoch && lines.get(date) === busy;
  // 写的时候离开日记页再回来，接着显示「正在写」，不让人再点一次；写好时人不在日记页，就不留在这儿，回来再读。
  const put = value => {
    const here = current?.lines === lines && active(current);
    if (here) lines.set(date,value); else lines.delete(date);
    if (here && (current.date === date || current.mode === 'list')) redraw(current);
  };
  put(busy);
  try {
    const saved = await writeDayLine(date,line.version,source);
    if (!mine()) return;
    put(saved);
    if (saved.notice) toast(saved.notice);
  } catch (error) {
    if (!mine()) return;
    const failed = {...line, error:error.message || '没写成，请再试一次'};
    put(failed);
    // 超时、别处改过：可能已经写好了，回读一次为准。
    if (!error.status || error.status === 409 || error.status >= 500) void readDayLine(date).then(fresh => {
      if (canReadHeart(view) && lines.get(date) === failed && fresh.version !== line.version) put(fresh);
    }).catch(() => {});
  }
}
function pastDraft(view,date) {
  if (!active(view) || !sameOwner(view) || view.mode !== 'day' || view.date !== date ||
      !validDailyNotesDate(date) || date >= dailyNotesToday()) return;
  const row = diaryDraft(view.owner,inputPath(date)).load();
  if (row?.value.trim()) return row;
}
function viewDraft(view) {
  const date = view.date;
  const read = () => pastDraft(view,date);
  const row = read();
  if (!row) return;
  openModal(date + ' · 本机草稿',`<div class="dj-editor" data-draft-reader>
    <textarea class="input" rows="9" aria-label="本机草稿" readonly></textarea>
    <button type="button" class="btn primary">复制草稿</button><p class="form-message" role="status"></p></div>`);
  const root = $('[data-draft-reader]');
  const {signal} = beginModalRequests().controller;
  view.reader = root;
  wireDraftReader({root,row,read,close:closeModal});
  signal.addEventListener('abort',() => {
    $('textarea',root).value = '';
    view.reader = null;
  },{once:true});
}
// 顶上那一行：列表时是「2026年12月 ⌄」和排序、搜索；搜索时换成搜索框；某一天的页面自己有一行。
function tools(view) {
  const search = view.mode === 'search';
  view.root.dataset.mode = view.mode;
  $('.dj-tools', view.root).hidden = !search;
  $('.dj-when b', view.root).textContent = monthLabel(view.month);
  $('.dj-return',view.root).hidden = view.mode !== 'list' || view.month === 'recent' || view.month === 'all';
  if (!search) view.field.value = '';
}
const allDated = () => currentBook() ? currentBook().rows.filter(row => row.date) : [];
// 「全部」一页一页往下翻：日记和只有录音、还没有日记的那几天（{date, voiceOnly:true}）合在一起排、一起分页、一起算总数。
function djAllPage(view) {
  const rows = withVoiceOnlyDays(allDated().filter(row => row.date !== view.today), view.today);
  const have = new Set(rows.map(row => row.date));
  for (const date of heartDates(view)) if (date < view.today && !have.has(date)) rows.push({date,heartOnly:true});
  return view.monthly.page(ordered(rows.sort(byDate),view.order),view.today,view.order,view.limit,PAGE);
}
// 这一页要用到正文的是哪几篇。
function shownRows(view, page) {
  if (view.mode === 'list') {
    if (view.month === 'none') return undatedRows().slice(0,view.limit);
    if (view.month === 'all') return (page || djAllPage(view)).days.filter(row => !row.voiceOnly && !row.heartOnly);
    if (view.month === 'recent') {
      const {from} = recentWindow(view.today, view.recentDays);
      return allDated().filter(row => inRecentWindow(row.date, from, view.today));
    }
    return rowsOfMonth(view.month).filter(row => row.date !== view.today);
  }
  if (view.mode !== 'day') return [];
  if (!view.date) return undatedRows().filter(row => row.id === view.id);
  return rowsOfDay(view.date);
}
// 今天不在普通行里，但已经归档时也要能摘取今天的原文。
function textRows(view) {
  const rows = shownRows(view);
  if (view.mode !== 'list' || view.month !== 'recent' && view.month !== 'all' && !view.today.startsWith(view.month)) return rows;
  const result = rows.concat(rowsOfDay(view.today)), memory = recallState(view);
  if (memory?.open && !result.includes(memory.selected.row)) result.push(memory.selected.row);
  return result;
}
// 回顾仅保留这次查看时的日期选择。收起时用现成目录算日期，不预取往年正文。
function recallState(view) {
  if (!(view.month === 'recent' || view.month === 'all' || view.today.startsWith(view.month)) || !sameOwner(view)) return;
  const rows = currentBook()?.rows;
  if (!rows) return;
  const previous = view.revisit;
  if (previous?.rows !== rows || previous.today !== view.today) {
    const days = revisitDates(view.today,rows);
    const keep = previous?.today === view.today && days.find(d=>d.date === previous.date);
    const selected = keep || days[0];
    view.revisit = {today:view.today,rows,days,selected,date:selected?.date,open:Boolean(keep && previous.open)};
  }
  return view.revisit.selected ? view.revisit : null;
}
function recallPreview(view) {
  const memory = recallState(view);
  if (!memory) return '';
  if (!memory.open) return revisitStrip(memory.days);
  const {date,selected,days} = memory, item = withText(selected.row);
  const title = knownTitle(date) ?? diaryHeading(item.title);
  const fallback = memory.failed || view.textFailed ? '暂时读不到预览，点开查看原文' : '正在读日记…';
  const preview = canReadHeart(view) && view.lines.get(date)?.text || (item.waiting ? fallback : previewOf(item));
  return revisitStrip(days,date,{title,preview});
}
async function recallAction(view, target) {
  const memory = recallState(view);
  if (!memory || view.mode !== 'list') return;
  if (target.dataset.dj === 'revisit') memory.open = !memory.open;
  else {
    const selected = memory.days.find(day=>day.date === target.dataset.date);
    if (!memory.open || !selected) return;
    Object.assign(memory,{selected,date:selected.date});
  }
  const {selected,open} = memory, {signal} = view.request;
  memory.failed = false;
  drawView(view);
  if (!open || !withText(selected.row).waiting) return;
  let failed = false;
  try { await loadTexts([selected.row]); } catch { failed = true; }
  if (signal.aborted || !active(view) || !sameOwner(view) || view.mode !== 'list' ||
      view.revisit !== memory || !memory.open || memory.selected !== selected) return;
  memory.failed = failed || withText(selected.row).waiting;
  drawView(view);
}
// 列表那一两行：正文开头。长的只看前 3000 字，算过的记着。
const previews = new Map();
function previewOf(row) {
  if (!row.body) return diaryExcerpt(readingBody(row.summary));
  const key = row.id + ':' + row.mark;
  if (!previews.has(key)) {
    if (previews.size > 600) previews.clear();
    previews.set(key, diaryExcerpt(diaryPreview(readingBody(row.body).slice(0,3000), row.title,3000)));
  }
  return previews.get(key);
}
// 网站上的分数和小标题优先（碎碎念页以前存的、日记页刚改的），没有才用归档里那份。
// 小标题：网站上起过的（含主动清空）就用网站的；从没起过的用归档篇名。
function dayMeta(date, entries = []) {
  const meta = metaOf(date), first = entries.find(row => !row.waiting && !row.missing && !/^补记 /.test(row.title))
    || entries.find(row => !row.waiting && !row.missing) || entries[0];
  return {...meta, title:meta.title !== undefined ? meta.title : first ? diaryHeading(first.title) : '', score:meta.score ?? first?.score ?? null};
}
function voicePreview(extra) {
  if (!extra) return '';
  const text = [...(extra.recordings || []).map(row => row.transcript || ''), extra.input?.text || ''].join(' ').replace(/\s+/g,' ').trim();
  return diaryExcerpt(text);
}
// 今天那行没有字时说的是哪一种：正在转写、只有原声、确实还没录。
function todayLine(extra, todays) {
  if (!extra) return '正在看今天写过的…';
  const list = extra.recordings || [];
  if (list.some(item => item.status === 'transcribing' || item.status === 'recording')) return '正在转文字…';
  if (todays.length || extra.input?.text || list.some(item => item.transcript)) return '查看日记';
  return list.length ? '只有原声' : '今天还没录';
}
const byDate = (a, b) => !a.date - !b.date || (b.date || '').localeCompare(a.date || ''); // 新的在前，没日期的放最后
// 列表：一天只占一行（同一天几篇点进去都看得到）；归档里还没有、但录过音的那几天也补上。
// 有录音的那天标一个小话筒：网站刚给的这一个月的录音（others），加上手机里存的「哪几天有录音」（旧录音、更早的网站录音）。
function listItems(view, row, page) {
  const rows = shownRows(view,page).map(row);
  if (view.month === 'none') return {months:[],items:rows.map(item => ({...item, title:diaryHeading(item.title), preview:previewOf(item)}))};
  const days = new Map(), heard = new Set();
  const win = view.month === 'recent' ? recentWindow(view.today, view.recentDays) : null;
  const inside = date => win ? inRecentWindow(date, win.from, view.today) : (view.month === 'all' || date.startsWith(view.month)) && date < view.today;
  for (const item of rows) if (!days.has(item.date) || (/^补记 /.test(days.get(item.date).title) && !/^补记 /.test(item.title)))
    days.set(item.date, {...item, id:'', title:diaryHeading(item.title), preview:previewOf(item)});
  for (const other of view.extra?.others || []) {
    heard.add(other.date);
    if (inside(other.date) && !days.has(other.date)) {
      const fallback = other.busy ? '正在转文字…' : other.preview ? '查看日记' : '只有原声';
      days.set(other.date, {date:other.date, id:'', title:'', score:null, preview:diaryExcerpt(other.preview) || fallback});
    }
  }
  // 只有录音、还没有日记的那天也给一行（点进去听）。「全部」按分页里排到的补。
  const voiceOnly = page ? page.days.filter(row => row.voiceOnly).map(row => row.date) :
    voiceDayList().filter(inside);
  for (const date of voiceOnly) if (!days.has(date)) days.set(date, {date, id:'', title:'', score:null, preview:''});
  const hearts = page ? page.days.filter(row => row.heartOnly).map(row => row.date) :
    heartDates(view).filter(inside);
  for (const date of hearts) if (!days.has(date)) days.set(date, {date, id:'', title:'心灵交流', score:null, preview:''});
  const lines = canReadHeart(view) ? view.lines : null;
  const items = [...days.values()].map(item => ({...item, title:knownTitle(item.date) ?? item.title, score:knownScore(item.date) ?? item.score ?? null,
    line:lines?.get(item.date)?.text, wait:waiting(item.date), voice:heard.has(item.date) || hasVoiceDay(item.date)}));
  // 周总结排在前面再按日期排：同一天时它在周日那条的上面（旧的在上时倒过来，在周日下面）。
  const months = page ? page.months : win ? win.months : listMonths(view.month,view.today);
  return {months, items:diaryTimeline([...djSummaryItems(view, rows, months, page), ...items].sort(byDate), view.order, page)};
}
// 周总结在列表里算哪一天：那一周的周日；这一周还没过完就先算今天。跨月的周归周日所在的月。
const djWeekEnd = (week, today) => { const end = shiftDate(week,6); return end > today ? today : end; };
// 这一页要哪些周（周一的范围）：某个月是和这个月沾边的那几周；「全部」是从眼前最早那篇到今天。「没日期」和搜索不放周总结。
function djWeekSpan(view, rows, page) {
  const {month, today} = view;
  if (view.mode !== 'list' || !state.me?.login) return null;
  if (/^\d{4}-\d{2}$/.test(month)) {
    const [year, mon] = month.split('-').map(Number), last = new Date(Date.UTC(year,mon,0)).toISOString().slice(0,10);
    return month + '-01' > today ? null : {from:shiftDate(month + '-01',-6), to:last > today ? today : last, month};
  }
  if (month === 'recent') {
    const win = recentWindow(today, view.recentDays);
    return {from:shiftDate(win.from,-6), to:today, recentFrom:win.from};
  }
  if (month !== 'all') return null;
  page ||= djAllPage(view);
  const more = page.moreDays;
  const oldest = more ? page.days.reduce((min,row) => row.date < min ? row.date : min, today) :
    (rows || shownRows(view,page)).reduce((min,row) => row.date && row.date < min ? row.date : min, shiftDate(today,-360));
  // 独立月稿可以比首篇日记更早。已展示的月份从月初算，包含跨月的第一周。
  const start = page.months[0] && page.months[0] + '-01';
  return {from:shiftDate(start && start < oldest ? start : oldest,-6), to:today};
}
function djSummaryItems(view, rows, months, page) {
  const span = djWeekSpan(view, rows, page);
  if (!span) return [];
  // 「全部」按日记、月稿合并后的页尾裁剪已读周稿，不因这一页只有月稿就把先前的周稿藏起来。
  const items = weeklyBetween(span.from,span.to).map(weekly => ({weekly, date:djWeekEnd(weekly.week,view.today), id:'', preview:weekly.preview}));
  const weeks = span.month ? items.filter(item => item.date.startsWith(span.month)) :
    span.recentFrom ? items.filter(item => item.date >= span.recentFrom && item.date <= view.today) : items;
  const summaries = view.monthly.rows;
  const monthlyItems = [];
  for (const month of months) {
    const monthly = summaries.get(month);
    if (!monthly) continue;
    const {to} = calendarWeeks(month);
    const date = to > view.today ? view.today : to;
    if (span.recentFrom && date < span.recentFrom) continue;
    monthlyItems.push({monthly,date,preview:monthly.preview});
  }
  return [...monthlyItems,...weeks];
}
// 只有看见这个月（或这一年）才读。短时间连翻日历时，只问停下的那一页。
function readMonthPart(view, target, months) {
  if (!canReadHeart(view)) return;
  const all = target === view && view.month === 'all';
  const index = all && !view.monthly.indexed;
  // 两份目录可以并行读。日记目录没回来时还不知道这一页能排到哪月，先不要取月稿正文。
  if (all && !index && archiveAllowed() && !currentBook() && !view.warnings.length) return;
  const key = index ? 'index' : months.join();
  if (target.monthRead?.key === key) {
    if (!index && target.monthRead.failed && view.monthly.ready(months)) target.monthRead.failed = false;
    return;
  }
  clearTimeout(target.monthRead?.timer);
  const lookup = target.monthRead = {key};
  if (!key || !index && view.monthly.ready(months)) return;
  lookup.pending = true;
  const visible = () => active(view) && canReadHeart(view) && target.monthRead === lookup &&
    (target === view ? view.mode === 'list' : view.calendar === target);
  lookup.timer = setTimeout(async () => {
    if (!visible()) return;
    const ok = await (index ? view.monthly.readDirectory() : view.monthly.read(months));
    if (!visible()) return;
    lookup.pending = false;
    lookup.failed = !ok;
    // 目录晚到时本页可能向前多出几个月，只补没读过的那段周稿。
    if (ok && index && view.month === 'all' && (currentBook() || !archiveAllowed())) readWeekPart(view,view.request.signal);
    if (target !== view) renderCalendar(view);
    // 日历重试读到这页缺的月稿时，背后的列表也同步更新。
    if (target === view || view.month === 'all' || months.some(month => view.monthRead?.key.includes(month))) drawView(view);
  }, target === view ? 0 : 180);
}
function readWeekPart(view,signal) {
  const span = djWeekSpan(view);
  if (!span) return;
  void readWeeklies(span.from,span.to).then(changed => { if (changed && !signal.aborted) drawView(view); });
}
// 搜索：网站上起过的小标题也能搜到；搜到的日子显示网站上存好的标题和分数。
function withSiteMeta(items, query) {
  const fix = item => item.date ? {...item, title:knownTitle(item.date) ?? item.title, score:knownScore(item.date) ?? item.score ?? null} : item;
  const have = new Set(items.map(item => item.date).filter(Boolean)), q = query.toLowerCase();
  const titled = knownTitles().filter(row => !have.has(row.date) && row.title.toLowerCase().includes(q))
    .map(row => ({date:row.date, id:'', title:row.title, score:knownScore(row.date) ?? null, snippet:'', summary:'', match_field:'title'}));
  return {items:[...items.map(fix), ...titled].sort(byDate), added:titled.length};
}
// 用手上已有的东西拼出这一页：目录和正文来自手机里的日记本，录音、打字稿这些来自 view.extra，分数和小标题来自 diary-meta。
function composeView(view) {
  const row = item => {
    const text = withText(item);
    return text.waiting && view.textFailed ? {...text, body:'', summary:'', waiting:false, missing:true} : text;
  };
  // 整个没连上时只说一句，不把每一样没读到的都列出来。
  const warnings = view.warnings.includes(offlineText) ? [offlineText] : [...new Set([...view.warnings, ...view.extra?.warnings || []])];
  if (view.mode === 'list') {
    const page = view.month === 'all' ? djAllPage(view) : null;
    const {items,months} = listItems(view,row,page);
    const more = page ? page.more : view.month === 'recent'
      ? hasOlderInRecent(recentWindow(view.today, view.recentDays).from, {
          datedRows:allDated(), voiceDays:voiceDayList(), heartDays:heartDates(view), monthlyMonths:[...view.monthly.rows.keys()]
        })
      : view.month === 'none' && undatedRows().length > view.limit;
    const todays = rowsOfDay(view.today).map(row);
    const today = {date:view.today, meta:dayMeta(view.today, todays), voice:Boolean(view.extra?.recordings?.length || hasVoiceDay(view.today)),
      preview:canReadHeart(view) && view.lines.get(view.today)?.text || voicePreview(view.extra) ||
        (todays[0] ? previewOf(todays[0]) : ''),
      line:heartDates(view).includes(view.today) && !view.extra?.recordings?.length ? '心灵交流' : todayLine(view.extra,todays)};
    // 搜索时「今天刚说的」也能找到，用的就是这一份。
    if (view.extra) view.todayData = {entries:[], recordings:view.extra.recordings || [], input:view.extra.input, meta:today.meta};
    readMonthPart(view,view,months);
    if (view.monthRead?.failed) warnings.push('月小结暂未读到');
    const pending = archiveAllowed() && !currentBook() || view.monthRead?.pending;
    const next = more ? (view.month === 'recent' ? view.recentDays : view.limit) : null;
    return {month:view.month, order:view.order, items, today, revisit:recallPreview(view), warnings, pending, next};
  }
  if (view.mode === 'search') {
    // 手机里找到的一次显示 50 篇，多的点「查看更多」，篇数写全部找到的。
    const hit = todayHit(view.todayData,view.today,view.query), {local,limit,partial,order} = view;
    let page;
    if (view.found) {
      const {items, added} = withSiteMeta(view.found.items, view.query);
      page = siteSearchPage({...view.found, items, ...(view.found.total == null ? {} : {total:view.found.total + added})},hit,order);
    } else page = localSearchPage({items:local?.items && withSiteMeta(local.items, view.query).items,complete:local?.complete,partial,hit,order,limit});
    return {...page, warnings};
  }
  const now = view.date === view.today, {recordings = [], input = null} = view.extra || {};
  const entries = (view.date ? rowsOfDay(view.date) : shownRows(view)).map(row);
  const meta = view.date ? dayMeta(view.date, entries) : null;
  const data = {entries, recordings, input, warnings, meta, pending:Boolean(view.date) && (!view.extra || Boolean(view.extra.reading)),
    hasDraft:Boolean(pastDraft(view,view.date)),
    heart:canReadHeart(view) && view.heartDay?.date === view.date ? view.heartDay.items : [],
    heartUnavailable:canReadDayHeart(view) && view.heartFailure === view.date};
  data.parts = daySegments(data, now);
  data.line = lineData(view,data);
  data.dayMenu = Boolean(entries.length || data.hasDraft || view.date);
  if (now) view.todayData = data;
  return data;
}
// 总结和原文分批回来重画列表时，保留键盘焦点和关闭小结后要回去的按钮。
function keepListFocus(view) {
  if (view.mode !== 'list') return;
  const modal = $('.dj-summary-reader'), node = modal ? runtime.lastFocus : document.activeElement;
  if (!node?.dataset?.dj || !view.results.contains(node) || node.closest('.dj-memories')) return;
  const {dj,date,week,month,id} = node.dataset;
  return () => {
    const target = [...view.results.querySelectorAll('button[data-dj]:not(.dj-memory-story)')].find(({dataset:b}) =>
      b.dj === dj && b.date === date && b.week === week && b.month === month && b.id === id);
    if (!target) return;
    if (modal) runtime.lastFocus = target; else target.focus({preventScroll:true});
  };
}
// 列表末尾的日期可能无法居中。没滚动过就认选中的日期，滚走后认屏幕中间的条目。
function visibleListRow(view) {
  if (view.jump && window.scrollY === view.pickScroll) {
    const picked = $('.dj-tl .dj-picked',view.results);
    if (picked) return picked;
  }
  const cards = view.results.querySelectorAll('.dj-tl .dj-day');
  if (!cards.length || cards[0].getBoundingClientRect().top >= 0) return;
  // 手机底栏占去一段空间，取和 scrollIntoView 一样的可见区域中点。
  const style = getComputedStyle(document.documentElement);
  const middle = (innerHeight + (parseFloat(style.scrollPaddingTop)||0) - (parseFloat(style.scrollPaddingBottom)||0))/2;
  let start = 0, end = cards.length-1;
  while (start < end) {
    const mid = (start+end) >> 1;
    if (cards[mid].getBoundingClientRect().bottom < middle) start = mid+1;
    else end = mid;
  }
  return cards[start];
}
// 进详情优先记下点的那天，刷新列表时记下当前可见的一条。今天和回顾在时间线外，保留原来的位置。
function listPosition(view, date) {
  if (view.mode !== 'list' || !window.scrollY) return;
  const node = date ? $(`.dj-tl .dj-day[data-date="${CSS.escape(date)}"]`,view.results) : visibleListRow(view);
  if (!node) return;
  const {top,bottom} = node.getBoundingClientRect();
  if (top >= innerHeight || bottom <= 0) return;
  const attr = node.dataset.date ? 'date' : node.dataset.week ? 'week' : 'month';
  return {attr,value:node.dataset[attr],top};
}
function alignListRow(view, {attr,value,top}) {
  const node = $('.dj-tl .dj-day[data-'+attr+'="'+CSS.escape(value)+'"]',view.results);
  if (!node) return false;
  const delta = node.getBoundingClientRect().top - top;
  if (Math.abs(delta) >= .5) window.scrollBy({top:delta,behavior:'instant'});
  if (attr === 'date' && value === view.jump) view.pickScroll = window.scrollY;
  return true;
}
// 刷新后，目录、周月稿和原文会分批回来。目标尚未出现时先用旧像素，不能把临时列表中间的日期当成新目标。
function restoreListPosition(view, data) {
  const saved = view.restore;
  if (!saved || view.mode === 'day' || !data.items?.length) return;
  if (!saved.row || !alignListRow(view,saved.row)) window.scrollTo({top:saved.scroll,behavior:'instant'});
  saved.y = window.scrollY;
  if (!saved.row && (Math.abs(saved.y-saved.scroll)<1 || !data.items.some(item => item.waiting))) view.restore = null;
}
// 浏览器返回时可能还要恢复上一次的滚动位置。等日历收起后定位一次，之后只补偿实际的高度差。
function markPickedDay(view) {
  if (!view.jump || view.mode !== 'list') return;
  const node = view.results.querySelector(`[data-dj="day"][data-date="${view.jump}"]:not(.dj-memory-story)`);
  if (!node) return;
  node.classList.add('dj-picked');
  if (view.calendar || view.scores || view.jumped) return;
  view.jumped = true;
  if (view.restore == null) {
    node.scrollIntoView({block:'center',behavior:'instant'});
    view.pickScroll = window.scrollY;
  }
}
// 手指正按着、正在放录音、正在改小标题时先不换，免得点空、断声、丢字。
function drawView(view) {
  if (!active(view) || view.hold) return false;
  const typing = view.titling && document.activeElement?.matches?.('.dj-title-in');
  if (view.pressed || view.slide?.range || playing(view) || typing) { view.late = true; return false; }
  view.late = false;
  const data = composeView(view);
  if (view.mode === 'list') void readListLines(view,data).catch(() => {});
  const html = {day:diaryDay, list:diaryList, search:diarySearch}[view.mode](view,data);
  // 有录音放到一半停着：变的只是标题、分数、一句话的话，只换那几处，录音不回到开头。
  const partly = html !== view.html && view.html && $('audio',view.root)?.currentTime > 0 && onlyParts(view,data);
  // 手动滚动后以眼前的位置为准，晚到的摘要不能再把人拉回原位。
  if (view.restore?.y != null && view.restore.y !== window.scrollY) view.restore = null;
  const row = html !== view.html && view.html && !view.restore && view.data?.month === data.month &&
    view.data?.order === data.order && listPosition(view);
  view.data = data;
  if (partly) { paintMeta(view); paintLine(view,data.line); view.html = html; }
  if (html !== view.html) {
    const restoreFocus = keepListFocus(view);
    view.player?.dispose();
    const focus = revisitFocus(document.activeElement);
    view.results.innerHTML = view.html = html;
    if (view.mode === 'list' && data.revisit) restoreRevisit(view.results,focus);
    restoreFocus?.();
    // 点开过的「原文」重画以后还开着。
    for (const node of view.results.querySelectorAll('details[data-orig]')) if (view.opened.has(node.dataset.orig)) node.open = true;
    foldBlocks(view);
    if (row) alignListRow(view,row);
  }
  const order = view.mode === 'list' && view.month !== 'none' ? orderButton(view.order, data.items.length) : '';
  const slot = $('.dj-order', view.root);
  if (slot.innerHTML !== order) slot.innerHTML = order;
  if (view.titling) $('.dj-title-in', view.results)?.focus();
  if (view.calendar && view.calendar.book !== currentBook()) renderCalendar(view);
  markPickedDay(view);
  view.seen();
  if (view.id && data.entries?.length > 1 && !data.entries.some(item => item.waiting)) {
    const target = [...view.results.querySelectorAll('[data-entry]')].find(node => node.dataset.entry === view.id);
    if (target && target !== view.results.querySelector('[data-entry]')) target.scrollIntoView({block:'center'});
    view.id = '';
  }
  restoreListPosition(view,data);
  view.root.dispatchEvent(new CustomEvent('diary:rendered', {detail:{root:view.root, today:view.today, month:view.month, mode:view.mode, owner:view.owner}}));
  return true;
}
// 收起过的那几块，画完再收。
function foldBlocks(view) {
  for (const node of view.results.querySelectorAll('details[data-block]')) if (view.folded.has(node.dataset.block)) node.open = false;
}
function paintLine(view,line) {
  const holder = document.createElement('div');
  holder.innerHTML = dayLineBlock(line);
  const next = holder.firstElementChild, box = $('[data-block="line"]',view.results);
  if (box) { if (next) box.replaceWith(next); else box.remove(); }
  else if (next) $('.dj-read',view.results)?.prepend(next);
  foldBlocks(view);
}
// 除了标题、分数和「一句话总结」，这一天别处都没变。
const onlyParts = (view,data) => view.mode === 'day' && Boolean(view.data?.parts) && dayRest(view,data).join('\n') === dayRest(view,view.data).join('\n');
// 放着录音时只换这几处（不然点了「让 AI 写一句」没反应，再点就再花一次钱）。别处都没变的话，页面这时已经是新的，停下来不用再整页重画。
function paintParts(view) {
  if (view.mode !== 'day' || !view.data?.parts) { paintMeta(view); return; }
  const data = composeView(view), settled = !view.slide?.range && onlyParts(view,data);
  paintMeta(view,data.entries); // 归档的标题、分数可能就是这一趟刚到的
  paintLine(view,data.line);
  if (!settled) return;
  view.data = data;
  view.html = diaryDay(view,data);
  view.late = false;
}
// 放着录音时整页不重画（会断声），只换标题和分数那一块。
// 正在起标题（输入框有焦点）时只换分数那部分，不动输入框：换掉它会失焦、触发保存、再换一次。
function paintMeta(view, shown = view.data?.entries) {
  if (view.slide?.range) return; // 手指还按着打分滑块：松手存的时候再换
  for (const box of view.results.querySelectorAll('.dj-metabox')) {
    if (!box.isConnected) continue;
    const date = box.dataset.meta;
    const entries = view.mode === 'day' ? shown : rowsOfDay(date).map(withText);
    const holder = document.createElement('div');
    holder.innerHTML = metaLine(date, dayMeta(date, entries), view);
    const next = holder.firstElementChild, input = $('.dj-title-in', box);
    const range = $('.dj-range',box), freshRange = $('.dj-range',next);
    if (range && freshRange) {
      range.value = freshRange.value;
      range.setAttribute('aria-valuetext',freshRange.getAttribute('aria-valuetext'));
      range.parentElement.className = freshRange.parentElement.className;
      $('.dj-meta',box).replaceWith($('.dj-meta',next));
      $('.dj-note',box)?.remove();
      const note = $('.dj-note',next);
      if (note) box.append(note);
      continue;
    }
    if (!input || input !== document.activeElement || view.titling !== date) { box.replaceWith(next); continue; } // 起完了就换成标题
    const line = $('.dj-meta', box), pts = $('.dj-meta > .dj-pts', box), fresh = $('.dj-meta > .dj-pts', next);
    if (pts && fresh) pts.replaceWith(fresh); else if (fresh) line.append(fresh); else pts?.remove();
    for (const node of [...box.children]) if (node !== line) node.remove();
    for (const node of [...next.children]) if (!node.classList.contains('dj-meta')) box.append(node);
  }
  if (view.titling && document.activeElement?.matches?.('.dj-title-in') !== true) $('.dj-title-in', view.results)?.focus();
}
function redraw(view) {
  if (drawView(view) || !active(view) || view.hold || !playing(view)) return;
  try { paintParts(view); } catch (error) { view.late = true; console.warn('[diary]', error); }
}
// 过了北京时间零点，「今天」换成新的一天；正在起标题、正在打分的先让人弄完，仍算原来那天。
function rolled(view) {
  return active(view) && view.mode !== 'search' && dailyNotesToday() !== view.today;
}
function rollover(view) {
  if (!rolled(view)) return false;
  if (view.titling || view.scoring || playing(view)) { view.rollLater = true; return true; }
  view.rollLater = false;
  const old = view.today, today = dailyNotesToday();
  if (view.mode === 'day' && view.date === old) void showDay(view,today);
  else if (view.mode === 'list') {
    const nextMonth = view.month === 'recent' ? 'recent' : view.month === old.slice(0,7) ? today.slice(0,7) : null;
    void showList(view, nextMonth, {restore:view.month !== 'recent' && view.month !== old.slice(0,7), mark:false});
  }
  else view.today = today;
  return true;
}
function watchMidnight(view) {
  const check = () => { if (document.visibilityState === 'visible') rollover(view); };
  document.addEventListener('visibilitychange', check, {signal:view.signal});
  window.addEventListener('focus', check, {signal:view.signal});
  let timer;
  const arm = () => {
    const now = Date.now() + 8*3600000, next = Math.ceil((now + 1) / 86400000) * 86400000;
    timer = setTimeout(() => { rollover(view); arm(); }, Math.min(next - now + 1500, 6*3600000));
  };
  arm();
  view.signal.addEventListener('abort', () => clearTimeout(timer), {once:true});
}
// 目录和正文：先用手机里的，再问网站目录变没变。
async function readBookPart(view,signal,force) {
  await openTexts(textRows(view));
  const fill = async () => {
    const rows = textRows(view);
    if (!rows.length) return;
    await loadTexts(rows);
    if (!signal.aborted) drawView(view);
  };
  const texts = fill().catch(() => {});
  try {
    if (await checkBook({force}) && !signal.aborted) drawView(view);
  } catch (error) {
    if (signal.aborted) return;
    view.warnings.push(error?.status === 404 || !currentBook() ? '日记目录没读出来' : offlineText);
  }
  await texts;
  if (signal.aborted) return;
  try { await fill(); }
  catch { if (!signal.aborted) { view.textFailed = true; view.warnings.push('有正文没读出来'); } }
}
// 某一天（列表时是今天）的录音和打字稿。今天先摆手机里存的那份。
async function readExtra(view,signal,date) {
  const {today} = view, now = date === today;
  // 连着翻好几天时，中间几天的录音不用去问。
  if (!now) await new Promise(resolve => { setTimeout(resolve,250); });
  if (signal.aborted) return;
  const copy = now && !view.extra ? localCopies.get(todayKey()) : undefined;
  const kept = async () => {
    const saved = await copy;
    return view.extra || (saved?.date === date ? saved : undefined);
  };
  await localFirst({signal,
    read:async () => {
      if (!now || view.extra || view.hold) return undefined;
      const saved = await copy;
      return saved?.date === date ? saved : undefined;
    },
    load:() => dayData({date, today, kept},signal),
    show(value,saved) {
      view.extra = saved ? {...value, warnings:[]} : value;
      view.fresh = !saved && !value.warnings.length;
      if (!saved) view.hold = false;
      drawView(view);
    }});
  if (view.era === bookEra() && view.fresh && now) void localCopies.put(todayKey(),todayCopy(date,view.extra));
}
async function readSearch(view,signal,append) {
  if (append) {
    const data = await siteSearch({q:view.query, offset:view.found.next},signal);
    // 翻页拿到的只往下接；这一轮不再套记住的顺序，免得接上以后整张单子掉头。
    view.found = {...data, items:view.found.items.concat(data.items), paged:true};
    return;
  }
  view.local = archiveAllowed() ? await searchBook(view.query) : {items:[],complete:true};
  view.partial = 'loading';
  if (signal.aborted) return;
  if (view.local) drawView(view);
  if (view.local?.complete) return;
  // 手机里的先给出来了，问网站的这次多等一会儿：网站要把每篇正文翻一遍，没打完字不必去问。
  await new Promise(resolve => { setTimeout(resolve,450); });
  if (signal.aborted) return;
  try { view.found = await siteSearch({q:view.query},signal); }
  catch (error) {
    if (signal.aborted || !view.local) throw error;
    view.partial = 'offline';
    view.warnings.push('网站上的没找全');
  }
}
// 分数和小标题：某一天读这一天的；列表读这个月的分（手机里存着，不每次重拉）和今天的标题、分数。都不挡着页面先画出来。
function readMetaPart(view,signal,force) {
  const jobs = [];
  if (view.mode === 'day' && view.date) jobs.push(readMeta(view.date,signal));
  if (view.mode === 'list') {
    jobs.push(readMeta(view.today,signal,{within:force ? 0 : RECENT_MS}));
    if (view.month === 'recent') {
      for (const m of recentWindow(view.today, view.recentDays).months) jobs.push(readMonthScores(m,view.today,signal));
    } else if (/^\d{4}-\d{2}$/.test(view.month)) jobs.push(readMonthScores(view.month,view.today,signal));
  }
  return Promise.all(jobs.map(job => job.catch(() => {})));
}
async function readView(view,signal,{append,force}) {
  readHeartPart(view,signal);
  readLinePart(view,signal);
  await Promise.all([openBook(), restoreMeta(), view.mode === 'list' ? openVoiceDays().catch(() => {}) : null]);
  if (signal.aborted) return;
  if (view.mode === 'search') await readSearch(view,signal,append);
  else {
    if (currentBook()) await openTexts(textRows(view));
    if (signal.aborted) return;
    const date = view.mode === 'day' ? view.date : view.today;
    // 列表换月份时，今天那一行刚读过就直接用，不再去问，正文先下来。
    const kept = view.mode === 'list' && !force && view.listExtra?.date === date && Date.now() - view.listExtra.at < RECENT_MS;
    if (kept) view.extra = view.listExtra.value;
    view.extraJob = date && !kept ? readExtra(view,signal,date) : null;
    // 手机里有目录就马上画。今天这页连同存下的那份一起画，免得先闪一下空的。
    if (currentBook() && !(view.mode === 'day' && view.date === view.today)) drawView(view);
    const meta = readMetaPart(view,signal,force);
    // 哪几天有录音：手机里存的已经画上了，过了 10 分钟才问网站，变了再补画。自己刷新，不拖住存今天这页和预读。
    if (view.mode === 'list') checkVoiceDays().then(changed => { if (changed && !signal.aborted) drawView(view); }).catch(() => {});
    // 直接刷新「全部」且本机没有目录时，等目录回来再算这一页的周稿范围，避免只读了最近一年。
    const waitForBook = view.mode === 'list' && view.month === 'all' && archiveAllowed() && !currentBook();
    if (!waitForBook) readWeekPart(view,signal);
    await Promise.all([readBookPart(view,signal,force), view.extraJob, meta]);
    if (signal.aborted) return;
    if (waitForBook) readWeekPart(view,signal);
    if (view.mode === 'list' && view.extraJob && view.fresh) view.listExtra = {date, at:Date.now(), value:view.extra};
    if (!currentBook() && (view.mode === 'list' || !view.date)) {
      if (!view.extra) throw new Error('没读到日记');
      if (!archiveAllowed()) view.warnings.push('历史归档暂未开放');
    }
  }
  drawView(view);
  if (view.mode !== 'search') void prefetch(view,signal);
}
// 列表和日历只读当前列表所需正文；点进某天才预读相邻日期。
async function prefetch(view,signal) {
  if (view.mode === 'list') return;
  const {date} = view;
  if (!date) return;
  const months = new Set([date, shiftDate(date,-1), shiftDate(date,1)].map(day => day.slice(0,7)));
  try {
    for (const month of months) if (!signal.aborted) await loadTexts(rowsOfMonth(month));
  } catch { /* 没取到就等点开时再取。 */ }
}
// 返回这次读完没有；view.shown 在看得到内容时就有结果，不等后台更新。
function paint(view, {quiet=false, append=false, wait=false} = {}) {
  view.request?.abort();
  view.request = new AbortController();
  if (!append) {
    clearTimeout(view.monthRead?.timer);
    view.monthRead = null;
    view.askedLines = new Set();
  }
  view.era = bookEra();
  const {signal} = view.request, {results} = view;
  if (!append) Object.assign(view,{warnings:[], textFailed:false, hold:quiet ? view.hold : wait});
  if (!quiet && !append) {
    Object.assign(view,{extra:null, fresh:false, found:null, local:null, partial:'loading', html:null, late:false, scoring:null, titling:null});
    if (!view.keepLimit) view.limit = PAGE;
    view.keepLimit = false;
    tools(view);
    view.player?.dispose();
    $('audio',results)?.pause();
    results.innerHTML = '<p class="muted hdy-wait">' + (view.mode === 'search' ? '正在找…' : '正在读日记…') + '</p>';
    if (view.restore == null) window.scrollTo({top:0,behavior:'instant'});
  }
  view.shown = new Promise(resolve => { view.seen = (ok = true) => resolve(ok); });
  const {seen} = view;
  const done = readView(view,signal,{append, force:quiet}).then(() => !signal.aborted && active(view)).catch(error => {
    if (signal.aborted || !active(view) || quiet || error?.name === 'AbortError') return false;
    if (append) { toast('没读到更多，请重试',true); return false; }
    view.hold = false;
    results.innerHTML = view.html = '<button class="dj-btn" data-dj="retry">没读到日记，点这里重试</button>';
    return false;
  });
  void done.then(seen);
  return done;
}
function leaveList(view) {
  if (view.mode === 'list') view.listScroll = window.scrollY;
  view.restore = null;
}
let diaryStep = Date.now();
// 浏览器历史只保存步骤编号和是否在详情里。位置单独记在这个标签页，查询词只留在内存里。
function openDiaryDay(view,date,id='',fromCalendar=false) {
  if (view.mode !== 'day' && typeof history !== 'undefined' && history.pushState && history.replaceState) {
    const route = history.state || {};
    // 重新打开后还站在「某一天」那一条上（或从那一天直接换成了列表）：接着用它，不再叠一条。
    const again = Boolean(route.detail && route.diaryStep), step = again ? route.diaryStep : ++diaryStep;
    view.restore = null;
    view.trail = {step, mode:view.mode, scroll:window.scrollY, limit:view.limit, query:view.query, fromCalendar,
      row:fromCalendar ? undefined : listPosition(view,date)};
    if (!again) {
      history.replaceState({...route, diaryStep:step, detail:false},'');
      history.pushState({...route, diaryStep:step, detail:true},'');
    }
  }
  if (view.trail) Object.assign(view.trail,{date,id});
  keepPlace(view);
  return showDay(view,date,id);
}
// 这一步记下的位置也在这个标签页里存一份（diary-place.mjs）：刷新、被系统收走重开以后，返回还回原来的月份和位置。
const placeScope = () => state.me?.recordingScope || '';
function keepPlace(view, live = false) {
  const trail = view.trail;
  if (!trail || globalThis.history?.state?.diaryStep !== trail.step) return;
  // 还停在列表上（没点进某一天）：滚到哪、翻了几页按眼前的记。
  if (live && view.mode !== 'day') Object.assign(trail,{mode:view.mode, scroll:window.scrollY, limit:view.limit, query:view.query,
    row:view.restore?.y === window.scrollY ? view.restore.row : listPosition(view)});
  djPlaceKeep(placeScope(),{...trail, month:view.month, jump:view.jump});
}
/** 退出登录时一起忘掉。 */
export const forgetDiaryPlace = djPlaceForget;
// 换了月份、筛选（年月滚轮、日历、「回到今天」「全部」）：在历史里现在这一条上做个记号，刷新以后还是这个月。
// 只改现在这一条，不叠新的；从底栏、侧栏进日记时那一条是新写的，没有记号，照旧是今天。
function markList(view) {
  if (typeof history === 'undefined' || !history.replaceState || view.mode !== 'list') return;
  const route = history.state || {};
  if (route.detail) return; // 还站在「某一天」那一条上（重新摆过页面）：留给 openDiaryDay 接着用
  const step = route.diaryStep || ++diaryStep;
  if (!route.diaryStep) history.replaceState({...route, diaryStep:step, detail:false},'');
  // 这一条后面要是还连着刚才点开的那一天（浏览器「前进」能到），日期照旧记着。
  const {date = '', id = ''} = view.trail?.step === step ? view.trail : {};
  view.trail = {step, mode:'list', scroll:0, limit:view.keepLimit ? view.limit : PAGE, query:'', date, id};
  keepPlace(view);
}
export function restoreDiaryStep() {
  const view = current, trail = view?.trail;
  // 页面要重新摆的（从碎碎念、设置回到日记，或者这一步不是这次打开里记的）：交给 mountDiary 按记下的位置摆。
  if (!trail || history.state?.diaryStep !== trail.step || !active(view)) return false;
  if (history.state.detail) {
    if (view.calendar || view.scores) closePicker(view,true);
    void showDay(view,trail.date,trail.id);
  } else backToList(view,trail);
  return true;
}
// 回到点开某一天之前的列表：原来的月份、搜的字、翻了几页、滚到哪。
function backToList(view, trail) {
  Object.assign(view,{mode:trail.mode, query:trail.query, date:'', id:'', limit:trail.limit || PAGE, keepLimit:true,
    restore:trail.fromCalendar || trail.scroll == null ? null : {scroll:trail.scroll, row:trail.row}});
  if (trail.mode === 'search') view.field.value = trail.query;
  const done = paint(view);
  if (trail.fromCalendar && view.jump) { view.jumped = false; calendarAction(view); }
  return done;
}
// 重新摆日记页时，历史里现在这一步是不是日记自己记过的。同一次打开里的（内存里那份）优先；
// 没有就看这个标签页存的（刷新、被系统收走重开）。都对不上返回 null：正常进日记，照旧是今天。
function keptPlace(previous) {
  const route = globalThis.history?.state, step = route?.diaryStep;
  if (!step) return null;
  const trail = previous?.trail;
  if (trail?.step === step && previous.epoch === runtime.sessionEpoch)
    return {...trail, month:previous.month, jump:previous.jump || '', detail:Boolean(route.detail)};
  const saved = djPlaceTake(placeScope(),step,Date.now(),{opened:globalThis.performance?.timeOrigin || 0, reopened:djPlaceReopened()});
  return saved ? {...saved, detail:Boolean(route.detail)} : null;
}
export function diaryBack() {
  const view = current;
  if (!view || !active(view)) return false;
  if (!$('.dj-sheet',view.root).hidden) closePicker(view);
  else if (view.root.dataset.mode === 'search') $('[data-dj="cancel"]',view.root)?.click();
  else if (view.mode !== 'day') return false;
  else if (view.trail && history.state?.diaryStep === view.trail.step && history.state.detail) history.back();
  else void showList(view,null,{restore:true});
  return true;
}
function showDay(view, date, id='', options) {
  const today = dailyNotesToday();
  if (today !== view.today) view.todayData = null;
  leaveList(view);
  Object.assign(view,{date, id, mode:'day', today});
  return paint(view,options);
}
function showList(view, month, {restore = false, mark = Boolean(month)} = {}) {
  const today = dailyNotesToday();
  if (today !== view.today) { view.todayData = null; view.today = today; }
  if (month) {
    view.month = month;
    view.jump = '';
    if (month === 'recent' && !restore) view.recentDays = RECENT_DAYS;
  }
  view.restore = restore && view.listScroll != null ? {scroll:view.listScroll} : null;
  view.keepLimit = restore;
  Object.assign(view,{mode:'list', date:'', id:''});
  if (mark) markList(view);
  return paint(view);
}
function searchDiary(view) {
  view.query = view.field.value.trim();
  if (!view.query) { if (view.mode === 'search') void showList(view,null,{restore:true}); return; }
  leaveList(view);
  view.mode = 'search';
  void paint(view);
}
// 草稿要认得是谁的。按手机里存的先画出来时身份还没核实，核实完再认领一次。
function claimView(view) {
  view.owner = draftOwner();
  if (!view.owner || view.claimed) return;
  view.claimed = true;
  const dismiss = () => { if (view.reader?.isConnected) closeModal(); };
  const unsubscribe = getOfflineRuntime()?.subscribe(() => { if (!sameOwner(view)) dismiss(); });
  view.signal.addEventListener('abort',() => { unsubscribe?.(); dismiss(); },{once:true});
}
export function diarySessionReady() {
  if (!current || !active(current) || current.signal.aborted) return;
  claimView(current);
  // 换了人，分数和小标题要按新身份重读。
  if (current.mode !== 'search') void readMetaPart(current,current.request?.signal);
  readHeartPart(current,current.request?.signal);
  readLinePart(current,current.request?.signal);
  drawView(current);
}
function watchPress(view) {
  const release = () => {
    if (!view.pressed) return;
    // 等这一下点击先落到原来的按钮上，再补画。
    setTimeout(() => {
      view.pressed = false;
      if (view.late && active(view)) drawView(view);
      if (view.calendar?.refresh && active(view)) renderCalendar(view);
    },60);
  };
  view.root.addEventListener('pointerdown',() => { view.pressed = true; },{passive:true});
  for (const type of ['pointerup','pointercancel']) window.addEventListener(type,release,{passive:true,signal:view.signal});
}
/** 按住打分滑块的那一下（2026-12-17）：只认第一根手指或鼠标左键，松手、取消都按同一个 pointerId 配对，
 *  别的手指按下、抬起、取消都不算。end 配上了就交回按住的那个滑块，配不上交回 null。 */
export function slideHold() {
  let range = null, pointer = null;
  return {
    get range() { return range; },
    down(event, target) {
      if (!target || event.isPrimary === false || event.button > 0) return;
      range = target;
      pointer = event.pointerId;
    },
    end(event) {
      if (!range || event.pointerId !== pointer) return null;
      const held = range;
      range = pointer = null;
      return held;
    },
  };
}
// 打分滑块（2026-12-17 改回拖动条，照碎碎念以前的做法）：拖的时候只改旁边的分数，不存、不重画；
// 松手后保留滑块，点别处或按 Esc 再收起。
function watchSlide(view) {
  const {root, signal} = view, hold = view.slide = slideHold();
  function dismiss() {
    if (!view.scoring || !active(view) || hold.range) return;
    view.scoring = null;
    redraw(view);
    if (view.rollLater) rollover(view);
  }
  document.addEventListener('click',event => {
    if (!event.target.closest?.('.dj-slide,[data-dj="score"]')) dismiss();
  },{signal});
  root.addEventListener('keydown',event => {
    if (event.key === 'Escape' && event.target.matches('.dj-range')) {
      dismiss();
      view.results.querySelector('[data-dj="score"]')?.focus();
    }
  });
  root.addEventListener('pointerdown',event => hold.down(event,event.target.closest?.('.dj-range')),{passive:true});
  window.addEventListener('pointerup',event => {
    const range = hold.end(event);
    if (range?.isConnected && active(view)) slideScore(view,range,'done');
  },{passive:true,signal});
  window.addEventListener('pointercancel',event => {
    if (!hold.end(event)) return;
    // 手指滑去翻页了：不存，显示回已经存好的分。
    view.html = null;
    if (active(view)) redraw(view);
  },{passive:true,signal});
  root.addEventListener('input',event => { if (event.target.matches?.('.dj-range')) slideScore(view,event.target,''); });
  root.addEventListener('change',event => {
    if (event.target.matches?.('.dj-range') && hold.range !== event.target) slideScore(view,event.target,'save');
  });
}
function slideScore(view, range, step) {
  const date = range.dataset.date, value = Number(range.value);
  if (!date || !Number.isInteger(value) || value < 1 || value > 10) return;
  if (!step) {
    // 只换字，不重画：手指底下的滑块不能被换掉。
    range.parentElement?.classList.remove('is-unscored');
    range.setAttribute('aria-valuetext',value + ' 分');
    const pts = range.closest('.dj-metabox')?.querySelector('.dj-meta > .dj-pts');
    if (pts) { pts.classList.remove('is-empty'); pts.innerHTML = `<b>${value}</b>分`; }
    return;
  }
  if (step === 'done') view.pressed = false;
  const focused = document.activeElement === range;
  void saveScore(date,value);
  if (focused) view.results.querySelector(`.dj-range[data-date="${date}"]`)?.focus();
}
// 小标题：点一下变成输入框，回车或点别处就存，Esc 不改。
function finishTitle(view, save) {
  const input = $('.dj-title-in', view.results), date = view.titling;
  if (!date) return;
  view.titling = null;
  // 没改动就不提交，免得把归档里的篇名当成新起的小标题写上去。
  const draft = view.titleDraft;
  if (!save || input?.value.trim() === view.titleFrom) draft?.store.acknowledge(draft.id);
  if (save && input && sameOwner(view) && input.value.trim() !== view.titleFrom) {
    const problem = titleProblem(input.value);
    if (problem) toast(problem + '，没保存',true);
    else {
      const sent = saveTitle(date, input.value);
      if (sent && draft) void sent.then(() => {
        if (sameOwner(view) && knownTitle(date) === input.value.trim()) draft.store.acknowledge(draft.id);
      });
    }
  }
  redraw(view);
  if (view.rollLater) rollover(view);
}
function watchDiaryKeys(view) {
  const {root} = view;
  root.addEventListener('focusin',event => {
    if (view.calendar && event.target.closest('.dj-calendar')) view.calendar.focus = event.target.dataset.value;
  });
  root.addEventListener('keydown',event => {
    if (!view.calendar && !view.scores) revisitKey(event);
    if (event.key === 'Tab' && (view.calendar || view.scores)) {
      const buttons = [...root.querySelectorAll('.dj-sheet :is(button:enabled,select:enabled,summary):not([inert] *)')]
        .filter(el => el.getClientRects().length);
      if (event.target === (event.shiftKey ? buttons[0] : buttons[buttons.length-1])) {
        event.preventDefault();
        buttons[event.shiftKey ? buttons.length-1 : 0].focus();
      }
    } else if (event.target.matches('.dj-title-in')) {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); finishTitle(view,true); }
      else if (event.key === 'Escape') finishTitle(view,false);
    } else if (event.key === 'Escape' && !$('.dj-sheet', root).hidden) closePicker(view);
  });
}
export function mountDiary(signal) {
  const previous = current, lines = current && sameOwner(current) ? current.lines : new Map();
  current?.player?.dispose();
  current?.request?.abort();
  const root = $('#diary'), today = dailyNotesToday();
  const view = {root, signal, field:$('.dj-tools input',root), results:$('.dj-results',root), today, month:'recent', recentDays:RECENT_DAYS, mode:'list',
    epoch:runtime.sessionEpoch, order:savedOrder(diaryOrderKey), opened:new Set(), folded:new Set(),
    heartDates:[], lines};
  view.monthly = monthlyBook(signal,() => canReadHeart(view) && view.owner);
  current = view;
  claimView(view);
  watchPress(view);
  watchSlide(view);
  const stopMeta = onMetaChange(date => {
    if (!active(view)) return;
    if (view.scoring === date && !view.hold && !view.pressed && view.results.querySelector('.dj-range')) paintParts(view);
    else redraw(view);
  });
  const stopWeekly = onWeeklyChange(() => {
    if (!active(view)) return;
    redraw(view);
    if (view.calendar) renderCalendar(view);
  });
  signal.addEventListener('abort', () => {
    stopMeta();
    stopWeekly();
    clearTimeout(view.monthRead?.timer);
    stopCalendar(view.calendar);
    closeScoreStats(view);
    view.heartDay = null;
    for (const [date,line] of view.lines) if (!line.busy) view.lines.delete(date);
    view.heartDates = [];
    // 开着年月滚轮就离开：别把整个网站的滚动锁住，也别再取那一年的正文。
    document.body.classList.remove('dj-picking');
    view.warm = null;
    view.request?.abort(); // 整年预取这些读取一起停掉；保存不走这个信号，照样存完
  }, {once:true});
  watchMidnight(view);
  watchShown(() => current && active(current) && current.mode !== 'search' ? [current.mode === 'day' ? current.date : current.today] : []);
  view.field.addEventListener('input',event => { if (!event.isComposing) searchDiary(view); });
  view.field.addEventListener('compositionend',() => searchDiary(view));
  root.addEventListener('click',event => {
    const target = event.target.closest('[data-dj]');
    view.pressed = false;
    if (target && active(view)) void diaryAction(view,target,event).catch(error => toast(error.message,true));
  });
  watchDiaryKeys(view);
  root.addEventListener('input',event => {
    if (!event.target.matches('.dj-title-in') || !view.titleDraft || !sameOwner(view)) return;
    const draft = view.titleDraft;
    draft.id = crypto.randomUUID();
    draft.store.write({id:draft.id,value:event.target.value,version:null});
  });
  root.addEventListener('focusout',event => {
    if (event.target.matches('.dj-title-in') && view.titling) finishTitle(view,true);
  });
  root.addEventListener('toggle',({target}) => {
    const id = target.dataset?.orig;
    if (id) view.opened[target.open ? 'add' : 'delete'](id);
    const name = target.dataset?.block;
    if (name && target.isConnected) view.folded[target.open ? 'delete' : 'add'](name);
  },{capture:true, signal});
  // 离开这一页、刷新、切到后台之前，把列表眼前的位置记一下（系统收走页面以后靠它回来）。
  const remember = () => { if (active(view)) keepPlace(view,true); };
  window.addEventListener('pagehide',remember,{signal});
  document.addEventListener('visibilitychange',() => { if (document.visibilityState === 'hidden') remember(); },{signal});
  const {date, id = '', wait = false} = pendingDay || {}, wanted = pendingSearch;
  // 刚录完跳过来、从全局搜索点过来的，各走各的；其余看历史里这一步有没有记过位置。
  const place = pendingDay || wanted ? null : keptPlace(previous);
  pendingDay = null; pendingSearch = '';
  view.field.value = wanted;
  if (place) {
    const {detail, month, jump, ...trail} = place;
    Object.assign(view,{month, jump, jumped:false, trail});
    if (detail && (trail.date || trail.id)) void showDay(view,trail.date,trail.id);
    else void backToList(view,trail);
  } else if (wanted) searchDiary(view); else void (date ? showDay(view,date,id,{wait}) : showList(view));
  view.root.dispatchEvent(new CustomEvent('diary:mounted', {detail:{root:view.root, today:view.today, month:view.month, mode:view.mode, owner:view.owner}}));
  return view.shown;
}
/** 从全局搜索点过来：下一次打开日记页就按这几个字找。 */
export function searchDiaryNext(query) { pendingSearch = query; }
// 刚录完跳过来，要看的就是刚才那条：等网站的最新内容，不先摆手机里的旧的。
export async function openRecordedDiary(date) {
  if (!state.diaryPage) return;
  if (current && active(current)) return showDay(current,date,'',{wait:true});
  pendingDay = {date, wait:true};
  const {navigate} = await import('./controller.mjs');
  await navigate('diary');
}
function playing(view) {
  const audio = $('audio',view.root);
  return audio && !audio.paused;
}
export function refreshDiary() {
  if (!current || !active(current)) return true;
  if (playing(current)) return false;
  if (current.mode === 'search') {
    // 搜着东西时只核对目录：撤下的马上不见，其余不动。
    void checkBook({force:true}).then(async changed => {
      if (!changed || !active(current) || current.mode !== 'search') return;
      void paint(current);
    }).catch(() => {});
    return true;
  }
  if (rollover(current)) return true;
  return paint(current,{quiet:true});
}
async function reviewVoice(view,target,confirm) {
  const item = view.data.recordings[Number(target.dataset.index)];
  if (!item || view.reviewing) return;
  view.reviewing = true;
  const buttons = target.parentElement.querySelectorAll('button');
  buttons.forEach(node => { node.disabled = true; });
  const caption = target.textContent;
  target.textContent = confirm ? '正在确认…' : '正在转文字…';
  const date = view.date;
  try {
    const saved = await reviewDiaryVoice(item,confirm);
    const ok = saved.status === 'done';
    toast(ok ? (confirm ? '已确认' : '转好了') : recordingMessage(saved.status_label) || '暂时没转好，请稍后重试',!ok);
    if (active(view) && view.mode === 'day' && view.date === date) await paint(view,{wait:true});
  } finally {
    view.reviewing = false;
    buttons.forEach(node => { node.disabled = false; });
    target.textContent = caption;
  }
}

// ---- 选年月 ----
function wheelValue(wheel) {
  const items = [...wheel.querySelectorAll('.dj-wheel-item')];
  const index = Math.max(0, Math.min(items.length - 1, Math.round(wheel.scrollTop / ROW)));
  return items[index];
}
function markWheel(wheel) {
  const on = wheelValue(wheel);
  for (const item of wheel.querySelectorAll('.dj-wheel-item')) {
    item.classList.toggle('is-on', item === on);
    item.setAttribute('aria-selected', String(item === on));
  }
  if (wheel.dataset.wheel === 'year') wheel.parentElement.classList.toggle('is-undated', on?.dataset.value === '没日期');
}
function renderCalendar(view, transition) {
  const c = view.calendar, sheet = $('.dj-sheet',view.root);
  // 补到的分数和小结等动画、点击结束再画，避免换掉正按住的日期。
  if (c.stopMotion || view.pressed) { c.refresh = true; return; }
  c.refresh = false;
  c.book = currentBook();
  const month = c.month, {from,to} = calendarWeeks(month);
  readMonthPart(view,c,calendarMonths(month,c.year,view.today));
  const canRead = !c.year && state.me?.login && !state.me.offlineIdentity && from <= view.today;
  const summaries = canRead ? weeklyBetween(from,to) : [];
  const loaded = canRead && weekliesLoaded(from,to);
  const askWeeks = canRead && !loaded && c.failed !== month && c.asking !== month;
  const weekStatus = !canRead ? '未读取' : loaded ? '暂无' : c.failed === month ? '未读到' : '读取中';
  const top = transition ? 0 : $('.dj-calendar',sheet)?.scrollTop || 0;
  const modal = $('.dj-summary-reader'), previous = modal ? runtime.lastFocus : document.activeElement;
  const old = sheet.contains(previous) && previous.dataset;
  sheet.innerHTML = calendarGrid(c.book?.rows,month,c.year,view.today,view.jump,
    {summaries,monthlies:view.monthly.rows,monthFailed:c.monthRead?.failed,weekStatus,canOpenYear:canReadHeart(view),
      heartDates:heartDates(view),canOpenEmpty:canReadHeart(view),scoreFor:knownScore,titleFor:knownTitle});
  clearTimeout(c.timer);
  if (!c.year && (c.scored !== month || askWeeks)) c.timer = setTimeout(() => {
    const visible = () => active(view) && view.calendar === c && !c.year && c.month === month;
    const refresh = () => {
      if (!visible()) return;
      renderCalendar(view);
    };
    if (!visible()) return;
    if (askWeeks) {
      c.asking = month;
      void readWeeklies(from,to).then(() => {
        if (c.asking === month) c.asking = '';
        if (!visible()) return;
        c.failed = weekliesLoaded(from,to) ? '' : month;
        refresh();
      });
    }
    if (c.scored !== month) {
      c.scored = month;
      void readMonthScores(month,view.today,view.signal).then(refresh,()=>{});
    }
  },180);
  sheet.hidden = false;
  document.body.classList.add('dj-picking');
  const buttons = [...sheet.querySelectorAll('button')];
  $('.dj-calendar',sheet).scrollTop = top;
  const marked = !transition && old && buttons.find(b => ['week','month','year'].some(key => old[key] && b.dataset[key] === old[key]));
  const focus = marked || c.focus && (buttons.find(b => b.dataset.value === c.focus && b.closest('.dj-days')) ||
    buttons.find(b => b.dataset.value === c.focus)) || buttons[0];
  if (modal) {
    if (old) runtime.lastFocus = focus;
    return;
  }
  focus.focus({preventScroll:true});
  if (focus.closest('.dj-days')) focus.scrollIntoView({block:'nearest'});
  c.stopMotion = transition?.(() => {
    c.stopMotion = null;
    if (c.refresh && active(view) && view.calendar === c) renderCalendar(view);
  });
}
function scoresAction(view,value) {
  if (!value || value === 'stats') {
    if (view.scores) return;
    const month = view.calendar?.month;
    stopCalendar(view.calendar);
    view.calendar = null;
    return openScoreStats(view,month);
  }
  if (value === 'close') return closePicker(view);
  if (value?.startsWith('open:')) {
    const date = value.slice(5);
    closePicker(view,true);
    view.month = date.slice(0,7);
    view.jump = date;
    view.jumped = false;
    return openDiaryDay(view,date,'',true);
  }
  return scoreStatsAction(view,value);
}
function calendarAction(view,value) {
  if (view.scores && (value === 'year' || value === 'month')) {
    view.calendar = {month:view.scores.month,year:value === 'year',focus:value};
    closeScoreStats(view,true);
    return renderCalendar(view);
  }
  if (!value) {
    view.calendar = {month:/^\d{4}-\d{2}$/.test(view.month) ? view.month : view.today.slice(0,7), year:false, focus:view.jump};
  } else if (!view.calendar) return;
  const c = view.calendar, prior = c.year;
  c.stopMotion?.();
  c.stopMotion = null;
  if (value) c.focus = value;
  c.failed = '';
  if (value === 'year' || value === 'months' || value === 'month') c.year = value !== 'month';
  else if (value === 'decade') c.year = 'decade';
  else if (c.year === 'decade' && /^\d{4}$/.test(value)) {
    c.month = value + c.month.slice(4);
    c.year = true;
  } else if (value === 'prev' || value === 'next') {
    const d = new Date(c.month+'-01T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() + (value === 'prev' ? -1 : 1)*(c.year === 'decade' ? 120 : c.year ? 12 : 1));
    if (d.getUTCFullYear() >= 1000 && d.getUTCFullYear() <= 9999) c.month = d.toISOString().slice(0,7);
  } else if (value && validDailyNotesDate(value)) {
    closePicker(view);
    view.month = value.slice(0,7);
    view.jump = value;
    view.jumped = false;
    return openDiaryDay(view,value,'',true);
  } else if (value && Number(value) >= 1 && Number(value) <= 12) {
    c.month = c.month.slice(0,5) + value.padStart(2,'0');
    c.year = false;
  }
  // 标题进入全年后焦点落在选中的月，选完月回到标题。翻十年不做月历缩放。
  if (value === 'months' || /^\d{4}$/.test(value)) c.focus = String(Number(c.month.slice(5)));
  else if (value === 'decade') c.focus = c.month.slice(0,4);
  else if (Number(value) >= 1 && Number(value) <= 12) c.focus = 'months';
  const zoom = prior !== c.year && prior !== 'decade' && c.year !== 'decade';
  renderCalendar(view,zoom ? calendarTransition($('.dj-sheet',view.root),c.month,c.year) : null);
}
function openPicker(view) {
  const sheet = $('.dj-sheet', view.root), last = Number(view.today.slice(0,4));
  const years = Array.from({length:last - FIRST_YEAR + 1}, (_,i) => String(last - i));
  const month = /^\d{4}-\d{2}$/.test(view.month) ? view.month : view.today.slice(0,7);
  const year = view.month === 'none' ? '没日期' : month.slice(0,4);
  sheet.innerHTML = pickerSheet({years, year, month:month.slice(5), hasUndated:undatedRows().length > 0});
  sheet.hidden = false;
  document.body.classList.add('dj-picking');
  for (const wheel of sheet.querySelectorAll('.dj-wheel')) {
    const on = wheel.querySelector('.is-on');
    const items = [...wheel.querySelectorAll('.dj-wheel-item')];
    wheel.scrollTop = Math.max(0, items.indexOf(on)) * ROW;
    markWheel(wheel);
    let timer;
    const settle = () => { if (!wheel.isConnected) return; markWheel(wheel); void warmPicked(view); };
    wheel.addEventListener('scroll', () => { clearTimeout(timer); timer = setTimeout(settle, 60); }, {passive:true});
    wheel.addEventListener('click', event => {
      const item = event.target.closest('.dj-wheel-item');
      if (item) wheel.scrollTo({top:items.indexOf(item) * ROW, behavior:'smooth'});
    });
    wheel.addEventListener('keydown', event => {
      const step = {ArrowDown:1, ArrowUp:-1}[event.key];
      if (!step) return;
      event.preventDefault();
      wheel.scrollTo({top:(items.indexOf(wheelValue(wheel)) + step) * ROW, behavior:'smooth'});
    });
  }
  $('.dj-ok', sheet).focus({preventScroll:true});
}
function stopCalendar(calendar) {
  clearTimeout(calendar?.monthRead?.timer);
  clearTimeout(calendar?.timer);
  calendar?.stopMotion?.();
}
function closePicker(view,forward=false) {
  if (!forward && (view.calendar || view.scores) && view.trail?.fromCalendar) {
    view.trail.fromCalendar = false;
    keepPlace(view);
  }
  const sheet = $('.dj-sheet', view.root);
  sheet.hidden = true;
  sheet.innerHTML = '';
  document.body.classList.remove('dj-picking');
  const trigger = view.scores || view.calendar ? 'calendar' : 'pick';
  stopCalendar(view.calendar);
  view.calendar = null;
  closeScoreStats(view);
  $(`[data-dj="${trigger}"]`, view.root)?.focus({preventScroll:true});
  if (!forward) markPickedDay(view);
}
// 滚轮一停只预读选中的月，点「确认」时多半已经在手机里了。每篇只取一次。
async function warmPicked(view) {
  const month = pickedMonth(view);
  if (!/^\d{4}-\d{2}$/.test(month) || view.warm === month) return;
  view.warm = month;
  try {
    await loadTexts(rowsOfMonth(month));
  } catch { /* 没取到就等点开时再取。 */ }
}
function pickedMonth(view) {
  const sheet = $('.dj-sheet', view.root);
  const year = wheelValue($('[data-wheel="year"]', sheet))?.dataset.value, month = wheelValue($('[data-wheel="month"]', sheet))?.dataset.value;
  return year === '没日期' ? 'none' : year + '-' + month;
}

// ---- 「⋯」：来源、标签、改字、原文，平时不占正文的地方 ----
function menu(view, title, rows) {
  openModal(title, `<div class="dj-menu">${rows.map(row => row.href ?
    `<a class="dj-menu-item" href="${e(row.href)}" target="_blank" rel="noopener noreferrer">${row.icon ? icon(row.icon,18) : ''}${e(row.label)}</a>` :
    row.note ? `<p class="dj-menu-note">${e(row.note)}</p>` :
    `<button class="dj-menu-item" type="button" ${row.attrs || ''}>${row.icon ? icon(row.icon,18) : ''}${e(row.label)}</button>`).join('')}</div>`);
  const items = [...document.querySelectorAll('#overlay .dj-menu button.dj-menu-item')];
  rows.filter(row => !row.href && !row.note).forEach((row, i) => {
    items[i].addEventListener('click', () => {
      if (!row.keep) closeModal();
      if (active(view)) void Promise.resolve(row.run?.()).catch(error => toast(error.message,true));
    });
  });
}
const driveHref = id => 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view';
function segmentMenu(view, key) {
  const segments = (view.data.parts || []).flatMap(part => part.segments), segment = segments[key];
  if (!segment) return;
  const rows = (segment.meta || []).map(note => ({note}));
  if (segment.edit === 'transcript') {
    const voice = view.data.recordings[segment.voice];
    rows.push({label:'改字', icon:'edit', run:() => editVoice(view, voice)});
  } else if (segment.edit === 'type') rows.push({label:'改字', icon:'edit', run:() => editVoice(view, null)});
  const item = view.data.recordings?.[segment.voice ?? segment.recordingIndex];
  if (item?.mode === 'diary' && item.started_at && !item.id.startsWith('archive:')) {
    rows.push({label:'改归属日期', run:() => moveVoice(item,date => {
      if (active(view)) { view.todayData = null; void showDay(view,date); }
    }, segment.voice === undefined)});
  }
  menu(view, segment.time || '这一段', rows);
}
// 从「⋯」里重写：那一块收起着就先打开，再回到最上面。不然点了像没反应，会再点一次、再花一次钱。
function rewriteLine(view,date) {
  if (view.mode !== 'day' || view.date !== date) { toast('这一页已经换到别的日子，请重新打开菜单'); return; }
  view.folded.delete('line');
  const job = writeLine(view), box = $('[data-block="line"]',view.results);
  if (!view.lines.get(date)?.busy) { toast('现在还不能重写，请稍后再试'); return; }
  if (box) box.open = true;
  window.scrollTo({top:0,behavior:'instant'});
  return job;
}
function dayMenu(view) {
  const {date} = view, rows = [];
  const entries = view.data.entries || [];
  if (date === dailyNotesToday() && sameOwner(view))
    rows.push({label:'写今天的日记',icon:'edit',run:() => editVoice(view,null)});
  for (const entry of entries)
    rows.push({label:entries.length > 1 ? '原文 · ' + (diaryHeading(entry.title) || '无标题') : '原文', icon:'cloud', href:driveHref(entry.id)});
  if (view.data.hasDraft) rows.push({label:'查看本机草稿', icon:'edit', run:() => viewDraft(view)});
  if (date) rows.push({label:(date === view.today ? '今天' : '这天') + '的碎碎念', icon:'list', attrs:`data-nav="notes" data-notes-date="${e(date)}"`, keep:false});
  const again = dayLineRow(view.data.line);
  if (again) rows.push(again.note ? again : {...again, run:() => rewriteLine(view,date)});
  menu(view, date || '没日期', rows);
}
async function editVoice(view, voice) {
  if (!await latestDay(view)) return;
  if (!sameOwner(view)) return;
  if (!voice && view.date === dailyNotesToday()) return editField(view,'type');
  if (!voice) return;
  const fresh = view.extra.recordings.find(item => item.id === voice.id);
  if (!fresh) { toast('这条录音已经更新，请重新打开这天',true); return; }
  editField(view,'transcript',fresh);
}

// 说日记是新录一条，不改旧的，马上开录。
// 要动手改的，先等这次读到网站最新的再打开，免得在旧版本上改。没连上就用手机里存的，保存时网站会按版本核对。
const readOnlyActions = ['revisit','recall','today','calendar','scores','day','back','play','more','retry','order','pick','unpick',
  'pickok','allmonths','find','cancel','seg','daymenu','weekly','monthly','yearly'];
async function latestDay(view) {
  const {date} = view;
  const hint = setTimeout(() => toast(runtime.booting ? '正在连接网站，连上就打开' : '正在读最新的内容，马上打开'),400);
  try {
    await runtime.booting;
    if (active(view) && !view.fresh) await view.extraJob?.catch(() => {});
  } finally { clearTimeout(hint); }
  return active(view) && view.mode === 'day' && view.date === date && Boolean(view.extra);
}
function moreListAction(view) {
  if (view.mode === 'list' && view.month === 'recent') {
    const olderDates = [...allDated().map(row => row.date), ...voiceDayList(), ...heartDates(view)];
    view.recentDays = expandRecentDays(view.recentDays, view.today, olderDates);
  } else view.limit += PAGE;
  drawView(view);
  if (view.mode === 'list') return paint(view,{quiet:true,append:true});
}
function openPeriodSummary(view, {dj,year,month,week}) {
  if (dj === 'yearly') {
    const calendar = view.calendar;
    if (canReadHeart(view) && calendar?.year === true && calendar.month.slice(0,4) === year && year <= view.today.slice(0,4)) {
      return openYearly(year,view.signal);
    }
    return;
  }
  if (dj === 'monthly') {
    const known = canReadHeart(view) && view.monthly.rows.get(month);
    return known ? openMonthly(known) : undefined;
  }
  const known = weeklyBetween(week,week)[0];
  return known ? openWeekly(known.week,known) : undefined;
}
async function diaryAction(view,target,event) {
  const {dj, date, id, value} = target.dataset;
  if (runtime.booting && !readOnlyActions.includes(dj)) await runtime.booting;
  if (!active(view)) return;
  if (dj === 'revisit' || dj === 'recall') return recallAction(view,target);
  // 过了零点再点「今天」那行：打开的是新的今天。
  if (dj === 'day') return openDiaryDay(view,date === view.today && rolled(view) ? dailyNotesToday() : date,id);
  if (dj === 'back') return diaryBack();
  if (dj === 'play') return playDiary(view,target,event);
  if (dj === 'confirm' || dj === 'transcribe') return reviewVoice(view,target,dj === 'confirm');
  if (dj === 'weekly' || dj === 'monthly' || dj === 'yearly') return openPeriodSummary(view,target.dataset);
  if (dj === 'today') return showList(view,'recent');
  if (dj === 'calendar') return calendarAction(view,value);
  if (dj === 'scores') return scoresAction(view,value);
  if (dj === 'pick' || dj === 'unpick') return dj === 'pick' ? openPicker(view) : closePicker(view);
  if (dj === 'pickok' || dj === 'allmonths' || dj === 'recentmonths') {
    const month = dj === 'recentmonths' ? 'recent' : dj === 'allmonths' ? 'all' : pickedMonth(view);
    closePicker(view);
    return showList(view,month);
  }
  if (dj === 'find') {
    leaveList(view);
    $('.dj-tools', view.root).hidden = false;
    view.root.dataset.mode = 'search';
    view.field.focus();
    return;
  }
  if (dj === 'cancel') {
    view.field.value = '';
    $('.dj-tools', view.root).hidden = true;
    if (view.mode === 'search') return showList(view,null,{restore:true});
    view.root.dataset.mode = view.mode;
    return;
  }
  if (dj === 'withdraw-body') {
    if (!sameOwner(view) || date !== view.date || !confirm('撤回这一天的助理副本？原提交保留，Drive 原件不会改动。')) return;
    try {
      await apiNetwork('/assistant/withdraw-body',{method:'POST',body:{date,save_id:id},headers:{'X-Diary-Owner':state.me.recordingScope}});
      await checkBook({force:true});
      if (active(view)) location.reload();
    } catch (error) {toast(error.message);}
    return;
  }
  if (dj === 'seg') return segmentMenu(view, Number(target.dataset.seg));
  if (dj === 'daymenu') return dayMenu(view);
  if (dj === 'line-write') return writeLine(view);
  if (dj === 'heart-retry') return readHeartPart(view,view.request?.signal);
  if (['title','score'].includes(dj)) return metaAction(view, dj, date);
  if (dj === 'more' || dj === 'order') view.restore = null;
  if (dj === 'more' && (view.mode === 'list' || !view.found)) return moreListAction(view);
  if (dj === 'more') {
    target.disabled = true;
    await paint(view,{append:true});
    target.disabled = false;
    return;
  }
  if (dj === 'retry') return paint(view);
  if (dj === 'order') {
    // 照眼前实际的顺序换；翻页才拿全的这一轮也跟着换。
    view.order = saveOrder(diaryOrderKey,(view.mode === 'search' ? view.data?.order || view.order : view.order) === 'asc' ? 'desc' : 'asc');
    if (view.mode === 'search' && view.found) view.found.order = view.order;
    if (view.mode === 'list' && view.month === 'all') return paint(view,{quiet:true}).then(() => {});
    drawView(view);
    $('[data-dj="order"]',view.root)?.focus();
    return;
  }
}
// 打分、起标题。
function metaAction(view, dj, date) {
  // 点「今天」起标题、打开打分滑块时再核对一次日期：过了零点就先换到新的一天。
  // 零点前已经打开的滑块，松手存的分仍算原来那天；新点标题、新打开滑块都要重新核对。
  if ((dj === 'title' || dj === 'score' && view.scoring !== date) && date === view.today && rolled(view)) {
    toast('已经是新的一天了，换到今天');
    view.scoring = null;
    rollover(view);
    return;
  }
  if (dj === 'title') {
    view.scoring = null;
    view.titling = date;
    view.titleFrom = (view.mode === 'day' ? dayMeta(date, view.data?.entries) : dayMeta(date, rowsOfDay(date).map(withText))).title || '';
    redraw(view);
    const input = $('.dj-title-in', view.results);
    view.titleDraft = null;
    if (input && sameOwner(view)) {
      const store = diaryDraft(view.owner,'/diary-titles/' + date), saved = store.load();
      view.titleDraft = {store,id:saved?.id};
      if (saved && saved.value !== view.titleFrom) {
        input.value = saved.value;
        toast('已带回本机未提交的小标题，按回车保存，按 Esc 放弃');
      }
      input.focus(); input.select();
    }
    return;
  }
  if (dj === 'score') {
    view.scoring = view.scoring === date ? null : date;
    redraw(view);
    if (!view.scoring && view.rollLater) rollover(view);
    return;
  }
}
function editField(view,kind,voice) {
  const {date,extra:data} = view;
  const [label,path,field,record] = {
    type:['改字',inputPath(date),'text',data.input],
    transcript:['改字','/recordings/' + voice?.id + '/transcript','transcript',voice]
  }[kind];
  const value = record?.[field] ?? '';
  openModal(label,diaryEditorBody(`<textarea class="input" rows="9" aria-label="${label}"></textarea>`,field,date));
  const root = $('.dj-editor');
  $('textarea',root).value = value;
  const owner = sameOwner(view) ? view.owner : null;
  wireDiaryEditor({root,field,path,record,request:api,owner,onFailed:message => toast(message,true),onSaved:(message,saved) => {
    if (!sameOwner(view)) return;
    if (root.isConnected) closeModal();
    toast(message);
    // 手机里存的那份也跟着改。关框后才收到回执时先显示已核对的正文，避免慢网下重新打开还是旧字。
    if (kind === 'type') void keepSaved(date,saved);
    if (!active(view) || view.mode !== 'day' || view.date !== date) return;
    if (view.extra) {
      const row = voice ? view.extra.recordings.find(item => item.id === voice.id) : view.extra.input;
      if (!(row?.version > saved.version)) {
        if (voice) Object.assign(row || {},saved);
        else view.extra.input = {...row,...saved};
      }
      drawView(view);
    }
    return refreshDiary();
  }});
}
async function keepSaved(date,saved) {
  const era = bookEra(), copy = await localCopies.get(todayKey());
  if (era === bookEra() && copy?.date === date) await localCopies.put(todayKey(),{...copy, input:{...copy.input,...saved}});
}

function resetRow(row) {
  row.classList.remove('is-on'); $('i',row).innerHTML = icon('play',14);
  row.setAttribute('aria-label','播放 ' + $('b',row).textContent);
  $('small',row).hidden = false; $('.rl-bar',row).hidden = true;
  $('em',row).textContent = $('em',row).dataset.length;
}
function playDiary(view,button,event) {
  const item = view.data.recordings[Number(button.dataset.index)]; const audio = $('audio',view.root);
  if (!audio || !canPlay(item)) { toast('暂无原声',true); return; }
  const list = item.segments, bar = $('.rl-bar',button);
  const seeking = bar.contains(event.target); const prior = $('.dj-play.is-on',view.root);
  if (seeking) {
    if (prior !== button || !item.duration_ms || item.unknownTiming || !bar.clientWidth) return;
    const ratio = (event.clientX-bar.getBoundingClientRect().left)/bar.clientWidth;
    view.player?.seek(ratio*item.duration_ms,audio.paused); return;
  }
  if (prior === button && view.player && !view.player.failed && !audio.error) {
    if (audio.paused) view.player.resume(); else audio.pause();
    return;
  }
  const from = prior === button && view.player?.failed && item.driveAudio ? view.player.failedAt || 0 : 0;
  view.player?.dispose(); audio.pause();
  if (prior && prior !== button) resetRow(prior);
  button.classList.add('is-on'); $('small',button).hidden = true;
  const time = $('em',button); time.dataset.length ??= time.textContent; bar.hidden = false;
  let index = -1, attempt = 0; const player = view.player = {seek};
  const present = () => view.player === player && audio.isConnected && state.page === 'diary' && $('audio',view.root) === audio;
  const duration = () => present() && !item.unknownTiming && !player.failed ? item.duration_ms : 0;
  const position = () => (list[index].start_ms || 0) + audio.currentTime*1000;
  function paintTime() {
    const ms = previewMs(bar) ?? position(), length = item.duration_ms;
    if (length) time.dataset.length = audioTime(length);
    bar.setAttribute('aria-disabled',String(!duration()));
    time.textContent = audioTime(ms) + (length && Number.isFinite(length) ? ' / ' + audioTime(length) : '');
    bar.style.setProperty('--w', (length ? Math.min(100,ms/length*100) : 0) + '%');
  }
  function paintState() {
    $('i',button).innerHTML = icon(audio.paused ? 'play' : 'pause',14);
    button.setAttribute('aria-label',(audio.paused ? '播放 ' : '暂停 ') + $('b',button).textContent);
  }
  function seek(ms,paused) {
    if (!duration()) return;
    const target = audioPosition(item,ms); play(target.index,target.offset,paused);
  }
  function play(next,offset,paused = false) {
    const switching = index !== next; index = next;
    const ticket = ++attempt; const valid = () => ticket === attempt && present() && !player.failed;
    function failure(error) {
      if (!valid() || error?.name === 'AbortError') return;
      player.failed = true; player.failedAt = position(); audio.pause(); paintState(); paintTime();
      toast('原声暂时无法播放，请稍后重试',true,true);
    }
    // play() 成功后，同一个文件后续的 Range 也可能失败。只处理当前播放尝试一次。
    audio.onerror = () => { if (audio.error) failure(); };
    player.resume = () => { void audio.play().catch(failure); };
    audio.ontimeupdate = () => { if (valid()) paintTime(); };
    audio.onplay = audio.onpause = () => { if (valid()) paintState(); };
    audio.onloadedmetadata = () => { if (!valid()) return; learnDuration(item,list[index],audio.duration); paintTime(); };
    audio.onended = () => {
      if (!valid()) return;
      learnDuration(item,list[index],audio.currentTime);
      if (index+1 < list.length) return play(index+1,0);
      player.dispose(); button.classList.remove('is-on');
      $('small',button).hidden = false; bar.hidden = true;
      time.textContent = item.duration_ms ? audioTime(item.duration_ms) : time.dataset.length; paintState();
      // 放的时候攒下没画的，放完补上。
      if (view.late || view.rollLater) setTimeout(() => { if (active(view) && view.late) drawView(view); if (view.rollLater) rollover(view); });
    };
    if (switching) {
      if (paused) audio.preload = 'metadata';
      audio.src = audioSource(item,list[index]);
    }
    audio.currentTime = offset;
    if (!paused && (switching || audio.paused)) player.resume();
    paintTime(); paintState();
  }
  const unbind = wireSeek(bar,{keys:button,duration,position,paused:() => audio.paused,paint:paintTime,seek});
  player.dispose = () => {
    view.player = null; unbind();
    audio.onerror = audio.onended = audio.ontimeupdate = audio.onloadedmetadata = null;
    audio.onplay = audio.onpause = null; if (!audio.paused) audio.pause();
  };
  if (item.driveAudio) announceSlow(audio,message => toast(message,false,true));
  const start = audioPosition(item,from); play(start.index,start.offset);
}
