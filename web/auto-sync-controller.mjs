import {createAutoSync} from "./core/auto-sync.mjs";
import {paintSyncStatus} from "./ui/sync-status.mjs";
import {parseRetryAfter, retryAfterDelay} from "./core/retry-after.mjs";
import {runtime, state} from "./core/state.mjs";
import {withinTime} from "./core/local-first.mjs";
import {markPageBehind, onPageReads, pageReadState} from "./core/page-reads.mjs";
import {syncBusy, syncVisiblePage} from "./controller.mjs";

let ticker = 0;
// One small request: the server's change number. Plain fetch, so it never shows a progress bar or touches the offline store.
async function readMarker() {
  if (!state.me) return undefined;
  let response;
  try {
    // 一直没回应也要有个头，不然网络恢复了这里还卡着，页面不会补核对。
    response = await withinTime(signal => fetch("/api/v1/sync-marker", {credentials:"same-origin", cache:"no-store", signal,
      headers:{Accept:"application/json"}}), 30000);
  } catch { throw new Error("offline"); }
  if (!response.ok) {
    const wait = response.status === 429 ? retryAfterDelay(parseRetryAfter(response.headers.get("Retry-After"), Date.now())) : 0;
    throw Object.assign(new Error("sync marker " + response.status), {retryAfterMs: wait});
  }
  const revision = (await response.json())?.data?.revision;
  if (!Number.isSafeInteger(revision)) throw new Error("sync marker");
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
