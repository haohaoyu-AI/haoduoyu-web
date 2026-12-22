import { cancelModalRequests } from "../core/requests.mjs";
import { $, $$, e, icon } from "../core/dom.mjs";
import { runtime } from "../core/state.mjs";
import { closePopover } from "./popover.mjs";
// 写了一半的字：只认人动过的格子，和刚打开时比。周总结和日记编辑框自己会留草稿，关掉再打开还在，不用问。
const typedFields = new WeakSet(), firstValues = new WeakMap();
let lastField = null;
function watchFields(node) {
  lastField = null;
  node?.addEventListener?.("focusin", ({ target }) => {
    if (target.closest(".modal-leave,.modal-head")) return;
    lastField = target;
    if (!firstValues.has(target)) firstValues.set(target, target.value);
  });
  node?.addEventListener?.("input", ({ target }) => typedFields.add(target));
}
function keepsOwnDraft(field) {
  if (field.closest("#weekly")) return true;
  const editor = field.closest(".dj-editor");
  // 日记编辑框说了「无法保留草稿」的时候除外。
  return Boolean(editor) && !/无法(在这台设备上)?保留草稿/.test($(".form-message", editor)?.textContent || "");
}
function fieldChanged(field) {
  if (!typedFields.has(field) || field.readOnly || keepsOwnDraft(field)) return false;
  if (["checkbox", "radio"].includes(field.type)) return field.checked !== field.defaultChecked;
  return field.value !== (firstValues.has(field) ? firstValues.get(field) : field.defaultValue ?? "");
}
function modalChanged() {
  return $$(".modal-body :is(input,textarea,select)", $("#overlay")).some(fieldChanged);
}
/** 接着写：收起「还没保存」那一条，回到刚才写的地方。 */
function keepModal() {
  $(".modal-leave", $("#overlay"))?.remove();
  if (lastField?.isConnected) lastField.focus();
}
/** 点空白处、按 Esc、返回键、右上角的叉：没写东西就关；写了一半先问一句。存好以后的关闭用 closeModal，不问。 */
function requestCloseModal() {
  const overlay = $("#overlay");
  if (!overlay?.firstChild) return;
  if ($(".modal-leave", overlay)) { keepModal(); return; }
  if (!modalChanged()) { closeModal(); return; }
  $(".modal", overlay).insertAdjacentHTML("beforeend", `<div class="modal-leave" role="alertdialog" aria-label="还没保存">
<p>写的内容还没保存</p><button class="btn primary" type="button" data-action="keep-modal">接着写</button>
<button class="btn" type="button" data-action="close-modal">不要了</button></div>`);
  $(".modal-leave button", overlay)?.focus();
}
// 先放在要填的格子里；只读的、只有按钮的不碰，免得手机弹出键盘。焦点已经在弹窗里就不动。
function focusModal() {
  const overlay = $("#overlay");
  if (!overlay?.firstChild || overlay.contains(document.activeElement)) return;
  const field = $$(".modal-body :is(input:not([type=checkbox],[type=radio],[type=hidden]),select,textarea)", overlay)
    .find(el => !el.disabled && !el.readOnly && el.getClientRects().length);
  (field || $(".modal-head button", overlay))?.focus();
}
function openModal(title, body, { drawer = false, context = "" } = {}) {
  cancelModalRequests();
  closePopover();
  runtime.modalRequestVersion++;
  if (!$("#overlay").contains(document.activeElement)) runtime.lastFocus = document.activeElement;
  $("#overlay").innerHTML = `<div class="modal-backdrop ${drawer ? "drawer-backdrop" : ""}"><section class="modal ${drawer ? "drawer" : ""}" role="dialog" \
aria-modal="true" aria-labelledby="modal-title"><header class="modal-head"><div>${context}<h2 id="modal-title">${e(title)}</h2></div><button \
class="icon-button" data-action="close-modal" aria-label="关闭">${icon("close", 20)}</button></header><div class="modal-body">${body}</div></section></div>`;
  document.body.style.overflow = "hidden";
  watchFields($("#overlay").firstElementChild);
  requestAnimationFrame(focusModal);
}
function closeModal() {
  cancelModalRequests();
  closePopover({ restoreFocus: false });
  runtime.modalRequestVersion++;
  if (!$("#overlay")) return;
  const wasOpen = !!$("#overlay").firstChild;
  $("#overlay").innerHTML = "";
  document.body.style.overflow = "";
  if (wasOpen && runtime.lastFocus?.isConnected) runtime.lastFocus.focus();
}
export {
  closeModal,
  keepModal,
  openModal,
  requestCloseModal
};
