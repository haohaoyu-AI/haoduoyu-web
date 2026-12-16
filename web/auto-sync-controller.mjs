import {createAutoSync} from "./core/auto-sync.mjs";
import {paintSyncStatus} from "./ui/sync-status.mjs";
import {parseRetryAfter, retryAfterDelay} from "./core/retry-after.mjs";
import {state} from "./core/state.mjs";
import {syncBusy, syncVisiblePage} from "./controller.mjs";

let ticker = 0;
// One small request: the server's change number. Plain fetch, so it never shows a progress bar or touches the offline store.
async function readMarker() {
  if (!state.me) return undefined;
  let response;
  try {
    response = await fetch("/api/v1/sync-marker", {credentials:"same-origin", cache:"no-store", headers:{Accept:"application/json"}});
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
    refresh: syncVisiblePage,
    editing: () => Boolean(state.me) && syncBusy(),
    onStatus: paintSyncStatus,
  });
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
