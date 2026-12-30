// 工作台和书房各占一个标签页，靠名字认：开过的叫回来，没有才新开，不会越点越多。
// 浏览器只认得互相打开过的标签页。主人分别从收藏夹打开的两页彼此不认识，那时会新开一页。
const names = {desk: "haoduoyu-desk", room: "haoduoyu-reading"};
const inRoom = path => path === "/reading" || path.startsWith("/reading/");
export function nameTab(kind) {
  try { window.name = names[kind]; } catch { /* 记不下名字就当普通页 */ }
}
/** 去另一页。被浏览器拦住时返回 false，由调用的地方换别的办法。只能在点击里调用。 */
export function visitTab(kind) {
  const tab = window.open("", names[kind]);
  if (!tab) return false;
  let there = false;
  // 同名的那一页可能已经去了别处，读不到地址就当不在。
  try { there = tab.location.origin === location.origin && inRoom(tab.location.pathname) === (kind === "room"); } catch {}
  if (!there) tab.location.href = kind === "room" ? "/reading/" : "/";
  tab.focus();
  return true;
}
/** 装了新版 Windows 程序时，两边各是一个窗口，由程序来开。 */
export function windowHost() {
  const host = globalThis.window?.__haoduoyuWindows;
  if (!(host?.version >= 1) || typeof window.chrome?.webview?.postMessage !== "function") return null;
  return {kind: host.kind, post(message) { try { window.chrome.webview.postMessage(message); return true; } catch { return false; } }};
}
/** 电脑浏览器才分标签页。手机、平板和各个 App 仍在同一页里切换。 */
export function ownTabs() {
  return typeof window !== "undefined" && !window.chrome?.webview && !window.HaoduoyuApp && !window.HaoduoyuNative &&
    !window.Android && Boolean(window.matchMedia?.("(hover:hover) and (pointer:fine)").matches);
}
