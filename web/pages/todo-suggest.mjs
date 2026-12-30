import { $, e } from "../core/dom.mjs";
import { state } from "../core/state.mjs";
import { haptic, touchMode } from "../core/touch-feedback.mjs";
import { templateState } from "../core/todo-templates-state.mjs";
import { todoDay, todoTemplateAdded } from "../core/todos-state.mjs";
import { addDayTemplate, dropTodoDraft } from "./todos.mjs";

// 常用待办的搜索提示：点输入框才出现，盖在清单上面，不占地方。只用页面已经读到的常用和当天清单，自己不发任何读取。
const SUGGEST_ROW = 44;
const suggestView = { open: false, date: "", query: "", ids: [], ready: false, active: "", html: "", room: false, floor: 0, tall: 0 };

const suggestInput = () => $("#todo-text");
const suggestPlain = text => String(text || "").normalize("NFKC").toLowerCase().trim();
function suggestMatches(items, query) {
  const words = suggestPlain(query).split(/\s+/).filter(Boolean);
  return items.filter(item => { const text = suggestPlain(item.text); return words.every(word => text.includes(word)); });
}
/** "added" | "saving" | "failed" | "" for one 常用 item on the shown day. */
function suggestPhase(day, id) {
  if (todoTemplateAdded(day, id)) return "added";
  return day.templateAdds.get(id)?.phase || (day.submitting?.template_id === id ? "saving" : "");
}
/** 打开着的时候各条不换位置，连着点不会点到补上来的另一条；重新打开、改了字才把加过的排到最后。 */
function suggestRows(store, day) {
  const matched = new Map(suggestMatches(store.items, suggestView.query).map(item => [item.id, item]));
  if (suggestView.ready !== day.loaded) { suggestView.ready = day.loaded; suggestView.ids = []; }
  const kept = suggestView.ids.filter(id => matched.has(id)), known = new Set(kept);
  const fresh = [...matched.keys()].filter(id => !known.has(id)), done = id => todoTemplateAdded(day, id);
  suggestView.ids = [...kept, ...fresh.filter(id => !done(id)), ...fresh.filter(done)];
  return suggestView.ids.map(id => matched.get(id));
}
const SUGGEST_STATE = { added: "已加", saving: "正在加", failed: "没加上，点这里重试" };
function suggestRow(item, day) {
  const phase = suggestPhase(day, item.id), active = suggestView.active === item.id;
  const off = !day.loaded || phase === "added" || phase === "saving";
  return `<li id="todo-suggest-${e(item.id)}" class="todo-suggest-row${phase ? " is-" + phase : ""}${active ? " is-active" : ""}" role="option"
data-action="todo-suggest-pick" data-id="${e(item.id)}" aria-selected="${active}" aria-disabled="${off}">
<span class="todo-suggest-mark" aria-hidden="true">${phase === "added" ? "✓" : "＋"}</span>
<span class="todo-suggest-text">${e(item.text)}</span><span class="todo-suggest-state">${SUGGEST_STATE[phase] || ""}</span></li>`;
}
/** 连着点的时候前一条正好存完：只改变了的那几行，手指底下的行不能换掉，不然这一下就白点了。 */
function patchSuggest(box, html) {
  const next = document.createElement("template");
  next.innerHTML = html;
  const old = [...box.querySelectorAll("li")], rows = [...next.content.querySelectorAll("li")];
  if (!rows.length || old.length !== rows.length || rows.some((row, at) => row.id !== old[at].id)) {
    const top = box.scrollTop;
    box.replaceChildren(next.content);
    box.scrollTop = top;
    return;
  }
  rows.forEach((row, at) => {
    for (const { name, value } of row.attributes) if (old[at].getAttribute(name) !== value) old[at].setAttribute(name, value);
    [...row.children].forEach((cell, i) => { if (old[at].children[i].textContent !== cell.textContent) old[at].children[i].textContent = cell.textContent; });
  });
}
function suggestContent(store, day) {
  const rows = suggestRows(store, day);
  if (rows.length) return `<ul id="todo-suggest-list" role="listbox" aria-label="常用待办">${rows.map(item => suggestRow(item, day)).join("")}</ul>`;
  if (!store.items.length && store.error && !store.loading) return `<p class="todo-suggest-error">常用待办没读到。
<button class="btn text small" type="button" data-action="todo-reload">重新读取</button></p>`;
  return ""; // 没有常用、没有对得上的：不弹空框
}
function closeTodoSuggest() {
  const was = Boolean($("#todo-suggest")), input = suggestInput();
  Object.assign(suggestView, { open: false, ids: [], active: "", ready: false, room: false });
  $("#todo-suggest")?.remove();
  input?.setAttribute("aria-expanded", "false");
  input?.removeAttribute("aria-activedescendant");
  return was;
}
function openTodoSuggest(query) {
  Object.assign(suggestView, { room: suggestView.room && suggestView.open, open: true, date: todoDay().date, query, ids: [], active: "" });
  paintTodoSuggest();
}
function paintTodoSuggest() {
  if (!suggestView.open) return;
  const input = suggestInput(), day = todoDay();
  if (state.page !== "todos" || !input || document.activeElement !== input || suggestView.date !== day.date || !input.offsetParent) {
    closeTodoSuggest();
    return;
  }
  const html = suggestContent(templateState(), day);
  let box = $("#todo-suggest");
  if (!html) {
    box?.remove();
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    return;
  }
  if (!box) { box = document.createElement("div"); box.id = "todo-suggest"; box.className = "todo-suggest"; }
  // 日期识别那一条也在输入框下面：它在的时候排到它后面，两个都看得见。
  const smart = $("#todo-smart"), anchor = smart || input.form;
  if (anchor.nextElementSibling !== box) anchor.after(box);
  if (suggestView.html !== html || !box.firstChild) {
    patchSuggest(box, html);
    suggestView.html = html;
  }
  const listed = Boolean($("#todo-suggest-list")), active = suggestView.ids.includes(suggestView.active) ? suggestView.active : "";
  suggestView.active = active;
  input.setAttribute("aria-expanded", String(listed));
  if (active) input.setAttribute("aria-activedescendant", "todo-suggest-" + active);
  else input.removeAttribute("aria-activedescendant");
  placeTodoSuggest();
}
/** 屏幕上真正看得见的底边：键盘和底部导航都不算。 */
function suggestFloor() {
  const viewport = window.visualViewport, nav = $(".mobile-nav")?.getBoundingClientRect();
  const floor = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
  return (nav?.height && nav.top > floor / 2 ? Math.min(floor, nav.top) : floor) - 8;
}
function placeTodoSuggest() {
  const box = $("#todo-suggest"), input = suggestInput(), host = box?.offsetParent;
  if (!host || !input) return;
  const anchor = ($("#todo-smart") || input.form).getBoundingClientRect(), form = input.form.getBoundingClientRect();
  const edge = host.getBoundingClientRect();
  box.style.left = form.left - edge.left - host.clientLeft + "px";
  box.style.top = anchor.bottom - edge.top - host.clientTop + 6 + "px";
  box.style.width = form.width + "px";
  // 手机先露四条半，露出的半条让人知道还能往下滑。
  const want = Math.min(box.scrollHeight + 2, SUGGEST_ROW * (touchMode() ? 4.5 : 7.5));
  let space = suggestFloor() - anchor.bottom - 6;
  if (!suggestView.room) {
    suggestView.room = true;
    box.style.maxHeight = want + "px";
    // 键盘占了地方就把输入框往上推，最多推到屏幕顶上，输入框自己不能推没了。
    const lift = Math.min(want - space, form.top - (window.visualViewport?.offsetTop || 0) - 12);
    if (lift > 1) { window.scrollBy(0, lift); space = suggestFloor() - ($("#todo-smart") || input.form).getBoundingClientRect().bottom - 6; }
  }
  suggestView.floor = suggestFloor();
  box.style.maxHeight = Math.max(SUGGEST_ROW * 2, Math.min(want, space)) + "px";
}
/** 点一条，或者方向键选中后回车：加进当天，列表留着接着点。 */
async function pickTodoSuggest(id) {
  const day = todoDay(), item = templateState().items.find(row => row.id === id) || day.templateAdds.get(id)?.item, phase = suggestPhase(day, id);
  if (!item || !day.loaded || phase === "added" || phase === "saving") return;
  haptic();
  // 打的字这时只是用来找这一条的：加成了就清掉，没加成原样留着。
  const typed = $("#todo-suggest") ? day.draft : "", found = typed.trim() && suggestMatches([item], typed).length;
  if (await addDayTemplate(day, item) && found) dropTodoDraft(day, typed);
}
function moveTodoSuggest(step) {
  const day = todoDay(), ids = suggestView.ids, free = id => !["added", "saving"].includes(suggestPhase(day, id));
  let at = ids.indexOf(suggestView.active);
  if (at < 0 && step < 0) at = ids.length;
  do at += step; while (ids[at] && !free(ids[at]));
  suggestView.active = ids[at] || ""; // 越过头尾就回到输入框，回车又只加自己打的字
  paintTodoSuggest();
  const row = $("#todo-suggest .is-active"), box = $("#todo-suggest");
  if (!row) return;
  if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
  else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
}
function suggestKeydown(event) {
  // 输入法正在选字：回车、方向键、Esc 都是给输入法的。
  if (event.target.id !== "todo-text" || event.isComposing || event.keyCode === 229) return;
  const shown = Boolean($("#todo-suggest-list")), take = () => { event.preventDefault(); event.stopPropagation(); };
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (event.shiftKey || event.ctrlKey || event.metaKey) return;
    if (!shown && event.key === "ArrowDown") openTodoSuggest(event.target.value);
    if (!$("#todo-suggest-list")) return;
    take();
    moveTodoSuggest(event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "Enter" && shown && suggestView.active) {
    take();
    if (!event.repeat) void pickTodoSuggest(suggestView.active);
  } else if (event.key === "Escape" && $("#todo-suggest")) { take(); closeTodoSuggest(); }
}
function suggestTyped(event) {
  if (event.target.id !== "todo-text" || document.activeElement !== event.target) return;
  const query = event.target.value;
  // 拼音还没选成字时对不上任何一条，先留着刚才的列表，不闪。
  if (event.isComposing && suggestView.open && !suggestMatches(templateState().items, query).length) return;
  openTodoSuggest(query);
}
// 键盘会把页面压矮的浏览器（安卓）里，底部导航会浮在键盘上面，占掉列表的位置：打字这会儿让样式把它藏起来。
function markSuggestKeyboard() {
  const input = suggestInput(), height = window.visualViewport?.height || window.innerHeight;
  if (document.activeElement === input) input?.form.toggleAttribute("data-keyboard", touchMode() && suggestView.tall - height > 120);
}
function registerTodoSuggest() {
  document.addEventListener("focusin", event => {
    if (event.target.id === "todo-text") suggestView.tall = window.visualViewport?.height || window.innerHeight;
  });
  document.addEventListener("click", event => {
    if (event.target.id === "todo-text") openTodoSuggest(event.target.value);
    else if (suggestView.open && !event.target.closest?.("#todo-suggest")) closeTodoSuggest();
  });
  // 按在列表上时光标留在输入框里，手机键盘不会收下去。
  document.addEventListener("mousedown", event => { if (event.target.closest?.("#todo-suggest")) event.preventDefault(); });
  document.addEventListener("keydown", suggestKeydown, true);
  document.addEventListener("input", suggestTyped);
  document.addEventListener("compositionend", event => {
    if (event.target.id === "todo-text" && suggestView.query !== event.target.value) suggestTyped(event);
  });
  document.addEventListener("submit", event => { if (event.target.id === "todo-form") closeTodoSuggest(); }, true);
  // 切到别的应用再回来，光标还在输入框里，不算离开。
  document.addEventListener("focusout", event => {
    if (event.target.id !== "todo-text") return;
    event.target.form?.removeAttribute("data-keyboard");
    setTimeout(() => { if (document.activeElement !== suggestInput()) closeTodoSuggest(); }, 0);
  });
  // 键盘弹出来（看得见的地方一下少了一截）才重新腾位置；地址栏收放那一点高度只重算大小，不推页面。
  const moved = () => {
    markSuggestKeyboard();
    if (!suggestView.open) return;
    if (suggestFloor() < suggestView.floor - 80) suggestView.room = false;
    placeTodoSuggest();
  };
  window.addEventListener("resize", moved);
  window.visualViewport?.addEventListener("resize", moved);
}
export { closeTodoSuggest, paintTodoSuggest, pickTodoSuggest, registerTodoSuggest, suggestMatches };
