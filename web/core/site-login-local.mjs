// 网站要登录以后（2026-12-17），这台设备上跟登录有关的几件事：
// 1. 记下「这台见过网站要登录」：见过以后，打开时先等网站认出是谁再显示内容；断网时只认 7 天内登录核实过的身份，
//    公开时期存下的身份不再拿来解锁（offline/runtime.mjs、controller.mjs）。
// 2. 登录没了（退出、退出所有设备、在别处被退出、过期）时告诉同一浏览器里别的标签页，让它们也清掉、回登录页。
// 3. 见过要登录的设备打开时，按手机里存的先摆好但先不露（siteLoginVeil）：网站认出是同一个人才露（controller.mjs），
//    认不出就换成登录框或出错页（pages/login.mjs），那时才露。只有登录了才答的变化号先答上来，也算认出（siteLoginPassed）。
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

// 整页先藏起来（读屏也读不到），只留一个等待标志；没藏着的时候「露」什么也不做。
// over：登录没了的时候用，等待标志盖在最上面（录音面板、弹窗、提示条都在它下面），底色和页面一样。
let siteLoginVeiled = false;
export function siteLoginVeil(on, {over = false} = {}) {
  if (!on && !siteLoginVeiled) return;
  const app = typeof document === "undefined" ? null : document.getElementById?.("app");
  if (!app) return;
  siteLoginVeiled = on;
  app.style.visibility = on ? "hidden" : "";
  if (on) app.setAttribute("aria-hidden", "true"); else app.removeAttribute("aria-hidden");
  document.getElementById("site-login-wait")?.remove();
  if (!on) return;
  const wait = document.createElement("div");
  wait.id = "site-login-wait"; wait.className = "initial-loading";
  wait.style.cssText = "position:fixed;inset:0" + (over ? ";z-index:2147483646;background:var(--bg)" : "");
  wait.innerHTML = '<span class="hdy-wait is-lg" role="status" aria-label="正在读取"></span>';
  app.before(wait);
}

// 网站答了「我是谁」（offline/runtime.mjs 核实身份时，数据范围还没核对完）：打开时先摆好没露的页面，是同一个人就先露。
let siteLoginAnswerListener = null;
export function siteLoginOnAnswer(listener) { siteLoginAnswerListener = listener; }
export function siteLoginAnswered(me) {
  try { siteLoginAnswerListener?.(me); } catch { /* 露不露交给打开那边照常核实完再定 */ }
}
// 变化号（auto-sync-controller.mjs）从网站直接答上来了：网站要登录时，只有登录着的主人才问得到它，
// 所以这台存的登录后身份还有效，不用再等「我是谁」那一趟（那一趟要多查几次库）。网站退回公开时谁都问得到，那时内容本来就公开。
export function siteLoginPassed() { siteLoginAnswered({siteLoginPassed: true}); }

// 登录没了时正在录的已经存进这台设备：登录框上说一句（只在这个标签页里记着，登录上就不再说）。
const SITE_LOGIN_KEPT_KEY = "haoduoyu.site-login.kept";
export function siteLoginKeptNotice(set) {
  try {
    if (set === true) sessionStorage.setItem(SITE_LOGIN_KEPT_KEY, "1");
    else if (set === false) sessionStorage.removeItem(SITE_LOGIN_KEPT_KEY);
    return sessionStorage.getItem(SITE_LOGIN_KEPT_KEY) === "1";
  } catch { return false; }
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
