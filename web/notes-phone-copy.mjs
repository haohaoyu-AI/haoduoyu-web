// 今日碎碎念「先看手机里的」。文字、没传完的修改以离线功能存的那份为准；那份每条只带一个标签，
// 所以另外留一份网站上次给的完整答复，只有同一条、同一版、内容指纹也一样时，才拿它补全标签。
import {localCopies} from './core/local-first.mjs';
import {phoneCopy} from './core/phone-read.mjs';
import {isLocalDocument} from './offline/document.mjs';
import {NOTE_COPIES} from './offline/forget.mjs';

const NAMES_KEY = NOTE_COPIES + 'labels';
const dayKey = category => NOTE_COPIES + 'day/' + category;

/** 每个分类只留今天这一份，换了一天就盖掉。 */
export function keepNotesAnswer(scope, category, date, value) {
  if (scope && Array.isArray(value?.entries)) void localCopies.put(dayKey(category), {scope, date, entries:value.entries});
}

/** 手机里那份列表按上次的完整答复补全标签；对不上的原样留着。 */
export async function withKeptLabels(scope, category, date, list) {
  const answer = await localCopies.get(dayKey(category));
  const full = new Map(answer?.scope === scope && answer.date === date ? answer.entries.map(row => [row.id, row]) : []);
  return {...list, entries:list.entries.map(row => {
    const same = !isLocalDocument(row) && full.get(row.id);
    return same && same.version === row.version && same.content_hash === row.content_hash && same.text === row.text ?
      {...same, can_edit:row.can_edit} : row;
  })};
}
export async function savedNotesOf(scope, category, date) {
  const suffix = category === 'work' ? '&category=work' : '';
  const [legacy, list] = await Promise.all([phoneCopy('/daily-notes?date=' + encodeURIComponent(date) + suffix),
    phoneCopy('/note-entries?category=' + category + '&date=' + encodeURIComponent(date))]);
  return Array.isArray(list?.entries) ? {legacy, list:await withKeptLabels(scope, category, date, list)} : {legacy};
}

export function keepLabelNames(scope, names, archived) {
  if (scope) void localCopies.put(NAMES_KEY, {scope, names, archived});
}
export async function savedLabelNames(scope) {
  const saved = await localCopies.get(NAMES_KEY);
  return saved?.scope === scope && Array.isArray(saved.names) && Array.isArray(saved.archived) ? saved : null;
}

/** 今天的打分和小标题（part 是 score 或 title）。只拿来先显示，读到网站的以后才能改。 */
export function keepDayHead(scope, part, date, value) {
  if (scope) void localCopies.put(NOTE_COPIES + part, {scope, date, value});
}
export async function savedDayHead(scope, part, date) {
  const saved = await localCopies.get(NOTE_COPIES + part);
  return saved?.scope === scope && saved.date === date ? saved.value : null;
}
