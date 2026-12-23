import { fail } from './security.mjs';
import { storeFor } from './storage.mjs';
import { noteEditor } from './public-note-access.mjs';
import { dailyNotesOwner } from './daily-notes.mjs';
import {withKeys,unreachable} from './ai-keys.mjs';
import {speechWords,wordsLine} from './speech-extras.mjs';

// App 说话大按钮 (2026-12-06, Claude): live speech-to-text while the person is still speaking.
// The phone sends its WebRTC offer here and gets OpenAI's answer back; audio then flows phone → OpenAI directly and
// transcript events arrive on the "oai-events" data channel. Nothing is saved here: the app saves the final text itself.
//
// 2026-12-08 (Claude, App 5.2.7): OpenAI documents WebRTC transcription as two steps. The server first creates a
// short-lived key bound to a transcription session (/v1/realtime/client_secrets), then posts the phone's offer to
// /v1/realtime/calls with that key. Sending the session and offer together, as before, is documented only for
// conversation sessions, and production answered every phone with 502. Both keys stay on the server.
// A failure answers 502 with a short reason the app shows in its one-line hint: S = key step, C = call step, followed
// by OpenAI's HTTP status (0 = no answer, 1 = unreadable answer). Diagnostics include only a bounded, sanitized error excerpt.
const MAX_SDP_BYTES = 20000;
const REQUEST_TIMEOUT_MS = 9000; // the app gives the whole connection 10 seconds
const DEFAULT_MODEL = 'gpt-4o-mini-transcribe';
const SECRETS_URL = 'https://api.openai.com/v1/realtime/client_secrets';
const CALLS_URL = 'https://api.openai.com/v1/realtime/calls';
const UPSTREAM_MESSAGE = '实时转写暂时连不上，请稍后再试';
// 2026-12-09 (Claude): with language 'zh' alone, gpt-4o-mini-transcribe wrote 7 of 24 caption pieces in traditional
// characters on production (天氣, 一個小時) and misheard two words (浇水 → 交, 她 → 他). The 4o models take free text
// here: it asks for simplified characters and says what is being dictated. It reaches the captions and, when they
// connected on time, the saved text; recordings transcribed as a whole file are unaffected.
export const REALTIME_TRANSCRIBE_PROMPT = '简体中文普通话口述记录（待办、提醒、生活碎碎念）。请用简体字和中文标点，按原话转写。';

export function realtimeTranscriptionSession(env = {}, { minimal = false, words = [] } = {}) {
  const configured = typeof env.OPENAI_REALTIME_TRANSCRIBE_MODEL === 'string' ? env.OPENAI_REALTIME_TRANSCRIBE_MODEL.trim() : '';
  const model = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(configured) ? configured : DEFAULT_MODEL;
  // The documented minimum, used once if OpenAI rejects the fuller description below.
  if (minimal) return { type: 'transcription', audio: { input: { transcription: { model } } } };
  // 4o transcribes committed turns. Commit on pauses so captions can arrive before the user stops recording.
  if (model === DEFAULT_MODEL) {
    return { type: 'transcription', audio: { input: { transcription: { model, language: 'zh', prompt: REALTIME_TRANSCRIBE_PROMPT + wordsLine(words) },
      turn_detection: { type: 'server_vad' } } } };
  }
  // gpt-live-transcribe takes the plural languages list (zh-cn is a documented code) and no server VAD:
  // the app commits the audio itself when the recording ends.
  return { type: 'transcription', audio: { input: { transcription: { model, languages: ['zh-cn'] }, turn_detection: null } } };
}

async function readSdp(request) {
  const text = await request.text();
  if (!text || new TextEncoder().encode(text).byteLength > MAX_SDP_BYTES || !text.startsWith('v=0')) {
    throw fail(400, 'VALIDATION_ERROR', '无效的语音连接请求');
  }
  return text;
}

const identifier = (value, pattern) => typeof value === 'string' && pattern.test(value) && !/sk-|ek_|bearer/i.test(value) ? value : undefined;

// Drop whole lines containing credentials or SDP, including values echoed without their field names.
function errorExcerpt(text, credential, sdp) {
  const privateValues = new Set([credential]);
  for (const match of sdp.matchAll(/(?:ice-(?:pwd|ufrag):|fingerprint:\S+\s+)([^\s]+)/gi)) privateValues.add(match[1]);
  const values = [...privateValues].filter(Boolean);
  const sensitive = /(?:sk-|ek_|bearer\s|authorization\s*[:=]|(?:api[_ -]?key|client[_ -]?secret|access[_ -]?token|password|credential)\s*["']?\s*[:=]|(?:^|[^a-z0-9_])[vosiuepcbtrzkam]=|\b(?:ice-pwd|ice-ufrag|candidate|fingerprint):)/i;
  return text.replace(/\\r\\n|\\[rn]/g, '\n').split(/[\r\n]+/).map(line => {
    if (sensitive.test(line) || values.some(value => line.includes(value))) return '[redacted]';
    return line.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  }).filter(Boolean).join(' ').slice(0, 500);
}

async function upstreamDetail(response, credential, sdp = '') {
  const detail = { status: response.status };
  const requestId = identifier(response.headers?.get?.('x-request-id'), /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
  if (requestId && !requestId.includes(credential)) detail.request_id = requestId;
  const text = await response.text().catch(() => '');
  let body;
  try { body = JSON.parse(text); } catch { /* Some upstream failures return plain text. */ }
  const error = body && typeof body === 'object' ? body.error : null;
  // Only select a message from JSON. Other fields could contain a key or session details.
  const message = body === undefined ? text : typeof body === 'string' ? body : error?.message ?? (typeof error === 'string' ? error : body?.message);
  if (typeof message === 'string' && message.trim()) detail.body = errorExcerpt(message, credential, sdp);
  for (const [field, pattern] of [['type', /^[a-z0-9_.]{1,64}$/], ['code', /^[a-z0-9_.]{1,64}$/],
    ['param', /^[A-Za-z0-9_.[\]]{1,120}$/]]) {
    const value = identifier(error?.[field], pattern);
    if (value) detail[field] = value;
  }
  return detail;
}

async function send(fetchFn, url, init) {
  try { return await fetchFn(url, { ...init, redirect: 'manual' }); }
  catch { return null; }
}

/** sessions: [{kind, session}], tried in order; only a rejected session description moves on to the next one. */
async function createClientSecret(fetchFn, key, signal, sessions) {
  let failure;
  for (const { kind, session } of sessions) {
    const response = await send(fetchFn, SECRETS_URL, {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session }),
    });
    if (!response) return { failure: { reason: 'S0', stage: 'secret', upstream: { status: 0 } } };
    if (response.ok) {
      const data = await response.json().catch(() => null);
      const value = typeof data?.value === 'string' ? data.value : data?.client_secret?.value;
      if (typeof value === 'string' && /^[\x21-\x7e]{8,2048}$/.test(value)) return { value, kind };
      return { failure: { reason: 'S1', stage: 'secret', upstream: { status: response.status } } };
    }
    failure = { reason: 'S' + response.status, stage: 'secret', upstream: await upstreamDetail(response, key) };
    // Only a rejected session description is worth another try with a simpler one.
    if (response.status !== 400) break;
  }
  return { failure };
}

async function connectCall(fetchFn, secret, sdp, signal) {
  const response = await send(fetchFn, CALLS_URL, {
    method: 'POST', signal, headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/sdp' }, body: sdp,
  });
  if (!response) return { failure: { reason: 'C0', stage: 'call', upstream: { status: 0 } } };
  if (!response.ok) return { failure: { reason: 'C' + response.status, stage: 'call', upstream: await upstreamDetail(response, secret, sdp) } };
  const answer = await response.text().catch(() => '');
  if (!answer.startsWith('v=0')) return { failure: { reason: 'C1', stage: 'call', upstream: { status: response.status } } };
  return { answer };
}

function upstreamFailure(failure, startedAt) {
  const elapsed_ms = Date.now() - startedAt;
  // One structured line for the Worker log, made of the same short fields the app receives.
  try { console.warn(JSON.stringify({ event: 'speech_realtime_upstream', ...failure, elapsed_ms })); } catch { /* Logging is optional. */ }
  return Response.json({ error: { code: 'SPEECH_UPSTREAM_FAILED', message: UPSTREAM_MESSAGE, ...failure, elapsed_ms } },
    { status: 502, headers: { 'Cache-Control': 'no-store' } });
}

// 2026-12-14：这一次请求在网站这边各段花了多少毫秒（验身份、查钥匙、向 OpenAI 换临时凭据、向 OpenAI 建通话），
// 只有数字。页面把它记进「每次说话的计时记录」，手机上建连慢的时候能看出慢在哪一段。
function speechTiming(parts) {
  return Object.entries(parts).map(([name, ms]) => name + ';dur=' + Math.max(0, Math.round(ms) || 0)).join(', ');
}

/** The checked SDP offer of a signed-in request. */
export async function speechOffer(db, request, env, origin) {
  // Same access rule as 碎碎念 writes and /speech/transcribe.
  const actor = await noteEditor(storeFor(db), request, dailyNotesOwner(env), env, 'speech', origin, { write: true });
  if (!actor) throw fail(401, 'UNAUTHORIZED', '请先登录');
  const contentType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/sdp') throw fail(415, 'UNSUPPORTED_MEDIA_TYPE', '请发送语音连接请求');
  return readSdp(request);
}

/** Connect one offer to OpenAI. sessionsFor(words) lists the session descriptions to try; opened(entry, kind) runs once the
 *  call is answered and returns { headers, aiUsage } for the reply. */
export async function connectSpeech(db, env, sdp, arrivedAt, sessionsFor, opened) {
  const fetchFn = typeof env?.SPEECH_FETCH === 'function' ? env.SPEECH_FETCH : fetch;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let lastFailure;
  const reading=speechWords(db,env);
  try {
    const {response}=await withKeys(db,env,'realtime',async entry=>{
      const secretAt=Date.now();
      const secret=await createClientSecret(fetchFn,entry.key,controller.signal,sessionsFor(await reading));
      const callAt=Date.now();
      const call=secret.failure?secret:await connectCall(fetchFn,secret.value,sdp,controller.signal);
      if(call.failure){
        lastFailure=call.failure;
        const {status,code,type}=call.failure.upstream;
        const reason=status===402||/insufficient_quota|credit_balance_exhausted/.test([type,code].join(' '))?'quota':
          status===429||status>=500?'busy':status===403||code==='missing_scope'?'denied':status===401?'invalid':null;
        // 问题只记在实时字幕名下，整理、转文字照样能用这把钥匙。
        if(reason)throw Object.assign(new Error('实时字幕暂不可用'),{aiRetry:true,reason});
        if(status===0&&!controller.signal.aborted)throw unreachable(new Error('实时字幕暂不可用'));
        return {response:upstreamFailure(call.failure,startedAt)};
      }
      const {headers,...more}=await opened(entry,secret.kind);
      return {...more,response:new Response(call.answer,
        {status:201,headers:{'Content-Type':'application/sdp','Cache-Control':'no-store',
        'X-Haoduoyu-Speech-Session':secret.kind,...headers,
        'X-Haoduoyu-Speech-Timing':speechTiming({auth:startedAt-arrivedAt,keys:secretAt-startedAt,secret:callAt-secretAt,call:Date.now()-callAt})}})};
    },'openai',2,{feature:'realtime'});
    return response;
  } catch(error){
    if(lastFailure && (error.code==='AI_KEYS_UNAVAILABLE' || error.aiNext))return upstreamFailure(lastFailure,startedAt);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** POST /speech/realtime (body: SDP offer) → SDP answer from OpenAI. */
export async function handleSpeechRealtime(db, request, env, origin) {
  if (request.method !== 'POST') throw fail(404, 'NOT_FOUND', '接口不存在');
  if (new URL(request.url).search) throw fail(400, 'VALIDATION_ERROR', '不接受查询参数');
  const arrivedAt = Date.now(), sdp = await speechOffer(db, request, env, origin);
  return connectSpeech(db, env, sdp, arrivedAt, words => [{ kind: 'full', session: realtimeTranscriptionSession(env, { words }) },
    { kind: 'minimal', session: realtimeTranscriptionSession(env, { minimal: true }) }],
  () => ({ aiUsage: { model: realtimeTranscriptionSession(env).audio.input.transcription.model } }));
}
