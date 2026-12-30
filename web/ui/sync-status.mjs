import {syncStatusText} from "../core/auto-sync.mjs";

let last = {};
// The small "刚刚已同步" / "离线，会自动重试" line in the sidebar (desktop) and the top bar (phone).
export function paintSyncStatus(status = last) {
  last = status;
  const text = syncStatusText(status, Date.now());
  for (const node of document.querySelectorAll(".sync-status")) {
    if (node.textContent !== text) node.textContent = text;
    node.classList.toggle("is-offline", Boolean(status.failed));
    if (node.dataset?.action === "sync-time") {
      const ok = status.syncedAt && !status.failed && !status.checking && !status.waiting;
      node.classList.toggle("is-synced", Boolean(ok));
      const at = status.syncedAt && new Date(status.syncedAt).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai",hour12:false});
      node.title = at ? text + " · 上次同步 " + at + "（北京时间）" : text;
      node.setAttribute("aria-label", node.title);
    }
  }
}
