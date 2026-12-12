import {api} from './core/api.mjs';
import {archiveRows, combineRecordings, resolveRecording, voiceCategory, withAudio} from './drive-recordings.mjs';

const diaries = '/drive-archive/diaries';
export const shiftDate = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0,10);
export const inputPath = date => '/diary-inputs/' + date;

export async function reviewDiaryVoice(item,confirm,request=api) {
  const path = '/recordings/' + encodeURIComponent(item.id);
  if (confirm) return request(path + '/confirm',{method:'POST'});
  let detail = await request(path);
  if (detail.status !== 'failed') return detail;
  const parts = detail.segments.filter(part => part.status === 'failed' ||
    ['可能没转全','没听到说话','可能没录到说话'].includes(part.error));
  // 整条录音字数太少时，单次识别本身可能没有报错。
  const targets = parts.length ? parts : detail.confirmation === 'content' ? detail.segments : [];
  if (!targets.length) return request(path + '/retry',{method:'POST'});
  for (const part of targets) {
    detail = await request(path + '/retry/' + part.seq,{method:'POST'});
    if (detail.status === 'done') break;
  }
  return detail;
}

export async function diaryList(params, signal) {
  return api(diaries + '?' + new URLSearchParams({limit:50, ...params}), {signal});
}
async function allEntries(params, signal) {
  const items = [];
  let offset = 0;
  do {
    const result = await diaryList({...params, limit:100, offset}, signal);
    items.push(...result.items);
    if (!(result.next > offset)) break;
    offset = result.next;
  } while (!signal.aborted);
  return items;
}
export async function monthData(year, month, signal) {
  const [calendar, items] = await Promise.all([
    api(diaries + '/months?year=' + year, {signal}), allEntries({month}, signal)
  ]);
  return {...calendar, items};
}
async function noteCount(date, signal) {
  const groups = await Promise.all(['life','work'].map(category =>
    api('/note-entries?category=' + category + '&date=' + date, {signal})));
  return groups.reduce((n,group) => n + group.entries.length, 0);
}
async function liveDiaries(date, today, signal) {
  const params = new URLSearchParams({mode:'diary'});
  if (date < shiftDate(today,-29)) params.set('before', shiftDate(date,1));
  const data = await api('/recordings?' + params, {signal});
  return data.days.flatMap(day => day.items);
}
// 今天刚说或写的内容还没有进 Drive，搜索时也能点回当天。
export function todayHit(data,date,query) {
  if (!data || !query || data.entries.length) return null;
  const title = data.title?.title || '';
  const text = [data.input?.text, ...data.recordings.map(row => row.transcript)].filter(Boolean).join('\n');
  if (!text) return null;
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0 && !title.toLowerCase().includes(query.toLowerCase())) return null;
  return {date, title, score:data.score?.score, snippet:text.slice(Math.max(0,at-36),at+query.length+52)};
}
function archiveVoices(filters, signal) {
  return archiveRows({...filters, category:voiceCategory}, signal);
}

export function recentCards(entries, recordings, today) {
  const rows = entries.filter(item => item.date && item.date < today);
  const known = new Set(rows.map(item => item.date));
  // 昨晚刚录完，Drive 还没生成那天的日记时，也能从前几天打开。
  for (const item of recordings) {
    const date = item.business_day;
    if (!date || date >= today || known.has(date)) continue;
    known.add(date);
    rows.push({date, title:item.title, summary:item.preview});
  }
  return rows.sort((a,b) => b.date.localeCompare(a.date)).slice(0,10).map(row => ({
    ...row, recordings: recordings.filter(item => item.business_day === row.date).length
  }));
}

export async function dayData({date, today, id}, signal) {
  const warnings = [];
  function optional(request, fallback, message) {
    return request.catch(error => {
      if (signal.aborted) throw error;
      if (message) warnings.push(message);
      return fallback;
    });
  }
  const readEntry = item => api(diaries + '/' + encodeURIComponent(item.id), {signal});
  if (!date) return {entries:[await readEntry({id})], recordings:[], warnings};
  const current = date === today;
  const [entries, recent, live, archive, count, title, score, input] = await Promise.all([
    optional(allEntries({date}, signal).then(rows => Promise.all(rows.map(readEntry))), [], '日记原文没读出来'),
    current ? optional(diaryList({limit:15}, signal), null, '前几天的日记没读出来') : null,
    optional(liveDiaries(date, today, signal), [], '网站录音没读出来'),
    optional(archiveVoices(current ? {month:today.slice(0,7)} : {date}, signal), [], '归档录音没读出来'),
    optional(noteCount(date, signal), null),
    current ? optional(api('/diary-titles/' + date, {signal}), null) : null,
    current ? optional(api('/daily-scores?date=' + date, {signal}), null) : null,
    current ? optional(api(inputPath(date), {signal}), null, '打字稿没读出来') : null
  ]);
  // 这次刚读到的目录已带当前许可，不再逐条查。改过日期的录音，归档仍在原来那天，缺的才单独按编号查。
  const dayFolders = new Map(archive.map(row => [row.archiveId,{...row,id:row.archiveId}]));
  const pending = combineRecordings(live, archive).filter(item => item.business_day === date);
  const recordings = await Promise.all(pending.map(item => {
    if (item.id.startsWith('archive:')) return withAudio(item, {...item,id:item.archiveId});
    return optional(resolveRecording(item, {signal}, dayFolders), item, '有录音详情没读出来');
  }));
  let cards = [];
  if (recent) {
    const months = [...new Set(recent.items.filter(item => item.date < today && item.date)
      .slice(0,10).map(item => item.date.slice(0,7)))];
    const older = await Promise.all(months.map(month => month === today.slice(0,7) ? archive :
      optional(archiveVoices({month}, signal), [], '录音条数没读全')));
    cards = recentCards(recent.items, combineRecordings(live, older.flat()), today);
  }
  return {entries, recordings, cards, count, title, score, input, warnings:[...new Set(warnings)]};
}
