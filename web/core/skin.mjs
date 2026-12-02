import {storage} from "./storage.mjs";

const skinKey = "haoduoyu.skin";
const skins = {default: "默认", night: "夜航", plain: "白描", journal: "杏笺"};
let currentSkin = "default";

function paintSkin(doc, skin) {
  const root = doc?.documentElement;
  if (!root?.dataset) return;
  if (skin === "default") delete root.dataset.skin;
  else root.dataset.skin = skin;
}

function applySkin(value) {
  currentSkin = Object.hasOwn(skins, value) ? value : "default";
  paintSkin(document, currentSkin);
  paintSkin(window.documentPictureInPicture?.window?.document, currentSkin);
  if (!document.documentElement?.dataset) return;
  const picker = document.querySelector("#workbench-skin");
  if (picker) picker.value = currentSkin;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.dataset.defaultColor ??= meta.content;
    const color = currentSkin === "default" ? "" : getComputedStyle(document.documentElement).getPropertyValue("--skin-page").trim();
    meta.content = color || meta.dataset.defaultColor;
  }
}

export function startSkin() {
  applySkin(storage.get(skinKey));
  window.addEventListener("storage", event => {
    if ((event.key === null || event.key === skinKey) && event.storageArea === window.localStorage) applySkin(storage.get(skinKey));
  });
}

export function chooseSkin(value) {
  if (!Object.hasOwn(skins, value)) return;
  applySkin(value);
  storage.set(skinKey, value);
}

export function skinSetting() {
  const options = Object.entries(skins).map(([id, label]) =>
    `<option value="${id}"${currentSkin === id ? " selected" : ""}>${label}</option>`).join("");
  return '<div class="todo-list-options"><label for="workbench-skin">皮肤</label>' +
    '<select class="input" id="workbench-skin">' + options + '</select><small class="hint">保存在这台设备上</small></div>';
}

export function applyFloatingSkin(doc) { paintSkin(doc, currentSkin); }
