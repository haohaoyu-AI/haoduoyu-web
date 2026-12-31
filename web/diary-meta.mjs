// 日记的分数和小标题（2026-12-16 从碎碎念今日页挪到日记页）。还是原来那两张表、那两个接口，只换了输入的位置。
// 打分照搬 #391 的保护：点哪天就存哪天；一次只发一个，后点的排在后面；存的途中换了日子照样存完，没存上弹提示说是哪天。
// 版本按点的那一刻看到的存（job.base），只有本机上一笔存好了，排着的下一笔才接着用新版本；
// 别处改过（409）就丢掉排着的、显示网站上最新的，说一句「另一台设备刚改过」。读回来的旧版本盖不掉新的。
// 断网没存上的：显示已存好的值，旁边标「待存」，手机里记着，连上网自动再存一次。小标题一样。
import {api} from './core/api.mjs';
import {runtime, state} from './core/state.mjs';
import {localCopies} from './core/local-first.mjs';
import {toast} from './ui/toast.mjs';

const copyKey = 'diary/meta', OTHER = '另一台设备刚改过，已显示最新', monthKey = month => 'diary/scores/' + month, KEEP_DAYS = 62;
const FRESH_MS = 10 * 60000, OLD_MONTH_MS = 86400000;
const listeners = new Set();
let days = new Map(), owner = '', chain = Promise.resolve(), restored = null;

// 登录后不同主人在工作台投影里都有相同的公开别名。用服务端稳定归属隔离待发队列。
const identity = () => state.me?.login ? 'owner:' + state.me.recordingScope : state.me?.id || '';
const who = () => JSON.stringify([runtime.sessionEpoch, identity(), state.me?.login ? state.diaryPage : null]);
const pendingKey = () => state.me?.login && /^[a-f0-9]{64}$/.test(state.me.recordingScope || '') ?
  'diary-pending/' + state.me.recordingScope : null;
const syncedKey = () => pendingKey() ? copyKey + '/' + identity() : copyKey;
function mine() {
  if (who() !== owner) { owner = who(); days = new Map(); chain = Promise.resolve(); restored = null; }
  return days;
}
function day(date) {
  const map = mine();
  if (!map.has(date)) map.set(date, {score:null, scoreVersion:0, scoreRead:false, canScore:null, title:'', titleVersion:0, titleRead:false,
    canTitle:null, sending:null, titleSending:null, flight:null, titleFlight:null, scoreStatus:'', titleStatus:''});
  return map.get(date);
}
// 画面刷新出错也不能挡住后面的保存。
const changed = date => { for (const listen of listeners) try { listen(date); } catch (error) { console.warn('[diary-meta]', error); } };
// 排队：一笔出错（哪怕是意外的异常）也不让后面的发不出去。
function enqueue(run) {
  const next = chain.then(run);
  chain = next.catch(() => {});
  return next;
}
export function onMetaChange(listen) { listeners.add(listen); return () => listeners.delete(listen); }

// 待存：没存上（failed），或连上网正在补存（retrying）。存好或明确冲突以前一直记着。
const held = job => Boolean(job && (job.failed || job.retrying));
const live = job => job && !held(job);
// 网站上起过小标题（版本 ≥ 1，含主动清空成空的）才算有；从没起过的显示归档里的篇名。
const titleSet = row => row.titleRead && row.titleVersion > 0;
/** 页面上显示的：正在存的优先；没存上的显示已存好的值，另给 waitScore / waitTitle 标「待存」。
 *  title 为 undefined 表示网站上从没起过，由页面用归档篇名。 */
export function metaOf(date) {
  const row = day(date);
  return {score: live(row.sending) ? row.sending.score : row.score,
    title: live(row.titleSending) ? row.titleSending.title : titleSet(row) ? row.title : undefined,
    waitScore: held(row.sending) ? row.sending.score : null, waitTitle: held(row.titleSending) ? row.titleSending.title : null,
    canScore: row.canScore, canTitle: row.canTitle, scoreRead: row.scoreRead, titleRead: row.titleRead,
    scoreStatus: row.scoreStatus, titleStatus: row.titleStatus, saving: Boolean(live(row.sending))};
}
/** 列表、搜索用：只给网站上已经存好的值，盖住归档里的旧值；没读到过就是 undefined。 */
export const knownScore = date => mine().get(date)?.scoreRead ? mine().get(date).score : undefined;
export function knownTitle(date) {
  const row = mine().get(date);
  return row && titleSet(row) ? row.title : undefined;
}
/** 有没存上的分或小标题（列表上标「待存」）。 */
export const waiting = date => held(mine().get(date)?.sending) || held(mine().get(date)?.titleSending);
/** 网站上起过的小标题，搜索时拿来找。 */
export function knownTitles() {
  return [...mine()].filter(([,row]) => titleSet(row) && row.title).map(([date,row]) => ({date, title:row.title, score:row.scoreRead ? row.score : null}));
}

function takeScore(date, data) {
  const row = day(date), version = Number(data?.version) || 0;
  if (version < row.scoreVersion) return row; // 早发出、晚回来的旧读取
  row.score = Number.isInteger(data?.score) ? data.score : null;
  row.scoreVersion = version;
  row.scoreRead = true;
  if (typeof data?.can_edit === 'boolean') row.canScore = data.can_edit;
  return row;
}
function takeTitle(date, data) {
  const row = day(date), version = Number(data?.version) || 0;
  if (version < row.titleVersion || typeof data?.title !== 'string') return row;
  row.title = data.title;
  row.titleVersion = version;
  row.titleRead = true;
  row.canTitle = true;
  return row;
}

// 最近两个月读到的存一份在手机里，下次打开先摆上，免得「今天」那条先空一下。
async function keepCopy(changedJobs = false) {
  const since = new Date(Date.now() + 8*3600000 - KEEP_DAYS*86400000).toISOString().slice(0,10), mark = owner;
  const items = [...mine()].filter(([date,row]) => date >= since && (row.scoreRead || row.titleRead)).map(([date,row]) =>
    [date, row.scoreRead ? row.score : undefined, row.scoreVersion, row.canScore, row.titleRead ? row.title : undefined, row.titleVersion, row.canTitle]);
  // 没存上的不限日期都记着，连上网再存。
  const keep = job => job ? {value:job.score ?? job.title, base:job.base, saveId:job.saveId} : null;
  const waits = [...mine()].filter(([,row]) => row.sending || row.titleSending)
    .map(([date,row]) => [date, keep(row.sending), keep(row.titleSending)]);
  if (mark !== owner) return;
  const key = pendingKey();
  if (state.me?.login && (!key || !state.diaryPage)) return;
  if (key) {
    // 排队及请求在途时也持久化；只有同一批作业完成才清除。与网页副本分开。
    await Promise.all([changedJobs && localCopies.put(key, waits),localCopies.put(syncedKey(), {who:identity(), items})]);
  } else await localCopies.put(copyKey, {who:identity(), items, waits});
}
export async function restoreMeta() {
  mine();
  const mark = owner, key = pendingKey();
  if (state.me?.login && (!key || !state.diaryPage)) return;
  restored ||= Promise.all([localCopies.get(syncedKey()),key && localCopies.get(key)]).then(([copy, pending]) => {
    if (mark !== who()) return;
    const saved = copy?.who === identity() && Array.isArray(copy.items) ? copy : {items:[]};
    if (key) saved.waits = pending;
    for (const [date, score, scoreVersion, canScore, title, titleVersion, canTitle] of saved.items) {
      const row = day(date);
      if (score !== undefined && !row.scoreRead) Object.assign(row, {score, scoreVersion, canScore, scoreRead:true});
      if (title !== undefined && !row.titleRead) Object.assign(row, {title, titleVersion, canTitle, titleRead:true});
    }
    for (const [date, score, title] of Array.isArray(saved.waits) ? saved.waits : []) {
      const row = day(date);
      if (score && !row.sending) row.sending = {score:score.value, base:score.base, saveId:score.saveId, failed:true, network:true};
      if (title && !row.titleSending) row.titleSending = {title:title.value, base:title.base, saveId:title.saveId, failed:true, network:true};
    }
    if (saved.waits?.length) setTimeout(retryWaiting, 0);
  }).catch(() => {});
  return restored;
}
/** 断网没存上的，连上网自动再存一次（同一个保存编号、同一个版本；别处改过就显示最新）。 */
export function retryWaiting() {
  if (state.me?.login && (!pendingKey() || !state.diaryPage)) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const mark = who();
  for (const [date,row] of mine()) {
    for (const [key, send] of [['sending', sendScore], ['titleSending', sendTitle]]) {
      const job = row[key];
      if (!job?.failed || !job.network || job.retrying) continue; // 正在补存的不再发第二次
      Object.assign(job, {failed:false, network:false, retrying:true});
      row[key === 'sending' ? 'scoreStatus' : 'titleStatus'] = '';
      void enqueue(() => send(date, job, mark));
    }
  }
}
if (typeof window !== 'undefined') window.addEventListener('online', () => retryWaiting());

/** 读这一天的分和小标题。小标题只有主人能读，别人读到 401/403 就当不能改。 */
// within：这么多毫秒内读过就不再问（列表换月份时，今天那一行不用每次重读）。
const metaAsked = new Map();
export async function readMeta(date, signal, {within = 0} = {}) {
  const mark = who();
  if (within && Date.now() - (metaAsked.get(mark + date) || 0) < within) return;
  const score = api('/daily-scores?date=' + encodeURIComponent(date), {signal}).then(data => {
    if (mark === who()) takeScore(date, data);
  }, error => {
    if (mark !== who() || signal?.aborted) return;
    if ([401,403].includes(error.status)) day(date).canScore = false;
  });
  const title = api('/diary-titles/' + date, {signal, suppressAuthRedirect:true}).then(data => {
    if (mark === who() && data?.date === date) takeTitle(date, data);
  }, error => {
    if (mark !== who() || signal?.aborted) return;
    if ([401,403].includes(error.status)) day(date).canTitle = false;
  });
  await Promise.all([score, title]);
  if (mark !== who() || signal?.aborted) return;
  metaAsked.set(mark + date, Date.now());
  changed(date);
  void keepCopy();
}

// 只在打开统计时取总表。复用日历已知的分数和版本保护，失败时不按月扫一遍历史。
export async function readScoreTable(signal) {
  const mark = who();
  let partial = false;
  try {
    const data = await api('/daily-scores?all=1', {signal});
    if (mark !== who() || signal.aborted) return;
    if (!Array.isArray(data?.items)) throw new Error('未收到打分列表');
    for (const item of data.items) takeScore(item.date, item);
  } catch {
    if (mark !== who() || signal.aborted) return;
    partial = true;
  }
  const items = [...mine()].filter(([,row]) => row.scoreRead && row.score != null).map(([date,row]) => ({date,score:row.score}));
  return {items,partial};
}

// 列表要的一个月的分：一个月一次，存在手机里。本月和上个月 10 分钟内不重读，更早的一天最多读一次。
const monthsAsked = new Map();
export async function readMonthScores(month, today, signal) {
  const mark = who(), saved = await localCopies.get(monthKey(month));
  if (mark !== who()) return;
  const apply = items => { for (const [date, score, version] of items) takeScore(date, {score, version}); };
  if (Array.isArray(saved?.items) && saved.who === identity()) apply(saved.items);
  const recent = month >= new Date(Date.parse(today.slice(0,7) + '-01') - 86400000).toISOString().slice(0,7);
  const age = Date.now() - Math.max(saved?.at || 0, monthsAsked.get(mark + month) || 0);
  if (saved && saved.who === identity() && age < (recent ? FRESH_MS : OLD_MONTH_MS)) return Boolean(saved.items?.length);
  monthsAsked.set(mark + month, Date.now());
  const data = await api('/daily-scores?month=' + encodeURIComponent(month), {signal});
  if (mark !== who() || signal?.aborted) return;
  const items = (data.items || []).map(item => [item.date, item.score, item.version]);
  apply(items);
  await localCopies.put(monthKey(month), {who: identity(), at: Date.now(), items});
  changed(month);
  return true;
}

const RETRY = '没存上，再点一次就重存';
// 分和小标题共用的存法。kind 说明是哪一样：字段名、接口、读回来怎么收。
const KINDS = {
  score:{job:'sending', flight:'flight', status:'scoreStatus', version:'scoreVersion', read:'scoreRead', take:takeScore, what:'打分',
    get:date => api('/daily-scores?date=' + encodeURIComponent(date)),
    put:(date, job, version) => api('/daily-scores/' + date, {method:'PUT', body:{score:job.score, version, save_id:job.saveId}}),
    same:(row, job) => row.score === job.score},
  title:{job:'titleSending', flight:'titleFlight', status:'titleStatus', version:'titleVersion', read:'titleRead', take:takeTitle, what:'小标题',
    get:date => api('/diary-titles/' + date, {suppressAuthRedirect:true}),
    put:(date, job, version) => api('/diary-titles/' + date, {method:'PUT', body:{title:job.title, version, save_id:job.saveId}, suppressAuthRedirect:true}),
    same:(row, job) => row.title === job.title},
};
async function send(kind, date, job, mark) {
  const k = KINDS[kind], row = day(date);
  if (state.me?.login && (!state.diaryPage || !pendingKey())) return;
  if (mark !== who() || row[k.job] !== job) return; // 后来又改了：只存后来的
  row[k.flight] = job;
  try {
    if (job.base == null || !row[k.read]) {
      const current = await k.get(date);
      if (mark !== who()) return;
      k.take(date, current);
      job.base ??= row[k.version];
    }
    if (mark !== who() || row[k.job] !== job) return;
    if (k.same(row, job) && row[k.version] === job.base) { row[k.job] = null; row[k.status] = ''; }
    else {
      const saved = await k.put(date, job, job.base);
      if (mark !== who()) return;
      k.take(date, saved);
      if (row[k.job] === job) { row[k.job] = null; row[k.status] = ''; }
      // 排着的下一笔是在这一笔还没回来时点的：这一笔明确存好了，才接着用它回执里的版本。
      else if (row[k.job]?.after === job && Number.isInteger(saved?.version)) row[k.job].base = saved.version;
    }
  } catch (error) {
    if (mark !== who()) return;
    if (error.status === 409) { // 别处改过：排着的都丢掉，显示网站上最新的
      try { const latest = await k.get(date); if (mark === who()) k.take(date, latest); } catch { /* 下次读到再说 */ }
      if (mark !== who()) return;
      const queued = row[k.job];
      row[k.job] = null;
      row[k.status] = queued && !k.same(row, queued) ? OTHER : '';
      if (row[k.status] && !isShown(date)) toast(date.slice(5) + ' 的' + k.what + '：' + OTHER, true);
    } else if (row[k.job] === job) {
      const message = error.message || '保存失败';
      Object.assign(job, {failed:true, retrying:false, network:error.code === 'NETWORK_UNAVAILABLE' || !error.status});
      row[k.status] = (job.network ? '没连上，连上网会自动再存' : message + '，' + RETRY);
      if (!isShown(date)) toast(date.slice(5) + ' 的' + k.what + '没存上：' + message + '。' + (job.network ? '连上网会自动再存。' : '回到那天再点一次就重存。'), true);
    }
  } finally {
    if (row[k.flight] === job) row[k.flight] = null;
  }
  changed(date);
  await keepCopy(true);
}
const sendScore = (date, job, mark) => send('score', date, job, mark);
const sendTitle = (date, job, mark) => send('title', date, job, mark);
let shownDates = () => [];
export function watchShown(read) { shownDates = read; }
const isShown = date => shownDates().includes(date);
// 新的一笔按点的那一刻看到的版本存，没读到过就先读（null）。after 记着点的时候还在路上的上一笔，它明确存好才换成它回执里的版本。
const baseOf = (row, k) => row[k.read] ? row[k.version] : null;
const afterOf = (row, k) => row[k.flight] || null;

/** 点了一个分：马上显示，排队存。同一个分正在存或已经存好就不再发；没存上的再点一次就重发。 */
export function saveScore(date, value) {
  const row = day(date);
  if (!Number.isInteger(value) || value < 1 || value > 10 || row.canScore === false) return;
  const sending = row.sending;
  if (sending ? !sending.failed && sending.score === value : row.scoreRead && row.score === value) return;
  const again = sending?.failed && sending.score === value;
  const job = {score:value, failed:false, base:again ? sending.base : baseOf(row, KINDS.score), after:again ? null : afterOf(row, KINDS.score),
    saveId:again ? sending.saveId : crypto.randomUUID()};
  row.sending = job;
  row.scoreStatus = '';
  changed(date);
  const mark = who();
  const kept = pendingKey() && keepCopy(true);
  return enqueue(async () => { await kept; return sendScore(date, job, mark); });
}

// 小标题和碎碎念页原来的规矩一样：最多 40 个字，不能有换行和文件名不支持的符号。
export function titleProblem(value) {
  if ([...value.trim()].length > 40) return '小标题最多 40 个字';
  if (/[\p{Cc}\p{Cf}\u2028\u2029<>:"/\\|?*]/u.test(value)) return '小标题不能有 < > : " / \\ | ? * 这些符号';
  return '';
}
/** 改小标题：马上显示，排队存。没改动的不发。 */
export function saveTitle(date, value) {
  const row = day(date), title = value.trim();
  if (row.canTitle === false) return;
  const sending = row.titleSending;
  if (sending ? !sending.failed && sending.title === title : row.titleRead && row.title === title) return;
  const again = sending?.failed && sending.title === title;
  const job = {title, failed:false, base:again ? sending.base : baseOf(row, KINDS.title), after:again ? null : afterOf(row, KINDS.title),
    saveId:again ? sending.saveId : crypto.randomUUID()};
  row.titleSending = job;
  row.titleStatus = '';
  changed(date);
  const mark = who();
  const kept = pendingKey() && keepCopy(true);
  return enqueue(async () => { await kept; return sendTitle(date, job, mark); });
}
