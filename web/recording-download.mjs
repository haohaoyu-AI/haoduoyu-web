import {joinM4a, mp3Frame} from './audio-split.mjs';
import {joinWebm} from './recording-webm.mjs';

const extensions = {'audio/mp4':'.m4a','audio/mpeg':'.mp3','audio/wav':'.wav','audio/ogg':'.ogg','audio/webm':'.webm','audio/aac':'.aac'};
const failDownload = message => { throw new Error(message); };

export function downloadParts(detail) {
  return detail.segments.map((part,index) => ({
    ...(part.original || part),
    seq:part.fileSeq ?? part.original?.seq ?? part.seq, index, extension:part.extension
  }));
}

// 播放会把能听的文件从 1 重新编号。是否需要逐段入口，要和录音收尾时的清单比。
export function offerPartDownloads(detail) {
  const [first] = detail.segments;
  if (!first) return false;
  if (detail.segments.length > 1 || first.fileSeq || detail.segment_count > 1 || detail.final_count > 1) return true;
  if (detail.audio_complete === false || detail.final_count === null) return true;
  // 桌面单文件归档没有分段表。播放器测出的时长可能比登记值少几毫秒。
  if (detail.driveAudio && !detail.segment_count && !first.original) return false;
  const part = first.original ?? first;
  const total = detail.driveAudio ? detail.originalDuration : detail.duration_ms;
  return part.seq !== 1 || part.start_ms > 0 || total > part.duration_ms;
}

function orderedParts(detail, parts) {
  const count = detail.final_count ?? (detail.driveAudio && !detail.segment_count ? parts.length : detail.segment_count ?? parts.length);
  if (!Number.isSafeInteger(count) || count < 1 || count > 64 || !parts.length) failDownload('无法确认原声总段数');
  parts.sort((a,b) => a.seq-b.seq);
  const found = new Set(parts.map(p => p.seq));
  if (found.size !== parts.length) failDownload('原声段号重复，请核对分段');
  const missing = Array.from({length:Math.max(count,parts.length)},(_,i) => i+1).filter(n => !found.has(n));
  if (missing.length) failDownload('缺少第 ' + missing.join('、') + ' 段，暂不能完整下载');
  if (count !== parts.length || detail.audio_complete === false || detail.final_count === null ||
      detail.audio_complete == null && !['done','failed','organizing'].includes(detail.status))
    failDownload('录音还未确认传完，当前有 ' + parts.length + ' 段，请稍后重新打开');
  // 仅在云盘有的旧录音没有网站分段表。无序号的单文件可直接取原件。
  if (detail.driveAudio && !detail.segment_count) {
    if (parts.length !== 1 || detail.segments[0].fileSeq) failDownload('归档缺少原始分段清单，请逐段下载');
    return parts;
  }
  let end = 0;
  for (const part of parts) {
    if (detail.driveAudio && !detail.segments[part.index].original) failDownload('第 ' + part.seq + ' 段与归档不匹配');
    if (part.status === 'recording' || part.bytes === 0) failDownload('第 ' + part.seq + ' 段尚未传完');
    if (!Number.isSafeInteger(part.start_ms) || part.start_ms < end || !Number.isSafeInteger(part.duration_ms) || part.duration_ms <= 0)
      failDownload('第 ' + part.seq + ' 段的时间不匹配');
    if (part.start_ms-end > (detail.final_count ? 0 : 2000))
      failDownload('第 '+part.seq+' 段之前缺少原声，请检查分段时间');
    end = part.start_ms + part.duration_ms;
  }
  if (end !== (detail.driveAudio ? detail.originalDuration : detail.duration_ms))
    failDownload('原声总时长不符，请检查第 ' + parts.length + ' 段和末尾是否缺失');
  return parts;
}

// 手机、笔记本切换网络时，保留已校验的片段，等浏览器真正恢复联网后再试。
async function waitForInternet(delay,progress,signal) {
  signal?.throwIfAborted();
  if (globalThis.navigator?.onLine !== false || !globalThis.addEventListener)
    return new Promise((resolve,reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal?.removeEventListener('abort',abort); resolve(); },delay);
      signal?.addEventListener('abort',abort,{once:true});
    });
  progress?.('网络中断，等联网后继续下载…');
  await new Promise((resolve,reject) => {
    const cleanup = () => { clearTimeout(timer); globalThis.removeEventListener('online',online); signal?.removeEventListener('abort',abort); };
    const online = () => { cleanup(); resolve(); };
    const abort = () => { cleanup(); reject(signal.reason); };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('离线超过两分钟，请联网后重试'));
    },120000);
    globalThis.addEventListener('online',online,{once:true});
    signal?.addEventListener('abort',abort,{once:true});
  });
  progress?.('网络已恢复，继续下载…');
}

// Drive 限制每次可读长度。断网只重试当前范围，前面核对过的片段留在本次下载中。
async function fetchRange(url, start, progress, {signal,maxBytes} = {}) {
  for (let attempt=0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      const timeout = globalThis.AbortSignal?.timeout?.(60000);
      const requestSignal = signal && timeout ? globalThis.AbortSignal?.any?.([signal,timeout]) || signal : signal || timeout;
      const response = await fetch(url, {headers:{Range:'bytes='+start+'-'},cache:'no-store',redirect:'error',
        signal:requestSignal});
      if (response.status >= 500) throw new Error();
      // 回听备用路径只允许有上限的内存 Blob；普通原件下载仍沿用原逻辑。
      const total = /^bytes \d+-\d+\/(\d+)$/.exec(response.headers.get('Content-Range'))?.[1];
      if (maxBytes != null && (Number(total) > maxBytes || start + Number(response.headers.get('Content-Length')) > maxBytes)) {
        await response.body?.cancel();
        throw Object.assign(new Error('录音过大，请使用下载原件回听'),{code:'AUDIO_TOO_LARGE'});
      }
      return {response, data:await response.blob()};
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.code === 'AUDIO_TOO_LARGE') throw error;
      if (attempt >= 2) failDownload('网络中断，请联网后重试');
      await waitForInternet(1000 * (attempt+1),progress,signal);
    }
  }
}
export async function wholeAudio(url, expected, progress, options = {}) {
  if (!url) failDownload('找不到原声');
  const chunks = [];
  let size = 0, total = expected, type;
  do {
    const {response,data} = await fetchRange(url,size,progress,options);
    options.signal?.throwIfAborted();
    const mime = data.type.split(';')[0];
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range'));
    if (response.status === 404) failDownload('找不到原声，请重新打开录音');
    if (options.signal && [401,403].includes(response.status))
      throw Object.assign(new Error('请重新登录或确认回听权限'),{status:response.status});
    if (!data.size || !mime.startsWith('audio/') && mime !== 'application/octet-stream' || type && mime !== type)
      failDownload('未取得有效音频');
    if (response.headers.has('Content-Length') && Number(response.headers.get('Content-Length')) !== data.size)
      failDownload('原声没有下载完');
    type = mime;
    if (response.status === 206 && range && +range[1] === size && +range[2] === size+data.size-1) {
      total ??= +range[3];
      if (total !== +range[3]) failDownload('原声大小不符');
    } else if (response.status === 200 && !size && !range) {
      total ??= data.size;
      if (total !== data.size) failDownload('原声没有下载完');
    } else failDownload('原声读取范围不完整');
    if (options.maxBytes != null && total > options.maxBytes) failDownload('录音过大，请使用下载原件回听');
    chunks.push(data);
    size += data.size;
    if (!Number.isSafeInteger(total) || size > total) failDownload('原声大小不符');
  } while (size < total);
  return new Blob(chunks,{type});
}

async function joinFrames(files,type,verify) {
  if (type === 'audio/mp4') return joinM4a(files,verify);
  if (type === 'audio/webm') return joinWebm(files,verify);
  if (type === 'audio/mpeg') {
    // 网站切分的 MP3 只有音频帧，没有各段独立的文件头。
    for (const [i,file] of files.entries()) {
      const view = new DataView(await file.arrayBuffer());
      let duration = 0;
      for (let at=0; at<file.size;) {
        const frame = mp3Frame(view,at);
        if (!frame || at+frame.size > file.size) return;
        at += frame.size;
        duration += frame.ms;
      }
      verify(i,duration);
    }
    return new Blob(files,{type});
  }
  if (type === 'audio/wav') {
    const header = new DataView(await files[0].slice(0,44).arrayBuffer());
    const bodies = [];
    for (const file of files) {
      const view = new DataView(await file.slice(0,44).arrayBuffer());
      if (view.getUint32(0) !== 0x52494646 || view.getUint32(36) !== 0x64617461 ||
          view.getUint32(40,true) !== file.size-44 || [8,12,16,20,24,28,32].some(i => view.getUint32(i) !== header.getUint32(i))) return;
      verify(bodies.length,(file.size-44)*1000/view.getUint32(28,true));
      bodies.push(file.slice(44));
    }
    const size = bodies.reduce((sum,f) => sum+f.size,0);
    header.setUint32(4,size+36,true);
    header.setUint32(40,size,true);
    return new Blob([header,...bodies],{type});
  }
}

// 不能直接复用压缩帧时（如 Safari 分片 MP4），逐段解码为 PCM，避免整小时浮点音频驻留内存。
async function pcmAudio(files, parts) {
  const chunks = [];
  let rate, channels, bytes = 0;
  for (const [i,file] of files.entries()) {
    const audio = await new OfflineAudioContext(1,1,48000).decodeAudioData(await file.arrayBuffer());
    rate = audio.sampleRate;
    channels ||= audio.numberOfChannels;
    if (channels !== audio.numberOfChannels || !audio.length || Math.abs(audio.duration*1000-parts[i].duration_ms)>2000) return;
    const samples = new Int16Array(audio.length*channels);
    for (let c=0;c<channels;c++) {
      const data = audio.getChannelData(c);
      for (let at=0;at<data.length;at++) samples[at*channels+c] = Math.max(-1,Math.min(1,data[at]))*32767;
    }
    chunks.push(new Blob([samples]));
    bytes += samples.byteLength;
  }
  const header = new DataView(new ArrayBuffer(44));
  for (const [at,value] of [[0,0x52494646],[8,0x57415645],[12,0x666d7420],[36,0x64617461]]) header.setUint32(at,value);
  for (const [at,value] of [[4,36+bytes],[16,16],[24,rate],[28,rate*channels*2],[40,bytes]]) header.setUint32(at,value,true);
  for (const [at,value] of [[20,1],[22,channels],[32,channels*2],[34,16]]) header.setUint16(at,value,true);
  return new Blob([header,...chunks],{type:'audio/wav'});
}

export async function prepareAudio(detail,title,source,index,progress) {
  const all = downloadParts(detail), single = index != null;
  const parts = single ? [all[index]] : orderedParts(detail,all);
  const files = [], seen = new Set();
  for (const part of parts) {
    progress('正在核对第 '+part.seq+' 段');
    try {
      const url = source(detail,detail.segments[part.index]);
      if (seen.has(url)) failDownload('原声地址重复');
      seen.add(url);
      const blob = await wholeAudio(url,part.bytes,progress);
      if (part.sha256) {
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()));
        if (Array.from(digest,b => b.toString(16).padStart(2,'0')).join('') !== part.sha256)
          failDownload('原声校验不符');
      }
      files.push(blob);
    } catch (error) { failDownload('第 '+part.seq+' 段：'+error.message); }
  }
  if (!single && detail.audio_bytes && files.reduce((n,f) => n+f.size,0) !== detail.audio_bytes)
    failDownload('原声总大小不符，请检查末尾是否缺段');
  let blob = files[0];
  if (files.length > 1) {
    progress('正在合并原声…');
    const type = blob.type;
    if (!files.every(file => file.type === type)) failDownload('分段格式不一致，请逐段下载');
    let mismatch;
    // 录音计时来自系统时钟，容许编码器预热和启停误差。
    const verify = (i,ms) => {
      if (!Number.isFinite(ms) || Math.abs(parts[i].duration_ms-ms) > 2000) mismatch = parts[i].seq;
    };
    try {
      blob = await joinFrames(files,type,verify) || await pcmAudio(files,parts);
    } catch { blob = null; }
    if (mismatch) failDownload('第 '+mismatch+' 段实际时长不符，请检查原声');
    if (!blob) failDownload('无法安全合并这些原声，请下载原始分段');
  }
  const ext = files.length === 1 && parts[0].extension || extensions[blob.type] || extensions[detail.audio_type] || '.audio';
  const date = detail.started_at ? new Date(detail.started_at+28800000).toISOString().slice(0,10) : detail.business_day;
  return {blob,filename:audioFilename(title,date,ext,single ? parts[0].seq : null)};
}

// 日期只用已确认的录制日期。历史原件没有日期时不猜测，也不采用建议标题中的日期。
export function audioFilename(title,date,ext,part) {
  const safe = (title || '').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').trim().replace(/^\.+/,'').trim() || '录音';
  const name = safe.slice(0,60).replace(/[\uD800-\uDBFF]$/,'');
  const add = /^\d{4}-\d{2}-\d{2}$/.test(date) && !name.includes(date) && !name.includes(date.replaceAll('-',''));
  return [name,add && date,part && '第'+part+'段'].filter(Boolean).join('-')+(ext || '');
}

export async function saveAudio(blob,filename) {
  const app = window.HaoduoyuApp;
  if (app?.audioDownload === true && typeof app.saveAudio === 'function') return app.saveAudio(blob,filename);
  if (app?.version && !window.chrome?.webview) failDownload('请更新安卓 App，或用浏览器打开网站下载');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href),60000);
  return true;
}
