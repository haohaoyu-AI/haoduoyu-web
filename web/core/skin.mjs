import {storage} from "./storage.mjs";

const skinKey = "haoduoyu.skin";
// 「跟随系统」另记一个开关：haoduoyu.skin 里一直是真正选过的那个皮肤，旧页面读到也照样认得。
// lightKey 记最近选过的浅色皮肤，系统是浅色时用它。
const autoKey = "haoduoyu.skin.auto", lightKey = "haoduoyu.skin.light";
// 素描是默认（2026-12-17）：没选过、存的是旧的 "default"，都按素描。原来的默认外观改叫「暖橙」（warm），不挂 data-skin。
const skins = {sketch: "素描", warm: "暖橙", night: "夜航", plain: "白描", journal: "杏笺"};
let currentSkin = "sketch", followSystem = false, systemWatched = false;
const systemDark = () => globalThis.matchMedia?.("(prefers-color-scheme: dark)") || null;
const lightSkin = value => Object.hasOwn(skins, value) && value !== "night" ? value : "";
function savedSkin() {
  const saved = storage.get(skinKey);
  followSystem = storage.get(autoKey) === "1";
  if (!followSystem) return saved;
  return systemDark()?.matches ? "night" : lightSkin(storage.get(lightKey)) || lightSkin(saved) || "sketch";
}

function paintSkin(doc, skin) {
  const root = doc?.documentElement;
  if (!root?.dataset) return;
  if (skin === "warm") delete root.dataset.skin;
  else root.dataset.skin = skin;
}

function applySkin(value) {
  currentSkin = Object.hasOwn(skins, value) ? value : "sketch";
  paintSkin(document, currentSkin);
  paintSkin(window.documentPictureInPicture?.window?.document, currentSkin);
  if (!document.documentElement?.dataset) return;
  for (const option of document.querySelectorAll('input[name="workbench-skin"]')) {
    option.checked = option.value === (followSystem ? "auto" : currentSkin);
    option.defaultChecked = option.checked;
  }
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    // index.html 里写的是素描的颜色，暖橙原来的颜色放在 data-warm-color。
    meta.dataset.defaultColor ??= meta.content;
    const color = currentSkin === "warm" ? meta.dataset.warmColor : getComputedStyle(document.documentElement).getPropertyValue("--skin-page").trim();
    meta.content = color || meta.dataset.defaultColor;
  }
}

export function startSkin() {
  applySkin(savedSkin());
  window.addEventListener("storage", event => {
    if ((event.key === null || [skinKey, autoKey, lightKey].includes(event.key)) && event.storageArea === window.localStorage)
      applySkin(savedSkin());
  });
  // 系统在浅色、深色之间切换时，跟着换。
  const system = systemDark();
  if (!system || systemWatched) return;
  systemWatched = true;
  system.addEventListener?.("change", () => { if (followSystem) applySkin(savedSkin()); });
}

export function chooseSkin(value) {
  if (value === "auto") {
    storage.set(autoKey, "1");
    applySkin(savedSkin());
    // 存不下（浏览器不让存）时，这次打开期间也照样跟着系统。
    if (!followSystem) { followSystem = true; applySkin(systemDark()?.matches ? "night" : lightSkin(currentSkin) || "sketch"); }
    return;
  }
  if (!Object.hasOwn(skins, value)) return;
  const light = lightSkin(value) || lightSkin(storage.get(lightKey)) || lightSkin(storage.get(skinKey)) || lightSkin(currentSkin);
  followSystem = false;
  applySkin(value);
  storage.set(skinKey, value);
  storage.set(autoKey, "");
  if (light) storage.set(lightKey, light);
}

export function skinSetting() {
  const chosen = followSystem ? "auto" : currentSkin;
  const options = [...Object.entries(skins), ["auto", "跟随系统"]].map(([id, label]) =>
    `<label class="skin-choice"><span class="skin-swatch" data-preview="${id}" aria-hidden="true"></span>` +
    `<span>${label}</span><input type="radio" name="workbench-skin" value="${id}"${chosen === id ? " checked" : ""}></label>`).join("");
  return '<section class="card panel" aria-labelledby="skin-title"><h2 id="skin-title">皮肤</h2>' +
    '<div class="skin-picker" role="radiogroup" aria-labelledby="skin-title">' + options +
    '</div></section>';
}

export function applyFloatingSkin(doc) { paintSkin(doc, currentSkin); }
