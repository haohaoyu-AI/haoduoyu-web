// 日记正文按时间分段（2026-12-16 照得到大脑的排版思路）：单独一行的时间开一段，时间小字在上、正文在下。
// 认得的时间行：「07:50」「18:07-19:41」「03:11 #生活」，归档程序写的「🎙 日记录音 · 12月15日 16:25」。
// 时间后面跟着正文的那种（「10:30的会开了很久」）不算，照原样留在正文里。#标签、录音标记这些收进「⋯」，正文一个字不少。
// 没有时间的整篇就是一段。
import {diaryText} from './diary-text.mjs';

const clock = String.raw`(\d{1,2}[:：]\d{2})(?:\s*[-–—~～至]\s*(\d{1,2}[:：]\d{2}))?`;
const headLine = new RegExp(String.raw`^(?:(🎙️?[^·\n]{0,20}?)\s*·\s*)?(?:\d{1,2}月\d{1,2}日\s*)?${clock}((?:\s+#[^\s#]{1,24})*)\s*$`);
const imageLine = /^!\[([^\]\n]{0,80})\]\(((?:https:\/\/|\/)[^\s)]+)\)$/;
const tidy = time => time.replace('：',':').replace(/^(\d):/,'0$1:');

export function timeHead(line) {
  const raw = line.trim();
  const created = raw.startsWith('🎙') && / · 创建 \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.exec(raw);
  const match = headLine.exec(created ? raw.slice(0,created.index) : raw);
  if (!match) return null;
  const [, voice, start, end, tags] = match;
  const meta = [voice?.trim(), ...(tags || '').trim().split(/\s+/)].filter(Boolean);
  if (created) meta.push(created[0].slice(3));
  return {time: tidy(start) + (end ? '–' + tidy(end) : ''), meta};
}

// 原文里的小标题（## 开头）照样显示，只是换成小字，方便看出这一段是从哪来的。
// 归档程序自己加的那几个（「日记」「网站当天碎碎念汇总」「得到大脑当天语音速记原文」）不占正文，收进这一段的「⋯」；
// 本人写的分节标题照常显示。
const SYSTEM_HEADING = /^(?:日记|今日日记|网站当天碎碎念汇总|当天碎碎念汇总|碎碎念汇总|(?:得到大脑)?(?:当天)?语音速记原文)$/;
function headingNames(raw) {
  const names = new Set();
  for (const match of (raw || '').matchAll(/^#{2,6}[ \t]+(.+)$/gm)) names.add(match[1].trim().replace(/\*\*([^*\n]+)\*\*/g,'$1'));
  return names;
}

/** 一篇正文 → [{time, meta:[], blocks:[{text}|{heading}|{image,alt}]}]。text 已经是给人看的文字。 */
export function diarySegments(body, title = '') {
  const text = diaryText(body, title), headings = headingNames(body);
  const segments = [];
  let segment = null, para = [], carry = [];
  // carry：程序加的小标题，记到它后面那一段的「⋯」里（后面先来时间行、文字、图还是小标题都一样）。
  const start = (time = '', meta = []) => { segment = {time, meta:[...carry, ...meta], blocks:[]}; carry = []; segments.push(segment); };
  const open = (time, meta) => { flush(); start(time, meta); };
  function flush() {
    if (!para.length) return;
    if (!segment) start();
    segment.blocks.push({text:para.join('\n')});
    para = [];
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) { flush(); continue; }
    const head = timeHead(trimmed);
    if (head) { open(head.time, head.meta); continue; }
    const image = imageLine.exec(trimmed);
    if (image) { flush(); if (!segment || carry.length) start(); segment.blocks.push({image:image[2], alt:image[1]}); continue; }
    if (headings.has(trimmed) && !para.length) {
      if (SYSTEM_HEADING.test(trimmed)) { carry.push(trimmed); continue; }
      if (!segment || segment.blocks.length || carry.length) start();
      segment.blocks.push({heading:trimmed});
      continue;
    }
    if (carry.length && !para.length) { flush(); start(); } // 程序小标题下面的第一段文字另起一段，跟它的「⋯」在一起
    para.push(line);
  }
  if (carry.length && !para.length && segment) segment.meta.push(...carry);
  else if (carry.length) start();
  flush();
  // 只有时间、下面没字的（比如两个时间挨着），并到下一段的时间里不好说清，照样留着一个空段落让时间看得见。
  return segments.filter(item => item.blocks.length || item.time);
}

/** 列表里那一两行：正文开头，去掉时间行和小标题。 */
export function diaryPreview(body, title = '', length = 90) {
  const parts = [];
  for (const segment of diarySegments(body, title)) for (const block of segment.blocks) if (block.text) parts.push(block.text.replace(/\s+/g,' '));
  return parts.join(' ').slice(0, length);
}

/** 北京时间的「时:分」。 */
export function clockOf(ms) {
  return Number.isFinite(ms) ? new Date(ms + 8*3600000).toISOString().slice(11,16) : '';
}
/** 录音那一段的时间：短的写开始时间，长过 5 分钟写「开始–结束」。 */
export function voiceTime(item) {
  const start = typeof item.started_at === 'number' ? item.started_at : Date.parse(item.started_at || '');
  if (!Number.isFinite(start)) return '';
  const length = Number(item.duration_ms) || 0;
  return clockOf(start) + (length >= 300000 ? '–' + clockOf(start + length) : '');
}
