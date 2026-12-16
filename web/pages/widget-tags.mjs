// 设置 → 挂件标签：勾选哪些标签显示在桌面/手机挂件上，拖动排序。存在网站上（/api/v1/widget-settings）。
import {api} from "../core/api.mjs";
import {$, $$, e} from "../core/dom.mjs";
import {toast} from "../ui/toast.mjs";

const view = {loaded: false, tags: [], available: [], version: 0, saved: "", saving: false, error: ""};
const dirty = () => JSON.stringify(view.tags) !== view.saved;
export async function loadWidgetTags(context, {force = false} = {}) {
  // 改了还没保存时，自动同步重画设置页不能把这里的勾选和顺序冲掉；保存时版本号会发现别处的改动。
  if (view.loaded && dirty() && !force) return true;
  try {
    const data = await api("/widget-settings", {context}), good = list => Array.isArray(list) && list.every(tag => typeof tag === "string");
    if (!good(data?.tags) || !good(data?.available) || !data.tags.length) throw new Error("挂件设置读取失败，请稍后再试");
    Object.assign(view, {loaded: true, tags: [...data.tags], available: [...data.available], version: Number(data.version) || 0,
      saved: JSON.stringify(data.tags), error: ""});
    return true;
  } catch (error) {
    if (error.name === "AbortError") throw error;
    // 读不到就只在这一块提示，不影响设置页其他部分。
    if (!view.loaded) view.error = error.message || "挂件设置读取失败";
    return false;
  }
}
function rows() {
  const selected = view.tags.map((tag, index) => `<li class="widget-tag-row is-on" data-tag="${e(tag)}">
<button class="widget-tag-handle" type="button" aria-label="拖动排序：${e(tag)}" data-drag-tag="${e(tag)}">⠿</button>
<label><input type="checkbox" checked data-action="widget-tag-toggle" data-tag="${e(tag)}"> ${e(tag)}</label>
<span class="widget-tag-move"><button class="btn small text" type="button" data-action="widget-tag-move" data-tag="${e(tag)}" data-step="-1"
 aria-label="${e(tag)} 往前" ${index ? "" : "disabled"}>↑</button><button class="btn small text" type="button" data-action="widget-tag-move" data-tag="${e(tag)}"
 data-step="1" aria-label="${e(tag)} 往后" ${index === view.tags.length - 1 ? "disabled" : ""}>↓</button></span></li>`).join("");
  const rest = view.available.filter(tag => !view.tags.includes(tag)).map(tag => `<li class="widget-tag-row" data-tag="${e(tag)}">
<span class="widget-tag-handle is-blank" aria-hidden="true"></span>
<label><input type="checkbox" data-action="widget-tag-toggle" data-tag="${e(tag)}"> ${e(tag)}</label></li>`).join("");
  return selected + rest;
}
function preview() {
  return view.tags.map((tag, i) => `<span class="widget-tag-chip${i === 0 ? " is-first" : ""}">${e(tag)}</span>`).join("");
}
export function renderWidgetTags() {
  if (!view.loaded) return `<section class="settings-block widget-tags" id="widget-tags-settings"><h2>挂件标签</h2>` +
    `<p class="hint">${e(view.error || "正在读取…")}</p></section>`;
  return `<section class="settings-block widget-tags" id="widget-tags-settings" aria-label="挂件标签">
<h2>挂件标签</h2><p class="hint">勾选要在桌面和手机挂件上切换的标签，拖动 ⠿ 或点 ↑↓ 排序。标签和碎碎念用同一套；新标签在碎碎念「时间轴 → 管理标签」里建。</p>
<div class="widget-tag-preview" aria-label="挂件上的样子">${preview()}</div>
<ul class="widget-tag-list">${rows()}</ul>
<div class="widget-tag-actions"><button class="btn primary" type="button" data-action="widget-tags-save" ${dirty() && !view.saving ? "" : "disabled"}>
${view.saving ? "正在保存…" : dirty() ? "保存" : "已保存"}</button><span class="form-message" role="alert">${e(view.error)}</span></div></section>`;
}
function repaint(focusTag) {
  const node = $("#widget-tags-settings");
  if (!node) return;
  node.outerHTML = renderWidgetTags();
  if (focusTag) $(`#widget-tags-settings [data-drag-tag="${CSS.escape(focusTag)}"]`)?.focus();
}
export function toggleWidgetTag({target, event}) {
  const tag = target.dataset.tag;
  if (target.checked) { if (!view.tags.includes(tag)) view.tags.push(tag); }
  else if (view.tags.length > 1) view.tags = view.tags.filter(item => item !== tag);
  else { event?.preventDefault(); target.checked = true; toast("至少要留一个标签"); return; }
  view.error = ""; repaint();
}
export function moveWidgetTag({target}) {
  const from = view.tags.indexOf(target.dataset.tag), to = from + Number(target.dataset.step);
  if (from < 0 || to < 0 || to >= view.tags.length) return;
  view.tags.splice(to, 0, ...view.tags.splice(from, 1));
  repaint(target.dataset.tag);
}
export async function saveWidgetTags() {
  if (view.saving || !dirty()) return;
  view.saving = true; view.error = ""; repaint();
  try {
    const data = await api("/widget-settings", {method: "PUT", body: {tags: view.tags, version: view.version}});
    Object.assign(view, {tags: data.tags, available: data.available, version: data.version, saved: JSON.stringify(data.tags)});
    toast("挂件标签已保存，挂件下次同步时更新");
  } catch (error) {
    if (error.code === "VERSION_CONFLICT") {
      // 其他设备刚改过：读出最新版本号，保留这里的勾选（去掉已不存在的标签），提示再点一次保存。
      const mine = view.tags;
      await loadWidgetTags(undefined, {force: true});
      const kept = mine.filter(tag => view.available.includes(tag));
      if (kept.length) view.tags = kept;
      view.error = "其他设备刚改过，已读出最新设置，请再确认一次";
    } else view.error = error.message || "没有保存，请重试";
  } finally { view.saving = false; repaint(); }
}
// 拖动排序：鼠标和手指都用 pointer 事件，拖到哪一行就插到哪一行前面。
let dragging = null;
function startDrag(event) {
  const handle = event.target.closest?.("[data-drag-tag]");
  if (!handle) return;
  dragging = {tag: handle.dataset.dragTag, row: handle.closest(".widget-tag-row")};
  dragging.row.classList.add("is-dragging");
  handle.setPointerCapture?.(event.pointerId);
  event.preventDefault();
}
function moveDrag(event) {
  if (!dragging) return;
  const over = document.elementFromPoint(event.clientX, event.clientY)?.closest(".widget-tag-row.is-on");
  if (!over || over === dragging.row) return;
  const box = over.getBoundingClientRect();
  over[event.clientY < box.top + box.height / 2 ? "before" : "after"](dragging.row);
}
function endDrag() {
  if (!dragging) return;
  const order = $$(".widget-tag-row.is-on").map(row => row.dataset.tag), tag = dragging.tag;
  dragging = null;
  if (order.length === view.tags.length) view.tags = order;
  repaint(tag);
}
// Node 测试里也会导入这个模块，那里没有 document。
if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", startDrag);
  document.addEventListener("pointermove", moveDrag);
  document.addEventListener("pointerup", endDrag);
  document.addEventListener("pointercancel", endDrag);
}
