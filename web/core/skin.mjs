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
  for (const option of document.querySelectorAll('input[name="workbench-skin"]')) {
    option.checked = option.value === currentSkin;
    option.defaultChecked = option.checked;
  }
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
    `<label class="skin-choice"><span class="skin-swatch" data-preview="${id}" aria-hidden="true"></span>` +
    `<span>${label}</span><input type="radio" name="workbench-skin" value="${id}"${currentSkin === id ? " checked" : ""}></label>`).join("");
  return '<section class="card panel" aria-labelledby="skin-title"><h2 id="skin-title">皮肤</h2>' +
    '<div class="skin-picker" role="radiogroup" aria-labelledby="skin-title">' + options +
    '</div><p class="hint">保存在这台设备上</p></section>';
}

export function applyFloatingSkin(doc) { paintSkin(doc, currentSkin); }
