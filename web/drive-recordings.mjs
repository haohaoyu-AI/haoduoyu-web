// Drive 和临时库按完整目录对应。目录编号和网站 UUID 属于两个不同的命名空间。
import {api} from './core/api.mjs';

const archivePath = '/drive-archive/recordings';
export const voiceCategory = '01-语音速记';
export const sourceOf = item => item.source === 'dedao' ? '得到大脑' : '好多鱼';
export const archiveCategory = item => item.category?.replace(/^\d+-/, '') || '录音';

// 只用本条归档返回的播放编号。目录、文件名和数组位置都不能产生播放地址。
const playId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function playableFiles(row) {
  if (!Array.isArray(row?.audio) || typeof row.id !== 'string' || !/^[\w-]+$/.test(row.id)) return [];
  const prefix = '/api/v1' + archivePath + '/' + row.id + '/audio/';
  const files = row.audio.filter(file => typeof file?.url === 'string' && file.url.startsWith(prefix) &&
    playId.test(file.url.slice(prefix.length)));
  return new Set(files.map(file => file.url)).size === files.length ? files : [];
}

export function archiveCard(row) {
  const mode = row.category === voiceCategory ? 'diary' : /^0[23]-/.test(row.category) ? 'long' : 'other';
  const audio = playableFiles(row);
  return {
    ...row, mode, id: 'archive:' + row.id, archiveId: row.id, business_day: row.date,
    status: 'done', audio_store: 'drive', preview: row.snippet, drive_state: 'done',
    audio, audio_count:audio.length, duration_ms:null, status_label:audio.length ? '能听' : '暂无原声'
  };
}
export async function archiveRows(filters, signal) {
  const rows = [];
  let offset = 0;
  do {
    const params = new URLSearchParams({...filters, offset, limit:100});
    const page = await api(archivePath + '?' + params, {signal});
    rows.push(...page.items.map(archiveCard));
    if (!(page.next > offset)) break;
    offset = page.next;
  } while (!signal?.aborted);
  return rows;
}

export function combineRecordings(live, archive) {
  const paths = new Map(archive.map(row => [row.drive_path, row]));
  const items = live.map(item => {
    // 列表只有整条时长，没有每个可播文件的时长。
    if (item.audio_store === 'drive') item = {...item,duration_ms:null};
    const match = item.drive_path && paths.get(item.drive_path);
    if (!match) return item;
    paths.delete(item.drive_path);
    return {...item, archiveAudio:match.audio, archiveId:match.archiveId};
  });
  return [...items, ...paths.values()];
}

export function recordingGroups(days, archive, source, mode) {
  const groups = new Map();
  const labels = new Map(days.map(day => [day.day, day.label]));
  for (const item of combineRecordings(days.flatMap(day => day.items), archive)) {
    if (mode !== 'all' && item.mode !== mode) continue;
    if (source !== 'all' && source !== (item.source === 'dedao' ? 'dedao' : 'haoduoyu')) continue;
    const day = item.business_day || '';
    if (!groups.has(day)) groups.set(day, {day, label:labels.get(day), items:[]});
    groups.get(day).items.push(item);
  }
  return [...groups.values()].sort((a,b) => b.day.localeCompare(a.day));
}

// 移走的音频不再请求临时库。只接受这条归档的同站播放地址，绝不把目录名拼成媒体链接。
export async function resolveRecording(item, options = {}) {
  if (item.id.startsWith('archive:')) {
    const row = await api(archivePath + '/' + encodeURIComponent(item.archiveId), options);
    return withAudio({...archiveCard(row), markdown:row.organized, organized:null, readOnly:true}, row);
  }
  const detail = await api('/recordings/' + encodeURIComponent(item.id), options);
  return resolveRecordingAudio(detail, options, item);
}

// 改名返回的详情只有网站的录音信息，必须按当前目录重新查核准的原声。
export async function resolveRecordingAudio(detail, options, item = {}) {
  if (detail.audio_store !== 'drive') return detail;
  if (!detail.drive_path) return withAudio(detail, null);
  const match = item.archiveAudio && item.drive_path === detail.drive_path
    ? {id:item.archiveId, audio:item.archiveAudio}
    : (await api(archivePath + '?' + new URLSearchParams({drive_path:detail.drive_path}), options)
      .catch(() => null))?.items.find(row => row.drive_path === detail.drive_path);
  return withAudio(detail, match);
}
export function withAudio(detail, row) {
  const files = detail.archiveId && row?.id !== detail.archiveId ? [] : playableFiles(row);
  const original = detail.segments || [];
  // 网站的多文件归档按原 seq 命名为「音频-02」。过滤、重排后不能按数组下标套时间。
  const numbers = files.map(file => Number(/^音频-(\d+)\./.exec(file.name)?.[1]));
  const segments = files.map((file,i) => {
    const name = String(file.name || '');
    const seq = numbers[i];
    const part = files.length === 1 && original.length === 1 && /^音频\./.test(name) ? original[0] :
      seq > 0 && numbers.indexOf(seq) === numbers.lastIndexOf(seq) ? original.find(seg => seg.seq === seq) : null;
    const timed = Number.isSafeInteger(part?.duration_ms) && part.duration_ms > 0;
    return {seq:i+1, url:file.url, sourceStart:timed ? part.start_ms : null,
      duration_ms:timed ? part.duration_ms : null,
      extension:name.match(/\.(mp3|m4a|mp4|webm|ogg|wav|aac|opus)$/i)?.[0] || ''};
  });
  const result = {...detail, segments, driveAudio:!!segments.length};
  if (detail.archiveId) {
    result.audio = files;
    result.audio_count = files.length;
    result.status_label = files.length ? '能听' : '暂无原声';
  }
  placeAudio(result);
  return result;
}

function placeAudio(detail) {
  let total = 0;
  for (const part of detail.segments) {
    part.start_ms = total;
    total += part.duration_ms || 0;
  }
  detail.unknownTiming = detail.segments.some(part => !part.duration_ms);
  detail.duration_ms = !detail.unknownTiming && total > 0 ? total : null;
}
// 纯归档没有分段时长。只在实际播放时补齐，不预读整库，也不把本段时长当作总长。
export function learnDuration(detail, part, seconds) {
  if (!detail?.driveAudio || !part || part.duration_ms || !Number.isFinite(seconds) || seconds <= 0) return;
  part.duration_ms = Math.round(seconds*1000);
  placeAudio(detail);
}
// 整理稿的时间属于原录音。缺失区间和不能定位的时间只显示文字。
export function transcriptMs(detail, ms) {
  if (!canPlay(detail) || detail.unknownTiming) return null;
  if (!detail.driveAudio) return ms;
  const part = detail.segments.find(seg => Number.isFinite(seg.sourceStart) &&
    seg.sourceStart <= ms && ms < seg.sourceStart + seg.duration_ms);
  return part ? part.start_ms + ms - part.sourceStart : null;
}
export function audioSource(detail, segment) {
  if (!segment) return '';
  if (detail.driveAudio) return segment.url || '';
  if (detail.audio_store != null && !['buffer','r2'].includes(detail.audio_store)) return '';
  if (!Number.isSafeInteger(segment.seq) || segment.seq < 1) return '';
  return '/api/v1/recordings/' + encodeURIComponent(detail.id) + '/segments/' + segment.seq + '/audio';
}
export const canPlay = item => !!audioSource(item,item?.segments?.[0]);
export function audioPosition(item, ms) {
  if (!canPlay(item)) return null;
  if (item.unknownTiming) return {index:0,offset:0};
  const target = Math.max(0, Math.min(ms, item.duration_ms || ms));
  const index = Math.max(0, item.segments.findLastIndex(seg => seg.start_ms <= target));
  return {index, offset:Math.max(0, target - (item.segments[index].start_ms || 0))/1000};
}
export const recordingMessage = value => String(value || '').replace(/正在转文字\s*\d+\s*段/g, '正在转文字')
  .replace(/第\s*\d+\s*段|分段|这一?段(?:录音)?/g, '录音');
