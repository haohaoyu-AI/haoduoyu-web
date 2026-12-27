// 「一句话总结今天」：读、让 AI 写。正文不进离线队列，也不存在这台设备上。
import {apiNetwork} from './core/api.mjs';
import {state} from './core/state.mjs';
import {segmentText,summaryMarkdown} from '../shared/diary-voice.mjs';

const path = '/assistant/day-line', SOURCE_MIN = 20, SOURCE_MAX = 16000;
const headers = () => ({'X-Diary-Owner':state.me?.recordingScope || 'unverified'});
export const readDayLine = (date, signal) => apiNetwork(path + '?date=' + date, {signal, headers:headers()});
export const readDayLines = (dates, signal) => apiNetwork(path + '?dates=' + dates.join(','), {signal, headers:headers(), silent:true});
export const writeDayLine = (date, version, source) => apiNetwork(path, {method:'POST', body:{date, version, source}, headers:headers()});

const sectionText = sections => summaryMarkdown(sections) ??
  sections.map(({title, points}) => [title, ...points.map(point => '- ' + point)].filter(Boolean).join('\n')).join('\n');
/** 交给 AI 看的材料：有录音总结用总结，没有就用原文，再加上碎碎念。心灵交流不放进去。太少返回空。 */
export function dayLineSource(parts = []) {
  const text = parts.flatMap(part => part.segments).map(segment => segment.sum ? sectionText(segment.sum) : segmentText(segment))
    .map(value => value.trim()).filter(Boolean).join('\n\n');
  const cut = text.slice(0, SOURCE_MAX).replace(/[\ud800-\udbff]$/, '');
  return [...cut.trim()].length < SOURCE_MIN ? '' : cut;
}
