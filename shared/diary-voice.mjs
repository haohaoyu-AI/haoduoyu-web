// 日记里的每日录音（「🎙 录音 · 时间」那几段，和网站里录的日记录音）整理成「小标题 + 一行一条要点」。
// 网站服务器和手机用这同一份代码认段落、算编号。编号按内容算，同样的话只整理一次、只花一次钱。
import {diarySegments} from './diary-segments.mjs';

// 长短只数字母和数字。太短的（一两句话）不整理，原样显示；太长的也不整理（目前最长的一段两万多字）。
export const VOICE_MIN = 200;
export const VOICE_MAX = 40000;
// 编号只抹掉空格和换行（搬进 Drive 日记时可能重新断行）。标点、小数点、正负号、百分号都算内容：
// 「1.5万」改成「15万」就是另一段话，旧的整理版不再挂上去。前缀 v2：算法再改就换前缀，旧编号一个也对不上。
const KEY_VERSION = 'v2';
const content = text => String(text || '').normalize('NFC').replace(/\s+/gu, '');
const letterCount = text => text.replace(/[^\p{L}\p{N}]+/gu, '').length;

// cyrb53：同步算的 53 位指纹，手机上两万字也只要零点几毫秒。只用来对上内容，不防人伪造。
function cyrb53(text) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// 页面每重画一次都要认一遍：算过的记住几十段，重画时不再从头算。
const memo = new Map();
/** 一段录音文字的编号；太短、太长、不用整理的返回空串。 */
export function voiceKey(text) {
  const raw = String(text || '');
  if (memo.has(raw)) return memo.get(raw);
  const core = content(raw), size = letterCount(core);
  const key = size < VOICE_MIN || size > VOICE_MAX ? '' : KEY_VERSION + '-' + core.length.toString(36) + '-' + cyrb53(core);
  if (memo.size >= 64) memo.delete(memo.keys().next().value);
  memo.set(raw, key);
  return key;
}
export const isVoiceSegment = segment => (segment.meta || []).some(item => item.startsWith('🎙'));
export const segmentText = segment => segment.blocks.filter(block => block.text).map(block => block.text).join('\n');

/** 一篇日记里要整理的录音段：[{key, text}]；同一段话出现两次只算一次。 */
export function voiceParts(body, title = '') {
  const parts = new Map();
  for (const segment of diarySegments(body, title)) {
    if (!isVoiceSegment(segment)) continue;
    const text = segmentText(segment), key = voiceKey(text);
    if (key && !parts.has(key)) parts.set(key, {key, text});
  }
  return [...parts.values()];
}

// ---- 归档里的旧录音（得到大脑的语音速记）是不是已经写进了那天的日记、写在哪一段 ----
// 旧日记要么照抄原文（新格式的「🎙 录音」段），要么照抄得到大脑的整理稿（旧格式的「## 录音」）。标点、空格、换行都不算。
// 先找整段原样写在哪一段：只在一段里就是那段，几段都有就不猜。没有原样的（改过几个字），按 8 个字一小块（末尾不足 8 个字的
// 也取最后 8 个字一块，开头一样、结尾不同的两条才分得开）看每一段各写了多少：一段里超过一半、而且比别的段都多才算写在那段。
// 认不准就当没写过，单独列出来。网站排整理、手机显示都用这一个认法。
const VOICE_PIECE = 8;
const bareVoiceText = text => String(text || '').normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');
function voicePlace(source, bare) {
  const plain = bareVoiceText(source);
  if (plain.length < VOICE_PIECE) return null;
  const whole = bare.flatMap((text, i) => text.includes(plain) ? [i] : []);
  if (whole.length) return {at:whole.length === 1 ? whole[0] : -1, full:true, share:1};
  const pieces = [];
  for (let i = 0; i + VOICE_PIECE <= plain.length; i += VOICE_PIECE) pieces.push(plain.slice(i, i + VOICE_PIECE));
  if (plain.length % VOICE_PIECE) pieces.push(plain.slice(-VOICE_PIECE));
  const counts = bare.map(text => pieces.filter(piece => text.includes(piece)).length), most = Math.max(0, ...counts);
  if (most * 2 <= pieces.length) return null;
  return {at:counts.indexOf(most) === counts.lastIndexOf(most) ? counts.indexOf(most) : -1, full:false, share:most / pieces.length};
}
/** sources：这条录音的原文、整理稿；texts：那天日记一段一段的文字。返回写着它的那一段的序号，没写过或认不准返回 -1。 */
export function writtenVoice(sources, texts) {
  const bare = texts.map(bareVoiceText), found = sources.map(source => voicePlace(source, bare)).filter(row => row && row.at >= 0);
  const best = found.find(row => row.full) || found.sort((a, b) => b.share - a.share)[0];
  return best ? best.at : -1;
}

const clip = (value, max) => typeof value === 'string' ?
  Array.from(value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('') : '';
// 用带格式标记的一节保存整篇 Markdown，旧客户端仍可按标题、要点读取。
// 回读、归档重导和提交共用同一边界，避免走旧的单条截断规则。
export function markdownSections(text) {
  if (typeof text !== 'string' || !text.trim() || Array.from(text).length > 6000 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return null;
  return [{format:'markdown', title:'录音总结', points:[text]}];
}
export function summaryMarkdown(sections) {
  const first = sections?.[0];
  return sections?.length === 1 && first?.format === 'markdown' && Array.isArray(first.points) &&
    first.points.length === 1 && typeof first.points[0] === 'string' ? first.points[0] : null;
}
/** 旧整理结果只认 [{title, points:[…]}]：多的截掉，空的去掉，一条要点都没有就当没整理。 */
export function cleanSections(value) {
  if (!Array.isArray(value)) return null;
  if (value.some(s => s?.format === 'markdown')) return markdownSections(summaryMarkdown(value));
  const sections = value.slice(0, 8).map(section => ({
    title: clip(section?.title, 24),
    points: (Array.isArray(section?.points) ? section.points : []).map(point => clip(point, 100)).filter(Boolean).slice(0, 10),
  })).filter(section => section.points.length);
  return sections.length ? sections : null;
}
