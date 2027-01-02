import {apiNetwork} from './core/api.mjs';
import {state} from './core/state.mjs';
import {openModal} from './ui/modal.mjs';
import {renderVoiceSummary} from './summary-markdown.mjs';
import {summaryExcerpt} from './diary-preview.mjs';

const monthKeyOf = n => Math.floor(n/12)+'-'+String(n%12+1).padStart(2,'0');
const monthNumber = month => Number(month.slice(0,4))*12+Number(month.slice(5))-1;

// 单月即使没有日记也要查。「全部」由月稿目录分页，不能从有日记的月份反推。
export function listMonths(month, today) {
  return month === 'recent' || month === 'all' || month === 'none' || month > today.slice(0,7) ? [] : [month];
}
export function calendarMonths(month, yearView, today) {
  if (yearView === 'decade') return [];
  if (!yearView) return listMonths(month,today);
  const first = monthNumber(month.slice(0,4)+'-01');
  return Array.from({length:12},(_,i) => monthKeyOf(first+i)).filter(key => key <= today.slice(0,7));
}

// 日行和目录里的月末按同一个方向归并。仍按原来的日行数翻页，稀疏年份每页最多带六份月稿。
// 未展示的月稿及排在它后面的日记一起留到「查看更多」，不在已经读过的位置插页。
function monthPage(versions, days, today, order, limit, pageSize) {
  const months = [...versions.keys()].filter(key => key <= today.slice(0,7)).sort();
  if (order !== 'asc') months.reverse();
  const max = 6 * Math.ceil(limit/pageSize);
  let i = 0, j = 0;
  while (i < limit && (i < days.length || j < months.length)) {
    const day = days[i]?.date.slice(0,7), month = months[j];
    if (month && (!day || (order === 'asc' ? month < day : month >= day))) {
      if (j === max) break;
      j++;
    } else i++;
  }
  return {days:days.slice(0,i), months:months.slice(0,j).sort(), moreDays:i < days.length, more:i < days.length || j < months.length};
}

const monthFresh = at => Date.now()-at < 300000;
const monthOptions = signal => ({signal, silent:true, headers:{'X-Diary-Owner':state.me?.recordingScope || 'unverified'}});
// 无参接口只给月份和版号。空目录也算读过，出错则留给用户重试。
async function monthDirectory(request, signal) {
  const {items} = await request('/assistant/monthly',monthOptions(signal));
  if (!Array.isArray(items)) return;
  const versions = new Map();
  for (const {month,version} of items) {
    if (typeof month !== 'string' || !/^(?!0000)\d{4}-(0[1-9]|1[012])$/.test(month) || !Number.isSafeInteger(version) || version < 1) return;
    versions.set(month,Math.max(version,versions.get(month) || 0));
  }
  return versions;
}

// 缓存只属于本次日记页和已核实的主人。空月也记五分钟，失败不记为空，重试只补缺口。
// 列表、年月标题、全年格共享同一个在途请求。相邻月份合并，每次不超过 12 个月，跨年也能连着读。
export function monthlyBook(signal, owner, request = apiNetwork) {
  const rows = new Map(), checked = new Map(), pending = new Map();
  const fresh = month => monthFresh(checked.get(month));
  let identity, session, directory, asking;
  function current() {
    const who = !signal.aborted && owner();
    if (who !== identity) {
      rows.clear(); checked.clear(); pending.clear();
      identity = who;
      session = who && {};
      directory = asking = null;
    }
    return session;
  }
  signal.addEventListener('abort',current,{once:true});
  async function readDirectory() {
    const who = current();
    if (!who) return false;
    if (monthFresh(directory?.at)) return true;
    if (asking) return asking;
    const job = asking = monthDirectory(request,signal).then(versions => {
      if (!versions || current() !== who) return false;
      for (const [key,version] of versions) {
        if ((rows.get(key)?.version || 0) < version) { rows.delete(key); checked.delete(key); }
      }
      directory = {versions, at:Date.now()};
      return true;
    }).catch(() => false).finally(() => { if (asking === job) asking = null; });
    return job;
  }
  async function load(months, who) {
    const from = months[0], to = months.at(-1);
    const {items} = await request('/assistant/monthly?from='+from+'&to='+to,monthOptions(signal));
    if (current() !== who || !Array.isArray(items)) return false;
    const received = new Map();
    for (const {month,markdown,version} of items) {
      if (!months.includes(month) || typeof markdown !== 'string' || !markdown.trim() ||
          !Number.isSafeInteger(version) || version <= 0) return false;
      if (!(received.get(month)?.version >= version)) received.set(month,{month,markdown,version,preview:summaryExcerpt(markdown)});
    }
    if (months.some(key => directory?.versions.get(key) > (received.get(key)?.version || 0))) return false;
    for (const key of months) {
      if (received.has(key)) {
        rows.set(key,received.get(key));
        directory?.versions.set(key,received.get(key).version);
      } else rows.delete(key);
      checked.set(key,Date.now());
    }
    return true;
  }
  async function read(months) {
    const who = current();
    if (!who) return false;
    const jobs = new Set(), groups = [];
    for (const month of months) {
      if (fresh(month)) continue;
      if (pending.has(month)) { jobs.add(pending.get(month)); continue; }
      const group = groups.at(-1);
      if (group && group.length < 12 && monthNumber(month) === monthNumber(group.at(-1))+1) group.push(month);
      else groups.push([month]);
    }
    for (const group of groups) {
      const job = load(group,who).catch(() => false).finally(() => {
        for (const month of group) if (pending.get(month) === job) pending.delete(month);
      });
      jobs.add(job);
      for (const month of group) pending.set(month,job);
    }
    return (await Promise.all(jobs)).every(Boolean) && current() === who;
  }
  function page(days, today, order, limit, pageSize) {
    current();
    return monthPage(directory?.versions || rows,days,today,order,limit,pageSize);
  }
  return {read, readDirectory, page, get indexed() { return Boolean(current() && monthFresh(directory?.at)); },
    ready:months => current() && months.every(fresh), get rows() { current(); return rows; }};
}

// 月稿只读，不走周稿的保存、草稿和版本接口。
export function openMonthly({month,markdown}) {
  const title=month.slice(0,4)+'年'+Number(month.slice(5))+'月';
  const html=renderVoiceSummary([{format:'markdown',points:[markdown]}]);
  openModal('月小结 · '+title,'<div id="monthly" class="dj-summary-reader">'+html+'</div>');
}
