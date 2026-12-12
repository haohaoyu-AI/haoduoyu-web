import {api} from './core/api.mjs';
import {$, e, icon} from './core/dom.mjs';
import {dailyNotesToday} from './core/daily-notes-state.mjs';
import {state} from './core/state.mjs';
import {openModal, closeModal} from './ui/modal.mjs';
import {toast} from './ui/toast.mjs';
import {recordingLibraryHooks} from './recording-hooks.mjs';
import {dayData, diaryList, monthData, inputPath, todayHit,reviewDiaryVoice} from './diary-data.mjs';
import {audioSource,recordingMessage} from './drive-recordings.mjs';
import {diaryEditorBody,editableVoice,wireDiaryEditor} from './diary-editor.mjs';
import {diaryDay, diaryMonths, diarySearch, audioTime} from './pages/diary.mjs';
export {diaryShell} from './pages/diary.mjs';

let current, pendingDay;
function active(view) {
  return view === current && state.page === 'diary' && view.root.isConnected;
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
async function readView(view, append, signal) {
  if (view.mode === 'day') return dayData(view,signal);
  if (view.mode === 'months' && view.year !== '没日期') return monthData(view.year,view.month,signal);
  const params = view.mode === 'search' ? {q:view.query} : {pending:1};
  const data = await diaryList({...params, offset:append ? view.data.next : 0}, signal);
  if (append) data.items = view.data.items.concat(data.items);
  else if (view.mode === 'search') {
    const hit = todayHit(view.todayData,view.today,view.query);
    if (hit && !data.items.some(row => row.date === hit.date)) data.items.unshift(hit);
  }
  return data;
}
async function paint(view, {quiet=false, append=false} = {}) {
  clearTimeout(view.timer);
  view.request?.abort();
  view.request = new AbortController();
  const {signal} = view.request;
  const {results} = view;
  if (!quiet) {
    tools(view);
    $('audio',results)?.pause();
    if (!append) {
      results.innerHTML = '<p class="muted">正在读日记…</p>';
      window.scrollTo({top:0,behavior:'instant'});
    }
  }
  try {
    const data = await readView(view,append,signal);
    if (signal.aborted || !active(view) || (quiet && playing(view))) return false;
    const render = {day:diaryDay, months:diaryMonths, search:diarySearch}[view.mode];
    view.data = data;
    if (view.mode === 'day' && view.date === view.today) view.todayData = data;
    results.innerHTML = render(view,data);
    if (view.id && data.entries?.length > 1) {
      const target = [...results.querySelectorAll('[data-entry]')].find(node => node.dataset.entry === view.id);
      if (target && target !== results.querySelector('[data-entry]')) target.scrollIntoView({block:'center'});
    }
    return true;
  } catch (error) {
    if (signal.aborted || !active(view) || quiet) return false;
    if (append) { toast('没读到更多，请重试',true); return false; }
    results.innerHTML = '<button class="dj-btn" data-dj="retry">没读到日记，点这里重试</button>';
    return false;
  }
}
function showDay(view, date, id='') {
  const today = dailyNotesToday();
  if (today !== view.today) view.todayData = null;
  Object.assign(view,{date, id, mode:'day', today});
  return paint(view);
}
function searchDiary(view) {
  clearTimeout(view.timer);
  view.request?.abort();
  view.query = view.field.value.trim();
  if (!view.query) { void showDay(view,dailyNotesToday()); return; }
  view.mode = 'search';
  tools(view);
  view.results.innerHTML = '';
  view.timer = setTimeout(() => { if (active(view)) void paint(view); },300);
}
export function mountDiary() {
  current?.request?.abort();
  clearTimeout(current?.timer);
  const root = $('#diary'), today = dailyNotesToday();
  const view = {root, field:$('input',root), results:$('.dj-results',root), today, year:today.slice(0,4), month:today.slice(0,7)};
  current = view;
  view.field.addEventListener('input',event => { if (!event.isComposing) searchDiary(view); });
  view.field.addEventListener('compositionend',() => searchDiary(view));
  root.addEventListener('click',event => {
    const target = event.target.closest('[data-dj]');
    if (target && active(view)) void diaryAction(view,target,event).catch(error => toast(error.message,true));
  });
  const date = pendingDay || today;
  pendingDay = null;
  return showDay(view,date);
}
export async function openRecordedDiary(date) {
  if (!state.diaryPage) return;
  if (current && active(current)) return showDay(current,date);
  pendingDay = date;
  const {navigate} = await import('./controller.mjs');
  await navigate('diary');
}
function playing(view) {
  const audio = $('audio',view.root);
  return audio && !audio.paused;
}
export function refreshDiary() {
  if (!current || !active(current) || current.mode !== 'day') return true;
  if (playing(current)) return false;
  if (current.date === current.today && current.today !== dailyNotesToday()) return showDay(current,dailyNotesToday());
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
    if (active(view) && view.mode === 'day' && view.date === date) await paint(view);
  } finally {
    view.reviewing = false;
    buttons.forEach(node => { node.disabled = false; });
    target.textContent = caption;
  }
}
async function diaryAction(view,target,event) {
  const {dj, date, id, value} = target.dataset;
  if (dj === 'day') return showDay(view,date,id);
  if (dj === 'today' || dj === 'cancel') return showDay(view,dailyNotesToday());
  if (dj === 'voice') {
    $('audio',view.root)?.pause();
    return recordingLibraryHooks().startDiary();
  }
  if (dj === 'play') return playDiary(view,target,event);
  if (dj === 'confirm' || dj === 'transcribe') return reviewVoice(view,target,dj === 'confirm');
  if (dj === 'more') {
    target.disabled = true;
    await paint(view,{append:true});
    target.disabled = false;
    return;
  }
  if (dj === 'retry') return paint(view);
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
    if (!await showDay(view,dailyNotesToday())) return;
  }
  if (dj === 'edit') {
    const voices = view.data.recordings.filter(editableVoice);
    if (!voices.length) return editField(view,'type');
    openModal('改文字', `<div class="dj-results"><button class="dj-btn">打字写</button>
      ${voices.map(item => `<button class="dj-hit">${e(item.transcript.slice(0,45))}</button>`).join('')}</div>`);
    document.querySelectorAll('#overlay .dj-results button').forEach((button,i) => {
      button.onclick = () => editField(view,i ? 'transcript' : 'type',voices[i-1]);
    });
  } else editField(view,dj);
}
function editField(view,kind,voice) {
  const {date,data} = view;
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
  wireDiaryEditor({root,field,path,record,request:api,owner:state.me?.id,onFailed:message => toast(message,true),onSaved:(message,saved) => {
    if (root.isConnected) closeModal();
    toast(message);
    if (!active(view) || view.mode !== 'day' || view.date !== date) return;
    // 关框后才收到回执时，先显示已核对的正文，避免慢网下重新打开还是旧字。
    if (view.data === data && !playing(view) && (field === 'text' || field === 'transcript')) {
      if (voice) Object.assign(voice,saved);
      else data.input = saved;
      view.results.innerHTML = diaryDay(view,data);
    }
    return refreshDiary();
  }});
}

function playDiary(view,button,event) {
  const item = view.data.recordings[Number(button.dataset.index)];
  const audio = $('audio',view.root);
  const list = item.segments;
  if (!list?.length || !audioSource(item,list[0])) {
    toast(item.audio_store === 'drive' ? '原声还在同步，请稍后再试' : '暂时没有原声',true);
    return;
  }
  const bar = $('.rl-bar',button), total = item.duration_ms;
  const prior = $('.dj-audio.is-on',view.root);
  if (prior === button && !audio.error && !bar.contains(event.target)) {
    if (!audio.paused) audio.pause();
    else void audio.play().catch(() => toast('没有开始播放，请重试',true));
    return;
  }
  audio.pause();
  if (prior && prior !== button) {
    prior.classList.remove('is-on');
    $('i',prior).innerHTML = icon('play',20);
    prior.setAttribute('aria-label','播放 ' + $('b',prior).textContent);
    $('small',prior).hidden = false;
    $('.rl-bar',prior).hidden = true;
    $('em',prior).textContent = $('em',prior).dataset.length;
  }
  button.classList.add('is-on');
  $('small',button).hidden = true;
  const time = $('em',button);
  time.dataset.length ??= time.textContent;
  bar.hidden = false;
  const progress = bar.contains(event.target) && !item.unknownTiming ? (event.clientX-bar.getBoundingClientRect().left)/bar.clientWidth : 0;
  const target = Math.max(0,progress * total);
  let index = item.unknownTiming ? 0 : Math.max(0,list.findLastIndex(seg => seg.start_ms <= target));
  let start = list[index].start_ms;
  function paintTime() {
    const ms = start + audio.currentTime*1000, length = total || audio.duration*1000;
    time.textContent = audioTime(ms) + (length && Number.isFinite(length) ? ' / ' + audioTime(length) : '');
    bar.style.setProperty('--w', (length ? Math.min(100,ms/length*100) : 0) + '%');
  }
  function paintState() {
    $('i',button).innerHTML = icon(audio.paused ? 'play' : 'pause',20);
    button.setAttribute('aria-label',(audio.paused ? '播放 ' : '暂停 ') + $('b',button).textContent);
  }
  function play(offset) {
    audio.src = audioSource(item,list[index]);
    audio.currentTime = offset;
    void audio.play().catch(err => {
      if (err.name !== 'AbortError' && audio.isConnected)
        toast(item.driveAudio ? '暂时无法播放，可到录音库下载原声再听' : '原声暂时无法播放，请稍后重试',true,true);
    });
  }
  audio.ontimeupdate = paintTime;
  audio.onplay = audio.onpause = paintState;
  audio.onended = () => {
    if (++index < list.length) {
      start = item.unknownTiming ? start + audio.currentTime*1000 : list[index].start_ms;
      play(0);
    } else {
      button.classList.remove('is-on');
      $('small',button).hidden = false;
      bar.hidden = true;
      time.textContent = time.dataset.length;
      audio.ontimeupdate = null;
      paintState();
    }
  };
  play((target-start)/1000);
}
