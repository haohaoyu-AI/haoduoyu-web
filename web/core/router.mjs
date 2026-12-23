import { defaultFilters, legacyPages, modeLabels, nav, settingsTabs } from "./constants.mjs";
import { state } from "./state.mjs";
import { storage } from "./storage.mjs";
import { bjtDate } from "./format.mjs";
import { dailyNotesRouteDate, setDailyNotesRouteDate, dailyNotesRouteCategory, setDailyNotesRouteCategory } from "./daily-notes-state.mjs";
import { validTodoDate } from "./todos-state.mjs";

const PAGE_REDIRECTS = Object.freeze({
  overview: "review",
  dashboard: "review",
  articles: "review",
  reviews: "review",
  reminders: "ai-reports",
  "ai-diagnosis": "ai-reports",
  memos: "notes",
  // 专注不再单独占一页：旧链接 ?page=focus 打开待办，并直接弹出顶栏的专注面板。
  focus: "todos"
});
const ROUTE_MANAGED_PARAMS = Object.freeze([
  "date", "notes_category", "memo_view", "period", "article_scope", "q",
  "ai_tab", "diagnosis_tab", "openai_run", "todo_panel", "tab", "account",
  ...Object.keys(defaultFilters()), "list_page", "page_size", "top_n", "top_platform", "columns"
]);
const REVIEW_ONLY_PARAMS = Object.freeze([
  "review_view", "review_date", "review_period", "review_article", "review_version", "review_compare", "review_section"
]);
function mobilePage(page) {
  return PAGE_REDIRECTS[page] || page;
}
function isMobileLayout() {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") return window.matchMedia("(max-width: 767px)").matches;
  return Number.isFinite(window.innerWidth) && window.innerWidth < 768;
}
function pageRouteParams() {
  if (state.page === "todos") return { date: state.todoDate || "", todo_panel: state.todoPanel || "" };
  if (state.page === "notes") {
    return { date: dailyNotesRouteDate(), notes_category: dailyNotesRouteCategory() === "work" ? "work" : "" };
  }
  if (state.page === "ai-reports") {
    return { date: state.aiDailyDate || "", ai_tab: state.aiDailyTab === "weekly" ? "weekly" : "reports", account: state.account || "V字" };
  }
  if (state.page === "settings") return { tab: state.settingsTab };
  if (state.page === "review") return { account: state.account || "V字" };
  return {};
}
// ---- 返回按层级走，不重放走过的每一步 ----
// 浏览器历史里每一条都带着从首页到这里的层级 trail，如 ["todos","notes","notes*"]：
// 星号是这一页里面的下一层（往日、日历、文章详情）。底栏、侧栏换模块只换掉最后一条，不越积越长。
let firstPage = "", knownTrail = [], settling = null;
/** 首页：手机和 App 是每日待办；电脑是内容复盘（不带 page 打开时本来就是它），直接打开每日待办的就是每日待办。
 *  一次打开里不变，转屏、拉窗口不换。 */
export function homePage() {
  if (firstPage) return firstPage;
  const phone = isMobileLayout() || globalThis.window?.HaoduoyuApp?.version;
  return firstPage = phone || pageIn(history.state?.trail?.[0] || placeOf(location.href)) === "todos" ? "todos" : "review";
}
const pageIn = place => place.replace(/\*+$/, ""), depthIn = place => place.length - pageIn(place).length;
function reviewDepth(params) {
  if (params.get("review_article") && !params.get("review_benchmark")) return 2;
  const section = params.get("review_section");
  if (params.get("review_benchmark")) return 1;
  if (section) return ["cockpit", "trends"].includes(section) ? 0 : 1;
  return ["articles", "playbook", "playbooks"].includes(params.get("tab") || params.get("review_view")) ? 1 : 0;
}
function placeOf(href) {
  const params = new URL(href).searchParams, page = params.get("page") || "review", date = params.get("date");
  let depth = 0;
  if (page === "review") depth = reviewDepth(params);
  else if (page === "todos") depth = params.get("todo_panel") || date && date !== bjtDate() ? 1 : 0;
  else if (page === "notes") depth = date && date !== bjtDate() ? 1 : 0;
  return page + "*".repeat(depth);
}
function currentTrail() {
  const step = history.state, trail = Array.isArray(step?.trail) && step.trail.length ? step.trail : knownTrail;
  // 日记自己多记了一步（diary-controller 的 diaryStep），也算一层。
  return step?.detail && trail.length ? [...trail, pageIn(trail.at(-1)) + "*"] : trail;
}
/** view：同一页里换地方；bar：底栏、侧栏换模块；link：从页面里点过去，回来还在这一页。 */
function nextTrail(cur, place, mode) {
  // 从搜索结果点过来的总是另起一层；在那一页里换日期、换标签也只换这一层，返回还是回到搜索结果。
  if (mode === "search") return [...cur, place];
  if (fromSearch(mode)) return [...cur.slice(0, -1), place];
  const home = homePage(), page = pageIn(place), root = cur.length && pageIn(cur[0]) === home ? [cur[0]] : [];
  if (!cur.length || place === home) return [place];
  if (mode === "replace") return [...cur.slice(0, -1), place];
  if (mode === "bar") return page === home ? [place] : [...root, place];
  if (mode === "link") return [...cur.slice(0, cur.includes(place) ? cur.indexOf(place) : cur.length), place];
  const kept = [...cur];
  while (kept.length && pageIn(kept.at(-1)) === page && depthIn(kept.at(-1)) >= depthIn(place)) kept.pop();
  return [...kept, place];
}
const fromSearch = mode => Boolean(["replace", "view"].includes(mode) && history.state?.searched && !history.state.detail);
// onResult：刚才站的那一条是从搜索结果点开的。点开以后又走了底栏，再返回就不算回到结果。
let searchSteps = Date.now(), onResult = false;
/** 点开搜索结果之前，在现在这一条上做个记号（只有编号，不带搜的字）；返回到这一条时凭它把结果放回来。 */
export function markSearchStep() {
  const step = ++searchSteps;
  history.replaceState({...history.state, searchFrom: step}, "");
  return step;
}
/** 落到做过记号的那一条：擦掉记号；是从结果那一页退回来的才交回编号。 */
export function takeSearchStep() {
  const {searchFrom = 0, ...rest} = history.state || {};
  if (searchFrom) history.replaceState(rest, "");
  return onResult ? searchFrom : 0;
}
/** 这一页是从搜索结果点开的。 */
export const openedFromSearch = () => Boolean(history.state?.searched && !history.state.detail);
function writeStep(from, trail, url, top, searched = false) {
  const step = {inApp: trail.length > 1, trail, ...(searched ? {searched} : {})}, extra = (from || 1) - trail.length;
  if (extra < 0) { history.pushState(step, "", url); return; }
  history.replaceState(step, "", url);
  // 比现在浅：先换好地址，再悄悄退到那一层，把那一条改成现在的样子（settleRoute）。
  if (!extra || typeof history.go !== "function") return;
  waitForStep({step, url, top}, -extra);
}
// 页面正忙时，到点和「退到了」会挤在一起：到点后再让一让，先认真的那一下，免得把它当成人按的返回。
function waitForStep(task, distance) {
  settling = {...task, later: []};
  const mine = settling, giveUp = () => { if (settling === mine) settleRoute(); };
  mine.timer = setTimeout(() => { mine.timer = setTimeout(giveUp, 300); }, 600);
  history.go(distance);
}
/** 地址换成 url，并按层级记进历史。 */
export function commitRoute(url, mode = "replace") {
  const cur = settling ? knownTrail : currentTrail(), place = placeOf(url), trail = nextTrail(cur, place, mode);
  const searched = mode === "search" || fromSearch(mode);
  if (mode === "replace" && place === "diary" && !settling && history.state?.diaryStep && Array.isArray(history.state.trail)) {
    // 日记自己记的那一步留着，回来还是那一天。
    history.replaceState(history.state, "", url);
    knownTrail = cur;
    syncBackButtons();
    return;
  }
  if (settling) {
    settling.later.push([trail, String(url)]);
    history.replaceState({inApp: trail.length > 1, trail}, "", url);
  } else writeStep(cur.length, trail, String(url), mode === "view" ? undefined : 0, searched);
  knownTrail = trail;
  onResult = searched;
  syncBackButtons();
}
/** 自己悄悄退的那一步到了：不算人按的返回，画面不动。 */
export function settleRoute() {
  const task = settling;
  if (!task) return false;
  settling = null;
  clearTimeout(task.timer);
  if (task.step) history.replaceState(task.step, "", task.url);
  // 画面已经是对的：浏览器随后会滚回上次离开这一条时的地方，下一帧画出来之前再放回来。
  const top = task.top ?? window.scrollY;
  requestAnimationFrame(() => { if (window.scrollY !== top) window.scrollTo({top, behavior: "instant"}); });
  let from = task.step ? task.step.trail.length : task.from;
  for (const [trail, url] of task.later) {
    if (settling) settling.later.push([trail, url]);
    else writeStep(from, trail, url);
    from = trail.length;
  }
  return true;
}
/** 弹窗开着时浏览器退（进）了一格：走回原来那一条，页面不换。走不回去返回 false。 */
export function undoRouteStep() {
  const here = currentTrail().length, step = history.state;
  if (!Array.isArray(step?.trail) || !knownTrail.length || typeof history.go !== "function") return false;
  const from = knownTrail.length === here && step.diaryStep && !step.detail ? here + 1 : knownTrail.length;
  if (from === here) return false;
  waitForStep({from, top: window.scrollY}, from - here);
  return true;
}
/** 人按了返回、前进：记下现在站在哪一层。 */
export function landRoute() {
  knownTrail = [];
  knownTrail = currentTrail();
  onResult = openedFromSearch();
}
/** 在首页最外层：再按返回就是离开，返回箭头也不显示。 */
export function atHome() { return !openedFromSearch() && placeOf(location.href) === homePage(); }
/** 退到打开这里的那一层；下面没有了返回 false。whole：不管这一页里面的层，直接离开这一页。 */
export function stepBack(whole = false) {
  if (settling) return true;
  const cur = currentTrail(), here = placeOf(location.href);
  const same = place => pageIn(place) === pageIn(here) && (whole || depthIn(place) >= depthIn(here));
  let to = cur.length - 2;
  while (to >= 0 && same(cur[to])) to--;
  if (to < 0 || typeof history.go !== "function") return false;
  history.go(to - cur.length + 1);
  return true;
}
/** 现在是不是在这一页的下一层（往日、日历、文章详情…）。 */
export function insidePage() { return depthIn(placeOf(location.href)) > 0; }
export function syncBackButtons() {
  if (typeof document === "undefined") return;
  for (const button of document.querySelectorAll?.(".site-back") || []) button.hidden = atHome();
}
function updateRoute(push = false, { exitReviewArchive = false, mode = "view" } = {}) {
  const page = mobilePage(state.page), redirected = page !== state.page;
  if (redirected) state.page = page;
  state.filters.status = "published";
  const u = new URL(location.href);
  u.searchParams.set("page", state.page);
  if (u.hash === "#openai-review-panel") u.hash = "";
  const activeParams = pageRouteParams();
  for (const key of ROUTE_MANAGED_PARAMS) u.searchParams.delete(key);
  for (const [key, value] of Object.entries(activeParams)) {
    if (value) u.searchParams.set(key, value);
  }
  if (state.page !== "review") {
    for (const key of REVIEW_ONLY_PARAMS) u.searchParams.delete(key);
  } else if (exitReviewArchive && u.searchParams.get("review_section") === "archive") {
    u.searchParams.delete("review_section");
  }
  commitRoute(u, push && !redirected ? mode : "replace");
  storage.set("haoduoyu.account", state.account);
}
function resolvedSettingsTab(raw, tabParam) {
  if (Object.hasOwn(legacyPages, raw)) return legacyPages[raw];
  if (tabParam === "keys" || tabParam === "openai") return "ai";
  return Object.hasOwn(settingsTabs, tabParam) ? tabParam : "todo";
}
export function availablePage(page) {
  // 鱼搭子不在侧栏和底栏里（电脑从右上角的小头像进，手机从「更多」进），只给登录着的主人。
  if (page === "buddy") return state.me?.login === true;
  return page === "diary" ? state.diaryPage : nav.some(n => n.id === page);
}
export function activeNavigation() {
  return state.diaryPage && state.page === "ideas" ? "notes" : state.page;
}
function readRoute() {
  const params = new URLSearchParams(location.search);
  const raw = params.get("page");
  const isLegacySettings = Object.hasOwn(legacyPages, raw);
  const mapped = mobilePage(raw);
  state.focusPanelFromRoute = raw === "focus";
  state.page = isLegacySettings ? "settings" : availablePage(mapped) ? mapped : "review";
  const legacyWeekly = state.page === "review" && (params.get("review_section") === "weekly" || params.get("review_view") === "weekly");
  if (legacyWeekly) state.page = "ai-reports";
  if (state.page === "notes") {
    setDailyNotesRouteDate(params.get("date"));
    setDailyNotesRouteCategory(params.get("notes_category"));
  }
  // 一页纸、待拍板 12-16 停用，旧链接都落到日报。
  state.aiDailyTab = legacyWeekly || params.get("ai_tab") === "weekly" ? "weekly" : "reports";
  state.aiDailyDate = state.page === "ai-reports" && validTodoDate(params.get("date")) ? params.get("date") : "";
  state.todoDate = state.page === "todos" && validTodoDate(params.get("date")) ? params.get("date") : "";
  state.todoPanel = state.page === "todos" && ["history", "templates", "future"].includes(params.get("todo_panel")) ? params.get("todo_panel") : "";
  state.settingsTab = resolvedSettingsTab(raw, params.get("tab"));
  state.account = params.get("account")?.trim() || "V字";
  state.filters = defaultFilters();
  for (const key of Object.keys(state.filters)) if (params.has(key)) state.filters[key] = params.get(key);
  const allowed = {
    sort: ["published_at", "reads", "likes", "comments", "approvals", "latest_as_of", "duration"],
    order: ["asc", "desc"],
    platform: ["", "toutiao", "zhihu", "wechat", "other"],
    topic: ["", "insurance", "entertainment", "unknown"],
    data_status: ["", "no_snapshot", "missing_reads", "missing_likes", "missing_comments", "incomplete", "zero_reads", "date_unverified"],
    mode: ["", ...Object.keys(modeLabels)],
    group: ["", "account", "mode"]
  };
  for (const [key, values] of Object.entries(allowed)) if (!values.includes(state.filters[key])) state.filters[key] = defaultFilters()[key];
  const int = (key, def, max) => /^\d+$/.test(params.get(key) || "") && Number(params.get(key)) > 0 && Number(params.get(key)) <= max
    ? Number(params.get(key)) : def;
  state.listPage = int("list_page", 1, 1e6);
  state.pageSize = int("page_size", 20, 200);
}
export {
  isMobileLayout,
  mobilePage,
  readRoute,
  updateRoute
};
