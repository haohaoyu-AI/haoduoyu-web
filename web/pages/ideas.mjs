// 想法池: every 碎碎念 labelled 想法池 on one page. An idea becomes one or more 待办 here (转成待办);
// once every linked 待办 is done it shows as 已落地. The ideas themselves stay ordinary 碎碎念.
import { api } from "../core/api.mjs";
import { e } from "../core/dom.mjs";
import { bjtDate } from "../core/format.mjs";
import { replacePageContent } from "../ui/entry.mjs";
import { closeModal, openModal } from "../ui/modal.mjs";
import { toast } from "../ui/toast.mjs";
import { smartDayLabel } from "./todo-smart.mjs";
import { settleQueuedTodo } from "./todo-actions.mjs";

const FILTERS = [["all", "全部"], ["idea", "想法"], ["todo", "已转待办"], ["landed", "已落地"], ["dropped", "不做了"]];
// In 全部: open ideas first, then 已落地, then 不做了 at the very end.
const SINK = {landed: 1, dropped: 2};
const MARKS = {landed: '<span class="idea-done-mark" aria-label="已落地">✅</span> ', dropped: '<span class="idea-drop-mark" aria-label="不做了">⊘</span> '};
const view = { items: [], total: 0, truncated: false, filter: "all", open: new Set(), loaded: false, readOnly: false, error: "" };

const day = value => value ? `${Number(value.slice(5, 7))}月${Number(value.slice(8, 10))}日` : "";
// The first line is the idea's name; a leading 「想法 ⑧：」 is kept as written.
// A first line such as 「✅ 已落地 11/19」 is a stamp, not the name; the status already says it.
const stamp = line => /^\s*✅/.test(line);
function titleIndex(lines) {
  const index = lines.findIndex(line => line.trim() && !stamp(line));
  return index >= 0 ? index : lines.findIndex(line => line.trim());
}
export function ideaTitle(text) {
  const lines = String(text || "").split("\n"), index = titleIndex(lines);
  return index >= 0 ? lines[index].trim() : "（空）";
}
function ideaBody(text) {
  const lines = String(text || "").split("\n"), index = titleIndex(lines);
  return lines.slice(index + 1).filter(line => !/^\s*(状态|优先级)[：:]/.test(line)).join("\n").trim();
}
// What 转成待办 offers by default: the name without a 「想法 ⑧：」 style prefix.
export function todoTextFor(text) {
  return ideaTitle(text).replace(/^想法\s*[^：:]{0,4}[：:]\s*/, "").slice(0, 500) || ideaTitle(text).slice(0, 500);
}
function todoLine(todo) {
  const when = todo.kind === "future" ? "未来待办" : smartDayLabel(todo.date, bjtDate());
  return `<li class="idea-todo${todo.completed ? " done" : ""}${todo.deleted ? " gone" : ""}"><span class="idea-todo-mark" aria-hidden="true">${
    todo.deleted ? "×" : todo.completed ? "✓" : "○"}</span><span class="idea-todo-text">${e(todo.text)}</span><em>${
    todo.deleted ? "已删除" : e(when)}</em></li>`;
}
// One tap marks an idea as done or given up, or puts it back; it rewrites the idea's own 「状态：」 line.
function statusButtons(item, readOnly) {
  const id = e(item.id), busy = marking.has(item.id) ? " disabled" : "";
  const button = (to, label, cls = "text") =>
    `<button class="btn small ${cls}" type="button" data-action="idea-mark" data-id="${id}" data-to="${to}"${busy}>${label}</button>`;
  // Landed because every linked 待办 is done: that comes from the 待办, so there is nothing to put back here.
  if (item.status === "landed" && (item.has_todos || item.todos.some(todo => !todo.deleted))) return "";
  if (SINK[item.status]) return button("idea", "撤回");
  return button("dropped", "不做了") + button("landed", "✅ 已落地") + (readOnly ? "" :
    `<button class="btn small primary" type="button" data-action="idea-todo" data-id="${id}">转成待办</button>`);
}
function card(item, readOnly) {
  const body = ideaBody(item.text), open = view.open.has(item.id), long = body.length > 120 || body.split("\n").length > 3;
  const stars = item.priority ? `<span class="idea-stars" aria-label="优先级 ${item.priority} 星">${"⭐".repeat(Math.min(item.priority, 5))}</span>` : "";
  // One date per card: when it was written, or for 已落地 only the day it landed (the pill already says 已落地).
  const when = item.status === "landed"
    ? `<time class="idea-landed-at" datetime="${e(item.landed_at || "")}">${e(day(bjtDate(item.landed_at || Date.now())))}</time>`
    : `<time datetime="${e(item.created_at)}">${e(day(item.date))}</time>`;
  return `<article class="idea-card" data-status="${e(item.status)}" data-idea="${e(item.id)}">
<header class="idea-card-head"><span class="idea-status idea-status-${e(item.status)}">${e(item.label)}</span>${stars}
${when}</header>
<h3 class="idea-title">${MARKS[item.status] || ""}<span class="idea-title-text">${e(ideaTitle(item.text))}</span></h3>
${body ? `<p class="idea-body${long && !open ? " clamped" : ""}">${e(body)}</p>${long ? `<button class="btn text small" type="button" ` +
  `data-action="idea-expand" data-id="${e(item.id)}">${open ? "收起" : "展开"}</button>` : ""}` : ""}
${item.todos.length ? `<ul class="idea-todos" aria-label="关联的待办">${item.todos.map(todoLine).join("")}</ul>` : ""}
${`<footer class="idea-card-foot"><a class="btn text small" href="/?page=notes&date=${e(item.date)}` +
  `${item.category === "work" ? "&notes_category=work" : ""}" data-nav="notes" data-notes-date="${e(item.date)}" ` +
  `data-notes-category="${item.category === "work" ? "work" : "life"}">在碎碎念里看</a>
${statusButtons(item, readOnly)}</footer>`}
</article>`;
}
export function renderIdeas(state = view) {
  if (!state.loaded && !state.error) return '<section class="ideas-page" aria-busy="true"><p class="muted">正在读取想法池…</p></section>';
  if (state.error) return `<section class="ideas-page"><p class="form-message" role="alert">${e(state.error)}</p>
<button class="btn" type="button" data-action="ideas-reload">重新读取</button></section>`;
  const counts = Object.fromEntries(FILTERS.map(([id]) => [id, id === "all" ? state.items.length : state.items.filter(item => item.status === id).length]));
  const shown = state.items.filter(item => state.filter === "all" || item.status === state.filter)
    .map((item, index) => [item, index]).sort(([a, i], [b, j]) => (SINK[a.status] || 0) - (SINK[b.status] || 0) || i - j).map(([item]) => item);
  const tabs = FILTERS.map(([id, label]) => `<button type="button" role="tab" aria-selected="${state.filter === id}" data-action="ideas-filter" data-filter="${
    id}">${label}<span>${counts[id]}</span></button>`).join("");
  const empty = state.items.length ? `<p class="ideas-empty">这一栏还没有想法。</p>` :
    `<div class="ideas-empty"><p>想法池还是空的。</p><p class="muted">在碎碎念里点一条下面的「放进想法池」，它就会出现在这里。</p></div>`;
  return `<section class="ideas-page">
<p class="ideas-intro">${state.readOnly ? "碎碎念里贴了「想法池」标签的都在这里。做完了点「✅ 已落地」，不想做了点「不做了」。" : "碎碎念里贴了「想法池」标签的都在这里。想好了就「转成待办」，待办都做完，想法就算落地了。"}</p>
<div class="ideas-filters" role="tablist" aria-label="按状态看">${tabs}</div>
${state.truncated ? `<p class="muted">只显示最新的 ${state.items.length} 条（共 ${state.total} 条）。</p>` : ""}
<div class="ideas-list">${shown.length ? shown.map(item => card(item, state.readOnly)).join("") : empty}</div>
</section>`;
}
function paint() { replacePageContent(renderIdeas()); }
export async function loadIdeas(context) {
  view.error = "";
  try {
    const data = await api("/ideas", { context });
    Object.assign(view, {items: data.items || [], total: data.total || 0, truncated: Boolean(data.truncated),
      readOnly: data.readOnly === true, loaded: true});
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    view.error = error?.message || "想法池没读出来，请稍后再试。";
  }
  return renderIdeas();
}
export function setIdeasFilter(filter) {
  if (FILTERS.some(([id]) => id === filter)) { view.filter = filter; paint(); }
}
export function toggleIdea(id) {
  if (view.open.has(id)) view.open.delete(id); else view.open.add(id);
  paint();
}
const marking = new Set();
const STATUS_LINE = /^\s*状态[：:].*$/m;
/** The idea's text with its 「状态：」 line set for `to` (landed / dropped / idea); a leading ✅ stamp line goes on 撤回. */
export function markedIdeaText(text, to, today) {
  const when = `${Number(today.slice(5, 7))}/${Number(today.slice(8, 10))}`;
  const line = to === "landed" ? `状态：✅ 已落地（${when}）` : to === "dropped" ? `状态：不做了（${when}）` : "状态：想法池";
  let value = String(text || "");
  if (to === "idea") value = value.replace(/^\s*✅[^\n]*\n/, "");
  if (STATUS_LINE.test(value)) return value.replace(STATUS_LINE, line);
  const lines = value.split("\n"), stars = lines.findIndex(row => /^\s*优先级[：:]/.test(row));
  if (stars >= 0) { lines.splice(stars, 0, line); return lines.join("\n"); }
  return value.replace(/\s*$/, "") + "\n" + line;
}
export async function markIdea(id, to) {
  const item = view.items.find(row => row.id === id);
  if (!item || marking.has(id) || !["landed", "dropped", "idea"].includes(to)) return;
  marking.add(id); paint();
  try {
    // Read the note itself first so the save carries its current version (an edit elsewhere is never overwritten).
    const note = await api(`/note-entries/${encodeURIComponent(id)}`);
    const text = markedIdeaText(note.text, to, bjtDate());
    if (text !== note.text) await api(`/note-entries/${encodeURIComponent(id)}`, { method: "PUT",
      body: { category: note.category, date: note.date, text, version: note.version, save_id: crypto.randomUUID() } });
    // The saved text decides the status exactly as the server does; the list itself may still be a cached read.
    Object.assign(item, {text, status: to, label: {landed: "已落地", dropped: "不做了", idea: "想法池"}[to],
      landed_at: to === "landed" ? new Date().toISOString() : null});
    toast(to === "landed" ? "已标记为已落地 ✅" : to === "dropped" ? "已标记为不做了，点「撤回」可恢复" : "已撤回，回到想法");
  } catch (error) {
    toast(error?.status === 409 ? "这条想法刚在别处改过，请刷新后再点一次。" : error?.message || "没改成，请稍后再试。", true);
  } finally { marking.delete(id); paint(); }
}
export async function reloadIdeas() { view.loaded = false; paint(); await loadIdeas(); paint(); }

export function openIdeaTodo(id) {
  const item = view.items.find(row => row.id === id);
  if (!item) return;
  const today = bjtDate(), tomorrow = bjtDate(Date.now() + 864e5);
  openModal("转成待办", `<form id="idea-todo-form" data-id="${e(id)}">
<p class="muted idea-todo-source">来自想法：${e(ideaTitle(item.text))}</p>
<label for="idea-todo-text">待办内容</label>
<input class="input" id="idea-todo-text" name="text" maxlength="500" required value="${e(todoTextFor(item.text))}" autocomplete="off">
<p class="muted idea-todo-ai" role="status">AI 正在帮你精简成一句话…</p>
<fieldset class="idea-todo-when"><legend>什么时候做</legend>
<label><input type="radio" name="when" value="future" checked> 未来待办（先不定日子）</label>
<label><input type="radio" name="when" value="${today}"> 今天</label>
<label><input type="radio" name="when" value="${tomorrow}"> 明天</label>
<label><input type="radio" name="when" value="pick"> 选日子 <input class="input" type="date" name="date" min="${today}" aria-label="选日子"></label>
</fieldset>
<p class="muted">待办做完后，这条想法会自动显示「已落地」。原来的碎碎念不会被改动。</p>
<p class="form-message" role="alert"></p>
<div class="form-actions"><button class="btn primary" type="submit">转成待办</button></div></form>`);
  void condense(id, item.text);
}
// 转成待办 starts from the idea's first line, then from AI's one-line version unless the person has started typing.
async function condense(id, text) {
  const form = () => document.querySelector(`#idea-todo-form[data-id="${CSS.escape(id)}"]`);
  const start = form()?.querySelector("#idea-todo-text")?.value;
  let note = "";
  try {
    const data = await api("/ideas/todo-text", { method: "POST", body: { text } });
    if (data?.needs_model && data.todo) {
      const input = form()?.querySelector("#idea-todo-text");
      if (input && input.value === start) { input.value = data.todo; note = "AI 精简过了，可以直接改。"; }
      else note = "";
    }
  } catch { note = ""; }
  const status = form()?.querySelector(".idea-todo-ai");
  if (status) { status.textContent = note; status.hidden = !note; }
}
// 转成待办 for a plain 碎碎念 (from its ⋯): the same form, with nothing to link afterwards.
export function openNoteTodo(text) {
  const today = bjtDate(), tomorrow = bjtDate(Date.now() + 864e5);
  openModal("转成待办", `<form id="idea-todo-form" data-id="" data-mode="note">
<p class="muted idea-todo-source">来自碎碎念：${e(ideaTitle(text).slice(0, 60))}</p>
<label for="idea-todo-text">待办内容</label>
<input class="input" id="idea-todo-text" name="text" maxlength="500" required value="${e(todoTextFor(text))}" autocomplete="off">
<p class="muted idea-todo-ai" role="status">AI 正在帮你精简成一句话…</p>
<fieldset class="idea-todo-when"><legend>什么时候做</legend>
<label><input type="radio" name="when" value="${today}" checked> 今天</label>
<label><input type="radio" name="when" value="${tomorrow}"> 明天</label>
<label><input type="radio" name="when" value="future"> 未来待办（先不定日子）</label>
<label><input type="radio" name="when" value="pick"> 选日子 <input class="input" type="date" name="date" min="${today}" aria-label="选日子"></label>
</fieldset>
<p class="form-message" role="alert"></p>
<div class="form-actions"><button class="btn primary" type="submit">转成待办</button></div></form>`);
  void condense("", text);
}
export async function submitIdeaTodo({ form, data }) {
  const id = form.dataset.id, message = form.querySelector(".form-message"), button = form.querySelector("button[type=submit]");
  const text = String(data.text ?? "").replace(/\r?\n/g, " ").trim();
  const date = data.when === "pick" ? data.date : data.when;
  if (!text || text.length > 500) { message.textContent = "待办内容需要 1 至 500 个字"; return; }
  if (date !== "future" && !/^\d{4}-\d{2}-\d{2}$/.test(date || "")) { message.textContent = "请选一个日子"; return; }
  if (button.disabled) return;
  button.disabled = true; message.textContent = "";
  let todo = null;
  try {
    todo = date === "future"
      ? await api("/unscheduled-todos", { method: "POST", body: { id: crypto.randomUUID(), text } })
      : await api("/todos", { method: "POST", body: { id: crypto.randomUUID(), date, text } });
    if (form.dataset.mode === "note") {
      closeModal();
      toast(date === "future" ? "已转成未来待办" : `已加到${smartDayLabel(date, bjtDate())}的待办`);
      return;
    }
    // A new 待办 may first wait in the offline queue; link it once the server has it.
    await settleQueuedTodo(date === "future" ? "unscheduled_todo" : "todo", todo.id);
    let linked = null;
    for (let attempt = 0; !linked; attempt++) {
      try { linked = await api(`/ideas/${encodeURIComponent(id)}/todos`, { method: "POST", body: { todo_id: todo.id } }); }
      catch (error) { if (error?.status !== 404 || attempt >= 5) throw error; await new Promise(done => setTimeout(done, 800)); }
    }
    const index = view.items.findIndex(row => row.id === id);
    if (index >= 0) view.items[index] = linked;
    closeModal(); paint();
    toast(date === "future" ? "已转成未来待办" : `已加到${smartDayLabel(date, bjtDate())}的待办`);
  } catch (error) {
    // A 待办 that was made but not linked stays a 待办; say so rather than make it twice.
    message.textContent = todo ? "待办已经建好了，但没能和这条想法连上。请稍后在想法池里刷新看看。" : error?.message || "没转成，请稍后再试。";
  } finally { button.disabled = false; }
}
