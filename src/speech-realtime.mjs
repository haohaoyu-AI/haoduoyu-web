import { fail } from './security.mjs';
import { storeFor } from './storage.mjs';
import { noteEditor } from './public-note-access.mjs';
import { dailyNotesOwner } from './daily-notes.mjs';
import { openaiReviewSettings } from './openai-review.mjs';

// App 说话大按钮 (2026-12-06, Claude): live speech-to-text while the person is still speaking.
// The phone sends its WebRTC offer here; the server forwards it to OpenAI with the server's own API key, so the key
// never reaches the phone. The answer comes back and audio then flows phone → OpenAI directly; transcript deltas
// arrive on the "oai-events" data channel. Nothing is saved here: the app saves the final text as a 碎碎念 itself.
const MAX_SDP_BYTES = 20000;
const REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_MODEL = 'gpt-live-transcribe';
const CALLS_URL = 'https://api.openai.com/v1/realtime/calls';

export function realtimeTranscriptionSession(env = {}) {
  const configured = typeof env.OPENAI_REALTIME_TRANSCRIBE_MODEL === 'string' ? env.OPENAI_REALTIME_TRANSCRIBE_MODEL.trim() : '';
  const model = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(configured) ? configured : DEFAULT_MODEL;
  // gpt-live-transcribe takes the plural languages list and no server VAD: the app commits when the button is let go.
  return { type: 'transcription', audio: { input: { transcription: { model, languages: ['zh'] } } } };
}

async function readSdp(request) {
  const text = await request.text();
  if (!text || new TextEncoder().encode(text).byteLength > MAX_SDP_BYTES || !text.startsWith('v=0')) {
    throw fail(400, 'VALIDATION_ERROR', '无效的语音连接请求');
  }
  return text;
}

/** POST /speech/realtime (body: SDP offer) → SDP answer from OpenAI. */
export async function handleSpeechRealtime(db, request, env, origin) {
  if (request.method !== 'POST') throw fail(404, 'NOT_FOUND', '接口不存在');
  if (new URL(request.url).search) throw fail(400, 'VALIDATION_ERROR', '不接受查询参数');
  // Same access rule as 碎碎念 writes and /speech/transcribe.
  const actor = await noteEditor(storeFor(db), request, dailyNotesOwner(env), env, 'speech', origin, { write: true });
  if (!actor) throw fail(401, 'UNAUTHORIZED', '请先登录');
  const contentType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/sdp') throw fail(415, 'UNSUPPORTED_MEDIA_TYPE', '请发送语音连接请求');
  const { key } = openaiReviewSettings(env);
  if (!key) throw fail(503, 'SPEECH_NOT_CONFIGURED', '实时转写尚未配置 OpenAI 密钥');
  const sdp = await readSdp(request);

  const form = new FormData();
  form.set('sdp', sdp);
  form.set('session', JSON.stringify(realtimeTranscriptionSession(env)));
  const fetchFn = typeof env?.SPEECH_FETCH === 'function' ? env.SPEECH_FETCH : fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let upstream;
  try {
    upstream = await fetchFn(CALLS_URL, {
      method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: controller.signal,
    });
  } catch {
    throw fail(502, 'SPEECH_UPSTREAM_FAILED', '实时转写暂时连不上，请稍后再试');
  } finally {
    clearTimeout(timer);
  }
  if (!upstream.ok) {
    await upstream.body?.cancel?.().catch(() => {});
    throw fail(502, 'SPEECH_UPSTREAM_FAILED', '实时转写暂时连不上，请稍后再试');
  }
  const answer = await upstream.text();
  if (!answer.startsWith('v=0')) throw fail(502, 'SPEECH_UPSTREAM_FAILED', '实时转写暂时连不上，请稍后再试');
  return new Response(answer, { status: 201, headers: { 'Content-Type': 'application/sdp', 'Cache-Control': 'no-store' } });
}
