// 设置页各个标签的内容。标签名在 core/constants.mjs 的 settingsTabs。
import {aiSettingsPage, loadAiSettings} from "../ai-settings-controller.mjs";
import {api} from "../core/api.mjs";
import {recordingKinds} from "../core/constants.mjs";
import {skinSetting} from "../core/skin.mjs";
import {state} from "../core/state.mjs";
import {vibrationSetting} from "../core/touch-feedback.mjs";
import {getOfflineRuntime} from "../offline/runtime.mjs";
import {renderAudit, renderKeys, renderSecurity} from "./settings.mjs";
import {dataCenterTab} from "./data-center.mjs";
import {siteLoginAccountTab, siteLoginConnectors} from "./site-login-account.mjs";
import {loadTodoPreferences, renderTodoPreferences} from "./todo-preferences.mjs";
import {loadWidgetTags, renderWidgetTags} from "./widget-tags.mjs";

// 手机 App、Windows 往这里放自己的设置；空着时不占地方。
const slots = {appearance: "general", todo: "todo", recording: "recording", about: "about"};
export function settingsSlot(tab) {
  return Object.hasOwn(slots, tab) ? `<div data-client-slot="${slots[tab]}"></div>` : "";
}
// 写全的版本号和更新时间（手机顶栏那行是短的）；点一下照旧能看说话记录。
export function settingsAbout() {
  return `<section class="card panel settings-build"><h2>版本</h2><small class="mobile-build-info settings-build-info"></small></section>` +
    settingsSlot("about");
}
function generalSettings() {
  const vibration = vibrationSetting();
  return skinSetting() + (vibration ? `<section class="card panel settings-checks"><h2>触摸</h2>${vibration}</section>` : "");
}
export function renderTodoSettings() {
  return `<section class="card panel todo-settings"><h2>待办</h2>${renderTodoPreferences()}</section>` +
    `<section class="card panel widget-tags-card">${renderWidgetTags()}</section>`;
}
// 只写这台设备上真有的：按住说话只在手机 App 里，快捷键随手记只在 Windows 里，浏览器里录完选日记或长录音。
export function renderRecordingSettings() {
  const page = typeof window === "undefined" ? {} : window, windows = Boolean(page.chrome?.webview?.postMessage);
  const app = typeof page.HaoduoyuApp?.version === "string";
  const row = (name, about) => `<li><b>${name}</b><span>${about}</span></li>`;
  const kinds = (windows ? ["note", "diary", "long"] : ["diary", "long"]).map(kind => {
    const [name, , limit, about] = recordingKinds[kind];
    return row(name, windows ? about : `${about}。${limit}`); // Windows 自己的录音机时长另算，这里不写
  }).join("");
  const open = windows || state.recordingLibrary !== false; // 还没问到时先照开着写
  const note = app ? row("按住说话", recordingKinds.note[3]) : "";
  return `<section class="card panel recording-settings"><h2>录音种类</h2>` +
    `${open || note ? `<ul>${note}${open ? kinds : ""}</ul>` : '<p class="muted">录音还没打开</p>'}` +
    `<button type="button" class="btn" data-rl-action="desktop-settings"
    ${page.__haoduoyuRecordingSettings === true && windows ? "" : "hidden"}>Windows 录音设置与用量</button></section>`;
}
async function aiTab(context) {
  const keys = state.me?.publicBusiness ? null : await api("/api-keys", {context});
  const assistants = state.me?.publicBusiness && state.me.login === true ? siteLoginConnectors(context) : "";
  const html = aiSettingsPage() + assistants + (keys ? `<div class="settings-keys-card">${renderKeys(keys)}</div>` : "");
  void loadAiSettings();
  return html;
}
export async function renderSettingsTab(context) {
  const tab = state.settingsTab;
  if (tab === "appearance") return generalSettings();
  if (tab === "recording") return renderRecordingSettings();
  if (tab === "about") return "";
  if (tab === "ai") return aiTab(context);
  if (tab === "data") return dataCenterTab(context);
  if (tab === "security") return state.me?.publicBusiness ? siteLoginAccountTab(context) : renderSecurity();
  if (tab === "log") {
    const [audit, keys] = await Promise.all([api("/audit", {context}), api("/api-keys", {context})]);
    return renderAudit(audit, keys);
  }
  await Promise.all([loadTodoPreferences(context), loadWidgetTags(context)]);
  return renderTodoSettings();
}
// 有没传完或冲突的内容时，「关于与更新」上点一个小点。
export function paintSettingsBadge(status = getOfflineRuntime()?.state) {
  const tab = globalThis.document?.querySelector?.('[data-action="settings-tab"][data-tab="about"]');
  if (!tab?.toggleAttribute) return;
  const waiting = Boolean(status?.conflicts || status?.pending);
  tab.toggleAttribute("data-waiting", waiting);
  if (waiting) tab.setAttribute("aria-label", "关于与更新，有内容待处理");
  else tab.removeAttribute("aria-label");
}
if (typeof window !== "undefined") window.addEventListener?.("haoduoyu-offline-status", event => paintSettingsBadge(event.detail));
