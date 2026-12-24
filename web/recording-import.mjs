// 「导入录音」：选本地文件 → 切段 → 放进待传队列。传上去以后网站照长录音转成文字，转好再自动整理一次。
import { splitAudio } from './audio-split.mjs';
import { voiceOwner } from './recording-hooks.mjs';

const KEY = 'hdy-imported-recordings', KEEP_MS = 7 * 86400000, MAX_FILES = 10;
function readImported() {
  try {
    const rows = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(rows) ? rows.filter(row => row?.id && Date.now() - row.at < KEEP_MS) : [];
  } catch { return []; }
}
const writeImported = rows => { try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch { /* 记不下就不自动整理，还能手动点 */ } };
const nameOf = file => String(file.name || '').replace(/\.[^.]+$/, '').trim() || '导入的录音';
let importing = false;
/** 正在读文件、切段：这时关页面，还没存进这台设备的就没了。 */
export const importBusy = () => importing;
/** 升级前选的、还没登记的那几条：本机这份名单说得清它是导入的（7 天内、还没整理）。 */
export const importedBefore = id => readImported().some(row => row.id === id);
/** keep(parts,title,file) 存进这台设备的待传队列，返回编号；kept() 有存好的以后叫一次。
 *  track（可以不给）：进度窗口用的，一个文件一格。begin(file) 开一格，stored(格,编号,几段) 存好了，failed(格,原因) 没成。 */
export async function importRecordings(files, { keep, kept, say, track }) {
  if (importing) { say('上一批还在处理，稍等一下再导入', true); return; }
  importing = true;
  const failed = [];
  let done = 0;
  try {
    if (files.length > MAX_FILES) { say('一次最多导入 ' + MAX_FILES + ' 个文件', true); return; }
    say(files.length > 1 ? `正在处理 ${files.length} 个文件…` : '正在处理录音…');
    for (const file of files) {
      const slot = track?.begin(file);
      try {
        const parts = await splitAudio(file), id = await keep(parts, nameOf(file), file);
        writeImported([...readImported(), { id, owner: voiceOwner(), at: Date.now() }]);
        track?.stored(slot, id, parts);
        done++;
      } catch (error) {
        track?.failed(slot, error?.message || '没能导入');
        failed.push(nameOf(file) + '：' + (error?.message || '没能导入'));
      }
    }
  } finally { importing = false; }
  if (done) { say(`已导入 ${done} 条，正在上传。传完自动转文字，转好后自动整理`); kept(); }
  if (failed.length) say(failed.join('\n'), true);
}
let tidying = false;
/** 导入的那几条转好文字以后，各自动整理一次。先问一遍网站：已经有整理稿，或自动整理、手机上开过头的，不再花一次钱。
 *  先划掉再请求：结果不明时不会重复请求，还能在详情里手动点。 */
export async function organizeImported(owner, items, { read, organize }) {
  if (tidying) return;
  tidying = true;
  try {
    for (const row of readImported().filter(one => one.owner === owner)) {
      const item = items.find(one => one.id === row.id);
      if (!item || item.localPending || item.status !== 'done' || item.mode !== 'long') continue;
      const fresh = await read(item.id).catch(() => null);
      if (!fresh || fresh.transcript && !fresh.organized && !fresh.organize) continue; // 没连上、进度没读出来：下次读列表时再说
      writeImported(readImported().filter(one => one.id !== row.id));
      if (fresh.organized || fresh.organize?.state !== 'none') continue;
      await organize(item.id, { version: fresh.version, total: fresh.organize.total }).catch(() => {});
    }
  } finally { tidying = false; }
}
