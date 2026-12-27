import test from "node:test";
import assert from "node:assert/strict";
import { habitProgress, planDay, planStats, planWeek, suggestPriorities, typedHabit } from "../web/core/todo-planning.mjs";

const today = "2026-12-27", week = planWeek(today), month = Array.from({length: 31}, (_, i) => planDay("2026-12-01", i));
const tasks = [
  { id: "topic", text: "整理选题", date: "2026-12-17" },
  { id: "book", text: "取书", date: "2026-12-26" },
  { id: "copy", root_id: "book", text: "取书", date: today, completed: true, original_date: "2026-12-26" },
  { id: "story", text: "交稿", date: today, completed: true },
  { id: "future", text: "配眼镜", date: "2026-12-28" }
];

test("week and month count each task once, from its execution day, with history intact", () => {
  const weekly = planStats(tasks, [], week, today), monthly = planStats(tasks, [], month, today);
  assert.deepEqual([weekly.done, weekly.total], [2, 2]);
  assert.deepEqual([monthly.done, monthly.total], [2, 3]);
  assert.equal(planStats(tasks, [], ["2026-12-26"], today).done, 0);
  assert.equal(planStats(tasks, [], ["2026-12-28"], today).total, 0);
  assert.equal(planStats(tasks, [], month, "2026-12-28").total, 4);
  assert.deepEqual(planWeek("2027-01-02"), ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
});

const habit = { id: "a", date: week[0], active: true, text: "读书", period: "week", unit: "times", target: 3,
  records: [{date: week[1]}, {date:today}, {date:today}, {date:today, undone:true}] };
test("one Tuesday and two Sunday check-ins mean three times or two days; independent same-title goals", () => {
  const days = { ...habit, id: "b", unit:"days" };
  assert.deepEqual(typedHabit("每周读书三次"), { period: "week", unit: "times", target: 3, text: "读书" });
  assert.deepEqual(typedHabit("每周读书三天"), { period: "week", unit: "days", target: 3, text: "读书" });
  assert.equal(typedHabit("三天后交稿"), null);
  assert.equal(typedHabit("一个月后去复诊一次"), null);
  assert.equal(typedHabit("删掉每周读书三次"), null);
  assert.deepEqual(typedHabit("每月十二次，跑步"), { period:"month", unit:"times", target:12, text:"跑步" });
  assert.equal(habitProgress(habit, today).done, 3);
  assert.equal(habitProgress(days, today).done, 2);
  assert.equal(habitProgress(habit, "2026-12-28").done, 0);
  const stats = planStats(tasks, [habit, days], week, today);
  assert.deepEqual([stats.total,stats.done,stats.goals,stats.met], [2,2,2,1]);
  assert.equal(planStats([], [habit,days], month, today).total, 0);
});
test("suggestions use due dates, age, schedules and unmet goals, skip stars, and leave originals alone", () => {
  const rows = [habit, { ...habit, id:"b", unit:"days" }, { id:"c", text:"下午开会", date:today },
    { ...tasks[2], completed:false }, { id:"story", text:"交稿", due_date:"2026-12-30" }];
  const before = structuredClone(rows);
  const first = suggestPriorities(rows, [], today);
  assert.equal(first.length,3);
  assert.match(first[0].reason, /截止/);
  assert.match(first[1].reason, /固定时间/);
  assert.match(first[2].reason, /本周 2\/3 天/);
  assert.deepEqual(suggestPriorities(rows, [{id:"story",on:true}], today).map(row=>row.id), ["c", "b"]);
  assert.match(suggestPriorities([rows[3]], [], today)[0].reason, /顺延 1 天/);
  assert.deepEqual(suggestPriorities([habit], [], today), []);
  assert.deepEqual(rows,before);
});
