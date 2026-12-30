// 设置 → 数据管理中心：数据概览、数据库状态、备份、同步、异常提醒。只读，只给登录着的主人。
// 判成「正常 / 留意 / 异常 / 未核实」的规矩在 data-center-status.mjs；这里只管读、画、点「重新检查」。
// 打开这一页只读网站上几行固定记录；数一遍各模块有多少条要点「重新检查」（或上次结果超过一天时自动查一次）。
import {api, apiNetwork} from "../core/api.mjs";
import {e, icon} from "../core/dom.mjs";
import {isRequestAbort} from "../core/requests.mjs";
import {state as dcSite} from "../core/state.mjs";
import {DC_STALE_MS, DC_STATES, dcAgo, dcAlertLevel, dcAssess, dcCount, dcWhen} from "../data-center-status.mjs";
import {getOfflineRuntime} from "../offline/runtime.mjs";

const DC_ALERT_KEY = "haoduoyu.dataCenter.alert", DC_WATCH_MS = 6 * 3600000, DC_WATCH_DELAY = 12000;
const dcView = {data: null, error: "", checking: false, notice: "", autoFor: "", loadedAt: 0};
let dcWatchTimer = 0, dcWatched = false;

export const dataCenterAvailable = () => dcSite.me?.publicBusiness === true && dcSite.me.login === true;
const dcRoot = () => globalThis.document?.getElementById?.("data-center") || null;
const dcLocal = () => { const local = getOfflineRuntime()?.state; return local ? {pending: local.pending, conflicts: local.conflicts} : null; };
const dcAssessed = () => dcAssess(dcView.data, {now: Date.now(), local: dcLocal()});

// 状态：颜色之外一定带符号和字，不只靠颜色认。
const DC_MARKS = {ok: "✓", warn: "!", bad: "✕", unknown: "?"};
const dcBadge = (state, text = DC_STATES[state]) =>
  `<span class="dc-badge" data-state="${state}"><i aria-hidden="true">${DC_MARKS[state]}</i>${e(text)}</span>`;
function dcRow(item) {
  // 进度条用原生的 progress：页面的安全策略不让写行内样式。
  const meter = typeof item.meter === "number" ? `<progress class="dc-meter" data-state="${item.state}" max="1000" ` +
    `value="${Math.max(4, Math.round(item.meter * 1000))}" aria-label="已用 ${(item.meter * 100).toFixed(1)}%"></progress>` : "";
  const lines = Array.isArray(item.lines) ? `<ul class="dc-lines">${item.lines.map(line => `<li>${e(line)}</li>`).join("")}</ul>` : "";
  return `<li class="dc-row" data-state="${item.state}"><div class="dc-row-head"><b>${e(item.label)}</b>${dcBadge(item.state)}</div>` +
    `<p class="dc-row-text">${e(item.text)}</p>${meter}${item.detail ? `<p class="dc-row-detail">${e(item.detail)}</p>` : ""}${lines}</li>`;
}
const dcCard = (id, title, about, body) => `<section class="card panel dc-card" id="dc-${id}" aria-labelledby="dc-${id}-title">` +
  `<h2 id="dc-${id}-title">${title}</h2>${about ? `<p class="dc-about">${about}</p>` : ""}${body}</section>`;

function dcTop(assessed) {
  const now = Date.now(), checking = dcView.checking;
  const when = assessed.never ? "还没检查过" : `数据更新于 ${dcWhen(assessed.checkedAt, now)}（${dcAgo(assessed.checkedAt, now)}，北京时间）`;
  const state = assessed.never ? "unknown" : assessed.overall;
  return `<section class="card panel dc-top" data-state="${state}"><div class="dc-top-main">${dcBadge(state)}` +
    `<p class="dc-summary">${e(assessed.never ? "还没有检查结果" : assessed.summary)}</p></div>` +
    `<div class="dc-top-side"><p class="dc-when" aria-live="polite">${e(checking ? "正在检查…" : when)}</p>` +
    `<button type="button" class="btn" data-action="dc-recheck"${checking ? " disabled" : ""}>${icon("refresh", 16)}` +
    `${checking ? "正在检查" : "重新检查"}</button></div>` +
    (dcView.notice ? `<p class="dc-notice" role="status">${e(dcView.notice)}</p>` : "") + `</section>`;
}
function dcAlerts(assessed) {
  if (assessed.never) return "";
  const list = assessed.alerts;
  if (!list.length) return dcCard("alerts", "提醒", "", `<p class="dc-fine">${dcBadge("ok")}<span>核实过的都正常，没有要处理的。</span></p>`);
  return dcCard("alerts", "提醒", "红的先看，黄的留意；灰的是拿不到可靠回执、没法核实的。",
    `<ul class="dc-alerts">${list.map(item => `<li data-state="${item.state}">${dcBadge(item.state)}<span><b>${e(item.label)}</b>：${e(item.text)}` +
      `${item.detail ? `<small>${e(item.detail)}</small>` : ""}</span></li>`).join("")}</ul>`);
}
function dcOverview(assessed) {
  const tiles = assessed.modules.map(item => {
    const split = item.parts.map(part => `${e(part.label)} ${dcCount(part.count)}`).join(" · ");
    const parts = split ? `<small class="dc-tile-parts">${split}</small>` : "";
    return `<li class="dc-tile" data-known="${item.known}"><span class="dc-tile-name">${e(item.name)}</span>` +
      (item.known ? `<b class="dc-tile-value">${dcCount(item.total)}<small>${e(item.unit)}</small></b>${parts}` +
        `<small class="dc-tile-when">${e(item.latest)}</small>` :
        `<b class="dc-tile-value dc-unknown">未核实</b><small class="dc-tile-when">${assessed.never ? "还没检查过" : "这次没数出来"}</small>`) + `</li>`;
  }).join("");
  return dcCard("overview", "数据概览", "各个模块现在有多少条。数字是上面那个时间数出来的，不是实时的。", `<ul class="dc-tiles">${tiles}</ul>`);
}
function dcBackupCard(assessed) {
  const {item, facts, history, visited} = assessed.backup;
  const factRows = facts.map(([name, value]) => `<div><dt>${e(name)}</dt><dd>${e(value)}</dd></div>`).join("");
  const factList = factRows ? `<dl class="dc-facts">${factRows}</dl>` : "";
  const rows = history.map(row => `<tr><td>${e(row.at)}</td><td>${dcBadge(row.state, row.ok ? "备份成功" : "备份失败")}</td>` +
    `<td>${e(row.place)}</td><td>${e(row.size)}</td><td>${e(row.verified)}</td></tr>`).join("");
  const table = history.length ? `<details class="dc-history"${history.length <= 5 ? " open" : ""}><summary>历史记录（最近 ${history.length} 次）</summary>` +
    `<div class="dc-table-wrap"><table><thead><tr><th>时间</th><th>结果</th><th>放在哪</th><th>大小</th><th>核验</th></tr></thead>` +
    `<tbody>${rows}</tbody></table></div></details>` :
    `<p class="dc-row-detail">历史记录：还没有。备份程序报了回执以后，这里才会有。</p>`;
  return dcCard("backup", "备份管理", "只认备份程序自己报回来的回执。计划到点跑了、程序来连过网站，都不算备份成功。",
    `<ul class="dc-rows">${dcRow(item)}</ul>${factList}${facts.length ? `<p class="dc-row-detail">${e(visited)}</p>` : ""}${table}`);
}
function dcPage() {
  if (dcView.error && !dcView.data) {
    return `<div id="data-center" class="dc"><section class="card panel dc-top" data-state="bad"><div class="dc-top-main">${dcBadge("bad")}` +
      `<p class="dc-summary">没读到数据管理中心</p></div><div class="dc-top-side"><p class="dc-when">${e(dcView.error)}</p>` +
      `<button type="button" class="btn" data-action="dc-reload">${icon("refresh", 16)}再读一次</button></div>` +
      `<p class="dc-notice">没读到的时候，数据库、备份和同步的状态都算未核实。</p></section></div>`;
  }
  const assessed = dcAssessed();
  const stale = dcView.error ? `<p class="dc-notice dc-notice-warn" role="status">刚才没读到最新的（${e(dcView.error)}），下面是上一次读到的。</p>` : "";
  return `<div id="data-center" class="dc">${dcTop(assessed)}${stale}${dcAlerts(assessed)}${dcOverview(assessed)}` +
    dcCard("database", "数据库状态", "网站用的 Cloudflare D1 数据库。", `<ul class="dc-rows">${assessed.database.map(dcRow).join("")}</ul>`) +
    dcBackupCard(assessed) +
    dcCard("sync", "同步状态", "网站、服务器、Google Drive 之间已有的几条同步。只写真有回执和数字的；没回执的写未核实。",
      `<ul class="dc-rows">${assessed.sync.map(dcRow).join("")}</ul>`) +
    `<p class="dc-foot">这一页只能看，不能改数据、删数据或恢复数据库，也不显示密钥、日记和录音的内容。</p></div>`;
}
function dcPaint() {
  const root = dcRoot();
  if (root && dcSite.page === "settings" && dcSite.settingsTab === "data") root.outerHTML = dcPage();
  dcRemember();
}

// ---- 设置入口上的小提醒 ----
function dcStoredAlert() {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(DC_ALERT_KEY) || "null");
    return saved && saved.scope === (dcSite.me?.recordingScope || "") && ["bad", "warn", ""].includes(saved.level) ? saved : null;
  } catch { return null; }
}
function dcRemember() {
  if (!dcView.data || !dataCenterAvailable()) return;
  try {
    globalThis.localStorage?.setItem(DC_ALERT_KEY, JSON.stringify({level: dcAlertLevel(dcAssessed()), at: Date.now(), scope: dcSite.me?.recordingScope || ""}));
  } catch { /* 存不了就只在这次打开里记着 */ }
  paintDataCenterAlert();
}
/** 退出登录时一起忘掉。 */
export function forgetDataCenter() {
  Object.assign(dcView, {data: null, error: "", checking: false, notice: "", autoFor: "", loadedAt: 0});
  try { globalThis.localStorage?.removeItem(DC_ALERT_KEY); } catch { /* 本来就没存 */ }
  paintDataCenterAlert();
}
/** 有异常（红）或要留意（黄）时，在「设置」入口和「数据管理中心」标签上点一个小点。首页不加别的东西。 */
export function paintDataCenterAlert() {
  const doc = globalThis.document;
  if (!doc?.querySelectorAll) return;
  const level = dataCenterAvailable() ? dcStoredAlert()?.level || "" : "";
  for (const node of doc.querySelectorAll('[data-nav="settings"], [data-action="settings-tab"][data-tab="data"]')) {
    if (level) node.setAttribute("data-dc-alert", level); else node.removeAttribute("data-dc-alert");
    const tab = node.getAttribute("data-tab") === "data", base = tab ? "数据管理中心" : "设置";
    let hint = "";
    if (tab && level) {
      const reason = dcView.data && dcAssessed().alerts.find(item => item.state === level);
      hint = reason ? reason.label + " · " + reason.text : level === "bad" ? "有异常，点开查看" : "有事项需要留意，点开查看";
    }
    if (tab && node.querySelector) {
      const note = node.querySelector(".dc-menu-note");
      if (!hint) note?.remove();
      else {
        const line = note || doc.createElement("small");
        line.className = "dc-menu-note";
        line.textContent = hint;
        if (!note) node.append(line);
      }
    }
    const label = level === "bad" ? base + "，数据管理中心有异常" : level === "warn" ? base + "，数据管理中心有要留意的" : "";
    if (label) node.setAttribute("aria-label", hint ? base + "，" + hint : label);
    else if (tab) node.removeAttribute("aria-label");
    else if (node.hasAttribute("aria-label")) node.setAttribute("aria-label", "设置");
  }
  dcWatch();
}
// 打开网站后隔一会儿、最多六小时一次，在后台读一眼（只读那几行固定记录，不重新数），好让入口上的小点跟得上。
function dcWatch() {
  if (dcWatched || dcWatchTimer || !dataCenterAvailable() || typeof setTimeout !== "function") return;
  const saved = dcStoredAlert();
  if (saved && Date.now() - saved.at < DC_WATCH_MS) { dcWatched = true; return; }
  dcWatchTimer = setTimeout(async () => {
    dcWatchTimer = 0; dcWatched = true;
    if (!dataCenterAvailable() || globalThis.document?.hidden) return;
    try { dcView.data = await apiNetwork("/data-center", {silent: true}); dcView.loadedAt = Date.now(); dcRemember(); } catch { /* 没读到就等下次 */ }
  }, DC_WATCH_DELAY);
}

// ---- 读、点 ----
/** 设置页切到这个标签（或后台自动同步重画）时调用，返回这一页的 HTML。 */
export async function dataCenterTab(context) {
  if (!dataCenterAvailable()) {
    return `<section class="card panel"><h2>数据管理中心</h2><p class="muted">数据管理中心只给登录着的网站主人看。</p></section>`;
  }
  try {
    dcView.data = await api("/data-center", {...(context ? {context} : {}), silent: Boolean(context?.silent)});
    dcView.error = ""; dcView.loadedAt = Date.now();
  } catch (error) {
    if (isRequestAbort(error) || error.staleSession) throw error;
    dcView.error = error?.status === 403 ? "只有登录着的主人能看。" : error?.message || "没读出来，请稍后再试。";
  }
  // 从没检查过，或者上次结果超过一天：自动查一次（每次打开页面最多自动查一回，十分钟内网站也不会重复数）。
  const checked = Date.parse(dcView.data?.snapshot?.checked_at || ""), due = dcView.data && (!Number.isFinite(checked) || Date.now() - checked > DC_STALE_MS);
  const key = String(dcView.data?.snapshot?.checked_at || "never");
  if (due && !dcView.checking && dcView.autoFor !== key && !context?.silent) {
    dcView.autoFor = key;
    setTimeout(() => { if (dcRoot()) void dataCenterRecheck({auto: true}); }, 0);
  }
  setTimeout(dcRemember, 0);
  return dcPage();
}
export async function dataCenterReload() {
  if (!dataCenterAvailable()) return;
  try { dcView.data = await apiNetwork("/data-center"); dcView.error = ""; dcView.loadedAt = Date.now(); }
  catch (error) { if (isRequestAbort(error) || error.staleSession) return; dcView.error = error?.message || "没读出来，请稍后再试。"; }
  dcPaint();
}
/** 点「重新检查」：让网站把各模块数一遍、看一眼数据库。十分钟内点第二次，网站直接给上次的结果。 */
export async function dataCenterRecheck({auto = false} = {}) {
  if (!dataCenterAvailable() || dcView.checking) return;
  Object.assign(dcView, {checking: true, notice: ""});
  dcPaint();
  try {
    const result = await apiNetwork("/data-center/check", {method: "POST", silent: auto});
    if (result?.snapshot) dcView.data = {...(dcView.data || {}), snapshot: result.snapshot};
    const wait = Math.max(1, Math.ceil((result?.retry_after_seconds || 60) / 60));
    dcView.notice = result?.saved === false ? (result.reason === "daily" ? `今天已经查了很多次，为了省数据库的读量，约 ${Math.ceil(wait / 60)} 小时后才能再查；` :
      `刚查过，${wait} 分钟后才能再查；`) + "下面是上一次的结果。" :
      auto ? "" : "检查好了。";
    dcView.error = "";
    // 备份回执、后台程序最近来没来这些是实时的，顺手再读一眼。
    try {
      const fresh = await apiNetwork("/data-center", {silent: true});
      dcView.data = {...fresh, snapshot: result?.snapshot || fresh.snapshot};
    } catch { /* 留着手上的 */ }
  } catch (error) {
    if (isRequestAbort(error) || error.staleSession) { dcView.checking = false; return; }
    dcView.notice = "这次没检查成：" + (error?.message || "请稍后再试。") + " 下面还是上一次的结果。";
  }
  dcView.checking = false;
  dcPaint();
}
