// 只处理列表文案。逐个跳过开场报时、报分的短句，遇到正文就停，保留「10:30的会」等叙述。
const djDigits = '[0-9零〇一二两三四五六七八九十]';
const djDate = '(?:'+djDigits+'{4}年)?'+djDigits+'{1,3}月'+djDigits+'{1,3}[日号]|\\d{4}[-./]\\d{1,2}[-./]\\d{1,2}';
const djWeekday = '(?:星期|周|礼拜)[一二三四五六日天]';
const djTime = '(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?(?:\\d{1,2}[:：]\\d{2}|'+djDigits+'{1,3}[点时](?:钟|半|一刻|三刻|'+djDigits+'{1,3}分?)?)';
// 连在一起的日期、星期、时间必须整串报完才略过，不能只截掉「周日下午三点的火车」开头的星期。
const djDay = '(?:(?:'+djDate+')(?:'+djWeekday+')?|'+djWeekday+')';
const announced = new RegExp('^(?:(?:今天|现在|时间|日期|北京时间)(?:是|为|[:：])?\\s*){0,2}'+
  '(?:'+djDay+'(?:'+djTime+')?|'+djTime+')(?:[，。；、,;\\s]+|$)');
const announcedScore = new RegExp('^(?:今天|今日|我今天)?(?:我?给|我)?(?:今天|这一天|自己|今天的自己)?的?'+
  '(?:打分|评分|分数|得分|打(?:了|个)?)(?:是|为|[:：])?\\s*(?:10|[1-9一二两三四五六七八九十])(?:[.点][0-9一二三四五六七八九])?(?:\\s*分|/10)?(?:[，。；、,;\\s]+|$)');
export function diaryExcerpt(text) {
  let rest = (text || '').slice(0,3000).replace(/\s+/g,' ').trim();
  while (rest) {
    const match = announced.exec(rest) || announcedScore.exec(rest);
    if (!match) break;
    rest = rest.slice(match[0].length);
  }
  return rest.slice(0,160).replace(/[\ud800-\udbff]$/,'');
}

// 小结正文里重复写的标题、日期范围不再挤占两行预览。全文照原稿读。
export function summaryExcerpt(text) {
  return text.replace(/\[[红橙绿蓝紫][:：]([^\]\n]+)\]/g,'$1').replace(/<[^>\n]+>/g,'')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g,'$1').replace(/^\s*#{1,6}\s+.*$/gm,'')
    .replace(/^\s*(?:[-*+•>]|\d+[.、])\s+/gm,'').replace(/[*_`~|]+/g,'')
    .replace(/^\s*(?:本[周月])?[周月]?(?:小结|总结)[ ·:：]*[（(][\d年月日.\-/ 至—–～]{3,40}[)）][ \t:：]*/,'')
    .replace(/^[ \t]*(?:[周月](?:小结|总结)[ ·:：]*)?[（(]?[\d年月日.\-/ 至—–～]+[)）]?(?:[ ·]*[周月](?:小结|总结))?[ \t]*$/gm,'')
    .replace(/\s+/g,' ').trim().slice(0,160).replace(/[\ud800-\udbff]$/,'');
}
