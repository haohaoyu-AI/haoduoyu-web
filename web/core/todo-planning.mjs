import { daysUntil, dueSoon } from "../../shared/todo-period.mjs";
import { TODO_COMMAND_HINT } from "../../shared/todo-assist-hint.mjs";

export const planDay = (date, offset) => new Date(Date.parse(date + "T00:00:00Z") + offset * 86400000).toISOString().slice(0, 10);
export function planWeek(date) {
  const monday = planDay(date, -((new Date(date).getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => planDay(monday, i));
}
export const planDayName = date => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
const since = (goal, date) => goal.period === "week" ? planWeek(date)[0] : date.slice(0, 7) + "-01";
export function habitProgress(habit, date, goal = habit) {
  const start = since(goal, date), records = habit.records.filter(x => !x.undone && x.date >= start && x.date <= date);
  const done = goal.unit === "days" ? new Set(records.map(x => x.date)).size : records.length;
  const unit = goal.unit === "days" ? "天" : "次", span = goal.period === "week" ? "本周" : "本月";
  return { done, met: done >= goal.target, label: `${span} ${done}/${goal.target} ${unit}`, records };
}

// One count per lineage in this window, independent of intermediate missed days.
// A weekly goal contributes once per overlapping week, a monthly goal once per month.
export function planStats(items, habits, dates, today) {
  const days = new Set(dates.filter(day => day && day <= today)), tasks = new Map(), activeDays = new Set(), goals = new Map();
  for (const row of items) {
    if (row.deleted_at || row.deleted || !days.has(row.date)) continue;
    activeDays.add(row.date);
    const id = row.root_id || row.id;
    tasks.set(id, Boolean(row.completed || tasks.get(id)));
  }
  for (const habit of habits) for (const date of days) {
    if (habit.deleted_at && date >= new Date(Date.parse(habit.deleted_at) + 28800000).toISOString().slice(0, 10)) continue;
    const goal = (habit.history || [habit]).filter(x => x.date <= date).at(-1);
    if (!goal?.active) continue;
    const key = habit.id + ":" + since(goal, date);
    goals.set(key, habitProgress(habit, date, goal).met);
  }
  return { total: tasks.size, done: [...tasks.values()].filter(Boolean).length, activeDays: activeDays.size,
    goals: goals.size, met: [...goals.values()].filter(Boolean).length };
}

// Explicit quota phrases only. Keep ambiguous sentences in the ordinary input flow.
export function typedHabit(text, choice = "") {
  if (TODO_COMMAND_HINT.test(text) || /截止|到期|天后|天前|下个月|下周/.test(text)) return null;
  const every = /(?:每|一)(个?月|周|个?星期|个?礼拜)(?!后|前|内)/.exec(text);
  const period = choice === "every_month" ? "month" : choice === "every_week" ? "week" :
    every ? every[1].includes("月") ? "month" : "week" : "";
  const amount = /(?<![\d一二三四五六七八九十])([1-9]\d{0,2}|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*(次|天|回|遍)/.exec(text);
  if (!period || !amount || choice && !choice.startsWith("every_")) return null;
  const digit = value => "零一二三四五六七八九".indexOf(value.replace("两", "二"));
  const [tens, units] = amount[1].split("十");
  const target = Number(amount[1]) || (units === undefined ? digit(tens) : (digit(tens) || 1) * 10 + digit(units));
  const label = text.replace(every?.[0] || "", "").replace(amount[0], "").replace(/^[\s,，、：:]+|[\s,，、：:]+$/g, "");
  return label ? { period, target, unit: amount[2] === "天" ? "days" : "times", text: label } : null;
}

export function suggestPriorities(rows, stars, today) {
  const manual = new Set(stars.filter(x => x.on).map(x => x.id));
  const typeOf = row => row.tag || (/家人|购物|取书|买菜|运动|看病|接送|家务/.test(row.text) ? "生活" :
    /交稿|会议|开会|客户|工作|稿件|选题/.test(row.text) ? "工作" : "");
  const occupied = new Set(rows.filter(x => manual.has(x.id)).map(typeOf).filter(Boolean));
  const hasSchedule = rows.some(row => /\d{1,2}[:：点时]|上午|下午|晚上|约好|开会/.test(row.text));
  const ranked = [];
  for (const row of rows) {
    if (row.deleted_at || row.deleted || row.completed || manual.has(row.id)) continue;
    const reasons = [], category = typeOf(row);
    let score = 0;
    if (dueSoon(row.due_date, today)) {
      const n = daysUntil(row.due_date, today);
      score += 90 - n * 10;
      reasons.push(n === 0 ? "今天截止" : n < 0 ? `已过期 ${-n} 天` : `离截止还有 ${n} 天`);
    }
    if (row.original_date && row.original_date < today) {
      const n = daysUntil(today, row.original_date);
      score += 30 + Math.min(n, 30);
      reasons.push(`已顺延 ${n} 天`);
    }
    if (row.records) {
      const progress = habitProgress(row, today);
      if (progress.met) continue;
      const left = row.target - progress.done;
      const daysLeft = row.period === "week" ? daysUntil(planWeek(today)[6], today) + 1 : 31;
      score += row.period === "week" ? 30 + Math.min(15, left * 4) + (left >= daysLeft ? 14 : 0) : 20;
      reasons.push(progress.label + "，还差 " + left + (row.unit === "days" ? " 天" : " 次"));
    } else if (row.date === today && /\d{1,2}[:：点时]|上午|下午|晚上|约好|开会/.test(row.text)) {
      score += 55;
      reasons.push("今天有固定时间");
    }
    if (category && !occupied.has(category)) {
      score += 6;
      reasons.push(`兼顾今天的${category}安排`);
    }
    if (!reasons.length) reasons.push(hasSchedule ? "可以穿插在今天的固定安排之间" : "今天计划内尚未完成");
    ranked.push({ ...row, reason: reasons.join(" · "), score });
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, Math.max(1, 3 - manual.size));
}
