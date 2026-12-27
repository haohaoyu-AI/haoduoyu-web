import { $, e } from "../core/dom.mjs";
import { api, apiNetwork } from "../core/api.mjs";
import { state } from "../core/state.mjs";
import { mergeTodo, todoDay, todosState, validTodoDate } from "../core/todos-state.mjs";
import { canPlan, currentPlan, isPriority, liveHabits, markCalendarChanged, planRequest, planView,
  readPlan, scheduledRows, withPlan } from "../core/todo-plan-store.mjs";
import { planDay, planDayName, suggestPriorities } from "../core/todo-planning.mjs";
import { getOfflineRuntime } from "../offline/runtime.mjs";
import { closeModal, openModal } from "../ui/modal.mjs";
import { actionToast, toast } from "../ui/toast.mjs";
import { todoTagOf } from "../focus-controller.mjs";
import { settleQueuedTodo } from "./todo-actions.mjs";
import { futureTodoView, refreshFutureTodos, scheduleUnscheduledTodo } from "./unscheduled-todos.mjs";
import { keepOtherDayTodo, loadTodos, paintTodos, setTodoPanel } from "./todos.mjs";
import { planReminders } from "./todo-plan-ui.mjs";

export async function refreshPlan() {
  if (!canPlan()) return true;
  const model = planView();
  const ok = await readPlan();
  if (currentPlan(model) && state.page === "todos") paintTodos();
  return ok;
}
function check(model) {
  if (!currentPlan(model)) throw new DOMException("账号或日期已变化", "AbortError");
}
function reportPlanError(error, model) {
  if (!currentPlan(model) || error.name === "AbortError") return;
  const text = error.status === 409 ? "另一台设备刚更新过，已重新读取，请核对后再试。" : error.message || "还没保存，请重试。";
  toast(text, true);
  if (error.status === 409) void refreshPlan();
}
async function editPlan(model, job) {
  if (model.busy || !currentPlan(model)) return;
  model.busy = true;
  model.seq++;
  if (state.page === "todos") paintTodos();
  try { await job(); }
  catch (error) { reportPlanError(error, model); }
  finally {
    if (currentPlan(model)) {
      model.busy = false;
      if (state.page === "todos") paintTodos();
    }
  }
}
async function changeStars(model, ids, on, source, token = crypto.randomUUID()) {
  const changes = ids.map(id => ({ id, on, version: model.stars.find(row => row.id === id)?.version || 0 }));
  if (!changes.length) return;
  const saved = await planRequest("/star", { date: model.today, source, token, changes }, model);
  model.seq++;
  model.stars = saved;
  if (on) model.collapsed.delete("priority");
  if (source === "suggestion") model.undo = token;
  if (!saved.some(x => x.on && x.token === model.undo)) model.undo = null;
}
function choosePriorities(model) {
  const day = todoDay(model.today);
  const items = [...day.items, ...planReminders(futureTodoView().items, day), ...liveHabits()]
    .filter(x => !x.deleted_at && !day.removals.has(x.id)).map(x => ({ ...withPlan(x), tag: todoTagOf(x.id) }));
  const existing = items.filter(x => isPriority(x.id));
  const suggested = suggestPriorities(items, model.stars, model.today);
  const manual = existing.length ? `<p>已保留：${existing.map(x => e(x.text)).join("、")}</p>` : "";
  openModal("帮我选重点", `<div id="tp-choose" class="tp-modal"><p class="muted">按本地规则推荐，只参考待办和习惯，不调用 AI。</p>${manual}` +
    (suggested.length ? suggested.map(row => `<label class="tp-choice"><input type="checkbox" value="${e(row.id)}" checked>` +
      `<span>${e(row.text)}<small>${e(row.reason)}</small></span></label>`).join("") : "<p>暂时没有需要新增的重点。</p>") +
    `<div class="form-actions"><button class="btn" type="button" data-action="close-modal">不采纳</button>` +
    (suggested.length ? '<button type="button" class="btn primary" id="tp-accept">采纳选中的</button>' : "") + "</div></div>");
  const root = $("#tp-choose");
  $("#tp-accept", root)?.addEventListener("click", () => {
    const ids = [...root.querySelectorAll("input:checked")].map(x => x.value);
    closeModal();
    if (ids.length) void editPlan(model, () => changeStars(model, ids, true, "suggestion"));
  });
}

export async function saveHabitGoal(goal, previous, model = planView()) {
  const { text, unit, period, target, active = true } = goal;
  const body = { text: text.trim(), unit, period, target, active, date: model.today, token: crypto.randomUUID(),
    id: previous?.id || crypto.randomUUID(), item_version: previous?.item_version ?? previous?.version ?? 0,
    version: previous?.item_version ? previous.version : 0 };
  const retry = model.retryGoal;
  // A lost reply must not create a second habit with the same submission.
  if (retry && !previous && ["text", "period", "unit", "target"].every(key => body[key] === retry[key])) {
    body.id = retry.id;
    body.token = retry.token;
  }
  if (!previous) model.retryGoal = body;
  model.seq++;
  await planRequest("/goal", body, model);
  model.retryGoal = null;
  markCalendarChanged();
  await refreshPlan();
  check(model);
  refreshFutureTodos({plan:false});
}
export function openHabitGoal(row = null, defaults = {}) {
  const model = planView(), current = row?.item_version ? row : null;
  const { period = "week", unit = "times", target = 3 } = current || defaults;
  const option = (key, label, selected) => `<option value="${key}" ${key === selected ? "selected" : ""}>${label}</option>`;
  openModal(current ? "修改习惯" : "添加习惯", `<div id="tp-goal" class="tp-modal">
    <label>习惯名称<input class="input" maxlength="500" placeholder="例如：读书" value="${e(row?.text || "")}" ${row ? "readonly" : ""}></label>
    <div class="tp-goal-fields"><select class="input" aria-label="周期">${option("week", "每周", period)}${option("month", "每月", period)}</select>
    <input type="number" class="input" min="1" max="999" aria-label="目标" value="${target}">
    <select class="input" aria-label="按次数或天数">${option("times", "次", unit)}${option("days", "天", unit)}</select></div>
    <p class="muted">按天算时，同一天多次只算一天。达到目标后仍可继续记录。</p>
    <p role="alert" class="form-message"></p><div class="form-actions">${current ? '<button type="button" class="btn text" id="tp-stop">转为待安排</button>' : ""}
    <button type="button" class="btn primary" id="tp-save">保存</button></div></div>`);
  const root = $("#tp-goal"), message = $(".form-message", root);
  const save = async active => {
    if (!currentPlan(model) || model.busy) return;
    const [label, span, count, kind] = root.querySelectorAll("input,select");
    const goal = active ? { text: label.value.trim(), period: span.value, target: Number(count.value), unit: kind.value } : { ...current, active };
    const max = goal.unit === "days" ? goal.period === "week" ? 7 : 31 : 999;
    if (!goal.text || !Number.isInteger(goal.target) || goal.target < 1 || goal.target > max) {
      message.textContent = !goal.text ? "请写一个习惯名称。" : `目标请填 1 到 ${max} 的整数。`;
      return;
    }
    model.busy = true;
    try {
      await saveHabitGoal(goal, row, model);
      if (root.isConnected) closeModal();
      toast(active ? "习惯已保存" : "已转为待安排，之前的打卡记录仍保留");
    } catch (error) {
      if (currentPlan(model)) message.textContent = error.message;
    } finally {
      model.busy = false;
      if (currentPlan(model)) paintTodos();
    }
  };
  $("#tp-save", root).addEventListener("click", () => save(true));
  $("#tp-stop", root)?.addEventListener("click", () => save(false));
}

export async function recordHabit(row, undo = null, date = planView().today, model = planView()) {
  const version = row.log_versions[date] || 0;
  const body = { id: row.id, date, undo, goal_version: row.version, version, token: crypto.randomUUID() };
  model.seq++;
  const log = await planRequest("/log", body, model);
  model.seq++;
  markCalendarChanged();
  row.log_versions[date] = log.version;
  if (undo) {
    const prior = row.records.find(x => x.token === undo);
    if (prior) prior.undone = true;
  } else row.records.push(log);
  const present = model.habits.find(x => x.id === row.id);
  if (present !== row) await refreshPlan();
  check(model);
  model.dismissLog?.();
  if (undo) toast("已撤销这次记录");
  else model.dismissLog = actionToast("已记一次", "撤销", () => editPlan(model, () =>
    recordHabit(model.habits.find(h => h.id === row.id) || row, log.token, date, model)));
}
async function resumeHabit(row, model) {
  if (!await settleQueuedTodo("unscheduled_todo", row.id)) throw new Error("还在同步，请稍后恢复。");
  check(model);
  const saved = await apiNetwork("/unscheduled-todos/" + row.id, { method: "PATCH", body: { version: row.item_version, completed: false } });
  check(model);
  row.completed = false;
  row.item_version = saved.version;
  await refreshPlan();
  check(model);
  refreshFutureTodos({plan:false});
  toast("习惯已恢复，之前的记录还在。");
}

async function sendSchedule(change, model) {
  try { return await planRequest("/schedule", change, model); }
  catch (error) {
    check(model);
    if (error.name === "AbortError" || error.status >= 400 && error.status < 500) throw error;
    try {
      const status = await planRequest("?id=" + encodeURIComponent(change.id) + "&schedule_version=" + change.version, null, model);
      if (status.confirmed && status.date === change.date && status.to === change.to &&
          status.todo?.id === change.id && status.todo.version === change.version + 1) return status;
    } catch (lookup) {
      if (lookup.name === "AbortError" || lookup.status === 409) throw lookup;
    }
    check(model);
    throw Object.assign(new Error("还没能确认改期结果，请联网后刷新核对，先别重复移动。"), { code: "SCHEDULE_UNCONFIRMED" });
  }
}
export async function reschedule(row, to, model = planView()) {
  const ready = await Promise.all(["todo", "unscheduled_todo"].map(kind => settleQueuedTodo(kind, row.id)));
  check(model);
  if (ready.includes(false)) throw new Error("这项待办还在同步，等一下再改期。");
  const offline = getOfflineRuntime(), token = offline?.captureRateLimitContext?.();
  model.seq++;
  const result = await sendSchedule({ id: row.id, date: row.date, version: row.version, to }, model);
  markCalendarChanged();
  const day = todosState.days.get(row.date);
  if (day) {
    day.items = day.items.filter(item => item.id !== row.id);
    day.revision++;
  }
  keepOtherDayTodo({ ...result.todo, date: row.date, deleted_at: result.todo.updated_at });
  if (to) keepOtherDayTodo(result.todo);
  if (result.source && token) await offline.acceptMovedTodo(result, token).catch(() => {});
  else if (to && token) void api("/todos?date=" + to, { requireNetwork: true, silent: true }).catch(() => {});
  check(model);
  const future = futureTodoView();
  if (!to) {
    future.items = [...future.items.filter(x => x.id !== row.id), result.source];
    model.collapsed.delete("pool");
  } else model.collapsed.delete("scheduled");
  model.items = model.items.filter(x => x.id !== row.id);
  if (to) model.items.push({ ...row, ...result.todo });
  await refreshPlan();
  check(model);
  if (to) {
    actionToast(`已改到${planDayName(to)}`, "撤销", () => editPlan(model, () => reschedule(result.todo, row.date, model)));
  } else actionToast("已退回待安排", "撤销", async () => {
    if (!currentPlan(model)) return;
    future.dates[row.id] = row.date;
    await scheduleUnscheduledTodo(row.id);
  });
  return result;
}
function chooseSchedule(row, model) {
  openModal("改执行日", `<div id="tp-reschedule" class="tp-modal"><p>${e(row.text)}</p>
    <label>执行日<input type="date" class="input" value="${e(row.date)}" min="${model.today}"></label>
    ${row.due_date ? `<p>截止日仍是 ${e(planDayName(row.due_date))}</p>` : ""}
    <div class="form-actions"><button type="button" class="btn" data-quick="${model.today}">今天</button>
    <button type="button" class="btn" data-quick="${planDay(model.today, 1)}">明天</button>
    <button type="button" class="btn primary" data-quick="">确定</button></div></div>`);
  const root = $("#tp-reschedule");
  root.addEventListener("click", event => {
    const button = event.target.closest("[data-quick]");
    if (!button) return;
    const to = button.dataset.quick || $("input", root).value;
    if (!validTodoDate(to) || to < model.today) return toast("请选择今天或以后的日期。", true);
    closeModal();
    if (to !== row.date) void editPlan(model, () => reschedule(row, to, model));
  });
}
function toggle(set, id) { if (set.has(id)) set.delete(id); else set.add(id); }
function planClick(target) {
  const model = planView(), { tp, id, token, date } = target.dataset;
  if (!currentPlan(model)) return;
  const habit = model.habits.find(x => x.id === id);
  if (tp === "fold" || tp === "trail") {
    toggle(tp === "fold" ? model.collapsed : model.expanded, id);
    paintTodos();
    $(`[data-tp="${tp}"][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    return;
  }
  if (model.busy) return;
  if (tp === "retry") return refreshPlan();
  if (tp === "suggest") return choosePriorities(model);
  if (tp === "goal") return openHabitGoal(habit || futureTodoView().items.find(x => x.id === id));
  if (tp === "complete-future") return scheduleUnscheduledTodo(id, { complete: true });
  if (tp === "open-day") {
    if (!validTodoDate(date)) return;
    state.todoDate = date;
    return setTodoPanel("history");
  }
  void editPlan(model, async () => {
    if (tp === "star") return changeStars(model, [id], !isPriority(id), "manual");
    if (tp === "undo-stars") {
      const ids = model.stars.filter(x => x.on && x.token === model.undo && x.source === "suggestion").map(x => x.id);
      return changeStars(model, ids, false, "undo", model.undo);
    }
    if (habit?.completed && tp === "resume-habit") return resumeHabit(habit, model);
    if (habit && (tp === "log" || tp === "undo-log")) return recordHabit(habit, token || null, date || model.today, model);
    const row = scheduledRows().find(x => x.id === id);
    if (row && tp === "return") return reschedule(row, null, model);
    if (row && tp === "schedule") chooseSchedule(row, model);
  });
}
export function bindTodoPlan(root) {
  if (!root || !canPlan() || root.dataset.planBound) return;
  root.dataset.planBound = "1";
  root.addEventListener("click", event => {
    const target = event.target.closest("[data-tp]");
    if (target) planClick(target);
  });
}

// Called only by the explicit button in a saved focus result. Session duration is
// already committed and belongs to the focus session, independent of any undo.
export async function finishLinkedTask({ row, habit, today }) {
  const model = planView(), id = row.id;
  if (today !== model.today || model.busy) throw new Error("待办状态有变化，请回到今日核对。");
  if (habit) {
    model.busy = true;
    try { await recordHabit(habit, null, today, model); }
    finally { model.busy = false; if (currentPlan(model)) paintTodos(); }
    return;
  }
  const day = todoDay(row.date || today), future = futureTodoView();
  if (day.noteDrafts.has(id) || day.updates.has(id) || day.removals.has(id) || future.noteEdit?.id === id ||
      !await settleQueuedTodo(row.date ? "todo" : "unscheduled_todo", id)) throw new Error("待办还在编辑或同步，请稍后再试。");
  check(model);
  const update = async (completed, version) => {
    check(model);
    const saved = await apiNetwork("/todos/" + id, { method: "PATCH", body: { completed, version } });
    check(model);
    mergeTodo(day, saved); day.revision++;
    return saved;
  };
  let saved;
  if (row.date) saved = await update(true, row.version);
  else {
    const result = await apiNetwork(`/unscheduled-todos/${id}/complete-today`, { method: "POST", body: { date: today, version: row.version } });
    check(model);
    saved = result.todo;
    mergeTodo(day, saved); day.revision++;
    future.items = future.items.filter(x => x.id !== id);
    refreshFutureTodos();
  }
  const reload = () => {
    if (currentPlan(model) && state.page === "todos") { paintTodos(); void loadTodos(); }
  };
  reload();
  actionToast(row.date > today ? "已提前完成，计入" + planDayName(row.date) : "待办已完成", "撤销", async () => {
    if (!currentPlan(model)) return;
    await update(false, saved.version);
    reload();
  });
}
