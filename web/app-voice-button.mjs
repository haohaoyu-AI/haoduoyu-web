import { state } from './core/state.mjs';
import { setDailyNotesRouteDate } from './core/daily-notes-state.mjs';
import { navigate } from './controller.mjs';
import { editFloatingNote, loadFloatingNotes, newFloatingNote, sendFloatingNote } from './daily-notes-controller.mjs';
import { haptic } from './core/touch-feedback.mjs';
import { toast } from './ui/toast.mjs';
import { pickVoiceMimeType } from './core/voice-input.mjs';

// App 说话大按钮 (2026-12-06, Claude). Only inside the Android App (window.HaoduoyuApp); web and desktop never show it.
// Hold to speak: the words appear on screen while speaking (OpenAI live transcription through /speech/realtime).
// Let go: the text is saved as one 生活碎碎念, then the 碎碎念 page opens, where "AI 看了这条" asks whether it should
// also become a 待办 or go into 想法池. Nothing goes anywhere else without a tap. Slide up while holding to cancel.
// If the live connection fails, the same recording is sent to /speech/transcribe once instead (text appears at the end).
// Tap mode (2026-12-07, Claude): a quick tap (shorter than VOICE_TAP_MS) keeps recording with a running clock instead;
// tap the button again to save, or 取消 on the overlay to drop it. Up to VOICE_TAP_MAX_MS; leaving the App saves what was said.

const VOICE_MAX_MS = 120000, VOICE_MIN_MS = 600, VOICE_CANCEL_DISTANCE = 80, VOICE_FINAL_WAIT_MS = 6000;
const VOICE_LIVE_LATE_MS = 300; // live text missing more than this much of the start → use the full local recording
const VOICE_TAP_MS = 400, VOICE_TAP_MAX_MS = 10 * 60 * 1000, VOICE_BITS = 32000;
let voiceSession = null, voiceMounted = false;

export function appVoiceAvailable() {
  return typeof window !== 'undefined' && typeof window.HaoduoyuApp?.version === 'string';
}

function voiceAuthHeaders() {
  const isPublic = Boolean(state.me?.publicBusiness), csrf = state.me?.csrfToken;
  if (isPublic) return { 'X-Public-Business': '1' };
  return csrf ? { 'X-CSRF-Token': csrf } : null;
}

function voiceEl(tag, className, text = '') {
  const node = document.createElement(tag); node.className = className; if (text) node.textContent = text; return node;
}

function voiceOverlay() {
  let box = document.getElementById('app-voice-overlay');
  if (box) return box;
  box = voiceEl('div', 'app-voice-overlay'); box.id = 'app-voice-overlay'; box.hidden = true;
  box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite');
  const cancel = voiceEl('button', 'btn text app-voice-cancel', '取消');
  cancel.type = 'button'; cancel.hidden = true;
  cancel.addEventListener('click', () => { if (voiceSession?.tap) void voiceFinish(true); });
  box.append(voiceEl('p', 'app-voice-clock'), voiceEl('p', 'app-voice-state'), voiceEl('p', 'app-voice-text'),
    voiceEl('p', 'app-voice-hint', '松手保存 · 上滑取消'), cancel);
  document.body.append(box);
  return box;
}

function voicePaint() {
  const box = voiceOverlay(), button = document.getElementById('app-voice-button');
  if (!voiceSession) {
    box.hidden = true; button?.classList.remove('is-recording', 'is-cancel', 'is-tap', 'is-ready');
    button?.setAttribute('aria-label', '按住说话，或点一下开始录音、再点一下保存，存进碎碎念');
    return;
  }
  box.hidden = false;
  const text = voiceSession.text();
  // 2026-12-07: speech is kept from the moment the microphone records, so 「请说话」 shows only then (with a buzz).
  const ready = !!voiceSession.recordingAt;
  box.querySelector('.app-voice-state').textContent = voiceSession.cancelling ? '松手取消' :
    voiceSession.saving && voiceSession.nativeId ? '说完一两秒后出字' : voiceSession.saving ? '正在保存…' : !ready ? '准备麦克风…' : voiceSession.live ? '正在听…' : '正在录音…';
  box.querySelector('.app-voice-text').textContent = text || (voiceSession.saving ? '' : ready ? '请说话' : '');
  box.classList.toggle('is-ready', ready);
  button?.classList.toggle('is-ready', ready);
  const tap = voiceSession.tap && !voiceSession.saving, clock = box.querySelector('.app-voice-clock');
  clock.hidden = !tap;
  const clockStart = voiceSession.nativeId ? voiceSession.recordingAt : voiceSession.startedAt;
  clock.textContent = tap ? '● ' + voiceClock(clockStart ? Date.now() - clockStart : 0) : '';
  box.querySelector('.app-voice-hint').textContent = tap ? '再点一下麦克风保存' : '松手保存 · 上滑取消';
  if (voiceSession.nativeId && ready) box.querySelector('.app-voice-hint').textContent += ' · 说完一两秒后出字';
  box.querySelector('.app-voice-hint').hidden = voiceSession.saving;
  box.querySelector('.app-voice-cancel').hidden = !tap;
  box.classList.toggle('is-tap', tap);
  box.classList.toggle('is-cancel', voiceSession.cancelling);
  button?.classList.toggle('is-recording', !voiceSession.saving);
  button?.classList.toggle('is-cancel', voiceSession.cancelling);
  button?.classList.toggle('is-tap', tap);
  button?.setAttribute('aria-label', tap ? '点一下保存录音' : '按住说话，或点一下开始录音、再点一下保存，存进碎碎念');
}

export function voiceClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(total / 60), sec = total % 60;
  return String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
}

function voiceStopAll(s) {
  try { if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop(); } catch {}
  try { s.channel?.close(); } catch {}
  try { s.peer?.close(); } catch {}
  try { s.stream?.getTracks().forEach(track => track.stop()); } catch {}
  clearTimeout(s.limit);
  clearInterval(s.tick);
}

function voiceCreateSession() {
  const s = {
    startedAt: Date.now(), order: [], parts: new Map(), finals: new Map(), chunks: [], live: false, failedLive: false,
    cancelling: false, saving: false, done: false, waiters: [],
    text() { return s.order.map(id => s.finals.get(id) ?? s.parts.get(id) ?? '').join('').trim(); },
  };
  return s;
}

function voiceOnEvent(s, raw) {
  let event; try { event = JSON.parse(raw); } catch { return; }
  const id = event.item_id;
  if (id && !s.order.includes(id) && /input_audio/.test(event.type || '')) s.order.push(id);
  if (event.type === 'conversation.item.input_audio_transcription.delta' && id) {
    s.parts.set(id, (s.parts.get(id) || '') + (event.delta || ''));
  } else if (event.type === 'conversation.item.input_audio_transcription.completed' && id) {
    s.finals.set(id, event.transcript || '');
  } else if (event.type === 'conversation.item.input_audio_transcription.failed' && id) {
    s.finals.set(id, s.parts.get(id) || '');
  } else return;
  if (voiceSession === s) voicePaint();
  s.waiters.splice(0).forEach(resolve => resolve());
}

async function voiceConnectLive(s, headers) {
  const peer = new RTCPeerConnection();
  s.peer = peer;
  peer.addTrack(s.stream.getAudioTracks()[0], s.stream);
  const channel = peer.createDataChannel('oai-events');
  s.channel = channel;
  channel.addEventListener('message', event => voiceOnEvent(s, event.data));
  const opened = new Promise((resolve, reject) => {
    channel.addEventListener('open', resolve, { once: true });
    setTimeout(() => reject(new Error('timeout')), 10000);
  });
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  const res = await fetch('/api/v1/speech/realtime', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/sdp', ...headers }, body: offer.sdp,
  });
  if (!res.ok) throw new Error('realtime ' + res.status);
  await peer.setRemoteDescription({ type: 'answer', sdp: await res.text() });
  await opened;
  if (s.done) return;
  s.live = true; s.liveAt = Date.now(); voicePaint();
}

function sendNativeRecord(s, action) {
  const detail = { type: 'native-record', action, id: s.nativeId };
  if (action === 'start') detail.maxMs = VOICE_TAP_MAX_MS;
  window.dispatchEvent(new CustomEvent('haoduoyu:native-record', { detail }));
}

function nativeReset(s, message, error = false) {
  voiceStopAll(s);
  voiceSession = null;
  voicePaint();
  toast(message, error);
}

async function onNativeRecord(event) {
  const s = voiceSession;
  if (!s?.nativeId || s.nativeId !== event?.id || s.received) return;
  if (event.event === 'started') {
    if (s.done || s.recordingAt) return;
    s.recordingAt = Date.now();
    haptic();
    voicePaint();
  } else if (event.event === 'error') {
    const messages = {
      permission: '请在手机设置里允许好多鱼使用麦克风，再试一次。',
      busy: '已经有一段录音了，请稍后再试。',
    };
    nativeReset(s, messages[event.code] || '录音失败，请再试一次。', true);
  } else if (event.event === 'canceled' || (event.event === 'finished' && s.discard)) {
    nativeReset(s, '录音已取消');
  } else if (event.event === 'finished') {
    s.received = true;
    s.done = true;
    s.saving = true;
    s.cancelling = false;
    voiceStopAll(s);
    voicePaint();
    let text;
    try {
      if (!event.base64) throw new Error('没有收到录音，请再试一次。');
      const bytes = Uint8Array.from(atob(event.base64), char => char.charCodeAt(0));
      const blob = new Blob([bytes], { type: 'audio/mp4' });
      const duration = Number.isFinite(event.durationMs) && event.durationMs > 0 ? event.durationMs : 'unknown';
      text = await voiceUpload(blob, { 'X-Audio-Duration-Ms': String(duration) });
    } catch (error) {
      nativeReset(s, error instanceof DOMException ? '录音读取失败，请再试一次。' : error.message, true);
      return;
    }
    await voiceSaveText(text);
  }
}

async function voiceStart(event) {
  if (voiceSession || !appVoiceAvailable()) return;
  const headers = voiceAuthHeaders();
  if (!state.me || !headers) { toast('请刷新页面后再试。', true); return; }
  const native = window.HaoduoyuApp?.nativeRecord === true;
  if (!native && !navigator.mediaDevices?.getUserMedia) { toast('这台手机暂不支持录音。', true); return; }
  const s = voiceCreateSession(); voiceSession = s;
  s.pointerY = event.clientY; s.pointerId = event.pointerId;
  if (native) {
    s.nativeId = crypto.randomUUID();
    window.__haoduoyuNativeRecord = onNativeRecord;
    voicePaint();
    sendNativeRecord(s, 'start');
    return;
  }
  haptic(); voicePaint();
  try {
    s.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    clearInterval(s.tick); voiceSession = null; voicePaint();
    toast('没拿到麦克风权限，请在手机设置里允许好多鱼使用麦克风。', true); return;
  }
  if (s.done) { voiceStopAll(s); return; }
  // A local recording runs alongside, so a failed live connection can still be transcribed once at the end.
  try {
    const mimeType = pickVoiceMimeType();
    s.recorder = new MediaRecorder(s.stream, { audioBitsPerSecond: VOICE_BITS, ...(mimeType ? { mimeType } : {}) });
    s.recorder.addEventListener('dataavailable', e => { if (e.data?.size) s.chunks.push(e.data); });
    s.recorder.start(1000);
    s.recordingAt = Date.now();
    haptic(); // 「可以说了」
  } catch {}
  if (!s.recordingAt) s.recordingAt = Date.now();
  voicePaint();
  voiceArmLimit(s);
  voiceConnectLive(s, headers).catch(() => { if (!s.done) { s.failedLive = true; if (voiceSession === s) voicePaint(); } });
}

function voiceWaitForFinals(s) {
  return new Promise(resolve => {
    const deadline = setTimeout(resolve, VOICE_FINAL_WAIT_MS);
    const check = () => {
      if (s.order.length && s.order.every(id => s.finals.has(id))) { clearTimeout(deadline); resolve(); }
      else s.waiters.push(check);
    };
    check();
  });
}

async function voiceTranscribeRecording(s) {
  if (s.recorder && s.recorder.state !== 'inactive') {
    await new Promise(resolve => { s.recorder.addEventListener('stop', resolve, { once: true }); s.recorder.stop(); });
  }
  if (!s.chunks.length) return '';
  const blob = new Blob(s.chunks, { type: s.recorder?.mimeType || 'audio/webm' });
  return voiceUpload(blob);
}

async function voiceUpload(blob, extraHeaders = {}) {
  const res = await fetch('/api/v1/speech/transcribe', {
    method: 'POST', credentials: 'same-origin',
    headers: { Accept: 'application/json', 'Content-Type': blob.type, ...extraHeaders, ...(voiceAuthHeaders() || {}) }, body: blob,
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok) throw new Error(payload?.error?.message || '语音识别失败，请稍后重试。');
  return String(payload?.data?.text ?? payload?.text ?? '').trim();
}

async function voiceFinish(cancel) {
  const s = voiceSession;
  if (!s || s.done) return;
  s.done = true;
  if (s.nativeId) {
    s.discard = cancel || !s.recordingAt;
    s.saving = !s.discard;
    clearInterval(s.tick);
    voicePaint();
    sendNativeRecord(s, s.discard ? 'cancel' : 'stop');
    return;
  }
  const tooShort = Date.now() - s.startedAt < VOICE_MIN_MS;
  if (cancel || tooShort || !s.stream) {
    voiceStopAll(s); voiceSession = null; voicePaint();
    if (tooShort && !cancel) toast('说得太短了，请再试一次。');
    return;
  }
  s.saving = true; voicePaint();
  let text = '';
  try {
    let liveText = '';
    if (s.live && s.channel?.readyState === 'open') {
      s.channel.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
      await voiceWaitForFinals(s);
      liveText = s.text();
    }
    // The live connection hears only what is said after it connects; the local recording has everything.
    const fromRecording = voiceUseRecording(s);
    if (fromRecording) {
      try { text = await voiceTranscribeRecording(s); } catch (error) { if (!liveText) throw error; }
    }
    if (!text) text = liveText;
    if (!text && !fromRecording) text = await voiceTranscribeRecording(s);
  } catch (error) {
    voiceStopAll(s); voiceSession = null; voicePaint();
    toast(error?.message || '语音识别失败，请稍后重试。', true); return;
  }
  voiceStopAll(s);
  await voiceSaveText(text);
}

async function voiceSaveText(text) {
  if (!text) { voiceSession = null; voicePaint(); toast('没有听清，请再说一次。', true); return; }
  try {
    await loadFloatingNotes();
    newFloatingNote(); editFloatingNote(text); await sendFloatingNote();
  } catch {
    voiceSession = null; voicePaint();
    toast('没存进去，请复制这段话再试：' + text, true); return;
  }
  voiceSession = null; voicePaint(); haptic();
  setDailyNotesRouteDate('');
  if (state.page !== 'notes') await navigate('notes');
  toast('已存进碎碎念');
}

function voiceOnMove(event) {
  const s = voiceSession;
  if (!s || s.done || s.tap || event.pointerId !== s.pointerId) return;
  const cancelling = s.pointerY - event.clientY > VOICE_CANCEL_DISTANCE;
  if (cancelling !== s.cancelling) { s.cancelling = cancelling; voicePaint(); }
}
/** True when the local recording began clearly before live text did, so the first words would be missing from it. */
export function voiceUseRecording(s) {
  if (!s.recorder || !s.recordingAt) return false;
  if (!s.live || !s.liveAt) return true;
  return s.liveAt - s.recordingAt > VOICE_LIVE_LATE_MS;
}
// A quick tap (released before VOICE_TAP_MS without sliding up) switches to tap mode: keep recording with a clock.
export function voiceIsTap(heldMs, cancelling, type) {
  return type === 'pointerup' && !cancelling && heldMs < VOICE_TAP_MS;
}
function voiceArmLimit(s) {
  clearTimeout(s.limit);
  s.limit = setTimeout(() => {
    if (voiceSession !== s) return;
    if (s.tap) toast('已录满 10 分钟，先存下这一段。');
    void voiceFinish(false);
  }, s.tap ? VOICE_TAP_MAX_MS : VOICE_MAX_MS);
}
function voiceEnterTap(s) {
  s.tap = true; s.cancelling = false;
  if (s.stream) voiceArmLimit(s); // otherwise voiceStart arms it once the microphone is ready
  s.tick = setInterval(() => { if (voiceSession === s) voicePaint(); }, 1000);
  voicePaint();
}
function voiceOnUp(event) {
  const s = voiceSession;
  if (!s || s.done || s.tap || event.pointerId !== s.pointerId) return;
  if (voiceIsTap(Date.now() - s.startedAt, s.cancelling, event.type)) { voiceEnterTap(s); return; }
  void voiceFinish(s.cancelling || event.type === 'pointercancel');
}
function voiceOnHidden() {
  // Leaving the App stops the microphone; keep what was already said.
  if (document.visibilityState === 'hidden' && !voiceSession?.nativeId && voiceSession?.tap && !voiceSession.done) void voiceFinish(false);
}

export function mountAppVoiceButton() {
  if (voiceMounted || !appVoiceAvailable() || typeof document === 'undefined') return;
  voiceMounted = true;
  const button = voiceEl('button', 'app-voice-button');
  button.id = 'app-voice-button'; button.type = 'button';
  button.setAttribute('aria-label', '按住说话，或点一下开始录音、再点一下保存，存进碎碎念');
  button.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true" fill="none" stroke="currentColor" '
    + 'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/>'
    + '<path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg>';
  button.addEventListener('pointerdown', event => {
    event.preventDefault();
    if (voiceSession?.tap && !voiceSession.done) { if (!voiceSession.nativeId) haptic(); void voiceFinish(false); return; }
    try { button.setPointerCapture(event.pointerId); } catch {}
    void voiceStart(event);
  });
  button.addEventListener('pointermove', voiceOnMove);
  button.addEventListener('pointerup', voiceOnUp);
  button.addEventListener('pointercancel', voiceOnUp);
  button.addEventListener('contextmenu', event => event.preventDefault());
  document.body.append(button);
  document.addEventListener('visibilitychange', voiceOnHidden);
  document.documentElement.classList.add('has-app-voice');
}

export function registerAppVoiceButton() {
  mountAppVoiceButton();
  window.addEventListener('haoduoyu-app-ready', mountAppVoiceButton);
}
