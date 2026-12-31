import { bindLecture, unbindLecture, hasLectureBridge } from './native-lecture.mjs';
import { beginPageRequests, isRequestAbort } from "./core/requests.mjs";
import { api } from "./core/api.mjs";
import { retryUntil } from "./core/retry-after.mjs";
import { legacyPages, settingsTabs } from "./core/constants.mjs";
import { $, $$, e, icon } from "./core/dom.mjs";
import { num } from "./core/format.mjs";
import { atHome, readRoute, updateRoute, mobilePage, activeNavigation, availablePage } from "./core/router.mjs";
import { resetSessionIndexes } from "./core/session-index-state.mjs";
import { runtime, state } from "./core/state.mjs";
import { storage } from "./core/storage.mjs";
import { renderLogin, renderInitializationError, sessionStarted, renderSiteLoginSetup, siteLoginSetupWanted } from "./pages/login.mjs";
import { loadTodos, paintTodos, renderTodos, syncTodosPage, todosSyncBusy } from "./pages/todos.mjs";
import { renderDailyNotes, notesTabs } from "./pages/daily-notes.mjs";
import { forgetOfflineLogin, getOfflineRuntime, useSavedOfflineIdentity } from "./offline/runtime.mjs";
import { refreshFutureTodos } from "./pages/unscheduled-todos.mjs";
import { hasFloatingNoteDraft, loadDailyNotes, notesSyncBusy, paintDailyNotesPage } from "./daily-notes-controller.mjs";
import { diaryShell, diarySessionReady, forgetDiaryPlace, mountDiary, refreshDiary } from "./diary-controller.mjs";
import { restoreMeta } from "./diary-meta.mjs";
import { allowBook, forgetBook } from "./diary-book.mjs";
import { localCopies, withinTime } from "./core/local-first.mjs";
import { markPageBehind } from "./core/page-reads.mjs";
import { siteLoginKeptNotice, siteLoginListenTabs, siteLoginMarkSeen, siteLoginOnAnswer, siteLoginSeen, siteLoginTellTabs, siteLoginVeil }
  from "./core/site-login-local.mjs";
import { forgetSession, rememberSession, sameIdentity, savedSession } from "./core/saved-session.mjs";
import { skeleton } from "./ui/components.mjs";
import { replacePageContent, stopPageEntry } from "./ui/entry.mjs";
import { stopActiveVoiceRecording } from "./core/voice-input.mjs";
import { setMenu, syncMenu } from "./ui/menu.mjs";
import { closeModal } from "./ui/modal.mjs";
import { closePopover } from "./ui/popover.mjs";
import { segmented } from "./ui/segmented.mjs";
import {mobileNavigation, paintNavigation, mobileModuleMenu, sidebarNavigation, settingsNavigation, syncWorkbenchNavigation,
  renderSidebarResizer, setupSidebarResize,
  syncMobileViewport, setupMobileViewport, paintMobileBuildInfo} from "./ui/workbench.mjs";
import {paintSyncStatus} from "./ui/sync-status.mjs";
import {paintSettingsBadge, renderSettingsTab, settingsAbout, settingsSlot} from "./pages/workbench-settings.mjs";
import {renderAiReports} from "./pages/ai-reports.mjs";
import {loadAiReports} from "./ai-reports-controller.mjs";
import {loadIdeas, renderIdeas} from "./pages/ideas.mjs";
import {buddyAvailable, BUDDY_THUMB, loadBuddy, renderBuddy} from "./pages/fish-buddy.mjs";
import {forgetDataCenter, paintDataCenterAlert} from "./pages/data-center.mjs";
import {renderContentReview} from "./pages/content-review.mjs";
const reviewHomeHref = "?page=review&account=V%E5%AD%97";
import {loadContentReview, paintContentReviewPage, prefetchContentReview, syncReviewAccountLinks} from "./review-controller.mjs";
import {focusChip, openFocusFromRoute, refreshFocus, refreshTodoMeta, startFocusClock} from "./focus-controller.mjs";
import {loginKeepRecordings, recordingLibraryHooks, voiceOwner} from "./recording-hooks.mjs";
import {closeHistory} from "./history-recordings.mjs";
import {readingEntry, readingOpen, dismissReading, resumeReading} from "./reading-room.mjs";

import {beginTouchProgress, transitionRoute} from "./core/touch-feedback.mjs";
const PAGE_HEADERS = {
  review: ["内容复盘", "数据表现与爆款方法沉淀"],
  todos: ["每日待办", "今日任务与日程安排"],
  notes: ["碎碎念", "随时记录想法与状态"],
  diary: ["日记", "一天一篇，说出来就行"],
  ideas: ["想法池", "碎碎念里的灵感，想好了就转成待办"],
  buddy: ["鱼搭子", "阿雅和二哈在不在忙，交办的事办到哪了"],
  "ai-reports": ["AI 日报", "日报和周报"],
  settings: ["设置", "通用、待办、录音、API 和账号安全"]
};
export function syncLibraryHeading(open) {
  const heading = $('#page-header .page-head-titles');
  if (!heading || state.page !== 'notes') return;
  const [title, subtitle] = open ? ['录音库', '查看文字、回听原声'] : PAGE_HEADERS.notes;
  const h1 = $('h1', heading), sub = $('.page-head-sub', heading);
  if (h1 && h1.textContent !== title) h1.textContent = title;
  if (sub && sub.textContent !== subtitle) sub.textContent = subtitle;
}
// 两端都直接显示头像和名称。这里只导航，进入鱼搭子页面后才读状态。
function buddyEntry() {
  return buddyAvailable() ? `<a class="buddy-entry${state.page === "buddy" ? " active" : ""}" href="?page=buddy" data-nav="buddy" ` +
    `aria-label="鱼搭子" title="鱼搭子：阿雅和二哈"${state.page === "buddy" ? ' aria-current="page"' : ""}><img src="${BUDDY_THUMB}" alt="" ` +
    `width="32" height="32" decoding="async"><span>鱼搭子</span></a>` : "";
}
function renderPageHeader() {
  const [defaultTitle, defaultSub] = PAGE_HEADERS[activeNavigation()] || PAGE_HEADERS.review;
  const title = defaultTitle, subtitle = defaultSub;
  // 2026-12-16：V字 / Z极客 改成内容复盘页里的顶部标签；AI 日报不再切账号。
  // No login button anywhere: the owner signs in only by opening ?page=login directly.
  const actions = `<div class="head-actions">${focusChip()}${readingEntry()}${buddyEntry()}</div>`;
  return `<div class="heading-left">${backButton()}<div class="page-head-titles"><h1>${e(title)}</h1>\
<p class="page-head-sub">${e(subtitle)}</p></div></div>${actions}`;
}
function availableSettingsTabs() {
  const {appearance, todo, recording, ai, data, security, about, log} = settingsTabs;
  // 网站要登录以后（/auth/me 带 login）：「账号安全」里是退出和改密码，已连接的 AI 助理在「API 管理」里；
  // 「数据管理中心」挨着「API 管理」，只给登录着的主人。
  if (state.me?.publicBusiness) return {appearance, todo, recording, ai, ...(state.me.login === true ? {data, security} : {}), about};
  return {appearance, todo, recording, ai, security, about, log};
}
function mainContent() {
  const tab = state.page === "settings" ? state.settingsTab : "";
  const picker = tab ? `<button type="button" class="settings-picker" data-action="settings-picker" aria-expanded="${tab === 'todo'}">
    <span>${e(availableSettingsTabs()[tab] || '设置')}</span><span>切换分类</span></button>` : "";
  const tabs = tab ? picker + segmented("settings-tab", Object.entries(availableSettingsTabs()), tab, "设置分类", "tab", "page-tabs") : "";
  // data-settings-tab：老版 Windows 往每个标签都塞「桌面端更新」，靠它只在「关于与更新」里露出来（workbench.css）。
  return `<div id="page-header" class="page-head"${tab ? ` data-settings-tab="${e(tab)}"` : ""}>${renderPageHeader()}</div>${tabs}` +
    `<div id="page-content"></div>` +
    // 断网时 #page-content 会藏起来，待处理的内容和 App 放进来的卡片在它外面，照样能看，页面重画也不会冲掉。
    (tab === "about" ? settingsAbout() + '<section class="card panel settings-offline-card" aria-label="本地待处理">' +
      '<h2>本地待处理</h2><div id="offline-settings-entry"></div></section>' : settingsSlot(tab));
}
function backButton() {
  return `<button class="icon-button site-back" type="button" aria-label="返回" title="返回"
    ${atHome() ? 'hidden' : ''}>${icon('arrow',19)}</button>`;
}
function reuseShell() {
  const shell = $(".shell"), main = $("#main");
  if (!main || shell?.dataset.session !== String(runtime.sessionEpoch) || shell.dataset.user !== state.me?.id) return false;
  setMenu(false);
  for (const link of $$(".nav-item,.mobile-nav-item,.mobile-bar .buddy-entry", shell)) {
    const current = link.dataset.nav === activeNavigation();
    link.classList.toggle("active", current);
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  syncWorkbenchNavigation();
  syncReviewAccountLinks(state.account || "V字");
  const back = $(".mobile-bar .site-back",shell);
  if (back) back.hidden = atHome();
  main.innerHTML = mainContent();
  paintMobileBuildInfo();
  return true;
}
function renderShell() {
  redirectMobileArticlePage();
  if (state.page === "settings" && !Object.hasOwn(availableSettingsTabs(), state.settingsTab))
    state.settingsTab = "todo";
  stopActiveVoiceRecording();
  stopPageEntry();
  closePopover({ restoreFocus: false });
  if (reuseShell()) {
    renderPage();
    return;
  }
  $("#app").innerHTML = `<div class="shell" data-session="${runtime.sessionEpoch}" data-user="${e(state.me.id)}"><aside id="site-nav" \
class="sidebar" aria-label="主要导航"><div class="sidebar-brand"><a \
href="?page=review&amp;account=${e(encodeURIComponent(state.account || "V字"))}" class="brand" data-nav="review">\
<span class="brand-mark" aria-hidden="true"></span><span class="brand-title">好多鱼工作台</span></a>\
<button class="icon-button mobile-menu" data-action="menu" aria-label="关闭导航" aria-expanded="false" aria-controls="site-nav">${icon(
 "close")}</button></div><button class="nav-item sidebar-search" type="button" data-action="site-search" aria-label="搜索" title="搜索（Ctrl+K）" \
aria-keyshortcuts="Control+K" aria-haspopup="dialog">${icon("search", 18)}<span class="nav-label">搜索</span><kbd class="nav-label">Ctrl K</kbd></button>\
<nav class="nav-list" tabindex="0" aria-label="模块导航">${sidebarNavigation()}</nav><div \
class="sidebar-bottom"><button type="button" class="sync-status" data-action="sync-time"></button>${settingsNavigation()}</div>\
</aside>${renderSidebarResizer()}<div class="workspace"><header class="mobile-bar">\
${backButton()}<span class="mobile-brand">好多鱼工作台</span>${mobileModuleMenu()}${buddyEntry()}${readingEntry()}\
<span class="mobile-bar-meta"><small class="mobile-build-info"></small>\
<small class="sync-status"></small></span>${focusChip()}\
<button class="icon-button mobile-search-trigger" type="button" data-action="site-search" aria-label="搜索" aria-haspopup="dialog">${icon("search", 19)}</button>\
<a class="icon-button mobile-settings-trigger" href="?page=settings&amp;tab=todo" data-nav="settings" \
aria-label="设置">${icon("settings", 20)}</a></header>\
<main id="main" class="content" \
tabindex="-1">${mainContent()}</main>${mobileNavigation()}</div></div>`;
  paintMobileBuildInfo();
  resumeReading();
  paintSyncStatus();
  paintDataCenterAlert();
  syncMenu();
  setupSidebarResize();
  setupMobileViewport();
  renderPage();
}
function redirectMobileArticlePage() {
  const page = mobilePage(state.page);
  if (page === state.page) return false;
  state.page = page; updateRoute();
  return true;
}
function handleResponsiveLayout() {
  syncMobileViewport();
  syncMenu();
  const redirected = redirectMobileArticlePage();
  if (redirected && state.me) renderShell();
  return redirected;
}
// link：从页面里点过去的（不是底栏、侧栏），返回时回到点它的那一页。
function navigateLink(page, link = false) {
  const target = mobilePage(page);
  const same = target === state.page && 
    (page !== "settings" || state.settingsTab === "todo") && (page !== "todos" || !state.todoDate && !state.todoPanel);
  if (same && !$("#overlay")?.firstChild && !runtime.activePopover) {
    setMenu(false);
    return;
  }
  navigate(page, undefined, link);
}
function navigate(page, tab, link = false) {
  page = mobilePage(page);
  const legacy = Object.hasOwn(legacyPages, page) ? legacyPages[page] : null;
  if (legacy) page = "settings";
  if (!availablePage(page)) return;
  state.page = page;
  if (page === "todos") { state.todoDate = ""; state.todoPanel = ""; }
  if (page === "settings") {
    const resolved = tab === "keys" || tab === "openai" ? "ai" : tab === "workspace" ? "todo" : tab;
    state.settingsTab = legacy || (Object.hasOwn(settingsTabs, resolved) ? resolved : "todo");
  }
  // 设置从哪里打开就回哪里，换设置里的分类不多记一步。
  updateRoute(true, {exitReviewArchive:true, mode:link || page === "settings" ? "link" : "bar"});
  closeModal();
  return transitionRoute(() => {
    renderShell();
    window.scrollTo({ top: 0, behavior: "instant" });
  });
}
function pageLoading(page) {
  if (page === "review") return renderContentReview(state.account || "V字");
  if (page === "todos") return renderTodos();
  if (page === "notes") return renderDailyNotes();
  if (page === "ai-reports") return renderAiReports();
  if (page === "diary") return diaryShell();
  if (page === "ideas") return renderIdeas();
  if (page === "buddy") return renderBuddy();
  return skeleton();
}
function setPageBody(html, page, animate = true) {
  if (page === "review") {
    if (html) replacePageContent(html, animate);
    else paintContentReviewPage();
  }
  else if (page === "todos") paintTodos();
  else if (page === "notes") paintDailyNotesPage();
  else if (page === "ai-reports" || page === "diary" || page === "buddy") return;
  else replacePageContent(html, animate);
}
const phoneScope = () => getOfflineRuntime()?.state.scope || "";
let renderedScope = "";
async function renderPage({foreground = false, signal} = {}) {
  if (redirectMobileArticlePage()) { renderShell(); return; }
  renderedScope = phoneScope();
  if (!foreground) { stopPageEntry(); closePopover({ restoreFocus: false }); }
  const version = ++runtime.renderVersion, page = state.page;
  const context = beginPageRequests();
  context.silent = foreground;
  const abort = () => context.controller.abort();
  signal?.addEventListener("abort", abort, {once:true});
  const counter = $("#page-count");
  if (counter) counter.hidden = true;
  if (!foreground) runtime.checkingPage = false;
  const hasTodos = page === "todos";
  const finishProgress = foreground ? () => {} : beginTouchProgress();
  if (!foreground) replacePageContent(pageLoading(page));
  if (hasTodos) {
    const loading = loadTodos(context);
    if (foreground) await loading;
  }
  if (!foreground) $("#page-content")?.setAttribute("aria-busy", "true");
  let painted = false;
  try {
    let html = "";
    switch (page) {
      case "todos":
        html = renderTodos();
        break;
      case "notes":
        await loadDailyNotes();
        break;
      case "ai-reports":
        await loadAiReports({resetDate:!foreground, silent:foreground, signal});
        break;
      case "diary":
        if (!foreground) await mountDiary(context.controller.signal);
        break;
      case "ideas":
        html = await loadIdeas(context);
        break;
      case "buddy":
        await loadBuddy(context);
        break;
      case "review":
        await loadContentReview(context);
        break;
      case "settings":
        paintSettingsBadge();
        paintDataCenterAlert();
        // 断着网打开的设置什么也没读到：记成还没核对，网站重新答应了自动同步会重读一遍。
        if (!foreground && getOfflineRuntime()?.state.online === false) markPageBehind(true);
        html = await renderSettingsTab(context);
        break;
    }
    if (!signal?.aborted && version === runtime.renderVersion && state.me && (!foreground || !editingCurrentPage())) {
      painted = true;
      setPageBody(html, page, !foreground);
      if (counter?.isConnected) {
        counter.hidden = true;
        counter.textContent = "";
      }
    }
  } catch (err) {
    // Auto sync keeps the last good view on a failed quiet read and shows "离线，会自动重试" instead.
    if (foreground) throw err;
    if (!isRequestAbort(err) && !err.staleSession && version === runtime.renderVersion && state.me) setPageBody(`<div class="card ` +
      `error-panel" role="alert"><span class="empty-icon">${icon("info", 23)}</span><h3>本次数据读取失败</h3><p>${e(err.message)}</p>` +
      `<button class="btn" data-action="refresh">${icon("refresh")}重新加载</button></div>`, page);
  } finally {
    signal?.removeEventListener("abort", abort);
    finishProgress();
    if (!foreground && version === runtime.renderVersion) $("#page-content")?.setAttribute("aria-busy", "false");
  }
  return painted;
}
function editingCurrentPage() {
  if ($("#overlay")?.firstChild || $(".is-recording,.is-transcribing") || runtime.activePopover || hasFloatingNoteDraft()) return true;
  // Focus in a box or picker means someone is typing or choosing right now.
  if (document.activeElement?.matches(`input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit]),
    textarea,select,[contenteditable=true]`)) return true;
  // 碎碎念 keeps its own drafts (小标题, entries) and knows which entry is open; its date pickers are not drafts.
  if (state.page === "notes") return notesSyncBusy();
  // Elsewhere: words typed into a visible box and not sent yet.
  return Array.from(document.querySelectorAll("#main textarea,#main input:is([type=text],[type=search],:not([type]))")).some(field =>
    field.offsetParent !== null && field.value !== field.defaultValue);
}
let foregroundRead;
// Auto sync (web/core/auto-sync.mjs) calls this after another device saved. Pages update in place where they can;
// the rest re-read quietly, keeping scroll. Resolves false when the person is busy here, so sync waits and retries.
// behind：页面上有拿手机里存的顶上的，连没变化的也要重读一遍。
export async function syncVisiblePage(wanted) {
  runtime.checkingPage = true;
  try {
    const done=await readVisiblePage(wanted);
    if(done&&['notes','todos'].includes(state.page)&&typeof globalThis.window?.dispatchEvent==='function'&&typeof CustomEvent==='function')
      window.dispatchEvent(new CustomEvent('notes-links-refresh'));
    return done;
  } finally { runtime.checkingPage = false; }
}
async function readVisiblePage({behind = false} = {}) {
  if (!state.me || foregroundRead) return !foregroundRead;
  // 网站有变化（可能是别的设备开始/结束了专注或改了标签）：顶栏专注按钮和待办上的累计跟着更新。
  void refreshFocus(); refreshTodoMeta();
  if (state.page === "settings" && state.settingsTab === "security") return true;
  if (state.page === "todos") {
    const done = await syncTodosPage(behind);
    if (done !== null) return done;
  }
  if (syncBusy() || $("#page-content")?.getAttribute("aria-busy") === "true") return false;
  if (state.page === "diary") return refreshDiary();
  const route = location.href, epoch = runtime.sessionEpoch;
  const top = window.scrollY, left = window.scrollX;
  const interaction = new AbortController();
  foregroundRead = interaction;
  // A tap or key during the quiet read means the person is acting: drop this read and try again later.
  for (const event of ["pointerdown","wheel","keydown"]) {
    window.addEventListener(event, () => interaction.abort(), {once:true, passive:true, signal:interaction.signal});
  }
  try {
    let painted;
    try { painted = await renderPage({foreground:true, signal:interaction.signal}); }
    catch (error) { if (isRequestAbort(error) || interaction.signal.aborted) return false; throw error; }
    // Moved to another page or signed out: that page read fresh data itself.
    if (location.href !== route || epoch !== runtime.sessionEpoch) return true;
    // Someone started typing or tapped while the read was out: the page was left as it was, so try again later.
    if (!painted || interaction.signal.aborted) return false;
    if (document.visibilityState === "visible" && (top !== window.scrollY || left !== window.scrollX))
      window.scrollTo({top, left, behavior:"instant"});
    return true;
  } finally { interaction.abort(); foregroundRead = null; }
}
// Typing, an open menu or dialog, or a half-written draft: never repaint under it.
export function syncBusy() {
  if (readingOpen()) return true;
  if (state.page === "todos") return todosSyncBusy() || editingOutsideTodos();
  return editingCurrentPage();
}
function editingOutsideTodos() {
  return Boolean($("#overlay")?.firstChild || $(".is-recording,.is-transcribing") || runtime.activePopover || hasFloatingNoteDraft());
}
// 日记开关晚于首屏回来时，换上日记入口和碎碎念里的想法池标签。
function paintModuleLinks() {
  if (!$('.shell')) return;
  paintNavigation($('.nav-list'), sidebarNavigation);
  paintNavigation($('.mobile-nav'));
}
function paintDiaryEntrance() {
  if (!$('.shell')) return;
  paintModuleLinks();
  const tabs = $('#daily-notes > .notes-view-tabs');
  if (tabs) tabs.outerHTML = notesTabs();
  if (state.page === 'ideas') {
    $('#page-header').innerHTML = renderPageHeader();
    if (!$('.ideas-tabs')) $('.ideas-page')?.insertAdjacentHTML('beforebegin', notesTabs('ideas'));
  }
}
// 网站明确说日记页关了：手机里存的日记一起清掉，正开着就离开这一页。
function closeDiary(keepCopies = false) {
  closeHistory(document.querySelector('.rl-history'),true);
  state.historyRecordings = false;
  state.diaryPage = false;
  allowBook(false);
  void forgetBook({keepCopies});
  paintDiaryEntrance();
  if (state.page === 'diary') navigate('review');
}
runtime.diaryUnavailable = temporary => {
  if (state.diaryPage) { closeModal(); closeDiary(temporary); }
};
function prepareRecordingFlag(me) {
  closeHistory(document.querySelector('.rl-history'),true);
  // 没问到之前先保留本机原声，只有明确关停才算关闭。日记必须重新核实身份。
  if (state.recordingLibrary !== true) state.recordingLibrary = null;
  const saved = savedSession();
  state.historyRecordings = false;
  state.diaryPage = false; // 上次显示过日记不能代替本次主人验证。
  // 同一登录账号上次开过录音，可以在等待新答复时先录到本机。不能用这份许可读日记或打开录音库。
  state.pendingRecordingScope = state.recordingLibrary === null && saved?.diaryPage && sameIdentity(saved.me, me) &&
    me?.login === true && /^[a-f0-9]{64}$/.test(me.recordingScope || '') ? me.recordingScope : '';
  if (state.pendingRecordingScope) paintModuleLinks();
  return saved;
}
let cancelRecordingProbe;
function loadRecordingFlag(initEpoch) {
  cancelRecordingProbe?.();
  const native = hasLectureBridge(), me = state.me;
  const active = () => initEpoch === runtime.sessionEpoch && sameIdentity(me, state.me);
  let pending, asking, retryTimer, retryMs = 10000, stopped = false;
  const clearRetry = () => {
    clearTimeout(retryTimer);
    window.removeEventListener?.('online', probe);
  };
  cancelRecordingProbe = () => { stopped = true; clearRetry(); pending?.abort(); };
  const saved = prepareRecordingFlag(me);
  // A working Wi-Fi connection does not imply the site is reachable. Bind the last
  // verified account immediately, even while the request is still waiting on a proxy.
  if (native) bindLecture(null, true);
  async function probe() {
    clearRetry();
    if (stopped || !active() || pending) return;
    const controller = pending = new AbortController();
    // 网页没有定时重问，慢代理第一次就要等得起；手机录音那边 5 秒问不到会自己再问。
    const timer = setTimeout(() => controller.abort(), native ? 5000 : 30000);
    try {
      const flag = await api('/recordings/enabled', { signal: controller.signal, beforeSession: true,
        headers: native ? { 'X-Recording-Client': 'android-v1' } : {} });
      if (stopped || !active() || controller.signal.aborted) return;
      if (typeof flag?.enabled !== 'boolean') throw new Error('录音开关暂不可用');
      const hadLibrary = state.recordingLibrary;
      state.pendingRecordingScope = '';
      state.recordingLibrary = flag?.enabled === true;
      const hadDiary = state.diaryPage;
      const verified = state.recordingLibrary && flag?.diaryPage === true && state.me?.login === true &&
        /^[a-f0-9]{64}$/.test(state.me.recordingScope || '') && flag.diaryScope === state.me.recordingScope;
      if (verified && (!hadDiary || flag.diaryArchive !== true)) {
        // 新会话先丢弃旧目录及正文，确认本人后重新拉取。未发项另存。
        await forgetBook();
        if (stopped || !active() || controller.signal.aborted) return;
      }
      state.historyRecordings = verified && flag.historyRecordings === true;
      if (!state.historyRecordings) closeHistory(document.querySelector('.rl-history'),true);
      state.diaryPage = verified;
      if (verified) void restoreMeta();
      allowBook(verified && flag.diaryArchive === true, verified && flag.diaryScope);
      // 开关可能比首屏晚回来，只更新导航和标签，保留正在输入的文字。
      if (!saved || saved.diaryPage !== state.diaryPage) rememberSession(state.me, { diaryPage: state.diaryPage });
      if (state.diaryPage && !hadDiary) paintDiaryEntrance();
      else if ((hadDiary || saved?.diaryPage) && !state.diaryPage) closeDiary();
      else if (Boolean(hadLibrary) !== state.recordingLibrary) paintModuleLinks();
      if (flag.auto_organize === true) void recordingLibraryHooks().autoOrganize();
      if (bindLecture(flag) === false) throw new Error('暂未收到手机录音开关');
      if (state.page === 'notes') paintDailyNotesPage();
      else if (state.recordingLibrary) void recordingLibraryHooks().flushVoices();
    } catch (error) {
      if (stopped || !active()) return;
      if ([403,503].includes(error?.status)) runtime.diaryUnavailable(error.code === 'DIARY_UNVERIFIED');
      if (!native) {
        if (state.recordingLibrary === null) window.addEventListener('online', probe, { once: true });
        return;
      }
      if (error?.status === 401 || error?.status === 403) {
        unbindLecture();
        paintModuleLinks();
        if (state.page === 'notes') paintDailyNotesPage();
        return;
      }
      // A timeout, DNS failure, rate limit or malformed response cannot revoke a grant.
      // Retry on reconnection, or with backoff if Android keeps reporting "online".
      window.addEventListener('online', probe, { once: true });
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        retryTimer = setTimeout(probe, Math.max(retryMs, error?.retryAfterMs || 0));
        retryMs = Math.min(300000, retryMs * 2);
      }
    } finally {
      clearTimeout(timer);
      pending = null;
    }
  }
  // 正在问就等这一次，没在问就再问一次。点「接着说」时也用它。
  runtime.askRecordings = () => asking ||= probe().finally(() => { asking = null; });
  // 直接打开日记地址时，首屏要等这第一问的结果。
  return runtime.askRecordings();
}
// 上次核实过身份、这次又直接开在已经会「先看手机里的」那些页：先画出来，身份在后面核实。
// 其余页面接进来时，把页面名加到这里就行。
// 内容复盘可先画，日记要重新核验主人。待办和碎碎念先认下上次的身份。
const localFirstPages = ["todos", "notes", "review"], pagesByScope = ["todos", "notes"];
const openingPage = () => mobilePage(new URLSearchParams(location.search).get("page"));
function openFromPhone(freshLogin) {
  const saved = freshLogin ? null : savedSession(), page = openingPage();
  if (page === "diary" && state.recordingLibrary !== true) state.recordingLibrary = null;
  if (!saved || !localFirstPages.includes(page)) return null;
  // 网站要登录以后（这台见过要登录）：照样按手机里存的先摆好，但先不露出来，等网站认出是同一个人再露（siteLoginVeil）；
  // 存的是公开时期的身份就不用（core/site-login-local.mjs）。
  const veiled = siteLoginSeen();
  if (veiled && saved.me?.login !== true) return null;
  // 录音开关也还没问到：按「待确认」算，这几秒里说的话照样先在手机里留一份原声。
  Object.assign(state, {me: saved.me, accounts: saved.accounts, diaryPage: false, recordingLibrary: state.recordingLibrary || null});
  let open;
  const booting = new Promise(resolve => { open = resolve; });
  runtime.booting = booting;
  const early = {me: saved.me, shown: false, confirmed: false,
    show() {
      early.shown = true;
      if (veiled && !early.confirmed) siteLoginVeil(true);
      readRoute();
      updateRoute();
      renderShell();
    },
    release() { if (runtime.booting === booting) runtime.booting = null; open(); }};
  // 网站一答「我是谁」、是同一个人就露（不等核对数据范围、存身份那些，见 offline/runtime.mjs）；没答上来或不是这个人照旧藏着。
  // 只有登录了才答的变化号先答上来也露：网站要登录时只有一个主人，存的又是登录后的身份（上面核对过），答上来就是这个人。
  if (veiled) siteLoginOnAnswer(me => {
    early.confirmed = me?.siteLoginPassed === true || sameIdentity(early.me, me);
    if (early.confirmed && early.shown) siteLoginVeil(false);
  });
  if (!pagesByScope.includes(page)) early.show();
  return early;
}
// 网络连着但一直不回应时，账号列表最多等 10 秒，到点就用上次存的。从没存过才一直等。
// 身份已经核实、页面也已经在用（kept）时，账号列表不管怎么没读到，都只用上次存的，不动页面，正在打的字不会丢。
async function readAccounts(me, kept) {
  const saved = savedSession(), known = sameIdentity(saved?.me, me) ? saved.accounts : [];
  const read = signal => api("/accounts", {beforeSession: true, signal});
  if (!known.length && !kept) return read();
  return (known.length ? withinTime(read, 10000) : read()).catch(error => {
    if (error.status !== 401 && error.code !== "OFFLINE_SCOPE_CHANGED" && (kept ? !isRequestAbort(error) : error.code === "NETWORK_UNAVAILABLE")) return known;
    throw error;
  });
}
// 切到碎碎念、待办时还没认下身份（本机库开得慢，或没存着），那次读取按「还不知道是谁」作废了。
// 核实完补读一次，页面不重画，已经填的字不动。
async function readAgain() {
  if (renderedScope === phoneScope()) return;
  renderedScope = phoneScope();
  const version = runtime.renderVersion, content = $("#page-content"), here = () => version === runtime.renderVersion && content?.isConnected;
  if (state.page === "todos") { refreshFutureTodos(); void loadTodos(); }
  if (state.page !== "notes") return;
  content?.setAttribute("aria-busy", "true");
  try {
    await loadDailyNotes();
    if (here()) paintDailyNotesPage();
  } catch { /* 读不到时页面自己会写清楚 */ }
  finally { if (here()) content.setAttribute("aria-busy", "false"); }
}
// 网站一时出错或太忙，不等于身份失效。页面已经按手机里存的在用，就接着用，写入留在手机里，后台再核实。
const stillUsable = error => error?.status === 429 || error?.status >= 500 || error?.notFromSite === true;
// 页面已经在用，后台核实才发现换了人或登录失效：旧页面马上停写，忘掉上次的身份，重开页面。没传完的仍留在原来那个人名下。
function reopen() {
  if (!state.me) return;
  dismissReading();
  runtime.identityLost = null;
  forgetSession(); resetSessionIndexes(); state.me = null;
  location.reload();
}
function savedViews() {
  try {
    const views = JSON.parse(storage.get("haoduoyu.views") || "[]");
    return Array.isArray(views) ? views.filter((v) => typeof v?.id === "string" && typeof v.name === "string" && v.filters && typeof v.
      filters === "object" && Array.isArray(v.columns)).slice(-20) : [];
  } catch {
    return [];
  }
}
// 登录没了（退出、过期、在别处被退出）：先把页面清空，等手机里存的身份和副本删完再回登录页；没传完的修改、草稿、冲突留着，
// 日记还没存上的分数和小标题也留着（diary-meta.mjs）。页面画过内容的，告诉别的标签页一起退，再整页重新打开，内存里的也不留。
async function siteLoginForgetLocal() {
  forgetSession();
  forgetDiaryPlace();
  forgetDataCenter();
  await forgetBook().catch(() => {});
  await forgetOfflineLogin().catch(() => {});
}
// 先遮住整页（录音面板、弹窗都在下面）；正在录的停下、按开录时的身份存进这台设备（最多等 8 秒，recording-hooks.mjs），
// 不会因为登录没了丢原声、也不标成不要了，同一个人登录回来照常补传。同时来的几次（几个请求一起 401、点退出时别处也退了）只办一次。
// me：听到 401 的地方已经先清了身份，带着清之前的那个人来（点退出、别的标签页退出时身份还在）。
runtime.loginLost = ({fromTab = false, me = null} = {}) => runtime.siteLoginLeaving ||= (async () => {
  dismissReading();
  const painted = Boolean(document.getElementById("page-content")), who = voiceOwner(me || state.me);
  siteLoginVeil(true, {over: true});
  state.me = null; closeModal();
  siteLoginKeptNotice(false);
  const kept = await Promise.race([loginKeepRecordings(who).catch(() => false), new Promise(resolve => setTimeout(resolve, 8000, false))]);
  if (kept) siteLoginKeptNotice(true);
  if (painted) $("#app").innerHTML = "";
  await siteLoginForgetLocal();
  if (painted && !fromTab) siteLoginTellTabs();
  if (painted) { location.replace("/"); return; }
  runtime.siteLoginLeaving = null;
  renderLogin();
})();
// 改了密码、撤销了连接，就重画当前这页。
runtime.loginRefresh = () => { if (state.me) void renderPage(); };
// 打开前登录这块先做的：主人第一次设用户名密码的那一页，不用先问「我是谁」（画了就返回 true）；
// 同一浏览器里别的标签页退出了，这页画着内容的也一起退（只挂一次）。
function siteLoginBeforeInit() {
  if (siteLoginSetupWanted()) { renderSiteLoginSetup(); return true; }
  if (!runtime.siteLoginTabsHeard) {
    runtime.siteLoginTabsHeard = true;
    siteLoginListenTabs(() => { if (document.getElementById("page-content")) void runtime.loginLost?.({fromTab: true}); });
  }
  return false;
}
// 认出是谁以后：网站要登录的记下「这台见过要登录」。还开着旧的管理员登录地址（收藏的 ?page=login）时，
// 网站要登录且已经登录好了就去掉它、直接进工作台；旧公开模式照旧画登录框（画了就返回 true）。
function siteLoginAfterIdentity(me) {
  if (me.login === true) siteLoginMarkSeen();
  if (new URLSearchParams(location.search).get("page") !== "login") return false;
  if (me.login === true) {
    const here = new URL(location.href);
    here.searchParams.delete("page");
    history.replaceState(null, "", here.pathname + here.search + here.hash);
    return false;
  }
  if (!me.publicBusiness) return false;
  renderLogin();
  return true;
}
async function init({ freshLogin = false } = {}) {
  if (siteLoginBeforeInit()) return;
  resetSessionIndexes();
  const initEpoch = runtime.sessionEpoch;
  runtime.booting = runtime.identityLost = null;
  const early = openFromPhone(freshLogin);
  try {
    state.savedViews = savedViews();
    const asked = api("/auth/me", {beforeSession: true});
    asked.catch(() => {});
    // 手机里什么都没存、直接开内容复盘：核实身份的同时就去读资料，不等身份。
    if (!early && openingPage() === "review") prefetchContentReview().catch(() => {});
    const adopted = early && useSavedOfflineIdentity(early.me.id);
    if (early && !early.shown && await adopted && initEpoch === runtime.sessionEpoch) early.show();
    const me = await asked.catch(async error => stillUsable(error) && await adopted ? early.me : Promise.reject(error));
    if (initEpoch !== runtime.sessionEpoch) return;
    // 和上次是同一个人，已经画出来的页面就不重画，正在看的不会跳走。
    let kept = Boolean(early?.shown) && sameIdentity(early.me, me);
    state.me = me; runtime.identityLost = reopen;
    // 开关查询不挡住首屏。手机用本账号上次核准的录音权限，后台重新核对；直接打开日记地址时才等它。
    const flags = loadRecordingFlag(initEpoch);
    sessionStarted();
    if (siteLoginAfterIdentity(me)) return;
    const open = () => {
      early?.release();
      readRoute();
      if (freshLogin) {
        state.trendOpen = false;
        state.attentionExpanded = false;
      }
      updateRoute();
      renderShell();
      siteLoginVeil(false);
    };
    const ready = () => {
      // Auto sync takes its first change number now, alongside the page's own first reads.
      window.dispatchEvent(new Event("haoduoyu:session-ready"));
      startFocusClock();
      openFocusFromRoute();
    };
    // 身份核实了就放行排队的读写，不等账号列表；先摆好没露的（见过要登录的设备），这时露出来。
    if (kept) {
      siteLoginVeil(false);
      early.release();
      diarySessionReady();
      void readAgain();
    } else if (pagesByScope.includes(openingPage()) || openingPage() === "review") {
      // 手机里还没存过的第一次打开：待办、碎碎念和内容复盘用不到账号列表，也不等它。
      kept = true;
      open();
    }
    if (kept) ready();
    const accounts = await readAccounts(me, kept);
    if (!state.diaryPage && new URLSearchParams(location.search).get("page") === "diary") await flags;
    if (initEpoch !== runtime.sessionEpoch) return;
    state.accounts = accounts.sort((a, b) => ["toutiao", "zhihu", "wechat", "other"].indexOf(a.platform) - ["toutiao", "zhihu", "wechat",
       "other"].indexOf(b.platform));
    rememberSession(me, {accounts: state.accounts});
    if (!kept) {
      open();
      ready();
    }
  } catch (err) {
    if (initEpoch !== runtime.sessionEpoch || err.staleSession || isRequestAbort(err)) return;
    // 手机里存的是另一个人的：忘掉那份，按核实出来的身份重新打开。
    if (early && err.code === "OFFLINE_SCOPE_CHANGED") { forgetSession(); return init(); }
    // 没登录：手机里存的身份、副本删完再画登录框（没传完的留着，见 siteLoginForgetLocal）。
    if (err.status === 401 && !err.offlineScopeFailure) { await siteLoginForgetLocal(); if (initEpoch === runtime.sessionEpoch) renderLogin(); }
    else {
      // 还没画出来就打不开：别留着「已经是谁」，免得后台当成页面开着。
      if (early && !early.shown) state.me = null;
      const retryAt = err.status === 429 ? retryUntil(Date.now(), err.retryAfterMs) : 0;
      let retrying = false;
      renderInitializationError(err.message, () => {
        if (retrying || Date.now() < retryAt) return;
        retrying = true; void init();
      }, {status: err.status});
    }
  } finally { early?.release(); siteLoginOnAnswer(null); }
}
export {
  init,
  handleResponsiveLayout,
  navigate,
  navigateLink,
  renderPage,
  renderShell
};
