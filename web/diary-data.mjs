import {api} from './core/api.mjs';
import {openAccess, openRead, patientRead} from './diary-book.mjs';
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
  return openRead(diaries + '?' + new URLSearchParams({limit:50, ...params}), signal);
}
export async function noteCount(date, signal) {
  const groups = await Promise.all(['life','work'].map(category =>
    api('/note-entries?category=' + category + '&date=' + date, {signal})));
  return groups.reduce((n,group) => n + group.entries.length, 0);
}
async function liveDiaries(date, today, signal) {
  const params = new URLSearchParams({mode:'diary'});
  if (date < shiftDate(today,-29)) params.set('before', shiftDate(date,1));
  const data = await openRead('/recordings?' + params, signal);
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
  return patientRead(stop => archiveRows({...filters, category:voiceCategory}, stop, openAccess), signal);
}

export function recentCards(entries, recordings, today) {
  const rows = entries.filter(item => item.date && item.date < today);
  const known = new Set(rows.map(item => item.date));
  // 昨晚刚录完，Drive 还没生成那天的日记时，也能从前几天打开。
  for (const item of recordings) {
    const date = item.business_day;
    if (!date || date >= today || known.has(date) || item.countOnly) continue;
    known.add(date);
    rows.push({date, title:item.title, summary:item.preview});
  }
  return rows.sort((a,b) => b.date.localeCompare(a.date)).slice(0,10).map(row => ({
    ...row, recordings: recordings.filter(item => item.business_day === row.date).length
  }));
}

// 这一天除了日记原文以外的内容。today 时 months 是「前几天」涉及的月份，用来数录音条数。
// 哪一样没读到就用 kept()（手机里存的那份）顶上，并记进 warnings。
export async function dayData({date, today, months = [], kept}, signal) {
  const warnings = [];
  function optional(request, fallback, message) {
    return request.catch(error => {
      if (signal.aborted) throw error;
      if (message) warnings.push(message);
      return fallback;
    });
  }
  const current = date === today, thisMonth = today.slice(0,7);
  const older = current ? months.filter(month => month !== thisMonth) : [];
  const [live, archive, title, score, input, ...others] = await Promise.all([
    optional(liveDiaries(date, today, signal), null, '网站录音没读出来'),
    optional(archiveVoices(current ? {month:thisMonth} : {date}, signal), [], '归档录音没读出来'),
    current ? optional(openRead('/diary-titles/' + date, signal)) : null,
    current ? optional(openRead('/daily-scores?date=' + date, signal)) : null,
    current ? optional(openRead(inputPath(date), signal), undefined, '打字稿没读出来') : null,
    ...older.map(month => optional(archiveVoices({month}, signal), [], '录音条数没读全'))
  ]);
  // 这次刚读到的目录已带当前许可，不再逐条查。改过日期的录音，归档仍在原来那天，缺的才单独按编号查。
  const dayFolders = new Map(archive.map(row => [row.archiveId,{...row,id:row.archiveId}]));
  const pending = combineRecordings(live || [], archive).filter(item => item.business_day === date);
  const recordings = await Promise.all(pending.map(item => {
    if (item.id.startsWith('archive:')) return withAudio(item, {...item,id:item.archiveId});
    return optional(patientRead(stop => resolveRecording(item, {signal:stop,...openAccess}, dayFolders), signal), item, '有录音详情没读出来');
  }));
  const voices = current ? combineRecordings(live || [], [...archive,...others.flat()]) : [];
  const old = !live || [title,score,input].includes(undefined) ? await kept?.() : null;
  const orOld = (value,key) => value === undefined ? old?.[key] ?? null : value;
  return {title:orOld(title,'title'), score:orOld(score,'score'), input:orOld(input,'input'), warnings:[...new Set(warnings)],
    ...(live ? {recordings, voices} : {recordings:old?.recordings || recordings, voices:old?.voices || voices})};
}
// 今天这页存一份在手机里，下次打开先显示它。归档录音随时可能撤下，文字和播放地址都不存，只留日期用来数条数。
const fromArchive = item => item.id.startsWith('archive:');
export function todayCopy(date, {recordings, voices, title, score, input}, count) {
  return {date, title, score, input, count, recordings:recordings.filter(item => !fromArchive(item)),
    voices:voices.map(item => fromArchive(item) ? {id:item.id, business_day:item.business_day, countOnly:true} :
      {id:item.id, business_day:item.business_day, title:item.title, preview:item.preview})};
}
