import {apiNetwork} from './core/api.mjs';
import {state} from './core/state.mjs';
import {openModal} from './ui/modal.mjs';
import {renderVoiceSummary} from './summary-markdown.mjs';
import {summaryExcerpt} from './diary-preview.mjs';

const monthKeyOf = n => Math.floor(n/12)+'-'+String(n%12+1).padStart(2,'0');
const monthNumber = month => Number(month.slice(0,4))*12+Number(month.slice(5))-1;

// 「全部」只查已经翻到的月份，按具体的年月去重。只选一月时即使没有日记也要查。
export function listMonths(month, today, days) {
  const end = today.slice(0,7);
  if (month !== 'all') return month === 'none' || month > end ? [] : [month];
  return [...new Set([end,...days.map(row => row.date.slice(0,7))])].filter(key => key <= end).sort();
}
export function calendarMonths(month, yearView, today) {
  if (yearView === 'decade') return [];
  if (!yearView) return listMonths(month,today);
  const first = monthNumber(month.slice(0,4)+'-01');
  return Array.from({length:12},(_,i) => monthKeyOf(first+i)).filter(key => key <= today.slice(0,7));
}

// 缓存只属于本次日记页和已核实的主人。空月也记五分钟，失败不记为空，重试只补缺口。
// 列表、年月标题、全年格共享同一个在途请求。相邻月份合并，每次不超过 12 个月，跨年也能连着读。
export function monthlyBook(signal, owner, request = apiNetwork) {
  const rows = new Map(), checked = new Map(), pending = new Map();
  const fresh = month => Date.now() - checked.get(month) < 300000;
  let identity;
  function current() {
    const who = !signal.aborted && owner();
    if (who !== identity) {
      rows.clear(); checked.clear(); pending.clear();
      identity = who;
    }
    return who;
  }
  signal.addEventListener('abort',current,{once:true});
  async function load(months, who) {
    const from = months[0], to = months.at(-1);
    const {items} = await request('/assistant/monthly?from='+from+'&to='+to,
      {signal, silent:true, headers:{'X-Diary-Owner':state.me?.recordingScope || 'unverified'}});
    if (current() !== who || !Array.isArray(items)) return false;
    const received = new Map();
    for (const {month,markdown,version} of items) {
      if (!months.includes(month) || typeof markdown !== 'string' || !markdown.trim() ||
          !Number.isSafeInteger(version) || version <= 0) return false;
      if (!(received.get(month)?.version >= version)) received.set(month,{month,markdown,version,preview:summaryExcerpt(markdown)});
    }
    for (const key of months) {
      if (received.has(key)) rows.set(key,received.get(key)); else rows.delete(key);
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
  return {read, ready:months => current() && months.every(fresh), get rows() { current(); return rows; }};
}

// 月稿只读，不走周稿的保存、草稿和版本接口。
export function openMonthly({month,markdown}) {
  const title=month.slice(0,4)+'年'+Number(month.slice(5))+'月';
  const html=renderVoiceSummary([{format:'markdown',points:[markdown]}]);
  openModal('月小结 · '+title,'<div id="monthly" class="dj-summary-reader">'+html+'</div>');
}
