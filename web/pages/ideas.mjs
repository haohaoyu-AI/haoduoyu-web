// 想法池: every 碎碎念 labelled 想法池 on one page. An idea becomes one or more 待办 here (转成待办);
// The signed-in owner confirms milestones. The legacy public view keeps its archived behavior.
import { state as site } from "../core/state.mjs";
import {taskLabel} from '../note-workspace-view.mjs';
import {noteScope,organizeSource,workspaceCall} from "../note-workspace-api.mjs";
import { notesTabs } from "./daily-notes.mjs";
import { api } from "../core/api.mjs";
import { e } from "../core/dom.mjs";
import { bjtDate } from "../core/format.mjs";
import { replacePageContent } from "../ui/entry.mjs";
import { closeModal, openModal } from "../ui/modal.mjs";
import { popover } from "../ui/popover.mjs";
import { toast } from "../ui/toast.mjs";
import { smartDayLabel } from "./todo-smart.mjs";
import { settleQueuedTodo } from "./todo-actions.mjs";

// Three tabs, like the other pages: what is still open (想法 and 已转待办), what landed, what was given up.
const FILTERS = [["open", "进行中"], ["landed", "已落地"], ["dropped", "不做了"]];
const inFilter = (item, filter) => filter === "open" ? !SINK[item.status] : item.status === filter;
const SINK = {landed: 1, dropped: 2, parked: 3};
const privateFilters=[FILTERS[0],['parked','暂放'],...FILTERS.slice(1)];
const view = { items: [], total: 0, truncated: false, filter: "open", open: new Set(), loaded: false, readOnly: false, error: "" };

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
// On the card the name reads plainly: no 「想法 ⑪：」 number and no leading ✅ / ⊘.
const shownTitle = text => ideaTitle(text).replace(/^[✅⊘\s]+/, "").replace(/^想法\s*[^：:]{0,4}[：:]\s*/, "") || ideaTitle(text);
function ideaBody(text) {
  const lines = String(text || "").split("\n"), index = titleIndex(lines);
  return lines.slice(index + 1).filter(line => !/^\s*(状态|优先级)[：:]/.test(line)).join("\n").trim();
}
// What 转成待办 offers by default: the name without a 「想法 ⑧：」 style prefix.
export function todoTextFor(text) {
  return ideaTitle(text).replace(/^想法\s*[^：:]{0,4}[：:]\s*/, "").slice(0, 500) || ideaTitle(text).slice(0, 500);
}
function todoLine(todo) {
  const when = todo.habit ? "习惯" : todo.kind === "future" ? "未来待办" : smartDayLabel(todo.date, bjtDate());
  return `<li class="idea-todo${todo.completed ? " done" : ""}${todo.deleted ? " gone" : ""}"><span class="idea-todo-mark" aria-hidden="true">${
    todo.deleted ? "×" : todo.completed ? "✓" : "○"}</span><span class="idea-todo-text">${e(todo.text)}</span><em>${
    todo.deleted ? "已删除" : e(when)}</em></li>`;
}
// On the card: 转成待办 when the idea is still open; everything else sits behind one small ⋯.
function cardActions(item, readOnly) {
  const id = e(item.id), busy = marking.has(item.id) ? " disabled" : "";
  if(item.token&&!readOnly){
    const step=item.status==='step';
    const advance=step?`<button type="button" data-action="idea-mark" data-id="${id}" data-to="active"${busy}>继续推进</button>
      <button type="button" data-action="idea-mark" data-id="${id}" data-to="parked"${busy}>先放一放</button>
      <button type="button" data-action="idea-mark" data-id="${id}" data-to="landed"${busy}>确认落地</button>`:'';
    return `<button type="button" class="btn text small" data-nw-source="${id}">看原文</button>${advance||(!SINK[item.status]?
      `<button class="btn small text idea-todo-btn" type="button" data-action="idea-todo" data-id="${id}">${item.todos.length?'补充待办':'转成待办'}</button>`:
      `<button type="button" class="btn small text" data-action="idea-mark" data-id="${id}" data-to="active"${busy}>${
        item.status==='parked'?'继续推进':'撤回'}</button>`)}
      <button class="btn small text idea-more" type="button" data-action="idea-more" data-id="${id}"${busy}
        aria-label="更多想法操作" aria-haspopup="menu">⋯</button>`;
  }
  const todo = !readOnly && !SINK[item.status] ?
    `<button class="btn small text idea-todo-btn" type="button" data-action="idea-todo" data-id="${id}">转成待办</button>` : "";
  return todo + `<button class="btn small text idea-more" type="button" data-action="idea-more" data-id="${id}"${busy} ` +
    `aria-label="更多：已落地、不做了、在碎碎念里看" aria-haspopup="menu">⋯</button>`;
}
// What the ⋯ menu offers: mark as landed / given up, put it back, or open the 碎碎念 it came from.
export function ideaMenu(item) {
  const id = e(item.id);
  const mark = (to, label) => `<button type="button" role="menuitem" data-action="idea-mark" data-id="${id}" data-to="${to}">${label}</button>`;
  if(item.token)return (SINK[item.status]?mark("active","继续推进"):"")+
    (item.status!=="parked"?mark("parked","先放一放"):"")+(item.status!=="landed"?mark("landed","确认落地"):"")+
    (item.status!=="dropped"?mark("dropped","不做了"):"")+
    `<button type="button" role="menuitem" data-nw-source="${id}">查看原文和关联</button>`;
  // Landed because every linked 待办 is done: that comes from the 待办, so there is nothing to put back here.
  const linked = item.status === "landed" && (item.has_todos || item.todos.some(todo => !todo.deleted));
  const marks = linked ? "" : SINK[item.status] ? mark("idea", "撤回") : mark("landed", "已落地") + mark("dropped", "不做了");
  const work = item.category === "work";
  return marks + `<a role="menuitem" href="/?page=notes&date=${e(item.date)}${work ? "&notes_category=work" : ""}" data-nav="notes" ` +
    `data-notes-date="${e(item.date)}" data-notes-category="${work ? "work" : "life"}">在碎碎念里看</a>`;
}
// The idea's own 「状态：」 note (e.g. 等 App 做好再说), when it says more than the tab already does.
function ownNote(item) {
  if (item.status !== "idea" || !item.label || ["想法", "想法池"].includes(item.label)) return "";
  const note = item.label.replace(/^想法池[（(](.+)[）)]$/, "$1");
  // 「想法池（愿景）」 on an idea already titled 愿景：… says nothing new.
  return shownTitle(item.text).startsWith(note) ? "" : `<span class="idea-note">${e(note)}</span>`;
}
function card(item, readOnly) {
  const body = ideaBody(item.text), open = view.open.has(item.id), long = body.length > 80 || body.split("\n").length > 2;
  const refs=(item.pieces||[]).filter(ref=>ref.source!==item.id||ref.text!==item.text);
  const sources=refs.length?`<details class="nw-related"><summary>相关原话 · ${refs.length}</summary>${refs.map(ref=>
    `<button type="button" data-nw-source="${e(ref.source)}" data-nw-point="${e(ref.id)}">
      <time>${e(day(ref.date))}</time> ${e(ref.changed?'原文有改动，点开核对':ref.text)}</button>`).join('')}</details>`:'';
  const progress=item.token?`<div class="nw-idea-state"><span>${e(item.label)}</span>${item.todos.length?
    `<button type="button" data-nw-source="${e(item.id)}" data-nw-mode="tasks">${taskLabel(item.todos)}</button>`:''}</div>`:"";
  // One date per card: when it was written, or for 已落地 the day it landed.
  const when = item.status === "landed"
    ? `<time datetime="${e(item.landed_at || "")}">${e(day(bjtDate(item.landed_at || Date.now())))}</time>`
    : `<time datetime="${e(item.created_at)}">${e(day(item.date))}</time>`;
  return `<article class="idea-card" data-status="${e(item.status)}" data-idea="${e(item.id)}">
<header class="idea-card-head"><h3 class="idea-title"><span class="idea-title-text">${e(shownTitle(item.text))}</span></h3>${when}</header>
${body ? `<p class="idea-body${long && !open ? " clamped" : ""}">${e(body)}</p>` : ""}
${sources}${progress}
${item.todos.length ? `<ul class="idea-todos" aria-label="关联的待办">${item.todos.map(todoLine).join("")}</ul>` : ""}
<footer class="idea-card-foot">${ownNote(item)}${long ? `<button class="btn small text idea-expand" type="button" data-action="idea-expand" data-id="${
  e(item.id)}">${open ? "收起" : "展开"}</button>` : ""}<span class="idea-card-actions">${cardActions(item, readOnly)}</span></footer>
</article>`;
}
export function renderIdeas(state = view) {
  if(state===view&&view.private&&view.scope!==noteScope())clearPrivateIdeas();
  return (site.diaryPage ? notesTabs('ideas') : '') + ideasContent(state);
}
function ideasContent(state) {
  const choices=state.private?privateFilters:FILTERS;
  if (!state.loaded && !state.error) return '<section class="ideas-page" aria-busy="true"><p class="muted hdy-wait">正在读取想法池…</p></section>';
  if (state.error) return `<section class="ideas-page"><p class="form-message" role="alert">${e(state.error)}</p>
<button class="btn" type="button" data-action="ideas-reload">重新读取</button></section>`;
  const counts = Object.fromEntries(choices.map(([id]) => [id, state.items.filter(item => inFilter(item, id)).length]));
  const filter = choices.some(([id]) => id === state.filter) ? state.filter : "open";
  // Newest first; landed ideas by the day they landed.
  const shown = state.items.filter(item => inFilter(item, filter));
  const tabs = choices.map(([id, label]) => `<button type="button" role="tab" aria-selected="${filter === id}" data-action="ideas-filter" data-filter="${
    id}">${label}<span>${counts[id]}</span></button>`).join("");
  const empty = state.items.length ? `<p class="ideas-empty">这里还没有。</p>` :
    `<p class="ideas-empty">还没有 · 在碎碎念 ⋯ → 💡 放进来</p>`;
  return `<section class="ideas-page">
<div class="nw-idea-head"><div class="ideas-filters" role="tablist" aria-label="按状态看">${tabs}</div>
${state.private?'<button class="btn small text" type="button" data-nw-shelf="diary">素材</button>':''}</div>
${state.truncated ? `<p class="muted">只显示最新的 ${state.items.length} 条（共 ${state.total} 条）。</p>` : ""}
<div class="ideas-list">${shown.length ? shown.map(item => card(item, state.readOnly)).join("") : empty}</div>
</section>`;
}
function paint() { if(site.page==='ideas')replacePageContent(renderIdeas()); }
let generation=0;
export function clearPrivateIdeas(){
  generation++;
  Object.assign(view,{items:[],loaded:false,total:0,truncated:false,error:'',private:false,filter:'open',open:new Set(),scope:''});
  marking.clear();
}
export async function loadIdeas(context) {
  const scope=noteScope();
  if((view.scope||'')!==scope)clearPrivateIdeas();
  view.scope=scope;
  const ticket=++generation;
  view.error = "";
  try {
    const data = scope?await workspaceCall({pool:'1'},null,{context,scope}):await api("/ideas", { context });
    if(ticket!==generation||scope!==noteScope())return renderIdeas();
    view.private=Boolean(scope);
    Object.assign(view, {items: data.items || [], total: data.total || 0, truncated: Boolean(data.truncated),
      readOnly: data.readOnly === true, loaded: true});
  } catch (error) {
    if (error?.name === "AbortError" || ticket!==generation || scope!==noteScope()) throw error;
    view.error = error?.message || "想法池没读出来，请稍后再试。";
  }
  return renderIdeas();
}
export function setIdeasFilter(filter) {
  if ((view.private?privateFilters:FILTERS).some(([id]) => id === filter)) { view.filter = filter; paint(); }
}
/** 从搜索结果点过来：换到这条所在的分类并展开，交回它的卡片；还没读到就是 null。 */
export function showIdea(id) {
  const item = view.items.find(row => row.id === id), filter = item && SINK[item.status] ? item.status : "open";
  if (!item) return null;
  if (view.filter !== filter || !view.open.has(id)) { view.filter = filter; view.open.add(id); paint(); }
  return document.querySelector(`[data-idea="${CSS.escape(id)}"]`);
}
export function openIdeaMenu(trigger) {
  const item = view.items.find(row => row.id === trigger.dataset.id);
  if (item && !trigger.disabled) popover(trigger, ideaMenu(item), {menu: true, label: "这条想法"});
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
  if(item?.token){
    if(marking.has(id)||view.scope!==noteScope()||!['active','parked','landed','dropped'].includes(to))return;
    const scope=view.scope;
    marking.add(id);paint();
    try{
      await workspaceCall(null,{id,version:item.version,request_id:crypto.randomUUID(),token:item.token,stage:to},{scope});
      await loadIdeas();
      if(noteScope()!==scope||site.page!=='ideas')return;
      if(to==='active')view.filter='open';
      toast(({active:'已回到进行中',parked:'已暂放，可随时继续',landed:'已确认落地',dropped:'已收起，可撤回'})[to]);
      if(to==='active'&&item.status==='step')organizeSource(id,{mode:'next',point:item.pieces?.find(p=>p.source===id)?.id});
    }catch(error){
      if(scope===noteScope())toast(error.message||'进度还没更新，请重试。',true);
    }finally{marking.delete(id);if(scope===noteScope())paint();}
    return;
  }
  if (!item || marking.has(id) || !["landed", "dropped", "idea"].includes(to)) return;
  marking.add(id); paint();
  try {
    // Read the note itself first so the save carries its current version (an edit elsewhere is never overwritten).
    const note = await api(`/note-entries/${encodeURIComponent(id)}`, {patient: true});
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
  if(item.token&&organizeSource(id,{mode:'todo',point:item.pieces?.find(p=>p.source===id)?.id}))return;
  const today = bjtDate(), tomorrow = bjtDate(Date.now() + 864e5);
  openModal("转成待办", `<form id="idea-todo-form" data-id="${e(id)}">
<p class="muted idea-todo-source">来自想法：${e(ideaTitle(item.text))}</p>
<label for="idea-todo-text">待办内容</label>
<input class="input" id="idea-todo-text" name="text" maxlength="500" required value="${e(todoTextFor(item.text))}" autocomplete="off">
<p class="muted idea-todo-ai hdy-wait" role="status">AI 正在帮你精简成一句话…</p>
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
  if (status) { status.textContent = note; status.hidden = !note; status.classList?.remove?.("hdy-wait"); }
}
// 转成待办 for a plain 碎碎念 (from its ⋯): the same form, with nothing to link afterwards.
export function openNoteTodo(text,id) {
  if(organizeSource(id,{mode:'todo'}))return;
  const today = bjtDate(), tomorrow = bjtDate(Date.now() + 864e5);
  openModal("转成待办", `<form id="idea-todo-form" data-id="" data-mode="note">
<p class="muted idea-todo-source">来自碎碎念：${e(ideaTitle(text).slice(0, 60))}</p>
<label for="idea-todo-text">待办内容</label>
<input class="input" id="idea-todo-text" name="text" maxlength="500" required value="${e(todoTextFor(text))}" autocomplete="off">
<p class="muted idea-todo-ai hdy-wait" role="status">AI 正在帮你精简成一句话…</p>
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
