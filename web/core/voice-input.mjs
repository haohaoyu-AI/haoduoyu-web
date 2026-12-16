import { $ } from './dom.mjs';
import { runtime, state } from './state.mjs';
import { toast } from '../ui/toast.mjs';

const MAX_RECORDING_MS = 55000;
const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

let activeSession = null;

function formatElapsed(ms) {
  const sec = Math.max(0, Math.min(55, Math.floor(ms / 1000)));
  return `00:${String(sec).padStart(2, '0')}`;
}

export function pickVoiceMimeType(recorderClass = typeof MediaRecorder === 'function' ? MediaRecorder : null) {
  if (!recorderClass || typeof recorderClass.isTypeSupported !== 'function') return '';
  return MIME_CANDIDATES.find(type => {
    try { return recorderClass.isTypeSupported(type); } catch { return false; }
  }) || '';
}

/** Inserts transcribed speech into an existing note or todo input while keeping cursor and maxlength safe. */
export function insertVoiceText(existingText, spokenText, { isTodo = false, selectionStart = null, selectionEnd = null, maxLength = null } = {}) {
  const base = String(existingText ?? '');
  let spoken = String(spokenText ?? '').trim();
  if (isTodo) spoken = spoken.replace(/。+$/, '');
  if (!spoken) return { value: base, cursor: base.length, empty: true };

  const validSelection = Number.isInteger(selectionStart) && Number.isInteger(selectionEnd) &&
    selectionStart >= 0 && selectionEnd >= selectionStart && selectionEnd <= base.length;
  const start = validSelection ? selectionStart : base.length;
  const end = validSelection ? selectionEnd : base.length;
  const before = base.slice(0, start);
  const after = base.slice(end);
  const needsSpace = Boolean(before && /[A-Za-z0-9]$/.test(before) && /^[A-Za-z0-9]/.test(spoken));
  const sep = needsSpace ? ' ' : '';

  let inserted = sep + spoken;
  if (Number.isInteger(maxLength) && maxLength > 0) {
    const budget = Math.max(0, maxLength - before.length - after.length);
    if (inserted.length > budget) inserted = inserted.slice(0, budget);
  }
  const value = before + inserted + after;
  const cursor = before.length + inserted.length;
  return { value, cursor, empty: false };
}

function stopTracks(stream) {
  try {
    stream?.getTracks?.().forEach(track => {
      try { track.stop(); } catch {}
    });
  } catch {}
}

function restoreButton(session) {
  const { button } = session;
  if (!button) return;
  button.classList.remove('is-recording', 'is-transcribing');
  button.removeAttribute('aria-pressed');
  button.disabled = false;
  if (button.dataset.voiceIdleHtml !== undefined) {
    button.innerHTML = button.dataset.voiceIdleHtml;
    delete button.dataset.voiceIdleHtml;
  }
  button.setAttribute('aria-label', '语音转文字');
  button.title = '点击说话，自动转文字';
}

function paintRecordingButton(session) {
  const { button, startedAt, targetType } = session;
  if (!button?.isConnected) return;
  const time = formatElapsed(Date.now() - startedAt);
  button.classList.add('is-recording');
  button.classList.remove('is-transcribing');
  button.setAttribute('aria-pressed', 'true');
  button.setAttribute('aria-label', `停止录音（${time}）`);
  button.title = '点击停止录音并转文字';
  button.innerHTML = `<span class="voice-dot" aria-hidden="true"></span><span>${targetType === 'todo' ? time : `停止 ${time}`}</span>`;
}

function paintTranscribingButton(session) {
  const { button, targetType } = session;
  if (!button?.isConnected) return;
  button.classList.remove('is-recording');
  button.classList.add('is-transcribing');
  button.disabled = true;
  button.setAttribute('aria-label', '正在识别语音');
  button.innerHTML = `<span>${targetType === 'todo' ? '识别中' : '识别中…'}</span>`;
}

function clearTimers(session) {
  if (session.timerId) { clearInterval(session.timerId); session.timerId = null; }
  if (session.maxTimerId) { clearTimeout(session.maxTimerId); session.maxTimerId = null; }
}

function resolveVoiceTarget(button, targetType) {
  if (targetType === 'todo') return $('#todo-text');
  return button?.closest?.('.note-entry')?.querySelector?.('textarea[data-note-entry-editor]') ||
    $('textarea[data-note-entry-editor]');
}

/** Cancels and releases any active voice recording (used on route navigation or logout). */
export function stopActiveVoiceRecording() {
  const session = activeSession;
  if (!session) return;
  session.cancelled = true;
  clearTimers(session);
  stopTracks(session.stream);
  try {
    if (session.recorder && session.recorder.state !== 'inactive') session.recorder.stop();
  } catch {}
  restoreButton(session);
  if (activeSession === session) activeSession = null;
}

function finishRecording(session) {
  if (session.stopping || session.cancelled) return;
  session.stopping = true;
  clearTimers(session);
  try {
    if (session.recorder && session.recorder.state !== 'inactive') {
      session.recorder.stop();
      return;
    }
  } catch {}
  stopTracks(session.stream);
  restoreButton(session);
  if (activeSession === session) activeSession = null;
}

async function transcribeAndApply(session, blob) {
  if (session.cancelled) return;
  if (!blob || !blob.size) {
    toast('没有录到声音，请重试。', true);
    return;
  }
  session.transcribing = true;
  paintTranscribingButton(session);
  const csrf = state.me?.csrfToken;
  const isPublic = Boolean(state.me?.publicBusiness);
  if (!csrf && !isPublic) {
    toast('请刷新页面后再试。', true);
    return;
  }
  const authHeaders = isPublic ? { 'X-Public-Business': '1' } : { 'X-CSRF-Token': csrf };
  let res;
  try {
    res = await fetch('/api/v1/speech/transcribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': blob.type || session.mimeType || 'audio/webm',
        ...authHeaders,
      },
      body: blob,
    });
  } catch {
    toast('暂时无法连接网站，请检查网络后重试。', true);
    return;
  }
  let payload = null;
  try { payload = await res.json(); } catch {}
  if (session.cancelled) return;
  if (!res.ok) {
    const fallback = res.status === 401 || res.status === 403
      ? '没有权限使用语音，请刷新页面后再试。'
      : res.status === 503
        ? '语音转文字服务尚未配置密钥。'
        : '语音识别失败，请稍后重试。';
    toast(payload?.error?.message || fallback, true);
    return;
  }
  const spoken = payload?.data?.text || '';
  if (!spoken.trim()) {
    toast('没有听清说话内容，请重试。', true);
    return;
  }
  const target = session.targetEl?.isConnected ? session.targetEl : resolveVoiceTarget(session.button, session.targetType);
  if (!target || target.disabled || target.readOnly) {
    toast('输入框已关闭，请重新打开后再试。', true);
    return;
  }
  const maxLength = target.maxLength > 0 ? target.maxLength : session.targetType === 'todo' ? 500 : null;
  const result = insertVoiceText(target.value, spoken, {
    isTodo: session.targetType === 'todo',
    selectionStart: session.selectionStart,
    selectionEnd: session.selectionEnd,
    maxLength,
  });
  if (result.empty) {
    toast('没有听清说话内容，请重试。', true);
    return;
  }
  target.value = result.value;
  try { target.focus(); target.setSelectionRange(result.cursor, result.cursor); } catch {}
  target.dispatchEvent(new Event('input', { bubbles: true }));
  toast('已填入语音文字');
}

function micErrorMessage(error) {
  const name = error?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return '请允许浏览器使用麦克风权限后再试。';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '未检测到可用的麦克风设备。';
  if (name === 'NotReadableError' || name === 'TrackStartError') return '麦克风正被其他应用占用，请稍后重试。';
  return '无法启动录音，请检查麦克风或使用 HTTPS 访问。';
}

function createRecorder(stream, mimeType) {
  const opts = [];
  if (mimeType) {
    opts.push({ mimeType, audioBitsPerSecond: 32000 }, { mimeType });
  }
  opts.push({ audioBitsPerSecond: 32000 }, {});
  for (const option of opts) {
    try { return new MediaRecorder(stream, option); } catch {}
  }
  throw new Error('RECORDER_INIT_FAILED');
}

function bindRecorderSession(session) {
  const { recorder, stream } = session;
  session.timerId = setInterval(() => paintRecordingButton(session), 500);
  session.maxTimerId = setTimeout(() => finishRecording(session), MAX_RECORDING_MS);
  recorder.ondataavailable = event => {
    if (event.data && event.data.size > 0) session.chunks.push(event.data);
  };
  recorder.onerror = () => {
    clearTimers(session);
    stopTracks(stream);
    restoreButton(session);
    if (activeSession === session) activeSession = null;
    toast('录音过程中发生异常，请重试。', true);
  };
  recorder.onstop = async () => {
    clearTimers(session);
    stopTracks(stream);
    try {
      if (!session.cancelled) {
        const blob = new Blob(session.chunks, { type: recorder.mimeType || session.mimeType || 'audio/webm' });
        await transcribeAndApply(session, blob);
      }
    } finally {
      restoreButton(session);
      if (activeSession === session) activeSession = null;
    }
  };
  try {
    recorder.start(250);
  } catch {
    clearTimers(session);
    stopTracks(stream);
    restoreButton(session);
    if (activeSession === session) activeSession = null;
    toast('无法开始录音，请重试。', true);
  }
}

/** Toggles microphone recording and Google Speech-to-Text V2 transcription for notes or todos. */
export async function toggleVoiceInput(button) {
  if (!button) return;
  if (!state.me || (!state.me.publicBusiness && !state.me.csrfToken)) {
    toast(runtime.booting ? '正在连接网站，请过几秒再按。' : '请刷新页面后再试。', true);
    return;
  }
  if (activeSession) {
    if (activeSession.button === button) {
      if (!activeSession.transcribing) finishRecording(activeSession);
      return;
    }
    stopActiveVoiceRecording();
  }
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder !== 'function') {
    toast('当前浏览器不支持录音功能，请升级浏览器或在 HTTPS 下使用。', true);
    return;
  }
  const targetType = button.dataset.voiceTarget === 'todo' ? 'todo' : 'note';
  const targetEl = resolveVoiceTarget(button, targetType);
  if (!targetEl || targetEl.disabled || targetEl.readOnly) {
    toast('请先打开输入框再开始语音输入。', true);
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    toast(micErrorMessage(error), true);
    return;
  }
  const mimeType = pickVoiceMimeType();
  let recorder;
  try {
    recorder = createRecorder(stream, mimeType);
  } catch {
    stopTracks(stream);
    toast('当前浏览器无法初始化录音组件。', true);
    return;
  }
  const session = {
    button,
    targetType,
    targetEl,
    selectionStart: Number.isInteger(targetEl.selectionStart) ? targetEl.selectionStart : null,
    selectionEnd: Number.isInteger(targetEl.selectionEnd) ? targetEl.selectionEnd : null,
    stream,
    recorder,
    mimeType: recorder.mimeType || mimeType || 'audio/webm',
    chunks: [],
    startedAt: Date.now(),
    timerId: null,
    maxTimerId: null,
    stopping: false,
    transcribing: false,
    cancelled: false,
  };
  button.dataset.voiceIdleHtml = button.innerHTML;
  activeSession = session;
  paintRecordingButton(session);
  bindRecorderSession(session);
}
