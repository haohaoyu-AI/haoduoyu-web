import {state} from "./core/state.mjs";

// Windows 3.11.10 不允许子框架导航。保留整个工作台和录音，只在点开时载入书房。
let room = null, parked = null, leavingToDesk = false, moduleAttempt = 0;
export const readingOpen = () => Boolean(room);
const canOpenTab = () => typeof window !== "undefined" && !window.chrome?.webview &&
  !window.HaoduoyuApp && !window.HaoduoyuNative && !window.Android;
export function readingEntry() {
  if (state.me?.login !== true) return "";
  const title = canOpenTab() ? "书房 · 按住 Ctrl 或 ⌘ 点击可在浏览器新标签页打开" : "书房";
  return `<button type="button" class="reading-entry" data-action="open-reading" aria-haspopup="dialog" aria-label="书房" title="${title}">
    <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
    <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/></svg><span>书房</span></button>`;
}

async function readingModule() {
  // 由书房独立打包，失败后换一个 URL，避免浏览器记住上次断网的模块。
  const path = "/reading/app.js" + (moduleAttempt ? "?retry=" + moduleAttempt : "");
  try { return await import(path); }
  catch (error) { moduleAttempt++; throw error; }
}
async function readingMarkup(signal) {
  const response = await fetch("/reading/", {signal, credentials:"same-origin", cache:"no-store"});
  if (!response.ok) throw new Error("书房暂时无法打开");
  const template = document.createElement("template");
  template.innerHTML = await response.text();
  const app = template.content.querySelector("#reading-app");
  if (!app) throw new Error("书房暂时无法打开");
  return app;
}
function readingStyle(root) {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/reading/style.css";
  return new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = reject;
    root.append(link);
  });
}
async function loadRoom(current) {
  const {dialog, status} = current;
  const host = document.createElement("div");
  const root = host.attachShadow({mode:"open"});
  host.className = "reading-host";
  dialog.append(host);
  status.textContent = "正在打开书房…";
  const controller = new AbortController();
  current.load = controller;
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const [app, module] = await Promise.race([
      Promise.all([readingMarkup(controller.signal), readingModule(), readingStyle(root)]),
      new Promise((_, reject) => controller.signal.addEventListener("abort", reject, {once:true}))
    ]);
    if (room !== current) return;
    root.append(app);
    current.view = module.mountReading(root, readingBack, switchToDesk);
    status.parentElement.hidden = true;
    root.getElementById("return-home").focus({preventScroll:true});
  } catch {
    host.remove();
    if (room !== current) return;
    status.textContent = "书房暂时无法打开，请检查网络后重试。";
    const retry = document.createElement("button");
    retry.className = "btn";
    retry.textContent = "重试";
    retry.onclick = () => { retry.remove(); void loadRoom(current); };
    status.after(retry);
  } finally { clearTimeout(timer); }
}

// 工作台和书房各保留一页。在 WebView 里也不依赖弹出窗口或子框架。
function switchToDesk() {
  if (!room || room.closing) return;
  const current = room;
  current.focus = current.dialog.querySelector(".reading-host")?.shadowRoot?.activeElement;
  current.view?.pause();
  current.dialog.close();
  parked = current;
  room = null;
  if (history.state?.readingRoom) {
    leavingToDesk = true;
    history.back();
  }
  Array.from(document.querySelectorAll(".reading-entry")).find(el => el.getClientRects().length)?.focus({preventScroll:true});
}
export function openReading(input = {}) {
  if (room || state.me?.login !== true) return;
  const event = input.event || input;
  if ((event.ctrlKey || event.metaKey) && canOpenTab()) {
    window.open("/reading/", "_blank", "noopener");
    return;
  }
  if (parked) {
    room = parked;
    parked = null;
    if (!history.state?.readingRoom) pushRoom();
    room.dialog.showModal();
    room.view.resume();
    if (room.focus?.isConnected) room.focus.focus({preventScroll:true});
    room.focus = null;
    return;
  }
  const dialog = document.createElement("dialog");
  dialog.className = "reading-room";
  dialog.setAttribute("aria-label", "书房");
  dialog.innerHTML = '<div class="reading-wait"><p role="status"></p><button class="btn" type="button">返回工作台</button></div>';
  dialog.querySelector("button").onclick = readingBack;
  dialog.addEventListener("cancel", event => { event.preventDefault(); readingBack(); });
  // 不把查书、翻页、Esc 等输入交给底下的工作台快捷键。Windows 的返回键在 window 上处理。
  dialog.addEventListener("keydown", event => {
    if (event.key === "BrowserBack" || (event.altKey && event.key === "ArrowLeft")) return;
    event.stopPropagation();
  });
  document.body.append(dialog);
  dialog.showModal();
  room = {dialog, status:dialog.querySelector("p")};
  if (!history.state?.readingRoom) pushRoom();
  void loadRoom(room);
}
function pushRoom() {
  history.pushState({...history.state, readingRoom:true}, "");
}
export function dismissReading() {
  if (!room && !parked) return;
  const {dialog, load, view} = room || parked;
  room = parked = null;
  leavingToDesk = false;
  load.abort();
  view?.destroy();
  dialog.close();
  dialog.remove();
}
// 只借一条同地址历史。浏览器、安卓返回键和 Windows 侧键都按面板 → 阅读 → 书房 → 原页返回。
export function readingBack() {
  if (!room) return false;
  if (!room.closing && !room.view?.back()) {
    if (history.state?.readingRoom) {
      room.closing = true;
      history.back();
    } else dismissReading();
  }
  return true;
}
export function readingPopstate() {
  if (leavingToDesk) {
    // 只结清书房借的一步，不让工作台重新渲染、丢失输入或滚动位置。
    leavingToDesk = false;
    if (room && !history.state?.readingRoom) pushRoom();
    return true;
  }
  if (!room) {
    if (!history.state?.readingRoom) return false;
    openReading();
  } else if (!room.closing && room.view?.back()) pushRoom();
  else dismissReading();
  return true;
}
