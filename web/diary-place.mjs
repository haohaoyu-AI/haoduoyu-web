// 日记看到哪了：哪个月、点开的哪一天、列表滚到哪、翻了几页。记在这个标签页里（sessionStorage），
// 页面刷新、被手机系统收走重开、整页重新摆过以后，返回还能回到原来的月份和位置。
// 只在浏览器历史里那一步的编号对得上时才用：从底栏、侧栏正常进日记没有这个编号，照旧是今天。
// 搜的字不存（只留在内存里）；存的只有日期、月份和几个数字，6 小时后作废，退出登录时删掉。
const DJ_PLACE_KEY = 'haoduoyu.diary.place', DJ_PLACE_MS = 6 * 3600000;
const djPlaceMonth = value => typeof value === 'string' && /^(?:\d{4}-(?:0[1-9]|1[0-2])|recent|all|none)$/.test(value);
const djPlaceDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const djPlaceStore = () => { try { return globalThis.sessionStorage || null; } catch { return null; } };

// 只存日期类型、日期和屏幕位置。旧记录没有这一项，仍可按原来的滚动距离恢复。
function djPlaceRow(row) {
  if (!row || !Number.isFinite(row.top)) return;
  const {attr,value,top} = row;
  if (attr === 'month' ? !djPlaceMonth(value) || value.length !== 7 :
    (attr !== 'date' && attr !== 'week') || !djPlaceDate(value)) return;
  return {attr,value,top};
}

/** place：{step, mode, month, scroll, limit, date, id, jump}。scope 是谁的日记（换了人就不认）。 */
export function djPlaceKeep(scope, place, now = Date.now()) {
  const store = djPlaceStore();
  if (!store || !Number.isSafeInteger(place?.step) || !djPlaceMonth(place.month)) return false;
  const saved = {scope:String(scope || ''), step:place.step, at:now, mode:place.mode === 'search' ? 'search' : 'list', month:place.month,
    scroll:Math.max(0, Math.round(Number(place.scroll) || 0)), limit:Math.max(0, Math.round(Number(place.limit) || 0)),
    date:djPlaceDate(place.date) ? place.date : '', id:typeof place.id === 'string' ? place.id.slice(0,80) : '',
    jump:djPlaceDate(place.jump) ? place.jump : ''};
  if (place.fromCalendar && saved.jump && saved.jump.startsWith(saved.month+'-')) saved.fromCalendar = true;
  if (saved.mode === 'list' && !saved.fromCalendar) saved.row = djPlaceRow(place.row);
  try { store.setItem(DJ_PLACE_KEY, JSON.stringify(saved)); return true; } catch { return false; }
}
/** 这次打开页面是不是「刷新、后退回来、被系统收走后重开」；重新输网址、点书签这种新打开的不算。 */
export function djPlaceReopened() {
  try { return ['reload','back_forward'].includes(globalThis.performance?.getEntriesByType?.('navigation')?.[0]?.type); } catch { return false; }
}
/**
 * 读回这一步记下的位置；编号、人对不上，或者放了太久，都当没有。
 * opened：这次打开页面的时刻。比它还早记下的位置，只在 reopened（刷新、后退、系统重开）时才用——
 * 同一个网址重新输一遍、点书签进来的，浏览器有时会把那一步的编号留着，这种照旧给今天。
 */
export function djPlaceTake(scope, step, now = Date.now(), {opened = 0, reopened = true} = {}) {
  const store = djPlaceStore();
  if (!store || !Number.isSafeInteger(step)) return null;
  let saved;
  try { saved = JSON.parse(store.getItem(DJ_PLACE_KEY) || 'null'); } catch { return null; }
  if (!saved || saved.step !== step || saved.scope !== String(scope || '') || !djPlaceMonth(saved.month)) return null;
  if (!Number.isFinite(saved.at) || now - saved.at > DJ_PLACE_MS || saved.at - now > 60000) return null;
  if (saved.at < opened && !reopened) return null;
  // 从搜索结果点开的：搜的字没存，回去时改成那一天所在的月份，把那一天摆在中间。
  const searched = saved.mode === 'search', date = djPlaceDate(saved.date) ? saved.date : '';
  if (searched && !date) return null;
  const row = !searched && !saved.fromCalendar && djPlaceRow(saved.row);
  return {...(saved.fromCalendar === true ? {fromCalendar:true} : {}), ...(row ? {row} : {}),
    step, mode:'list', query:'', month:searched ? date.slice(0,7) : saved.month,
    scroll:searched ? null : Math.max(0, Number(saved.scroll) || 0), limit:searched ? 0 : Math.max(0, Number(saved.limit) || 0),
    date, id:typeof saved.id === 'string' ? saved.id : '', jump:searched ? date : djPlaceDate(saved.jump) ? saved.jump : ''};
}
export function djPlaceForget() {
  try { djPlaceStore()?.removeItem(DJ_PLACE_KEY); } catch { /* 存不了的浏览器本来就没记 */ }
}
