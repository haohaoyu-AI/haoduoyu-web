// 鱼搭子：阿雅抱着二哈同框。上面看两人在不在忙（后台报什么就显示什么，没信号就说没信号），
// 中间集中交办，下面是交办过的事办到哪了。
// 交办不另起一套：就是替主人在今天的碎碎念里新写一条「阿雅，…」「二哈，…」，接单台照旧读它、把回执和结果写回它。
// 所以这里没有聊天框，也不会派第二次：同一条碎碎念只有一个编号，重试带的是同一个保存号。
import { api, apiNetwork } from "../core/api.mjs";
import { e } from "../core/dom.mjs";
import { bjtDate } from "../core/format.mjs";
import { isRequestAbort } from "../core/requests.mjs";
import { state as buddySite } from "../core/state.mjs";
import { toast } from "../ui/toast.mjs";
import { BUDDY_PEOPLE, BUDDY_TEXT_MAX, buddyAskProblem, buddyPerson, buddyPose, buddySignalNote, buddyTasks } from "../fish-buddy-tasks.mjs";

// 四种同框各一张图，进到哪种才下载哪张；小头像另有一张 1KB 的。文件名带版本号，换图就换名字。
const BUDDY_IMAGES = ["/buddy-rest-1.webp", "/buddy-aya-1.webp", "/buddy-erha-1.webp", "/buddy-both-1.webp"];
const BUDDY_ALT = ["阿雅抱着二哈，都在休息", "阿雅在写日记，二哈在睡觉", "二哈戴着耳机用电脑，阿雅抱着它", "阿雅在写日记，二哈戴着耳机用电脑"];
export const BUDDY_THUMB = "/buddy-thumb-1.webp";
const BUDDY_IDLE_MS = 120000, BUDDY_BUSY_MS = 30000;
const buddyView = {loaded: false, error: "", signal: null, notes: [], offset: 0, who: "aya", drafts: {}, device: "unknown",
  sending: false, attempt: null, open: new Set(), problem: ""};
let buddyTimer = 0, buddyReading = null, buddyListening = false;

export const buddyAvailable = () => buddySite.me?.login === true;
const buddyRoot = () => globalThis.document?.querySelector?.("#fish-buddy");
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
function buddyPeopleNow() {
  const aya = buddyPerson(buddyView.signal, "aya"), erha = buddyPerson(buddyView.signal, "erha");
  // 没信号、没启用时不摆任何姿势的动效：画面停在休息那张，文字照实说。
  const known = [aya, erha].every(person => ["busy", "idle"].includes(person.state));
  return {aya, erha, pose: buddyPose(aya, erha), known};
}
function buddyHero() {
  const {aya, erha, pose, known} = buddyPeopleNow(), note = buddyView.loaded ? buddySignalNote(buddyView.signal, buddyNow()) : "";
  const one = person => `<span class="buddy-person" data-who="${person.key}" data-state="${person.state}"><i aria-hidden="true"></i>${
    e(person.name)} <small>${e(buddyView.loaded ? person.label : "读取中")}</small></span>`;
  const images = BUDDY_IMAGES.map((src, index) => `<img class="buddy-img" data-pose-img="${index}" alt="" width="384" height="384" ` +
    `decoding="async" ${index === pose ? `src="${src}"` : `data-src="${src}"`}>`).join("");
  return `<div class="buddy-hero" data-pose="${pose}" data-known="${known}" data-aya="${aya.state}" data-erha="${erha.state}">
<div class="buddy-portrait" role="img" aria-label="${e(BUDDY_ALT[pose])}"><div class="buddy-face"><div class="buddy-frame">${images}${buddyMarks}</div></div>
<span class="buddy-ring" aria-hidden="true"></span></div>
<p class="buddy-pair">${one(aya)}${one(erha)}</p>
<p class="buddy-note" role="status"${note ? "" : " hidden"}>${e(note)}</p></div>`;
}

// ---- 交办 ----
function buddyAskGate() {
  if (buddyView.who !== "aya" || buddyView.device === "allowed") return "";
  const text = buddyView.device === "closed" ? "交办给阿雅还没开放，暂时只能看记录。" :
    buddyView.device === "unknown" ? "没读到这台设备能不能交办给阿雅，过一会儿再试。" :
    "这台设备还没开通交办给阿雅。开通一次要你本人在专属聊天里核对，之后才认你在这里发的。";
  const go = ["none", "waiting"].includes(buddyView.device) ?
    '<button class="btn small" type="button" data-action="settings-tab" data-tab="security">去「账号安全」开通</button>' : "";
  return `<p class="buddy-gate" role="status">${e(text)}${go}</p>`;
}
function buddyAskForm() {
  const key = buddyView.who, person = BUDDY_PEOPLE[key], gate = buddyAskGate(), busy = buddyView.sending;
  const tabs = Object.entries(BUDDY_PEOPLE).map(([id, row]) => `<button type="button" role="radio" aria-checked="${id === key}" ` +
    `class="buddy-who-item" data-action="buddy-who" data-who="${id}">${e(row.job)}</button>`).join("");
  const presets = person.presets.map(([label], index) => `<button type="button" class="btn small text buddy-preset" data-action="buddy-preset" ` +
    `data-index="${index}">${e(label)}</button>`).join("");
  return `<form id="buddy-ask-form" class="buddy-ask" data-who="${key}" novalidate>
<div class="buddy-who" role="radiogroup" aria-label="交给谁">${tabs}</div>
<p class="buddy-hint">${e(person.hint)}</p>
<div class="buddy-presets" aria-label="常用说法"><span>常用：</span>${presets}</div>
<textarea class="input buddy-text" name="text" rows="2" maxlength="${BUDDY_TEXT_MAX}" aria-label="要交办的话"${gate || busy ? " disabled" : ""}>${
  e(buddyDraft(key))}</textarea>
${gate}<p class="form-message" role="alert">${e(buddyView.problem)}</p>
<div class="buddy-ask-foot"><span>会写成今天的一条碎碎念，回执和结果都在那一条下面。</span>
<button class="btn primary" type="submit"${gate || busy ? " disabled" : ""}>${busy ? "正在交办…" : "交办"}</button></div></form>`;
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
    '<p class="buddy-empty">最近两周没有交办过的事。在上面选一个交办，或者照旧在碎碎念里喊「阿雅，…」「二哈，…」。</p>';
  return stale + waiting + (list ? `<section class="buddy-block" aria-label="交办记录"><h2>交办记录<em>最近两周</em></h2>` +
    `<div class="buddy-rows">${list}</div></section>` : "");
}
export function renderBuddy() {
  if (!buddyAvailable()) return '<section class="buddy-page" id="fish-buddy"><p class="buddy-empty">鱼搭子要登录后才能看。</p></section>';
  return `<section class="buddy-page" id="fish-buddy">${buddyHero()}
<section class="buddy-block" aria-label="交办"><h2>交办</h2>${buddyAskForm()}</section>
<div class="buddy-records">${buddyRecords()}</div></section>`;
}

// ---- 只换变了的那一块：头像不重画就不闪，正在打的字不丢 ----
function buddyPaintHero(root) {
  const hero = root.querySelector(".buddy-hero"), {aya, erha, pose, known} = buddyPeopleNow();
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
  const note = hero.querySelector(".buddy-note"), text = buddySignalNote(buddyView.signal, buddyNow());
  if (note) { note.hidden = !text; if (note.textContent !== text) note.textContent = text; }
}
function buddyPaint({form = false} = {}) {
  const root = buddyRoot();
  if (!root) return;
  if (!root.querySelector(".buddy-hero")) { root.outerHTML = renderBuddy(); return; }
  buddyPaintHero(root);
  const records = root.querySelector(".buddy-records"), html = buddyRecords();
  if (records && records.dataset.html !== html) { records.innerHTML = html; records.dataset.html = html; }
  const old = root.querySelector("#buddy-ask-form");
  // 交办框：正在里面打字时不动它，只在换人、发完、状态变了时重画。
  if (old && (form || !old.contains(document.activeElement))) {
    const next = buddyAskForm();
    if (old.dataset.html !== next) { old.outerHTML = next; root.querySelector("#buddy-ask-form").dataset.html = next; }
  }
}
function buddyKeepDraft() {
  const field = buddyRoot()?.querySelector(".buddy-text");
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
async function buddyRead(context) {
  const quiet = !context || Boolean(context.silent); // 自己隔一会儿看一眼时顶上不出加载条
  // 设备能不能交办：进这一页时读一次；之后只有还没开通、又正选着阿雅时才跟着再读。
  const again = Boolean(context) || !buddyView.loaded || buddyView.who === "aya" && buddyView.device !== "allowed";
  const [data, device] = await Promise.all([api("/buddy", {...(context ? {context} : {}), silent: quiet}),
    again ? buddyDevice(context) : buddyView.device]);
  const now = Date.parse(data?.now);
  Object.assign(buddyView, {loaded: true, error: "", signal: data?.signal || null, notes: Array.isArray(data?.tasks) ? data.tasks : [],
    offset: Number.isFinite(now) ? now - Date.now() : 0, device});
}
/** 页面打开、后台自动同步都走这里。读不到时留着上一次的，照实说没读到。 */
export async function loadBuddy(context) {
  if (!buddyAvailable()) return;
  buddyKeepDraft();
  const reading = buddyReading = buddyRead(context).catch(error => {
    if (isRequestAbort(error) || error.staleSession) throw error;
    buddyView.error = error?.message || "没读出来，请稍后再试。";
  });
  try { await reading; } finally { if (buddyReading === reading) buddyReading = null; }
  buddyPaint();
  buddyWatch();
  if (!buddyListening && globalThis.document?.addEventListener) {
    buddyListening = true; // 切回前台马上看一眼，不等下一次到点
    document.addEventListener("visibilitychange", buddyVisible);
  }
}
// 开着这一页时隔一会儿看一眼：有事在办 30 秒一次，否则两分钟一次；切到后台、离开这一页就停。
function buddyWatch() {
  clearTimeout(buddyTimer); buddyTimer = 0;
  if (!buddyRoot() || buddySite.page !== "buddy") return;
  const busy = buddyView.sending || buddyTasks(buddyView.notes, buddyNow()).some(task => task.open && task.state !== "confirm");
  buddyTimer = setTimeout(async () => {
    buddyTimer = 0;
    if (!buddyRoot() || buddySite.page !== "buddy") return;
    if (document.hidden || buddyReading) { buddyWatch(); return; }
    try { await loadBuddy(); } catch { buddyWatch(); }
  }, busy ? BUDDY_BUSY_MS : BUDDY_IDLE_MS);
}
function buddyVisible() {
  if (buddyRoot() && buddySite.page === "buddy" && !document.hidden && !buddyReading) void loadBuddy().catch(() => {});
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
  buddyRoot()?.querySelector(".buddy-text:not(:disabled)")?.focus();
}
export function buddyToggleRow(id) {
  if (buddyView.open.has(id)) buddyView.open.delete(id); else buddyView.open.add(id);
  buddyPaint();
}
/** 交办：在今天的碎碎念里新写这一条。没发成再点，用的还是同一个编号和保存号，网站只会存下一条。 */
export async function submitBuddyAsk({form, data}) {
  const key = buddyView.who, person = BUDDY_PEOPLE[key], text = String(data.text ?? "").replace(/\r\n?/g, "\n").trim();
  if (buddyView.sending || form.dataset.who !== key) return;
  buddyView.drafts[key] = text;
  const problem = key === "aya" && buddyView.device !== "allowed" ? "这台设备还不能交办给阿雅。" :
    buddyAskProblem(key, text, buddyTasks(buddyView.notes, buddyNow()));
  if (problem) { buddyView.problem = problem; buddyPaint({form: true}); return; }
  const date = bjtDate(), same = buddyView.attempt;
  const attempt = same && same.key === key && same.text === text && same.date === date ? same :
    {key, text, date, id: crypto.randomUUID(), save_id: crypto.randomUUID()};
  Object.assign(buddyView, {attempt, sending: true, problem: ""});
  buddyPaint({form: true});
  try {
    const saved = await apiNetwork("/note-entries/" + attempt.id, {method: "PUT",
      body: {category: "life", date, text, version: 0, save_id: attempt.save_id, labels: ["生活"]},
      // 阿雅那边只认主人本人在开通过的设备上亲手发的：和碎碎念里点「发送」带同一个标记。
      headers: {"X-Note-Labels-Version": "3", ...(person.ask ? {"X-Ayah-Request": "1"} : {})}});
    buddyView.attempt = null;
    buddyView.drafts[key] = person.presets[0][1];
    if (saved?.id && !buddyView.notes.some(note => note.id === saved.id)) buddyView.notes = [{id: saved.id, who: person.name, category: saved.category,
      date: saved.date, text: saved.text, version: saved.version, created_at: saved.created_at, updated_at: saved.updated_at}, ...buddyView.notes];
    buddyView.open.add(attempt.id);
    toast("已交办：写进了今天的碎碎念，一般一分钟内接单。");
  } catch (error) {
    if (isRequestAbort(error) || error.staleSession) return;
    // 「只能新增当天的」：刚好跨过零点，下次点会按新的一天另起一条。别的错留着这次的编号，再点不会多出一条。
    if (error.code === "NOTES_TODAY_ONLY") buddyView.attempt = null;
    buddyView.problem = error.code === "NETWORK_UNAVAILABLE" ? "没连上网站，这条还没交办。连上后再点一次，不会重复。" :
      error.status === 409 ? "网站上这一条有变化，先看下面的记录里是不是已经有了。" : (error?.message || "没交办成，请稍后再试。");
  } finally {
    buddyView.sending = false;
    buddyPaint({form: true});
  }
  if (!buddyView.problem) void loadBuddy().catch(() => {});
}
