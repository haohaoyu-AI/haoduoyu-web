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
