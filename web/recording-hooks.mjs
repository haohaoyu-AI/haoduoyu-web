// 碎碎念页和说话按钮只经过这一层，避免和录音库互相引用。
const hooks = {
  openSheet() {},
  saveHeld(...args) { return import('./recording-library.mjs').then(module => module.saveHeld(...args)); },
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
