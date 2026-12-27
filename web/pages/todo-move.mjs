import { canPlan, mayCopyOffline } from "../core/todo-plan-store.mjs";
import { reschedule } from "./todo-planner.mjs";
import { api } from "../core/api.mjs";
import { $, e } from "../core/dom.mjs";
import { bjtDate } from "../core/format.mjs";
import { isRequestAbort } from "../core/requests.mjs";
import { state } from "../core/state.mjs";
import { mergeTodo, todoDate, todoDay, todoOwner, todoSessionActive, validTodoDate } from "../core/todos-state.mjs";
import { closeModal, openModal } from "../ui/modal.mjs";
import { actionToast } from "../ui/toast.mjs";
import { rememberTodoTag, todoTagOf } from "../focus-controller.mjs";
import { rememberSavedNote, saveDailyTodoNote, settleQueuedTodo, todoActionContext, todoBusy } from "./todo-actions.mjs";
import { keepTodoWords, keptTodoWords, noTodoNetwork, todoNetworkLost, todoNoteDraft } from "./todo-kept-words.mjs";
import { addOtherDayTodo, countNote, keepOtherDayTodo, loadTodos, paintTodos } from "./todos.mjs";
import { addFutureTodo, futureTodoView, refreshFutureTodos } from "./unscheduled-todos.mjs";

// 「移到明天 / 选日期 / 放到未来待办」。按日期的待办没有自己的移动接口，和一句话改日期（todo-command.mjs）一样：
// 先在新的地方加上（备注、计次一起带过去），最后才把原来那条拿掉。中途哪一步没成，原来那条都还在。
// 已完成的、常用待办带出来的（每天各算各的）不给移。
const dayAfter = (date, days = 1) => new Date(Date.parse(date + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
function moveDayName(date) {
  const today = bjtDate(), day = `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日 ${WEEKDAY[new Date(date + "T00:00:00Z").getUTCDay()]}`;
  return date === today ? `今天（${day}）` : date === dayAfter(today) ? `明天（${day}）` : day;
}
export function canMoveTodo(item) {
  return Boolean(item && !item.deleted_at && !item.completed && !item.template_id);
}
export function todoMoveMenuItems(item, attributes) {
  if (!canMoveTodo(item)) return "";
  watchTodoMoves();
  const today = bjtDate(), tomorrow = dayAfter(today);
  const days = [[today, "移到今天"], [tomorrow, "移到明天"]].filter(([date]) => date !== item.date && (date !== today || item.date < today));
  return [...days, ["pick", "选日期…"], ["future", "放到未来待办"]]
    .map(([to, label]) => `<button type="button" data-todo-move="${to}" ${attributes}>${label}</button>`).join("\n") + "\n";
}
function openTodoMoveDate({ id, date, owner }) {
  const context = todoActionContext({ id, date, owner });
  if (!context || !canMoveTodo(context.item) || todoBusy(context.day, id)) return;
  const today = bjtDate(), next = date < today ? today : dayAfter(date);
  openModal("移到哪天", `<p class="muted">${e(context.item.text)}</p>
<label class="sr-only" for="todo-move-date">日期</label>
<input class="input" id="todo-move-date" type="date" min="${today}" value="${next}">
<p class="form-message" role="alert"></p>
<div class="form-actions"><button class="btn primary" type="button" data-todo-move="go" data-id="${e(id)}" data-date="${e(date)}"
data-owner="${e(owner)}">移过去</button></div>`);
}
function submitTodoMoveDate(target) {
  const to = $("#todo-move-date")?.value || "", message = $("#overlay .form-message");
  const problem = !validTodoDate(to) || to < bjtDate() ? "请选今天或以后的日期。" : to === target.dataset.date ? "它本来就在这一天。" : "";
  if (problem) { if (message) message.textContent = problem; return; }
  closeModal();
  return moveTodo({ ...target.dataset, to });
}
function watchTodoMoves() {
  if (watchTodoMoves.ready || typeof document === "undefined") return;
  watchTodoMoves.ready = true;
  document.addEventListener("click", event => {
    const target = event.target?.closest?.("[data-todo-move]");
    if (!target) return;
    const to = target.dataset.todoMove;
    if (to === "pick") openTodoMoveDate(target.dataset);
    else if (to === "go") void submitTodoMoveDate(target);
    else void moveTodo({ ...target.dataset, to });
  });
}
// 以前没做完的，网站每天会自动带一条到今天（src/todo-carry.mjs），那条的编号由原来的算出来。算法要和那边一样。
async function carriedCopyId(id) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("haoduoyu-todo-carry-v1:" + id)));
  bytes[6] = bytes[6] & 0x0f | 0x50; bytes[8] = bytes[8] & 0x3f | 0x80;
  const hex = [...bytes.slice(0, 16)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
// 已经带到今天的，再从以前那天移一次就成了两条。一天带一次，所以顺着日子一条条往下找。
async function carriedToToday(item, date) {
  const today = bjtDate(), days = Math.min(366, Math.round((Date.parse(today) - Date.parse(date)) / 86400000));
  if (days < 1 || !crypto.subtle) return false;
  const ids = new Set((await api(`/todos?date=${encodeURIComponent(today)}`)).items.filter(row => !row.deleted_at).map(row => row.id));
  for (let id = item.id, i = 0; i < days; i++) { id = await carriedCopyId(id); if (ids.has(id)) return true; }
  return false;
}
// 新的那一条：先建，再把备注写上（建的那一步可能还在本机队列里，countNote 会等它上网站）。
async function addMovedCopy(item, to) {
  const made = to === "future" ? await addFutureTodo({ text: item.text }) :
    await addOtherDayTodo({ id: crypto.randomUUID(), date: to, text: item.text });
  return { row: made, to };
}
async function noteMovedCopy(copy, note) {
  copy.noted = true;
  copy.row = await countNote(copy.row, note);
  await rememberSavedNote(copy.to === "future" ? "unscheduled_todo" : "todo", copy.row);
  if (copy.to !== "future") { keepOtherDayTodo(copy.row); return; }
  const view = futureTodoView();
  view.items = view.items.map(row => row.id === copy.row.id ? { ...row, ...copy.row } : row);
}
// 标签和「想法池」的关联认的是待办编号：换了编号，在后台给新的那条补上。补不上不影响移动。
async function carryTodoLinks(item, copy) {
  const id = copy.row.id, tag = todoTagOf(item.id);
  await settleQueuedTodo(copy.to === "future" ? "unscheduled_todo" : "todo", id);
  if (tag) {
    await api(`/todo-tags/${encodeURIComponent(id)}`, { method: "PUT", body: { tag } });
    rememberTodoTag(id, tag);
  }
  const ideas = (await api("/ideas"))?.items || [];
  for (const idea of ideas.filter(row => row.todos?.some(todo => todo.id === item.id)))
    await api(`/ideas/${encodeURIComponent(idea.id)}/todos`, { method: "POST", body: { todo_id: id } });
}
// 把新加的那条拿掉。备注写到一半断开的，不知道网站上到了第几版：先问一遍再删；问不到就先留着，别删错。
async function dropMovedCopy(copy, { reread = false } = {}) {
  const future = copy.to === "future", path = future ? "/unscheduled-todos" : `/todos?date=${encodeURIComponent(copy.to)}`;
  let row = (future ? futureTodoView().items : todoDay(copy.to).items).find(value => value.id === copy.row.id && value.version > copy.row.version) || copy.row;
  if (reread) row = (await api(path, { requireNetwork: true })).items.find(value => value.id === row.id) || row;
  const id = encodeURIComponent(row.id);
  if (future) await api(`/unscheduled-todos/${id}`, { method: "DELETE", body: { version: row.version } });
  else keepOtherDayTodo(await api(`/todos/${id}`, { method: "DELETE", body: { date: copy.to, version: row.version } }));
  if (future) refreshFutureTodos();
}
async function undoTodoMove({ day, item, removed, copy, owner }) {
  if (!todoSessionActive(owner)) return;
  if (!removed.restored) {
    const saved = await api(`/todos/${encodeURIComponent(item.id)}/restore`, { method: "POST", body: { date: day.date, version: removed.row.version } });
    removed.restored = true;
    if (!todoSessionActive(owner)) return;
    mergeTodo(day, saved);
    day.revision++;
    paintTodos();
  }
  await dropMovedCopy(copy);
  if (todoSessionActive(owner)) paintTodos();
}
function moveTodoFailure(error, left) {
  if (error?.code === "SCHEDULE_UNCONFIRMED") return error.message;
  if (error?.status === 409) return "待办状态已变化，请刷新核对日期。";
  if (left) return "没移成，原来那条还在；新的地方可能多了一条一样的，看一下再删。";
  return todoNetworkLost(error) ? "没有网络，没移成，原来那条还在。" : `没移成，原来那条还在。${error?.message || ""}`;
}
/** to：YYYY-MM-DD，或 future（未来待办）。 */
export async function moveTodo({ id, date, owner = todoOwner(), to }) {
  const context = todoActionContext({ id, date, owner });
  if (!context || !canMoveTodo(context.item) || todoBusy(context.day, id) || to !== "future" && (!validTodoDate(to) || to === date)) return false;
  const { day } = context, active = () => todoSessionActive(owner);
  const offlineMove = noTodoNetwork();
  const say = text => { if (active()) { day.error = text; paintTodos(); } };
  // 备注要直接写到网站上，断网时带着备注移，备注会落下：先不移。
  if (offlineMove && (context.item.note || todoNoteDraft(day, id))) { say("没有网络，带备注的这条要联网后才能移。"); return false; }
  if (offlineMove && (!mayCopyOffline(context.item) || todoTagOf(id))) {
    say("要保留原有记录和关联，请联网后再改期。原待办还在。"); return false;
  }
  if (state.me?.login && !canPlan()) { say("正在核对账号，请稍后再改期。"); return false; }
  // 刚点的 +1 还在路上：等它记好，不然带过去的是旧次数。
  if (day.countWrites?.has(id)) { say("次数还在保存，等一下再移。"); return false; }
  const ticket = { item: context.item, phase: "moving", timer: null };
  // 正写着的备注先存好，存不上就不移。
  const saved = saveDailyTodoNote(day, context.item, owner);
  if (saved !== true) {
    day.noteCompletions.add(id);
    const ok = await saved;
    day.noteCompletions.delete(id);
    if (!active()) return false;
    if (!ok) { say("备注还没存好，先没移。草稿已保留。"); return false; }
  }
  const item = day.items.find(row => row.id === id);
  if (!canMoveTodo(item) || day.updates.has(id) || day.removals.has(id)) { paintTodos(); return false; }
  day.removals.set(id, ticket);
  day.error = ""; day.notice = ""; day.revision++;
  paintTodos();
  let copy = null, removing = false;
  try {
    if (canPlan() && (!offlineMove || !noTodoNetwork())) {
      await reschedule(item, to === "future" ? null : to);
      return true;
    }
    if (await carriedToToday(item, date)) { day.error = "这条已经自动带到今天了，请在今天那条上改日子。"; return false; }
    if (!active()) return false;
    copy = await addMovedCopy(item, to);
    if (item.note) await noteMovedCopy(copy, item.note);
    removing = true;
    const removed = { row: await api(`/todos/${encodeURIComponent(id)}`, { method: "DELETE", body: { date, version: item.version } }), restored: false };
    if (!active()) return true;
    mergeTodo(day, removed.row);
    // 没存上的文字修改也跟过去；原来那份留着，撤销时还用得上。
    const words = keptTodoWords("text", id);
    if (words) keepTodoWords("text", copy.row.id, words);
    void carryTodoLinks(item, copy).catch(() => {});
    actionToast(to === "future" ? "已放到未来待办" : `已移到${moveDayName(to)}`, "撤销", () => undoTodoMove({ day, item, removed, copy, owner }));
    return true;
  } catch (error) {
    if (isRequestAbort(error) || error?.staleSession || !active()) return false;
    // 拿掉原来那条时断在半路，不知道拿没拿掉：新的那条先留着，宁可多一条，也不能两边都没了。
    let left = Boolean(copy) && removing && !(error?.status >= 400 && error.status < 500);
    if (copy && !left) try { await dropMovedCopy(copy, { reread: copy.noted }); } catch { left = true; }
    if (!active()) return false;
    day.error = left && removing ? "没弄清移成了没有。两边都看一下，多出来的那条再删。" : moveTodoFailure(error, left);
    if ([404, 409].includes(error?.status) && state.page === "todos" && day.date === todoDate()) {
      const text = day.error; day.removals.delete(id); await loadTodos(); day.error ||= text;
    }
    return false;
  } finally {
    if (active()) {
      if (day.removals.get(id) === ticket) day.removals.delete(id);
      day.revision++;
      paintTodos();
    }
  }
}
