import { e, icon } from "../core/dom.mjs";
import { state } from "../core/state.mjs";
import { bjtDate } from "../core/format.mjs";
import { canPlan, isPriority, liveHabits, planUnverified, planView, scheduledRows, withPlan } from "../core/todo-plan-store.mjs";
import { habitProgress, planDay, planDayName } from "../core/todo-planning.mjs";
import { todoFocusMeta } from "../focus-controller.mjs";
import { daysUntil, dueLabel, dueSoon } from "../../shared/todo-period.mjs";

export function noteOrigin(item) {
  return `<span data-note-origin-for="${e(item.id)}" data-note-origin-root="${e(item.root_id || item.id)}" hidden></span>`;
}
export function dateBadges(item) {
  const original = item.original_date ? `<span class="tp-original">顺延自 ${e(planDayName(item.original_date))}</span>` : "";
  const due = item.due_date, today = planView().today;
  return original + (item.carried_forward ? '<span class="tp-original">已顺延</span>' : "") +
    (due ? `<span class="todo-future-due${dueSoon(due, today) ? " is-soon" : ""}` +
      `${daysUntil(due, today) < 0 ? " is-over" : ""}">${e(dueLabel(due, today))}</span>` : "");
}
export function planButton(action, label, id = "", extra = "", css = "btn small text") {
  const busy = !["fold", "trail"].includes(action) && planView().busy;
  return `<button type="button" class="${css}" ${busy ? "disabled" : ""} data-tp="${action}" data-id="${e(id)}" ${extra}>${label}</button>`;
}
export function priorityTools(item, pending = false) {
  if (!canPlan() || state.todoPanel || planUnverified()) return "";
  const on = isPriority(item.id);
  if (item.completed && !on) return "";
  const disabled = pending && !planView().busy ? "disabled" : "";
  const label = (on ? "取消重点" : "设为今日重点") + "：" + item.text;
  return `<span class="tp-tools">${on ? focusShortcut(item) : ""}` +
    planButton("star", on ? "★" : "☆", item.id, `aria-pressed="${on}" aria-label="${e(label)}" ${disabled}`, "tp-star") + "</span>";
}
function focusShortcut(row) {
  return `<button type="button" class="tp-timer" data-action="todo-focus-start" data-id="${e(row.id)}" data-text="${e(row.text)}"
    aria-label="开始专注：${e(row.text)}">${icon("timer", 17)}</button>`;
}
export function groupBlock(key, label, count, content, hint = "") {
  const closed = planView().collapsed.has(key);
  return `<li class="tp-group tp-${key}">` + planButton("fold",
    `<span class="tp-chevron" aria-hidden="true">›</span>${label}<span class="tp-count">${count}</span>${hint ? `<small>${hint}</small>` : ""}`,
    key, `aria-expanded="${!closed}" aria-controls="tp-list-${key}"`, "tp-heading") +
    `<ul class="daily-todo-items" id="tp-list-${key}" ${closed ? "hidden" : ""}>${content}</ul></li>`;
}
function habitTrail(row, today, future) {
  const records = row.records.filter(x => !x.undone && x.date >= planDay(today, -6));
  const days = Array.from({ length: 7 }, (_, i) => planDay(today, i - 6));
  return `<div class="tp-trail" id="tp-trail-${future ? "future-" : ""}${e(row.id)}"><div class="tp-week">` + days.map(day => {
    const count = records.filter(x => x.date === day).length;
    const name = day === today ? "今天" : Number(day.slice(-2)) + "日";
    return `<span class="${count ? "tp-hit" : ""}"><small title="${day}">${name}</small><b>${count || "·"}</b></span>`;
  }).join("") + "</div>" + (records.length ? records.slice().reverse().map(log => {
    const time = new Date(Date.parse(log.at) + 28800000).toISOString().slice(11, 16);
    return `<div class="tp-record"><time>${e(planDayName(log.date))} ${time}</time>` +
      planButton("undo-log", "撤销", row.id, `data-token="${e(log.token)}" data-date="${log.date}"`) + "</div>";
  }).join("") : '<p class="muted">近七天还没有记录。</p>') +
    `<div class="tp-goal-tools">${planButton("goal", "修改目标", row.id)}${!future && isPriority(row.id) ? "" : focusShortcut(row)}` +
    `<button class="btn small text" type="button" data-action="todo-edit-text" data-future="1" data-id="${e(row.id)}">改名称</button></div></div>`;
}
export function habitRow(row, future = false) {
  const model = planView(), expanded = model.expanded.has(row.id), progress = habitProgress(row, model.today);
  const action = row.completed ? planButton("resume-habit", "恢复习惯", row.id, "", "btn small tp-add") :
    planButton("log", progress.met ? "再记一次" : "记一次", row.id, "", "btn small tp-add");
  return `<li class="daily-todo-row tp-habit" data-habit="${e(row.id)}"><div class="daily-todo-main">` +
    planButton("trail", `<span class="daily-todo-text">${e(row.text)}</span><small class="${progress.met ? "tp-met" : ""}">` +
      `${row.completed ? "已被勾选 · " : progress.met ? "已达标 · " : ""}${progress.label} ${expanded ? "⌃" : "⌄"}</small>`,
      row.id, `aria-expanded="${expanded}" aria-controls="tp-trail-${future ? "future-" : ""}${e(row.id)}"`, "tp-habit-title") +
    dateBadges(row) + todoFocusMeta(row.id) + (row.note ? `<small class="tp-note">${e(row.note)}</small>` : "") + "</div>" +
    action +
    (future ? "" : priorityTools(row)) + (expanded ? habitTrail(row, model.today, future) : "") + noteOrigin(withPlan(row)) + "</li>";
}
export function planReminders(future, day) {
  const today = bjtDate();
  // A move leaves a tombstone in the old day's cache. It must not hide the
  // reminder for the same id on its new execution day.
  const present = new Set([...day.items, ...liveHabits()].filter(x => !x.deleted_at && !x.deleted).map(x => x.id));
  const unique = new Map([...future.filter(x => !x.deleted && !x.deleted_at && !x.completed),
    ...scheduledRows().filter(x => x.date > today)].map(row => [row.id, row]));
  return [...unique.values()]
    .filter(row => !present.has(row.id) && dueSoon(row.due_date, today))
    .sort((a, b) => a.due_date.localeCompare(b.due_date));
}
function reminderRow(row) {
  const early = Boolean(row.date), action = early ? "open-day" : "complete-future";
  const button = planUnverified() ? '<small class="muted">待核对</small>' :
    planButton(action, early ? "看安排" : "完成", row.id, early ? `data-date="${e(row.date)}"` : "");
  return `<li class="daily-todo-row tp-due-row"><div class="daily-todo-main"><span class="daily-todo-text">${e(row.text)}</span>` +
    (early ? `<span class="tp-original">${e(planDayName(row.date))}执行</span>` : "") + dateBadges(row) + todoFocusMeta(row.id) +
    "</div>" + button + priorityTools(row) + noteOrigin(row) + "</li>";
}
export function todayGroups(day, future, render) {
  const priority = [], regular = [], carried = [], habits = [], due = [];
  let left = 0;
  for (const row of day.items) {
    const item = withPlan(row), html = render(item, day);
    if (!html) continue;
    if (isPriority(row.id)) priority.push(html);
    else if (item.original_date) {
      carried.push(html);
      if (!(day.updates.get(row.id) ?? row.completed)) left++;
    } else regular.push(html);
  }
  for (const row of planReminders(future, day)) (isPriority(row.id) ? priority : due).push(reminderRow(withPlan(row)));
  for (const row of liveHabits()) (isPriority(row.id) ? priority : habits).push(habitRow(row));
  return (priority.length ? groupBlock("priority", "今日重点", priority.length, priority.join(""), "建议选 1 至 3 件") : "") +
    (due.length ? groupBlock("due", "快到期了", due.length, due.join("")) : "") +
    regular.join("") + (carried.length ? groupBlock("carry", "之前没做完的", `${left} 件未完成`, carried.join("")) : "") +
    (habits.length ? groupBlock("habits", "习惯", habits.length, habits.join("")) : "");
}
export function plannerBar(future = false) {
  if (!canPlan()) return state.me?.login ? '<p class="muted">请重新登录后核对安排和习惯。</p>' : "";
  const model = planView();
  return `<div class="tp-bar">${!future ? planButton("suggest", "帮我选重点", "", planUnverified() ? "disabled" : "") : ""}` +
    planButton("goal", "＋ 习惯") + (!future && model.undo ? planButton("undo-stars", "撤销本次新增重点") : "") +
    (model.error ? `<small role="status">${e(model.error)}${planButton("retry", "重试")}</small>` : "") + "</div>";
}
export function scheduledList() {
  const rows = scheduledRows();
  const html = rows.map(row => `<li class="daily-todo-row tp-scheduled-row"><div class="daily-todo-main">` +
    `<span class="daily-todo-text">${e(row.text)}</span><div class="tp-dates">` +
    planButton("open-day", `${e(planDayName(row.date))}执行`, row.id, `data-date="${e(row.date)}"`) + dateBadges(row) +
    "</div></div>" + planButton("schedule", "改期", row.id) + planButton("return", "退回待安排", row.id) + noteOrigin(row) + "</li>").join("");
  return groupBlock("scheduled", "已安排", rows.length, html || '<li class="muted tp-empty">选好执行日后，这里会按日期排列。</li>');
}
