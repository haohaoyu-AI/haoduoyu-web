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
let lastLectureKey;
export function bindLecture(flag, offline = false) {
  if (!hasLectureBridge() || !state.me?.id) return;
  const key = 'haoduoyu:lecture:' + state.me.id;
  lastLectureKey = key;
  let cap = flag?.lecture;
  const valid = grant => grant?.max_ms === 10800000 && grant.max_files === 64 &&
    grant.public === !!state.me.publicBusiness && typeof grant.scope === 'string' && !!grant.scope;
  // A proxy or older server can return an incomplete response. It cannot revoke a grant.
  if (!offline && flag?.enabled === true && cap !== null && !valid(cap)) return false;
  state.lectureScope = '';
  try {
    if (offline) cap = JSON.parse(localStorage.getItem(key) || 'null');
    else if (flag?.enabled === true && valid(cap)) localStorage.setItem(key, JSON.stringify(cap));
    else if (flag?.enabled === false || flag?.lecture === null) localStorage.removeItem(key);
  } catch { /* Online sessions work without local storage. */ }
  if (valid(cap) && (offline || flag?.enabled === true)) {
    state.lectureScope = cap.scope;
    state.recordingLibrary = true;
  }
  // The native store accepts a cached scope only when it matches its existing owner and origin.
  lectureCommand('bind', { account: state.me.id, scope: state.lectureScope, offline });
}
export function unbindLecture() {
  if (!hasLectureBridge()) return;
  // The HTTP 401 handler may have cleared state.me before calling sessionEnded.
  const key = state.me?.id ? 'haoduoyu:lecture:' + state.me.id : lastLectureKey;
  if (key) {
    try { localStorage.removeItem(key); } catch {}
  }
  lastLectureKey = undefined;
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
