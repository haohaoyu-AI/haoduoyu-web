import {diaryBack, restoreDiaryStep} from "./diary-controller.mjs";
import {chooseSkin} from "./core/skin.mjs";
import {inputUnscheduledTodo,toggleUnscheduledTodo} from "./pages/unscheduled-todos.mjs";
import {addUnscheduledTodoExtra} from "./pages/unscheduled-todos.mjs";
import { isRequestAbort } from "./core/requests.mjs";
import { handleResponsiveLayout, navigate, navigateLink, renderShell } from "./controller.mjs";
import { startAutoSync } from "./auto-sync-controller.mjs";
import { $, $$ } from "./core/dom.mjs";
import {atHome, homePage, insidePage, landRoute, readRoute, settleRoute, stepBack, syncBackButtons, undoRouteStep,
  updateRoute} from "./core/router.mjs";
import {restoreReviewStep, reviewUp} from "./review-controller.mjs";
import { runtime, state } from "./core/state.mjs";
import { inputTodo, registerTodosClock, selectTodoDate, setTodoPanel, toggleTodo } from "./pages/todos.mjs";
import { closeTodoSuggest, registerTodoSuggest } from "./pages/todo-suggest.mjs";
import { inputTodoTemplate, loadTodoTemplates } from "./pages/todo-templates.mjs";
import { canOpenTodoMenu, openTodoMenu } from "./pages/todo-actions.mjs";
import { changeTodoCompletedMode } from "./pages/todo-preferences.mjs";
import { registerTodoGestures } from "./ui/todo-gestures.mjs";
import { closeMobileMenuOutside, setMenu, syncMenu, trapMobileMenuFocus } from "./ui/menu.mjs";
import { closeModal, requestCloseModal } from "./ui/modal.mjs";
import { closePopover } from "./ui/popover.mjs";
import { toast } from "./ui/toast.mjs";
import { actions } from "./actions.mjs";
import { openFocusFromRoute } from "./focus-controller.mjs";
import { handleFormSubmit } from "./forms.mjs";
import {librarySelected, selectNotesView} from "./daily-notes-controller.mjs";
import {setDailyNotesRouteCategory, setDailyNotesRouteDate} from "./core/daily-notes-state.mjs";
import {paintNavigation, registerNavigationPress, closeMediaNavigation, paintMobileBuildInfo} from "./ui/workbench.mjs";
import {registerAppVoiceButton} from "./app-voice-button.mjs";
import { registerCloudCaptions } from "./cloud-captions.mjs";
import {installRecordingLibrary} from "./recording-hooks.mjs";
import {backToResults, returningToResults, searchKey} from "./site-search.mjs";
import {readingBack, readingPopstate} from "./reading-room.mjs";
import {buddyChatCloseMenu} from "./pages/fish-buddy-chat.mjs";
import {haptic, registerTouchPress, setVibration, touchSubmit, transitionRoute} from "./core/touch-feedback.mjs";
import {installNoteWorkspace} from "./note-workspace.mjs";
// 安卓返回键、Windows 侧键和页面上的返回箭头都走这里：先关盖在上面的，再回这一页的主界面，再回打开它的那一页，
// 最后回首页。已经在首页就返回 false，由 App 自己决定离开。
// 写手排行榜点开的明细：返回先收它，榜单、筛选和位置都不动。
const writerDetail = () => $('dialog.writer-detail[open]');
const buddyMenuOpen = () => state.page === "buddy" && $("#buddy-chat-menu:not([hidden])");
const todoSuggestOpen = () => state.page === "todos" && $("#todo-suggest");
function workbenchBack() {
  if (readingBack()) return true;
  const cancel = $('#rl-dialog-layer [data-rl-action="cancel"],.rl-drop [data-rl-action="drop-no"]');
  const collapse = $('#rl-rec-layer [data-rl-action="collapse"]');
  if (cancel) cancel.click();
  else if (runtime.activePopover) closePopover();
  else if ($("#overlay")?.firstChild) requestCloseModal();
  else if (writerDetail()) writerDetail().close();
  else if (collapse) collapse.click();
  else if ($('#rl-sheet-layer')) return true;
  else if ($(".shell.menu-open")) setMenu(false);
  else if ($(".module-menu[open]")) $(".module-menu[open]").open = false;
  else if (buddyMenuOpen()) buddyChatCloseMenu();
  else if (closeTodoSuggest()) return true;
  else if (!state.me) return false; // 登录页下面没有可回的
  else if (backToResults()) return true;
  else if (diaryBack()) return true;
  else if ($(".is-detail .rl-back")) $(".is-detail .rl-back").click();
  else if ($('#notes-recordings [data-return-library]')) $('#notes-recordings [data-return-library]').click();
  else if ($(".review-list-fullscreen")) $('[data-review-action="toggle-fullscreen"]')?.click();
  else if (notesBack()) return true;
  else if (atHome()) return false;
  else {
    // 录音库不在地址里，盖着的碎碎念停在哪一天都看不见：直接离开，不白按一次。
    const library = state.page === "notes" && librarySelected();
    if (!stepBack(library)) { if (library) navigate(homePage()); else pageUp(); }
  }
  return true;
}
// 碎碎念的时间轴、标签管理不在地址里：先回上一级。录音库在底栏里自成一页，不走这里。
function notesBack() {
  if (state.page !== "notes" || librarySelected()) return false;
  const labels = $("#notes-labels"), history = $("#notes-history");
  const up = labels && !labels.hidden ? "history" : history && !history.hidden ? "today" : "";
  const tab = up ? $(`#daily-notes [data-notes-view="${up}"]`) : null;
  tab?.click();
  return Boolean(tab);
}
// 直接从链接打开的页面，下面没有上一层：先回这一页的主界面，再回首页。
function pageUp() {
  if (!insidePage()) { navigate(homePage()); return; }
  if (state.page === "review") { reviewUp(); return; }
  if (state.page === "notes") setDailyNotesRouteDate("");
  navigate(state.page);
}
async function handleClick(event) {
  if (event.target.closest?.('.site-back')) { workbenchBack(); return; }
  closeMobileMenuOutside(event.target);
  closeMediaNavigation(event.target);
  if (runtime.activePopover?.node.contains(event.target) && event.target.closest("[role=menuitem]")) closePopover();
  if (runtime.activePopover && !runtime.activePopover.node.contains(event.target) && !runtime.activePopover.trigger.contains(event.target)) {
    const control = event.target.closest('button,a[href],input,select,textarea,summary,[tabindex]:not([tabindex="-1"])');
    closePopover();
    control?.focus();
  }
  const target = event.target.closest("[data-action],[data-nav]");
  if (!target) {
    if (event.target.classList.contains("modal-backdrop")) requestCloseModal();
    if (event.target.classList.contains("shell") && $(".shell").classList.contains("menu-open")) setMenu(false);
    return;
  }
  if (runtime.activePopover?.node.contains(target) && !["reset-draft", "draft-sort"].includes(target.dataset.action)) closePopover();
  if (target.dataset.nav) {
    if (target.matches(".mobile-nav-item") && target.dataset.nav !== state.page) haptic();
    event.preventDefault();
    const link = !target.closest(".nav-item,.mobile-nav-item,.brand");
    if (target.dataset.nav === "notes" && !target.dataset.notesView && librarySelected()) {
      if (state.page === "notes" && !target.dataset.notesDate) {
        $('#daily-notes [data-notes-view="today"]')?.click();
        return;
      }
      selectNotesView("today");
    }
    if (state.diaryPage && target.dataset.nav === "notes" && (target.dataset.notesDate || state.page === "ideas"))
      selectNotesView(target.dataset.notesView);
    if (target.dataset.notesCategory || target.dataset.notesDate) {
      if (target.dataset.notesCategory) setDailyNotesRouteCategory(target.dataset.notesCategory);
      if (target.dataset.notesDate) setDailyNotesRouteDate(target.dataset.notesDate);
      navigate("notes", undefined, link);
    }
    else if (target.dataset.nav === "settings" && target.matches(".sync-conflicts")) navigate("settings", "about", true);
    else if (target.dataset.nav === "settings" && target.dataset.dcAlert) navigate("settings", "data", link);
    else navigateLink(target.dataset.nav, link);
    return;
  }
  if (target.matches(".menu-focus")) target.closest("details").open = false;
  const action = target.dataset.action, id = target.dataset.id;
  try {
    const handler = Object.hasOwn(actions, action) ? actions[action] : null;
    if (handler) await handler({ target, event, action, id });
  } catch (err) {
    if (!err.staleSession && !isRequestAbort(err)) toast(err.message, true);
  }
}
function handleChange(event) {
  const el = event.target;
  if (el.name === "workbench-skin" && el.checked) { chooseSkin(el.value); return; }
  if (el.id === "touch-vibration") { setVibration(el.checked); return; }
  if (el.dataset?.todoId || el.dataset?.futureTodoId) haptic();
  if (el.id === "todo-completed-mode") {
    changeTodoCompletedMode(el.value);
    return;
  }
  if (el.dataset?.futureTodoId) {
    toggleUnscheduledTodo(el);
    return;
  }
  if (el.dataset?.futureExtraId) {
    addUnscheduledTodoExtra(el);
    return;
  }
  if (el.dataset?.futureDateId || el.dataset?.futureDueId) {
    inputUnscheduledTodo(el);
    return;
  }
  if (el.dataset?.todoId) {
    toggleTodo(el);
    return;
  }
  if (el.id === "todo-date") {
    selectTodoDate(el.value);
    return;
  }
  if (el.id === "global-account" || el.id === "overview-account") {
    state.account = el.value;
    state.listPage = 1;
    updateRoute();
    renderShell();
  }
}
function handleToggle(event) {
  if (event.target.id === "todo-templates" && event.target.isConnected && event.target.open) loadTodoTemplates();
}
function handleInput(event) {
  const el = event.target;
  inputUnscheduledTodo(el);
  inputTodo(el);
  inputTodoTemplate(el);
}
function handleKeydown(event) {
  if (trapMobileMenuFocus(event) || searchKey(event)) return;
  if (event.key === "Escape") closeMediaNavigation();
  if (runtime.activePopover) {
    if (event.key === "Tab") {
      const current = runtime.activePopover;
      setTimeout(() => {
        if (runtime.activePopover === current && !current.node.contains(document.activeElement)) closePopover({ restoreFocus: false });
      }, 0);
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePopover();
      return;
    }
    if (runtime.activePopover.menu && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const items = $$("[role=menuitem]", runtime.activePopover.node), i = items.indexOf(document.activeElement);
      items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (i + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.
      length]?.focus();
      return;
    }
  }
  if (event.key === "Escape" && $(".shell")?.classList.contains("menu-open")) {
    event.preventDefault();
    setMenu(false);
    return;
  }
  if (event.key === "Escape" && state.page === "todos" && state.todoPanel && !$("#overlay").firstChild) {
    event.preventDefault(); void setTodoPanel(""); return;
  }
  if (!$("#overlay").firstChild) return;
  // 输入法正选字时的 Esc 只收候选字。
  if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    requestCloseModal();
  }
  if (event.key === "Tab") {
    const nodes = $$('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]', $(
      "#overlay")).filter((el) => el.getClientRects().length);
    if (!nodes.length) return;
    const first = nodes[0], last = nodes.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
function handleResize() {
  handleResponsiveLayout();
  closePopover();
  if ($(".shell")?.classList.contains("menu-open")) setMenu(false);
  else syncMenu();
}
function handlePopstate() {
  if (settleRoute()) { syncBackButtons(); return; }
  if (readingPopstate()) return;
  // 弹窗、小菜单开着时，浏览器的返回只关它，页面不换。
  const modal = $("#overlay")?.firstChild;
  if ((modal || runtime.activePopover || writerDetail() || buddyMenuOpen() || todoSuggestOpen()) && undoRouteStep()) {
    if (runtime.activePopover) closePopover();
    else if (modal) requestCloseModal();
    else if (writerDetail()) writerDetail().close();
    else if (buddyMenuOpen()) buddyChatCloseMenu();
    else closeTodoSuggest();
    return;
  }
  const results = returningToResults();
  closeModal();
  landRoute();
  const landed = showLanding();
  // 从搜索结果点过去又回来：底下那一页摆好以后，把结果放回来。
  if (results) void Promise.resolve(landed).then(results);
}
function showLanding() {
  if (restoreDiaryStep()) return;
  const from = state.page;
  readRoute();
  if (state.me) {
    updateRoute();
    if (from === "review" && state.page === "review" && restoreReviewStep()) return;
    const painted = transitionRoute(renderShell, true);
    openFocusFromRoute();
    return painted;
  }
}
function registerEvents() {
  window.__haoduoyuBack = workbenchBack;
  window.addEventListener("haoduoyu-app-ready", () => {
    paintMobileBuildInfo();
    const nav = $(".mobile-nav");
    if (nav && !nav.querySelector(".nav-record")) paintNavigation(nav);
  });
  installRecordingLibrary();
  registerAppVoiceButton();
  registerCloudCaptions();
  registerTodosClock();
  registerTodoSuggest();
  registerTouchPress();
  startAutoSync();
  registerTodoGestures(openTodoMenu, canOpenTodoMenu);
  document.addEventListener("click", handleClick);
  registerNavigationPress();
  document.addEventListener("change", handleChange);
  document.addEventListener("toggle", handleToggle, true);
  document.addEventListener("input", handleInput);
  document.addEventListener("keydown", handleKeydown);
  document.addEventListener("submit", event => touchSubmit(event, handleFormSubmit));
  window.addEventListener("resize", handleResize);
  window.addEventListener("popstate", handlePopstate);
  installNoteWorkspace();
}
export {
  registerEvents
};
