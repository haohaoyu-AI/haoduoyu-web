// 网站要登录以后（2026-12-17），这台设备上跟登录有关的几件事：
// 1. 记下「这台见过网站要登录」：见过以后，打开时先等网站认出是谁再显示内容；断网时只认 7 天内登录核实过的身份，
//    公开时期存下的身份不再拿来解锁（offline/runtime.mjs、controller.mjs）。
// 2. 登录没了（退出、退出所有设备、在别处被退出、过期）时告诉同一浏览器里别的标签页，让它们也清掉、回登录页。
import { storage } from "./storage.mjs";

const SITE_LOGIN_SEEN_KEY = "haoduoyu.site-login.v1";
export const SITE_LOGIN_OFFLINE_MS = 7 * 86400000;
export const siteLoginSeen = () => storage.get(SITE_LOGIN_SEEN_KEY) === "1";
export function siteLoginMarkSeen() {
  if (!siteLoginSeen()) storage.set(SITE_LOGIN_SEEN_KEY, "1");
}
// 断网、网站没答上来时，手机里上次核实过的身份能不能先用：网站还公开（这台没见过要登录）照旧能用；
// 见过以后只认登录后核实过的、7 天之内核实过的。
export function siteLoginOfflineAllowed(saved, now = Date.now()) {
  if (!siteLoginSeen()) return true;
  const at = Number(saved?.verified_at);
  return saved?.identity?.login === true && Number.isFinite(at) && at <= now + 60000 && now - at < SITE_LOGIN_OFFLINE_MS;
}

let siteLoginChannel;
function siteLoginTabs() {
  if (siteLoginChannel === undefined) {
    try {
      siteLoginChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("haoduoyu-site-login") : null;
      siteLoginChannel?.unref?.();
    } catch { siteLoginChannel = null; }
  }
  return siteLoginChannel;
}
export function siteLoginTellTabs() {
  try { siteLoginTabs()?.postMessage("signed-out"); } catch { /* 别的标签页下次请求时也会收到「请先登录」 */ }
}
export function siteLoginListenTabs(callback) {
  siteLoginTabs()?.addEventListener("message", event => { if (event.data === "signed-out") callback(); });
}
