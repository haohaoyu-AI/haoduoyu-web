import { api } from "../core/api.mjs";
import { bjtDate } from "../core/format.mjs";
import { addFutureTodo } from "./unscheduled-todos.mjs";
import { smartDayLabel } from "./todo-smart.mjs";

const IDEA_LABEL = "想法池";

// "AI 读碎碎念": after a 碎碎念 is sent it is read once; under it the page may offer a to-do it states or implies
// ("要不要约小黑见个面？") and suggested labels. Nothing is added or labelled until the person taps it.
const readings = new Map();
let workflow=null;
export function registerNoteWorkflow(handler){workflow=handler;}
export function adviceForNote(note){
  const r=readings.get(note.id);
  if(!r?.key||r.owner!==workflow?.scope()||r.original!==note.text.trim())return null;
  return {todos:r.todo?[r.todo]:r.todos,labels:r.labels,idea:r.idea,uses:r.uses||[],next:r.next};
}
export function clearNoteWorkflow(){
  for(const [id,r] of readings)if(r.key){clearTimeout(r.leaving);readings.delete(id);}
}
export function quietNoteAdvice(id){
  const r=readings.get(id);
  if(r?.key){clearTimeout(r.leaving);r.status='quiet';repaint();}
}
const painters = new Set();
let paintNotes = () => {};
const repaint = () => { paintNotes(); for (const paint of painters) paint(); };
export function setNoteSuggestRepaint(callback) { paintNotes = callback; }
export function onNoteSuggestRepaint(callback) { painters.add(callback); }

// 没开、没配钥匙、登录没了、内容不收的：重试也没用，不出声。
const SILENT = new Set(["OPENAI_REVIEW_NOT_CONFIGURED", "OPENAI_REVIEW_INVALID_KEY_FORMAT", "GEMINI_NOT_CONFIGURED",
  "GEMINI_INVALID_KEY_FORMAT", "SPEECH_NOT_CONFIGURED", "KEY_STORAGE_UNAVAILABLE"]);
const LIMIT_TEXT = "今天的 AI 次数用完了，明天再帮你看。次数可以在设置里调。", LIMIT_DAY = "hdy-ai-limit-day";
let limitDay = "";
function firstLimitToday() {
  const today = bjtDate();
  let told = limitDay;
  try { told ||= localStorage.getItem(LIMIT_DAY); localStorage.setItem(LIMIT_DAY, today); } catch { /* 存不了就只记在内存里 */ }
  limitDay = today;
  return told !== today;
}
/** "" 不出声；"limit" 今天的次数用完；"retry" 过一会儿可能就好。 */
function failureKind(error) {
  if (error?.code?.startsWith("AI_AUTO_")) return "paused";
  // 上限设成 0 等于主人关掉了，不算用完。
  if (error?.code === "REVIEW_AI_LIMIT") return /（0 次）/.test(error.message) ? "" : "limit";
  if (error?.name === "AbortError" || SILENT.has(error?.code) || [400, 401, 403, 404, 410, 413].includes(error?.status)) return "";
  return "retry";
}
const FUTURE = { this_week: "本周", next_week: "下周", this_month: "本月", next_month: "下个月", every_week: "每周", every_month: "每月" };
function whenLabel(todo, today = bjtDate()) {
  if (todo.when === "day" && todo.date) return smartDayLabel(todo.date, today);
  if (todo.when === "deadline" && todo.due_date) return `${Number(todo.due_date.slice(5, 7))}/${Number(todo.due_date.slice(8))} 之前`;
  return FUTURE[todo.when] || "今天";
}

// 看完没点的，过一会儿自己收起来，不一直挂在碎碎念下面（2026-12-23 主人）。要连着 15 秒都看得见、又没人碰才收：卡片在屏幕外、
// 被底栏挡住、切到别的页、页面在后台、鼠标停在上面、键盘焦点在里面，或刚碰过一下，都从头计时。
// 收起只留一条看不见的记号，同一版碎碎念不会再问一遍 AI。录音里「找出待办」是主人自己点的，不收。
export const SUGGEST_STAY_MS = 15000;
const SUGGEST_TICK_MS = 1000;
function suggestIdle(id) {
  if (document.hidden) return false;
  const boxes = [...document.querySelectorAll?.(".note-suggest") || []].filter(box => box.dataset.suggestFor === String(id));
  // 正中间那一点上真的是这张卡片：滚出屏幕、被手机底栏或弹出的面板挡住都不算看得见。
  const seen = boxes.some(box => {
    const { left, top, width, height } = box.getBoundingClientRect();
    return height > 0 && box.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });
  // 手机没有鼠标，点过以后 :hover 会一直留着，不能当成停在上面。
  const pointer = globalThis.matchMedia?.("(hover: hover)").matches;
  return seen && !boxes.some(box => pointer && box.matches(":hover") || box.querySelector(":focus-visible"));
}
const stayLonger = id => { const reading = readings.get(id); if (reading) reading.left = SUGGEST_STAY_MS; };
function leaveLater(id, reading) {
  clearTimeout(reading.leaving);
  Object.assign(reading, { left: SUGGEST_STAY_MS, ticked: Date.now() });
  const wait = () => { reading.leaving = setTimeout(tick, SUGGEST_TICK_MS); reading.leaving?.unref?.(); };
  const tick = () => {
    if (readings.get(id) !== reading || reading.status === "quiet") return;
    const now = Date.now(), slept = now - reading.ticked > SUGGEST_TICK_MS * 5; // 手机切走时计时器是停着的
    reading.ticked = now;
    const idle = !slept && reading.status !== "reading" && !reading.busy && suggestIdle(id);
    reading.left = idle ? reading.left - SUGGEST_TICK_MS : SUGGEST_STAY_MS;
    if (reading.left > 0) { wait(); return; }
    reading.status = "quiet"; repaint();
  };
  wait();
}

/** Reads a just-sent 碎碎念 once per saved version. labels are the ones that exist; the note's own are left out. */
export async function suggestForNote(item, labels) {
  const text = String(item?.serverText ?? item?.draft ?? "").trim(), key = `${item?.id}:${item?.version}`;
  // Very short notes are skipped; labels do not determine whether a note is eligible for reading.
  if (!item?.id || [...text].length < 4 || readings.get(item.id)?.key === key) return;
  await readNote(item, key, { text, labels, current: item.labels || [] }, 0);
}
async function readNote(item, key, body, tries) {
  const reading = { key, owner:workflow?.scope(), original:body.text,
    status: "reading", todo: null, todos: [], picked: [], labels: [], idea: "", done: {}, error: "" };
  if(readings.size>=100&&!readings.has(item.id)){
    for(const [id,r] of readings)if(r.key&&r.status==='quiet'){readings.delete(id);break;}
  }
  readings.set(item.id, reading); repaint();
  try {
    const data = await api("/note-suggest", { method: "POST", body });
    if (readings.get(item.id) !== reading) return;
    // A long paragraph can name several to-dos (todos); older replies carry only todo.
    const todos = Array.isArray(data.todos) ? data.todos.filter(todo => todo?.text) : data.todo ? [data.todo] : [];
    // idea (2026-12-06): a passing 点子 can go into 想法池; offered only when the note is not already there.
    const idea = typeof data.idea === "string" && !(item.labels || []).includes(IDEA_LABEL) ? data.idea.trim() : "";
    if(reading.owner!==workflow?.scope()){readings.delete(item.id);repaint();return;}
    reading.next=data.next;
    reading.uses=Array.isArray(data.uses)?data.uses:[];
    // 只允许给已有标签提供快捷操作，新标签仍由本人手动创建。
    const known = new Set(body.labels || []);
    const suggested = (Array.isArray(data.labels) ? data.labels : []).filter(label => known.has(label));
    if (!data.needs_model || !todos.length && !suggested.length && !idea) { readings.delete(item.id); repaint(); return; }
    Object.assign(reading, { status: "ready", todo: todos.length === 1 ? todos[0] : null, todos: todos.length > 1 ? todos : [],
      picked: todos.map(() => true), labels: suggested, idea });
  } catch (error) {
    if (readings.get(item.id) !== reading) return;
    const kind = failureKind(error);
    if (kind === "paused") Object.assign(reading, { status: "failed", message: error.message });
    else if (kind === "retry") Object.assign(reading, { status: "failed", message: tries ? error?.message || "" : "",
      retry: () => readNote(item, key, body, tries + 1) });
    // 留一条看不见的记号：同一版碎碎念不会自己再去问一遍。
    else if (kind === "limit") Object.assign(reading, firstLimitToday() ? { status: "limit", message: LIMIT_TEXT } : { status: "quiet" });
    else readings.delete(item.id);
  }
  repaint();
  if (readings.get(item.id) === reading) leaveLater(item.id, reading);
}

// 录音文字里「找出待办」：同一个接口、同一套勾选，点一下只问一次；选中了文字就只看选中的。
export const TODO_READ_MAX = 4000;
export function todoReadingText(transcript, selected = "") {
  const clean = value => String(value || "").replace(/\[\d{1,3}:\d{2}(?::\d{2})?\]/g, " ").replace(/[^\S\n]+/g, " ").trim();
  const picked = clean(selected), whole = picked || clean(transcript);
  let text = whole.slice(0, TODO_READ_MAX);
  if (/[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1); // 别把一个表情切成两半
  const cut = whole.length > TODO_READ_MAX;
  return { text, cut, scope: `${picked ? "只看了选中的文字" : cut ? "" : "看了全文"}${cut
    ? `${picked ? "里的" : "只看了"}前 ${TODO_READ_MAX} 字${picked ? "" : "，要看别处就先选中那段再点"}` : ""}` };
}
let enabled = null, enabledAt = 0, asking = null;
/** 这项功能开着、也有钥匙可用吗？问网站，五分钟内记住；不会去问 AI。没问到时返回 false，问到了会重画。 */
export function noteReadingEnabled() {
  if (!asking && Date.now() - enabledAt > 300000) {
    asking = api("/note-suggest", { suppressAuthRedirect: true }).then(data => { enabled = data?.enabled === true; enabledAt = Date.now(); },
      () => { enabledAt = Date.now() - 270000; }).then(() => { asking = null; repaint(); }); // 没问到，半分钟后再问
  }
  return enabled === true;
}
export async function findTodosIn(id, { text, scope }) {
  if (readings.get(id)?.status === "reading" || readings.get(id)?.busy) return;
  const reading = { status: "reading", scope, todo: null, todos: [], picked: [], labels: [], idea: "", done: {}, error: "" };
  readings.set(id, reading); repaint();
  try {
    const data = await api("/note-suggest", { method: "POST", body: { text, labels: [] } });
    if (readings.get(id) !== reading) return;
    if (data.off) { enabled = false; enabledAt = Date.now(); readings.delete(id); repaint(); return; } // 刚在设置里关掉了
    const todos = Array.isArray(data.todos) ? data.todos.filter(todo => todo?.text) : data.todo ? [data.todo] : [];
    Object.assign(reading, { status: todos.length ? "ready" : "empty", todo: todos.length === 1 ? todos[0] : null,
      todos: todos.length > 1 ? todos : [], picked: todos.map(() => true) });
  } catch (error) {
    if (readings.get(id) !== reading) return;
    const kind = failureKind(error);
    Object.assign(reading, kind === "limit" ? { status: "limit", message: LIMIT_TEXT }
      : { status: "failed", message: error?.message || "", ...(kind === "retry" ? { retry: () => findTodosIn(id, { text, scope }) } : {}) });
  }
  repaint();
}

function headline(reading) {
  if (reading.status === "reading") return "AI 正在看这条…";
  if (reading.status === "failed") return `没识别成${reading.message ? "：" + reading.message : ""}${reading.retry ? " · " : ""}`;
  if (reading.status === "limit") return reading.message;
  return [reading.status === "empty" ? "没找到要做的事" : "AI 看了这条", reading.scope].filter(Boolean).join(" · ");
}
/** Under a saved 碎碎念: the reading, while there is something left to offer. */
export function paintNoteSuggestion(node, item) {
  const reading = readings.get(item.id);
  let box = node.querySelector(":scope > .note-suggest");
  if (!reading || reading.status === "quiet" || item.deleted || reading.key&&(
      reading.owner!==workflow?.scope()||item.serverText!==undefined&&String(item.serverText).trim()!==reading.original)) { box?.remove(); return; }
  if (!box) { box = document.createElement("div"); box.className = "note-suggest"; box.setAttribute("role", "status"); node.append(box);
    box.addEventListener("pointerdown", () => stayLonger(box.dataset.suggestFor)); }
  box.dataset.suggestFor = item.id;
  const inPool = (item.labels || []).includes(IDEA_LABEL);
  const key = JSON.stringify([reading.status, reading.done, reading.error, reading.busy, reading.picked, inPool, reading.message, reading.scope]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const make = (tag, className, text) => {
    const node = document.createElement(tag); node.className = className; if (text) node.textContent = text; return node;
  };
  const head = make("p", reading.status === "reading" ? "note-suggest-head hdy-wait" : "note-suggest-head", headline(reading));
  if (reading.retry && reading.status === "failed") {
    const again = make("button", "note-suggest-btn", "重试"); again.type = "button";
    again.dataset.noteSuggest = "retry"; again.dataset.noteSuggestId = item.id; head.append(again);
  }
  if (reading.status !== "reading") {
    const close = make("button", "note-suggest-close", "×"); close.type = "button";
    close.dataset.noteSuggest = "dismiss"; close.dataset.noteSuggestId = item.id;
    close.setAttribute("aria-label", reading.done.todo || reading.done.labels ? "关闭" : "忽略");
    head.append(close);
  }
  const parts = [head];
  const row = (tag, text, when, action, label, done) => {
    const line = make("div", "note-suggest-item");
    const body = make("span", "note-suggest-text", text); if (when) body.append(make("em", "", when));
    line.append(make("span", "note-suggest-tag", tag), body);
    if (done) line.append(make("span", "note-suggest-done", done));
    else {
      const button = make("button", "note-suggest-btn", label); button.type = "button"; button.disabled = Boolean(reading.busy);
      button.dataset.noteSuggest = action; button.dataset.noteSuggestId = item.id; line.append(button);
    }
    parts.push(line);
  };
  if (reading.status !== "reading") {
    if (reading.todo) {
      // A to-do read between the lines is offered as a friend's question.
      const text = reading.todo.inferred ? `要不要${reading.todo.text}？` : reading.todo.text;
      const when = reading.todo.inferred && reading.todo.when === "none" ? "" : whenLabel(reading.todo);
      row(reading.todo.inferred ? "灵感" : "待办", text, when, "todo", "加到待办", reading.done.todo ? `✓ 已加到 ${reading.done.todo}` : "");
    }
    if (reading.todos.length) {
      // 一大段话自动拆成待办: one row per to-do, each can be ticked off, then one button adds the ticked ones.
      const list = make("div", "note-suggest-list");
      reading.todos.forEach((todo, index) => {
        const line = make("div", "note-suggest-item note-suggest-pick");
        const on = reading.picked[index] !== false, added = reading.done.todos?.[index];
        if (added) line.append(make("span", "note-suggest-done", "✓"));
        else {
          const pick = make("button", "note-suggest-check", on ? "☑" : "☐"); pick.type = "button";
          pick.disabled = Boolean(reading.busy || reading.done.todos);
          pick.setAttribute("aria-pressed", String(on)); pick.setAttribute("aria-label", (on ? "不要 " : "要 ") + todo.text);
          pick.dataset.noteSuggest = "pick"; pick.dataset.noteSuggestId = item.id; pick.dataset.noteSuggestIndex = String(index);
          line.append(pick);
        }
        const body = make("span", "note-suggest-text", todo.text); body.append(make("em", "", whenLabel(todo)));
        line.append(body); list.append(line);
      });
      const head = make("div", "note-suggest-item");
      head.append(make("span", "note-suggest-tag", "待办"), make("span", "note-suggest-text", `这段话里有 ${reading.todos.length} 件事`));
      const count = reading.picked.filter(Boolean).length;
      if (reading.done.todos) head.append(make("span", "note-suggest-done", `✓ 已加 ${Object.keys(reading.done.todos).length} 件`));
      else {
        const button = make("button", "note-suggest-btn", count ? `加 ${count} 件到待办` : "先勾要哪几件"); button.type = "button";
        button.disabled = Boolean(reading.busy) || !count;
        button.dataset.noteSuggest = "todos"; button.dataset.noteSuggestId = item.id; head.append(button);
      }
      parts.push(head, list);
    }
    if (reading.labels.length) row("标签", reading.labels.join("、"), "", "labels", "贴上", reading.done.labels ? "✓ 已贴上" : "");
    if (reading.idea) parts.push(ideaRow(reading, item, inPool));
    if (reading.error) parts.push(make("p", "note-suggest-error", reading.error));
  }
  box.replaceChildren(...parts);
}

// 想法 row: uses the note menu's own 「放进想法池」 action, so the note just gains the 想法池 label after the tap.
function ideaRow(reading, item, inPool) {
  const make = (tag, className, text) => { const node = document.createElement(tag); node.className = className; node.textContent = text; return node; };
  const line = make("div", "note-suggest-item", "");
  line.append(make("span", "note-suggest-tag", "想法"), make("span", "note-suggest-text", reading.idea));
  if (inPool) line.append(make("span", "note-suggest-done", "✓ 已放进想法池"));
  else {
    const button = make("button", "note-suggest-btn", "放进想法池"); button.type = "button"; button.disabled = Boolean(reading.busy);
    if(reading.owner){button.dataset.noteSuggest="idea";button.dataset.noteSuggestId=item.id;button.textContent="选原句";}
    else {button.dataset.noteIdea = "add"; button.dataset.noteId = item.id;}
    line.append(button);
  }
  return line;
}

async function addTodo(todo) {
  if (FUTURE[todo.when] || todo.when === "deadline") await addFutureTodo(todo);
  else {
    const date = todo.when === "day" && todo.date ? todo.date : bjtDate();
    await api("/todos", { method: "POST", body: { id: crypto.randomUUID(), date, text: todo.text } });
  }
  return FUTURE[todo.when] || todo.when === "deadline" ? `未来 · ${whenLabel(todo)}` : whenLabel(todo);
}

/** A tap on 加到待办 / 加 N 件 / 勾选 / 贴上 / 忽略. relabel(id, labels) saves the note's new labels and resolves true when it did. */
export async function actOnNoteSuggestion(target, { relabel, current }) {
  const id = target.dataset.noteSuggestId, reading = readings.get(id), action = target.dataset.noteSuggest;
  if (!reading || reading.busy) return;
  if(reading.key&&reading.owner!==workflow?.scope())return;
  if(action==='idea'&&reading.owner){
    workflow.open(id,{mode:'idea'});return;
  }
  if (action === "retry") { if (reading.status === "failed") void reading.retry?.(); return; }
  if (action === "dismiss") { readings.delete(id); repaint(); return; }
  if (action === "pick") {
    const index = Number(target.dataset.noteSuggestIndex);
    if (reading.done.todos || !Number.isInteger(index) || !reading.todos[index]) return;
    reading.picked = reading.picked.map((on, at) => at === index ? !on : on); repaint();
    stayLonger(id);
    return;
  }
  reading.busy = true; reading.error = ""; repaint();
  try {
    if(reading.owner&&reading.key&&(action==='todo'||action==='todos')){
      const chosen=action==='todo'?[reading.todo]:reading.todos.filter((_,i)=>reading.picked[i]!==false);
      if(!chosen.length||chosen.some(t=>!t))throw Error("请先勾选待办。");
      const result=await workflow.link(id,reading.owner,reading.original,chosen);
      const added={};
      for(const [i,todo] of reading.todos.entries())if(chosen.includes(todo))added[i]=whenLabel(todo);
      reading.done={...reading.done,...(action==='todo'?{todo:whenLabel(reading.todo)}:{todos:added})};
      if(result.skipped)reading.error='已有的关联已保留，没有重复添加。';
    } else if (action === "todo" && reading.todo) {
      reading.done = { ...reading.done, todo: await addTodo(reading.todo) };
    } else if (action === "todos" && reading.todos.length) {
      // Added one by one; ones already added stay marked if a later one fails, so a retry adds only the rest.
      const added = { ...(reading.addedTodos || {}) };
      try {
        for (const [index, todo] of reading.todos.entries())
          if (reading.picked[index] !== false && !added[index]) added[index] = await addTodo(todo);
      } finally { reading.addedTodos = added; }
      reading.done = { ...reading.done, todos: added };
    } else if (action === "labels") {
      const merged = [...new Set([...(current(id) || []), ...reading.labels])];
      if (!await relabel(id, merged)) throw new Error("标签没贴上，可以点「编辑」手动选");
      reading.done = { ...reading.done, labels: true };
    }
  } catch (error) { reading.error = error?.message || "没能完成，请稍后再试"; }
  reading.busy = false; repaint();
  if (reading.leaving) leaveLater(id, reading); // 点过一样，剩下的再留一会儿
}
