import { state } from './core/state.mjs';
import { nativePcmStream } from './core/native-record-pcm.mjs';
import { nativeRecordStorage } from './core/native-record-storage.mjs';
import { dailyNotesToday, setDailyNotesRouteDate } from './core/daily-notes-state.mjs';
import { navigate } from './controller.mjs';
import { saveRecordedNote, editFloatingNote, loadFloatingNotes, newFloatingNote, sendFloatingNote } from './daily-notes-controller.mjs';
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
const nativeStreams = new Map();
const recordings = new Map(), nativeBusy = new Set(), nativeFailures = new Map();
const SHORT_RECORDING_MS = 55000;
// 2026-12-08 (Claude, App 5.2.7): the App's caption microphone starts just after the whole recording. If it began
// more than this much later, the live text may miss the first words, so the whole recording is transcribed instead.
const NATIVE_LIVE_LATE_MS = 500, LIVE_CONNECT_MS = 10000, LIVE_DIAGNOSTICS_KEY = 'haoduoyu:voice-live';
const shortMessage = '说得太短了，请再试一次。';
const voiceOwner = () => state.me?.id ? JSON.stringify([state.me.id, !!state.me.publicBusiness]) : '';
let voiceSession = null, voiceMounted = false;

export function appVoiceAvailable() {
  return typeof window !== 'undefined' && typeof window.HaoduoyuApp?.version === 'string';
}

function hasNativeRecording() {
  return window.HaoduoyuApp?.nativeRecord === true || window.HaoduoyuApp?.nativeRecordStream === true;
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
  if (hasNativeRecording()) paintNativeUploads();
  const box = voiceOverlay(), button = document.getElementById('app-voice-button');
  if (!voiceSession) {
    box.hidden = true; button?.classList.remove('is-recording', 'is-cancel', 'is-tap', 'is-ready');
    button?.setAttribute('aria-label', '按住说话，或点一下开始录音、再点一下保存，存进碎碎念');
    return;
  }
  box.hidden = false;
  // 2026-12-07: speech is kept from the moment the microphone records, so 「请说话」 shows only then (with a buzz).
  const ready = !!voiceSession.recordingAt;
  box.classList.toggle('is-ready', ready);
  button?.classList.toggle('is-ready', ready);
  // A real boolean: classList.toggle(name, undefined) flips the class on every repaint (the button flickered red while held).
  const tap = Boolean(voiceSession.tap && !voiceSession.saving), clock = box.querySelector('.app-voice-clock');
  clock.hidden = !tap;
  const clockStart = voiceSession.nativeId ? voiceSession.recordingAt : voiceSession.startedAt;
  clock.textContent = tap ? '● ' + voiceClock(clockStart ? Date.now() - clockStart : 0) : '';
  // 2026-12-08 (Claude): one hint sentence only; the line below it holds nothing but the words heard so far.
  box.querySelector('.app-voice-state').textContent = voiceHint(voiceSession, ready, tap);
  box.querySelector('.app-voice-text').textContent = voiceSession.text();
  box.querySelector('.app-voice-hint').hidden = true;
  box.querySelector('.app-voice-cancel').hidden = !tap;
  box.classList.toggle('is-tap', tap);
  box.classList.toggle('is-cancel', voiceSession.cancelling);
  button?.classList.toggle('is-recording', !voiceSession.saving);
  button?.classList.toggle('is-cancel', voiceSession.cancelling);
  button?.classList.toggle('is-tap', tap);
  button?.setAttribute('aria-label', tap ? '点一下保存录音' : '按住说话，或点一下开始录音、再点一下保存，存进碎碎念');
}

/** The single hint line. A failed live connection names its reason code so a screenshot is enough to diagnose it. */
export function voiceHint(s, ready, tap) {
  if (s.cancelling) return '松手取消';
  if (s.saving) return '正在保存…';
  if (!ready) return '准备麦克风…';
  if (s.failedLive && s.liveReason) return `字幕没连上（${s.liveReason}），${tap ? '再点一下保存' : '松手保存'}并转成文字`;
  if (s.failedLive || (s.nativeId && !s.streamRequested)) return `正在录音，${tap ? '再点一下保存' : '松手保存'}并转成文字`;
  return (s.live ? '正在听，' : '请说话，') + (tap ? '再点一下保存' : '松手保存 · 上滑取消');
}

/** The last live-caption attempt, for chrome://inspect: reason code, step and timings only, never words. */
function noteLive(s, outcome) {
  const info = { at: new Date().toISOString(), outcome, reason: s.liveReason || null, session: s.liveSession || null,
    connectMs: s.liveConnectMs ?? null, detail: s.liveDetail || null, app: window.HaoduoyuApp?.version || null };
  window.__haoduoyuVoiceLive = info;
  try { localStorage.setItem(LIVE_DIAGNOSTICS_KEY, JSON.stringify(info)); } catch { /* Diagnostics are optional. */ }
}

const liveFailure = reason => Object.assign(new Error('live ' + reason), { reason });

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
  if (s.streamRequested && ['error', 'conversation.item.input_audio_transcription.failed'].includes(event.type)) {
    const code = event.error?.code;
    if (typeof code === 'string' && /^[a-z0-9_.]{1,64}$/.test(code)) s.liveDetail = { ...s.liveDetail, peerError: code };
    closeNativeStream(s, event.type === 'error' ? 'E1' : 'E2'); return;
  }
  const id = event.item_id;
  if (id && !s.order.includes(id) && /input_audio/.test(event.type || '')) s.order.push(id);
  if (event.type === 'conversation.item.input_audio_transcription.delta' && id) {
    s.parts.set(id, (s.parts.get(id) || '') + (event.delta || ''));
  } else if (event.type === 'conversation.item.input_audio_transcription.completed' && id) {
    s.finals.set(id, event.transcript || '');
    if (s.finalNative && s.order.every(item => s.finals.has(item))) s.finalNative(s.text());
  } else if (event.type === 'conversation.item.input_audio_transcription.failed' && id) {
    s.finals.set(id, s.parts.get(id) || '');
  } else return;
  // Words already shown stay with the recording, in case the whole-recording transcription hears nothing.
  const row = s.nativeId && recordings.get(s.nativeId);
  if (row && !row.saved) row.draft = s.text();
  if (voiceSession === s) voicePaint();
  s.waiters.splice(0).forEach(resolve => resolve());
}

// Reason codes (2026-12-08, Claude): H = this site answered an error without detail, S/C = the site could not reach OpenAI
// (key step / call step, with OpenAI's status), N = no answer from the site, R = unusable answer, D = data channel,
// P = peer connection, E = OpenAI error event, A = Web Audio on the phone, M = the App's caption microphone, T = timeout.
async function voiceConnectLive(s, headers) {
  const begun = Date.now();
  const peer = new RTCPeerConnection();
  s.peer = peer;
  peer.addTrack(s.stream.getAudioTracks()[0], s.stream);
  const channel = peer.createDataChannel('oai-events');
  s.channel = channel;
  channel.addEventListener('message', event => voiceOnEvent(s, event.data));
  if (s.streamRequested) {
    channel.addEventListener('close', () => closeNativeStream(s, 'D2'));
    channel.addEventListener('error', () => closeNativeStream(s, 'D2'));
    peer.addEventListener('connectionstatechange', () => {
      if (['failed', 'disconnected', 'closed'].includes(peer.connectionState)) closeNativeStream(s, 'P1');
    });
  }
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  let res;
  try {
    res = await fetch('/api/v1/speech/realtime', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/sdp', ...headers }, body: offer.sdp,
      signal: s.liveAbort?.signal,
    });
  } catch { throw liveFailure(s.liveAbort?.signal?.aborted ? 'T1' : 'N1'); }
  s.liveSession = res.headers?.get?.('X-Haoduoyu-Speech-Session') || '';
  if (!res.ok) {
    const error = (await res.json?.().catch(() => null))?.error;
    s.liveDetail = { status: res.status, stage: error?.stage, upstream: error?.upstream };
    throw liveFailure(/^[A-Z][0-9]{1,3}$/.test(error?.reason || '') ? error.reason : 'H' + res.status);
  }
  try { await peer.setRemoteDescription({ type: 'answer', sdp: await res.text() }); }
  catch { throw liveFailure('R1'); }
  if (channel.readyState !== 'open') await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(liveFailure('D1')), 10000);
    channel.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
  s.liveConnectMs = Date.now() - begun;
  if (s.streamRequested || s.done || s.failedLive) return;
  s.live = true; s.liveAt = Date.now(); noteLive(s, 'connected'); voicePaint();
}

function sendNativeRecord(id, action, stream = false) {
  const detail = { type: 'native-record', action, id };
  if (action === 'start') detail.maxMs = VOICE_TAP_MAX_MS;
  if (stream) detail.stream = true;
  window.dispatchEvent(new CustomEvent('haoduoyu:native-record', { detail }));
}

function closeNativeStream(s, reason = '') {
  if (nativeStreams.get(s.nativeId) !== s) return;
  nativeStreams.delete(s.nativeId);
  clearTimeout(s.streamTimeout);
  clearTimeout(s.contextTimer);
  clearTimeout(s.liveDeadline);
  if (reason && !s.finishing && !s.done) {
    // Shown in the hint while recording goes on; the App stops its caption microphone and keeps the whole recording.
    s.liveReason = reason;
    noteLive(s, 'failed');
    if (s.recordingAt) sendNativeRecord(s.nativeId, 'stream-off');
  }
  s.failedLive = true;
  s.live = false;
  s.finalNative?.('');
  s.liveAbort?.abort();
  s.channel?.close();
  s.peer?.close();
  s.pcm?.close();
  if (voiceSession === s) voicePaint();
}

function syncNativePlayback(s) {
  if (nativeStreams.get(s.nativeId) !== s) return;
  if (!s.pcm.running) {
    if (s.live) { closeNativeStream(s, 'A5'); return; }
    s.contextTimer ??= setTimeout(() => {
      if (!s.pcm.running) closeNativeStream(s, 'A2');
    }, 1000);
    return;
  }
  clearTimeout(s.contextTimer);
  s.contextTimer = null;
  if (s.connected && !s.done && !s.live) {
    s.pcm.play();
    s.live = true;
    noteLive(s, 'connected');
    voicePaint();
  }
}

function prepareNativeStream(s) {
  if (s.pcm || nativeStreams.get(s.nativeId) !== s) return;
  try {
    s.pcm = nativePcmStream(() => syncNativePlayback(s));
    s.pcm.resume();
    syncNativePlayback(s);
  } catch { closeNativeStream(s, 'A1'); }
}

async function startNativeLive(s) {
  prepareNativeStream(s);
  if (!s.pcm || s.failedLive || s.liveAbort) return;
  s.liveAbort = new AbortController();
  s.liveDeadline = setTimeout(() => closeNativeStream(s, 'T1'), LIVE_CONNECT_MS);
  try {
    s.stream = s.pcm.stream;
    await Promise.all([s.pcm.attach().catch(() => { throw liveFailure('A3'); }), voiceConnectLive(s, voiceAuthHeaders())]);
    s.connected = true;
    syncNativePlayback(s);
  } catch (error) { closeNativeStream(s, error?.reason || 'N1'); } finally { clearTimeout(s.liveDeadline); }
}

function liveStartedLate({durationMs, totalSamples}) {
  return Number.isFinite(durationMs) && Number.isFinite(totalSamples) && durationMs - totalSamples / 16 > NATIVE_LIVE_LATE_MS;
}

async function finishNativeLive(s, event) {
  try {
    if (!s.live || event.streamInterrupted === true || liveStartedLate(event) || document.hidden || !await s.pcm.complete(event)) return '';
    // Let the last rendered audio packet reach the peer before committing the turn.
    await new Promise(resolve => setTimeout(resolve, 150));
    if (s.channel.readyState !== 'open' || s.failedLive || document.hidden) return '';
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(''), VOICE_FINAL_WAIT_MS);
      s.finalNative = text => { clearTimeout(timer); resolve(text); };
      try { s.channel.send(JSON.stringify({type:'input_audio_buffer.commit'})); }
      catch (error) { clearTimeout(timer); reject(error); }
    });
  } catch { return ''; }
  finally { if (s) closeNativeStream(s); }
}

function nativeRelease(s) {
  clearTimeout(s.limit);
  clearInterval(s.tick);
  if (voiceSession === s) voiceSession = null;
  voicePaint();
}

function forgetNative(id) {
  recordings.delete(id);
  void nativeRecordStorage('delete', id).catch(() => {});
}

function cancelNative(s, message) {
  closeNativeStream(s);
  forgetNative(s.nativeId);
  nativeRelease(s);
  sendNativeRecord(s.nativeId, 'cancel');
  toast(message);
}

function transcriptionHint(duration) {
  return Number.isFinite(duration) && duration <= SHORT_RECORDING_MS ? '说完一两秒后出字' : '录音较长，转文字要稍等一会儿';
}

function paintNativeUploads() {
  const owner = voiceOwner();
  const rows = [...recordings.values()].filter(row => row.owner === owner && (row.awaitingAudio || row.blob));
  const failed = rows.find(row => nativeFailures.has(row.id));
  let panel = document.getElementById('app-voice-uploads');
  if (!panel && !rows.length) return;
  if (!panel) {
    panel = voiceEl('div', 'app-voice-overlay');
    panel.id = 'app-voice-uploads';
    panel.setAttribute('role', 'status');
    document.body.append(panel);
  }
  panel.hidden = !!voiceSession || !rows.length;
  panel.replaceChildren();
  if (panel.hidden) return;
  if (rows.some(row => row.awaitingAudio)) { panel.append(voiceEl('p', 'app-voice-state', '正在保存录音…')); return; }
  if (!failed) { panel.append(voiceEl('p', 'app-voice-state', transcriptionHint(rows.at(-1).duration))); return; }
  const message = nativeFailures.get(failed.id);
  if (message) panel.append(voiceEl('p', 'app-voice-state', message));
  const retry = voiceEl('button', 'btn primary app-voice-retry', '点这里重试');
  retry.type = 'button';
  retry.onclick = () => void processNative(failed.id);
  panel.append(retry);
}

async function persistNative(row) {
  recordings.set(row.id, row);
  // Android retains its copy until ack even when browser storage is full.
  await nativeRecordStorage('put', row).catch(() => {});
}

async function processNative(id, event, liveText) {
  if (nativeBusy.has(id)) return;
  nativeBusy.add(id);
  let row;
  try {
    row = recordings.get(id) || await nativeRecordStorage('get', id).catch(() => null);
    if (!row) return;
    delete row.awaitingAudio;
    if (row.saved) { sendNativeRecord(id, 'ack'); return; }
    if (!row.blob && event?.base64) {
      const decoded = atob(event.base64), bytes = new Uint8Array(decoded.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i);
      row.blob = new Blob([bytes], { type: 'audio/mp4' });
      row.duration = Number.isFinite(event.durationMs) && event.durationMs > 0 ? event.durationMs : 'unknown';
      await persistNative(row);
      if (liveText) {
        row.text = await liveText;
        if (row.text) await persistNative(row);
      }
    }
    if (!row.blob || !row.owner || document.hidden || row.owner !== voiceOwner()) return;
    nativeFailures.delete(id);
    paintNativeUploads();
    if (!row.text) {
      row.text = await voiceUpload(row.blob, { 'X-Audio-Duration-Ms': String(row.duration) }) || row.draft || '';
      if (!row.text) throw new Error('没有听清录音内容。');
      await persistNative(row);
    }
    if (document.hidden || row.owner !== voiceOwner()) return;
    if (!row.date) { row.date = dailyNotesToday(); await persistNative(row); }
    if (document.hidden || row.owner !== voiceOwner()) return;
    await saveRecordedNote(row.id, row.text, row.date);
    await persistNative({ id, owner: row.owner, saved: true });
    sendNativeRecord(id, 'ack');
    haptic();
    toast('已存进碎碎念');
    setDailyNotesRouteDate('');
    if (state.page !== 'notes') await navigate('notes');
  } catch (error) {
    if (row?.blob && !recordings.get(id)?.saved) {
      if (error.code === 'NOTES_TODAY_ONLY') { delete row.date; await persistNative(row); }
      nativeFailures.set(id, /[㐀-鿿]/u.test(error.message) ? error.message : '录音还在，可以稍后再试。');
    } else if (!row?.blob) toast('录音读取失败，请返回 App 再试一次。', true);
  } finally {
    nativeBusy.delete(id);
    paintNativeUploads();
  }
}

async function resumeNative() {
  const owner = voiceOwner();
  if (!owner || document.hidden) return;
  const stored = await nativeRecordStorage('list', owner).catch(() => []);
  if (owner !== voiceOwner()) return;
  for (const row of stored) if (row.blob && !recordings.has(row.id)) recordings.set(row.id, row);
  for (const row of recordings.values()) if (row.owner === owner && row.blob) await processNative(row.id);
  paintNativeUploads();
}

async function onNativeRecord(event) {
  if (!event?.id) return;
  const s = voiceSession?.nativeId === event.id ? voiceSession : null;
  const active = nativeStreams.get(event.id);
  if (event.event === 'chunk') {
    if (active?.recordingAt && !active.finishing) {
      try { active.pcm.push(event); } catch { closeNativeStream(active, 'A4'); }
    }
    return;
  }
  if (event.event === 'stream-error') {
    if (active) closeNativeStream(active, /^M[0-9]$/.test(event.code || '') ? event.code : 'M9');
    return;
  }
  if (event.event === 'finished') {
    if (active?.finishing) return;
    if (active) { active.finishing = true; clearTimeout(active.streamTimeout); }
    if (s) { s.done = true; nativeRelease(s); }
    return processNative(event.id, event, active && finishNativeLive(active, event));
  }
  if (event.event === 'started' && s && !s.recordingAt) {
    clearTimeout(s.limit);
    s.recordingAt = Date.now();
    s.limit = setTimeout(() => { if (voiceSession === s) voicePaint(); }, SHORT_RECORDING_MS + 1);
    haptic();
    voicePaint();
    if (active) void startNativeLive(active);
    // Captions already failed before Android answered: let it skip the caption microphone.
    else if (s.streamRequested) sendNativeRecord(s.nativeId, 'stream-off');
  } else if (event.event === 'error' || event.event === 'canceled') {
    if (active) closeNativeStream(active);
    if (!s && !recordings.has(event.id)) return;
    if (recordings.get(event.id)?.blob || recordings.get(event.id)?.saved) return;
    if (s) nativeRelease(s);
    forgetNative(event.id);
    paintNativeUploads();
    const messages = { short: shortMessage, permission: '请在手机设置里允许好多鱼使用麦克风，再试一次。', busy: '已经有一段录音了，请稍后再试。' };
    toast(event.event === 'canceled' ? '录音已取消' : messages[event.code] || '录音失败，请再试一次。', event.event === 'error');
  }
}

async function voiceStart(event) {
  if (voiceSession || !appVoiceAvailable()) return;
  const headers = voiceAuthHeaders();
  if (!state.me || !headers) { toast('请刷新页面后再试。', true); return; }
  const native = hasNativeRecording();
  if (!native && !navigator.mediaDevices?.getUserMedia) { toast('这台手机暂不支持录音。', true); return; }
  const s = voiceCreateSession(); voiceSession = s;
  s.pointerY = event.clientY; s.pointerId = event.pointerId;
  if (native) {
    s.nativeId = crypto.randomUUID();
    window.__haoduoyuNativeRecord = onNativeRecord;
    voicePaint();
    const row = { id: s.nativeId, owner: voiceOwner() };
    void persistNative(row);
    s.limit = setTimeout(() => cancelNative(s, '麦克风还没准备好，请再按一次。'), 2000);
    s.streamRequested = window.HaoduoyuApp.nativeRecordStream === true;
    if (s.streamRequested) nativeStreams.set(s.nativeId, s);
    sendNativeRecord(s.nativeId, 'start', s.streamRequested);
    // Unlock Web Audio during the gesture, after Android has received the microphone command, and connect the
    // live captions right away: the App queues its audio until the connection is up.
    if (s.streamRequested) void startNativeLive(s);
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
  voiceConnectLive(s, headers).catch(error => {
    if (s.done) return;
    s.failedLive = true; s.liveReason = error?.reason || 'N1'; noteLive(s, 'failed');
    if (voiceSession === s) voicePaint();
  });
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
  }).catch(() => { throw new Error('录音没传上去，请检查网络后重试。'); });
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const reason = payload?.error?.message;
    throw new Error(typeof reason === 'string' && /[㐀-鿿]/u.test(reason) ? reason : '语音识别失败，请稍后重试。');
  }
  return String(payload?.data?.text ?? payload?.text ?? '').trim();
}

async function voiceFinish(cancel) {
  const s = voiceSession;
  if (!s || s.done) return;
  s.done = true;
  if (s.nativeId) {
    if (cancel || !s.recordingAt || Date.now() - s.recordingAt < VOICE_MIN_MS) {
      cancelNative(s, cancel ? '录音已取消' : s.recordingAt ? shortMessage : '麦克风还没准备好，请再按一次。');
    } else {
      recordings.get(s.nativeId).awaitingAudio = true;
      if (nativeStreams.has(s.nativeId)) {
        if (s.live && s.pcm.canDrain) s.streamTimeout = setTimeout(() => closeNativeStream(s), 10000);
        else closeNativeStream(s);
      }
      nativeRelease(s);
      sendNativeRecord(s.nativeId, 'stop');
    }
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
  if (s.stream && !s.nativeId) voiceArmLimit(s); // otherwise voiceStart arms it once the microphone is ready
  s.tick = setInterval(() => { if (voiceSession === s) voicePaint(); }, 1000);
  voicePaint();
}
function voiceOnUp(event) {
  const s = voiceSession;
  if (!s || s.done || s.tap || event.pointerId !== s.pointerId) return;
  s.pcm?.resume();
  if (voiceIsTap(Date.now() - s.startedAt, s.cancelling, event.type)) { voiceEnterTap(s); return; }
  void voiceFinish(s.cancelling || event.type === 'pointercancel');
}
function voiceOnHidden() {
  if (document.hidden) for (const stream of nativeStreams.values()) closeNativeStream(stream, 'V1');
  // Leaving the App stops the microphone; keep what was already said.
  if (document.visibilityState === 'hidden' && !voiceSession?.nativeId && voiceSession?.tap && !voiceSession.done) void voiceFinish(false);
}

export function mountAppVoiceButton() {
  if (voiceMounted || !appVoiceAvailable() || typeof document === 'undefined') return;
  voiceMounted = true;
  if (hasNativeRecording()) {
    window.__haoduoyuNativeRecord = onNativeRecord;
    window.addEventListener('haoduoyu:session-ready', resumeNative);
    document.addEventListener('visibilitychange', resumeNative);
    void resumeNative();
  }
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
