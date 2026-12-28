import {tellSwitch} from '../ai-switch-notices.mjs';
import { clearArticleIndexes, resetSessionIndexes } from "./session-index-state.mjs";
import { runtime, state } from "./state.mjs";
import { sessionEnded } from "../pages/login.mjs";
import { siteLoginMarkSeen } from "./site-login-local.mjs";
import { closeModal } from "../ui/modal.mjs";
import { assertRequestActive, backgroundRequests, isRequestAbort, pendingGet } from "./requests.mjs";
import { withinTime } from "./local-first.mjs";
import { countPageRead } from "./page-reads.mjs";
import { offlineReadRoute } from "../offline/cache.mjs";
import { offlineRequest, canQueueEarly, captureOfflineRateLimitContext, recordOfflineRateLimit } from "../offline/runtime.mjs";
import { parseRetryAfter, retryAfterDelay } from "./retry-after.mjs";
import {beginTouchProgress} from "./touch-feedback.mjs";
function apiOptions(options) {
  const opts = { credentials: "same-origin", ...options, headers: { Accept: "application/json", ...options.headers || {} } };
  if (opts.body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(opts.body);
  }
  if (opts.method && !["GET", "HEAD"].includes(opts.method) && state.me?.csrfToken) {
    opts.headers["X-CSRF-Token"] = state.me.csrfToken;
  }
  if (opts.method && !["GET", "HEAD"].includes(opts.method) && state.me?.publicBusiness) {
    opts.headers["X-Public-Business"] = "1";
  }
  return opts;
}
// 普通读取：网站超过这么久一点动静都没有，就按没连上处理。手机里真有能顶上的那份（离线功能带来的 stocked 会去看）才 10 秒收手；
// 没有存货的、保存前必须先问网站的，等足一分钟：慢代理光建连接就要十来秒。写入、上传、录音、AI 整理都不走这里，不设上限。
const QUIET_READ_MS = 10000, PATIENT_READ_MS = 60000;
async function readingText(response, alive) {
  const reader = alive && typeof TextDecoder === "function" && response.body?.getReader?.();
  if (!reader) return response.text();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    alive();
    text += decoder.decode(value, { stream: true });
  }
}
async function apiTransport(path, opts, alive, rejectAuthHeaders) {
  let response;
  try {
    response = await fetch(`/api/v1${path}`, opts);
  } catch (error) {
    if (isRequestAbort(error)) throw error;
    throw Object.assign(new Error("暂时无法连接网站，请检查网络后重试。"), {code: "NETWORK_UNAVAILABLE"});
  }
  alive?.();
  // 只有主动要求即时收起受保护视图的请求走这里。正文可能断流，甚至永远收不完。
  if (rejectAuthHeaders && (response.status === 401 || response.status === 403)) {
    void response.body?.cancel?.().catch(() => {});
    throw Object.assign(new Error("当前请求未获授权。"), {status: response.status, code: "AUTH_DENIED"});
  }
  // 全局搜索用 POST 只是不想把字放进地址，什么都没改，手上读好的照旧用。
  if (response.ok && path !== "/search" && path !== "/note-entries/search" && !/^\/buddy\/chat\/(aya|erha)\/home$/.test(path) &&
      !["GET", "HEAD"].includes((opts.method || "GET").toUpperCase())) {
    if (["/auth/login", "/auth/logout", "/auth/password", "/auth/setup", "/auth/sign-out", "/auth/sign-out-everywhere"].includes(path))
      resetSessionIndexes();
    else clearArticleIndexes();
  }
  const fallback=response.headers?.get?.('X-AI-Fallback');
  const changedTo={openai:'OpenAI',claude:'Claude',gemini:'Gemini',compatible:'OpenAI 兼容'}[fallback];
  if(response.ok && changedTo)void tellSwitch(apiNetwork,'已改用 '+changedTo);
  let text;
  try {
    text = await readingText(response, alive);
  } catch (error) {
    if (isRequestAbort(error)) throw error;
    throw Object.assign(new Error("服务暂时不可用，请稍后重试。"), {code: "NETWORK_UNAVAILABLE"});
  }
  return { ok: response.ok, status: response.status, text, retryAfter: response.headers?.get?.("Retry-After") ?? null,
    serverDate: response.headers?.get?.("Date") ?? null };
}
// 不经过 api() 的请求（录音分段、转文字这些直接发的）也听到网站说「请先登录」（401 LOGIN_REQUIRED）：和下面一样
// 清身份、回登录页，只做一次（身份已经清了就是已经在办）。正在录的先停下、存进手机（controller 的 runtime.loginLost）。
export function siteLoginLost() {
  siteLoginMarkSeen();
  const me = state.me;
  if (!me) return;
  state.me = null;
  closeModal();
  sessionEnded(true, me); // me：清之前是谁，没传完的录音按它认（刚停下的、早先没传完的）
}
const diaryRequest = path => /^\/(?:diary-inputs|daily-scores|diary-titles|recordings|history-recordings|drive-archive)\b/.test(path);
function apiFailure(path, response, payload, epoch, identity, suppressAuthRedirect = false) {
  const current = epoch === runtime.sessionEpoch && identity === (state.me?.id ?? null);
  // 网站要登录以后（2026-12-17）：网站说 LOGIN_REQUIRED，就是这台设备的登录没了（退出了、过期了、在别处被退出），直接回登录页。
  const loginNeeded = response.status === 401 && payload.error?.code === "LOGIN_REQUIRED";
  // 记下这台见过网站要登录：以后打开先等网站认出人再显示内容（core/site-login-local.mjs）。
  if (loginNeeded) siteLoginMarkSeen();
  if (current && state.me?.login && (['DIARY_UNVERIFIED','DIARY_CLOSED'].includes(payload.error?.code) ||
    (response.status === 403 || payload.error?.code === 'CONFIGURATION') && diaryRequest(path)))
    runtime.diaryUnavailable?.(payload.error?.code === 'DIARY_UNVERIFIED');
  // The site is open to everyone: in that mode a 401 only means "owner-only", so the page stays as it is.
  const ownerOnly = response.status === 401 && state.me?.publicBusiness === true && !loginNeeded;
  if (response.status === 401 && path !== "/auth/login" && current && !ownerOnly &&
    (!suppressAuthRedirect || loginNeeded && state.diaryPage && diaryRequest(path))) {
    const me = state.me;
    state.me = null;
    closeModal();
    sessionEnded(loginNeeded, me);
  }
  const message = ownerOnly ? "这个操作只有网站所有者能用。" : payload.error?.message || (response.status === 409 ? "记录已更新，请刷新后重新编辑。" : "操作失败，请稍后重试。");
  const error = new Error(message);
  error.status = response.status;
  error.code = payload.error?.code;
  if (error.code === 'OPENAI_REVIEW_IN_FLIGHT' && typeof payload.error?.run_id === 'string') error.run_id = payload.error.run_id;
  if (error.code === 'OPENAI_CONNECTIVITY_IN_FLIGHT' && typeof payload.error?.test_id === 'string') error.test_id = payload.error.test_id;
  if (response.status === 429) {
    const serverTime = Date.parse(response.serverDate);
    error.retryAfterMs = retryAfterDelay(parseRetryAfter(response.retryAfter, Number.isFinite(serverTime) ? serverTime : Date.now()));
  }
  if (response.status === 401 && !current) error.staleSession = true;
  return error;
}
// 页面先按手机里存的画出来、身份还没核实完时，绕过本机库直接联网的请求也排队；等完发现换了人，就不再发。
async function afterBooting(work) {
  const { booting, sessionEpoch } = runtime, identity = state.me?.id ?? null;
  await booting;
  if (sessionEpoch !== runtime.sessionEpoch || identity !== (state.me?.id ?? null)) throw new DOMException("请求已取消", "AbortError");
  return work();
}
// beforeSession：谁都能读的（比如内容复盘），身份还没核实完也马上去读；这时读到 401 不当成登录失效，交给身份核实去判断。
function apiNetwork(path, {beforeSession = false, ...options} = {}) {
  if (runtime.booting && beforeSession) return sendToSite(path, {...options, suppressAuthRedirect: true});
  return runtime.booting ? afterBooting(() => sendToSite(path, options)) : sendToSite(path, options);
}
// silent：在后台慢慢做的（整理录音），顶上不出加载条。
function sendToSite(path, options = {}) {
  const finish = options.silent || options.context?.silent ? () => {} : beginTouchProgress();
  return readNetwork(path, options).finally(finish);
}
async function readNetwork(path, options = {}) {
  const epoch = runtime.sessionEpoch, identity = state.me?.id ?? null;
  const rateLimitContext = captureOfflineRateLimitContext();
  const { envelope = false, context, suppressAuthRedirect = false, stocked, patient, silent, rejectAuthHeaders, ...requestOptions } = options;
  const opts = apiOptions(requestOptions), method = (opts.method || "GET").toUpperCase();
  if (state.me?.login && diaryRequest(path) && path !== '/recordings/enabled')
    opts.headers['X-Diary-Owner'] = state.me.recordingScope || 'unverified';
  const scope = method === "GET" ? context || backgroundRequests() : null;
  const response = scope ? await pendingGet(
    path,
    { ...opts, stocked: Boolean(stocked) },
    envelope,
    scope,
    (signal) => withinTime((stop, alive) => apiTransport(path, { ...opts, signal: stop }, alive, rejectAuthHeaders),
      stocked ? QUIET_READ_MS : PATIENT_READ_MS, signal, {stocked, patient: PATIENT_READ_MS})
  ) : await apiTransport(path, opts, undefined, rejectAuthHeaders);
  if (scope) assertRequestActive(scope, opts.signal);
  let payload;
  try {
    payload = JSON.parse(response.text);
  } catch {
    if (response.status === 429) payload = {error: {code: 'RATE_LIMITED', message: '请求较多，请稍后重试。'}};
    // 不是网站自己的格式：代理或网关塞回来的错误页。和网站一时出错（5xx）同样对待，真实的 5xx 状态码也带上。
    else throw Object.assign(new Error("服务暂时不可用，请稍后重试。"), {notFromSite: true}, response.status >= 500 ? {status: response.status} : {});
  }
  if (!response.ok) {
    const error = apiFailure(path, response, payload, epoch, identity, suppressAuthRedirect);
    if (error.status === 429 && epoch === runtime.sessionEpoch && identity === (state.me?.id ?? null))
      await recordOfflineRateLimit(rateLimitContext, error.retryAfterMs);
    throw error;
  }
  return envelope ? payload : payload.data;
}
// 待办、碎碎念这些页面自己的读取，从排队等身份起就算「还在读」，自动同步等它们都回来才下结论。
const pageRead = (path, options) => (options.method || "GET").toUpperCase() === "GET" && offlineReadRoute(path);
function api(path, options = {}) {
  return pageRead(path, options) ? countPageRead(() => callSite(path, options)) : callSite(path, options);
}
function callSite(path, {beforeSession = false, ...options} = {}) {
  // 页面已按手机里存的画出来、身份还没核实完：待办和碎碎念的写入马上记进本机队列，其余写入和需要身份的读取先等着，
  // 公开内容（beforeSession）不等。
  if (runtime.booting && !beforeSession) {
    return canQueueEarly(path, options, state.me?.id).then(queued => {
      const send = () => callSite(path, {...options, beforeSession: queued});
      return queued ? send() : afterBooting(send);
    });
  }
  const epoch = runtime.sessionEpoch, identity = state.me?.id ?? null;
  const active = () => {
    if (epoch !== runtime.sessionEpoch || identity !== (state.me?.id ?? null) || options.signal?.aborted ||
        options.context?.controller.signal.aborted) throw new DOMException('请求已取消', 'AbortError');
  };
  // 在后台补核对（自动同步）的读取不急，等足时间，别又拿手机里的顶上。
  const patient = options.patient || runtime.checkingPage;
  return offlineRequest(path, patient ? {...options, patient} : options, sendToSite, me => {
    if (state.me && state.me.id === me.id) state.me = me;
    else if (state.me) runtime.identityLost?.();
  }, active, () => runtime.identityLost?.());
}
export {
  api, apiNetwork
};
