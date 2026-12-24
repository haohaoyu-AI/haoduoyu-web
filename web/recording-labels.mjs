// 长录音的标签：读全部、改一条。贴在哪条录音上由网站记着，这里只留这一页用的一份。
// 同一份回执里还带着「哪几条是导入的」（origins）：登记录音时网站记下的，这里只读不改。
import { api, apiNetwork } from './core/api.mjs';

const COMMON = ['会议', '上课', '采访', '电话', '灵感'];
export const LABEL_MAX = 12, LABELS_PER_RECORDING = 6;
// 改标签前，手上这份要是 5 秒内读的才直接用（连着贴几个不用回回重读）；再旧就先读一遍，免得盖掉别的设备刚贴的。
const LABEL_FRESH_MS = 5000;
let labels = new Map(), labelOrigins = new Map(), loadedFor = '', saves = 0, labelsReadAt = 0, labelsFailedFor = '';
// 这一页自己登记成导入的：网站那份回执还没带上之前先认着，换人就清。
let labelOriginsNoted = new Set();
export const labelsOf = id => labels.get(id) || [];
/** 网站记着是导入的，或这一页刚登记成导入的。没记的一律不算，不猜。 */
export const importedRecording = id => labelOrigins.get(id) === 'import' || labelOriginsNoted.has(id);
export function noteImportedRecording(id) { if (id) labelOriginsNoted.add(id); }
/** 用过的在前（用得多的先），常用的几个补在后面。 */
export function labelChoices() {
  const used = new Map();
  for (const names of labels.values()) for (const name of names) used.set(name, (used.get(name) || 0) + 1);
  return [...new Set([...[...used].sort((a, b) => b[1] - a[1]).map(([name]) => name), ...COMMON])];
}
export function forgetLabels() {
  labels = new Map(); labelOrigins = new Map(); labelOriginsNoted = new Set(); loadedFor = ''; labelsReadAt = 0; labelsFailedFor = '';
}
export async function loadLabels(owner, headers) {
  const before = saves;
  let data;
  try { data = await api('/recordings/labels', { headers, cache: 'no-store', silent: true }); }
  catch (error) { labelsFailedFor = owner; throw error; }
  labelsFailedFor = '';
  if (before !== saves && loadedFor === owner) return; // 读的时候刚贴了一个：这份是旧的，不拿来盖掉
  const fresh = Object.entries(data?.items || {}).filter(([, names]) => Array.isArray(names) && names.length);
  labels = new Map(fresh);
  labelOrigins = new Map(Object.entries(data?.origins || {}));
  loadedFor = owner; labelsReadAt = Date.now();
}
export const labelsReady = owner => loadedFor === owner;
/** 这个人的标签最近一次没读出来（读成功过的旧的那份还留着看，但不拿来改）。 */
export const labelsFailed = owner => labelsFailedFor === owner;
export async function saveLabels(id, names, headers) {
  const saved = await apiNetwork('/recordings/labels', { method: 'PUT', headers, body: { id, labels: names } });
  if (saved?.id !== id || !Array.isArray(saved.labels)) throw new Error('标签没存上，请再试一次');
  saves++;
  if (saved.labels.length) labels.set(id, saved.labels); else labels.delete(id);
  return saved.labels;
}
/** 贴上一个（add）或撕掉一个（remove）。先保证手上这份够新，再在它上面改这一个，整份存回去：
 *  别的设备刚贴的不会被这台的旧名单盖掉。读不出来就不改，原因抛出去。 */
export async function changeLabels(id, { add = '', remove = '' }, owner, headers) {
  if (loadedFor !== owner || labelsFailedFor === owner || Date.now() - labelsReadAt > LABEL_FRESH_MS) {
    try { await loadLabels(owner, headers); }
    catch { throw new Error('标签没读出来，先不改，免得盖掉别处刚贴的。请再试一次'); }
  }
  const own = labelsOf(id), name = String(add || '').trim();
  const next = remove ? own.filter(item => item !== remove) : name && !own.includes(name) ? [...own, name] : own;
  if (next.length > LABELS_PER_RECORDING) throw new Error('一条录音最多 ' + LABELS_PER_RECORDING + ' 个标签');
  if (next.length === own.length && next.every((item, at) => item === own[at])) return own;
  return saveLabels(id, next, headers);
}
