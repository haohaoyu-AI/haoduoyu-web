// 日记的分数和小标题（2026-12-16 从碎碎念今日页挪到日记页）。还是原来那两张表、那两个接口，只换了输入的位置。
// 打分照搬 #391 的保护：点哪天就存哪天，按这天最后读到或存好的版本存；一次只发一个，后点的排在后面；
// 存的途中换了日子照样存完，没存上弹提示说是哪天；没存上的分留着，再点同一个分用同一个 save_id 重存；
// 别处改过（409）就拿新版本，提示再点一次。读回来的旧版本盖不掉新的。小标题一样，一次只存一个、按版本存。
import {api} from './core/api.mjs';
import {runtime, state} from './core/state.mjs';
import {localCopies} from './core/local-first.mjs';
import {toast} from './ui/toast.mjs';

const copyKey = 'diary/meta', monthKey = month => 'diary/scores/' + month, KEEP_DAYS = 62;
const FRESH_MS = 10 * 60000, OLD_MONTH_MS = 86400000;
const listeners = new Set();
let days = new Map(), owner = '', chain = Promise.resolve(), restored = null;

const who = () => JSON.stringify([runtime.sessionEpoch, state.me?.id || '']);
function mine() {
  if (who() !== owner) { owner = who(); days = new Map(); chain = Promise.resolve(); restored = null; }
  return days;
}
function day(date) {
  const map = mine();
  if (!map.has(date)) map.set(date, {score:null, scoreVersion:0, scoreRead:false, canScore:null,
    title:'', titleVersion:0, titleRead:false, canTitle:null, sending:null, titleSending:null, scoreStatus:'', titleStatus:''});
  return map.get(date);
}
const changed = date => { for (const listen of listeners) listen(date); };
export function onMetaChange(listen) { listeners.add(listen); return () => listeners.delete(listen); }

/** 页面上显示的：正在存的分优先，其次是读到或存好的。 */
export function metaOf(date) {
  const row = day(date);
  return {score: row.sending ? row.sending.score : row.score, title: row.titleSending ? row.titleSending.title : row.title,
    canScore: row.canScore, canTitle: row.canTitle, scoreRead: row.scoreRead, titleRead: row.titleRead,
    scoreStatus: row.scoreStatus, titleStatus: row.titleStatus, saving: Boolean(row.sending && !row.sending.failed)};
}
/** 只要网站给过分或标题就算知道，列表上用它盖住归档里的旧值。 */
export const knownScore = date => mine().get(date)?.scoreRead ? metaOf(date).score : undefined;
export const knownTitle = date => mine().get(date)?.titleRead ? metaOf(date).title : undefined;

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
async function keepCopy() {
  const since = new Date(Date.now() + 8*3600000 - KEEP_DAYS*86400000).toISOString().slice(0,10), mark = owner;
  const items = [...mine()].filter(([date,row]) => date >= since && (row.scoreRead || row.titleRead)).map(([date,row]) =>
    [date, row.scoreRead ? row.score : undefined, row.scoreVersion, row.canScore, row.titleRead ? row.title : undefined, row.titleVersion, row.canTitle]);
  if (mark === owner) await localCopies.put(copyKey, {who: state.me?.id || '', items});
}
export async function restoreMeta() {
  mine();
  restored ||= localCopies.get(copyKey).then(saved => {
    if (!Array.isArray(saved?.items) || saved.who !== (state.me?.id || '')) return;
    for (const [date, score, scoreVersion, canScore, title, titleVersion, canTitle] of saved.items) {
      const row = day(date);
      if (score !== undefined && !row.scoreRead) Object.assign(row, {score, scoreVersion, canScore, scoreRead:true});
      if (title !== undefined && !row.titleRead) Object.assign(row, {title, titleVersion, canTitle, titleRead:true});
    }
  }).catch(() => {});
  return restored;
}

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

// 列表要的一个月的分：一个月一次，存在手机里。本月和上个月 10 分钟内不重读，更早的一天最多读一次。
const monthsAsked = new Map();
export async function readMonthScores(month, today, signal) {
  const mark = who(), saved = await localCopies.get(monthKey(month));
  if (mark !== who()) return;
  const apply = items => { for (const [date, score, version] of items) takeScore(date, {score, version}); };
  if (Array.isArray(saved?.items) && saved.who === (state.me?.id || '')) apply(saved.items);
  const recent = month >= new Date(Date.parse(today.slice(0,7) + '-01') - 86400000).toISOString().slice(0,7);
  const age = Date.now() - Math.max(saved?.at || 0, monthsAsked.get(mark + month) || 0);
  if (saved && age < (recent ? FRESH_MS : OLD_MONTH_MS)) return Boolean(saved.items?.length);
  monthsAsked.set(mark + month, Date.now());
  const data = await api('/daily-scores?month=' + encodeURIComponent(month), {signal});
  if (mark !== who() || signal?.aborted) return;
  const items = (data.items || []).map(item => [item.date, item.score, item.version]);
  apply(items);
  await localCopies.put(monthKey(month), {who: state.me?.id || '', at: Date.now(), items});
  changed(month);
  return true;
}

const RETRY = '没存上，再点一次就重存';
async function sendScore(date, job, mark) {
  const row = day(date);
  if (mark !== who() || row.sending !== job) return; // 后来又点了别的分：只存后来的
  try {
    if (!row.scoreRead) takeScore(date, await api('/daily-scores?date=' + encodeURIComponent(date)));
    if (mark !== who() || row.sending !== job) return;
    const saved = await api('/daily-scores/' + date, {method:'PUT', body:{score:job.score, version:row.scoreVersion, save_id:job.saveId}});
    if (mark !== who()) return;
    takeScore(date, saved);
    if (row.sending === job) row.sending = null;
    row.scoreStatus = '';
  } catch (error) {
    if (mark !== who()) return;
    let message = error.message || '保存失败';
    if (error.status === 409) { // 别处改过：拿新版本，分还留着，再点一次就按新版本存
      message = '别处改过这天的分';
      try { takeScore(date, await api('/daily-scores?date=' + encodeURIComponent(date))); } catch { /* 下次读到再说 */ }
    }
    if (row.sending === job) {
      if (error.status === 409 && row.score === job.score) { row.sending = null; row.scoreStatus = ''; }
      else { job.failed = true; row.scoreStatus = message + '，' + RETRY; }
    }
    if (job.failed && !isShown(date)) toast(date.slice(5) + ' 的打分没存上：' + message + '。回到那天再点一次就重存。', true);
  }
  changed(date);
  void keepCopy();
}
let shownDates = () => [];
export function watchShown(read) { shownDates = read; }
const isShown = date => shownDates().includes(date);

/** 点了一个分：马上显示，排队存。同一个分正在存或已经存好就不再发；没存上的再点一次就重发。 */
export function saveScore(date, value) {
  const row = day(date);
  if (!Number.isInteger(value) || value < 1 || value > 10 || row.canScore === false) return;
  const sending = row.sending;
  if (sending ? !sending.failed && sending.score === value : row.scoreRead && row.score === value) return;
  const job = {score:value, failed:false, saveId:sending?.failed && sending.score === value ? sending.saveId : crypto.randomUUID()};
  row.sending = job;
  row.scoreStatus = '';
  changed(date);
  const mark = who();
  chain = chain.then(() => sendScore(date, job, mark));
  return chain;
}

// 小标题和碎碎念页原来的规矩一样：最多 40 个字，不能有换行和文件名不支持的符号。
export function titleProblem(value) {
  if ([...value.trim()].length > 40) return '小标题最多 40 个字';
  if (/[\p{Cc}\p{Cf}\u2028\u2029<>:"/\\|?*]/u.test(value)) return '小标题不能有 < > : " / \\ | ? * 这些符号';
  return '';
}
async function sendTitle(date, job, mark) {
  const row = day(date);
  if (mark !== who() || row.titleSending !== job) return;
  try {
    if (!row.titleRead) takeTitle(date, await api('/diary-titles/' + date, {suppressAuthRedirect:true}));
    if (mark !== who() || row.titleSending !== job) return;
    if (row.title === job.title) { row.titleSending = null; row.titleStatus = ''; }
    else {
      const saved = await api('/diary-titles/' + date, {method:'PUT', body:{title:job.title, version:row.titleVersion, save_id:job.saveId},
        suppressAuthRedirect:true});
      if (mark !== who()) return;
      takeTitle(date, saved);
      if (row.titleSending === job) { row.titleSending = null; row.titleStatus = ''; }
    }
  } catch (error) {
    if (mark !== who()) return;
    let message = error.message || '保存失败';
    if (error.status === 409) {
      message = '别处改过这天的小标题';
      try { takeTitle(date, await api('/diary-titles/' + date, {suppressAuthRedirect:true})); } catch { /* 下次读到再说 */ }
    }
    if (row.titleSending === job) {
      if (error.status === 409 && row.title === job.title) { row.titleSending = null; row.titleStatus = ''; }
      else { job.failed = true; row.titleStatus = message + '，没存上，点标题再存一次'; }
    }
    if (job.failed && !isShown(date)) toast(date.slice(5) + ' 的小标题没存上：' + message, true);
  }
  changed(date);
  void keepCopy();
}
/** 改小标题：马上显示，排队存。 */
export function saveTitle(date, value) {
  const row = day(date), title = value.trim();
  if (row.canTitle === false) return;
  const sending = row.titleSending;
  if (sending ? !sending.failed && sending.title === title : row.titleRead && row.title === title) return;
  const job = {title, failed:false, saveId:sending?.failed && sending.title === title ? sending.saveId : crypto.randomUUID()};
  row.titleSending = job;
  row.titleStatus = '';
  changed(date);
  const mark = who();
  chain = chain.then(() => sendTitle(date, job, mark));
  return chain;
}
