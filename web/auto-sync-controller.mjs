import {createAutoSync} from "./core/auto-sync.mjs";
import {paintSyncStatus} from "./ui/sync-status.mjs";
import {parseRetryAfter, retryAfterDelay} from "./core/retry-after.mjs";
import {runtime, state} from "./core/state.mjs";
import {withinTime} from "./core/local-first.mjs";
import {siteLoginPassed} from "./core/site-login-local.mjs";
import {siteLoginLost} from "./core/api.mjs";
import {markPageBehind, onPageReads, pageReadState} from "./core/page-reads.mjs";
import {getOfflineRuntime} from "./offline/runtime.mjs";
import {syncBusy, syncVisiblePage} from "./controller.mjs";

let ticker = 0;
// One small request: the server's change number. Plain fetch, so it never shows a progress bar or touches the offline store.
async function readMarker() {
  if (!state.me) return undefined;
  let response;
  try {
    // 一直没回应也要有个头，不然网络恢复了这里还卡着，页面不会补核对。
    response = await withinTime(signal => fetch("/api/v1/sync-marker", {credentials:"same-origin", cache:"no-store", signal,
      headers:{Accept:"application/json", "X-Page-Sync": state.page === "review" ? "review" : "workbench"}}), 30000);
  } catch { throw new Error("offline"); }
  if (!response.ok) {
    // 网站要登录、这台的登录没了（在别处退出、过期）：放着没动的页面，下一次问变化号时也回登录框（先存好正在录的）。
    if (response.status === 401 && (await response.json().catch(() => null))?.error?.code === "LOGIN_REQUIRED") siteLoginLost();
    const wait = response.status === 429 ? retryAfterDelay(parseRetryAfter(response.headers.get("Retry-After"), Date.now())) : 0;
    throw Object.assign(new Error("sync marker " + response.status), {status: response.status, retryAfterMs: wait});
  }
  siteLoginPassed(); // 打开时页面藏着等认人：这一趟答上来就够了（core/site-login-local.mjs）
  // 答了 200 却不是网站自己的格式：代理塞回来的页面，算网站这边的问题，不算没网。
  const data = (await response.json().catch(() => null))?.data;
  const revision = data?.page_revision ?? data?.revision;
  if (!Number.isSafeInteger(revision)) throw Object.assign(new Error("sync marker"), {notFromSite: true});
  getOfflineRuntime()?.siteAnswered(); // 设置页还挡着「需联网」的，现在就去核实身份（offline/reconnect.mjs）
  return revision;
}
export function startAutoSync() {
  const sync = createAutoSync({
    window, document, readMarker, timers: globalThis,
    refresh: syncVisiblePage, reads: () => ({...pageReadState(), ...(runtime.booting ? {open: true} : {})}), markBehind: markPageBehind,
    editing: () => Boolean(state.me) && syncBusy(),
    onStatus: paintSyncStatus,
  });
  onPageReads(event => sync.pageRead(event));
  // "3 分钟前已同步" ages on its own while the window stays open; no network.
  const tick = () => {
    clearTimeout(ticker); ticker = 0;
    if (document.visibilityState === "hidden") return;
    ticker = setTimeout(() => { paintSyncStatus(); tick(); }, 30000);
    ticker?.unref?.();
  };
  document.addEventListener("visibilitychange", tick); tick();
  window.addEventListener("haoduoyu:session-ready", () => { void sync.check(); });
  return sync;
}
