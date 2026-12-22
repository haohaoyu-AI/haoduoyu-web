import { e } from "../core/dom.mjs";
import { state } from "../core/state.mjs";
import { dailyTodoDraft } from "../core/todo-note-drafts.mjs";

// 没存上的待办文字和备注，先留在这台设备上（关掉页面、重开 App 都还在），存上了或改回原样就删。
// kind：text 是待办文字，note 是备注。base 是当时网站上的原文，再存时拿它核对别处有没有改过。
const keptWordsKey = (kind, id) => state.me?.id ? `haoduoyu:todo-words:${JSON.stringify([state.me.id, kind, id])}` : "";
export function keepTodoWords(kind, id, { text, base }) {
  const key = keptWordsKey(kind, id);
  if (!key) return false;
  try { localStorage.setItem(key, JSON.stringify({ text, base })); return true; } catch { return false; }
}
export function keptTodoWords(kind, id) {
  const key = keptWordsKey(kind, id);
  try {
    const kept = key && JSON.parse(localStorage.getItem(key));
    return kept && typeof kept.text === "string" && typeof kept.base === "string" && kept.text !== kept.base ? kept : null;
  } catch { return null; }
}
export function dropTodoWords(kind, id) {
  const key = keptWordsKey(kind, id);
  if (key) try { localStorage.removeItem(key); } catch { /* 读不到存储，也就没有留下的 */ }
}
/** 这一条没存完的备注：这一页里的先用；没有再看这台设备上留着的。 */
export function todoNoteDraft(day, id) {
  const draft = dailyTodoDraft(day, id);
  if (draft) return draft;
  const kept = keptTodoWords("note", id);
  if (!kept) return null;
  const restored = { id, text: kept.text, base: kept.base, check: false };
  day.noteDrafts.set(id, restored);
  return restored;
}
/** 行里的「有没存上的修改」：点开就是上次写好的字。已经和现在一样的就不用留了。 */
export function keptTextButton(item, { date = "", owner = "", future = false, pending = false } = {}) {
  const kept = keptTodoWords("text", item.id);
  if (!kept) return "";
  if (kept.text === item.text) { dropTodoWords("text", item.id); return ""; }
  return `<button class="todo-kept-words" type="button" data-action="todo-edit-text" data-id="${e(item.id)}" data-date="${e(date)}" ` +
    `data-owner="${e(owner)}"${future ? ' data-future="1"' : ""}${pending ? " disabled" : ""}>有没存上的修改</button>`;
}
export const noTodoNetwork = () => globalThis.window?.navigator?.onLine === false;
export const todoNetworkLost = error => ["NETWORK_UNAVAILABLE", "OFFLINE_NETWORK"].includes(error?.code);
