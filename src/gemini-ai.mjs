import {answerError,checkedFetch,lostContact,turnedDown} from './ai-keys.mjs';
import {fail} from './security.mjs';

// Gemini models share the per-feature AI settings with OpenAI: a model id starting with "gemini-"
// is sent to Google with the server secret GEMINI_API_KEY; every other id still goes to OpenAI.
export const isGeminiModel = model => typeof model === 'string' && /^gemini-/i.test(model);
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
/** Shown when the account's own model list cannot be read. */
export const GEMINI_FALLBACK_MODELS = Object.freeze(['gemini-3.1-flash-lite']);

export function geminiSettings(env) {
  const key = env?.GEMINI_API_KEY;
  const valid = typeof key === 'string' && /^[\x21-\x7e]{20,512}$/.test(key.trim());
  return {key: valid ? key.trim() : null, keyFormatInvalid: key !== undefined && key !== null && key !== '' && !valid};
}

const fetcher = env => typeof env.REVIEW_AI_FETCH === 'function' ? env.REVIEW_AI_FETCH : fetch;

/** One generateContent call, answering in the same shape as askOpenAi. */
export async function askGemini({env, key, model, effort, system, user, maxTokens, timeoutMs = 150000, singleAttempt = false}) {
  let headers;
  try { headers = new Headers({'x-goog-api-key': key, 'Content-Type': 'application/json'}); }
  catch { throw fail(503, 'GEMINI_INVALID_KEY_FORMAT', '服务器的 Gemini 密钥格式无效，未调用 API'); }
  const send = withEffort => {
    const body = JSON.stringify({
      systemInstruction: {parts: [{text: system}]},
      contents: [{role: 'user', parts: [{text: user}]}],
      generationConfig: {maxOutputTokens: maxTokens, ...(withEffort ? {thinkingConfig: {thinkingLevel: effort}} : {})},
    });
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    return checkedFetch(fetcher(env),GEMINI_BASE + encodeURIComponent(model) + ':generateContent',
      {method: 'POST', headers, body, redirect: 'manual', signal: controller.signal}).finally(() => clearTimeout(timer));
  };
  let response, effortIgnored = false;
  try {
    response = await send(Boolean(effort));
    if (!singleAttempt && response.status === 400 && effort) { await response.body?.cancel?.().catch(() => {}); response = await send(false); effortIgnored = true; }
  } catch (error) {
    if (error?.status||error?.aiRetry) throw error;
    throw lostContact('等待模型超时或连接中断，没有保存结果');
  }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    const status = response.status;
    throw answerError('REVIEW_AI_FAILED', status === 401 || status === 403 ? 'Gemini 密钥未通过验证，请检查服务器配置'
      : status === 404 || status === 400 ? 'Gemini 模型不可用或不接受这次请求，请在设置里换一个模型'
        : status === 429 ? 'Gemini 限流或额度不足，请稍后再试' : 'Gemini 没有完成这次请求（HTTP ' + status + '）', turnedDown(status));
  }
  let data; try { data = await response.json(); } catch { throw answerError('REVIEW_AI_FAILED', 'Gemini 返回内容无法读取', {aiUsage: {model}}); }
  const usage = data?.usageMetadata || {}, input_tokens = Number(usage.promptTokenCount) || null,
    output_tokens = (Number(usage.candidatesTokenCount) || 0) + (Number(usage.thoughtsTokenCount) || 0) || null;
  // 没用上的回答也花了 token，一起记账。
  const unusable = (code, message) => answerError(code, message, {aiUsage: {model, input_tokens, output_tokens}});
  const candidate = data?.candidates?.[0];
  if (candidate?.finishReason === 'MAX_TOKENS') throw unusable('REVIEW_AI_INCOMPLETE', '输出被截断：请把强度调低一档后重试');
  const text = (candidate?.content?.parts || []).filter(part => !part?.thought && typeof part?.text === 'string').map(part => part.text).join('').trim();
  if (!text || text.includes(key)) throw unusable('REVIEW_AI_FAILED', 'Gemini 没有返回可用内容');
  return {text, effortIgnored, input_tokens, output_tokens};
}

/** Text models the Gemini key can call; falls back to a fixed list when the list cannot be read. */
export async function geminiModels(env) {
  const {key} = geminiSettings(env);
  if (!key) return [];
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetcher(env)(GEMINI_BASE.slice(0, -1) + '?pageSize=200',
      {headers: new Headers({'x-goog-api-key': key}), redirect: 'manual', signal: controller.signal});
    if (!response.ok) { await response.body?.cancel?.().catch(() => {}); return [...GEMINI_FALLBACK_MODELS]; }
    const data = await response.json();
    const ids = (Array.isArray(data?.models) ? data.models : [])
      .filter(item => Array.isArray(item?.supportedGenerationMethods) && item.supportedGenerationMethods.includes('generateContent'))
      .map(item => String(item?.name || '').replace(/^models\//, ''))
      .filter(id => /^gemini-[A-Za-z0-9._-]{1,80}$/.test(id) && !/(image|tts|audio|live|embedding|robotics|computer-use)/i.test(id));
    return ids.length ? [...new Set(ids)].sort((a, b) => b.localeCompare(a, undefined, {numeric: true})).slice(0, 40) : [...GEMINI_FALLBACK_MODELS];
  } catch { return [...GEMINI_FALLBACK_MODELS]; }
  finally { clearTimeout(timer); }
}
