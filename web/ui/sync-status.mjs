import {syncStatusText} from "../core/auto-sync.mjs";

let last = {};
// The small "刚刚已同步" / "离线，会自动重试" line in the sidebar (desktop) and the top bar (phone).
export function paintSyncStatus(status = last) {
  last = status;
  const text = syncStatusText(status, Date.now());
  for (const node of document.querySelectorAll(".sync-status")) {
    if (node.textContent !== text) node.textContent = text;
    node.classList.toggle("is-offline", Boolean(status.failed));
  }
}
