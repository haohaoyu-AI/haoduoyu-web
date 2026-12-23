// 长录音的标签：读全部、改一条。贴在哪条录音上由网站记着，这里只留这一页用的一份。
import { api, apiNetwork } from './core/api.mjs';

const COMMON = ['会议', '上课', '采访', '电话', '灵感'];
export const LABEL_MAX = 12, LABELS_PER_RECORDING = 6;
let labels = new Map(), loadedFor = '', saves = 0;
export const labelsOf = id => labels.get(id) || [];
/** 用过的在前（用得多的先），常用的几个补在后面。 */
export function labelChoices() {
  const used = new Map();
  for (const names of labels.values()) for (const name of names) used.set(name, (used.get(name) || 0) + 1);
  return [...new Set([...[...used].sort((a, b) => b[1] - a[1]).map(([name]) => name), ...COMMON])];
}
export function forgetLabels() { labels = new Map(); loadedFor = ''; }
export async function loadLabels(owner, headers) {
  const before = saves, { items } = await api('/recordings/labels', { headers, cache: 'no-store', silent: true });
  if (before !== saves && loadedFor === owner) return; // 读的时候刚贴了一个：这份是旧的，不拿来盖掉
  labels = new Map(Object.entries(items || {})); loadedFor = owner;
}
export const labelsReady = owner => loadedFor === owner;
export async function saveLabels(id, names, headers) {
  const saved = await apiNetwork('/recordings/labels', { method: 'PUT', headers, body: { id, labels: names } });
  if (saved?.id !== id || !Array.isArray(saved.labels)) throw new Error('标签没存上，请再试一次');
  saves++;
  if (saved.labels.length) labels.set(id, saved.labels); else labels.delete(id);
  return saved.labels;
}
