import { openaiReviewSettings } from './openai-review.mjs';
import { fail } from './security.mjs';
import { storeFor } from './storage.mjs';
import { noteEditor } from './public-note-access.mjs';
import { dailyNotesOwner } from './daily-notes.mjs';

const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 25000;
const TOKEN_REFRESH_MARGIN_MS = 60000;
const DEFAULT_LOCATION = 'eu';
const DEFAULT_MODEL = 'chirp_3';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const AUDIO_TYPE_PATTERN = /^audio\/[a-z0-9.+-]+$/;
// OpenAI reads the format from the file name. Recordings over 55 seconds come from the App: its own m4a (#325) and,
// since 2026-12-08, the page's webm/opus recording when the App records through the website again.
const LONG_AUDIO_FILES = Object.freeze({ 'audio/mp4': 'recording.m4a', 'audio/webm': 'recording.webm', 'audio/ogg': 'recording.ogg' });

const tokenCache = new Map();

/** Clears the cached Google OAuth token (used by tests to isolate mock runs). */
export function clearSpeechTokenCache() {
  tokenCache.clear();
}

function parseServiceAccount(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const { client_email, private_key, project_id } = parsed;
  if (
    typeof client_email !== 'string' || !client_email.trim() ||
    typeof private_key !== 'string' || !private_key.trim() ||
    typeof project_id !== 'string' || !project_id.trim()
  ) {
    return null;
  }
  return {
    client_email: client_email.trim(),
    private_key,
    project_id: project_id.trim(),
    private_key_id: typeof parsed.private_key_id === 'string' ? parsed.private_key_id : '',
    token_uri: typeof parsed.token_uri === 'string' && parsed.token_uri.startsWith('https://')
      ? parsed.token_uri
      : DEFAULT_TOKEN_URI,
  };
}

function decodePkcs8Pem(pem) {
  const normalized = pem.replace(/\\n/g, '\n').trim();
  const base64 = normalized
    .split(/\r?\n/)
    .filter(line => !line.trim().startsWith('-----'))
    .join('')
    .replace(/\s+/g, '');
  if (!base64) throw new Error('EMPTY_PEM');
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.byteLength) throw new Error('EMPTY_PEM');
  return bytes;
}

async function signJwtAssertion(sa, nowSeconds) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/cloud-platform',
    aud: sa.token_uri,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  })).toString('base64url');
  const unsigned = `${header}.${claims}`;
  const keyBytes = decodePkcs8Pem(sa.private_key);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyBytes,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(unsigned)
  );
  return `${unsigned}.${Buffer.from(signature).toString('base64url')}`;
}

async function fetchWithTimeout(fetchFn, url, options, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...options, redirect: 'manual', signal: controller.signal });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw fail(504, 'SPEECH_TIMEOUT', '语音识别超时，请重试');
    }
    throw fail(502, 'SPEECH_UPSTREAM_ERROR', '语音识别服务连接失败，请稍后重试');
  } finally {
    clearTimeout(timer);
  }
}

async function getAccessToken(sa, fetchFn) {
  const cacheKey = `${sa.client_email}:${sa.private_key_id}`;
  const nowMs = Date.now();
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs - TOKEN_REFRESH_MARGIN_MS > nowMs) {
    return cached.token;
  }
  let assertion;
  try {
    assertion = await signJwtAssertion(sa, Math.floor(nowMs / 1000));
  } catch {
    throw fail(503, 'SPEECH_NOT_CONFIGURED', '语音转文字密钥格式无效');
  }
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  }).toString();
  const res = await fetchWithTimeout(fetchFn, sa.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    await res.body?.cancel?.().catch(() => {});
    throw fail(502, 'SPEECH_AUTH_FAILED', '语音识别服务身份验证失败，请检查配置');
  }
  let tokenData;
  try {
    tokenData = await res.json();
  } catch {
    throw fail(502, 'SPEECH_AUTH_FAILED', '语音识别身份响应无法解析');
  }
  if (typeof tokenData?.access_token !== 'string' || !tokenData.access_token) {
    throw fail(502, 'SPEECH_AUTH_FAILED', '未获取到语音识别访问令牌');
  }
  const expiresInSec = Number.isFinite(tokenData.expires_in) ? tokenData.expires_in : 3600;
  tokenCache.set(cacheKey, {
    token: tokenData.access_token,
    expiresAtMs: nowMs + Math.max(120, expiresInSec) * 1000,
  });
  return tokenData.access_token;
}

async function readAudioBytes(request, limit) {
  const reader = request.body?.getReader?.();
  if (!reader) throw fail(400, 'EMPTY_AUDIO', '未收到有效录音内容');
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw fail(413, 'AUDIO_TOO_LARGE', '录音太大了，请分段录');
      }
      if (chunk.byteLength) chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  if (!total) throw fail(400, 'EMPTY_AUDIO', '未收到有效录音内容');
  return Buffer.concat(chunks);
}

async function transcribeLongRecording(audio, contentType, key, fetchFn) {
  if (!key) throw fail(503, 'SPEECH_NOT_CONFIGURED', '长录音转文字尚未开通，请联系站长。');
  const form = new FormData();
  const model = 'gpt-4o-transcribe';
  form.set('model', model);
  form.set('language', 'zh');
  form.set('file', new Blob([audio], { type: contentType }), LONG_AUDIO_FILES[contentType]);
  const response = await fetchWithTimeout(fetchFn, 'https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: form,
  }, 180000);
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw fail(502, 'SPEECH_UPSTREAM_ERROR', '长录音识别失败，请稍后再试。');
  }
  const result = await response.json().catch(() => null);
  if (typeof result?.text !== 'string') throw fail(502, 'SPEECH_UPSTREAM_ERROR', '长录音识别结果无法读取。');
  return Response.json({ data: { text: result.text.trim(), model } }, { headers: { 'Cache-Control': 'no-store' } });
}

/** Handles POST /api/v1/speech/transcribe for the owner session, or anyone when the site runs in public (no-login) mode. */
export async function handleSpeechTranscribe(db, request, env, origin) {
  if (request.method !== 'POST') throw fail(404, 'NOT_FOUND', '接口不存在');
  if (new URL(request.url).search) throw fail(400, 'VALIDATION_ERROR', '不接受查询参数');

  // Same access rule as 碎碎念 writes: owner session with CSRF, or same-origin public request in no-login mode.
  const actor = await noteEditor(storeFor(db), request, dailyNotesOwner(env), env, 'speech', origin, { write: true });
  if (!actor) throw fail(401, 'UNAUTHORIZED', '请先登录');

  const contentType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!AUDIO_TYPE_PATTERN.test(contentType)) {
    throw fail(415, 'UNSUPPORTED_AUDIO_TYPE', '请上传有效的音频格式');
  }

  const audioBytes = await readAudioBytes(request, contentType === 'audio/mp4' ? 12 * 1024 * 1024 : MAX_AUDIO_BYTES);
  const fetchFn = typeof env?.SPEECH_FETCH === 'function' ? env.SPEECH_FETCH : fetch;
  // The App reports the recording's duration (native m4a, and its web recording since 2026-12-08); Google's synchronous
  // recognition stops at one minute, so longer ones go to file transcription. Legacy clients keep their existing provider.
  const duration = request.headers.get('X-Audio-Duration-Ms');
  if (LONG_AUDIO_FILES[contentType] && duration !== null && !(Number(duration) > 0 && Number(duration) <= 55000)) {
    return transcribeLongRecording(audioBytes, contentType, openaiReviewSettings(env).key, fetchFn);
  }
  const sa = parseServiceAccount(env?.GCP_SPEECH_SERVICE_ACCOUNT);
  if (!sa) throw fail(503, 'SPEECH_NOT_CONFIGURED', '语音转文字服务尚未配置密钥');

  const location = typeof env?.GCP_SPEECH_LOCATION === 'string' && /^[a-z0-9-]+$/.test(env.GCP_SPEECH_LOCATION.trim())
    ? env.GCP_SPEECH_LOCATION.trim()
    : DEFAULT_LOCATION;
  const model = typeof env?.GCP_SPEECH_MODEL === 'string' && /^[a-z0-9_-]+$/.test(env.GCP_SPEECH_MODEL.trim())
    ? env.GCP_SPEECH_MODEL.trim()
    : DEFAULT_MODEL;

  const token = await getAccessToken(sa, fetchFn);
  const endpoint = `https://${location}-speech.googleapis.com/v2/projects/${encodeURIComponent(sa.project_id)}/locations/${encodeURIComponent(location)}/recognizers/_:recognize`;
  const upstream = await fetchWithTimeout(fetchFn, endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      config: {
        autoDecodingConfig: {},
        model,
        languageCodes: ['cmn-Hans-CN'],
        features: { enableAutomaticPunctuation: true },
      },
      content: audioBytes.toString('base64'),
    }),
  });

  if (!upstream.ok) {
    await upstream.body?.cancel?.().catch(() => {});
    const status = upstream.status;
    if (status === 401 || status === 403) {
      tokenCache.delete(`${sa.client_email}:${sa.private_key_id}`);
      throw fail(502, 'SPEECH_UPSTREAM_ERROR', '语音识别凭据未通过验证，请检查服务器配置');
    }
    if (status === 429) {
      throw fail(502, 'SPEECH_UPSTREAM_ERROR', '语音识别请求较多，请稍后重试');
    }
    if (status === 400 || status === 413) {
      throw fail(400, 'SPEECH_AUDIO_REJECTED', '录音格式或时长不受支持，请重试');
    }
    throw fail(502, 'SPEECH_UPSTREAM_ERROR', `语音识别服务暂时不可用（HTTP ${status}）`);
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    throw fail(502, 'SPEECH_UPSTREAM_ERROR', '语音识别返回结果无法解析');
  }
  const text = (Array.isArray(data?.results) ? data.results : [])
    .map(item => (typeof item?.alternatives?.[0]?.transcript === 'string' ? item.alternatives[0].transcript : ''))
    .join('')
    .trim();

  return Response.json(
    { data: { text, model, location } },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
