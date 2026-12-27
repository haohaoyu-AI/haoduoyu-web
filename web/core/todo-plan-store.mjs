import { apiNetwork } from "./api.mjs";
import { state } from "./state.mjs";
import { todoOwner } from "./todos-state.mjs";
import { getOfflineRuntime } from "../offline/runtime.mjs";

export const canPlan = () => Boolean(state.me?.login && state.me?.recordingScope);
const scope = () => JSON.stringify([todoOwner(), canPlan(), state.me?.recordingScope]);
let view;
export function planView() {
  const owner = scope(), today = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
  const offlineScope = getOfflineRuntime()?.state.scope ?? null;
  // The first local scope often arrives after the authenticated network read started.
  if (!view || view.owner !== owner || view.today !== today || view.offlineScope !== null && view.offlineScope !== offlineScope) view = {
    owner, today, ready: false, items: [], habits: [], stars: [], origins: [], byId: new Map(), history: null,
    seq: 0, calendarSeq: 0, busy: false, collapsed: new Set(), expanded: new Set(), undo: null, error: ""
  };
  view.offlineScope = offlineScope;
  return view;
}
export const currentPlan = model => canPlan() && model === planView();
export const planUnverified = () => Boolean(state.me?.login && (!canPlan() || !planView().ready || planView().error));
export async function planRequest(path = "", body, model = planView()) {
  const check = () => {
    if (!currentPlan(model)) throw new DOMException("账号或日期已变化", "AbortError");
  };
  check();
  const headers = { "X-Todo-Owner": state.me.recordingScope };
  const result = await apiNetwork("/todos/plan" + path, body ? { method: "POST", body, headers } : { headers, silent: true });
  check();
  return result;
}
export async function readPlan(month = "") {
  const model = planView();
  if (!currentPlan(model)) return false;
  const key = month ? "calendarSeq" : "seq", seq = ++model[key];
  try {
    const data = await planRequest(month ? "?month=" + month : "", undefined, model);
    if (seq !== model[key]) return false;
    if (data.today !== model.today) throw new Error("请核对设备日期。");
    if (month) {
      if (data.month !== month) return false;
      model.history = { ...data, byId: new Map(data.items.map(row => [row.id, row])) };
    } else {
      Object.assign(model, data, { ready: true, error: "", byId: new Map([...data.items, ...data.origins].map(row => [row.id, row])) });
      if (model.undo && !data.stars.some(row => row.on && row.token === model.undo)) model.undo = null;
    }
    return true;
  } catch (error) {
    if (error.status === 429 && month) throw error;
    if (seq === model[key] && currentPlan(model) && error.name !== "AbortError" && !month)
      model.error = "暂时没能核对安排和习惯。原记录已保留，请联网后重试。";
    return false;
  }
}
export function withPlan(item) {
  const model = planView();
  const inHistory = state.todoPanel === "history" || item.date && item.date < model.today;
  const detail = (inHistory ? model.history?.byId.get(item.id) : null) || model.byId.get(item.id);
  return detail ? { ...detail, ...item } : item;
}
export const isPriority = id => Boolean(planView().stars.find(x => x.id === id)?.on);
export const liveHabits = () => planView().habits.filter(x => x.active && !x.deleted_at);
export function markCalendarChanged() {
  const model = planView();
  model.calendarSeq++;
  model.history = null;
}
export const scheduledRows = () => {
  const model = planView();
  return model.items.filter(x => !x.completed && !x.template_id && (x.date > model.today || x.scheduled));
};
// A queued legacy move creates another UUID. An empty or still loading origin
// marker does not prove that the original is unlinked.
export function mayCopyOffline(item) {
  const model = planView(), detail = withPlan(item);
  if (!canPlan() || planUnverified() || model.busy) return false;
  const known = model.byId.get(item.id) || model.history?.byId.get(item.id);
  if (known?.date !== item.date || known.version !== item.version) return false;
  if (item.id[14] === "5" || detail.scheduled || detail.original_date || detail.carried_forward || detail.due_date || isPriority(item.id)) return false;
  const origin = document.querySelector(`#todo-items [data-note-origin-for="${CSS.escape(item.id)}"]`);
  return origin?.dataset.noteOriginRoot === item.id && origin.dataset.noteUnlinked === "1";
}
