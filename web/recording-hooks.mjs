// 碎碎念页和说话按钮只经过这一层，避免和录音库互相引用。
import { state } from './core/state.mjs';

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
