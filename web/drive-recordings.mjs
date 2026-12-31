// 网站录音只认接口核实后给的归档目录编号 archive_id。目录名、标题、日期都会重复或改动，不能拿来认录音。
import {api} from './core/api.mjs';
import {renderSafeMarkdown} from './core/safe-markdown.mjs';

const archivePath = '/drive-archive/recordings';
export const voiceCategory = '01-语音速记';
export const sourceOf = item => item.source === 'dedao' ? '得到大脑' : '好多鱼';
export const archiveCategory = item => item.category?.replace(/^\d+-/, '') || '录音';

// 只用本条归档返回的播放编号。目录、文件名和数组位置都不能产生播放地址。
const playId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const folderId = value => typeof value === 'string' && /^[\w-]{1,180}$/.test(value);
// 只在归档里有、没对上网站录音的条目。能看能听，不能改名或删除。
const standalone = row => folderId(row?.archiveId) && row.id === 'archive:' + row.archiveId && ['haoduoyu','dedao'].includes(row.source);
// 网站录音对应的归档目录编号。没核实、已删除或只在本机的都没有。
export function linkedFolder(row) {
  // 桌面端随手记等待确认时，网站把它显示成没完成，原声其实已经归档。
  const finished = row?.status === 'done' || row?.confirmation === 'save-note';
  if (finished && typeof row.id === 'string' && row.id && !row.id.startsWith('archive:') && !row.readOnly &&
      !row.deleted_at && !row.localOnly && ['app','desktop','web'].includes(row.source) &&
      (['diary','long'].includes(row.mode) || (row.mode === 'note' && row.source === 'desktop')) &&
      row.drive_state === 'done' && row.audio_store === 'drive' && folderId(row.archive_id)) return row.archive_id;
}
function paired(site,folder) {
  return folder?.source === 'haoduoyu' && (folder.kind == null || folder.kind === 'recording') &&
    folder.category === (site.mode === 'long' ? '02-长录音' : voiceCategory);
}
function approvedUrl(id,url) {
  const prefix = '/api/v1' + archivePath + '/' + id + '/audio/';
  return folderId(id) && typeof url === 'string' && url.startsWith(prefix) && playId.test(url.slice(prefix.length));
}
function playableFiles(row) {
  if (!Array.isArray(row?.audio)) return [];
  const files = row.audio.filter(file => approvedUrl(row.id,file?.url));
  return new Set(files.map(file => file.url)).size === files.length ? files : [];
}

// 得到大脑一条只有一个「音频.mp3」，归档记的总时长就是它的时长，不用等播放器读出来。分成几个文件的说不清每个多长。
function wholeDuration(row,files) {
  const single = row.source === 'dedao' && files.length === 1 && /^音频\.\w+$/.test(files[0].name);
  return single && Number.isSafeInteger(row.duration_ms) && row.duration_ms > 0 ? row.duration_ms : null;
}
export function archiveCard(row) {
  const mode = row.category === voiceCategory ? 'diary' : /^0[23]-/.test(row.category) ? 'long' : 'other';
  const audio = playableFiles(row);
  return {
    ...row, mode, id: 'archive:' + row.id, archiveId: row.id, readOnly:true, business_day: row.date,
    status: 'done', audio_store: 'drive', preview: row.snippet, drive_state: 'done',
    audio, audio_count:audio.length, duration_ms:wholeDuration(row,audio), status_label:audio.length ? '能听' : '暂无原声'
  };
}
export async function archiveRows(filters, signal, options, budget) {
  // 翻页时目录可能刚好增减，同一编号会出现两次，只留一张卡。
  const rows = new Map();
  let offset = 0;
  do {
    const params = new URLSearchParams({...filters, offset, limit:100});
    const page = await api(archivePath + '?' + params, {...options,signal,cache:'no-store'});
    for (const row of page.items) rows.set(row.id,archiveCard(row));
    if (!(page.next > offset)) break;
    if (budget && --budget.remaining <= 0) { budget.partial = true; break; }
    offset = page.next;
  } while (!signal?.aborted);
  return [...rows.values()];
}

// 同一编号出现两次就记成 null，说不清是谁的一律不配。
function uniqueBy(rows,key) {
  const map = new Map();
  for (const row of rows) {
    const id = key(row);
    if (id) map.set(id,map.has(id) ? null : row);
  }
  return map;
}
export function combineRecordings(live, archive) {
  const claims = uniqueBy(live,linkedFolder), originals = uniqueBy(live,row => row.id);
  const folders = uniqueBy(archive,row => row.archiveId), merged = new Set();
  const items = live.map(row => {
    if (row.audio_store !== 'drive') return row;
    // 旧列表带着的播放地址不算当前授权。目录不在这次结果里时保留编号，点开再查。
    const {archiveAudio,archiveId,driveAudio,segments,...item} = row;
    item.duration_ms = null;
    const id = linkedFolder(row), folder = folders.get(id);
    if (!id || !originals.get(row.id) || !claims.get(id) || folder === null ||
        (folder && (!standalone(folder) || !paired(row,folder)))) delete item.archive_id;
    else if (folder) merged.add(folder);
    return item;
  });
  return [...items,...archive.filter(row => !merged.has(row))];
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
export async function resolveRecording(item, options = {}, dayFolders) {
  if (item.id.startsWith('archive:')) {
    if (!standalone(item)) throw new Error('这条归档暂时无法查看');
    const row = await api(archivePath + '/' + encodeURIComponent(item.archiveId), {...options,cache:'no-store'});
    if (row?.id !== item.archiveId || row.source !== item.source) throw new Error('这条归档已更新，请重新打开');
    return withAudio({...archiveCard(row), markdown:row.organized, organized:null, readOnly:true}, row);
  }
  const detail = await api('/recordings/' + encodeURIComponent(item.id), {...options,cache:'no-store'});
  if (detail?.id !== item.id) throw new Error('这条录音已更新，请重新打开');
  if (detail.deleted_at) throw new Error('这条录音在最近删除里');
  return resolveRecordingAudio(detail, options, item, dayFolders);
}

// 只认网站这次回执里的编号，再按编号查当前许可。before 是页面上原来那条：
// 它可能早于归档完成，没有编号不要紧；编号前后不同就说不清，宁可不放。
export async function resolveRecordingAudio(detail, options, before, dayFolders) {
  if (detail.audio_store !== 'drive') return detail;
  const id = linkedFolder(detail), previous = linkedFolder(before);
  if (!id || (previous && previous !== id)) return withAudio(detail,null);
  const folder = dayFolders?.get(id) ||
    await api(archivePath + '/' + encodeURIComponent(id), {...options,cache:'no-store'}).catch(() => null);
  return withAudio(detail, folder);
}
export function withAudio(detail, row) {
  const pure = standalone(detail);
  const valid = pure ? row?.id === detail.archiveId && row.source === detail.source :
    linkedFolder(detail) && row?.id === detail.archive_id && paired(detail,row);
  const files = valid ? playableFiles(row) : [];
  const original = detail.segments || [];
  // 网站的多文件归档按原 seq 命名为「音频-02」。过滤、重排后不能按数组下标套时间。
  const numbers = files.map(file => Number(/^音频-(\d+)\./.exec(file.name)?.[1]));
  const segments = files.map((file,i) => {
    const name = String(file.name || '');
    const seq = numbers[i];
    const part = files.length === 1 && original.length === 1 && /^音频\./.test(name) ? original[0] :
      seq > 0 && numbers.indexOf(seq) === numbers.lastIndexOf(seq) ? original.find(seg => seg.seq === seq) : null;
    const timed = Number.isSafeInteger(part?.duration_ms) && part.duration_ms > 0;
    const whole = pure ? wholeDuration(row,files) : null;
    // 播放序号会重排，下载时单独保留网站原序号和校验信息。
    return {seq:i+1, original:part, fileSeq:seq || null, url:file.url, sourceStart:timed ? part.start_ms : whole && 0,
      duration_ms:timed ? part.duration_ms : whole,
      extension:name.match(/\.(mp3|m4a|mp4|webm|ogg|wav|aac|opus)$/i)?.[0] || ''};
  });
  const result = {...detail, segments, driveAudio:!!segments.length, originalDuration:detail.duration_ms};
  if (pure) {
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
// 得到大脑的整理稿带图片和「跳到几秒」的专用链接，网页打不开。图片去掉，链接只留时间，页面再把时间变成能点的。
export function archiveMarkdown(text) {
  return renderSafeMarkdown((text || '').replace(/!\[[^\]\n]*\]\([^)\n]*\)/g,'')
    .replace(/\[(\d{1,3}:\d{2}(?::\d{2})?)\]\(https?:\/\/getnotes\.seek:\d+\/?\)/g,'[$1]'));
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
  if (!segment || detail?.deleted_at && (detail.driveAudio || detail.audio_store === 'drive')) return '';
  if (detail.driveAudio) return approvedUrl(standalone(detail) ? detail.archiveId : linkedFolder(detail),segment.url) ? segment.url : '';
  if (detail.audio_store != null && !['buffer','r2'].includes(detail.audio_store)) return '';
  if (!Number.isSafeInteger(segment.seq) || segment.seq < 1) return '';
  return '/api/v1/recordings/' + encodeURIComponent(detail.id) + '/segments/' + segment.seq + '/audio';
}
// 归档的声音现去 Google Drive 取，偶尔会慢。等了 4 秒还没出声就说一句，免得以为坏了。
const watched = new WeakSet();
export function announceSlow(audio, say) {
  if (watched.has(audio)) return;
  watched.add(audio);
  let timer = 0;
  const clear = () => { clearTimeout(timer); timer = 0; };
  const wait = () => {
    if (timer || audio.paused) return;
    timer = setTimeout(() => {
      timer = 0;
      const drive = audio.src.includes(archivePath + '/'); // 同一个播放器也会放网站自己的录音
      if (drive && audio.isConnected && !audio.paused && !audio.error && audio.readyState < 3) say('正在从 Google Drive 取声音，稍等一下');
    }, 4000);
  };
  for (const name of ['play','waiting','seeking']) audio.addEventListener(name, wait);
  for (const name of ['playing','pause','error']) audio.addEventListener(name, clear);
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
