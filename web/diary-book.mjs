// 手机里的日记本：一份目录（编号、日期、标题、分数），加上看过的和最近两个月的正文。
// 以网站的目录为准。每次打开日记页都带着版本号去问一句；目录一变，撤下的、改过的正文当场从手机里删掉，
// 而且正文只有编号和指纹都还在目录里才显示。平时只取变了的那几篇；另外每 7 天整份重取一次，防着有人直接改库。
import {api} from './core/api.mjs';
import {withinTime, localCopies} from './core/local-first.mjs';
import {diaryText} from './diary-text.mjs';

const bookPath = '/drive-archive/diaries';
let catalogKey = 'diary/catalog', textPrefix = 'diary/text/', djVoiceDaysKey = 'diary/voice-days';
const FULL_MS = 7*86400000, RECHECK_MS = 30000, BATCH = 100;
// 日记页只在主人核验后打开。连着但没回应时最多等 30 秒，到点给出重试。
const READ_MS = 30000;
export const openAccess = {};
export const patientRead = (work, signal) => withinTime(work, READ_MS, signal);
export const openRead = (path, signal) => patientRead(stop => api(path,{signal:stop, ...openAccess}), signal);
const monthOf = row => row.date ? row.date.slice(0,7) : 'none';
const newest = (a,b) => (b.date || '').localeCompare(a.date || '') || (a.id < b.id ? 1 : -1);

// era：每清理一次就加一，清理之前发出去的读取晚到了，一样也不再存。
let book = null, opening, checking, checkedAt = 0, era = 0;
export const bookEra = () => era;
// 网站明确说日记页关了，就连新的读取也不再发：正要离开的那一页可能还在接着往下读。
let allowed = true;
export const archiveAllowed = () => allowed;
export function allowBook(on, scope) {
  allowed = on;
  // 即使其他窗口又写回了旧副本，本次也只查核实过的主人。
  const prefix = scope ? 'diary/' + scope + '/' : 'diary/';
  catalogKey = prefix + 'catalog';
  textPrefix = prefix + 'text/';
  djVoiceDaysKey = prefix + 'voice-days';
}
const shelves = new Map(), asking = new Map(), plainBodies = new WeakMap();

function bind({version, fullAt, items}) {
  const rows = items.map(([id,date,title,score,mark]) => ({id,date,title,score,mark})).sort(newest);
  return {version, fullAt, rows, byId:new Map(rows.map(row => [row.id,row]))};
}
export async function openBook() {
  if (!allowed) return null;
  if (book) return book;
  const mine = era;
  opening ||= localCopies.get(catalogKey).then(saved => {
    if (mine === era && !book && Array.isArray(saved?.items)) book = bind(saved);
  }).finally(() => { if (mine === era) opening = null; });
  await opening;
  return book;
}
export const currentBook = () => book;
export async function forgetBook({keepCopies = false} = {}) {
  era++;
  book = opening = checking = null;
  djVoiceDays = djVoiceAsking = null;
  djVoiceTried = 0;
  checkedAt = 0;
  shelves.clear();
  asking.clear();
  if (!keepCopies) await localCopies.clearDiary();
}

// 哪几天有算日记的录音（列表上那个小话筒）：网站一次给全，只有日子和条数，不带内容。手机里存一份，先用存的画，
// 10 分钟内问过就不再问（问成没问成都算，没问成时留着原来的标记）。和日记本一起清：归档整个关掉时一起不见。
// 旧网站没有这个接口、超时、出错，都当这回没问到，10 分钟后再问。
const DJ_VOICE_DAYS_MS = 600000;
let djVoiceDays = null, djVoiceAsking = null, djVoiceTried = 0;
export async function openVoiceDays() {
  if (!allowed || djVoiceDays) return;
  const mine = era, saved = await localCopies.get(djVoiceDaysKey);
  if (mine === era && !djVoiceDays && Array.isArray(saved?.days)) djVoiceDays = {at:Number(saved.at) || 0, days:new Map(saved.days)};
}
/** 过了 10 分钟就问网站一次；哪几天变了返回 true，没问到返回 false（不报错）。 */
export async function checkVoiceDays(force=false) {
  if(force && djVoiceAsking) await djVoiceAsking;
  await openVoiceDays();
  const last = Math.max(djVoiceTried, djVoiceDays?.at || 0);
  if (!allowed || djVoiceAsking || !force && Date.now() - last < DJ_VOICE_DAYS_MS) return djVoiceAsking || false;
  const mine = era, before = JSON.stringify([...djVoiceDays?.days || []]);
  djVoiceTried = Date.now();
  const job = djVoiceAsking = openRead('/drive-archive/recordings/days').then(async data => {
    const days = Array.isArray(data?.days) ? data.days.filter(row => Array.isArray(row) && typeof row[0] === 'string') : [];
    if (mine !== era) return false;
    djVoiceDays = {at:Date.now(), days:new Map(days)};
    await localCopies.put(djVoiceDaysKey, {at:djVoiceDays.at, days});
    return JSON.stringify(days) !== before;
  }, () => false).finally(() => { if (djVoiceAsking === job) djVoiceAsking = null; });
  return job;
}
export const hasVoiceDay = date => Boolean(djVoiceDays?.days.get(date));
export const voiceDayList = () => djVoiceDays ? [...djVoiceDays.days.keys()] : [];
/** 「全部」那页用：有日期的日记（调用方已去掉今天）加上只有录音、还没有日记的那几天（{date, id:'', voiceOnly:true}），新的在前。 */
export function withVoiceOnlyDays(rows, today) {
  const have = new Set(rows.map(row => row.date));
  const extra = voiceDayList().filter(date => date < today && !have.has(date)).map(date => ({date, id:'', voiceOnly:true}));
  return extra.length ? [...rows, ...extra].sort((a, b) => b.date.localeCompare(a.date)) : rows;
}

async function shelf(month) {
  if (!shelves.has(month)) {
    const mine = era, saved = await localCopies.get(textPrefix + month);
    if (mine !== era) return new Map();
    if (!shelves.has(month)) shelves.set(month, new Map((Array.isArray(saved) ? saved : []).map(text => [text.id,text])));
  }
  return shelves.get(month);
}
const belongs = (from, month, text) => {
  const row = from.byId.get(text.id);
  return row?.mark === text.mark && monthOf(row) === month;
};
// 先删正文再存新目录。中途关掉页面，下次版本还是旧的，会再来一遍。
async function adoptBook(data, mine) {
  const next = bind(data);
  for (const key of await localCopies.keys(textPrefix)) {
    const month = key.slice(textPrefix.length), texts = await localCopies.get(key) || [];
    if (mine !== era) return;
    const kept = texts.filter(text => belongs(next,month,text));
    if (!kept.length) await localCopies.remove(key);
    else if (kept.length < texts.length) await localCopies.put(key,kept);
  }
  if (mine !== era) return;
  for (const [month,texts] of shelves) for (const [id,text] of texts) if (!belongs(next,month,text)) texts.delete(id);
  book = next;
  await localCopies.put(catalogKey, data);
}
// 网站只给了变动的几篇：换掉手上目录里对应的，其余照旧。
function mergeBook(from, {version, changed, removed}) {
  const gone = new Set([...removed, ...changed.map(([id]) => id)]);
  const kept = from.rows.filter(row => !gone.has(row.id)).map(row => [row.id,row.date,row.title,row.score,row.mark]);
  return {version, fullAt:from.fullAt, items:[...kept,...changed]};
}
async function askCatalog() {
  const mine = era;
  await openBook();
  if (mine !== era) return false;
  const whole = !book || Date.now() - book.fullAt > FULL_MS;
  try {
    const data = await openRead(bookPath + '/catalog' + (whole ? '' : '?version=' + encodeURIComponent(book.version)));
    if (mine !== era) return false;
    checkedAt = Date.now();
    if (data.unchanged) return false;
    if (data.items) await adoptBook({version:data.version, items:data.items, fullAt:Date.now()},mine);
    else if (book) await adoptBook(mergeBook(book,data),mine);
    return mine === era;
  } catch (error) {
    // 整个归档关着，网站对谁都答「不存在」，手机里也不能再留。
    if ([401,403,404].includes(error?.status) && mine === era) await forgetBook();
    throw error;
  }
}
/** 问一句目录变没变，变了返回 true。半分钟内问过就不再问，force 除外。 */
export async function checkBook({force = false} = {}) {
  if (!allowed) return false;
  if (checking) return checking;
  if (!force && book && Date.now() - checkedAt < RECHECK_MS) return false;
  const asked = checking = askCatalog().finally(() => { if (checking === asked) checking = null; });
  return asked;
}

const textOf = row => {
  const text = shelves.get(monthOf(row))?.get(row.id);
  return text?.mark === row.mark ? text : undefined;
};
async function askTexts(rows) {
  if (!allowed) return;
  const mine = era, {items} = await openRead(bookPath + '/texts?ids=' + rows.map(row => row.id).join(','));
  if (mine !== era) return;
  const months = new Set();
  for (const item of items) {
    if (mine !== era) return;
    const row = book?.byId.get(item.id);
    if (row?.mark !== item.mark) continue;
    (await shelf(monthOf(row))).set(row.id,item);
    months.add(monthOf(row));
  }
  if (mine !== era) return;
  // 另一个窗口可能刚按新目录清理过，这时不能把撤下的正文又写回去。
  const saved = await localCopies.get(catalogKey);
  if (book && saved?.version === book.version)
    for (const month of months) if (mine === era) await localCopies.put(textPrefix + month,[...shelves.get(month).values()]);
  // 少了或指纹对不上，说明手机里的目录旧了。
  if (mine === era && rows.some(row => !textOf(row))) await checkBook({force:true});
}
/** 保证这几篇的正文在手上：手机里有就不问网站，正在取的不重复取。 */
export async function loadTexts(rows) {
  for (const month of new Set(rows.map(monthOf))) await shelf(month);
  const missing = rows.filter(row => !textOf(row)), jobs = new Set();
  const fresh = missing.filter(row => !asking.has(row.id));
  for (let i = 0; i < fresh.length; i += BATCH) {
    const part = fresh.slice(i,i+BATCH);
    const job = askTexts(part).finally(() => part.forEach(row => { if (asking.get(row.id) === job) asking.delete(row.id); }));
    part.forEach(row => asking.set(row.id,job));
  }
  for (const row of missing) jobs.add(asking.get(row.id));
  await Promise.all(jobs);
}
/** 从手机里把这几篇的正文翻出来，不碰网络。 */
export async function openTexts(rows) {
  for (const month of new Set(rows.map(monthOf))) await shelf(month);
}

export function withText(row) {
  const text = textOf(row);
  return text ? {...row, body:text.body, summary:text.summary, voices:text.voices} : {...row, waiting:true};
}
export const rowsOfMonth = month => book ? book.rows.filter(row => row.date?.startsWith(month)) : [];
export const rowsOfDay = date => book ? book.rows.filter(row => row.date === date) : [];
export const rowsOfYear = year => book ? book.rows.filter(row => row.date?.startsWith(year)) : [];
export const undatedRows = () => book ? book.rows.filter(row => !row.date) : [];
export const recentDiaries = (today, count = 10) => book ? book.rows.filter(row => row.date && row.date < today).slice(0,count) : [];
export function monthCounts(year) {
  const counts = new Map();
  for (const row of rowsOfYear(year)) counts.set(monthOf(row),(counts.get(monthOf(row)) || 0) + 1);
  return Array.from({length:12},(_,i) => {
    const month = year + '-' + String(i+1).padStart(2,'0');
    return {month, count:counts.get(month) || 0};
  });
}

// 命中的那一句，太长就取前后各几十个字。
function matchLine(text, at, length) {
  const before = text.slice(Math.max(0,at-72),at).split(/[。！？!?；\n]/).at(-1);
  const after = text.slice(at+length,at+length+72).match(/^[^。！？!?；\n]*[。！？!?；]?/)[0];
  return (before + text.slice(at,at+length) + after).trim();
}
/** 在手机里找：标题全都有，正文只有存过的。complete 表示每篇正文都在手上，不用再问网站。 */
export async function searchBook(query) {
  if (!await openBook()) return null;
  for (const key of await localCopies.keys(textPrefix)) await shelf(key.slice(textPrefix.length));
  const words = query.toLowerCase(), items = [];
  let complete = true;
  for (const row of book?.rows || []) {
    const text = textOf(row);
    if (!text) complete = false;
    if ((row.title || '').toLowerCase().includes(words)) { items.push({...withText(row), match_field:'title'}); continue; }
    if (!text) continue;
    if (!plainBodies.has(text)) plainBodies.set(text,diaryText(text.body,row.title));
    const body = plainBodies.get(text), at = body.toLowerCase().indexOf(words);
    if (at >= 0) items.push({...withText(row), match_field:'body', snippet:matchLine(body,at,query.length)});
  }
  return {items, complete};
}
