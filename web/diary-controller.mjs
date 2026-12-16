import {api} from './core/api.mjs';
import {$, e, icon} from './core/dom.mjs';
import {dailyNotesToday,validDailyNotesDate} from './core/daily-notes-state.mjs';
import {runtime,state} from './core/state.mjs';
import {storage} from './core/storage.mjs';
import {beginModalRequests} from './core/requests.mjs';
import {getOfflineRuntime} from './offline/runtime.mjs';
import {openModal, closeModal} from './ui/modal.mjs';
import {toast} from './ui/toast.mjs';
import {recordingLibraryHooks} from './recording-hooks.mjs';
import {dayData, diaryList, inputPath, noteCount, recentCards, shiftDate, todayCopy, todayHit,reviewDiaryVoice} from './diary-data.mjs';
import {bookEra, checkBook, currentBook, loadTexts, monthCounts, openBook, openTexts, recentDiaries, rowsOfDay, rowsOfMonth, searchBook,
  rowsOfYear, undatedRows, withText} from './diary-book.mjs';
import {localCopies, localFirst} from './core/local-first.mjs';
import {announceSlow,audioPosition,audioSource,canPlay,learnDuration,recordingMessage} from './drive-recordings.mjs';
import {previewMs,wireSeek} from './audio-seek.mjs';
import {diaryDraft,diaryDraftOwner} from './diary-drafts.mjs';
import {diaryEditorBody,editableVoice,wireDiaryEditor,wireDraftReader} from './diary-editor.mjs';
import {diaryDay, diaryMonths, diarySearch, audioTime} from './pages/diary.mjs';
export {diaryShell} from './pages/diary.mjs';

let current, pendingDay;
const todayKey = 'diary/today', PAGE = 50, offlineText = '没连上网站，先看手机里存的', orderKey = 'haoduoyu.diary.order';
// 旧的在上时，有日期的倒过来，没日期的照旧放最后。
const ordered = (items,order) => order === 'asc' ? [...items.filter(item => item.date).reverse(), ...items.filter(item => !item.date)] : items;
function active(view) {
  return view === current && state.page === 'diary' && view.root.isConnected;
}
const draftOwner = () => diaryDraftOwner(state.me,getOfflineRuntime()?.state);
function sameOwner(view) {
  return view.owner && state.diaryPage && view.epoch === runtime.sessionEpoch && view.owner === draftOwner();
}
function pastDraft(view,date) {
  if (!active(view) || !sameOwner(view) || view.mode !== 'day' || view.date !== date ||
      !validDailyNotesDate(date) || date >= dailyNotesToday()) return;
  const row = diaryDraft(view.owner,inputPath(date)).load();
  if (row?.value.trim()) return row;
}
function viewDraft(view,target) {
  const date = view.date;
  const read = () => pastDraft(view,date);
  const row = read();
  if (!row) { target.remove(); return; }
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
function tools(view) {
  const search = view.mode === 'search', months = view.mode === 'months';
  const toggle = $('[data-dj="months"]', view.root);
  toggle.classList.toggle('is-on',months);
  toggle.setAttribute('aria-pressed',String(months));
  toggle.hidden = search;
  $('[data-dj="cancel"]', view.root).hidden = !search;
  if (!search) view.field.value = '';
}
// 这一页要用到正文的是哪几篇。
function shownRows(view) {
  if (view.mode === 'months') return view.year === '没日期' ? undatedRows().slice(0,view.limit) : rowsOfMonth(view.month);
  if (view.mode !== 'day') return [];
  if (!view.date) return undatedRows().filter(row => row.id === view.id);
  return [...rowsOfDay(view.date), ...(view.date === view.today ? recentDiaries(view.today) : [])];
}
// 手机里找到的一次显示 50 篇，多的点「查看更多」，篇数写全部找到的。
function localFound({local,limit,partial,order}) {
  const items = ordered(local?.items || [],order);
  return {items:items.slice(0,limit), total:items.length, next:items.length > limit ? limit : null, partial:local?.complete ? '' : partial};
}
// 用手上已有的东西拼出这一页：目录和正文来自手机里的日记本，录音、打字稿这些来自 view.extra。
function composeView(view) {
  const row = item => {
    const text = withText(item);
    return text.waiting && view.textFailed ? {...text, body:'', summary:'', waiting:false, missing:true} : text;
  };
  // 整个没连上时只说一句，不把每一样没读到的都列出来。
  const warnings = view.warnings.includes(offlineText) ? [offlineText] : [...new Set([...view.warnings, ...view.extra?.warnings || []])];
  if (view.mode === 'months') {
    const undated = view.year === '没日期', items = (undated ? shownRows(view) : ordered(shownRows(view),view.order)).map(row);
    return {year:view.year, items, warnings, ...(undated ? {} : {months:monthCounts(view.year)}),
      next:undated && undatedRows().length > items.length ? items.length : null};
  }
  if (view.mode === 'search') {
    const found = view.found || localFound(view);
    const hit = todayHit(view.todayData,view.today,view.query);
    const merged = hit && !found.items.some(item => item.date === hit.date) ? [hit,...found.items] : found.items;
    // 网站上的还没翻完时只有前几页，倒过来也不是最旧的，这时不放排序按钮。
    const sortable = !view.found || view.found.next == null, items = sortable ? ordered(merged,view.order) : merged;
    return {...found, items, sortable, warnings, ...(found.total == null ? {} : {total:found.total + items.length - found.items.length})};
  }
  const now = view.date === view.today, {recordings = [], voices = [], title = null, score = null, input = null} = view.extra || {};
  const data = {entries:(view.date ? rowsOfDay(view.date) : shownRows(view)).map(row), recordings, title, score, input, warnings,
    count:view.count, pending:Boolean(view.date) && (!view.extra || Boolean(view.extra.reading)),
    cards:now ? recentCards(recentDiaries(view.today).map(row),voices,view.today) : [], hasDraft:Boolean(pastDraft(view,view.date))};
  if (now) view.todayData = data;
  return data;
}
// 手指正按着、或者正在放录音时先不换，免得点空、断声。
function drawView(view) {
  if (!active(view) || view.hold) return false;
  if (view.pressed || playing(view)) { view.late = true; return false; }
  view.late = false;
  const data = composeView(view);
  const html = {day:diaryDay, months:diaryMonths, search:diarySearch}[view.mode](view,data);
  view.data = data;
  if (html !== view.html) {
    view.player?.dispose();
    view.results.innerHTML = view.html = html;
  }
  view.seen();
  if (view.id && data.entries?.length > 1 && !data.entries.some(item => item.waiting)) {
    const target = [...view.results.querySelectorAll('[data-entry]')].find(node => node.dataset.entry === view.id);
    if (target && target !== view.results.querySelector('[data-entry]')) target.scrollIntoView({block:'center'});
    view.id = '';
  }
  return true;
}
// 目录和正文：先用手机里的，再问网站目录变没变。
async function readBookPart(view,signal,force) {
  await openTexts(shownRows(view));
  const fill = async () => {
    const rows = shownRows(view);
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
// 这天的录音，今天还有打字稿、分数和小标题。今天这页先摆手机里存的那份。
async function readExtra(view,signal) {
  const {date,today} = view, now = date === today;
  // 连着翻好几天时，中间几天的录音和碎碎念条数不用去问。
  if (!now) await new Promise(resolve => { setTimeout(resolve,250); });
  if (signal.aborted) return;
  void readCount(view,signal);
  const recent = currentBook() ? recentDiaries(today).map(row => row.date) : [shiftDate(today.slice(0,8) + '01',-1)];
  const months = [...new Set(recent.map(day => day.slice(0,7)))];
  const copy = now && !view.extra ? localCopies.get(todayKey) : undefined;
  const kept = async () => {
    const saved = await copy;
    return view.extra || (saved?.date === date ? saved : undefined);
  };
  await localFirst({signal,
    read:async () => now && !view.extra && !view.hold ? await copy || (currentBook() ? {voices:[]} : undefined) : undefined,
    load:() => dayData({date, today, months, kept},signal),
    show(value,saved) {
      view.extra = saved ? {...value, warnings:[]} : value;
      // 昨天存下的那份里，只有「前几天各有几条录音」还能用。
      if (saved && value.date !== today) view.extra = {recordings:[], voices:value.voices, warnings:[], reading:true};
      else if (saved) view.count ??= value.count;
      view.fresh = !saved && !value.warnings.length;
      if (!saved) view.hold = false;
      drawView(view);
    }});
  keepToday(view);
}
async function readCount(view,signal) {
  try {
    const count = await noteCount(view.date,signal);
    if (signal.aborted) return;
    view.count = count;
    if (view.extra) drawView(view);
    keepToday(view);
  } catch { /* 条数读不到就不写数字。 */ }
}
function keepToday(view) {
  if (view.era === bookEra() && view.fresh && view.date === view.today) void localCopies.put(todayKey,todayCopy(view.date,view.extra,view.count));
}
async function readSearch(view,signal,append) {
  if (append) {
    const data = await diaryList({q:view.query, offset:view.found.next},signal);
    view.found = {...data, items:view.found.items.concat(data.items)};
    return;
  }
  view.local = await searchBook(view.query);
  view.partial = 'loading';
  if (signal.aborted) return;
  if (view.local) drawView(view);
  if (view.local?.complete) return;
  // 手机里的先给出来了，问网站的这次多等一会儿：网站要把每篇正文翻一遍，没打完字不必去问。
  await new Promise(resolve => { setTimeout(resolve,450); });
  if (signal.aborted) return;
  try { view.found = await diaryList({q:view.query},signal); }
  catch (error) {
    if (signal.aborted || !view.local) throw error;
    view.partial = 'offline';
    view.warnings.push('网站上的没找全');
  }
}
async function readView(view,signal,{append,force}) {
  await openBook();
  if (signal.aborted) return;
  if (view.mode === 'search') await readSearch(view,signal,append);
  else {
    if (currentBook()) await openTexts(shownRows(view));
    if (signal.aborted) return;
    const day = view.mode === 'day' && view.date;
    view.extraJob = day ? readExtra(view,signal) : null;
    // 手机里有目录就马上画。今天这页连同存下的那份一起画，免得先闪一下空的。
    if (currentBook() && !(day && view.date === view.today)) drawView(view);
    await Promise.all([readBookPart(view,signal,force), view.extraJob]);
    if (signal.aborted) return;
    if (!currentBook() && (view.mode === 'months' || !view.date)) throw new Error('没读到日记');
  }
  drawView(view);
  if (view.mode === 'months' || view.date && view.mode === 'day') void prefetch(view,signal);
}
// 趁空把接下来多半会点开的正文先取回来：今天这页取本月和上月，翻到某天时取当月和相邻那天所在的月，
// 翻年月时把选中的这一年取齐，后面换月份、点开、翻页都不用再等。每篇只取一次。
async function prefetch(view,signal) {
  if (view.mode === 'months') {
    const rows = rowsOfYear(view.year);
    try { for (let i = 0; i < rows.length && !signal.aborted; i += 100) await loadTexts(rows.slice(i,i + 100)); }
    catch { /* 没取到就等点开时再取。 */ }
    return;
  }
  const {date,today} = view, before = date === today ? date.slice(0,8) + '01' : date;
  const months = new Set([date, shiftDate(before,-1), shiftDate(date,1)].map(day => day.slice(0,7)));
  try {
    for (const month of months) if (!signal.aborted) await loadTexts(rowsOfMonth(month));
  } catch { /* 没取到就等点开时再取。 */ }
}
// 返回这次读完没有；view.shown 在看得到内容时就有结果，不等后台更新。
function paint(view, {quiet=false, append=false, wait=false} = {}) {
  view.request?.abort();
  view.request = new AbortController();
  view.era = bookEra();
  const {signal} = view.request, {results} = view;
  if (!append) Object.assign(view,{warnings:[], textFailed:false, hold:quiet ? view.hold : wait});
  if (!quiet && !append) {
    Object.assign(view,{extra:null, count:null, fresh:false, found:null, local:null, partial:'loading', html:null, limit:PAGE, late:false});
    tools(view);
    view.player?.dispose();
    $('audio',results)?.pause();
    results.innerHTML = '<p class="muted">' + (view.mode === 'search' ? '正在找…' : '正在读日记…') + '</p>';
    window.scrollTo({top:0,behavior:'instant'});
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
function showDay(view, date, id='', options) {
  const today = dailyNotesToday();
  if (today !== view.today) view.todayData = null;
  Object.assign(view,{date, id, mode:'day', today});
  return paint(view,options);
}
function searchDiary(view) {
  view.query = view.field.value.trim();
  if (!view.query) { void showDay(view,dailyNotesToday()); return; }
  view.mode = 'search';
  void paint(view);
}
// 草稿要认得是谁的。按手机里存的先画出来时身份还没核实，核实完再认领一次。
function claimView(view) {
  view.owner = draftOwner();
  if (!view.owner || view.claimed) return;
  view.claimed = true;
  const dismiss = () => {
    $('[data-dj="draft"]',view.root)?.remove();
    if (view.reader?.isConnected) closeModal();
  };
  const unsubscribe = getOfflineRuntime().subscribe(() => { if (!sameOwner(view)) dismiss(); });
  view.signal.addEventListener('abort',() => { unsubscribe(); dismiss(); },{once:true});
}
export function diarySessionReady() {
  if (!current || !active(current) || current.signal.aborted) return;
  claimView(current);
  drawView(current);
}
function watchPress(view) {
  const release = () => {
    if (!view.pressed) return;
    // 等这一下点击先落到原来的按钮上，再补画。
    setTimeout(() => { view.pressed = false; if (view.late && active(view)) drawView(view); },60);
  };
  view.root.addEventListener('pointerdown',() => { view.pressed = true; },{passive:true});
  for (const type of ['pointerup','pointercancel']) window.addEventListener(type,release,{passive:true,signal:view.signal});
}
export function mountDiary(signal) {
  current?.player?.dispose();
  current?.request?.abort();
  const root = $('#diary'), today = dailyNotesToday();
  const view = {root, signal, field:$('input',root), results:$('.dj-results',root), today, year:today.slice(0,4), month:today.slice(0,7),
    epoch:runtime.sessionEpoch, order:storage.get(orderKey) === 'asc' ? 'asc' : 'desc'};
  current = view;
  claimView(view);
  watchPress(view);
  view.field.addEventListener('input',event => { if (!event.isComposing) searchDiary(view); });
  view.field.addEventListener('compositionend',() => searchDiary(view));
  root.addEventListener('click',event => {
    const target = event.target.closest('[data-dj]');
    view.pressed = false;
    if (target && active(view)) void diaryAction(view,target,event).catch(error => toast(error.message,true));
  });
  const {date = today, wait = false} = pendingDay || {};
  pendingDay = null;
  void showDay(view,date,'',{wait});
  return view.shown;
}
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
  if (current.mode === 'day' && current.date === current.today && current.today !== dailyNotesToday())
    return showDay(current,dailyNotesToday());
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
// 说日记是新录一条，不改旧的，马上开录。
// 要动手写的，先等这次读到网站最新的再打开，免得在旧版本上改。没连上就用手机里存的，保存时网站会按版本核对。
const readOnlyActions = ['voice','day','today','cancel','play','more','retry','months','month','year','order'];
async function latestDay(view) {
  const {date} = view;
  const hint = setTimeout(() => toast(runtime.booting ? '正在连接网站，连上就打开' : '正在读最新的内容，马上打开'),400);
  try {
    await runtime.booting;
    if (active(view) && !view.fresh) await view.extraJob?.catch(() => {});
  } finally { clearTimeout(hint); }
  return active(view) && view.mode === 'day' && view.date === date && Boolean(view.extra);
}
async function diaryAction(view,target,event) {
  const {dj, date, id, value} = target.dataset;
  if (runtime.booting && !readOnlyActions.includes(dj) && !await latestDay(view)) return;
  if (dj === 'day') return showDay(view,date,id);
  if (dj === 'draft') return viewDraft(view,target);
  if (dj === 'today' || dj === 'cancel') return showDay(view,dailyNotesToday());
  if (dj === 'voice') {
    $('audio',view.root)?.pause();
    return recordingLibraryHooks().startDiary();
  }
  if (dj === 'play') return playDiary(view,target,event);
  if (dj === 'confirm' || dj === 'transcribe') return reviewVoice(view,target,dj === 'confirm');
  if (dj === 'more' && (view.mode === 'months' || !view.found)) {
    view.limit += PAGE;
    drawView(view);
    return view.mode === 'months' ? paint(view,{quiet:true}) : undefined;
  }
  if (dj === 'more') {
    target.disabled = true;
    await paint(view,{append:true});
    target.disabled = false;
    return;
  }
  if (dj === 'retry') return paint(view);
  if (dj === 'order') {
    view.order = view.order === 'asc' ? 'desc' : 'asc';
    storage.set(orderKey,view.order);
    drawView(view);
    $('[data-dj="order"]',view.root)?.focus();
    return;
  }
  if (dj === 'months' && view.mode === 'months') return showDay(view,dailyNotesToday());
  if (['months','month','year'].includes(dj)) {
    view.mode = 'months';
    if (dj === 'year') {
      view.year = value;
      if (value !== '没日期') view.month = value + view.month.slice(4);
    }
    if (dj === 'month') view.month = value;
    return paint(view);
  }
  if (dj === 'type' && view.date !== dailyNotesToday()) {
    void showDay(view,dailyNotesToday());
    if (!await view.shown) return;
  }
  if (!await latestDay(view)) return;
  if (dj === 'edit') {
    const voices = view.extra.recordings.filter(editableVoice);
    if (!voices.length) return editField(view,'type');
    openModal('改文字', `<div class="dj-results"><button class="dj-btn">打字写</button>
      ${voices.map(item => `<button class="dj-hit">${e(item.transcript.slice(0,45))}</button>`).join('')}</div>`);
    document.querySelectorAll('#overlay .dj-results button').forEach((button,i) => {
      button.onclick = () => editField(view,i ? 'transcript' : 'type',voices[i-1]);
    });
  } else editField(view,dj);
}
async function keepSaved(date,part,saved) {
  const era = bookEra(), copy = await localCopies.get(todayKey);
  if (era === bookEra() && copy?.date === date) await localCopies.put(todayKey,{...copy, [part]:{...copy[part],...saved}});
}
function editField(view,kind,voice) {
  const {date,extra:data} = view, part = {type:'input',score:'score',title:'title'}[kind];
  const [label,path,field,record] = {
    type:['打字写今天的日记',inputPath(date),'text',data.input],
    transcript:['改文字','/recordings/' + voice?.id + '/transcript','transcript',voice],
    score:['今日打分','/daily-scores/' + date,'score',data.score],
    title:['小标题','/diary-titles/' + date,'title',data.title]
  }[kind];
  const value = record?.[field] ?? '';
  const editor = field === 'score' ? `<select class="input" aria-label="今日打分">
    <option value="">没打分</option>${Array.from({length:10},(_,i) =>
    `<option value="${i+1}"${value === i+1 ? ' selected' : ''}>${i+1} 分</option>`).join('')}</select>`
    : field === 'title' ? `<input class="input" aria-label="小标题" maxlength="40" value="${e(value)}">`
    : `<textarea class="input" rows="9" aria-label="${label}"></textarea>`;
  openModal(label,diaryEditorBody(editor,field,date));
  const root = $('.dj-editor');
  if ($('textarea',root)) $('textarea',root).value = value;
  const owner = field === 'text' ? (sameOwner(view) ? view.owner : null) : state.me?.id;
  wireDiaryEditor({root,field,path,record,request:api,owner,onFailed:message => toast(message,true),onSaved:(message,saved) => {
    if (root.isConnected) closeModal();
    toast(message);
    // 手机里存的那份也跟着改。关框后才收到回执时先显示已核对的正文，避免慢网下重新打开还是旧字。
    if (part) void keepSaved(date,part,saved);
    if (!active(view) || view.mode !== 'day' || view.date !== date) return;
    if (view.extra) {
      const row = voice ? view.extra.recordings.find(item => item.id === voice.id) : view.extra[part];
      if (!(row?.version > saved.version)) {
        if (voice) Object.assign(row || {},saved);
        else view.extra[part] = {...row,...saved};
      }
      drawView(view);
    }
    return refreshDiary();
  }});
}

function resetRow(row) {
  row.classList.remove('is-on'); $('i',row).innerHTML = icon('play',20);
  row.setAttribute('aria-label','播放 ' + $('b',row).textContent);
  $('small',row).hidden = false; $('.rl-bar',row).hidden = true;
  $('em',row).textContent = $('em',row).dataset.length;
}
function playDiary(view,button,event) {
  const item = view.data.recordings[Number(button.dataset.index)]; const audio = $('audio',view.root);
  if (!audio || !canPlay(item)) { toast('暂无原声',true); return; }
  const list = item.segments, bar = $('.rl-bar',button);
  const seeking = bar.contains(event.target); const prior = $('.dj-audio.is-on',view.root);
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
    $('i',button).innerHTML = icon(audio.paused ? 'play' : 'pause',20);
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
