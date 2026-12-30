import { canPlan, planView, readPlan, withPlan } from "../core/todo-plan-store.mjs";
import { habitProgress, planStats, planWeek, typedHabit } from "../core/todo-planning.mjs";
import { dateBadges, noteOrigin, plannerBar, priorityTools, todayGroups } from "./todo-plan-ui.mjs";
import { bindTodoPlan, finishLinkedTask, openHabitGoal, refreshPlan, reschedule, saveHabitGoal } from "./todo-planner.mjs";
import { futureTodoView } from "./unscheduled-todos.mjs";
import { addFutureTodo, futureTodosBusy, loadDueTodos, loadUnscheduledTodos, paintUnscheduledTodos, refreshFutureTodos, renderUnscheduledTodos,
  setFutureBridge, syncFutureTodos } from "./unscheduled-todos.mjs";
import { todoNoteField as renderTodoNote } from "./todo-note-field.mjs";
import { todoCount } from "../core/todo-count.mjs";
import { createTodoDayRefresh } from "../core/todo-live-refresh.mjs";
import { loadTodoMeta, setTodoFocusHandler, todoFocusMeta } from "../focus-controller.mjs";
import { api, apiNetwork } from "../core/api.mjs";
import { createTodoMonthLoader, todoMonthScopeTransition, todoMonthSeed } from "../core/todo-month.mjs";
import { getOfflineRuntime, onOfflineRuntime } from "../offline/runtime.mjs";
import { $, e, icon, tipAttrs } from "../core/dom.mjs";
import { bjtDate } from "../core/format.mjs";
import { phoneCopy } from "../core/phone-read.mjs";
import { isRequestAbort } from "../core/requests.mjs";
import { updateRoute } from "../core/router.mjs";
import { touchMode } from "../core/touch-feedback.mjs";
import { runtime, state } from "../core/state.mjs";
import { mergeTodo, syncTodoDay, todoDate, todoDay, todoOwner, todoSessionActive, todoTemplateAdded, validTodoDate } from "../core/todos-state.mjs";
import { todosState } from "../core/todos-state.mjs";
import { loadTodoTemplates, paintTodoTemplates, refreshOpenTodoTemplates, renderTodoTemplates } from "./todo-templates.mjs";
import { paintTodoSuggest } from "./todo-suggest.mjs";
import { toast } from "../ui/toast.mjs";
import { noteKeptForLater, renderTodoUndo, saveDailyTodoNote, todoBusy } from "./todo-actions.mjs";
import { keptTextButton, todoNoteDraft } from "./todo-kept-words.mjs";
import { confirmSmartTodo, paintSmartTodo, smartTodoReady, smartTodoWanted, startSmartTodo } from "./todo-smart.mjs";
import {
  receiveTodoPreferences, savedTodoPreferences, todoCompletedMode, todoPreferences
} from "./todo-preferences.mjs";
let todoClock = null;
let monthSnapshot = {month:"", owner:"", days:new Map(), loading:false, error:""};
let calendarStatus = "all";
const savingTimes = new WeakMap(), savingTimers = new WeakMap();
const todoObservers = new Set();
const monthDayOwners = new WeakMap();
function monthOwner() {
  const offline = getOfflineRuntime();
  return JSON.stringify([todoOwner(), state.me?.recordingScope, offline?.state.scope || null]);
}
const monthLoader = createTodoMonthLoader({
  read: (date, context) => api(`/todos?date=${encodeURIComponent(date)}`, {context}),
  active: owner => owner === monthOwner() && todoSessionActive(todoOwner()),
  async seed(month, owner, {refresh = false} = {}) {
    const loaded = [];
    if (todosState.owner === todoOwner()) for (const [date, day] of todosState.days) {
      const stamp = monthDayOwners.get(day);
      if (date.startsWith(month + '-') && day.loaded && stamp?.owner === owner && (!refresh || todoPending(day))) {
        loaded.push({date, items: monthDayItems(day), readAt: stamp.at, pending: todoPending(day)});
      }
    }
    const offline = getOfflineRuntime(), scope = offline?.state.scope;
    // One bounded owner read covers a month and both crossing weeks. Keep the local
    // queue authoritative while a write is waiting, and the old offline reader as fallback.
    if (canPlan() && await readPlan(month) && owner === monthOwner() && !offline?.state.pending && !offline?.state.conflicts) {
      const days = {};
      for (const item of planView().history.items) (days[item.date] ||= []).push(item);
      return todoMonthSeed(month, { days, verified_at: Date.now() }, loaded);
    }
    if (!scope || offline.state.verifiedScope !== scope) return todoMonthSeed(month, null, loaded);
    let snapshot = null;
    try { snapshot = await offline.readTodoMonthSnapshot?.(month); }
    catch { /* A missing or changing snapshot falls back to daily reads. */ }
    if (owner !== monthOwner() || !todoSessionActive(todoOwner()) || offline.state.scope !== scope || offline.state.verifiedScope !== scope) return {};
    return todoMonthSeed(month, snapshot, loaded);
  },
  changed(snapshot) {
    if (monthSnapshot !== snapshot || !todosVisible()) return;
    const node = $("#todo-calendar");
    if (node) { node.dataset.month = ""; paintTodos(); }
  }
});
function observeTodoChanges(callback) {
  todoObservers.add(callback);
  return () => todoObservers.delete(callback);
}
function notifyTodoChanges() {
  for (const callback of todoObservers) callback();
}
const TODO_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
/** "11月14日 周六", the date wording shared with the notes and AI report timelines. */
function todoDayTitle(date) {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日 ${TODO_WEEKDAYS[new Date(date + "T00:00:00Z").getUTCDay()]}`;
}
function todoCalendarMonth(date) {
  if (todosState.calendarDate !== date || !validTodoDate(`${todosState.calendarMonth}-01`)) {
    todosState.calendarDate = date;
    todosState.calendarMonth = date.slice(0, 7);
  }
  return todosState.calendarMonth;
}
function calendarRows(date) {
  if (monthSnapshot.owner !== monthOwner()) return [];
  const history = planView().history;
  if (date.startsWith(monthSnapshot.month)) return (monthSnapshot.days.get(date) || []).filter(x => !x.deleted_at)
    .map(x => ({ ...history?.byId.get(x.id), ...x }));
  return history?.month === monthSnapshot.month ? history.items.filter(x => x.date === date) : [];
}
function todoCalendarDay(date, selected) {
  const today = date === bjtDate(), active = date === selected;
  const items = calendarRows(date), carried = items.some(x => x.original_date || x.carried_forward);
  const shown = items.filter(item => calendarStatus === "all" || Boolean(item.completed) === (calendarStatus === "done"));
  const loaded = monthSnapshot.owner === monthOwner() && (monthSnapshot.days.has(date) || items.length);
  const done = items.filter(item => item.completed).length;
  // Same language as the notes timeline: days without to-dos are muted, others show done/total.
  const tone = !items.length ? " is-blank" : date > bjtDate() ? " tp-planned" : done === items.length ? " is-all-done" : done ? " tp-partial" : " tp-open";
  const content = shown.slice(0, 4).map(item => `<span class="todo-calendar-task${item.completed ? " is-complete" : ""}">${item.completed ? "✓" : "○"} ` +
    `${e(item.text)}</span>`).join("");
  const more = shown.length > 4 ? `<span class="todo-calendar-more">还有 ${shown.length - 4} 项</span>` : "";
  const count = loaded && items.length ? date > bjtDate() ? `待办 ${items.length}` : `${done}/${items.length}` : "";
  const description = count ? `，${date > bjtDate() ? "" : "完成 "}${count}` : "";
  return `<button class="todo-calendar-day${active ? " is-selected" : ""}${today ? " is-today" : ""}${loaded ? tone : ""}" type="button"
data-action="todo-calendar-date" data-date="${e(date)}" aria-label="${e(date)}${description}${carried ? "，有顺延" : ""}" aria-pressed="${active}"
${today ? 'aria-current="date"' : ""}><span class="todo-calendar-day-head"><strong>${Number(date.slice(-2))}</strong><small>${count}</small></span>` +
    `${carried ? '<span class="tp-carry-mark">↳ 顺延</span>' : ""}${content}${more}</button>`;
}
function todoCalendar(date) {
  const month = todoCalendarMonth(date), first = new Date(`${month}-01T00:00:00Z`), last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1);
  last.setUTCDate(0);
  const blanks = (first.getUTCDay() + 6) % 7;
  const days = Array.from({ length: last.getUTCDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
  const cells = [...Array(blanks).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  const index = Math.max(0, cells.indexOf(date));
  const weekIndex = Math.floor(index / 7);
  const weekly = todosState.calendarView === "week";
  const visible = weekly ? planWeek(date.startsWith(month) ? date : days[0]) : cells;
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => planWeek(cells.slice(i * 7, i * 7 + 7).find(Boolean)));
  const currentSnapshot = monthSnapshot.month === month && monthSnapshot.owner === monthOwner();
  const history = planView().history, windowDays = weekly ? visible : days;
  const totals = planStats(currentSnapshot ? windowDays.flatMap(calendarRows) : [], history?.month === month ? history.habits : [], windowDays, bjtDate());
  const { total, done, activeDays, goals, met } = totals;
  const unit = weekly ? "周" : "月";
  const summary = `<span class="tp-summary">${total ? `本${unit}完成 ${done}/${total} 件` : "暂无记录"}` +
    `${goals ? `<span>习惯达标 ${met}/${goals} · ${Math.round(100 * met / goals)}%</span>` : ""}</span>`;
  const loadingLine = `<p class="todo-calendar-loading" role="status"><span class="hdy-wait" aria-hidden="true"></span>` +
    `<span class="sr-only">正在读取本月待办</span></p>`;
  const stats = !currentSnapshot || monthSnapshot.loading ? loadingLine : monthSnapshot.error ? `<p ` +
    `role="alert">部分日期未加载：${e(monthSnapshot.error)} <button class="btn text small" type="button" data-todo-calendar-retry>重试缺失日期</button></p>` :
      (total ? `<details class="todo-stat-details"><summary>${summary}</summary>
        <div class="todo-calendar-stats">${[["总任务", total], ["已完成", done], ["未完成", total - done], ["活跃天数", activeDays],
        ["完成率", `${Math.round(done / total * 100)}%`]].map(([label, value]) =>
          `<span><small>${label}</small><strong>${value}</strong></span>`).join("")}</div></details>` : summary);
  return `<div class="todo-cal-head"><div class="ui-day-head todo-cal-nav"><div role="group" aria-label="切换${unit}">` +
    `<button class="btn" type="button" data-action="todo-calendar-prev" aria-label="上一${unit}" ${month === "0001-01" ? "disabled" : ""}>‹</button>` +
    `<label class="ui-day-label" for="todo-calendar-month-input"><span id="todo-calendar-month" class="ui-day-title" aria-live="polite">` +
    `${Number(month.slice(0, 4))}年${Number(month.slice(5))}月</span><input id="todo-calendar-month-input" type="month" class="input" ` +
    `data-todo-calendar-month value="${e(month)}" aria-label="月份"></label>` +
    `<button class="btn" type="button" data-action="todo-calendar-next" aria-label="下一${unit}" ${month === "9999-12" ? "disabled" : ""}>›</button>` +
    `<button class="btn text ui-today-link" type="button" data-action="todo-today" ${date === bjtDate() ? "hidden" : ""}>回到今天</button></div></div>
<div class="todo-cal-tools"><div class="todo-calendar-views" role="group" aria-label="按周或按月看"><button type="button" class="btn" ` +
    `data-todo-calendar-view="week" aria-pressed="${todosState.calendarView === "week"}">周</button><button type="button" class="btn" ` +
    `data-todo-calendar-view="month" aria-pressed="${todosState.calendarView !== "week"}">月</button></div>
<label for="todo-calendar-status" class="sr-only">任务状态</label><select id="todo-calendar-status" class="input todo-cal-status" data-todo-calendar-status>` +
    `<option value="all" ${calendarStatus === "all" ? "selected" : ""}>全部任务</option>` +
    `<option value="open" ${calendarStatus === "open" ? "selected" : ""}>未完成</option>` +
    `<option value="done" ${calendarStatus === "done" ? "selected" : ""}>已完成</option></select>
<label for="todo-calendar-week" class="sr-only">周日期</label><select id="todo-calendar-week" class="input todo-cal-week" data-todo-calendar-week ` +
    `${todosState.calendarView === "week" ? "" : "hidden"}>${weeks.map((week, i) =>
      `<option value="${week.find(x => x.startsWith(month))}" ${i === weekIndex ? "selected" : ""}>` +
    `${week[0].slice(5)} — ${week.at(-1).slice(5)}</option>`).join("")}</select></div></div>${stats}
<div class="todo-calendar-scroll"><div class="todo-calendar-grid" role="group" aria-labelledby="todo-calendar-month">
${["一", "二", "三", "四", "五", "六", "日"].map(day => `<span class="todo-calendar-weekday" aria-hidden="true">周${day}</span>`).join("")}
${visible.map(day => day ? todoCalendarDay(day, date) : '<span class="todo-calendar-blank" aria-hidden="true"></span>').join("")}</div></div>`;
}
function moveTodoMonth(offset) {
  if (!todosVisible()) return;
  if (state.todoPanel === "templates" && $("#todo-templates")?.dataset.loaded !== "true") void loadTodoTemplates();
  const day = todoDay(), month = todoCalendarMonth(day.date);
  if (todosState.calendarView === "week") {
    const anchor = day.date.startsWith(month) ? day.date : `${month}-01`;
    const weekDate = new Date(`${anchor}T00:00:00Z`);
    weekDate.setUTCDate(weekDate.getUTCDate() + offset * 7);
    const next = weekDate.toISOString().slice(0, 10);
    if (validTodoDate(next)) selectTodoDate(next);
    return;
  }
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  const nextMonth = date.toISOString().slice(0, 7);
  if (!validTodoDate(`${nextMonth}-01`)) return;
  todosState.calendarMonth = nextMonth;
  const calendar = $("#todo-calendar"), action = document.activeElement?.dataset?.action;
  if (!calendar) return;
  paintTodoCalendar(day.date); void loadTodoMonth(nextMonth);
  if (["todo-calendar-prev", "todo-calendar-next"].includes(action)) $(`[data-action="${action}"]`, calendar)?.focus();
}
function paintTodoCalendar(date) {
  const calendar = $("#todo-calendar"), month = todoCalendarMonth(date), today = bjtDate();
  if (!calendar) return;
  const title = $(".todo-day-title"); if (title) title.textContent = todoDayTitle(date);
  if (!calendar.dataset.viewBound) {
    calendar.addEventListener('click', event => {
      const retry = event.target.closest('[data-todo-calendar-retry]');
      if (retry) { void loadTodoMonth(todoCalendarMonth(todoDay().date)); return; }
      const button = event.target.closest('[data-todo-calendar-view]'); if (!button) return;
      todosState.calendarView = button.dataset.todoCalendarView; calendar.dataset.month = ""; paintTodoCalendar(todoDay().date);
    });
    calendar.addEventListener('change', event => {
      if (event.target.matches('[data-todo-calendar-status]')) {
        calendarStatus = event.target.value; calendar.dataset.month = ''; paintTodoCalendar(todoDay().date); return;
      }
      if (event.target.matches('[data-todo-calendar-week]')) { selectTodoDate(event.target.value); return; }
      if (!event.target.matches('[data-todo-calendar-month]')) return;
      const month = event.target.value; if (!validTodoDate(`${month}-01`)) return;
      todosState.calendarMonth = month; calendar.dataset.month = ""; paintTodoCalendar(todoDay().date); void loadTodoMonth(month);
    });
    calendar.dataset.viewBound = "true";
  }
  if (calendar.dataset.month === month && calendar.dataset.today === today && calendar.dataset.selected === date) return;
  calendar.dataset.selected = date;
  const focusedDate = document.activeElement?.dataset?.date;
  const expanded = calendar.querySelector?.(".todo-stat-details")?.open;
  calendar.innerHTML = todoCalendar(date);
  if (expanded) calendar.querySelector(".todo-stat-details")?.setAttribute("open", "");
  calendar.dataset.month = month;
  calendar.dataset.today = today;
  if (focusedDate) $(`[data-date="${CSS.escape(focusedDate)}"]`, calendar)?.focus();
}
async function loadTodoMonth(month) {
  const snapshot = monthLoader.open(month, monthOwner(), {invalidate: canPlan() && planView().history?.month !== month});
  monthSnapshot = snapshot;
  if (todosVisible()) {
    const node = $("#todo-calendar");
    if (node) { node.dataset.month = ""; paintTodoCalendar(todoDay().date); }
  }
  await snapshot.promise;
}
function todoDateControls(date) {
  // Same day header as 碎碎念: the date is the title; tapping it opens the calendar picker.
  const today = date === bjtDate();
  return `<div id="todo-date-bar" class="ui-day-head" ${state.todoPanel ? "hidden" : ""}>
<div class="daily-todo-dates" role="group" aria-label="待办日期">
<button class="btn" type="button" data-action="todo-prev" aria-label="前一天">‹</button>
<label class="ui-day-label"><span class="sr-only">选择待办日期</span>
<span class="ui-day-title" aria-hidden="true">${today ? "今天 · " : ""}${e(todoDayTitle(date))}</span>
<input class="input" id="todo-date" type="date" value="${e(date)}"></label>
<button class="btn" type="button" data-action="todo-next" aria-label="后一天">›</button>
<button class="btn text ui-today-link" type="button" data-action="todo-today" ${today ? "hidden" : ""}>回到今天</button></div></div>`;
}
function todoCountButton(item, day, pending) {
  const count = todoCount(item.note);
  if (!count || day.noteEdit?.id === item.id) return "";
  const full = count.target !== null && count.done >= count.target;
  const so = count.target === null ? `${count.done} 次` : `${count.done}/${count.target} 次`;
  return `<button class="todo-count-add btn small" type="button" data-action="todo-count-add" data-id="${e(item.id)}" data-date="${e(day.date)}"
aria-label="${full ? `已记满 ${count.target} 次` : `记一次，目前 ${so}`}" ${pending || full ? "disabled" : ""}>${full ? "已满" : "+1"}</button>`;
}
// 「隐藏已完成」时，刚勾完的那条先划线留几秒，旁边有「撤销」，免得点错了一下子找不着；过后再收起来。
const TODO_LINGER_MS = 5000;
const lingeringTodos = new WeakMap();
const todoLingers = (day, id) => Boolean(lingeringTodos.get(day)?.has(id));
function stopTodoLinger(day, id) {
  const kept = lingeringTodos.get(day);
  clearTimeout(kept?.get(id));
  return Boolean(kept?.delete(id));
}
function lingerTodo(day, id) {
  stopTodoLinger(day, id);
  if (!lingeringTodos.has(day)) lingeringTodos.set(day, new Map());
  const timer = setTimeout(() => { if (stopTodoLinger(day, id) && todosVisible() && todoDay() === day) paintTodos(); }, TODO_LINGER_MS);
  timer?.unref?.();
  lingeringTodos.get(day).set(id, timer);
}
function todoRow(item, day) {
  const pending = todoBusy(day, item.id);
  const completed = day.updates.has(item.id) ? day.updates.get(item.id) : item.completed;
  const removal = day.removals.get(item.id), deleted = removal ? removal.phase !== "restoring" : Boolean(item.deleted_at);
  if (deleted) return "";
  const draft = todoNoteDraft(day, item.id), hasDraft = draft && (draft.save || draft.check || draft.text !== draft.base);
  const hiding = completed && !hasDraft && todoCompletedMode() === "hide" && state.todoPanel !== "history", lingers = hiding && todoLingers(day, item.id);
  if (hiding && !lingers) return "";
  const note = renderTodoNote(item, {date: day.date, pending, editing: day.noteEdit, error: draft?.error, hasDraft});
  const check = `todo-check-${e(item.id)}`;
  // 撤销就是把勾去掉：用同一个复选框，读屏和键盘照旧操作那个框。
  const undo = lingers ? `<label class="btn text small todo-linger-undo" for="${check}" aria-hidden="true">撤销</label>` : "";
  const words = keptTextButton(item, {date: day.date, owner: todoOwner(), pending});
  return `<li class="daily-todo-row${completed ? " is-complete" : ""}${lingers ? " is-leaving" : ""}" data-id="${e(item.id)}" data-date="${e(day.date)}">
<label class="daily-todo-check" for="${check}"><input id="${check}" type="checkbox" data-todo-id="${e(item.id)}" data-date="${e(day.date)}"
${completed ? "checked" : ""} aria-disabled="${pending}"></label>
<div class="daily-todo-main"><label class="daily-todo-text" for="${check}">${e(item.text)}</label>
${dateBadges(item)}${todoFocusMeta(item.id)}${words}${note}</div>${undo || todoCountButton(item, day, pending)}
${day.date === bjtDate() ? priorityTools({ ...item, completed }, pending) : ""}
<button class="todo-row-menu icon-button" type="button" data-action="todo-menu" data-id="${e(item.id)}" data-date="${e(day.date)}"
aria-label="事项操作" aria-haspopup="menu" aria-expanded="false" ${pending ? "disabled" : ""}>⋯</button>${noteOrigin(item)}</li>`;
}
function todoForm(day) {
  const label = day.date === bjtDate() ? "今天想完成什么？" : "这一天的计划";
  return `<form id="todo-form" class="daily-todo-form" data-date="${e(day.date)}" aria-label="添加 ${e(day.date)} 的计划">
<label for="todo-text" class="sr-only">${label}</label><input id="todo-text" class="input" name="text" maxlength="500" required
autocomplete="off" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="false" aria-controls="todo-suggest-list"
placeholder="${label}" value="${e(day.draft)}" >
<button class="icon-btn primary todo-add-submit" type="submit" ${tipAttrs("添加")} ${day.adding ? "disabled" : ""}>${icon("plus", 20)}</button></form>`;
}
function todoCaption(day) {
  const today = day.date === bjtDate();
  return `<time datetime="${e(day.date)}" title="北京时间">${today ? "今天 · " : ""}${e(day.date)}</time>`;
}
function floatingTodoSupported() {
  return typeof window !== "undefined" && typeof window.documentPictureInPicture?.requestWindow === "function";
}
function todoHeading(day) {
  const selected=state.todoPanel||"today";
  return `<span id="todo-caption" hidden>${todoCaption(day)}</span><nav class="todo-page-tabs" aria-label="待办页面">
${[["today","今日"],["future","未来待办"],["history","日历"],["templates","常用"]].map(([panel,label])=>
  `<button class="btn todo-page-tab" type="button" data-action="todo-panel" data-panel="${panel==='today'?'':panel}"
  aria-current="${selected===panel?'page':'false'}" ${panel==='templates'?'aria-label="管理常用"':''}>${label}</button>`).join("")}</nav>`;
}
function renderTodoHistory(day) {
  return `<section id="todo-history" class="todo-view" aria-label="待办日历" ${state.todoPanel === "history" ? "" : "hidden"}>
<div id="todo-calendar" class="daily-todo-calendar ui-card" data-month="${todoCalendarMonth(day.date)}" data-today="${bjtDate()}">
${todoCalendar(day.date)}</div><h3 class="notes-read-title todo-day-title">${e(todoDayTitle(day.date))}</h3></section>`;
}
function paintTodoPanels(root) {
  const panel = state.todoPanel || "";
  for (const [id, value] of [["todo-main", ""], ["todo-history", "history"], ["todo-templates", "templates"], ["todo-future", "future"]]) {
    const node = $("#" + id, root); if (node) node.hidden = id === "todo-main" ? ["templates", "future"].includes(panel) : panel !== value;
  }
  const dateBar = $("#todo-date-bar", root);
  if (dateBar) dateBar.hidden = Boolean(panel);
  root?.querySelectorAll('[data-action="todo-panel"]').forEach(button => {
    button.setAttribute("aria-current", button.dataset.panel === panel ? "page" : "false");
  });
}
async function setTodoPanel(panel) {
  if (!todosVisible()) return;
  state.todoPanel = ["history", "templates", "future"].includes(panel) ? panel : "";
  if (state.todoPanel !== "history") monthLoader.cancel();
  else if (canPlan()) planView().history = null;
  if (!state.todoPanel) state.todoDate = "";
  updateRoute(true); paintTodos();
  if (state.todoPanel === "future") await loadUnscheduledTodos();
  else { void loadDueTodos(); await loadTodos(); if (state.todoPanel === "history") void loadTodoMonth(todoCalendarMonth(todoDay().date)); }
  // 手机上不抢着弹键盘盖住清单，只把焦点留在刚点的标签上。
  if (touchMode()) { $('[data-action="todo-panel"][aria-current="page"]')?.focus({ preventScroll: true }); return; }
  const selector = state.todoPanel === 'future' ? '#todo-future-text' : state.todoPanel ?
    state.todoPanel === 'history' ? '#todo-calendar-month-input' : '#todo-templates .todo-template-manage > summary' : '#todo-text';
  $(selector)?.focus();
}
function todoPending(day) {
  return Boolean(day.adding || day.updates.size || day.noteCompletions.size || day.templateWrites.size ||
    [...day.templateAdds.values()].some(entry => entry.phase === "saving") ||
    [...day.removals.values()].some(ticket => ticket.phase !== "ready") || todoPreferences().pending);
}
function todoStatus(day) {
  if (todoPending(day) || day.error || todoPreferences().error) return "";
  return day.loading && !day.loaded ? "" : day.notice;
}
function paintTodoSaving(root, day) {
  const busy = todoPending(day);
  root.setAttribute("aria-busy", String(busy));
  if (!busy) {
    clearTimeout(savingTimers.get(day)); savingTimers.delete(day); savingTimes.delete(day); return;
  }
  if (!savingTimes.has(day)) {
    savingTimes.set(day, Date.now());
    savingTimers.set(day, setTimeout(() => { if (todosVisible() && todoDay() === day) paintTodos(); }, 900));
  } else if (Date.now() - savingTimes.get(day) >= 900) $("#todo-status", root).textContent = "正在同步…";
}
function pendingTodo(day) {
  return day.adding && day.submitting ? `<li class="todo-pending-row" aria-label="待添加">
<span class="todo-pending-marker" aria-hidden="true"></span><span>${e(day.submitting.text)}</span></li>` : "";
}
function todoFeedback(day) {
  const error = [day.error, todoPreferences().error].filter(Boolean).join(" ");
  const missed = [...day.templateAdds].filter(([id, entry]) => entry.phase === "failed" && !todoTemplateAdded(day, id)).map(([id, entry]) =>
    `<p>「${e(entry.item.text)}」没加上：${e(entry.error)}
<button class="btn text small" type="button" data-action="todo-suggest-pick" data-id="${e(id)}">重试</button></p>`).join("");
  const retry = day.failedCreate ? `<span>「${e(day.failedCreate.text)}」</span>
<button class="btn text small" data-action="todo-retry-add">重试添加</button>` : "";
  return missed + (error ? `${e(error)} ${retry} <button class="btn text small" data-action="todo-reload">重新读取</button>` : "");
}
function historyHabits(day) {
  const model = planView();
  if (state.todoPanel !== "history" || !model.history || day.date > model.today || !day.date.startsWith(model.history.month)) return "";
  return model.history.habits.map(row => {
    const goal = row.history.filter(x => x.date <= day.date).at(-1);
    const logs = row.records.filter(x => x.date === day.date && !x.undone);
    if (!logs.length || !goal) return "";
    const progress = habitProgress(row, day.date, goal), times = logs.map(x =>
      new Date(Date.parse(x.at) + 28800000).toISOString().slice(11,16)).join("、");
    return `<li>${e(row.text)} · ${e(progress.label)}<small>当天记录 ${logs.length} 次 · ${e(times)}</small>${noteOrigin(withPlan(row))}</li>`;
  }).join("");
}
function todoHistoryEmpty(day) {
  return state.todoPanel === "history" && day.loaded && !day.items.some(item => !item.deleted_at) ? "这一天还没有待办。" : "";
}
function todayPanel(day) {
  return !state.todoPanel && day.date === bjtDate() && canPlan();
}
function dayRows(day) {
  const list = todayPanel(day) ? todayGroups(day, futureTodoView().items, todoRow) :
    day.items.map(item => todoRow(withPlan(item), day)).join("");
  return list + pendingTodo(day);
}
function renderTodos() {
  const day = todoDay();
  return `<section id="daily-todos" class="daily-todos daily-todos-primary" data-date="${e(day.date)}" aria-label="每日计划">
<div id="todo-heading" class="daily-todo-toolbar">${todoHeading(day)}</div>
${renderTodoHistory(day)}<div id="todo-main" ${["templates", "future"].includes(state.todoPanel) ? "hidden" : ""}>` +
  `<div class="ui-card todo-daycard">${todoDateControls(day.date)}<div ` +
  `id="todo-form-top"></div>${state.todoPanel === "history" ? "" : todoForm(day)}</div>
<div id="tp-bar">${todayPanel(day) ? plannerBar() : ""}</div>
<div id="todo-feedback" class="form-message" role="alert">${todoFeedback(day)}</div>
<p id="todo-status" class="daily-todo-status" role="status">${todoStatus(day)}</p>
<div id="todo-undo" class="todo-undo" role="status">${renderTodoUndo(day)}</div>
<p id="todo-history-empty" class="daily-todo-status">${todoHistoryEmpty(day)}</p>
<ul id="tp-calendar-habits" class="daily-todo-items">${historyHabits(day)}</ul>
<ul id="todo-due" class="daily-todo-items todo-due-items" aria-label="快到期的未来待办" hidden></ul>
<ul id="todo-items" class="daily-todo-items">${dayRows(day)}</ul><div ` +
  `id="todo-form-bottom"></div>${state.todoPanel === "history" ? todoForm(day) : ""}</div>
${renderTodoTemplates()}${renderUnscheduledTodos()}</section>`;
}
function todosVisible() {
  return Boolean(state.me) && state.page === "todos";
}
function monthDayItems(day) {
  return day.items.filter(item => {
    const removal = day.removals.get(item.id);
    return !removal || removal.phase === "restoring";
  }).map(item => day.updates.has(item.id) ? {...item, completed: day.updates.get(item.id)} : item);
}
let repaintingTodos = false;
function todoRepainting() { return repaintingTodos; }
function paintTodos() {
  repaintingTodos = true;
  try { paintTodoDom(); }
  finally { repaintingTodos = false; loadTodoMeta(); }
  runTemplateAdds();
}
function paintTodoDom() {
  notifyTodoChanges();
  const root = $("#daily-todos");
  if (!root || !todosVisible()) return;
  bindTodoPlan(root);
  const day = todoDay(), checkbox = document.activeElement?.dataset?.todoId;
  const stamp = monthDayOwners.get(day);
  if (day.loaded && stamp?.owner === monthOwner()) {
    if (stamp.revision !== day.revision) { stamp.at = Date.now(); stamp.revision = day.revision; }
    if (monthLoader.update(monthOwner(), day.date, monthDayItems(day))) {
      const calendar = $("#todo-calendar"); if (calendar) calendar.dataset.month = "";
    }
  }
  const menu = document.activeElement?.dataset?.action === "todo-menu" ? document.activeElement.dataset.id : null;
  if (root.dataset.date !== day.date) {
    const active = document.activeElement;
    const action = active?.dataset?.action;
    const refocus = active?.closest?.("#todo-date-bar") ?
      (active.id === "todo-date" ? "#todo-date" :
        ["todo-prev", "todo-next", "todo-today"].includes(action) ? `#todo-date-bar [data-action="${action}"]` : "") : "";
    root.outerHTML = renderTodos();
    bindTodoPlan($("#daily-todos"));
    paintUnscheduledTodos();
    if (refocus) $(refocus)?.focus({preventScroll: true});
    paintTodoTemplates();
    return;
  }
  const form = $("#todo-form", root), formSlot = $(state.todoPanel === "history" ? "#todo-form-bottom" : "#todo-form-top", root);
  if (form && formSlot && formSlot.nextElementSibling !== form) formSlot.after(form);
  const liveNote = document.activeElement?.matches?.("[data-todo-note-input]:not([data-future])") ? document.activeElement : null;
  const keepNote = liveNote?.isConnected && day.noteEdit?.id === liveNote.dataset.id;
  const parts = { "todo-caption": todoCaption(day), "todo-status": todoStatus(day), "todo-undo": renderTodoUndo(day),
    "tp-bar": todayPanel(day) ? plannerBar() : "", "todo-items": dayRows(day), "todo-feedback": todoFeedback(day),
    "tp-calendar-habits": historyHabits(day), "todo-history-empty": todoHistoryEmpty(day) };
  const order = checkbox || menu ? todoRowOrder(root) : [];
  for (const [id, html] of Object.entries(parts)) {
    if (id === "todo-items" && keepNote) continue;
    const node = $("#" + id, root);
    if (node && node.innerHTML !== html) node.innerHTML = html;
  }
  paintTodoCalendar(day.date);
  const input = $("#todo-text", root), button = $("#todo-form button[type=submit]", root);
  const prompt = day.date === bjtDate() ? "今天想完成什么？" : "这一天的计划", label = $('label[for="todo-text"]', root);
  if (input && input.value !== day.draft) input.value = day.draft;
  if (input) { input.readOnly = false; input.placeholder = prompt; }
  if (label) label.textContent = prompt;
  if (button) {
    button.disabled = day.adding;
    button.setAttribute("aria-busy", String(day.adding));
  }
  const voice = $("#todo-form [data-action=voice-toggle]", root);
  if (voice) {
    voice.hidden = !state.me;
    if (!voice.classList?.contains?.("is-recording") && !voice.classList?.contains?.("is-transcribing")) {
      voice.disabled = day.adding;
    }
  }
  paintTodoSaving(root, day);
  paintTodoPanels(root);
  paintUnscheduledTodos();
  refocusTodoRow(root, checkbox, menu, order);
  paintTodoTemplates();
  paintSmartTodo(root, day);
  paintTodoSuggest();
}
const todoRowOrder = root => [...root.querySelectorAll?.("#todo-items [data-todo-id]") || []].map(node => node.dataset.todoId);
// 重画后把焦点放回原来那条；那条收起来了，就放到挨着的下一条（没有就上一条）。只挪焦点，不滚动页面，也不弹键盘。
function refocusTodoRow(root, checkbox, menu, order) {
  const id = checkbox || menu;
  if (!id) return;
  const box = value => $(`[data-todo-id="${CSS.escape(value)}"]`, root), at = order.indexOf(id);
  let target = checkbox ? box(id) : $(`[data-action="todo-menu"][data-id="${CSS.escape(id)}"]`, root);
  for (const near of [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0)).reverse()]) target ||= box(near);
  (target || $("[data-todo-id]", root) || $('.todo-page-tab[aria-current="page"]', root))?.focus({preventScroll: true});
}
function todoReadActive(owner, version, date, day, sequence) {
  return todoSessionActive(owner) && version === runtime.renderVersion && todoDate() === date && day.sequence === sequence && todosVisible();
}
// 先把手机里存的这一天摆出来。网站的先到、或者这会儿已经动手改了，就不摆，免得旧的盖住新的。
async function showSavedTodos(day, owner) {
  const revision = day.revision, saved = await phoneCopy(`/todos?date=${encodeURIComponent(day.date)}`);
  if (!Array.isArray(saved?.items) || day.loaded || day.revision !== revision || !todoSessionActive(owner)) return;
  savedTodoPreferences(saved);
  day.items = saved.items;
  day.loaded = true;
  paintTodos();
}
async function loadTodos(context) {
  if (!todosVisible()) return;
  if (context?.controller?.signal) {
    context.controller.signal.addEventListener("abort", () => monthLoader.cancel(), {once:true});
  }
  if (state.todoPanel === "future") { await loadUnscheduledTodos(); return; }
  if (!state.todoPanel && todoDate() === bjtDate()) void refreshPlan();
  void loadTodoTemplates({ ensure: true });
  void loadDueTodos();
  const day = todoDay(), date = day.date, owner = todoOwner(), priorScope = getOfflineRuntime()?.state.scope || null, version = runtime.renderVersion;
  const sequence = ++day.sequence, revision = day.revision;
  day.loading = true;
  day.error = "";
  paintTodos();
  if (!day.loaded) void showSavedTodos(day, owner);
  try {
    const data = await api(`/todos?date=${encodeURIComponent(date)}`, { context });
    if (!todoReadActive(owner, version, date, day, sequence) ||
        priorScope && priorScope !== getOfflineRuntime()?.state.scope) return;
    if (day.revision !== revision) return loadTodos(context);
    receiveTodoPreferences(data.completed_mode, data.preferences_version);
    day.items = data.items;
    day.loaded = true; monthDayOwners.set(day, {owner: monthOwner(), at: Date.now(), revision: day.revision});
    if (date === bjtDate()) void carryUnfinishedTodos(day, owner);
    if (monthSnapshot.owner === monthOwner() && monthSnapshot.month === date.slice(0, 7) && !monthSnapshot.loading) {
      monthSnapshot.days.set(date, data.items);
      const calendar = $("#todo-calendar"); if (calendar) calendar.dataset.month = "";
    }
    if (state.todoPanel === "templates") paintTodoTemplates();
  } catch (error) {
    if (todoReadActive(owner, version, date, day, sequence) && !isRequestAbort(error) && !error.staleSession) day.error = error.message;
  } finally {
    if (todoSessionActive(owner) && day.sequence === sequence) {
      const visible = todoReadActive(owner, version, date, day, sequence);
      day.loading = false;
      paintTodos();
      if (visible && state.todoPanel === "history") void loadTodoMonth(todoCalendarMonth(date));
      if (!visible && todoObservers.size && date === bjtDate()) void loadFloatingToday();
    }
  }
}
// Once a day, unfinished one-off to-dos from the past week are brought to today by the server, which decides
// what moves so every device agrees. Deleting a carried copy keeps it from coming back.
const carriedDays = new Map();
async function carryUnfinishedTodos(day, owner) {
  if (carriedDays.get(owner) === day.date) return;
  carriedDays.set(owner, day.date);
  try {
    const result = await apiNetwork("/todo-carry", { method: "POST", body: {} });
    if (!todoSessionActive(owner) || !result?.carried?.length || day.date !== bjtDate()) return;
    day.revision++;
    setTodoNotice(day, `已把前几天没做完的 ${result.carried.length} 项移到今天`);
    void loadTodos();
  } catch (error) {
    // Offline or a passing error: try again on the next visit instead of skipping the day.
    if (carriedDays.get(owner) === day.date && !error?.staleSession) carriedDays.delete(owner);
  }
}
function inputTodo(target) {
  const date = target.form?.dataset.date;
  if (target.id === "todo-text" && validTodoDate(date)) { todoDay(date).draft = target.value; notifyTodoChanges(); }
}
function showTodoFailure(day, error) {
  if (isRequestAbort(error) || error.staleSession) return;
  day.error = /preceding local version/.test(error.message || "") ?
    "这项待办上一步还在同步，请等几秒再点一次。" : error.message;
}
function setTodoNotice(day, text) {
  const owner = todoOwner(), version = ++day.noticeVersion;
  day.notice = text;
  const timer = setTimeout(() => {
    if (!todoSessionActive(owner) || day.noticeVersion !== version) return;
    day.notice = "";
    if (day.date === todoDate()) paintTodos();
  }, 2500);
  timer?.unref?.();
}
function keepAddedTodo(day, item) {
  mergeTodo(day, item);
  if (monthSnapshot.owner !== monthOwner() || monthSnapshot.month !== day.date.slice(0, 7)) return;
  monthSnapshot.days.set(day.date, [...day.items]);
  const calendar = $("#todo-calendar"); if (calendar) calendar.dataset.month = "";
}
async function saveTodo(day, request, templateId = "") {
  const owner = todoOwner(), submittedDraft = day.draft;
  day.adding = true; day.submitting = request; day.failedCreate = null;
  day.error = "";
  day.notice = "";
  day.revision++;
  paintTodos();
  try {
    const item = await api("/todos", { method: "POST", body: request });
    if (!todoSessionActive(owner)) return;
    keepAddedTodo(day, item);
    if (templateId) day.templateCreates.delete(templateId);
    else {
      if (day.draft === submittedDraft && submittedDraft.trim() === request.text) day.draft = "";
      day.create = null;
    }
    setTodoNotice(day, "已添加");
  } catch (error) {
    if (todoSessionActive(owner)) {
      day.failedCreate = request;
      showTodoFailure(day, error);
      if (error.status === 410) {
        if (templateId) day.templateCreates.delete(templateId);
        else day.create = null;
        day.error = "原事项已被删除，输入已保留，可再次添加。";
      }
    }
  } finally {
    if (todoSessionActive(owner)) {
      day.adding = false; day.submitting = null;
      day.revision++;
      paintTodos();
    }
  }
}
async function retryTodoCreate() {
  const day = todoDay();
  if (todosVisible() && day.failedCreate && !day.adding)
    await saveTodo(day, day.failedCreate, day.failedCreate.template_id || "");
}
async function submitTodo({ form, data }) {
  if (!todosVisible() || !validTodoDate(form.dataset.date)) return;
  const day = todoDay(form.dataset.date), text = String(data.text || "").trim();
  if (day.adding) return;
  day.draft = String(data.text || "");
  if (day.date !== todoDate()) {
    paintTodos();
    return;
  }
  if (!text || text.length > 500) {
    day.error = "请填写 1–500 字的计划。";
    paintTodos();
    return;
  }
  const goal = canPlan() && todayPanel(day) && typedHabit(text);
  if (goal) {
    const owner = todoOwner();
    day.adding = true; paintTodos();
    try {
      await saveHabitGoal(goal);
      if (todoSessionActive(owner) && day.draft.trim() === text) day.draft = "";
    } catch (error) { if (todoSessionActive(owner)) day.error = error.message; }
    finally { if (todoSessionActive(owner)) { day.adding = false; paintTodos(); } }
    return;
  }
  if (smartTodoReady(text)) return confirmSmartTodo(day);
  if (smartTodoWanted(text)) return startSmartTodo(day, text, smartHooks);
  await addTypedTodo(day, text);
}
async function addTypedTodo(day, text) {
  if (!day.create || day.create.text !== text) day.create = { id: crypto.randomUUID(), date: day.date, text };
  await saveTodo(day, day.create);
}
/** A confirmed sentence is saved by the same paths as typed to-dos; a failure throws so the row can say so. */
const smartHooks = {
  reschedule,
  repaint: () => paintTodos(),
  plain: (day, text) => addTypedTodo(day, text),
  // "删掉每周看电影" handles an existing to-do: the shown day's rows plus 未来待办.
  commandItems: day => day.items,
  consume: (day, sentence) => {
    if (day.draft.trim() === sentence) day.draft = "";
    const input = $("#todo-text"); if (input && input.value.trim() === sentence) input.value = "";
  },
  refresh: () => { void loadTodos(); refreshFutureTodos(); },
  async save(day, request, note) {
    await saveTodo(day, request);
    if (day.failedCreate === request) { day.failedCreate = null; throw new Error(day.error || "添加失败，请稍后再试"); }
    day.draft = ""; day.error = "";
    await startCount(day, day.items.find(row => row.id === request.id), note);
    paintTodos();
  },
  async saveElsewhere(day, request, label, note) {
    await addToOtherDay(request, note);
    day.draft = ""; setTodoNotice(day, `已添加到 ${label}`);
  },
  async saveFuture(day, proposal, label) {
    await addFutureTodo(proposal);
    day.draft = ""; setTodoNotice(day, `已加到未来待办 · ${label}`);
  },
  async saveDaily(day, text, note) {
    const template = await api("/todo-templates", { method: "POST", body: { id: crypto.randomUUID(), text } });
    refreshOpenTodoTemplates();
    day.draft = "";
    await submitTodoTemplate(template);
    if (day.failedCreate?.template_id === template.id) throw new Error("已存为常用，但没能加到今天，可以在常用里点一下");
    // Today's counter is what later days copy, so the habit starts counted from tomorrow on as well.
    await startCount(day, day.items.find(row => row.template_id === template.id && !row.deleted_at), note);
    paintTodos();
  },
};
/** Adds a to-do to a day other than the shown one and keeps that day and the month calendar in step. */
async function addToOtherDay(request, note) {
  let item = await api("/todos", { method: "POST", body: request });
  if (note) item = await countNote(item, note);
  return keepOtherDayTodo(item);
}
function keepOtherDayTodo(item) {
  const other = todoDay(item.date);
  if (other.loaded) { mergeTodo(other, item); other.revision++; }
  if (monthSnapshot.owner === monthOwner() && monthSnapshot.month === item.date.slice(0, 7)) {
    monthSnapshot.days.set(item.date, [...(monthSnapshot.days.get(item.date) || []).filter(row => row.id !== item.id), item]);
    monthLoader.update(monthOwner(), item.date, monthSnapshot.days.get(item.date));
    const calendar = $("#todo-calendar"); if (calendar) calendar.dataset.month = "";
  }
  return item;
}
// 未来's input reads the same sentences; a reading for a day or for 常用 is saved by 今日's own paths.
setFutureBridge({
  bindTodoPlan, openHabitGoal, refreshPlan, reschedule, saveHabitGoal,
  todayItems: () => todoDay(bjtDate()).items,
  refreshToday: () => { if (todoDay(bjtDate()).loaded) void loadTodos(); },
  repaintToday: () => { if (todayPanel(todoDay())) paintTodos(); },
  toDay: (request, note) => addToOtherDay(request, note),
  daily: (text, note) => smartHooks.saveDaily(todoDay(bjtDate()), text, note),
});
async function startCount(day, item, note) {
  if (!note || !item) return;
  try { mergeTodo(day, await countNote(item, note)); day.revision++; }
  catch { setTodoNotice(day, "已添加，但计数没设上，可以在“⋯”里设置次数"); }
}
/** A new to-do is saved through the offline queue and can reach the server a moment after this call; until then the
 * note route answers 404, so it is asked again for a few seconds. */
async function countNote(item, note, tries = 8) {
  for (let attempt = 1; ; attempt++) {
    try { return await api(`/todos/${item.id}/note`, { method: "PATCH", body: { note, version: item.version } }); }
    catch (error) {
      if (error?.status !== 404 || attempt >= tries) throw error;
      await new Promise(resolve => setTimeout(resolve, 800));
    }
  }
}
// 同一条没加成再点，用的还是原来的编号：上次其实已经存上了也不会多出一条。
function templateRequest(day, template) {
  let request = day.templateCreates.get(template.id);
  if (!request || request.text !== template.text) {
    request = { id: crypto.randomUUID(), date: day.date, text: template.text, template_id: template.id };
    day.templateCreates.set(template.id, request);
  }
  return request;
}
/** 搜索提示里连着点的常用：按点的先后一条一条存，记在点的那一天名下，中途换日期也不会串。存上了回 true。 */
function addDayTemplate(day, item) {
  if (todoTemplateAdded(day, item.id) || day.templateAdds.get(item.id)?.phase === "saving") return Promise.resolve(false);
  return new Promise(done => {
    day.templateAdds.delete(item.id); // 重试的排到后面
    day.templateAdds.set(item.id, { item, phase: "saving", error: "", done });
    paintTodos();
  });
}
let templateAdding = "";
function runTemplateAdds() {
  if (templateAdding === todosState.owner) return;
  for (const day of todosState.days.values()) {
    const next = day.loading ? null : [...day.templateAdds.values()].find(entry => entry.phase === "saving");
    if (next) { void saveDayTemplate(day, next); return; }
  }
}
async function saveDayTemplate(day, entry) {
  const owner = todoOwner(), id = entry.item.id;
  let saved = false;
  templateAdding = owner;
  day.revision++;
  try {
    const item = await api("/todos", { method: "POST", body: templateRequest(day, entry.item) });
    if (!todoSessionActive(owner)) return;
    keepAddedTodo(day, item);
    day.templateCreates.delete(id); day.templateAdds.delete(id);
    saved = true;
    setTodoNotice(day, `已添加「${entry.item.text}」`);
  } catch (error) {
    if (!todoSessionActive(owner)) return;
    if (error.status === 410) day.templateCreates.delete(id);
    entry.phase = "failed"; entry.error = error.message || "请稍后再试";
    if (!todosVisible() || todoDate() !== day.date) toast(`「${entry.item.text}」没加到 ${day.date}：${entry.error}`, true);
  } finally {
    if (templateAdding === owner) templateAdding = "";
    if (todoSessionActive(owner)) day.revision++;
    entry.done(saved);
    paintTodos();
  }
}
/** 只清掉还没改过的那几个字；这期间又打了别的就不动。 */
function dropTodoDraft(day, typed) {
  if (day.draft !== typed) return;
  day.draft = "";
  paintTodos();
}
async function submitTodoTemplate(template) {
  if (!todosVisible()) return;
  const day = todoDay();
  if (day.adding || todoTemplateAdded(day, template.id) || day.templateAdds.get(template.id)?.phase === "saving") return;
  const request = templateRequest(day, template);
  await saveTodo(day, request, template.id);
}
async function toggleTodo(target, {floating = false} = {}) {
  if (!(floating ? Boolean(state.me) : todosVisible())) return;
  const day = todoDay(target.dataset.date), owner = todoOwner();
  const id = target.dataset.todoId;
  let item = day.items.find(row => row.id === id);
  if (!item || item.deleted_at || day.date !== (floating ? bjtDate() : todoDate())) return;
  if (todoBusy(day, item.id)) {
    target.checked = day.updates.has(item.id) ? day.updates.get(item.id) : item.completed;
    return;
  }
  const completed = target.checked;
  const note = noteKeptForLater(day, item) || saveDailyTodoNote(day, item, owner);
  if (note !== true) {
    day.noteCompletions.add(id);
    target.checked = item.completed;
    paintTodos();
    const saved = await note;
    if (!todoSessionActive(owner)) return;
    day.noteCompletions.delete(id);
    if (!saved) {
      day.error = "备注还未存好，本次操作未提交。草稿已保留。";
      paintTodos();
      return;
    }
    item = day.items.find(row => row.id === id);
    if (!item || item.deleted_at || day.date !== (floating ? bjtDate() : todoDate())) {
      paintTodos();
      return;
    }
  }
  day.updates.set(item.id, completed);
  if (completed) lingerTodo(day, item.id); else stopTodoLinger(day, item.id);
  day.error = "";
  day.notice = "";
  day.revision++;
  paintTodos();
  try {
    const updated = await api(`/todos/${encodeURIComponent(item.id)}`, { method: "PATCH", body: { completed, version: item.version } });
    if (todoSessionActive(owner)) {
      mergeTodo(day, updated);
      if (updated.template_id) refreshOpenTodoTemplates();
    }
  } catch (error) {
    stopTodoLinger(day, item.id);
    if (!todoSessionActive(owner)) return;
    day.updates.set(item.id, item.completed);
    showTodoFailure(day, error);
    if (error.status === 409 && (floating || day.date === todoDate())) {
      if (floating) await loadFloatingToday();
      else await loadTodos();
      if (todoSessionActive(owner)) {
        day.error ||= "这项计划已更新，已重新读取，请核对后再操作。";
        if (item.template_id) refreshOpenTodoTemplates();
      }
    }
  } finally {
    if (todoSessionActive(owner)) {
      day.updates.delete(item.id);
      day.revision++;
      paintTodos();
    }
  }
}
// The floating view uses the same day object, writes, and offline transport.
async function loadFloatingToday() {
  if (!state.me) return;
  const date = bjtDate(), day = todoDay(date), owner = todoOwner();
  const sequence = ++day.sequence, revision = day.revision;
  const current = () => todoSessionActive(owner) && date === bjtDate() && day.sequence === sequence;
  day.loading = true; day.error = ""; paintTodos();
  try {
    const data = await api(`/todos?date=${encodeURIComponent(date)}`);
    if (!current()) return;
    if (day.revision !== revision) { void loadFloatingToday(); return; }
    receiveTodoPreferences(data.completed_mode, data.preferences_version);
    day.items = data.items; day.loaded = true;
  } catch (error) {
    if (current() && !isRequestAbort(error) && !error.staleSession) day.error = error.message;
  } finally {
    if (current()) { day.loading = false; paintTodos(); }
  }
}
function selectTodoDate(date) {
  if (!validTodoDate(date) || state.page !== "todos") return;
  state.todoDate = date;
  todosState.calendarDate = date;
  todosState.calendarMonth = date.slice(0, 7);
  updateRoute(true);
  paintTodos();
  loadTodos();
}
function moveTodoDate(offset) {
  const date = new Date(`${todoDate()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  selectTodoDate(date.toISOString().slice(0, 10));
}
function refreshTodos() {
  if (!todosVisible()) return;
  todoDay().error = "";
  for (const [id, entry] of todoDay().templateAdds) if (entry.phase === "failed") todoDay().templateAdds.delete(id);
  todoPreferences().error = "";
  loadTodos();
}
function checkTodoDay() {
  if (!state.me || !syncTodoDay() || !todosVisible()) return;
  paintTodos();
  refreshOpenTodoTemplates();
  loadTodos();
}
function scheduleTodoClock() {
  clearTimeout(todoClock);
  const midnight = Date.parse(`${bjtDate()}T00:00:00+08:00`) + 86400000;
  todoClock = setTimeout(() => {
    checkTodoDay();
    scheduleTodoClock();
  }, Math.max(20, Math.min(60000, midnight - Date.now() + 20)));
  todoClock?.unref?.();
}
function todoDaySelection() {
  if (!state.me || state.page !== "todos" || ["future","templates"].includes(state.todoPanel) ||
      document.activeElement?.matches?.("[data-todo-note-input]") ||
      document.querySelector("#overlay > *, .popover")) return null;
  const day = todoDay(), offline = getOfflineRuntime()?.state;
  if (document.activeElement?.id === "todo-text" && document.activeElement.value !== day.draft) return null;
  if (!day.loaded || day.loading || day.noteEdit || todoPending(day) || offline?.pending || offline?.conflicts) return null;
  return {date:day.date, day, key:JSON.stringify([monthOwner(), runtime.renderVersion, day.date, day.sequence, day.revision])};
}
const refreshVisibleDay = createTodoDayRefresh({
  selection: todoDaySelection,
  read:date => api("/todos?date=" + encodeURIComponent(date)),
  apply({date, day}, data) {
    if (!Array.isArray(data?.items) || JSON.stringify(day.items) === JSON.stringify(data.items)) return;
    day.items = data.items;
    monthDayOwners.set(day, {owner:monthOwner(), at:Date.now(), revision:day.revision});
    if (monthSnapshot.owner === monthOwner() && monthSnapshot.month === date.slice(0, 7)) monthSnapshot.days.set(date, data.items);
    paintTodos();
  },
});
/** Auto sync: true while 每日待办 is mid-change here (typing, an open menu, a save on its way), so it waits. */
function todosSyncBusy() {
  if (!todosVisible() || state.todoPanel === "templates") return false;
  if (canPlan() && planView().busy) return true;
  // A focused empty box is fine to paint around; one with words in it is someone typing.
  const field = document.activeElement;
  if (field?.matches?.("input:not([type=checkbox]):not([type=radio]),textarea,[contenteditable=true]") &&
      (field.value ?? field.textContent)) return true;
  return futureTodosBusy() || state.todoPanel !== "future" && !todoDaySelection();
}
/** Auto sync after another device saved: update the day and 未来待办 in place, keeping drafts and focus.
 * null means this panel has no in-place update (模板) and the page is re-read instead. */
async function syncTodosPage(behind = false) {
  if (!todosVisible()) return true;
  if (state.todoPanel === "templates") return null;
  if (canPlan() && planView().busy) return false;
  if (canPlan() && state.todoPanel === "history") {
    planView().history = null;
    await loadTodoMonth(todoCalendarMonth(todoDate()));
  }
  const results = await Promise.all([syncFutureTodos(), state.todoPanel === "history" ? true : refreshPlan(),
    state.todoPanel === "future" ? true : refreshVisibleDay(),
    behind && state.todoPanel !== "future" ? loadTodoTemplates().then(() => true) : true]);
  return results.every(Boolean);
}
function registerTodosClock() {
  setTodoFocusHandler(finishLinkedTask);
  onOfflineRuntime(offline => {
    let previousReady;
    offline.subscribe(() => {
      const ready = Boolean(offline.state.scope && offline.state.verifiedScope === offline.state.scope);
      const action = todoMonthScopeTransition(monthSnapshot.owner, monthOwner(), previousReady, ready);
      previousReady = ready;
      if (!todosVisible() || state.todoPanel !== "history" || action === "none") return;
      monthLoader.cancel();
      const month = todoCalendarMonth(todoDay().date);
      if (action.startsWith("replace")) {
        monthSnapshot = {month, owner: monthOwner(), days:new Map(), loading:false, error:""};
      } else if (action === "pause") {
        monthSnapshot.loading = false; monthSnapshot.error = "身份范围暂未核实，请稍后重试。";
      }
      const node = $("#todo-calendar");
      if (node) { node.dataset.month = ""; paintTodoCalendar(todoDay().date); }
      if (ready) void loadTodoMonth(month);
    });
  });
  window.addEventListener("haoduoyu-todos-reset", () => monthLoader.cancel());
  window.addEventListener("focus", checkTodoDay);
  document.addEventListener("visibilitychange", checkTodoDay);
  scheduleTodoClock();
}
export {
  addDayTemplate, dropTodoDraft, addToOtherDay as addOtherDayTodo, countNote, keepOtherDayTodo,
  floatingTodoSupported, inputTodo, loadFloatingToday, loadTodos, moveTodoDate, moveTodoMonth, paintTodos, refreshTodos, todoRepainting,
  registerTodosClock, renderTodos, retryTodoCreate, syncTodosPage, todosSyncBusy,
  observeTodoChanges, selectTodoDate, setTodoNotice, setTodoPanel, submitTodo, submitTodoTemplate, toggleTodo
};
