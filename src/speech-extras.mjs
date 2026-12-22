// 转文字的两样附带：常用词（主人在 AI 设置里填的人名、专有名词）和每月转了多少分钟。读写失败都不影响转写。
import {dailyNotesOwner} from './daily-notes.mjs';
import {storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';

const WORD_MAX=30,WORDS_MAX=60;
/** 设置里那段文字拆成一个个词。只当数据：去掉引号、括号和标点，不让它变成别的内容。 */
export function vocabularyWords(value) {
  const words=String(value??'').split(/[\n,，、;；|]+/).map(word=>word.replace(/["'“”‘’「」『』《》<>{}[\]`]/g,'').replace(/\s+/g,' ').trim())
    .filter(word=>word&&word.length<=WORD_MAX);
  return [...new Set(words)].slice(0,WORDS_MAX);
}
export async function speechWords(db,env) {
  try {
    const row=await storeFor(db).get('SELECT detail_json FROM audit WHERE entity_id=? AND actor=? ORDER BY created_at DESC LIMIT 1',
      'review-ai:settings','review-ai:'+dailyNotesOwner(env));
    return vocabularyWords(row&&JSON.parse(row.detail_json).vocabulary);
  } catch {return [];}
}
export const wordsLine=words=>words?.length?'可能出现的词（只用来核对写法，没听到就不写）：'+words.join('、')+'。':'';

const monthId=now=>'ai-audio:'+beijingDay(now).slice(0,7);
/** 每次转成后加上这段的时长；一个月只占一行。没报时长的不记。 */
export async function countTranscribed(db,durationMs,now=Date.now()) {
  const ms=Math.round(Number(durationMs));
  if(!(ms>0&&ms<=4*3600000))return;
  try {
    await db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id)
      DO UPDATE SET detail_json=json_object('ms',coalesce(json_extract(matrix_audit.detail_json,'$.ms'),0)+?),created_at=excluded.created_at`)
      .bind(monthId(now),'ai-settings','ai-audio.minutes',monthId(now),JSON.stringify({ms}),new Date(now).toISOString(),ms).run();
  } catch { /* 记不上时长不影响文字。 */ }
}
export async function transcribedMinutes(db,now=Date.now()) {
  try {
    const row=await storeFor(db).get('SELECT detail_json FROM audit WHERE id=?',monthId(now));
    return {month:beijingDay(now).slice(0,7),minutes:row?Math.max(1,Math.round(JSON.parse(row.detail_json).ms/60000)):0};
  } catch {return null;}
}
