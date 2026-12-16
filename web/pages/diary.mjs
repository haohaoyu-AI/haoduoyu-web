import {e, icon, sortButton, tipAttrs} from '../core/dom.mjs';
import {shiftDate} from '../diary-data.mjs';
import {diaryHeading,diaryText} from '../diary-text.mjs';
import {editableVoice} from '../diary-editor.mjs';
import {canPlay, recordingMessage, sourceOf} from '../drive-recordings.mjs';

const scoreWords = ['很糟','很糟','不太好','不太好','一般','一般','还不错','不错','很好','超棒'];
const week = date => '周' + '日一二三四五六'[new Date(date).getUTCDay()];
const dayLabel = date => Number(date.slice(5,7)) + '月' + Number(date.slice(8)) + '日 ' + week(date);
const scoreLabel = score => score == null ? '没打分' : e(score) + ' 分';
const heading = (title, hint='', extra='') => `<div class="dj-h"><b>${e(title)}</b><small>${e(hint)}</small>${extra}</div>`;
// 两个箭头：亮的是现在的顺序，点一下换；记在这台手机上。只有一篇时不放。
const orderButton = (order, count) => count > 1 ? sortButton(order, 'data-dj="order"') : '';
const openEntry = item => `data-dj="day" data-date="${e(item.date)}" data-id="${e(item.id)}"`;
const voiceLabel = '用语音写今天的日记';

export function diaryShell() {
  return `<section id="diary" class="dj" aria-label="日记">
    <div class="dj-tools"><label class="dj-search">${icon('search',18)}
      <input type="search" maxlength="120" aria-label="搜日记" placeholder="搜日记"></label>
      <button class="dj-btn dj-icon" data-dj="months" ${tipAttrs('翻年月')}>${icon('calendar')}</button>
      <button class="dj-btn plain dj-icon" data-dj="cancel" ${tipAttrs('退出搜索')} hidden>${icon('arrow')}</button></div>
    <div class="dj-results" aria-live="polite"></div></section>`;
}

function dateNav(date, today) {
  if (!date) return '<div class="dj-nav"><span></span><strong>没日期<button data-dj="today">回到今天</button></strong></div>';
  const now = date === today;
  const label = (now ? '今天 · ' : date.slice(0,4) !== today.slice(0,4) ? date.slice(0,4) + '年' : '') + dayLabel(date);
  return `<div class="dj-nav"><button data-dj="day" data-date="${shiftDate(date,-1)}" aria-label="前一天">‹</button>
    <strong>${e(label)}${now ? '' : '<button data-dj="today">回到今天</button>'}</strong>
    <button data-dj="day" data-date="${shiftDate(date,1)}" aria-label="后一天"${now ? ' disabled' : ''}>›</button></div>`;
}
function notesLink(date, count, now) {
  const hint = now ? '<small>明早自动附在这篇后面</small>' + icon('chev',16) : '';
  return `<button class="${now ? 'dj-row' : 'dj-btn'}" data-nav="notes" data-notes-date="${e(date)}">
    ${now ? '今天' : '这天'}的碎碎念${count == null ? '' : ' ' + count + ' 条'}${hint}</button>`;
}
function writeToday(date, count) {
  return `<button class="dj-cta" data-dj="voice"><i>${icon('mic',29)}</i><b>${voiceLabel}</b>
    <small>想到哪说到哪，自动变成文字</small>${icon('chev',20)}</button>
    <button class="dj-type" data-dj="type">${icon('edit',15)}不方便出声，打字写</button>${notesLink(date,count,true)}`;
}
function dayRow(item, short, today) {
  const {date,score,summary,recordings,waiting} = item;
  const title = diaryHeading(item.title);
  if (!date) return hit(item,'');
  const month = !short && date.slice(0,7) !== today.slice(0,7) ? Number(date.slice(5,7)) + '月' : '';
  return `<button class="dj-day" ${openEntry(item)}>
    <span class="d">${month ? '<small>' + month + '</small>' : ''}<b>${Number(date.slice(8))}</b><small>${week(date)}</small></span>
    <span class="l"></span><span class="c"><span class="t"><b>${e(title || '无标题')}</b><em>${scoreLabel(score)}</em></span>
      ${summary || waiting ? `<span class="p${short ? ' one' : ''}">${e(summary || '正在读…')}</span>` : ''}
      ${recordings ? `<span class="f">${icon('mic',13)}录音 ${recordings} 条</span>` : ''}</span></button>`;
}
function timeline(items, short, today) {
  return `<div class="dj-tl">${items.map(item => dayRow(item,short,today)).join('')}</div>`;
}
function todayInfo({title, score}) {
  const value = score?.score;
  return `<div class="dj-two">
    <button data-dj="score"><span>今日打分</span><span class="n"><b>${e(value)}</b>${scoreWords[value-1] || '—'}</span></button>
    <button data-dj="title"><span>小标题</span><span class="v">${e(title?.title || '')}</span></button></div>`;
}
function body(text) {
  return text ? `<div class="dj-body">${text.trim().split(/\n\s*\n/).map(line => `<p>${e(line)}</p>`).join('')}</div>` : '';
}
function archiveEntry(entry) {
  const {score,id} = entry;
  const title = diaryHeading(entry.title);
  const points = score == null ? '没打分' : `<b>${e(score)}</b> 分${scoreWords[score-1] ? ' · ' + scoreWords[score-1] : ''}`;
  const text = diaryText(entry.body,title);
  const content = entry.waiting ? '<p class="muted hdy-wait">正在读正文…</p>' :
    entry.missing ? '<p class="muted">这篇正文还没存到手机里，连上网再看。</p>' : body(text);
  return `<article data-entry="${e(id)}"><div class="dj-score">${points}</div>
    ${title ? `<h2 class="dj-title">${e(title)}</h2>` : ''}${content}</article>`;
}
function driveLink(entry) {
  return `<a class="dj-btn" href="https://drive.google.com/file/d/${encodeURIComponent(entry.id)}/view"
    target="_blank" rel="noopener noreferrer" aria-label="打开 Drive 里的原文">${icon('cloud',16)}原文 ↗</a>`;
}
export function audioTime(ms) {
  const s = Math.floor((ms || 0) / 1000);
  return Math.floor(s/60) + ':' + String(s%60).padStart(2,'0');
}
function audioRow(item, index, now) {
  const time = item.started_at ? new Date(item.started_at).toLocaleTimeString('en-GB', {
    timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'
  }) : '';
  const source = {app:'手机 App', web:'网页', desktop:'桌面端'}[item.source] || sourceOf(item);
  const meta = [time, source].filter(Boolean).join(' · ');
  const name = item.title || (now && !index ? '刚才说的' : time || '日记录音');
  if (!canPlay(item)) return `<button class="dj-audio" disabled>
    <i>${icon('mic',20)}</i><b>${e(name)}</b><em>暂无原声</em><small>${e(meta)}</small></button>`;
  const duration = item.duration_ms ? audioTime(item.duration_ms) : '';
  return `<button class="dj-audio" data-dj="play" data-index="${index}" aria-label="播放 ${e(name)}">
    <i>${icon('play',20)}</i><b>${e(name)}</b><em>${duration}</em><small>${e(meta)}</small>
    <span class="rl-bar" hidden><i></i><b></b></span></button>`;
}
function spokenText(item,index,entries,now) {
  if (item.id.startsWith('archive:')) return '';
  const {confirmation,transcript,status} = item;
  const label = recordingMessage(item.status_label);
  if (status === 'failed' || confirmation) {
    const partial = confirmation === 'partial';
    const warning = partial ? '可能没转全' : confirmation ? '可能没录到说话' : label || '没转成文字';
    const action = confirmation && item.segments ? `<button class="dj-btn" data-dj="confirm" data-index="${index}">
      ${partial || transcript ? '确实就这些' : '只保留原声'}</button>` : '';
    return `<div class="dj-body">${body(transcript || item.preview)}<p role="status"><b>${e(warning)}</b>，暂未写入日记。${canPlay(item) ? '请先回听。' : ''}</p>
      <div class="dj-links">${action}<button class="dj-btn" data-dj="transcribe" data-index="${index}">重试转文字</button></div></div>`;
  }
  // 还在转：前面三条小鱼在转（等过 0.3 秒才出来）。
  if (status === 'transcribing' || status === 'recording') {
    return `<div class="dj-body"><p class="hdy-wait" role="status">${e(label || '正在转成文字…')}</p></div>`;
  }
  if (entries.length && !(now && item.audio_store !== 'drive')) {
    // 早晨归档后才确认的原话，在下一次更新之前仍然能看见。
    if (status !== 'done' || !transcript || entries.some(row =>
      row.body.replaceAll('\\u002d','-').includes(item.id) || diaryText(row.body).includes(transcript.trim()))) return '';
  }
  return body(transcript || label || '等待转文字');
}
function dayContent(data, date, now) {
  const {entries, recordings, input, count} = data;
  const voices = recordings.map((item,i) => spokenText(item,i,entries,now)).reverse().join('');
  const entryText = entries.map(item => archiveEntry(item) + (entries.length > 1 ? driveLink(item) : '')).join('');
  // 离线功能转发时，没有 crossorigin 的音频请求会丢掉 Range，分块播放就打不开。
  const player = recordings.some(canPlay) ? '<audio crossorigin="anonymous" preload="none"></audio>' : '';
  const audio = recordings.length ? `<div class="dj-sec">${now ? '今天' : '这天'}的录音</div>
    ${recordings.map((item,i) => audioRow(item,i,now)).join('')}${player}` : '';
  const pastLinks = (date ? notesLink(date,count,false) : '') + (entries.length === 1 ? driveLink(entries[0]) : '') +
    (data.hasDraft ? '<button class="dj-btn" data-dj="draft">查看本机草稿</button>' : '');
  const actions = `<button class="dj-btn" data-dj="voice">${icon('mic')}接着说</button>
    <button class="dj-btn" data-dj="edit">${icon('edit',15)}${!input?.text && !recordings.some(editableVoice) ? '打字写' : '改文字'}</button>`;
  return (now ? todayInfo(data) : '') + entryText + body(input?.text) + voices +
    (!entryText && !voices && !input?.text && !data.warnings.length ? (data.pending ? '<p class="muted hdy-wait">正在看这天有没有内容…</p>' :
      '<p class="muted">这天还没有日记。</p>') : '') +
    audio + `<div class="dj-links">${now ? actions : pastLinks}</div>`;
}
const retryLine = ({warnings}) => warnings?.length ? `<button class="dj-btn" data-dj="retry">${e(warnings.join('，'))}，重试</button>` : '';
export function diaryDay(view, data) {
  const {date,today} = view;
  const now = date === today;
  const write = now && !data.recordings.length && !data.entries.length && !data.input?.text;
  const bar = now ? '' : `<div class="dj-ctabar"><button class="dj-go" data-dj="voice">${icon('mic',22)}${voiceLabel}</button>
    <button class="dj-btn" data-dj="type">${icon('edit',16)}打字</button></div>`;
  const reading = write && data.pending ? '<p class="muted hdy-wait">正在看今天写过的内容…</p>' : '';
  return bar + `<div class="dj-card">${dateNav(date,today)}${write ? writeToday(date,data.count) + reading : dayContent(data,date,now)}</div>` +
    retryLine(data) + (data.cards?.length ? heading('前几天') + timeline(data.cards,false,today) : '');
}

export function markMatch(text, query) {
  if (!text || !query) return e(text);
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return e(text);
  const end = at + query.length;
  return e(text.slice(0,at)) + '<mark>' + e(text.slice(at,end)) + '</mark>' + e(text.slice(end));
}
function hit(item, query) {
  const {date,score,snippet,summary} = item;
  const title = diaryHeading(item.title);
  const excerpt = item.match_field === 'body' ? diaryText(snippet,title) : snippet;
  const line = (item.match_field === 'title' ? summary : excerpt || summary) || (item.waiting ? '正在读…' : '');
  const when = date ? date.slice(0,4) + '年' + dayLabel(date) : '没日期';
  return `<button class="dj-hit" ${openEntry(item)}>
    <span class="w">${e(when)}<em${score == null ? ' class="no"' : ''}>${scoreLabel(score)}</em></span>
    <b>${markMatch(title || '无标题',query)}</b><span class="p">${markMatch(line,query)}</span>
    </button>`;
}
function more(data) {
  return data.next == null ? '' : '<button class="dj-btn" data-dj="more">查看更多</button>';
}
export function diarySearch({query, order}, data) {
  const {items, next, partial, total = items.length} = data;
  const years = items.filter(item => item.date).map(item => item.date.slice(0,4));
  const span = [...years].sort(), range = span.length && next == null && !partial ? [...new Set([span[0],span.at(-1)])].join('—') + ' 年' : '';
  // 先给手机里找到的，网站上的随后补齐。
  const [found,hint] = partial === 'loading' ? ['先找到 ' + total + ' 篇','正在找其余的…'] :
    partial ? ['手机里找到 ' + total + ' 篇','没连上网站，没找全'] :
      ['找到 ' + total + (next == null || data.total != null ? '' : '+') + ' 篇',range];
  return heading(found,hint,data.sortable === false ? '' : orderButton(data.order || order,items.length)) +
    items.map(item => hit(item, query)).join('') + more(data) + retryLine(data);
}
export function diaryMonths({today,year,month,order}, data) {
  const {months,items} = data;
  const last = Number(today.slice(0,4));
  const years = [...Array.from({length:last-2015}, (_,i) => String(last-i)), '没日期'];
  const on = selected => selected ? ' is-on' : '';
  const chooseYear = years.map(y =>
    `<button class="dj-year${on(y === year)}" data-dj="year" aria-pressed="${y === year}" data-value="${y}">${y}</button>`).join('');
  const chooseMonth = months ? `<div class="dj-months">${months.map(({month:m,count}) =>
    `<button class="dj-month${on(m === month)}" data-dj="month" aria-pressed="${m === month}" data-value="${e(m)}">
    ${Number(m.slice(5))}月<small>${Number(count)} 篇</small></button>`).join('')}</div>` : '';
  const scores = items.map(item => item.score).filter(Number.isFinite);
  const avg = scores.length ? ' · 平均 ' + (scores.reduce((a,b) => a+b,0) / scores.length).toFixed(1) + ' 分' : '';
  const label = months ? year + '年' + Number(month.slice(5)) + '月' : '没日期';
  return `<div class="dj-card"><div class="dj-years">${chooseYear}</div>${chooseMonth}</div>` +
    heading(label, items.length + (data.next == null ? '' : '+') + ' 篇' + (months ? avg : ''), months ? orderButton(order,items.length) : '') +
    (months ? timeline(items,true,today) : items.map(item => hit(item,'')).join('')) + more(data) + retryLine(data);
}
