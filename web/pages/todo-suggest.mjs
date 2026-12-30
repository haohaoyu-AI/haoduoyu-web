import { $, e } from "../core/dom.mjs";
import { state } from "../core/state.mjs";
import { haptic, touchMode } from "../core/touch-feedback.mjs";
import { templateState } from "../core/todo-templates-state.mjs";
import { todoDay, todoTemplateAdded } from "../core/todos-state.mjs";
import { addDayTemplate, dropTodoDraft } from "./todos.mjs";

// 常用待办的搜索提示：点输入框才出现，盖在清单上面，不占地方。只用页面已经读到的常用和当天清单，自己不发任何读取。
const SUGGEST_ROW = 44;
const suggestView = { open: false, date: "", query: "", ids: [], ready: false, active: "", html: "",
  room: false, up: false, floor: 0, want: 0, at: 0, wide: 0, keyboard: false };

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
  Object.assign(suggestView, { open: false, ids: [], active: "", ready: false, room: false, want: 0 });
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
  if (!input.value) suggestView.query = ""; // 找到、加上以后字已经清掉了：接着列出全部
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
  steadySuggest(input);
  placeTodoSuggest();
}
/** 日历页的清单在输入框上面：加一条，输入框就被往下挤一行。跟着滚一行，手指底下还是原来那条。 */
function steadySuggest(input) {
  const at = input.form.getBoundingClientRect().top + window.scrollY, moved = at - suggestView.at;
  if (suggestView.room && moved) window.scrollBy({ top: moved, behavior: "instant" });
  suggestView.at = at;
}
/** 屏幕上真正看得见的底边：键盘和底部导航都不算。 */
function suggestFloor() {
  const viewport = window.visualViewport, nav = $(".mobile-nav")?.getBoundingClientRect();
  const floor = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
  return (nav?.height && nav.top > floor / 2 ? Math.min(floor, nav.top) : floor) - 8;
}
/** 上边能用到哪：屏幕顶上，或者还露着的顶栏底下。 */
function suggestCeiling() {
  const top = window.visualViewport?.offsetTop || 0;
  return Math.max(top, $(".mobile-bar")?.getBoundingClientRect().bottom || 0) + 8;
}
/** 放在下面还是上面。下面放得下（算上把页面往上推）就在下面；放不下、上面更宽就往上弹，底下的日期识别照样看得见。
 *  top、foot：输入框的上沿，和它连同日期识别的下沿；spare：页面还能往上推多少。 */
function suggestSide({ want, top, foot, ceiling, floor, spare }) {
  const below = floor - foot - 6, above = top - ceiling - 6;
  const lift = Math.max(0, Math.min(want - below, top - ceiling, spare));
  if (below + lift >= want || below + lift >= above) return { up: false, lift };
  // 往上弹时输入框（和日期识别）自己得露着，但不为它把上面的地方挤没了。
  return { up: true, lift: Math.max(0, Math.min(foot - floor, above - want, spare)) };
}
/** 页面还能往上推多少。列表自己会把页面撑长，先拿开再量，不然推上去又会弹回来。 */
function suggestSpare(box) {
  const page = document.scrollingElement, scrolled = box.scrollTop;
  box.style.display = "none";
  const spare = Math.max(0, page.scrollHeight - page.clientHeight - window.scrollY);
  box.style.display = "";
  box.scrollTop = scrolled;
  return spare;
}
function placeTodoSuggest() {
  const box = $("#todo-suggest"), input = suggestInput(), host = box?.offsetParent;
  if (!host || !input) return;
  const measure = () => ({ top: input.form.getBoundingClientRect().top, foot: ($("#todo-smart") || input.form).getBoundingClientRect().bottom,
    ceiling: suggestCeiling(), floor: suggestFloor() });
  // 手机先露四条半，露出的半条让人知道还能往下滑。
  const want = Math.min(box.scrollHeight + 2, SUGGEST_ROW * (touchMode() ? 4.5 : 7.5));
  const room = at => suggestView.up ? at.top - at.ceiling - 6 : at.floor - at.foot - 6;
  let at = measure();
  // 开着的时候不换边；变长了又放不下、或者这一边没地方了，才重新挑。
  if (!suggestView.room || want > suggestView.want && room(at) < want || room(at) < SUGGEST_ROW) {
    const side = suggestSide({ want, ...at, spare: suggestSpare(box) });
    Object.assign(suggestView, { room: true, up: side.up });
    if (side.lift > 1) { window.scrollBy({ top: side.lift, behavior: "instant" }); at = measure(); }
  }
  Object.assign(suggestView, { floor: at.floor, want, at: at.top + window.scrollY });
  box.style.maxHeight = Math.max(SUGGEST_ROW, Math.min(want, room(at))) + "px";
  const form = input.form.getBoundingClientRect(), edge = host.getBoundingClientRect();
  box.style.left = form.left - edge.left - host.clientLeft + "px";
  box.style.width = form.width + "px";
  box.style.top = (suggestView.up ? at.top - 6 - box.offsetHeight : at.foot + 6) - edge.top - host.clientTop + "px";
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
// 每种宽度各记一个没弹键盘时的高度：转成横屏本来就矮，不能当成弹了键盘。
const suggestTall = new Map();
function suggestScreen(fresh = false) {
  const width = window.innerWidth, height = window.visualViewport?.height || window.innerHeight;
  if (fresh) suggestTall.clear();
  // 键盘开着转屏：新方向的高度没见过，差不多就是原来的宽度。
  if (!suggestTall.has(width) && suggestView.keyboard) suggestTall.set(width, suggestView.wide);
  suggestTall.set(width, Math.max(height, suggestTall.get(width) || 0));
  Object.assign(suggestView, { wide: width, keyboard: suggestTall.get(width) - height > 120 });
  return suggestView.keyboard;
}
function markSuggestKeyboard() {
  const input = suggestInput();
  if (document.activeElement === input) input?.form.toggleAttribute("data-keyboard", suggestScreen() && touchMode());
}
function registerTodoSuggest() {
  document.addEventListener("focusin", event => {
    if (event.target.id === "todo-text") suggestScreen(true);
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
  let settled = 0;
  const moved = () => {
    markSuggestKeyboard();
    if (!suggestView.open) return;
    if (suggestFloor() < suggestView.floor - 80) suggestView.room = false;
    placeTodoSuggest();
    settled = Date.now() + 600;
  };
  window.addEventListener("resize", moved);
  window.visualViewport?.addEventListener("resize", moved);
  // 键盘刚弹出来，浏览器会自己把画面挪到输入框，跟着再量一次；平时人自己滑页面不管，免得跟手指抢。
  const followed = () => { if (suggestView.open && Date.now() < settled) placeTodoSuggest(); };
  window.addEventListener("scroll", followed);
  window.visualViewport?.addEventListener("scroll", followed);
}
export { closeTodoSuggest, paintTodoSuggest, pickTodoSuggest, registerTodoSuggest, suggestMatches, suggestScreen, suggestSide };
