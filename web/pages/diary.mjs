import {noteScope} from '../note-workspace-api.mjs';
// 日记页（2026-12-16 照得到大脑的排版思路重排）：顶上「2026年12月 ⌄」点开从底部弹出年、月两个滚轮；
// 下面这个月每天一条，当月最上面一条「今天」，能直接打分、起标题。点进某天只看正文：按时间分段，
// 来源、标签这些小字收进「⋯」，旧录音的原声放在对应那段旁边一个小播放符号。日记页不放打字框。
import {e, icon, sortButton, tipAttrs} from '../core/dom.mjs';
import {renderVoiceSummary} from '../summary-markdown.mjs';
import {diaryBookmark} from '../diary-bookmarks.mjs';
import {shiftDate} from '../diary-data.mjs';
import {diaryHeading,diaryText,readingBody} from '../diary-text.mjs';
import {diarySegments, voiceTime} from '../diary-segments.mjs';
import {cleanSections, isVoiceSegment, segmentText, voiceKey, writtenVoice} from '../../shared/diary-voice.mjs';
import {canPlay, recordingMessage, sourceOf} from '../drive-recordings.mjs';
import {editableVoice} from '../diary-editor.mjs';

const week = date => '周' + '日一二三四五六'[new Date(date).getUTCDay()];
const dayLabel = date => Number(date.slice(5,7)) + '月' + Number(date.slice(8)) + '日 ' + week(date);
const scoreLabel = score => score == null ? '没打分' : e(score) + ' 分';
// 两个箭头：亮的是现在的顺序，点一下换；记在这台手机上。只有一篇时不放。
export const orderButton = (order, count) => count > 1 ? sortButton(order, 'data-dj="order"') : '';
const openEntry = item => `data-dj="day" data-date="${e(item.date || '')}" data-id="${e(item.id || '')}"`;
const more = data => data.next == null ? '' : `<button class="dj-btn dj-more" data-dj="more">${data.month === 'recent' ? '继续查看更早的记录' : '查看更多'}</button>`;
const retryLine = ({warnings}) => warnings?.length ? `<button class="dj-btn" data-dj="retry">${e(warnings.join('，'))}，重试</button>` : '';
const down = '<svg class="dj-down" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const dots = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
  '<circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';

export function monthLabel(month) {
  if (month === 'recent') return '最近30天';
  if (month === 'all') return '全部';
  if (month === 'none') return '没日期';
  return month.slice(0,4) + '年' + Number(month.slice(5)) + '月';
}

export function diaryShell() {
  return `<section id="diary" class="dj" aria-label="日记" data-mode="list">
    <div class="dj-top"><button class="dj-when" data-dj="pick" aria-haspopup="dialog"><b></b>${down}</button>
      <button class="dj-return" data-dj="today" aria-label="回到今天" hidden><span>回到</span>今天</button>
      <span class="dj-acts"><button class="dj-btn dj-icon plain" data-dj="calendar" ${tipAttrs('打开日历与打分统计')} aria-haspopup="dialog">
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 2.5v5m10-5v5M3 10h18M8 17.5V16m4 1.5V13m4 4.5V15"/></svg></button>
      <span class="dj-order"></span>
      ${noteScope()?`<button type="button" class="dj-btn dj-icon plain" data-nw-shelf="diary" ${tipAttrs('日记素材')}>${icon('tag',19)}</button>`:''}
      <button class="dj-btn dj-icon plain" data-dj="find" ${tipAttrs('搜日记')}>${icon('search',20)}</button></span></div>
    <div class="dj-tools" hidden><label class="dj-search">${icon('search',18)}
      <input type="search" maxlength="120" aria-label="搜日记" placeholder="搜日记"></label>
      <button class="dj-btn plain dj-icon" data-dj="cancel" ${tipAttrs('退出搜索')}>${icon('close',20)}</button></div>
    <div class="dj-timepost-slot" data-dj-slot="timepost" data-dj-timepost></div>
    <div class="dj-results" aria-live="polite"></div><div class="dj-sheet" hidden></div></section>`;
}

// ---- 标题和分数（列表里的「今天」和某一天的页面共用） ----
function titleSlot(date, meta, editing) {
  if (editing) return `<input class="dj-title-in" data-date="${e(date)}" maxlength="40" value="${e(meta.title || '')}"
    placeholder="起个标题" aria-label="小标题" enterkeyhint="done" autocomplete="off">`;
  const title = meta.title || '', wait = meta.waitTitle != null ? waitMark : '';
  if (!meta.canTitle) return `<b class="dj-ttl">${title ? e(title) : ''}</b>`;
  return `<button class="dj-ttl${title ? '' : ' is-empty'}" data-dj="title" data-date="${e(date)}" aria-label="${title ? '改小标题：' + e(title) : '起个标题'}">
    ${title ? e(title) : '起个标题'}${wait}</button>`;
}
const waitMark = '<i class="dj-wait-save">待存</i>';
function scoreSlot(date, meta) {
  const value = meta.score;
  const shown = (value == null ? (meta.canScore ? '打分' : '') : `<b>${e(value)}</b>分`) + (meta.waitScore != null ? waitMark : '');
  if (!meta.canScore) return value == null ? '' : `<span class="dj-pts">${shown}</span>`;
  return `<button class="dj-pts${value == null ? ' is-empty' : ''}" data-dj="score" data-date="${e(date)}"
    aria-label="${value == null ? '打分' : '改分数，现在 ' + e(value) + ' 分'}">${shown}</button>`;
}
// 打分是一根拖动条（2026-12-17 主人要回碎碎念以前那种）：1 到 10 分，拖的时候旁边的分数跟着变，松手就存。
// 还没打分时滑块停在 5、颜色淡一点。
function scoreRow(date, meta) {
  const value = meta.score;
  return `<div class="dj-slide${value == null ? ' is-unscored' : ''}"><input class="dj-range" type="range" min="1" max="10" step="1"
    value="${e(value ?? 5)}" data-date="${e(date)}" aria-label="打分" aria-valuetext="${value == null ? '没打分' : e(value) + ' 分'}"></div>`;
}
// 外面包一层（不占版面），放录音时只换这一块，不动播放器。
export function metaLine(date, meta, {scoring, titling}) {
  const note = meta.scoreStatus || meta.titleStatus;
  return `<div class="dj-metabox" data-meta="${e(date)}"><div class="dj-meta">${titleSlot(date, meta, titling === date)}${scoreSlot(date, meta)}</div>` +
    (scoring === date && meta.canScore ? scoreRow(date, meta) : '') +
    (note ? `<p class="dj-note" role="status">${e(note)}</p>` : '') + '</div>';
}

// ---- 列表 ----
function dateCell(date, label) {
  return `<span class="d"><b>${Number(date.slice(8))}</b><small>${label || week(date)}</small></span>`;
}
// 这天有录音（得到大脑的语音速记、网站录的日记录音）：标题后面一个小话筒，点进去能听。
const djVoiceMark = `<i class="dj-mic" role="img" aria-label="有录音">${icon('mic',14)}</i>`;
// 周稿和月稿都只在卡片标题报一次日期，左栏的书签与月历共用。
const djWeekDay = date => Number(date.slice(5,7)) + '月' + Number(date.slice(8)) + '日';
function summaryRowButton({weekly, monthly, preview}) {
  const label = monthly ? '月小结' : '周小结';
  const attrs = monthly ? `data-dj="monthly" data-month="${e(monthly.month)}"` : `data-dj="weekly" data-week="${e(weekly.week)}"`;
  let title;
  if (monthly) title = monthLabel(monthly.month);
  else {
    const {week} = weekly, end = shiftDate(week,6), sameYear = week.slice(0,4) === end.slice(0,4);
    title = week.slice(0,4) + '年' + djWeekDay(week) + ' – ' + (sameYear ? '' : end.slice(0,4) + '年') + djWeekDay(end);
  }
  return `<button type="button" class="dj-day dj-${monthly ? 'month-summary' : 'week'}" ${attrs} aria-haspopup="dialog">
    <span class="d">${diaryBookmark(monthly)}<small>${label}</small></span>
    <span class="c"><span class="t"><b>${e(title)}</b></span>
      ${preview ? `<span class="p">${e(preview)}</span>` : ''}</span></button>`;
}
function dayRow(item) {
  if (item.weekly || item.monthly) return summaryRowButton(item);
  if (!item.date) return hit(item,'');
  const title = item.title, score = item.score;
  const text = item.line || (item.waiting ? '正在读…' : item.missing ? '还没存到手机里' : item.preview);
  return `<button class="dj-day" ${openEntry(item)}>${dateCell(item.date)}
    <span class="c"><span class="t"><b${title ? '' : ' class="no"'}>${e(title || '无标题')}</b>${item.wait ? waitMark : ''}${item.voice ? djVoiceMark : ''}
      ${score == null ? '' : `<em>${e(score)} 分</em>`}</span>
      ${text ? `<span class="p">${e(text)}</span>` : ''}</span></button>`;
}
function todayRow(today, view) {
  if (!today) return '';
  const {date, meta, preview} = today;
  const line = preview || today.line || '今天还没录';
  return `<div class="dj-day is-today">${dateCell(date,'今天')}<span class="c">${metaLine(date, meta, view)}
    <button class="p${preview ? '' : ' no'}" data-dj="day" data-date="${e(date)}" aria-label="打开今天的日记" aria-describedby="dj-today-text">
      <span id="dj-today-text">${today.voice ? djVoiceMark : ''}${e(line)}</span>${icon('chev',15)}</button></span></div>`;
}
export function diaryList(view, data) {
  const {items, month} = data;
  let last = '';
  // 「最近30天」或「全部」时每换一个月插一行月份。
  const rows = items.map(item => {
    const grouped = (month === 'recent' || month === 'all') && item.date && item.date.slice(0,7) !== last;
    const head = grouped ? `<div class="dj-mh">${monthLabel(last = item.date.slice(0,7))}</div>` : '';
    return head + dayRow(item);
  }).join('');
  const current = month === 'recent' || month === 'all' || month === data.today?.date.slice(0,7);
  const empty = items.length || current && data.today || data.warnings?.length ? '' :
    data.pending ? '<p class="muted hdy-wait">正在读日记…</p>' :
    `<p class="dj-empty">${month === 'none' ? '没有没日期的日记' : '这个月没有日记'}</p>`;
  return (current ? todayRow(data.today, view) + (data.revisit || '') : '') + `<div class="dj-tl">${rows}</div>` + empty + more(data) + retryLine(data);
}

// ---- 某一天 ----
function dayHead(view, data) {
  const {date, today} = view, now = date === today;
  // 今年的只写月.日，手机上一行放得下。
  const year = date && date.slice(0,4) !== today.slice(0,4) ? date.slice(0,4) + '.' : '';
  const label = date ? `${year}${date.slice(5,7)}.${date.slice(8)} <small>${now ? '今天' : week(date)}</small>` : '没日期';
  const nav = date ? `<button class="dj-icon" data-dj="day" data-date="${shiftDate(date,-1)}" aria-label="前一天">‹</button>
    <button class="dj-icon" data-dj="day" data-date="${shiftDate(date,1)}" aria-label="后一天"${now ? ' disabled' : ''}>›</button>` : '';
  const menu = data.dayMenu ? `<button class="dj-icon" data-dj="daymenu" ${tipAttrs('更多')}>${dots}</button>` : '';
  const backLabel = view.trail?.fromCalendar ? '回到日历' : '回到列表';
  return `<div class="dj-dayhead"><button class="dj-icon dj-back" data-dj="back" ${tipAttrs(backLabel)}>${icon('arrow',20)}</button>
    <strong>${label}</strong><span class="dj-sp"></span>${menu}${nav}</div>`;
}
function playButton(item, index) {
  const duration = item.duration_ms ? audioTime(item.duration_ms) : '';
  const name = item.title || '原声';
  return `<button class="dj-play" data-dj="play" data-index="${index}" aria-label="播放 ${e(name)}">
    <i>${icon('play',14)}</i><b>${e(name)}</b><em>${duration}</em><small></small><span class="rl-bar" hidden><i></i><b></b></span></button>`;
}
function blockHtml(block) {
  if (block.image) return `<img src="${e(block.image)}" alt="${e(block.alt || '')}" loading="lazy" decoding="async">`;
  if (block.heading) return `<h3>${e(block.heading)}</h3>`;
  return `<p>${e(block.text)}</p>`;
}
// 每日录音的整理版：时间旁标「录音总结」默认展开；原文一个字不少，折在带箭头的「录音原文」折叠行里，展开后左侧加细竖线。
const NOTES_META = /^(?:网站)?(?:当天)?碎碎念汇总$/;
// 日记分成几块（2026-12-23 主人）：一句话总结、录音总结、录音原文、碎碎念、心灵交流。每块一条粗分界线加标题，点标题收起或展开。
// 都默认打开；录音原文那块打开的是录音本身，文字仍折在「看原文」里。收起过的由 diary-controller 画完再收（和「看原文」一样），
// 不写进这里的 HTML：不然收一块就整页重画，暂停着的录音会回到开头。
function block(name, title, html) {
  if (!html) return '';
  return `<details class="dj-block" data-block="${name}" open><summary><h2>${title}</h2></summary>
    <div class="dj-block-body">${html}</div></details>`;
}
function summaryRow(segment, label) {
  return `<section class="dj-seg">${label ? `<div class="dj-seg-h">${label}</div>` : ''}${renderVoiceSummary(segment.sum)}</section>`;
}
function segmentHtml(segment, key, recordings, label, originalId) {
  const plays = (segment.plays || []).map(index => playButton(recordings[index], index)).join('');
  const menu = segment.meta?.length || segment.edit || segment.recordingIndex !== undefined ?
    `<button class="dj-icon dj-more-btn" data-dj="seg" data-seg="${key}" ${tipAttrs('这一段')}>${dots}</button>` : '';
  const head = label || plays || menu ? `<div class="dj-seg-h">${label}${plays}${menu}</div>` : '';
  const blocks = segment.blocks.map(blockHtml).join('');
  const body = originalId && blocks ?
    `<details class="dj-orig" data-orig="${e(originalId)}"><summary>看原文</summary><div class="dj-orig-body">${blocks}</div></details>` : blocks;
  const style = originalId && blocks && !plays ? 'dj-seg dj-compact-orig' : 'dj-seg';
  return `<section class="${style}">${head}${body}${segment.extra || ''}</section>`;
}

// 先按源顺序固定菜单序号，再只对显示结果分组。每篇重置碎碎念标记，跨篇时仍让所有总结排在所有原文之前。
function orderedDayBody(view, data, parts) {
  const groups = [[],[],[],[]];
  const many = parts.filter(p => p.entry).length > 1;
  let key = 0, voiceCount = 0;
  for (const part of parts) {
    const rows = [[],[],[],[]];
    let notes = false;
    for (const segment of part.segments) {
      const meta = segment.meta || [];
      const voice = isVoiceSegment(segment) || segment.sum || segment.voice !== undefined;
      if (voice || meta.some(m => /^(今?日记|(?:得到大脑)?(?:当天)?语音速记原文)$/.test(m))) notes = false;
      else if (meta.some(m => NOTES_META.test(m))) notes = true;
      else if (segment.blocks.some(b => b.heading)) notes = false;
      const index = key++;
      if (voice) voiceCount++;
      const moved = data.recordings?.[segment.voice ?? segment.recordingIndex]?.day_basis === 'manual';
      const label = (segment.time ? `<time>${e(segment.time)}</time>` : voice ? `<time>第 ${voiceCount} 段</time>` : '') +
        (moved ? '<small class="muted">已改期</small>' : '');
      if (segment.sum) rows[0].push(summaryRow(segment,label));
      const id = voice && !segment.extra ? [view.date,part.entry?.id,index,segment.sumKey || segment.voice].join(':') : '';
      rows[voice ? 1 : notes ? 2 : 3].push(segmentHtml(segment,index,data.recordings || [],label,id));
    }
    let showTitle = !view.date || part.title !== data.meta?.title && many;
    for (const [group,lines] of rows.entries()) {
      if (!lines.length) continue;
      const heading = part.entry && part.title && showTitle ?
        `<h2 class="dj-etitle">${e(part.title)}</h2>` : '';
      showTitle = false;
      const html = lines.join('');
      groups[group].push(part.entry ? `<article data-entry="${e(part.entry.id)}">${heading}${html}</article>` : html);
    }
  }
  const [sums, originals, notes, rest] = groups.map(group => group.join(''));
  // 只有正文的旧日记不分块，照原样一篇读下来。正文还在路上时也先不分，免得「正在读」单独占一块。
  const whole = data.entries?.some(item => item.waiting) || !(sums || originals || notes);
  return block('sum','录音总结',sums) + block('voice','录音原文',originals) + block('notes','碎碎念',notes) +
    (whole ? rest : block('other','其他日记内容',rest));
}
// 存好了整理版、而且编号和现在的原文对得上，才显示整理版；改过字、还没整理好的照旧显示原文。
function summed(segment, sections, key) {
  const sum = key && cleanSections(sections);
  return sum ? Object.assign(segment, {sum, sumKey:key}) : segment;
}
const withVoices = (segments, voices) => voices ? segments.map(segment => {
  if (!isVoiceSegment(segment)) return segment;
  const key = voiceKey(segmentText(segment));
  return summed(segment, key && voices[key], key);
}) : segments;
export function audioTime(ms) {
  const s = Math.floor((ms || 0) / 1000);
  return Math.floor(s/60) + ':' + String(s%60).padStart(2,'0');
}
// 没转好的录音要说清楚，按钮留在原处：这是出错，不收进「⋯」。
function voiceProblem(item, index) {
  const {confirmation, transcript, status} = item;
  const label = recordingMessage(item.status_label);
  if (status === 'failed' || confirmation) {
    const partial = confirmation === 'partial';
    const warning = partial ? '可能没转全' : confirmation ? '可能没录到说话' : label || '没转成文字';
    const action = confirmation && item.segments ? `<button class="dj-btn" data-dj="confirm" data-index="${index}">
      ${partial || transcript ? '确实就这些' : '只保留原声'}</button>` : '';
    return `<p class="dj-warn" role="status"><b>${e(warning)}</b>，暂未写入日记。${canPlay(item) ? '请先回听。' : ''}</p>
      <div class="dj-links">${action}<button class="dj-btn" data-dj="transcribe" data-index="${index}">重试转文字</button></div>`;
  }
  return '';
}
// 这条录音的文字还要不要单独显示：已经写进日记正文的就不再显示一遍。
function voiceShown(item, entries, now) {
  if (item.id.startsWith('archive:')) return false;
  const {transcript, status, confirmation} = item;
  if (status === 'failed' || confirmation) return true;
  if (status === 'transcribing' || status === 'recording') return true;
  if (entries.length && !(now && item.audio_store !== 'drive')) {
    // 早晨归档后才确认的原话，在下一次更新之前仍然能看见。正文还没读到的篇先不比，等它回来再判。
    if (status !== 'done' || !transcript || entries.some(row => typeof row.body === 'string' &&
      (row.body.replaceAll('\\u002d','-').includes(item.id) || diaryText(row.body).includes(transcript.trim())))) return false;
  }
  return true;
}
const voiceSource = item => ({app:'手机 App', web:'网页', desktop:'桌面端'}[item.source] || sourceOf(item));
const startMs = item => typeof item.started_at === 'number' ? item.started_at : Date.parse(item.started_at || '') || 0;
const plainTime = time => time.slice(0,5);

// ---- 归档里的旧录音（得到大脑的语音速记）：写进这天日记的认出来挂原声，没写的单独一段 ----
// 认法见 shared/diary-voice.mjs 的 writtenVoice（原文或整理稿一半以上在正文里找得到），网站排整理也用它。
const voiceTexts = item => [item.transcript, item.organized].filter(text => typeof text === 'string' && text.trim());
// 网站给了原文这一栏（text=1）才算知道写没写过。旧网站没给的，照旧只挂原声。
const archiveText = item => item.id.startsWith('archive:') && Object.hasOwn(item, 'transcript');
// 一天只认一次：重画、放录音都不重算。按日记那几篇的编号、指纹和这条录音记着。
const writtenMemo = new WeakMap();
function writtenSegment(item, segments, sign) {
  if (writtenMemo.get(item)?.sign !== sign) writtenMemo.set(item, {sign, at:writtenVoice(voiceTexts(item), segments.map(segmentText))});
  return segments[writtenMemo.get(item).at];
}
// 没写进日记的旧录音：单独一段，有整理版显示整理版（原文折在「原文」里），没有就显示原文。只读，不能改字。
function archiveSegment(item, index) {
  const text = (item.transcript || item.organized || '').trim();
  const segment = {time:'', meta:['录音 · ' + voiceSource(item)], blocks:text ? text.split(/\n\s*\n/).map(line => ({text:line})) : [],
    extra:'', voice:index, edit:'', plays:[]};
  const summary = item.voice_summary, key = summary?.key && item.transcript ? voiceKey(item.transcript) : '';
  return key && key === summary.key ? summed(segment, summary.sections, key) : segment;
}

/** 把这一天的正文、录音、打字稿排成一段一段。plays 是这段旁边要放的原声（data.recordings 里的序号）。 */
export function daySegments(data, now) {
  const {entries = [], recordings = [], input} = data;
  const parts = [];
  for (const entry of entries) {
    const title = diaryHeading(entry.title);
    const state = entry.waiting ? '<p class="muted hdy-wait">正在读正文…</p>' :
      entry.missing ? '<p class="muted">这篇正文还没存到手机里，连上网再看。</p>' : '';
    const local = entry.mark?.startsWith('local_') && entry.id.startsWith('local_');
    const segments = local && !state ? [{time:'',meta:[],blocks:[{text:readingBody(entry.body)}],
      extra:`<p class="muted">助理提交 · 原件未核实 <button class="dj-btn" data-dj="withdraw-body" data-date="${
        e(entry.date)}" data-id="${e(entry.id.slice(6))}">撤回副本</button></p>`}] :
      state ? [{time:'', meta:[], blocks:[], extra:state}] : withVoices(diarySegments(readingBody(entry.body), title), entry.voices);
    parts.push({entry, title, segments});
  }
  // 旧录音写没写进日记，要等这天的正文都到手再认，免得正文还在路上时先单列一遍、读完又收回去。
  const written = new Map(), settled = entries.every(entry => !entry.waiting);
  const entrySegments = parts.flatMap(part => part.segments);
  const sign = entries.map(entry => entry.id + ':' + (entry.mark ?? '') + ':' + (entry.body?.length ?? '-')).join('|');
  recordings.forEach((item, index) => {
    if (settled && archiveText(item) && voiceTexts(item).length) {
      const segment = writtenSegment(item, entrySegments, sign);
      if (segment) {
        written.set(index, segment);
        const summary = item.voice_summary;
        if (!segment.sum && summary?.key && voiceKey(item.transcript) === summary.key) summed(segment, summary.sections, summary.key);
      }
    }
  });
  // 已经写进正文的站内录音仍从对应段落操作，不依赖是否有可播放的音频。
  recordings.forEach((item, index) => {
    if (item.mode !== 'diary' || !item.transcript || item.id.startsWith('archive:') || voiceShown(item,entries,now)) return;
    const segment = entrySegments.find(row => segmentText(row).includes(item.transcript.trim()));
    if (segment && segment.recordingIndex === undefined) {
      segment.recordingIndex = index;
    }
  });
  const voices = [];
  recordings.forEach((item, index) => {
    if (archiveText(item)) {
      if (settled && !written.has(index)) voices.push({start:Number.MAX_SAFE_INTEGER, index, segment:archiveSegment(item, index)});
      return;
    }
    if (!voiceShown(item, entries, now)) return;
    const busy = item.status === 'transcribing' || item.status === 'recording';
    const text = busy ? '' : item.transcript || item.preview || '';
    const problem = voiceProblem(item, index);
    const blocks = text ? text.trim().split(/\n\s*\n/).map(line => ({text:line})) : [];
    const extra = busy ? `<p class="muted hdy-wait">${e(recordingMessage(item.status_label) || '正在转成文字…')}</p>` : problem ||
      (!text ? '<p class="muted">等待转文字</p>' : '');
    const segment = {time:voiceTime(item), meta:['录音 · ' + voiceSource(item)], blocks, extra,
      voice:index, edit:editableVoice(item) ? 'transcript' : '', plays:[]};
    const summary = item.voice_summary, key = text && !extra && summary?.key ? voiceKey(text) : '';
    voices.push({start:startMs(item), index, segment:key === summary?.key ? summed(segment, summary.sections, key) : segment});
  });
  voices.sort((a,b) => a.start - b.start);
  const loose = voices.map(row => row.segment);
  if (input?.text?.trim()) loose.push({time:'', meta:['打字写的'], blocks:input.text.trim().split(/\n\s*\n/).map(line => ({text:line})), edit:'type', plays:[]});
  if (loose.length) parts.push({entry:null, title:'', segments:loose});
  // 原声放到对应那段旁边：自己那段（旧录音写进日记的，就是写着它的那段） → 时间对得上的那段 → 这天第一段。
  const all = parts.flatMap(part => part.segments);
  recordings.forEach((item, index) => {
    if (!canPlay(item) || archiveText(item) && !settled) return;
    const own = all.find(segment => segment.voice === index) || written.get(index);
    const time = startMs(item) ? voiceTime({started_at:startMs(item)}) : (item.title || '').match(/\d{1,2}:\d{2}/)?.[0]?.padStart(5,'0');
    const target = own || (time && all.find(segment => segment.time && plainTime(segment.time) === time)) || all[0];
    if (target) (target.plays ||= []).push(index);
    else parts.push({entry:null, title:'', segments:[{time:time || '', meta:[], blocks:[], plays:[index]}]});
  });
  return parts;
}
function heartDialogue(items = []) {
  return block('heart','心灵交流',items.map(({title,text}) =>
    `<article class="dj-heart-entry">${title ? `<h3>${e(title)}</h3>` : ''}<p>${e(text)}</p></article>`).join(''));
}
// 一句话总结今天：还没写、又有内容可看时给一个按钮，点了才请 AI 写；写好了只显示那句话，「重写」收在这天右上角的「⋯」里（2026-12-23 主人）。
export function dayLineBlock(line) {
  if (!line || !line.text && !line.canWrite) return '';
  const main = line.text ? `<p>${e(line.text)}</p>${line.busy ? '<p class="hdy-wait" role="status">正在重写…</p>' : ''}` :
    `<button class="btn small" data-dj="line-write"${line.busy ? ' disabled' : ''}>${line.busy ? '正在写…' : '让 AI 写一句'}</button>`;
  return block('line','一句话总结',`<div class="dj-line">${main}
    ${line.error ? `<p class="dj-warn" role="alert">${e(line.error)}</p>` : ''}</div>`);
}
/** 「⋯」里那一项：写过一句的那天才有，正在写时不放。每点一次就请求一次 AI，写明白。 */
export function dayLineRow(line) {
  if (!line?.text || line.busy) return null;
  return line.canWrite ? {label:'重写一句话总结（请求一次 AI）', icon:'refresh'} : {note:'暂时不能重写一句话总结：这天的内容没读齐，或者太少。'};
}
// 除了标题分数那一行和「一句话总结」，这一天的其余部分。这些都没变，才可以只换那两处（diary-controller 的 onlyParts）。
// 一天有好几篇时，和当天标题同名的那篇不重复写小标题，所以改标题也可能动到这里。
export function dayRest(view, data) {
  const now = view.date === view.today;
  // 日记只保留原来的录音总结、原文和回听，不另开助理稿。
  const content = orderedDayBody(view, data, data.parts || daySegments(data, now)) + heartDialogue(data.heart);
  const emptyMessage = data.pending ? `<p class="muted hdy-wait">${now ? '正在看今天写过的内容…' : '正在看这天有没有内容…'}</p>` :
    `<p class="dj-empty">${now ? '今天还没录' : '这天还没有日记'}</p>`;
  // 一句话先到、录音还在路上：照样说「正在看」，免得像是这天只有这一句。
  const empty = !content.trim() && (data.pending || !dayLineBlock(data.line)) && !data.heartUnavailable && !data.warnings?.length ? emptyMessage : '';
  // 离线功能转发时，没有 crossorigin 的音频请求会丢掉 Range，分块播放就打不开。
  const player = (data.recordings || []).some(canPlay) ? '<audio crossorigin="anonymous" preload="none"></audio>' : '';
  const readIssue = data.heartUnavailable ? '<p class="muted">心灵交流暂未读到。<button class="btn small" data-dj="heart-retry">重试</button></p>' : '';
  return [dayHead(view, data), content + empty + readIssue, player + retryLine(data)];
}
export function diaryDay(view, data) {
  const [head, read, tail] = dayRest(view, data);
  return head + (view.date && data.meta ? metaLine(view.date, data.meta, view) : '') + `<div class="dj-read">${dayLineBlock(data.line)}${read}</div>${tail}`;
}

// ---- 搜索 ----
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
const heading = (title, hint='', extra='') => `<div class="dj-h"><b>${e(title)}</b><small>${e(hint)}</small>${extra}</div>`;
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

// ---- 选年月：底部弹出两个滚轮 ----
export function pickerSheet({years, year, month, hasUndated}) {
  const yearList = [...years, ...(hasUndated ? ['没日期'] : [])];
  const col = (name, list, on, label) => `<div class="dj-wheel" data-wheel="${name}" role="listbox" aria-label="${label}" tabindex="0">
    <div class="dj-wheel-pad"></div>${list.map(([value,text]) =>
      `<div class="dj-wheel-item${value === on ? ' is-on' : ''}" role="option" data-value="${e(value)}"
        aria-selected="${value === on}">${e(text)}</div>`).join('')}
    <div class="dj-wheel-pad"></div></div>`;
  return `<div class="dj-sheet-back" data-dj="unpick"></div><div class="dj-sheet-box" role="dialog" aria-modal="true" aria-label="按时间查看">
    <div class="dj-sheet-h"><b>按时间查看</b><button class="dj-icon" data-dj="unpick" ${tipAttrs('关闭')}>${icon('close',20)}</button></div>
    <div class="dj-wheels"><div class="dj-wheel-mark" aria-hidden="true"></div>
      ${col('year', yearList.map(y => [y, y === '没日期' ? y : y + '年']), year, '年')}
      ${col('month', Array.from({length:12},(_,i) => [String(i+1).padStart(2,'0'), (i+1) + '月']), month, '月')}</div>
    <div class="dj-sheet-f">
      <button class="dj-btn" data-dj="recentmonths">最近30天</button>
      <button class="dj-btn" data-dj="allmonths">全部</button>
      <button class="dj-btn dj-ok" data-dj="pickok">确认</button></div></div>`;
}
