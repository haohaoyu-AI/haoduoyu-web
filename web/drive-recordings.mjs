// Drive 和临时库按完整目录对应。目录编号和网站 UUID 属于两个不同的命名空间。
import {api} from './core/api.mjs';

const archivePath = '/drive-archive/recordings';
export const voiceCategory = '01-语音速记';
export const sourceOf = item => item.source === 'dedao' ? '得到大脑' : '好多鱼';
export const archiveCategory = item => item.category?.replace(/^\d+-/, '') || '录音';

export function archiveCard(row) {
  const mode = row.category === voiceCategory ? 'diary' : /^0[23]-/.test(row.category) ? 'long' : 'other';
  return {
    ...row, mode, id: 'archive:' + row.id, archiveId: row.id, business_day: row.date,
    status: 'done', audio_store: 'drive', preview: row.snippet, drive_state: 'done',
    status_label: row.audio?.length ? '能听' : '暂无原声'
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
  if (detail.audio_store !== 'drive' || !detail.drive_path) return detail;
  const match = item.archiveAudio?.length && item.drive_path === detail.drive_path
    ? {id:item.archiveId, audio:item.archiveAudio}
    : (await api(archivePath + '?' + new URLSearchParams({drive_path:detail.drive_path}), options)
      .catch(() => null))?.items.find(row => row.drive_path === detail.drive_path);
  return match ? withAudio(detail, match) : detail;
}
export function withAudio(detail, row) {
  const files = row.audio || [];
  if (!files.length || !/^[\w-]+$/.test(row.id) ||
      files.some((file, i) => file.url !== '/api/v1' + archivePath + '/' + row.id + '/audio/' + i)) return detail;
  const timing = detail.segments?.length === files.length ? detail.segments : [];
  const segments = files.map((file,i) => ({
    start_ms:0, ...timing[i], seq:i+1, url:file.url,
    extension:file.name?.match(/\.(mp3|m4a|mp4|webm|ogg|wav|aac|opus)$/i)?.[0] || ''
  }));
  return {...detail, segments, driveAudio:true, unknownTiming:files.length > 1 && !timing.length};
}
export function audioSource(detail, segment) {
  if (detail.driveAudio) return segment.url;
  if (detail.audio_store != null && !['buffer','r2'].includes(detail.audio_store)) return '';
  return '/api/v1/recordings/' + encodeURIComponent(detail.id) + '/segments/' + segment.seq + '/audio';
}
export const recordingMessage = value => String(value || '').replace(/正在转文字\s*\d+\s*段/g, '正在转文字')
  .replace(/第\s*\d+\s*段|分段|这一?段(?:录音)?/g, '录音');
