import {state} from "./core/state.mjs";
import {e} from "./core/dom.mjs";
import {nameTab, ownTabs, visitTab, windowHost} from "./core/named-tab.mjs";

// 电脑浏览器：书房自己占一个标签页。新版 Windows 程序：自己占一个窗口，由程序来开。
// 手机、旧版程序，还有标签页被浏览器拦下时，在这一页里切换：保留整个工作台和录音，只在点开时载入书房。
let room = null, parked = null, leavingToDesk = false, moduleAttempt = 0;
// 刷新前这一步历史是不是书房借的。要趁早看：工作台一打开就会改写它。
let inRoom = typeof history !== "undefined" && Boolean(history.state?.readingRoom);
// 告诉 Windows 程序：这一版网站会自己说要开哪个窗口，不用替它拦点击。
if (typeof document !== "undefined" && document.documentElement) document.documentElement.dataset.readingWindows = "1";
// 正在读哪本，只记在这个标签页里：按钮上写书名，刷新以后还能回到这本。退出登录就忘掉。
const lately = {
  read() { try { return JSON.parse(sessionStorage.getItem("haoduoyu.reading") || "null"); } catch { return null; } },
  write(book) {
    try {
      if (book) sessionStorage.setItem("haoduoyu.reading", JSON.stringify(book));
      else sessionStorage.removeItem("haoduoyu.reading");
    } catch { /* 记不下时按钮只写「书房」 */ }
  }
};
export const readingOpen = () => Boolean(room);
const canOpenTab = () => typeof window !== "undefined" && !window.chrome?.webview &&
  !window.HaoduoyuApp && !window.HaoduoyuNative && !window.Android;
export function readingEntry() {
  if (state.me?.login !== true) return "";
  const apart = ownTabs() || Boolean(windowHost()), book = lately.read()?.title;
  const name = book ? `回到《${e(book)}》` : "书房";
  const title = book ? name : ownTabs() ? "书房 · 单独一个标签页，再点回到那一页" :
    !apart && canOpenTab() ? "书房 · 按住 Ctrl 或 ⌘ 点击可在浏览器新标签页打开" : "书房";
  const label = book ? `<span class="reading-return"><small>回到</small><b>《${e(book)}》</b></span>` : "<span>书房</span>";
  return `<button type="button" class="reading-entry${book ? " has-book" : ""}" data-action="open-reading"${apart ? "" : ' aria-haspopup="dialog"'}
    aria-label="${name}" title="${title}">
    <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
    <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/></svg>${label}</button>`;
}
// 换了书、回到书架，按钮上的字跟着换，不重画整页。
function repaintEntries() {
  for (const old of document.querySelectorAll(".reading-entry")) {
    const template = document.createElement("template");
    template.innerHTML = readingEntry();
    if (template.content.firstElementChild) old.replaceWith(template.content.firstElementChild);
  }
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
    current.view = module.mountReading(root, readingBack, switchToDesk, {book:lately.read()?.id, onBook:lately.write});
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
  repaintEntries();
  Array.from(document.querySelectorAll(".reading-entry")).find(el => el.getClientRects().length)?.focus({preventScroll:true});
}
export function openReading(input = {}) {
  if (room || state.me?.login !== true) return;
  const event = input.event || input;
  const host = windowHost();
  if (host?.kind === "desk" && host.post("open-reading-room")) return;
  // 页内那份书房已经开着（上次标签页被拦下），就接着用它，不分成两份。
  if (!parked && ownTabs()) {
    nameTab("desk");
    if (visitTab("room")) return;
  } else if ((event.ctrlKey || event.metaKey) && canOpenTab()) {
    window.open("/reading/", "_blank", "noopener");
    return;
  }
  openRoom();
}
function openRoom() {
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
/** 刷新前在这一页的书房里，就接着打开。登录确认、工作台画好以后叫一次。 */
export function resumeReading() {
  if (!inRoom || state.me?.login !== true) return;
  inRoom = false;
  if (room || parked) return;
  // 还站在原来借的那一步上，补回记号就行，不多加一步。
  if (!history.state?.readingRoom) history.replaceState({...history.state, readingRoom:true}, "");
  openRoom();
}
export function dismissReading() {
  lately.write(null);
  if (!room && !parked) return;
  const {dialog, load, view} = room || parked;
  room = parked = null;
  leavingToDesk = false;
  load.abort();
  view?.destroy();
  dialog.close();
  dialog.remove();
  repaintEntries();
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
    if (!history.state?.readingRoom || state.me?.login !== true) return false;
    openRoom();
  } else if (!room.closing && room.view?.back()) pushRoom();
  else dismissReading();
  return true;
}
