// The page owns the sheet. The Android service owns the microphone, clock, files and all writes.
import { state } from './core/state.mjs';

export function hasLectureBridge() {
  return typeof window !== 'undefined' && window.HaoduoyuApp?.nativeLecture === true
    && typeof window.HaoduoyuVoicePort?.postMessage === 'function';
}
export function lectureCommand(action, fields = {}) {
  if (!hasLectureBridge()) return;
  window.HaoduoyuVoicePort.postMessage(JSON.stringify({ type: 'lecture', action, ...fields }));
}
export function bindLecture(flag, offline = false) {
  state.lectureScope = '';
  if (!hasLectureBridge() || !state.me?.id) return;
  const key = 'haoduoyu:lecture:' + state.me.id;
  let cap = flag?.lecture;
  try {
    if (offline) cap = JSON.parse(localStorage.getItem(key) || 'null');
    else if (flag?.enabled && cap) localStorage.setItem(key, JSON.stringify(cap));
    else localStorage.removeItem(key);
  } catch { /* Online sessions work without local storage. */ }
  if (cap?.max_ms === 10800000 && cap?.max_files === 64 && cap.public === !!state.me.publicBusiness && cap.scope) {
    state.lectureScope = cap.scope;
    state.recordingLibrary = true;
  }
  lectureCommand('bind', { account: state.me.id, scope: state.lectureScope, offline });
}
export function unbindLecture() {
  if (!hasLectureBridge()) return;
  if (state.me?.id) {
    try { localStorage.removeItem('haoduoyu:lecture:' + state.me.id); } catch {}
  }
  state.lectureScope = '';
  state.recordingLibrary = false;
  lectureCommand('logout');
  window.dispatchEvent(new Event('haoduoyu:lecture-reset'));
}

// A touch release opens the chooser under the finger. Android WebView can then
// target the compatibility click at its new Start button. Require a fresh press
// inside this panel while preserving keyboard / assistive activation.
export function guardPanelTap(panel) {
  const block = event => {
    if (!event.detail && !event.sourceCapabilities?.firesTouchEvents) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  panel.addEventListener('click', block, { capture: true });
  panel.addEventListener('pointerdown', () => panel.removeEventListener('click', block, { capture: true }),
    { capture: true, once: true });
}
