// 碎碎念页和说话按钮只经过这一层，避免和录音库互相引用。
import { state } from './core/state.mjs';

// 能不能录：网站明确说开着；或这次还没问到，但上次核实过身份时网站说开着（日记页就是跟着它开的）。明确关着才不能。
export const recordingOpen = () => state.recordingLibrary === true || state.recordingLibrary === null && state.diaryPage === true;
export const voiceOwner = () => state.me?.id ? JSON.stringify([state.me.id, !!state.me.publicBusiness]) : '';

const hooks = {
  openSheet() {},
  startDiary() {},
  archiveHeld() {},
  holdVoice() {},
  linkVoice() {},
  releaseVoice() {},
  flushVoices() {},
  ensureTab() {},
  render() {},
  clearHeader() {},
};
// 录音面板的「随手记」在 App 里借说话按钮那条路（边说边出字）。按钮装好后在这里登记，面板只经过这一层去开、去停。
const panelHooks = { available: () => false, start: () => false, stop() {} };
export function voicePanelHooks() {
  return panelHooks;
}
export function registerVoicePanel(next) {
  Object.assign(panelHooks, next);
}
// 「已存进碎碎念」这类成功提示会在屏幕下方停 4.5 秒。这时点开编辑框、打开手机录音面板去贴标签，它正好盖在标签上
// （事项 78）：一打开就把它撤掉；面板开着的时候才存好的，也不再弹。待核对、原声没归档这些要人处理的提示不走这里，照旧留着。
let savedNotices = null;
function recordPanelOpen() {
  return typeof document !== 'undefined' && Boolean(document.querySelector?.('#rl-sheet-layer .rl-entry'));
}
export function voiceSavedSignal() {
  const notices = savedNotices ??= new AbortController();
  if (recordPanelOpen()) dismissVoiceSaved();
  return notices.signal;
}
export function dismissVoiceSaved() {
  savedNotices?.abort(); savedNotices = null;
}
// 「没拿到麦克风权限」是报错，会停 8 秒。人转去打字时它正好横在编辑框的两排标签上：一打开编辑框就撤掉。
// 只管这一条；没存成、待核对、原声没归档那些照旧留着。
let micNotice = null;
export function micDeniedSignal() {
  return (micNotice ??= new AbortController()).signal;
}
export function dismissMicDenied() {
  micNotice?.abort(); micNotice = null;
}
let loading = null;
export function recordingLibraryHooks() {
  return hooks;
}
export function registerRecordingLibrary(next) {
  Object.assign(hooks, next);
}
export function installRecordingLibrary() {
  if (!loading) loading = import('./recording-library.mjs').then(mod => mod.install()).catch(() => {});
  return loading;
}
