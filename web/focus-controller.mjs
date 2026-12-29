import {createFocusRead} from "./core/focus-read.mjs";
// 专注：顶栏按钮、专注面板、跨设备接力。专注记录存在网站上（/api/v1/focus/...），
// 哪台设备开始的都一样，别的设备能看到、暂停、继续或结束。时间以服务器为准。
// 统计也在面板里：今天合计 + 本周 / 本月每日条形图。专注不再分标签（旧数据的 label 字段留着，界面不用）。
import {api} from "./core/api.mjs";
import {$, $$, e, icon} from "./core/dom.mjs";
import {bjtDate} from "./core/format.mjs";
import {state, runtime} from "./core/state.mjs";
import {storage} from "./core/storage.mjs";
import {openModal, closeModal} from "./ui/modal.mjs";
import {canPlan,planRequest} from "./core/todo-plan-store.mjs";
import {actionToast,toast} from "./ui/toast.mjs";

const focus = {session: null, todaySeconds: 0, fetchedAt: 0, loaded: false, busy: false, tags: null, tagsAt: 0, message: "", todoTotals: new Map(),
  todoTags: new Map(), pendingIds: new Set(), finishing: false, listeners: new Set(),
  stats: {period: "week", data: null, error: false, seq: 0}};
const DURATIONS = [15, 25, 45, 60, 90, 0];
const deviceName = () => {
  const ua = globalThis.navigator?.userAgent || "";
  if (window.__haoduoyuDesktopVersion || window.chrome?.webview) return "桌面端";
  if (/Android/i.test(ua)) return "安卓手机";
  if (/iPhone|iPad/i.test(ua)) return "苹果手机";
  return "网页";
};
export function formatDuration(seconds, {short = false} = {}) {
  const s = Math.max(0, Math.floor(seconds || 0)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  if (short) return h ? `${h}时${m ? m + "分" : ""}` : m ? `${m}分` : s ? "不到1分" : "0分";
  return h ? `${h} 小时 ${m} 分` : `${m} 分钟`;
}
const clock = seconds => {
  const s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : String(m).padStart(2, "0")) + ":" + String(r).padStart(2, "0");
};
/** 本次已专注秒数（进行中时按本机时钟往前走）。 */
const capSeconds = s => s?.planned_seconds || 86400; // 和网站一样：定时的到计划时长为止，不限时的最多 24 小时
function liveSeconds() {
  const s = focus.session;
  if (s?.status !== "running") return 0;
  return Math.max(0, Math.min((Date.now() - focus.fetchedAt) / 1000, capSeconds(s) - s.focused_seconds));
}
function elapsed() {
  const s = focus.session;
  return s ? s.focused_seconds + liveSeconds() : 0;
}
function remaining() {
  const s = focus.session;
  return s?.planned_seconds ? s.planned_seconds - elapsed() : null;
}
function todayTotal() {
  return focus.todaySeconds + (focus.session?.local ? 0 : liveSeconds());
}
export function onFocusChange(callback) { focus.listeners.add(callback); return () => focus.listeners.delete(callback); }
function changed() { paintFocusChips(); paintFocusPanel(); for (const callback of focus.listeners) callback(focus.session); }
// 计时只用「这次读到的秒数 + 本机读完后过了多久」，不用本机的绝对时间，所以本机时钟偏了也不影响。
function accept(current) {
  const session = current?.session;
  if (session !== null && (typeof session !== "object" || typeof session?.id !== "string" || !Number.isFinite(session.focused_seconds))) return false;
  if (session && session.id !== focus.review?.row.id) focus.review = null;
  focus.session = session; focus.todaySeconds = Number.isFinite(current.today?.total_seconds) ? current.today.total_seconds : focus.todaySeconds;
  focus.fetchedAt = Date.now(); focus.loaded = true;
  return true;
}

export function notifyFocusHost() {
  try { window.chrome?.webview?.postMessage('focus-changed'); } catch {}
}
let refreshSeq = 0, readingFocus, lastFocusRead = 0;
const focusOwner = () => JSON.stringify([runtime.sessionEpoch,state.me?.id,state.me?.recordingScope,canPlan()]);
export const readFocusCurrent = createFocusRead(marker => api("/focus/current", {headers: {"X-Focus-Check": marker}}), focusOwner);
function checkFocusOwner() {
  const owner = focusOwner();
  if (focus.owner !== owner) {
    ++refreshSeq;
    Object.assign(focus,{owner,session:null,todaySeconds:0,loaded:false,message:"",review:null,busy:false,finishing:false,
      finishFailed:null,tags:null,tagsAt:0,todoTotals:new Map(),todoTags:new Map(),pendingIds:new Set(),
      stats:{period:"week",data:null,error:false,seq:0}});
    draft = {minutes:25,todo:null};
    liveTodo = null;
    readingFocus = null;
    lastFocusRead = 0;
  }
  return owner;
}
export async function refreshFocus(force = false) {
  const owner = checkFocusOwner();
  if (!state.me || globalThis.navigator?.onLine === false || focus.session?.local) return;
  if (!force && readingFocus) return readingFocus;
  const seq = ++refreshSeq;
  lastFocusRead = Date.now();
  const job = readFocusCurrent(force).then(current => {
    if (owner !== focusOwner() || seq !== refreshSeq || focus.session?.local) return;
    const next = current?.session, prev = focus.session;
    if (prev && next?.id === prev.id && next.version < prev.version) return;
    if (accept(current)) changed();
  }).catch(() => {}).finally(() => { if (seq === refreshSeq) readingFocus = null; });
  readingFocus = job;
  return job;
}
// 断网新开的计时留在这一页。绝不把本机暂停、继续、结束写到别的设备已开始的那一轮。
function localFocus(action) {
  ++refreshSeq;
  readingFocus = null;
  const seconds = Math.floor(elapsed());
  if (action === 'start') {
    focus.session = {id:crypto.randomUUID(),local:true,focused_seconds:0,status:'running',planned_seconds:draft.minutes*60,
      started_at:new Date().toISOString(),todo_text:draft.todo?.text};
  } else if (action === 'finish') {
    focus.session = null;
    toast('本机计时结束，' + formatDuration(seconds) + '，未计入共享统计');
    void refreshFocus(true);
  } else {
    Object.assign(focus.session,{focused_seconds:seconds,status:action === 'pause' ? 'paused' : 'running'});
  }
  focus.fetchedAt = Date.now();
  changed();
}
export function focusChip() {
  checkFocusOwner();
  return `<button class="focus-chip${focus.session ? "" : " is-idle"}" type="button" data-action="focus-open" aria-haspopup="dialog"` +
    `${focus.session ? "" : ' aria-label="开始专注" title="专注" data-tip="专注"'}>${chipInner()}</button>`;
}
function chipInner() {
  const s = focus.session;
  // 少字版：没在专注时只留 ⏱，今天专注了多久在面板里看。
  if (!s) return `${icon("timer", 18)}<span class="sr-only">专注</span>`;
  const left = remaining(), paused = s.status === "paused";
  const time = left !== null ? clock(Math.max(0, left)) : clock(elapsed());
  return `${icon("timer", 16)}<span class="focus-chip-text"><span class="focus-chip-label">
  ${s.local ? "仅本机 " : ""}${paused ? "已暂停" : "专注中"} </span><b>${time}</b></span>`;
}
function paintFocusChips() {
  for (const chip of $$(".focus-chip")) {
    chip.innerHTML = chipInner();
    chip.classList.toggle("is-running", focus.session?.status === "running");
    chip.classList.toggle("is-paused", focus.session?.status === "paused");
    chip.classList.toggle("is-idle", !focus.session);
    if (focus.session) { chip.removeAttribute("title"); delete chip.dataset.tip; } else { chip.title = "专注"; chip.dataset.tip = "专注"; }
    chip.setAttribute("aria-label", focus.session ? `专注${focus.session.status === "paused" ? "已暂停" : "进行中"}，打开专注面板` : "开始专注");
  }
}

// ---- 面板 ----
let draft = {minutes: 25, todo: null};
function lastMinutes() {
  const raw = storage.get("haoduoyu.focus.minutes"), value = Number(raw);
  return raw !== null && raw !== "" && DURATIONS.includes(value) ? value : 25;
}
async function focusTags() {
  const owner = checkFocusOwner();
  // 五分钟内用缓存；碎碎念里新建的标签过一会儿就能选到。读失败不缓存，下次再试。
  if (focus.tags && Date.now() - focus.tagsAt < 300000) return focus.tags;
  try {
    const available = (await api("/widget-settings"))?.available;
    if (owner !== focusOwner()) return [];
    if (Array.isArray(available)) { focus.tags = available.filter(tag => typeof tag === "string" && tag !== "全部"); focus.tagsAt = Date.now(); }
  } catch { /* 用上次的或默认的 */ }
  return focus.tags || ["工作", "生活"];
}
export async function openFocusPanel({todo = null} = {}) {
  checkFocusOwner();
  if (todo) focus.review = null;
  draft = {minutes: lastMinutes(), todo};
  focus.message = "";
  openModal("专注", `<div id="focus-panel" class="focus-panel"></div>`);
  paintFocusPanel();
  await Promise.all([refreshFocus(), loadFocusStats()]);
}
function chips(name, options, selected) {
  return options.map(([value, label]) => `<button class="btn small${value === selected ? " is-on" : ""}" type="button" data-action="focus-pick" ` +
    `data-field="${name}" data-value="${e(value ?? "")}" aria-pressed="${value === selected}">${e(label)}</button>`).join("");
}
function paintFocusPanel() {
  const root = $("#focus-panel");
  if (!root) return;
  const s = focus.session, busy = focus.busy ? "disabled" : "";
  if (s) {
    const left = remaining(), paused = s.status === "paused", over = left !== null && left <= 0;
    const big = left !== null ? clock(Math.max(0, left)) : clock(elapsed());
    root.innerHTML = `<div class="focus-now${paused ? " is-paused" : ""}">
<p class="focus-now-state" aria-live="polite">${over ? "时间到了" : paused ? "已暂停" : "专注中"}</p>
<p class="focus-now-clock" data-focus-clock>${big}</p>
<p class="focus-now-meta">${left !== null ? `计划 ${formatDuration(s.planned_seconds)} · ` : ""}已专注 <span data-focus-elapsed>${
  formatDuration(elapsed())}</span></p>
${s.todo_text ? `<p class="focus-now-todo">${icon("check", 15)}${e(s.todo_text)}</p>` : ""}
<p class="muted focus-now-device">开始于 ${e(beijingTime(s.started_at))}${s.device ? `，最近在${e(s.device)}上操作` : ""}。
  ${s.local ? '仅本机，关闭页面后停止，不计入共享统计' : globalThis.navigator?.onLine === false ? '已离线，联网后可操作' : '任何设备都能接着操作'}</p>
<div class="focus-actions">${paused ? `<button class="btn primary" type="button" data-action="focus-resume" ${busy}>继续</button>` :
  `<button class="btn" type="button" data-action="focus-pause" ${busy}>暂停</button>`}
<button class="btn${paused ? "" : " primary"}" type="button" data-action="focus-finish" ${busy}>结束</button></div>
<p class="form-message" role="alert">${e(focus.message)}</p></div>${statsBlock()}`;
    applyBarHeights(root);
    return;
  }
  if (focus.review) { paintFocusReview(root, focus.review); return; }
  root.innerHTML = `<div class="focus-start">
${draft.todo ? `<p class="focus-now-todo">${icon("check", 15)}${e(draft.todo.text)}${
  draft.todo.seconds ? `<small>已累计 ${formatDuration(draft.todo.seconds)}</small>` : ""}</p>` : ""}
<div class="focus-field"><span class="focus-field-label sr-only">时长</span><div class="focus-chips">
${chips("minutes", DURATIONS.map(n => [String(n), n ? n + " 分钟" : "不限时"]), String(draft.minutes))}</div></div>
<div class="focus-actions"><button class="btn primary focus-go" type="button" data-action="focus-start" ${busy}>
  ${icon("timer", 17)}${globalThis.navigator?.onLine === false ? "开始计时（仅本机）" : "开始专注"}</button></div>
<p class="form-message" role="alert">${e(focus.message)}</p></div>${statsBlock()}`;
  applyBarHeights(root);
}

// The timer has already been saved. Nothing in this step changes a task without a click.
export function setTodoFocusHandler(handler) { focus.completeTodo = handler; }
function offerFocusReview(row) {
  if (!row.todo_id || !canPlan()) return;
  const review = focus.review = {row,owner:focusOwner(),loading:true};
  const current = () => review === focus.review && review.owner === focusOwner();
  if (!$("#focus-panel")) actionToast("专注已记下", "查看待办", async () => {
    if (current()) await openFocusPanel();
  });
  void planRequest("?id=" + encodeURIComponent(row.todo_id)).then(result => {
    if (current()) review.task = result;
  }).catch(() => {}).finally(() => {
    if (current()) { review.loading = false; paintFocusPanel(); }
  });
}
function paintFocusReview(root, review) {
  const {row,task} = review, busy = review.saving ? "disabled" : "";
  const text = task?.row.text || row.todo_text || "";
  const label = review.loading ? "正在核对待办…" : !task ? "待办暂时不可用" :
    task.habit ? "记一次" : task.row.completed ? "待办已完成" : "完成待办";
  const canComplete = task && (task.habit || !task.row.completed);
  root.innerHTML = `<div class="focus-now"><p class="focus-now-state">本轮专注已保存</p>
    <p class="focus-now-clock">${clock(row.focused_seconds)}</p><p class="focus-now-todo">${e(text)}</p>
    <div class="focus-actions tp-after">
    <button class="btn" type="button" data-after-focus="later" ${busy}>稍后继续</button>
    <button class="btn" type="button" data-after-focus="again" ${busy}>再来一轮</button>
    <button class="btn primary" type="button" data-after-focus="complete" ${canComplete ? busy : "disabled"}>${label}</button></div>
    <p class="form-message" role="alert">${e(focus.message)}</p></div>${statsBlock()}`;
  applyBarHeights(root);
  for (const button of root.querySelectorAll("[data-after-focus]")) button.addEventListener("click", async () => {
    const current = () => review === focus.review && review.owner === focusOwner();
    if (!current() || review.saving || focus.session) return;
    const action = button.dataset.afterFocus;
    if (action === "again") {
      focus.review = null;
      draft = {minutes:(row.planned_seconds || 0) / 60,todo:{id:task?.row.id || row.todo_id,text}};
      await startFocus();
      return;
    }
    if (action === "complete") {
      if (!canComplete || !focus.completeTodo) return;
      review.saving = true;
      paintFocusPanel();
      try { await focus.completeTodo(task); }
      catch (error) {
        if (current()) { review.saving = false; focus.message = error.message; paintFocusPanel(); }
        return;
      }
    }
    if (current()) {
      focus.review = null;
      if (root.isConnected) closeModal();
    }
  });
}

// ---- 面板里的小统计：今天合计（大字）+ 本周 / 本月合计和每日条形图 ----
const WEEK = ["一", "二", "三", "四", "五", "六", "日"];
function statsBlock() {
  const {period, data, error} = focus.stats;
  const tabs = [["week", "本周"], ["month", "本月"]].map(([value, label]) => `<button class="btn small${value === period ? " is-on" : ""}" ` +
    `type="button" data-action="focus-stats-period" data-period="${value}" aria-pressed="${value === period}">${label}</button>`).join("");
  const ready = data && data.period === period;
  const body = ready ? `<p class="focus-stats-sum">${period === "week" ? "本周" : "本月"}合计 <b>${e(formatDuration(data.total_seconds))}</b></p>${bars(data)}`
    : `<p class="muted focus-stats-sum${error ? "" : " hdy-wait"}">${error ? "统计没读到，稍后再打开看看" : "正在读取…"}</p>
<div class="focus-bars" aria-hidden="true"></div>`;
  return `<section class="focus-stats" aria-label="专注统计"><p class="focus-stats-label">今天合计</p>
<p class="focus-stats-today" data-focus-today>${e(formatDuration(todayTotal()))}</p>
<div class="focus-chips focus-stats-tabs" role="group" aria-label="统计范围">${tabs}</div>${body}
</section>`;
}
// 统计返回时保留手指下的操作按钮。读数期间用同高的空图表占位，防止底部面板上移。
function paintFocusStats() {
  const root = $("#focus-panel"), stats = root?.querySelector(".focus-stats");
  if (!stats) return;
  stats.outerHTML = statsBlock();
  applyBarHeights(root);
}
function bars(data) {
  const days = Array.isArray(data.days) ? data.days : [];
  if (!days.length) return "";
  // 比例至少按 30 分钟算：只专注了几秒时柱子不会顶满，和「0 分钟」对得上。
  const max = Math.max(...days.map(day => day.seconds), 1800), today = bjtDate();
  const cells = days.map(day => {
    const name = data.period === "week" ? WEEK[(new Date(day.date + "T00:00:00Z").getUTCDay() + 6) % 7] : String(+day.date.slice(8, 10));
    return `<div class="focus-bar${day.date === today ? " is-today" : ""}" title="${e(day.date)} ${e(formatDuration(day.seconds))}">` +
      `<span class="focus-bar-fill" data-focus-pct="${Math.round(day.seconds / max * 100)}"></span><small>${e(name)}</small></div>`;
  }).join("");
  return `<div class="focus-bars is-${data.period}" role="img" aria-label="每天专注时长">${cells}</div>`;
}
// 页面不许内联样式：柱子高度从 data 属性换成 CSS 变量。
function applyBarHeights(root) {
  for (const node of root.querySelectorAll("[data-focus-pct]")) {
    const pct = Number(node.dataset.focusPct);
    node.style.setProperty("--h", Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) + "%" : "0%");
  }
}
async function loadFocusStats() {
  if (!state.me || !$("#focus-panel")) return;
  const owner = focusOwner(), stats = focus.stats, seq = ++stats.seq, period = stats.period;
  try {
    const data = await api("/focus/summary?" + new URLSearchParams({period, date: bjtDate()}));
    if (owner !== focusOwner() || stats !== focus.stats || seq !== stats.seq) return; // 点得快时只认最后一次
    stats.data = {...data, period}; stats.error = false;
  } catch { if (owner !== focusOwner() || stats !== focus.stats || seq !== stats.seq) return; stats.error = true; }
  paintFocusStats();
}
// 开始、暂停、结束（本机或别的设备）后，开着的面板里的统计跟着重读。
let statsKey = "";
onFocusChange(session => {
  const key = session ? session.id + ":" + session.status : "";
  if (key !== statsKey && $("#focus-panel")) void loadFocusStats();
  statsKey = key;
});
/** 旧的专注统计页链接（?page=focus）：路由已换成待办页，这里接着把专注面板打开。 */
export function openFocusFromRoute() {
  if (!state.focusPanelFromRoute) return;
  state.focusPanelFromRoute = false;
  if (state.me) void openFocusPanel();
}
export function setFocusStatsPeriod(period) {
  if (period !== "week" && period !== "month") return;
  focus.stats.period = period;
  paintFocusStats();
  return loadFocusStats();
}
function beijingTime(stamp) {
  const d = new Date(Date.parse(stamp) + 8 * 3600000);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}
export function pickFocusOption({target}) {
  const {field, value} = target.dataset;
  if (field === "minutes") { draft.minutes = Number(value); storage.set("haoduoyu.focus.minutes", value); }
  paintFocusPanel();
}
// 提示记在状态里，面板重画后还在，不会一闪就没。
function panelMessage(text) {
  focus.message = text || "";
  const node = $("#focus-panel .form-message");
  if (node) node.textContent = focus.message; else if (text) toast(text, true);
}

async function write(path, body, method = "POST") {
  if (focus.busy) return null;
  const owner = focusOwner();
  ++refreshSeq; readingFocus = null;
  focus.busy = true; paintFocusPanel();
  try {
    const row = await api(path, {method, body});
    if (owner !== focusOwner()) return null;
    focus.message = "";
    notifyFocusHost();
    return row;
  } catch (error) {
    if (owner !== focusOwner()) return null;
    if (error.code === "VERSION_CONFLICT" || error.code === "FOCUS_ACTIVE" || error.code === "FOCUS_FINISHED") {
      await refreshFocus(true);
      if (owner === focusOwner()) panelMessage(error.code === "FOCUS_ACTIVE" ? "另一台设备已经开始了专注，可以在这里接着操作。" : "专注在其他设备上有变化，已刷新。");
    } else panelMessage(error.message || "没有保存，请重试");
    return null;
  } finally { if (owner === focusOwner()) { focus.busy = false; paintFocusPanel(); } } // 失败（断网）时按钮也要恢复可点
}
export async function startFocus() {
  const owner = checkFocusOwner();
  if (focus.session || focus.busy || focus.finishing) return;
  if (globalThis.navigator?.onLine === false) return localFocus("start");
  const body = {id: crypto.randomUUID(), device: deviceName()};
  if (draft.minutes) body.planned_minutes = draft.minutes;
  if (draft.todo) { body.todo_id = draft.todo.id; body.todo_text = draft.todo.text.slice(0, 500); }
  const row = await write("/focus/sessions", body);
  if (owner !== focusOwner()) return;
  if (row) await refreshFocus(true);
  else changed();
}
async function act(action, extra = {}) {
  const s = focus.session;
  if (!s || focus.busy || focus.finishing || focus.owner !== focusOwner()) return;
  if (s.local) return localFocus(action);
  if (globalThis.navigator?.onLine === false) return panelMessage("已离线，联网后再操作共享专注。");
  const owner = focusOwner();
  const row = await write(`/focus/sessions/${s.id}/${action}`, {version: s.version, device: deviceName(), ...extra});
  if (owner !== focusOwner()) return;
  if (row && action === "finish") {
    if (row.todo_id && canPlan()) offerFocusReview(row);
    else toast(`专注结束，本次 ${formatDuration(row.focused_seconds)}`);
  }
  await refreshFocus(true);
}
export const pauseFocus = () => act("pause");
export const resumeFocus = () => act("resume");
export const finishFocus = () => act("finish");

// 到点：在开着的页面上自动结束，结束时间放回到点那一刻。
async function finishOnTime() {
  const s = focus.session;
  if (!s || s.status !== "running" || focus.finishing || focus.busy) return;
  const left = remaining();
  if (left === null || left > 0 || focus.owner !== focusOwner()) return;
  if (s.local) return localFocus("finish");
  if (globalThis.navigator?.onLine === false) return;
  // 失败（断网、限流）后同一次专注一分钟内不再重试，免得每秒都发请求。
  if (focus.finishFailed?.id === s.id && Date.now() - focus.finishFailed.at < 60000) return;
  const owner = focusOwner();
  focus.finishing = true;
  try {
    // 不带 end_at：网站按计划时长算出到点时刻，不看本机时钟。
    const body = {version: s.version, device: deviceName()};
    const row = await api(`/focus/sessions/${s.id}/finish`, {method: "POST", body}).catch(() => null);
    if (owner !== focusOwner()) return;
    if (row) {
      offerFocusReview(row);
      notifyFocusHost();
      toast(`专注时间到，本次 ${formatDuration(row.focused_seconds)}`);
      try { navigator.vibrate?.([200, 100, 200]); } catch {}
    } else focus.finishFailed = {id: s.id, at: Date.now()};
    await refreshFocus(true);
  } finally { if (owner === focusOwner()) focus.finishing = false; }
}

let ticking = 0, polling = 0;
function tick() {
  checkFocusOwner();
  if (!focus.session) return;
  paintFocusChips();
  const todayNode = $("#focus-panel [data-focus-today]");
  if (todayNode) todayNode.textContent = formatDuration(todayTotal());
  const clockNode = $("#focus-panel [data-focus-clock]");
  if (clockNode) {
    const left = remaining();
    clockNode.textContent = left !== null ? clock(Math.max(0, left)) : clock(elapsed());
    const elapsedNode = $("#focus-panel [data-focus-elapsed]");
    if (elapsedNode) elapsedNode.textContent = formatDuration(elapsed());
  }
  void finishOnTime();
}
/** 启动后常驻：每秒走表；页面可见时每 10 秒（专注中）或 45 秒和网站对一次。 */
export function startFocusClock() {
  if (ticking) return;
  ticking = window.setInterval(tick, 1000);
  const poll = (wake = false) => {
    if (document.visibilityState !== "visible" || !state.me || focus.busy || focus.finishing) return;
    const gap = wake ? 1000 : focus.session ? 10000 : 45000;
    if (Date.now() - lastFocusRead >= gap) void refreshFocus();
  };
  polling = window.setInterval(poll, 5000);
  document.addEventListener("visibilitychange", () => poll(true));
  window.addEventListener("online", () => { paintFocusPanel(); poll(true); });
  window.addEventListener("offline", paintFocusPanel);
  window.addEventListener("focus", () => poll(true));
  // 页面先画完、启动时的请求都发完，再读专注状态。
  setTimeout(poll, 1500);
}
export function focusSnapshot() { checkFocusOwner(); return {session: focus.session, today_seconds: Math.floor(todayTotal())}; }

// ---- 待办上的专注时间和标签 ----
export function todoFocusMeta(id) {
  checkFocusOwner();
  const seconds = focus.todoTotals.get(id), tag = focus.todoTags.get(id);
  const live = focus.session?.todo_id === id;
  return `<span class="todo-focus-meta" data-focus-todo="${e(id)}">${metaInner(tag, seconds, live)}</span>`;
}
function metaInner(tag, seconds, live) {
  return (tag ? `<span class="focus-tag">${e(tag)}</span>` : "") +
    (seconds || live ? `<span class="todo-focus-time${live ? " is-live" : ""}" title="这条待办累计专注">${icon("timer", 13)}` +
      `${seconds ? formatDuration(seconds, {short: true}) : ""}${live ? (seconds ? " · " : "") + "专注中" : ""}</span>` : "");
}
function paintTodoMeta() {
  for (const node of $$("[data-focus-todo]")) {
    const id = node.dataset.focusTodo;
    node.innerHTML = metaInner(focus.todoTags.get(id), focus.todoTotals.get(id), focus.session?.todo_id === id);
  }
}
let metaTimer = 0;
/** 待办列表画完后调用：补读还没读过的待办的累计专注和标签。 */
export function loadTodoMeta() {
  const owner = checkFocusOwner();
  clearTimeout(metaTimer);
  metaTimer = setTimeout(async () => {
    if (owner !== focusOwner() || !state.me) return;
    const pending = focus.pendingIds;
    const ids = [...new Set($$("[data-focus-todo]").map(node => node.dataset.focusTodo))]
      .filter(id => (focus.metaStale || !focus.todoTotals.has(id)) && !pending.has(id)).slice(0, 200);
    focus.metaStale = false;
    if (!ids.length) { paintTodoMeta(); return; }
    ids.forEach(id => pending.add(id));
    try {
      const opts = canPlan() ? {headers:{"X-Todo-Lineage":"1"}} : {};
      const [totals, tags] = await Promise.all([api("/focus/todos?ids=" + ids.join(","), opts), api("/todo-tags?ids=" + ids.join(","))]);
      if (owner !== focusOwner() || pending !== focus.pendingIds) return;
      for (const id of ids) { focus.todoTotals.set(id, 0); focus.todoTags.delete(id); }
      for (const row of Array.isArray(totals?.todos) ? totals.todos : []) if (Number.isFinite(row?.seconds)) focus.todoTotals.set(row.todo_id, row.seconds);
      const tagMap = tags?.tags && typeof tags.tags === "object" ? tags.tags : {};
      for (const [id, tag] of Object.entries(tagMap)) if (typeof tag === "string") focus.todoTags.set(id, tag);
    } catch (error) {
      if (owner !== focusOwner() || pending !== focus.pendingIds) return;
      // 4xx（没权限、参数不对）重试也没用：记成已读，免得每次重画都再请求。断网等情况下次再试。
      if (error?.status >= 400 && error.status < 500) for (const id of ids) focus.todoTotals.set(id, 0);
    }
    finally { ids.forEach(id => pending.delete(id)); }
    paintTodoMeta();
  }, 60);
}
// 进行中的专注换了或结束了（本机、别的设备、统计页删除都算），重读相关待办的累计时间。
let liveTodo = null;
onFocusChange(session => {
  const current = session?.todo_id ?? null;
  if (liveTodo && liveTodo !== current) { focus.todoTotals.delete(liveTodo); refreshTodoMeta(); }
  liveTodo = current;
  paintTodoMeta();
});
export function forgetTodoTotals() { focus.todoTotals.clear(); refreshTodoMeta(); }
/** 网站有变化（别的设备结束专注、改标签）：画面上的待办重读累计和标签，旧数字先留着不闪。 */
export function refreshTodoMeta() { focus.metaStale = true; focus.pendingIds = new Set(); loadTodoMeta(); }
export function todoFocusMenuItems(attributes) {
  return `<button data-action="todo-tag" ${attributes}>设置标签</button>`;
}
export function startTodoFocus({id, text}) {
  if (!id || !text) return;
  if (focus.session) { void openFocusPanel(); return; }
  void openFocusPanel({todo: {id, text, seconds: focus.todoTotals.get(id) || 0}});
}
export async function openTodoTag({id, text}) {
  const owner = checkFocusOwner(), tags = await focusTags(), current = focus.todoTags.get(id) ?? "";
  if (owner !== focusOwner()) return;
  openModal("设置标签", `<div id="todo-tag-panel" data-id="${e(id)}"><p class="muted">${e(text || "")}</p>
<div class="focus-chips">${[["", "不设标签"], ...tags.map(tag => [tag, tag])].map(([value, label]) =>
  `<button class="btn small${value === current ? " is-on" : ""}" type="button" data-action="todo-tag-pick" data-id="${e(id)}" ` +
  `data-value="${e(value)}" aria-pressed="${value === current}">${e(label)}</button>`).join("")}</div>
<p class="form-message" role="alert"></p></div>`);
}
export async function pickTodoTag({target}) {
  const owner = checkFocusOwner(), id = target.dataset.id, tag = target.dataset.value || null;
  try {
    const saved = await api("/todo-tags/" + encodeURIComponent(id), {method: "PUT", body: {tag}});
    if (owner !== focusOwner()) return;
    if (typeof saved?.tag === "string") focus.todoTags.set(id, saved.tag); else focus.todoTags.delete(id);
    closeModal(); paintTodoMeta();
  } catch (error) {
    if (owner !== focusOwner()) return;
    const node = $("#todo-tag-panel .form-message"); if (node) node.textContent = error.message || "没有保存，请重试";
  }
}
export function rememberTodoTag(id, tag) { if (tag) focus.todoTags.set(id, tag); else focus.todoTags.delete(id); paintTodoMeta(); }
export function todoTagOf(id) { return focus.todoTags.get(id) ?? null; }
