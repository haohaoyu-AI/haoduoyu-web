import {api} from './core/api.mjs';
import {archiveAllowed, openAccess, openRead, patientRead} from './diary-book.mjs';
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
async function liveDiaries(date, today, signal) {
  const params = new URLSearchParams({mode:'diary'});
  if (date < shiftDate(today,-29)) params.set('before', shiftDate(date,1));
  const data = await openRead('/recordings?' + params, signal);
  return data.days.flatMap(day => day.items);
}
// 今天刚说或写的内容还没有进 Drive，搜索时也能点回当天。
export function todayHit(data,date,query) {
  if (!data || !query || data.entries.length) return null;
  const title = data.meta?.title || '';
  const text = [data.input?.text, ...data.recordings.map(row => row.transcript)].filter(Boolean).join('\n');
  if (!text && !title) return null;
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0 && !title.toLowerCase().includes(query.toLowerCase())) return null;
  return {date, title, score:data.meta?.score ?? null, snippet:text.slice(Math.max(0,at-36),at+query.length+52)};
}
// 那天的语音速记连原文一起要（text=1）：日记正文里没写的旧录音要单独显示原文，写过的要认出是哪一段、原声放那段旁边。
function archiveVoices(filters, signal) {
  return patientRead(stop => archiveRows({...filters, category:voiceCategory, text:1}, stop, openAccess), signal);
}

// 这一天除了日记原文以外的内容：录音，今天还有打字稿。分数和小标题由 diary-meta.mjs 单独读。
// 哪一样没读到就用 kept()（手机里存的那份）顶上，并记进 warnings。
export async function dayData({date, today, kept}, signal) {
  const warnings = [];
  function optional(request, fallback, message) {
    return request.catch(error => {
      if (signal.aborted) throw error;
      if (message) warnings.push(message);
      return fallback;
    });
  }
  const current = date === today;
  const [live, archive, input] = await Promise.all([
    optional(liveDiaries(date, today, signal), null, '网站录音没读出来'),
    archiveAllowed() ? optional(archiveVoices({date}, signal), [], '归档录音没读出来') : [],
    current ? optional(openRead(inputPath(date), signal), undefined, '打字稿没读出来') : null
  ]);
  // 这次刚读到的目录已带当前许可，不再逐条查。改过日期的录音，归档仍在原来那天，缺的才单独按编号查。
  const dayFolders = new Map(archive.map(row => [row.archiveId,{...row,id:row.archiveId}]));
  // 归档里网站自己的录音，只认和网站那条对上了的（合进那条显示）。对不上的多半是桌面端随手记，或者改过日子、
  // 已经在新那天显示了，都不进这天的日记。
  const pending = combineRecordings(live || [], archive)
    .filter(item => item.business_day === date && !(item.id.startsWith('archive:') && item.source !== 'dedao'));
  const recordings = await Promise.all(pending.map(item => {
    if (item.id.startsWith('archive:')) return withAudio(item, {...item,id:item.archiveId});
    return optional(patientRead(stop => resolveRecording(item, {signal:stop,...openAccess}, dayFolders), signal), item, '有录音详情没读出来');
  }));
  const old = !live || input === undefined ? await kept?.() : null;
  return {input:input === undefined ? old?.input ?? null : input, warnings:[...new Set(warnings)],
    recordings:live ? recordings : old?.recordings || recordings, others:live ? otherDays(live, date) : old?.others || []};
}
// 同一次请求里别的日子录的：归档还没生成那天的日记时，列表上也补一行（一天一行，只要日期和开头几个字）。
export function otherDays(live, date) {
  const days = new Map();
  for (const item of live) {
    const day = item.business_day;
    if (!day || day === date || item.countOnly) continue;
    const row = days.get(day) || {date:day, preview:'', busy:false};
    // 列表接口给的是 preview，详情才有 transcript，两样都认。
    const said = (item.preview || item.transcript || '').replace(/\s+/g,' ').trim();
    if (!row.preview && said) row.preview = said.slice(0,90);
    if (item.status === 'transcribing' || item.status === 'recording') row.busy = true;
    days.set(day, row);
  }
  return [...days.values()];
}
// 今天这页存一份在手机里，下次打开先显示它。归档录音随时可能撤下，文字和播放地址都不存。
const fromArchive = item => item.id.startsWith('archive:');
export function todayCopy(date, {recordings, input, others = []}) {
  return {date, input, recordings:recordings.filter(item => !fromArchive(item)).map(({recording_copy,...rest}) => rest), others};
}
