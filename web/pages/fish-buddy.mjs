// 鱼搭子：阿雅抱着二哈同框。上面看两人在不在忙（后台报什么就显示什么，没信号就说没信号），
// 中间集中交办，下面是交办过的事办到哪了。
// 交办不另起一套：就是替主人在今天的碎碎念里新写一条「阿雅，…」「二哈，…」，接单台照旧读它、把回执和结果写回它。
// 所以这里没有聊天框，也不会派第二次：同一条碎碎念只有一个编号，重试带的是同一个保存号。
import { api, apiNetwork } from "../core/api.mjs";
import { e } from "../core/dom.mjs";
import { bjtDate } from "../core/format.mjs";
import { isRequestAbort } from "../core/requests.mjs";
import { state as buddySite } from "../core/state.mjs";
import { openModal } from "../ui/modal.mjs";
import { toast } from "../ui/toast.mjs";
import { currentBuddyAgent, loadBuddyChat, renderBuddyChat, syncBuddyChatOverview } from "./fish-buddy-chat.mjs";
import { BUDDY_PEOPLE, BUDDY_TEXT_MAX, buddyAskState, buddyFadesIn, buddyPerson, buddyPose, buddySend, buddySignalNote,
  buddyTasks } from "../fish-buddy-tasks.mjs";

// 四种同框各一张图，进到哪种才下载哪张；小头像另有一张 1KB 的。文件名带版本号，换图就换名字。
const BUDDY_IMAGES = ["/buddy-rest-1.webp", "/buddy-aya-1.webp", "/buddy-erha-1.webp", "/buddy-both-1.webp"];
const BUDDY_ALT = ["阿雅抱着二哈，都在休息", "阿雅在写日记，二哈在睡觉", "二哈戴着耳机用电脑，阿雅抱着它", "阿雅在写日记，二哈戴着耳机用电脑"];
export const BUDDY_THUMB = "/buddy-thumb-1.webp";
const BUDDY_IDLE_MS = 120000, BUDDY_BUSY_MS = 30000;
// unreachable：最近一次没读到网站。device 一开始是「正在核对」，读过才知道。
const buddyView = {loaded: false, error: "", unreachable: false, signal: null, notes: [], offset: 0, who: "aya", drafts: {}, device: "checking",
  sending: false, attempt: null, open: new Set(), problem: "", chat: buddyChatHint()};
let buddyTimer = 0, buddyFadeTimer = 0, buddyReading = null, buddyListening = false;

export const buddyAvailable = () => buddySite.me?.login === true;
// 聊天开没开由网站说了算（/buddy 回来的 chat）。这里只记住上次的答案，好让页面一打开就是对的样子，不用先画旧的再跳一下。
function buddyChatHint(set) {
  try {
    if (set === undefined) return localStorage.getItem("hdy-buddy-chat-on") === "1";
    if (set) localStorage.setItem("hdy-buddy-chat-on", "1"); else localStorage.removeItem("hdy-buddy-chat-on");
  } catch { /* 记不住就每次等网站回话 */ }
  return set === true;
}
const buddyRoot = () => globalThis.document?.querySelector?.("#fish-buddy");
const buddyScopeRoot = () => globalThis.document?.querySelector?.("#buddy-tasks-modal") || buddyRoot();
const buddyNow = () => Date.now() + buddyView.offset;
const buddyDraft = key => buddyView.drafts[key] ?? BUDDY_PEOPLE[key].presets[0][1];
function buddyClock(stamp) {
  const at = new Date(Date.parse(stamp) + 8 * 3600000);
  return Number.isFinite(at.getTime()) ? `${at.getUTCMonth() + 1}月${at.getUTCDate()}日 ${String(at.getUTCHours()).padStart(2, "0")}:${
    String(at.getUTCMinutes()).padStart(2, "0")}` : "";
}
/** 结果里的 https 链接能点；其余全部当纯文字。 */
function buddyRich(text) {
  return String(text || "").split(/(https:\/\/[^\s<>"'，。；）)】]+)/).map((part, index) => index % 2 ?
    `<a href="${e(part)}" target="_blank" rel="noopener noreferrer">${e(part)}</a>` : e(part)).join("");
}

// ---- 同框头像 ----
const buddyMarks = '<svg class="buddy-mark buddy-zzz" viewBox="0 0 887 887" aria-hidden="true"><path class="buddy-z" d="M689 277l30 -3 -26 36 32 -4"/>' +
  '<path class="buddy-z buddy-z-late" d="M689 277l30 -3 -26 36 32 -4"/></svg>' +
  '<svg class="buddy-mark buddy-typing" viewBox="0 0 887 887" aria-hidden="true"><path class="buddy-tap" d="M786 595l-4 -22"/>' +
  '<path class="buddy-tap buddy-tap-2" d="M808 592l11 -35"/><path class="buddy-tap buddy-tap-3" d="M830 599l21 -18"/></svg>' +
  '<svg class="buddy-mark buddy-pen-solo" viewBox="0 0 887 887" aria-hidden="true">' +
  '<path class="buddy-trace" d="M292 775q14 -15 9 -4t14 -1q4 -4 2 1t12 0q4 -4 5 1t15 0"/><g transform="translate(-568 -4)">' +
  '<path class="buddy-tap buddy-tap-2 buddy-tap-pen" d="M782 594l-18 -17"/><path class="buddy-tap buddy-tap-pen" d="M804 584l-6 -24"/></g></svg>' +
  '<svg class="buddy-mark buddy-pen-duo" viewBox="0 0 1254 1254" aria-hidden="true">' +
  '<path class="buddy-trace buddy-trace-wide" d="M393 1081q16 -12 11 -4t17 -2q7 -6 5 1t13 1q7 -6 7 0t20 -1"/>' +
  '<path class="buddy-tap buddy-tap-2 buddy-tap-pen buddy-tap-wide" d="M284 842l-30 -14"/>' +
  '<path class="buddy-tap buddy-tap-pen buddy-tap-wide" d="M308 810l-14 -32"/></svg>';
function buddyPeopleNow(withAgent = true) {
  // 每次画都按信号自己的时间重算：连不上网站、没有新回包时，满 5 分钟也会变成无信号。
  const now = buddyNow(), lost = buddyView.unreachable;
  const agent = withAgent && buddyView.chat && (currentBuddyAgent("aya") || currentBuddyAgent("erha"));
  const person = key => agent?.key === key ? agent : buddyPerson(buddyView.signal, key, now, lost);
  const aya = person("aya"), erha = person("erha");
  // 没信号、没启用时不摆任何姿势的动效：画面停在休息那张，文字照实说。
  const known = [aya, erha].every(person => ["busy", "idle"].includes(person.state));
  const other = agent?.key === "aya" ? erha : aya;
  const note = agent ? (other.state === "nosignal" ? other.name + "的 Orca 状态暂时读不到。" : "") :
    buddySignalNote(buddyView.signal, now, lost);
  return {aya, erha, pose: buddyPose(aya, erha), known, note};
}
function buddyHero({compact = false} = {}) {
  const {aya, erha, pose, known, note: signalNote} = buddyPeopleNow(false);
  const note = buddyView.loaded ? signalNote : "";
  const one = person => `<span class="buddy-person" data-who="${person.key}" data-state="${person.state}"><i aria-hidden="true"></i>${
    e(person.name)} <small>${e(buddyView.loaded ? person.label : "读取中")}</small></span>`;
  const images = BUDDY_IMAGES.map((src, index) => `<img class="buddy-img" data-pose-img="${index}" alt="" width="384" height="384" ` +
    `decoding="async" ${index === pose ? `src="${src}"` : `data-src="${src}"`}>`).join("");
  return `<div class="buddy-hero${compact ? " buddy-hero-compact" : ""}" aria-label="阿雅和二哈的状态" ` +
    `data-pose="${pose}" data-known="${known}" data-aya="${aya.state}" data-erha="${erha.state}">
<div class="buddy-portrait" role="img" aria-label="${e(BUDDY_ALT[pose])}"><div class="buddy-face"><div class="buddy-frame">${images}${buddyMarks}</div></div>
<span class="buddy-ring" aria-hidden="true"></span></div>
<p class="buddy-pair">${one(aya)}${one(erha)}</p>
<p class="buddy-note" role="status"${note ? "" : " hidden"}>${e(note)}</p></div>`;
}

// ---- 交办 ----
const buddyAskNow = () => buddyAskState({key: buddyView.who, signal: buddyView.signal, now: buddyNow(), device: buddyView.device,
  unreachable: buddyView.unreachable});
function buddyAskGate(ask) {
  if (!ask.text) return "";
  const go = ask.go ? '<button class="btn small" type="button" data-action="buddy-security" data-tab="security">去「账号安全」开通</button>' : "";
  return `<p class="buddy-gate" role="status" data-why="${e(ask.why)}">${e(ask.text)}${go}</p>`;
}
function buddyAskForm() {
  const key = buddyView.who, person = BUDDY_PEOPLE[key], ask = buddyAskNow(), off = ask.blocked || buddyView.sending;
  const tabs = Object.entries(BUDDY_PEOPLE).map(([id, row]) => `<button type="button" role="radio" aria-checked="${id === key}" ` +
    `class="buddy-who-item" data-action="buddy-who" data-who="${id}">${e(row.job)}</button>`).join("");
  const presets = person.presets.map(([label], index) => `<button type="button" class="btn small text buddy-preset" data-action="buddy-preset" ` +
    `data-index="${index}">${e(label)}</button>`).join("");
  return `<form id="buddy-ask-form" class="buddy-ask" data-who="${key}" novalidate>
<div class="buddy-who" role="radiogroup" aria-label="交给谁">${tabs}</div>
<p class="buddy-hint">${e(person.hint)}</p>
<div class="buddy-presets" aria-label="常用说法"><span>常用：</span>${presets}</div>
<textarea class="input buddy-text" name="text" rows="2" maxlength="${BUDDY_TEXT_MAX}" aria-label="要交办的话"${ask.blocked ? " disabled" : ""}${
  buddyView.sending ? " readonly" : ""}>${e(buddyDraft(key))}</textarea>
${buddyAskGate(ask)}<p class="form-message" role="alert">${e(buddyView.problem)}</p>
<div class="buddy-ask-foot"><span>会写成今天的一条碎碎念，回执和结果都在那一条下面。</span>
<button class="btn primary" type="submit"${off ? " disabled" : ""}>${buddyView.sending ? "正在核对、交办…" : ask.sure ? "交办" : "先记下"}</button></div></form>`;
}

// ---- 记录 ----
function buddyRow(task) {
  const open = buddyView.open.has(task.id), id = "buddy-row-" + e(task.id), work = task.category === "work";
  // 有权限看碎碎念（登录着的主人）才给回到原记录的链接。
  const href = `?page=notes&amp;date=${e(task.date)}${work ? "&amp;notes_category=work" : ""}`;
  const back = buddyAvailable() ? `<a class="buddy-back" href="${href}" data-nav="notes" data-notes-date="${e(task.date)}" ` +
    `data-notes-category="${work ? "work" : "life"}">回到原来这条碎碎念</a>` : "";
  const more = task.ask !== task.title ? `<p class="buddy-said">${e(task.ask)}</p>` : "";
  return `<article class="buddy-row" data-state="${e(task.state)}"><button type="button" class="buddy-row-head" data-action="buddy-row" ` +
    `data-id="${e(task.id)}" aria-expanded="${open}" aria-controls="${id}"><span class="buddy-row-main"><b>${e(task.title)}</b>` +
    `<small>${e(task.who)} · 碎碎念 · ${e(buddyClock(task.created_at))}</small></span>` +
    `<span class="buddy-chip" data-state="${e(task.state)}">${e(task.label)}</span><span class="buddy-arrow" aria-hidden="true">›</span></button>` +
    `<div class="buddy-row-body" id="${id}"${open ? "" : " hidden"}>${more}${task.result ? `<p class="buddy-result-title">${e(task.result)}</p>` : ""}` +
    `<div class="buddy-result">${buddyRich(task.detail)}</div>` +
    `${task.clipped ? '<p class="buddy-hint">太长了，这里只显示前面一部分，全文在原来那条碎碎念里。</p>' : ""}${back}</div></article>`;
}
function buddyRecords() {
  if (buddyView.error && !buddyView.loaded) return `<p class="form-message" role="alert">${e(buddyView.error)}</p>` +
    '<button class="btn" type="button" data-action="buddy-reload">重新读取</button>';
  if (!buddyView.loaded) return '<p class="muted hdy-wait">正在读取交办记录…</p>';
  const tasks = buddyTasks(buddyView.notes, buddyNow()), pending = tasks.filter(task => task.pending);
  const stale = buddyView.error ? `<p class="buddy-hint" role="status">刚才没读到最新的：${e(buddyView.error)}</p>` : "";
  const waiting = pending.length ? `<section class="buddy-block buddy-pending" aria-label="等你确认"><h2>等你确认<em>${pending.length} 件</em></h2>` +
    `<div class="buddy-rows">${pending.map(buddyRow).join("")}</div></section>` : "";
  const rest = tasks.filter(task => !task.pending);
  const list = rest.length ? rest.map(buddyRow).join("") : tasks.length ? "" :
    `<p class="buddy-empty">最近两周没有交办过的事。在${buddyView.chat ? "下面" : "上面"}选一个交办，或者照旧在碎碎念里喊「阿雅，…」「二哈，…」。</p>`;
  return stale + waiting + (list ? `<section class="buddy-block" aria-label="交办记录"><h2>交办记录<em>最近两周</em></h2>` +
    `<div class="buddy-rows">${list}</div></section>` : "");
}
const buddyPendingCount = () => buddyView.loaded ? buddyTasks(buddyView.notes, buddyNow()).filter(task => task.pending).length : 0;
export function openBuddyTasksModal() {
  const body = `<div id="buddy-tasks-modal" class="buddy-tasks-modal"><div class="buddy-records">${buddyRecords()}</div>` +
    `<details class="buddy-modal-ask"><summary>写一条新的碎碎念交办</summary>` +
    `<div class="buddy-modal-ask-body">${buddyAskForm()}</div></details></div>`;
  openModal("碎碎念交办记录", body, {drawer: true});
  if (!buddyView.loaded && !buddyReading) void loadBuddy().catch(() => {});
}
export function renderBuddy() {
  if (!buddyAvailable()) return '<section class="buddy-page" id="fish-buddy"><p class="buddy-empty">鱼搭子要登录后才能看。</p></section>';
  const old = `<section class="buddy-block" aria-label="交办"><h2>交办</h2>${buddyAskForm()}</section>
<div class="buddy-records">${buddyRecords()}</div>`;
  if (!buddyView.chat) return `<section class="buddy-page" id="fish-buddy" data-chat="false">${buddyHero()}
${old}</section>`;
  // 四态同框放在聊天内的小状态栏，滚动消息时仍能看见，输入框保留原有位置。
  syncBuddyChatOverview({people: buddyPeopleNow(false), pendingCount: buddyPendingCount(), paintHero: buddyPaintHero});
  const chat = renderBuddyChat({enter: true, companion: buddyHero({compact: true})});
  return `<section class="buddy-page buddy-page-chat" id="fish-buddy" data-chat="true">${chat}</section>`;
}

// ---- 只换变了的那一块：头像不重画就不闪，正在打的字不丢 ----
function buddyPaintHero(root) {
  const hero = root.querySelector(".buddy-hero"), {aya, erha, pose, known, note: text} = buddyPeopleNow();
  if (!hero) return;
  const image = hero.querySelector(`[data-pose-img="${pose}"]`);
  if (image && !image.getAttribute("src")) image.setAttribute("src", image.dataset.src);
  Object.assign(hero.dataset, {pose: String(pose), known: String(known), aya: aya.state, erha: erha.state});
  hero.querySelector(".buddy-portrait")?.setAttribute("aria-label", BUDDY_ALT[pose]);
  for (const person of [aya, erha]) {
    const node = hero.querySelector(`.buddy-person[data-who="${person.key}"]`), label = node?.querySelector("small");
    if (!node) continue;
    node.dataset.state = person.state;
    if (label.textContent !== person.label) label.textContent = person.label;
  }
  const note = hero.querySelector(".buddy-note");
  if (note) { note.hidden = !text; if (note.textContent !== text) note.textContent = text; }
}
function buddyPaint({form = false} = {}) {
  const root = buddyRoot();
  if (!root) return;
  if (root.dataset.chat !== String(buddyView.chat) || (!buddyView.chat && !root.querySelector(".buddy-hero"))) {
    root.outerHTML = renderBuddy();
    if (buddyView.chat) void loadBuddyChat().catch(() => {});
    return;
  }
  if (buddyView.chat) syncBuddyChatOverview({people: buddyPeopleNow(false), pendingCount: buddyPendingCount(), paintHero: buddyPaintHero});
  buddyPaintHero(root);
  const scope = buddyScopeRoot();
  if (!scope) return;
  const records = scope.querySelector(".buddy-records"), html = buddyRecords();
  if (records && records.dataset.html !== html) { records.innerHTML = html; records.dataset.html = html; }
  const old = scope.querySelector("#buddy-ask-form");
  // 交办框：正在里面打字时不动它，只在换人、发完、状态变了时重画。
  if (old && (form || !old.contains(document.activeElement))) {
    const next = buddyAskForm();
    if (old.dataset.html !== next) { old.outerHTML = next; scope.querySelector("#buddy-ask-form").dataset.html = next; }
  }
}
function buddyKeepDraft() {
  const field = buddyScopeRoot()?.querySelector(".buddy-text");
  if (field && !field.disabled) buddyView.drafts[buddyView.who] = field.value;
}

// ---- 读 ----
async function buddyDevice(context) {
  try {
    const data = await api("/auth/ayah-devices", {...(context ? {context} : {}), silent: true});
    return ["allowed", "waiting", "none"].includes(data?.state) ? data.state : "unknown";
  } catch (error) {
    if (isRequestAbort(error) || error.staleSession) throw error;
    return error.status === 404 ? "closed" : "unknown";
  }
}
function buddyTake(data, device) {
  const now = Date.parse(data?.now);
  if (buddyView.chat !== (data?.chat === true)) buddyView.chat = buddyChatHint(data?.chat === true);
  Object.assign(buddyView, {loaded: true, error: "", unreachable: false, signal: data?.signal || null, device,
    notes: Array.isArray(data?.tasks) ? data.tasks : [], offset: Number.isFinite(now) ? now - Date.now() : 0});
  // 上次没收到回话的那条，其实已经写上了：认下来，不留着旧编号。
  const kept = buddyView.attempt;
  if (kept && buddyView.notes.some(note => note.id === kept.id)) {
    Object.assign(buddyView, {attempt: null, problem: ""});
    buddyView.drafts[kept.key] = BUDDY_PEOPLE[kept.key].presets[0][1];
    buddyView.open.add(kept.id);
    toast("刚才那条已经写上了，在下面的记录里。");
  }
}
async function buddyRead(context) {
  const quiet = !context || Boolean(context.silent); // 自己隔一会儿看一眼时顶上不出加载条
  // 设备能不能交办：进这一页时读一次；之后只有还没开通、又正选着阿雅时才跟着再读。交办前另外还会再读（见 submitBuddyAsk）。
  const again = Boolean(context) || !buddyView.loaded || buddyView.who === "aya" && buddyView.device !== "allowed";
  const [data, device] = await Promise.all([api("/buddy", {...(context ? {context} : {}), silent: quiet}),
    again ? buddyDevice(context) : buddyView.device]);
  buddyTake(data, device);
}
/** 页面打开、后台自动同步都走这里。读不到时留着上一次的，照实说没读到；头像按信号自己的时间重算，不会一直停在「在忙」。 */
export async function loadBuddy(context) {
  if (!buddyAvailable()) return;
  // 上次已知开着聊天：一进页面就核对，不等概览或碎碎念交办设备。首次发现开关时才等下面画出聊天区。
  const chat = buddyRoot()?.querySelector("#buddy-chat");
  if (chat) void loadBuddyChat().catch(() => {});
  const reading = buddyReading = buddyRead(context).catch(error => {
    if (isRequestAbort(error) || error.staleSession) throw error;
    Object.assign(buddyView, {unreachable: true, error: error?.message || "没读出来，请稍后再试。"});
    if (buddyView.device === "checking") buddyView.device = "unknown";
  });
  try { await reading; } finally { if (buddyReading === reading) buddyReading = null; }
  buddyPaint();
  buddyWatch();
  if (buddyView.chat && !chat) void loadBuddyChat().catch(() => {});
  if (!buddyListening && globalThis.document?.addEventListener) {
    buddyListening = true;
    document.addEventListener("visibilitychange", buddyVisible); // 切回前台马上重算、再看一眼，不等下一次到点
    document.addEventListener("input", buddyTyped);              // 每打一个字都记下，读取回来、换页都不丢
  }
}
function buddyTyped(event) {
  const field = event.target;
  if (field?.classList?.contains("buddy-text") && buddyScopeRoot()?.contains(field)) buddyView.drafts[buddyView.who] = field.value;
}
// 开着这一页时隔一会儿看一眼：刚发出、排队、在办的 30 秒一次；没人接的、等额度的、没事的两分钟一次。切到后台、离开这一页就停。
function buddyWatch() {
  clearTimeout(buddyTimer); clearTimeout(buddyFadeTimer); buddyTimer = buddyFadeTimer = 0;
  if (!buddyRoot() || buddySite.page !== "buddy") return;
  const busy = buddyView.sending || buddyTasks(buddyView.notes, buddyNow()).some(task => ["sent", "queued", "working"].includes(task.state));
  buddyTimer = setTimeout(async () => {
    buddyTimer = 0;
    if (!buddyRoot() || buddySite.page !== "buddy") return;
    if (document.hidden || buddyReading) { buddyWatch(); return; }
    try { await loadBuddy(); } catch { buddyWatch(); }
  }, busy ? BUDDY_BUSY_MS : BUDDY_IDLE_MS);
  // 信号到点过期：不等下一次读取，自己重画成无信号。
  const fades = buddyFadesIn(buddyView.signal, buddyNow());
  if (fades) buddyFadeTimer = setTimeout(() => { buddyFadeTimer = 0; if (buddyRoot() && buddySite.page === "buddy") buddyPaint(); }, fades + 500);
}
function buddyVisible() {
  if (!buddyRoot() || buddySite.page !== "buddy" || document.hidden) return;
  buddyPaint();
  if (!buddyReading) void loadBuddy().catch(() => {});
}
export const reloadBuddy = () => loadBuddy();

// ---- 点 ----
export function buddyChooseWho(who) {
  if (!Object.hasOwn(BUDDY_PEOPLE, who) || buddyView.sending || who === buddyView.who) return;
  buddyKeepDraft();
  Object.assign(buddyView, {who, problem: ""});
  buddyPaint({form: true});
}
export function buddyUsePreset(index) {
  const preset = BUDDY_PEOPLE[buddyView.who].presets[Number(index)];
  if (!preset || buddyView.sending) return;
  buddyView.drafts[buddyView.who] = preset[1]; buddyView.problem = "";
  buddyPaint({form: true});
  buddyScopeRoot()?.querySelector(".buddy-text:not(:disabled)")?.focus();
}
export function buddyToggleRow(id) {
  if (buddyView.open.has(id)) buddyView.open.delete(id); else buddyView.open.add(id);
  buddyPaint();
}
/** 交办前现读一遍：最新的记录和状态；交给阿雅时连这台设备还能不能交办一起读。 */
async function buddyFreshRead(key) {
  const [data, device] = await Promise.all([apiNetwork("/buddy"), BUDDY_PEOPLE[key].ask ? buddyDevice() : buddyView.device]);
  const now = Date.parse(data?.now);
  return {data, device, signal: data?.signal || null, notes: Array.isArray(data?.tasks) ? data.tasks : [], now: Number.isFinite(now) ? now : buddyNow()};
}
// 阿雅那边只认主人本人在开通过的设备上亲手发的：和碎碎念里点「发送」带同一个标记。
const buddyPut = (attempt, asked) => apiNetwork("/note-entries/" + attempt.id, {method: "PUT",
  body: {category: "life", date: attempt.date, text: attempt.text, version: 0, save_id: attempt.save_id, labels: ["生活"]},
  headers: {"X-Note-Labels-Version": "3", ...(asked ? {"X-Ayah-Request": "1"} : {})}});
/** 交办：在今天的碎碎念里新写这一条。先核对再写，过程见 buddySend；这里只管页面。 */
export async function submitBuddyAsk({form, data}) {
  const key = buddyView.who, person = BUDDY_PEOPLE[key];
  if (buddyView.sending || form.dataset.who !== key) return;
  buddyView.drafts[key] = String(data.text ?? "");
  Object.assign(buddyView, {sending: true, problem: ""});
  buddyPaint({form: true});
  let done = null;
  try {
    done = await buddySend({key, text: data.text, attempt: buddyView.attempt, today: bjtDate(), read: buddyFreshRead, put: buddyPut,
      uuid: () => crypto.randomUUID()});
  } catch (error) {
    if (!isRequestAbort(error) && !error.staleSession) buddyView.problem = error?.message || "没交办成，请稍后再试。";
  }
  if (done) {
    buddyView.attempt = done.attempt;
    if (done.fresh) buddyTake(done.fresh.data, done.fresh.device);
    buddyView.problem = done.sent ? "" : done.problem;
    if (done.sent) {
      const saved = done.saved;
      if (saved?.id && !buddyView.notes.some(note => note.id === saved.id)) buddyView.notes = [{id: saved.id, who: person.name,
        category: saved.category, date: saved.date, text: saved.text, version: saved.version, created_at: saved.created_at,
        updated_at: saved.updated_at}, ...buddyView.notes];
      buddyView.drafts[key] = person.presets[0][1];
      buddyView.open.add(done.id);
      toast(done.words);
    }
  }
  buddyView.sending = false;
  buddyPaint({form: true});
  buddyWatch();
  if (done?.reread) void loadBuddy().catch(() => {});
}
