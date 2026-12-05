// 专注统计页：今天 / 本周 / 本月，按标签筛；所有设备合计，北京时间。
import {api} from "../core/api.mjs";
import {$, e, icon} from "../core/dom.mjs";
import {bjtDate} from "../core/format.mjs";
import {state} from "../core/state.mjs";
import {replacePageContent} from "../ui/entry.mjs";
import {toast} from "../ui/toast.mjs";
import {forgetTodoTotals, formatDuration, onFocusChange, refreshFocus} from "../focus-controller.mjs";

const view = {period: "day", date: "", label: "", data: null, tags: null, error: "", moved: false};
const PERIODS = [["day", "今天"], ["week", "本周"], ["month", "本月"]];
const WEEK = ["一", "二", "三", "四", "五", "六", "日"];
const shiftDay = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
function shiftPeriod(n) {
  const date = view.date || bjtDate();
  if (view.period === "day") return shiftDay(date, n);
  if (view.period === "week") return shiftDay(date, 7 * n);
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}
function rangeTitle(data) {
  const today = bjtDate(), md = day => `${+day.slice(5, 7)}月${+day.slice(8, 10)}日`;
  if (view.period === "day") return data.from === today ? `今天 · ${md(data.from)}` : md(data.from);
  if (view.period === "week") return `${md(data.from)} – ${md(data.to)}${data.from <= today && today <= data.to ? "（本周）" : ""}`;
  return `${data.from.slice(0, 4)}年${+data.from.slice(5, 7)}月${data.from <= today && today <= data.to ? "（本月）" : ""}`;
}
function periodName() { return view.period === "day" ? "今天" : view.period === "week" ? "本周" : "本月"; }
const clockTime = stamp => {
  const d = new Date(Date.parse(stamp) + 8 * 3600000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};
const md = stamp => { const d = new Date(Date.parse(stamp) + 8 * 3600000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };

function bars(data) {
  if (view.period === "day") return "";
  const max = Math.max(...data.days.map(day => day.seconds), 1), today = bjtDate();
  const cells = data.days.map(day => {
    const weekday = WEEK[(new Date(day.date + "T00:00:00Z").getUTCDay() + 6) % 7];
    const name = view.period === "week" ? weekday : String(+day.date.slice(8, 10));
    const h = Math.round(day.seconds / max * 100);
    return `<div class="focus-bar${day.date === today ? " is-today" : ""}" title="${e(day.date)} ${e(formatDuration(day.seconds))}">` +
      `<span class="focus-bar-fill" data-focus-pct="${h}"></span><small>${e(name)}</small></div>`;
  }).join("");
  return `<div class="focus-bars is-${view.period}" role="img" aria-label="每天专注时长">${cells}</div>`;
}
function list(title, rows, name) {
  if (!rows.length) return "";
  const max = Math.max(...rows.map(row => row.seconds), 1);
  return `<section class="focus-list"><h3>${title}</h3><ul>${rows.map(row => `<li><span class="focus-list-name">${name(row)}</span>` +
    `<span class="focus-list-track"><span data-focus-var="w" data-focus-pct="${Math.round(row.seconds / max * 100)}"></span></span>` +
    `<span class="focus-list-time">${formatDuration(row.seconds, {short: true})}</span></li>`).join("")}</ul></section>`;
}
function sessions(data) {
  if (!data.sessions.length) return "";
  const rows = data.sessions.slice(0, 50).map(row => `<li class="focus-session${row.status !== "finished" ? " is-live" : ""}">` +
    `<span class="focus-session-time">${view.period === "day" ? "" : md(row.started_at) + " "}${clockTime(row.started_at)}` +
    `${row.ended_at ? "–" + clockTime(row.ended_at) : row.status === "paused" ? " 暂停中" : " 进行中"}</span>` +
    `<span class="focus-session-main">${row.todo_text ? e(row.todo_text) : "专注"}${row.label ? ` <span class="focus-tag">${e(row.label)}</span>` : ""}` +
    `${row.device ? `<small>${e(row.device)}</small>` : ""}</span>` +
    `<span class="focus-session-len">${formatDuration(row.seconds_in_range, {short: true})}</span>` +
    (row.status === "finished" ? `<button class="icon-button focus-session-delete" type="button" data-action="focus-delete" data-id="${e(row.id)}" ` +
      `data-version="${row.version}" aria-label="删除这条专注记录">${icon("close", 15)}</button>` : "") + `</li>`).join("");
  return `<section class="focus-list"><h3>专注记录</h3><ul class="focus-sessions">${rows}</ul></section>`;
}
function renderBody() {
  const data = view.data;
  const tabs = PERIODS.map(([value, label]) => `<button class="btn todo-page-tab" type="button" data-action="focus-period" data-period="${value}" ` +
    `aria-current="${view.period === value ? "page" : "false"}">${label}</button>`).join("");
  const tags = ["", ...(view.tags || [])].map(tag => `<button class="btn small${view.label === tag ? " is-on" : ""}" type="button" ` +
    `data-action="focus-label" data-value="${e(tag)}" aria-pressed="${view.label === tag}">${tag ? e(tag) : "全部"}</button>`).join("");
  if (view.error && !data) return `<div class="card error-panel" role="alert"><h3>专注统计读取失败</h3><p>${e(view.error)}</p>` +
    `<button class="btn" data-action="focus-reload">${icon("refresh")}重新加载</button></div>`;
  if (!data) return `<div class="focus-page"><nav class="todo-page-tabs" aria-label="统计范围">${tabs}</nav><p class="muted">正在读取…</p></div>`;
  const avg = view.period === "day" ? "" : `<span>日均 ${formatDuration(data.total_seconds / data.days.length, {short: true})}</span>`;
  return `<div class="focus-page"><nav class="todo-page-tabs" aria-label="统计范围">${tabs}</nav>
<div class="ui-day-head"><div role="group" aria-label="切换时间">
<button class="btn" type="button" data-action="focus-shift" data-step="-1" aria-label="上一段">‹</button>
<span class="ui-day-title">${e(rangeTitle(data))}</span><button class="btn" type="button" data-action="focus-shift" data-step="1" aria-label="下一段">›</button>
${data.from <= bjtDate() && bjtDate() <= data.to ? "" :
  `<button class="btn text ui-today-link" type="button" data-action="focus-shift" data-step="0">回到${periodName()}</button>`}</div></div>
<div class="focus-label-filter" role="group" aria-label="按标签筛选">${tags}</div>
<section class="ui-card focus-total"><p class="focus-total-label">${view.label ? e(view.label) + " · " : ""}专注合计</p>
<p class="focus-total-value">${formatDuration(data.total_seconds)}</p><p class="focus-total-meta"><span>${data.session_count} 次</span>${avg}</p>
${bars(data)}</section>
${data.session_count ? `<div class="ui-card focus-lists">${view.label ? "" : list("按标签", data.labels, row => row.label ? e(row.label) : "无标签")}
${list("按待办", data.todos, row => e(row.todo_text || "（待办）"))}${sessions(data)}</div>` :
  `<p class="muted focus-empty">这段时间还没有专注记录。点右上角「专注」开始一次。</p>`}
<p class="muted focus-note">家里电脑、公司电脑、手机和网页的专注都会合在一起算，按北京时间切日。</p></div>`;
}
export function renderFocusPage() { return renderBody(); }
function paint() { if (state.page === "focus" && $("#page-content")) replacePageContent(renderBody(), false); }
let loadTicket = 0;
export async function loadFocusPage(context) {
  // 进页面时回到当前（过了零点也不会停在昨天）；用户自己翻到别的日子才保留。
  if (!view.date || context && !view.moved) view.date = bjtDate();
  const ticket = ++loadTicket;
  const params = new URLSearchParams({period: view.period, date: view.date});
  if (view.label) params.set("label", view.label);
  try {
    const [data, settings] = await Promise.all([api("/focus/summary?" + params, {context}),
      api("/widget-settings", {context}).catch(() => null)]);
    if (ticket !== loadTicket) return renderBody(); // 点得快时，只认最后一次的结果
    // 每次都重读标签，碎碎念里新建的标签不用刷新整页就能筛。
    if (Array.isArray(settings?.available)) view.tags = settings.available.filter(tag => typeof tag === "string" && tag !== "全部");
    view.data = data; view.error = "";
  } catch (error) {
    if (error.name === "AbortError") throw error;
    if (ticket === loadTicket) { view.error = error.message; view.data = null; }
  }
  return renderBody();
}
async function reload() {
  view.data = null; paint();
  const ticket = loadTicket + 1;
  await loadFocusPage();
  if (ticket === loadTicket) paint();
}
export function setFocusPeriod(period) { view.period = period; view.date = bjtDate(); view.moved = false; return reload(); }
export function setFocusLabel(label) { view.label = label; return reload(); }
export function shiftFocusPeriod(step) { view.date = step ? shiftPeriod(step) : bjtDate(); view.moved = Boolean(step); return reload(); }
export const reloadFocusPage = reload;
export async function deleteFocusSession({target}) {
  if (!confirm("删除这条专注记录？删除后不再计入统计。")) return;
  try {
    await api("/focus/sessions/" + encodeURIComponent(target.dataset.id), {method: "DELETE", body: {version: Number(target.dataset.version)}});
    toast("已删除"); forgetTodoTotals();
  } catch (error) { toast(error.message || "没有删掉，请重试", true); }
  await refreshFocus(); await reload();
}
// 开始、结束专注后，统计页跟着刷新。
let lastId = null, lastStatus = null;
onFocusChange(session => {
  const id = session?.id ?? null, status = session?.status ?? null;
  if (state.page === "focus" && (id !== lastId || status !== lastStatus) && view.data) void reload();
  lastId = id; lastStatus = status;
});
