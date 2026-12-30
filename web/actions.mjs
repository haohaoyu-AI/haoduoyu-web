import { forgetSession } from "./core/saved-session.mjs";
import {openReading, dismissReading} from "./reading-room.mjs";
import {openFloatingWorkbench} from "./floating-workbench.mjs";
import {deleteUnscheduledTodo,pickUnscheduledTodoDate,quickScheduleUnscheduledTodo,scheduleUnscheduledTodo} from "./pages/unscheduled-todos.mjs";
import {setUnscheduledTodoDue,setUnscheduledTodoPeriod,setUnscheduledTodoRepeat,toggleUnscheduledTodoPanel} from "./pages/unscheduled-todos.mjs";
import {deleteUnscheduledTodoTimes,setUnscheduledTodoTimes} from "./pages/unscheduled-todos.mjs";
import { navigate, renderPage } from "./controller.mjs";
import { api } from "./core/api.mjs";
import { settingsTabs } from "./core/constants.mjs";
import { $, e } from "./core/dom.mjs";
import { bjtDate } from "./core/format.mjs";
import { clearArticleIndexes } from "./core/session-index-state.mjs";
import { state } from "./core/state.mjs";
import { renderLogin } from "./pages/login.mjs";
import { keyModal } from "./pages/settings.mjs";
import { ayahDeviceApply, ayahDeviceRevoke } from "./pages/ayah-device.mjs";
import { buddyDeviceRevoke } from "./pages/buddy-device.mjs";
import { siteLoginEverywhere, siteLoginRevokeAsk, siteLoginSignOut } from "./pages/site-login-account.mjs";
import { moveTodoDate, moveTodoMonth, refreshTodos, selectTodoDate, setTodoPanel, retryTodoCreate } from "./pages/todos.mjs";
import { pickTodoSuggest } from "./pages/todo-suggest.mjs";
import { cancelTodoTemplateEdit, editTodoTemplate, useTodoTemplate, writeTodoTemplate, archiveTodoTemplate } from "./pages/todo-templates.mjs";
import { markIdea, openIdeaTodo, reloadIdeas, setIdeasFilter, toggleIdea, openIdeaMenu } from "./pages/ideas.mjs";
import { buddyChooseWho, buddyToggleRow, buddyUsePreset, openBuddyTasksModal, reloadBuddy } from "./pages/fish-buddy.mjs";
import { buddyCompareQuestion,
  buddyChatApplyDevice, buddyChatCancel, buddyChatChoose, buddyChatCloseMenu, buddyChatDrop, buddyChatHand,
  buddyChatInspect, buddyChatSave, buddyChatMenu, buddyChatMic,
  buddyChatNew, buddyChatOlder, buddyChatQuickReply, buddyChatRetry, buddyChatRevoke, buddyChatRevokedHere, buddyChatStop, buddyChatVoiceCancel,
  buddyChatVoiceDone, reloadBuddyChat } from "./pages/fish-buddy-chat.mjs";
import { dataCenterRecheck, dataCenterReload } from "./pages/data-center.mjs";
import { changeTodoCount, changeTodoTemplate, deleteTodo, openTodoCount,
  openTodoMenu, openTodoNote, openTodoText, restoreTodo } from "./pages/todo-actions.mjs";
import { formEnd } from "./ui/components.mjs";
import { setMenu } from "./ui/menu.mjs";
import { closeModal, keepModal, openModal, requestCloseModal } from "./ui/modal.mjs";
import { popover } from "./ui/popover.mjs";
import { toast } from "./ui/toast.mjs";
import { toggleVoiceInput } from "./core/voice-input.mjs";
import {expandSearchGroup, openSearchElsewhere, openSearchResult, openSiteSearch, searchAgain, searchOlder} from "./site-search.mjs";
import {finishFocus, openFocusPanel, openTodoTag, pauseFocus, pickFocusOption, pickTodoTag, resumeFocus, setFocusStatsPeriod, startFocus,
  startTodoFocus} from "./focus-controller.mjs";
import {moveWidgetTag, saveWidgetTags, toggleWidgetTag} from "./pages/widget-tags.mjs";
function todoTextFor(target) {
  const row = target.closest?.(".daily-todo-row") || document.querySelector(`[data-id="${CSS.escape(target.dataset.id)}"]`)?.closest(".daily-todo-row");
  return target.dataset.text || row?.querySelector(".daily-todo-text")?.textContent?.trim() || "";
}

// 右上角的叉和点空白处一样先看有没有没存的字；「取消」是想好了的，直接关。
function actionCloseModal({ target }) {
  if (target?.closest?.(".modal-head")) requestCloseModal();
  else closeModal();
}
function actionMenu({}) {
  setMenu(!$(".shell").classList.contains("menu-open"));
}
async function actionSettingsTab({ target }) {
  if (Object.hasOwn(settingsTabs, target.dataset.tab)) {
    const tab = target.dataset.tab;
    const rendered = navigate("settings", tab);
    if (rendered) await rendered;
    if (state.page !== "settings" || state.settingsTab !== tab) return;
    const picker = $(".settings-picker");
    if (picker?.offsetWidth) {
      picker.setAttribute("aria-expanded", "false");
      picker.focus({preventScroll:true});
    } else $("[data-action=settings-tab][data-tab=" + tab + "]")?.focus();
  }
}
function actionDetailInfo({ target }) {
  popover(target, `<p>${e(target.dataset.reason)}</p>`, { label: target.getAttribute("aria-label") });
}
function actionPageMenu({ target }) {
  popover(target, '<button data-action="refresh" role="menuitem">刷新数据</button>' +
    '<a href="/api/v1/export" download role="menuitem">导出发布记录 CSV</a>' +
    '<a href="/api-docs" target="_blank" rel="noopener noreferrer" role="menuitem">接入文档 ↗</a>', { menu: true, label: "页面操作" });
}
function actionKeyHelp({ target }) {
  popover(target, "<p>供自动化工具按账号范围读取或录入数据；凭据创建后仅显示一次。</p>", { label: "AI 凭据用途" });
}
async function actionLogout({}) {
  await api("/auth/logout", { method: "POST" });
  dismissReading();
  // 退出了就别再按这个身份先画页面（controller 的 openFromPhone）。
  forgetSession();
  state.me = null;
  renderLogin();
}
function actionRefresh({}) {
  clearArticleIndexes();
  renderPage();
}
function actionNewKey({}) {
  keyModal();
}
function actionRevokeKey({ target, id }) {
  openModal("撤销 AI 凭证", `<p class="revoke-context">撤销「${e(target.dataset.name)}」后凭证立即失效，已有数据保留。</p>` +
    `<form id="revoke-form" data-id="${e(id)}">${formEnd("确认撤销")}</form>`);
}
async function actionCopyToken({}) {
  const token = $("#created-token").textContent;
  try {
    await navigator.clipboard.writeText(token);
    toast("凭证已复制，请在安全位置保存。");
  } catch {
    const range = document.createRange();
    range.selectNodeContents($("#created-token"));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    toast("已选中凭证，请手动复制。");
  }
}
const actions = {
  "todo-floating": openFloatingWorkbench,
  "todo-menu": openTodoMenu,
  "todo-note": openTodoNote,
  "todo-count-set": ({ target }) => openTodoCount(target.dataset),
  "todo-count-add": ({ target }) => void changeTodoCount(target.dataset, "add"),
  "todo-count-undo": ({ target }) => void changeTodoCount(target.dataset, "undo"),
  "todo-count-clear": ({ target }) => void changeTodoCount(target.dataset, "clear"),
  "todo-edit-text": ({ target }) => openTodoText(target.dataset),
  "ideas-filter": ({ target }) => setIdeasFilter(target.dataset.filter),
  "idea-expand": ({ target }) => toggleIdea(target.dataset.id),
  "idea-more": ({ target }) => openIdeaMenu(target),
  "idea-todo": ({ target }) => openIdeaTodo(target.dataset.id),
  "idea-mark": ({ target }) => markIdea(target.dataset.id, target.dataset.to),
  "ideas-reload": () => reloadIdeas(),
  "buddy-who": ({ target }) => buddyChooseWho(target.dataset.who),
  "buddy-preset": ({ target }) => buddyUsePreset(target.dataset.index),
  "buddy-row": ({ target }) => buddyToggleRow(target.dataset.id),
  "buddy-reload": () => reloadBuddy(),
  // Windows 3.11.7 会把任意 settings-tab（包括隐藏菜单里的按钮）认成设置页，插入桌面更新卡。
  "buddy-security": actionSettingsTab,
  "buddy-chat-compare": () => buddyCompareQuestion(),
  "buddy-chat-who": ({ target }) => buddyChatChoose(target.dataset.who),
  "buddy-chat-menu": () => buddyChatMenu(),
  "buddy-chat-tasks": () => { buddyChatCloseMenu(); openBuddyTasksModal(); },
  "buddy-chat-inspect": ({ target }) => buddyChatInspect(target.dataset.id),
  "buddy-chat-quick": ({ target }) => buddyChatQuickReply(target.dataset.id, target.dataset.reply),
  "buddy-chat-hand": ({ target }) => buddyChatHand(target.dataset.id, target.dataset.to),
  "buddy-chat-save": ({ target }) => buddyChatSave(target.dataset.find, target.dataset.ref),
  "buddy-chat-retry": ({ target }) => buddyChatRetry(target.dataset.id),
  "buddy-chat-drop": ({ target }) => buddyChatDrop(target.dataset.id),
  "buddy-chat-cancel": ({ target }) => buddyChatCancel(target.dataset.id),
  "buddy-chat-stop": ({ target }) => buddyChatStop(target.dataset.id),
  "buddy-chat-new": () => buddyChatNew(),
  "buddy-chat-older": () => buddyChatOlder(),
  "buddy-chat-apply": () => buddyChatApplyDevice(),
  "buddy-chat-revoke": ({ target }) => buddyChatRevoke(target.dataset.id),
  "buddy-chat-reload": ({ target }) => reloadBuddyChat(target),
  "buddy-chat-mic": () => buddyChatMic(),
  "buddy-chat-voice-done": () => buddyChatVoiceDone(),
  "buddy-chat-voice-cancel": () => buddyChatVoiceCancel(),
  "dc-recheck": () => dataCenterRecheck(),
  "dc-reload": () => dataCenterReload(),
  "todo-delete": ({ target }) => deleteTodo(target.dataset),
  "todo-restore": ({ target }) => restoreTodo(target.dataset),
  "todo-make-template": ({ target }) => changeTodoTemplate(target.dataset),
  "todo-remove-template": ({ target }) => changeTodoTemplate(target.dataset, true),
  "todo-suggest-pick": ({ id }) => pickTodoSuggest(id),
  "todo-template-use": ({ id }) => useTodoTemplate(id),
  "todo-template-edit": ({ id }) => editTodoTemplate(id),
  "todo-template-archive": ({ id }) => archiveTodoTemplate(id),
  "todo-template-restore-archive": ({ id }) => archiveTodoTemplate(id, true),
  "todo-template-delete": ({ id }) => writeTodoTemplate(id, undefined, true),
  "todo-panel": ({target}) => setTodoPanel(target.dataset.panel),
  "todo-future-delete": ({id}) => deleteUnscheduledTodo(id),
  "todo-future-schedule": ({id}) => scheduleUnscheduledTodo(id),
  "todo-future-quick": ({id, target}) => quickScheduleUnscheduledTodo(id, target.dataset.date),
  "todo-future-pick": ({id}) => pickUnscheduledTodoDate(id),
  "todo-future-menu": ({id}) => toggleUnscheduledTodoPanel(id),
  "todo-future-period": ({id, target}) => setUnscheduledTodoPeriod(id, target.dataset.period),
  "todo-future-repeat": ({id, target}) => setUnscheduledTodoRepeat(id, target.dataset.repeat),
  "todo-future-times": ({id, target}) => setUnscheduledTodoTimes(id, Number(target.dataset.times)),
  "todo-future-delete-all": ({id}) => deleteUnscheduledTodoTimes(id),
  "todo-future-due": ({id}) => setUnscheduledTodoDue(id),
  "todo-future-due-clear": ({id}) => setUnscheduledTodoDue(id, true),
  "todo-retry-add": retryTodoCreate,
  "todo-panel-close": () => setTodoPanel(""),
  "todo-template-cancel": cancelTodoTemplateEdit,
  "todo-calendar-prev": () => moveTodoMonth(-1),
  "todo-calendar-next": () => moveTodoMonth(1),
  "todo-calendar-date": ({ target }) => selectTodoDate(target.dataset.date),
  "todo-prev": () => moveTodoDate(-1),
  "todo-next": () => moveTodoDate(1),
  "todo-today": () => selectTodoDate(bjtDate()),
  "todo-reload": refreshTodos,
  "site-search": openSiteSearch,
  "open-reading": openReading,
  "search-result": openSearchResult,
  "search-elsewhere": openSearchElsewhere,
  "search-expand": expandSearchGroup,
  "search-older": searchOlder,
  "search-again": searchAgain,
  "close-modal": actionCloseModal,
  "keep-modal": () => keepModal(),
  "menu": actionMenu,
  "sync-time": ({target}) => toast(target.title),
  "settings-picker": ({target}) => target.setAttribute("aria-expanded", String(target.getAttribute("aria-expanded") !== "true")),
  "settings-tab": actionSettingsTab,
  "detail-info": actionDetailInfo,
  "page-menu": actionPageMenu,
  "key-help": actionKeyHelp,
  "logout": actionLogout,
  "site-login-sign-out": () => siteLoginSignOut(),
  "site-login-everywhere": () => siteLoginEverywhere(),
  "site-login-revoke": siteLoginRevokeAsk,
  "ayah-device-apply": () => ayahDeviceApply(),
  "ayah-device-revoke": ayahDeviceRevoke,
  "buddy-device-revoke": args => buddyDeviceRevoke(args, buddyChatRevokedHere),
  "refresh": actionRefresh,
  "new-key": actionNewKey,
  "revoke-key": actionRevokeKey,
  "copy-token": actionCopyToken,
  "voice-toggle": ({ target }) => toggleVoiceInput(target),
  "focus-open": () => openFocusPanel(),
  "focus-pick": pickFocusOption,
  "focus-start": () => startFocus(),
  "focus-pause": () => pauseFocus(),
  "focus-resume": () => resumeFocus(),
  "focus-finish": () => finishFocus(),
  "focus-stats-period": ({ target }) => setFocusStatsPeriod(target.dataset.period),
  "todo-focus-start": ({ target, id }) => startTodoFocus({ id, text: todoTextFor(target) }),
  "todo-tag": ({ target, id }) => openTodoTag({ id, text: todoTextFor(target) }),
  "todo-tag-pick": pickTodoTag,
  "widget-tag-toggle": toggleWidgetTag,
  "widget-tag-move": moveWidgetTag,
  "widget-tags-save": () => saveWidgetTags()
};
export {
  actions
};
