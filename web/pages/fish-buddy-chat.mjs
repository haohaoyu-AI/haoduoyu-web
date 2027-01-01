import {confirmWeb, webRequest} from "../../reading/web-request.mjs";
import {buddyCitations, watchBuddyCitations} from "../buddy-citations.mjs";
// 顶栏三位是东京的前台：闲聊直接回，边写边出；要办的事由它转进那一位的 Orca 主聊天，进度和结果回到同一屏。
// 前台没连上时，阿雅和二哈的头像打开主聊天，照旧能用。模型直连和原来的记录在「⋯」里，各有自己的记录与草稿。
// 语音和转交只放进输入框，点发送才发。
// 聊天不进碎碎念，也不进离线队列：连不上时话留在输入框或本机，连上后由主人自己再点。
import { apiNetwork } from "../core/api.mjs";
import { e, icon } from "../core/dom.mjs";
import { focusChip } from "../focus-controller.mjs";
import { readingEntry } from "../reading-room.mjs";
import { isRequestAbort, requestAbort } from "../core/requests.mjs";
import { runtime as buddyRuntime, state as buddyChatSite } from "../core/state.mjs";
import { insertVoiceText, pickVoiceMimeType } from "../core/voice-input.mjs";
import { toast } from "../ui/toast.mjs";
import { readBuddyHome, changeBuddyHome, clearBuddyHome } from "../buddy-home-link.mjs";
import { BUDDY_AGENTS, BUDDY_EFFORT, BUDDY_FACES, buddyFront, buddyHandLine, BUDDY_HOME_EFFORT, buddyAgent,
  buddyAgentOptions, buddyChatSelection, buddyDirect, buddyHomeTimeline,
  BUDDY_CLI, BUDDY_CHAT_PEOPLE, BUDDY_CHAT_TEXT_MAX, BUDDY_CHAT_WHO, buddyChatApply, buddyChatBanner, buddyChatCanReset, buddyChatConfirmActions,
  buddyChatFinding,
  buddyChatGate, buddyChatGroupMessages, buddyChatMerge, buddyChatPollDelay, buddyChatProgressLabel, buddyChatSame, buddyChatScope,
  buddyChatSend, buddyChatStatus, buddyChatTimeMark, buddyChatTypingState, buddyChatUnread } from "../fish-buddy-chat.mjs";
import { BUDDY_CHAT_DEVICES } from "./buddy-device.mjs";

const BUDDY_CHAT_HEADERS = {"X-Public-Business": "1", "X-Buddy-Chat": "1"};
const BUDDY_CHAT_VOICE_MS = 55000, BUDDY_CHAT_VOICE_WAIT_MS = 70000;
// 录音时问一次授权最多等多久；上传前、收字后一时问不到，最多接着问多久。
const BUDDY_CHAT_ASK_MS = 15000, BUDDY_CHAT_ASK_FOR_MS = 20000;
const BUDDY_CHAT_UNVERIFIED = "无法核实本次聊天授权，请重新读取。";
const BUDDY_CHAT_AVATAR = {aya: "/buddy-avatar-aya.webp", erha: "/buddy-avatar-erha.webp",
  shutong: "/buddy-avatar-shutong.webp"};
const buddyTargets = [...BUDDY_CHAT_WHO, ...Object.keys(BUDDY_AGENTS), ...Object.keys(BUDDY_CLI)];
const buddyPerson = who => BUDDY_AGENTS[who] || who;
function buddyMain(person) {
  const agent = "agent-" + person;
  if (person === "shutong" || buddyFront(buddyChatView.agents)) return agent;
  if (buddyChatView.home[person] || buddyChatView.mains?.[person]?.can === "") return person;
  return buddyChatView.who === agent || buddyOptions(agent).length ? agent : person;
}
const buddyChoiceKey = ({model, effort}) => model + ":" + effort;
const buddyOptions = who => buddyAgentOptions(buddyChatView.agents, who).filter(pair =>
  !buddyFront(buddyChatView.agents) || ["cli-astra", "cli-sol"].includes(pair.model));
// 正在看三位里的一位，而且前台在线。
const buddyFrontHere = (who = buddyChatView.who) => buddyAgent(who) && buddyFront(buddyChatView.agents);
function buddySyncChoices(view) {
  for (const who of Object.keys(BUDDY_AGENTS)) {
    const options = buddyOptions(who);
    // 旧设备可能还记着已下线的模型，改用当前报到的订阅模型。
    if (options.length && (!view.choices[who] || buddyFront(view.agents) &&
        !options.some(pair => buddyChoiceKey(pair) === buddyChoiceKey(view.choices[who])))) view.choices[who] = options[0];
    if (who !== view.who || view.can[who]) continue;
    if (!options.length) view.can[who] = "cli-offline";
    else if (!options.some(pair => buddyChoiceKey(pair) === buddyChoiceKey(view.choices[who]))) view.can[who] = "agent-option";
  }
}
const buddyFields = make => Object.fromEntries(buddyTargets.map(who => [who, make()]));
const buddyChatBlank = () => buddyFields(() => ({epoch: 0, more: false, messages: []}));
const buddyChatView = {owner: null, loaded: false, grant: null, device: "checking", unreachable: false, error: "",
  applied: 0, seq: 0, offset: 0, tag: "", desk: null, paused: false, people: null, pendingTasks: 0, menuOpen: false,
  inspected: null, collapsed: new Set(), openProg: new Set(),
  who: "aya", selection: 0, pinned: false, main: false, front: false, strangers: new Set(),
  mains: null, news: {}, agents: {}, choices: {}, home: {}, chats: buddyChatBlank(), can: buddyFields(() => "silent"),
  outbox: buddyFields(() => []), drafts: buddyFields(() => ""), transient: {}, transientSent: new Set(),
  older: buddyFields(() => []), olderMore: buddyFields(() => null), seen: buddyFields(() => ""),
  problem: buddyFields(() => ""), heard: buddyFields(() => false),
  acting: new Set(), code: null, devices: [], reading: null, again: false, tries: 0};
// 聊天、设备及历史读请求只属于当前登录和本次核验。每次复核独立请求，不加入撤权前的 GET。
let buddyChatAccess = new AbortController();
// 只有已经核实的登录、授权或会话变化才使拒绝过期。单纯开始下一次读取不能抵消拒绝。
function buddyChatBound(who) {
  const view = buddyChatView, {owner, session, grant} = view, access = buddyChatAccess;
  // 对某位助手的请求仅跟随该对话，设备写入（null）跟随整台设备授权。
  const chats = who === null ? [] : (who ? [who] : buddyTargets).map(key => [key, view.chats[key].epoch]);
  return () => !access.signal.aborted && owner === buddyChatOwner() && session === buddyRuntime.sessionEpoch &&
    grant === view.grant && chats.every(([key, epoch]) => epoch === view.chats[key].epoch);
}
const buddyChatDenied = error => ["AUTH_DENIED", "CHAT_DEVICE", "CHAT_GRANT"].includes(error?.code) ||
  error?.status === 401 || error?.status === 403;
async function buddyChatRequest(path, options = {}, who) {
  const current = buddyChatBound(who);
  if (!current()) throw requestAbort();
  const scope = options.method === "POST" ? {signal: buddyChatAccess.signal} :
    {context: {controller: buddyChatAccess, pending: new Map()}};
  try {
    return await apiNetwork(path, {silent: true, cache: "no-store", rejectAuthHeaders: true, ...scope, ...options});
  } finally {
    if (!current()) throw requestAbort();
  }
}
const buddyChatReady = () => buddyChatView.loaded && buddyChatView.device === "allowed" && Boolean(buddyChatView.grant)
  && buddyChatView.owner === buddyChatOwner() && buddyChatView.session === buddyRuntime.sessionEpoch;
let buddyChatTimer = 0, buddyChatAccessTimer = 0, buddyChatListening = false, buddyChatVoice = null;

const buddyChatRoot = () => globalThis.document?.querySelector?.("#buddy-chat");
const buddyChatHere = () => Boolean(buddyChatRoot()) && buddyChatSite.page === "buddy";
// 浏览器用单调时钟。没有高精度计时器的环境也能载入页面、核对授权和按时暂停。
const buddyChatClock = () => globalThis.performance?.now?.() ?? Date.now();
// 进入前台随首次聊天读取报到，此后每分钟搭一次原有的设备复核。后台和备用核对都不续期。
let buddyChatViewDue = 0, buddyChatAccessAt = 0, buddyChatLastUse = buddyChatClock();
const buddyChatSpeaking = () => Boolean(buddyChatVoice && !buddyChatVoice.cancelled);
function buddyChatViewing(renew = false) {
  if (!buddyChatHere() || document.hidden || buddyChatReady() !== renew) return {};
  if (renew && buddyChatClock() < buddyChatViewDue) return {};
  buddyChatViewDue = buddyChatClock() + 60000;
  return {"X-Buddy-Viewing": "1", ...(renew ? {"X-Buddy-Grant": buddyChatView.grant} : {})};
}
const buddyChatNow = () => Date.now() + buddyChatView.offset;
const buddyChatName = who => BUDDY_CHAT_PEOPLE[who].name;
const buddyChatPost = (who, body, more = "", grant = buddyChatView.grant, route = "") => buddyChatRequest("/buddy/chat/" + who + more,
  {method: "POST", body, headers: {...BUDDY_CHAT_HEADERS, "X-Buddy-Grant": grant || "", ...(route ? {"X-Buddy-Route": route} : {})}}, who);
// 重开被拒只属于当时的对话。其余提示仍跟着助手和未发草稿。
const buddyChatProblem = who => buddyChatView.problem[who]?.text ?? buddyChatView.problem[who];
const buddyChatAll = who => [...buddyChatView.older[who], ...buddyChatMerge(buddyChatView.chats[who].messages, buddyChatView.outbox[who])];
const buddyChatGateNow = (who = buddyChatView.who) => buddyHomeChange?.who === who ?
  {blocked: true, text: "正在核对主聊天设置，请稍后再发送。"} : buddyChatGate({device: buddyChatView.device, can: buddyChatView.can[who],
  mode: buddyChatView.desk?.on?.[who], name: buddyChatName(who), unreachable: buddyChatView.unreachable});

// ---- 只存在这台设备上的：没发出去的草稿、还没确认存上的那几句、看到哪了。按登录的人分开存。 ----
// 公开编辑模式下 id 是共用的，按实际登录者的录音归属再隔开。
const buddyChatOwner = () => {
  const me = buddyChatSite.me;
  if (!me?.login || !me.id || (me.publicBusiness && !me.recordingScope)) return null;
  return me.publicBusiness ? me.id + ":" + me.recordingScope : me.id;
};
const buddyChatKey = () => "hdy-buddy-chat:" + buddyChatView.owner;
function buddyChatRemember() {
  const view = buddyChatView;
  if (!view.owner || view.owner !== buddyChatOwner() || view.session !== buddyRuntime.sessionEpoch) return;
  // 书房、碎碎念转交和从记录取出的原话只留在内存，包括编辑、退稿、交换及回执未明的情况。
  const drafts = {...view.drafts}, heard = {...view.heard}, outbox = {};
  for (const who of buddyTargets) {
    if (view.transient[who]) { drafts[who] = ""; heard[who] = false; }
    outbox[who] = view.outbox[who].filter(row => !row.transient);
  }
  try {
    // at 才是现在看着的。who 是给没有前台的老版网页认的：万一退回去，直接停在主聊天，不会停在一个离线的头像上。
    const who = !view.front || !buddyAgent(view.who) ? view.who : view.who === "agent-erha" ? "erha" : "aya";
    localStorage.setItem(buddyChatKey(), JSON.stringify({who, at: view.who, pinned: view.pinned, main: view.main, front: view.front, choices: view.choices,
      drafts, seen: view.seen, outbox, heard}));
  } catch { /* 存不下就只留在这一页 */ }
}
function buddyChatClearTransient() {
  const view = buddyChatView;
  if (view.transient[view.who]) {
    const field = buddyChatRoot()?.querySelector(".buddy-chat-text");
    if (field) field.value = "";
  }
  for (const who of buddyTargets) {
    if (view.transient[who]) { view.drafts[who] = ""; view.heard[who] = false; }
    view.outbox[who] = view.outbox[who].filter(row => !row.transient);
  }
  view.transient = {};
  view.transientSent.clear();
  view.transientGrant = null;
}
function buddyChatRecall() {
  const owner = buddyChatOwner();
  if (buddyChatView.owner === owner && buddyChatView.session === buddyRuntime.sessionEpoch) return;
  buddyChatLastUse = buddyChatClock();
  buddyChatClearTransient();
  buddyChatForget();
  Object.assign(buddyChatView, {session: buddyRuntime.sessionEpoch, reading: null, error: "", unreachable: false});
  if (buddyChatView.owner === owner) return;
  // 换了登录的人：上一位的东西一点不留在页面上。
  Object.assign(buddyChatView, {owner, loaded: false, grant: null, device: "checking", applied: 0, tag: "", desk: null, paused: false,
    who: "aya", pinned: false, main: false, front: false, strangers: new Set(), mains: null, news: {}, agents: {}, choices: {}, chats: buddyChatBlank(),
    can: buddyFields(() => "silent"), outbox: buddyFields(() => []), drafts: buddyFields(() => ""), older: buddyFields(() => []),
    olderMore: buddyFields(() => null), seen: buddyFields(() => ""),
  problem: buddyFields(() => ""), heard: buddyFields(() => false), code: null, devices: []});
  buddyChatPaint({draft: true});
  if (!owner) return;
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(buddyChatKey()) || "null"); } catch { kept = null; }
  if (!kept || typeof kept !== "object") return;
  if (buddyTargets.includes(kept.at || kept.who)) {
    buddyChatView.who = kept.at || kept.who;
    buddyChatView.pinned = kept.pinned === true;
    buddyChatView.main = kept.main === true;
    buddyChatView.front = kept.front === true;
  }
  for (const who of buddyTargets) {
    if (buddyAgent(who)) {
      const choice = buddyChatSelection(kept.choices?.[who]?.model, kept.choices?.[who]?.effort);
      if (choice) buddyChatView.choices[who] = choice;
    }
    if (typeof kept.drafts?.[who] === "string") buddyChatView.drafts[who] = kept.drafts[who];
    // 三位的聊天里带着原来主聊天的话，看到哪了接着原来的算。
    const seen = kept.seen?.[who] || kept.seen?.[buddyPerson(who)];
    if (typeof seen === "string") buddyChatView.seen[who] = seen;
    buddyChatView.heard[who] = kept.heard?.[who] === true && Boolean(buddyChatView.drafts[who]);
    // 上次关页面时还在发的：不知道存没存上，等读回网站那份再对；对不上的留着让主人点重试（还是原来的编号）。
    buddyChatView.outbox[who] = (Array.isArray(kept.outbox?.[who]) ? kept.outbox[who] : []).filter(row => typeof row?.id === "string" &&
      typeof row.text === "string" && typeof row.at === "string").map(row => ({id: row.id, role: "me", grant: row.grant || null, epoch: Number(row.epoch) || 0,
      ...(/^[0-9a-f]{32}$/.test(row.route) ? {route: row.route} : {}),
      text: row.text, at: row.at, kind: row.kind === "stop" ? "stop" : "say", ...(typeof row.target === "string" ? {target: row.target} : {}),
      ...(buddyAgent(who) ? buddyChatSelection(row.model, row.effort) : {}),
      state: row.state === "draft" ? "draft" : "unsent", heard: row.heard === true,
      problem: row.problem || "上次没收到网站回话，不确定这句存没存上。请先核对，不会发成两句。"}));
  }
}

// ---- 画 ----
/** 回信里的 https 链接能点；其余全部当纯文字。 */
function buddyChatRich(text) {
  return String(text || "").split(/(https:\/\/[^\s<>"'，。；）)】]+)/).map((part, index) => index % 2 ?
    `<a href="${e(part)}" target="_blank" rel="noopener noreferrer">${e(part)}</a>` : e(part)).join("");
}
const buddyChatButton = (action, id, label) => `<button type="button" class="buddy-chat-act" data-action="${action}" data-id="${e(id)}"${
  buddyChatView.acting.has(id) ? " disabled" : ""}>${label}</button>`;
function buddyChatStopRow(row, list, status, acts) {
  const aim = list.find(other => other.id === row.target);
  // 原话还在办时，「正在停下…」已经写在「正在输入」旁边；原话停下后它自己下面有「已停下」。这里不重复说。
  if (!acts && (aim?.state === "taken" && row.state !== "failed" && row.state !== "done" || aim?.why === "stopped")) return "";
  const said = row.state === "done" ? (aim?.why === "stopped" ? "已按请求停下" : "已转达停止请求") :
    row.state === "failed" ? status.text : "正在请求停下…";
  return `<p class="buddy-chat-note" data-id="${e(row.id)}">${e(said)}${acts ? " " + acts : ""}</p>`;
}
function buddyChatMine(row, who, list, now) {
  const view = buddyChatView, front = buddyAgent(who) && !row.via;
  const status = buddyChatStatus(front ? {...row, front} : row, buddyChatName(row.via || who), now);
  const stopping = list.some(other => other.kind === "stop" && other.target === row.id && !other.stopRetry && other.state !== "cancelled");
  if (row.kind === "stop") {
    const acts = status.check ? buddyChatButton("buddy-chat-retry", row.id, "核对这句") : "";
    return buddyChatStopRow(row, list, status, acts);
  }
  const staleQueued = row.state === "queued" && now - Date.parse(row.at) > 30 * 60000;
  const trouble = row.state === "unsent" || row.state === "draft" || staleQueued || (row.state === "failed" && row.why !== "stopped");
  if (trouble) {
    const autoOpen = row.cli || row.via || row.state === "unsent" || row.state === "draft" || staleQueued;
    const open = autoOpen ? !view.collapsed.has(row.id) : view.inspected === row.id;
    const act = status.check ? buddyChatButton("buddy-chat-retry", row.id, "核对这句") :
      status.drop ? buddyChatButton("buddy-chat-drop", row.id, "放回输入框") :
      staleQueued ? buddyChatButton("buddy-chat-reload", row.id, "刷新核对") :
      status.refresh ? buddyChatButton("buddy-chat-reload", row.id, "核对回执") :
      status.hand && front ? buddyHandButtons(row, who, status.hand) : "";
    const detail = open ? `<p class="buddy-chat-detail" data-tone="${e(status.tone)}">${e(status.text)}${act}</p>` : "";
    return `<div class="buddy-chat-msg me is-trouble" data-id="${e(row.id)}" data-state="${e(row.state)}">` +
      `<div class="buddy-chat-me-line"><button type="button" class="buddy-chat-bang" data-action="buddy-chat-inspect" ` +
      `data-id="${e(row.id)}" aria-label="查看状态" aria-expanded="${open}">!</button>` +
      `<div class="buddy-chat-bubble">${e(row.text)}</div></div>${detail}</div>`;
  }
  // 前台答过、没转的那句，点一下还能自己转给主聊天：没听出是要办事时用。
  const hand = front && row.hand === true;
  const tappable = (row.state === "queued" && status.cancel) || (row.state === "taken" && status.stop) || hand;
  const open = tappable && view.inspected === row.id;
  const inline = open ? `<div class="buddy-chat-inline-acts">${hand ? buddyHandButtons(row, who, true) :
    status.cancel ? buddyChatButton("buddy-chat-cancel", row.id, "撤回这句") :
    stopping ? '<span class="buddy-chat-sub">已请求停下</span>' : buddyChatButton("buddy-chat-stop", row.id, "请求停止")}</div>` : "";
  const sub = row.state === "cancelled" ? '<p class="buddy-chat-sub">已撤回</p>' :
    row.state === "failed" && row.why === "stopped" ? '<p class="buddy-chat-sub">已停下</p>' : "";
  const hint = hand ? "点一下可交办，结果回到这里" : status.cancel ? "点一下可撤回" : "点一下可请求停止";
  const where = row.receipt && row.to ? "已转给" + buddyChatName(row.to) + "，正在核对进度" :
    buddyAgent(who) ? buddyHandLine(row, who) : "";
  const line = (where ? `<p class="buddy-chat-sub buddy-chat-hand">${e(where)}</p>` : "") +
    (row.book ? `<p class="buddy-chat-sub">在书房问的 ·《${e(row.book)}》</p>` : "");
  const tap = tappable ? ` role="button" tabindex="0" aria-expanded="${open}" data-action="buddy-chat-inspect" data-id="${e(row.id)}" title="${hint}"` : "";
  return `<div class="buddy-chat-msg me" data-id="${e(row.id)}" data-state="${e(row.state)}">` +
    `<div class="buddy-chat-bubble${tappable ? " is-tappable" : ""}"${tap}>${e(row.text)}</div>${inline}${sub}${line}</div>`;
}
/** 转给谁的按钮。阿雅和二哈的聊天只转进自己的主聊天，小书童两位都能转。 */
function buddyHandButtons(row, who, to) {
  const homes = Array.isArray(to) ? to : BUDDY_CHAT_WHO.includes(buddyPerson(who)) ? [buddyPerson(who)] : BUDDY_CHAT_WHO;
  const word = Array.isArray(to) ? "再转一次" : "";
  const say = home => word || (home === buddyPerson(who) ? "交给" + buddyChatName(home) + "办，回这里看结果" : "转给" + buddyChatName(home) + "去办");
  return homes.map(home => buddyChatView.mains?.[home]?.can !== "" ?
    `<span class="buddy-chat-sub">${buddyChatName(home)}暂时不能接办，快聊仍可用</span>` :
    `<button type="button" class="buddy-chat-act" data-action="buddy-chat-hand" data-id="${e(row.id)}" data-to="${home}"${
    buddyChatView.acting.has(row.id) ? " disabled" : ""}>${say(home)}</button>`).join("");
}
const BUDDY_FIND_FORMAT = {epub: "EPUB", pdf: "PDF", txt: "TXT", other: "打不开的格式"};
const BUDDY_FIND_FROM = {drive: "云盘", wikisource: "维基文库", gutenberg: "古登堡计划"};
/** 小书童找到的书。书名、作者来自外面的书目，只当文字显示。「存」由主人自己点，直接走网站，不经过模型。 */
function buddyFindCard(find) {
  if (find.gone) return '<div class="buddy-chat-find"><p>这次找到的单子已经过期清掉了。</p></div>';
  if (find.waiting) return '<div class="buddy-chat-find"><p class="hdy-wait">正在找…</p></div>';
  const down = (find.down || []).map(name => BUDDY_FIND_FROM[name] || name).join("、");
  const rows = (find.books || []).map((book, i) => {
    const save = book.save, key = "save:" + find.id + ":" + book.ref;
    const done = book.have || save && !save.waiting && save.done !== "failed";
    const state = done ? "在书架上了" : save?.waiting ? "正在存…" : book.format === "other" ? "" :
      `<button type="button" class="buddy-chat-confirm-pill" data-action="buddy-chat-save" data-find="${e(find.id)}" data-ref="${e(book.ref)}"${
        buddyChatView.acting.has(key) ? " disabled" : ""}>${save ? "没存成，再试" : "存"}</button>`;
    return `<li><span><b>${i + 1}. ${e(book.title)}</b><small>${e([book.author, book.edition, BUDDY_FIND_FORMAT[book.format], BUDDY_FIND_FROM[book.source]]
      .filter(Boolean).join(" · "))}</small></span>${done || save?.waiting ? `<small>${state}</small>` : state}</li>`;
  }).join("");
  return `<div class="buddy-chat-find">${rows ? `<ol>${rows}</ol>` : "<p>没找到。换个书名或加上作者再说一遍。</p>"}` +
    `${down ? `<p>这次没连上：${e(down)}。</p>` : ""}</div>`;
}
function buddyChatTheirs(row, who, gate) {
  const view = buddyChatView, confirm = row.tag === "need", refused = row.tag === "refused";
  const prog = row.foldedProgress?.length ? `<details class="buddy-chat-prog" data-prog-id="${e(row.id)}"${view.openProg.has(row.id) ? " open" : ""}>` +
    `<summary class="buddy-chat-prog-sum"><span class="buddy-chat-prog-check" aria-hidden="true">✓</span>` +
    `<span class="buddy-chat-prog-lbl">${e(buddyChatProgressLabel(row.foldedProgress))}</span>` +
    `<span class="buddy-chat-prog-arrow" aria-hidden="true">▸</span></summary><div class="buddy-chat-prog-body">` +
    `${row.foldedProgress.map(item => `<p>${buddyChatRich(item.text)}</p>`).join("")}</div></details>` : "";
  const quickOff = !buddyChatReady() || gate.blocked || Boolean(buddyChatVoice) || view.acting.has("quick:" + row.id);
  const actions = confirm && !row.fromHome && !row.answered ? `<div class="buddy-chat-confirm-bar">${buddyChatConfirmActions(row.text, row.ask).map(act =>
    `<button type="button" class="buddy-chat-confirm-pill${act.primary ? " is-primary" : ""}" data-action="buddy-chat-quick" ` +
    `data-id="${e(row.id)}" data-reply="${e(act.reply)}"${quickOff ? " disabled" : ""}>${e(act.label)}</button>`).join("")}</div>` : "";
  // 别处回来的话写明是谁说的：小书童这里会收到阿雅、二哈办完的结果。
  const from = row.from && buddyAgent(who) && row.from !== buddyPerson(who) ?
    `<p class="buddy-chat-sub buddy-chat-from">${e(buddyChatName(row.from))}</p>` : "";
  const cls = "buddy-chat-bubble" + (confirm ? " is-confirm" : "") + (refused ? " is-refused" : "") + (row.isLiveProgress ? " is-progress" : "");
  return `<div class="buddy-chat-msg buddy" data-id="${e(row.id)}" data-tag="${e(row.tag || "said")}">${from}` +
    `<div class="${cls}">${prog}<div class="buddy-chat-txt">${buddyCitations(row, who, buddyChatRich)}</div>` +
    `${row.find ? buddyFindCard(row.find) : ""}${actions}</div></div>`;
}
function buddyChatApplyCard() {
  const view = buddyChatView, code = view.code && Date.parse(view.code.expires_at) > Date.now() ? view.code.code : "";
  const about = "<p>开通以后，这台设备可以在这里给阿雅、二哈、小书童发话，也能看到这里的聊天记录。只管这一件事：" +
    "它和「交办给阿雅」是分开的两个开通，那边的码在这里不能用，也不会让这台设备多出别的权限。随时可以撤销。</p>";
  if (view.device === "checking") return '<p class="buddy-chat-empty hdy-wait">正在核对这台设备…</p>';
  if (view.device === "idle") return '<div class="buddy-chat-card"><p>已暂停刷新，草稿仍保留。</p>' +
    '<button class="btn primary" type="button">继续聊天</button></div>';
  if (view.device === "waiting" && code) return `<div class="buddy-chat-card"><p><b>等待本人核对</b></p>` +
    `<p>到 Orca 里阿雅的主聊天，单独发这一句，阿雅核对后批准：</p><p class="ayah-code">允许这台设备聊天 <strong>${e(code)}</strong></p>` +
    `<p class="buddy-hint" role="status">10 分钟内有效。只发到 Orca 里阿雅的主聊天，别发到别处，也别写进网页聊天框。</p>${about}</div>`;
  if (view.device === "waiting") return `<div class="buddy-chat-card"><p><b>申请过了，但 6 位码只显示一次。</b></p>` +
    `<button class="btn" type="button" data-action="buddy-chat-apply">重新申请</button>${about}</div>`;
  if (view.device === "none") return `<div class="buddy-chat-card"><p><b>这台设备还没开通鱼搭子聊天</b></p>${about}` +
    `<button class="btn primary" type="button" data-action="buddy-chat-apply">开通这台设备</button></div>`;
  return `<div class="buddy-chat-card"><p>${e(view.error || "没读到这台设备开没开通。")}</p>` +
    `<button class="btn" type="button" data-action="buddy-chat-reload">重新读取</button></div>`;
}
function buddyChatLog() {
  const view = buddyChatView, who = view.who, name = buddyChatName(who), now = buddyChatNow(), gate = buddyChatGateNow(who);
  if (view.device !== "allowed") return buddyChatApplyCard();
  if (!view.loaded) return view.error ? `<div class="buddy-chat-card"><p>${e(view.error)}</p>` +
    '<button class="btn" type="button" data-action="buddy-chat-reload">重新读取</button></div>' : '<p class="buddy-chat-empty hdy-wait">正在读取聊天…</p>';
  const home = view.home[who], raw = buddyHomeTimeline(buddyChatAll(who), home?.recent);
  const list = buddyChatGroupMessages(raw), more = view.olderMore[who] ?? view.chats[who].more;
  let html = more ? `<button type="button" class="btn small text buddy-chat-older" data-action="buddy-chat-older"${
    view.acting.has("older") ? " disabled" : ""}>看更早的</button>` : "", last = "";
  if (home?.recent?.more) html += '<p class="buddy-chat-note">这里只同步最近的主聊天记录，更早的请到 Orca 查看。</p>';
  if (!list.some(row => row.role !== "mark")) html += `<p class="buddy-chat-empty">${view.chats[who].epoch ? "新对话，从空白开始。" : ""}` +
    `${who === "agent-shutong" ? "我是小书童。读过的书、以前的日记和摘抄都可以问我。<br>也能帮你记待办、记碎碎念、找书存书。" :
      Object.hasOwn(BUDDY_CLI, who) ? e(name) + " · 独立对话<br>只聊天，最多参考这里最近 6 轮。" : "想跟" + e(name) + "说什么，直接说。"}</p>`;
  for (const row of list) {
    if (row.role === "mark") { html += '<p class="buddy-chat-mark"><span>以下是新对话</span></p>'; last = ""; continue; }
    const mark = buddyChatTimeMark(last, row.at, now);
    if (mark) html += `<p class="buddy-chat-when">${e(mark)}</p>`;
    if (buddyAgent(who) && !buddyFront(view.agents) && row.role === "me" && buddyChatSelection(row.model, row.effort))
      html += `<p class="buddy-chat-engine">${e(BUDDY_CLI[row.model])} · ${BUDDY_EFFORT[row.effort]}强度</p>`;
    last = row.at;
    if (row.role === "buddy") html += buddyChatTheirs(row, who, gate);
    else html += buddyChatMine(row, who, raw, now);
  }
  const typing = buddyChatTypingState(raw, now), live = buddyFlow?.text && typing?.targetId === buddyFlow.id ? buddyFlow.text : "";
  // 写到一半的字先显示出来。读屏软件等写完再念，免得一截一截地念。
  if (live) html += '<div class="buddy-chat-msg buddy is-live" aria-live="off">' +
    `<div class="buddy-chat-bubble"><div class="buddy-chat-txt">${e(live)}</div></div></div>`;
  if (typing) {
    const busy = typing.targetId && view.acting.has(typing.targetId);
    const tail = typing.canStop ? `<button type="button" class="buddy-chat-stop-quiet" data-action="buddy-chat-stop" data-id="${e(typing.targetId)}"` +
      `${busy ? " disabled" : ""}>停下</button>` :
      typing.stopping ? '<span class="buddy-chat-stop-quiet is-muted">正在停下…</span>' :
      typing.canCancel ? `<button type="button" class="buddy-chat-stop-quiet" data-action="buddy-chat-cancel" data-id="${e(typing.targetId)}"` +
      `${busy ? " disabled" : ""}>撤回</button>` : "";
    html += `<div class="buddy-chat-typing-wrap" data-kind="${e(typing.kind)}"><p class="buddy-chat-typing" role="status"><span>${e(typing.label)}</span>` +
      `<span class="buddy-chat-dots" aria-hidden="true"><i></i><i></i><i></i></span></p>${tail}</div>`;
  }
  return html;
}
// 固定助手只认同一次授权快照。当前会话也能立即显示刚收到的发送回执。
export function currentBuddyAgent(person) {
  const view = buddyChatView, who = "agent-" + person;
  if (!buddyChatReady() || !buddyAgent(view.who) || !buddyAgent(who)) return null;
  const selected = view.who === who, enabled = buddyOptions(who).length > 0;
  if (!selected && !enabled && !view.choices[who]) return null;
  const base = {key: person, name: buddyChatName(who), busy: false};
  const reading = view.can[view.who] === "checking";
  if (view.unreachable || view.error || reading) return {...base, state: "nosignal", label: reading ? "读取中" : "无信号"};
  if (!enabled || (selected && view.desk?.on?.[who] !== "all")) return {...base, state: "off", label: "未连接"};
  const pending = selected && view.chats[who].messages.find(row => row.role === "me" && ["taken", "queued"].includes(row.state));
  const activity = pending?.state || view.agentActivity?.[who] || (selected ? "idle" : "");
  if (activity === "home") return {...base, busy: true, state: "busy", label: "在办"};
  if (activity === "taken" || activity === "queued") return {...base, busy: true, state: "busy", label: activity === "taken" ? "回复中" : "排队中"};
  if (activity === "idle") return {...base, state: "idle", label: buddyFront(view.agents) ? "在线" : "休息中"};
  return {...base, state: "nosignal", label: "未读取"};
}
function buddyTabStatus(person, who) {
  const view = buddyChatView;
  if (buddyAgent(who)) {
    const current = currentBuddyAgent(person);
    if (current) return current;
    // Orca 或模型直连的回包没有固定助手的工作进度，不能猜成「休息中」。
    if (view.unreachable || view.error) return {state: "off", label: "无信号"};
    if (buddyChatReady() && buddyOptions(who).length) return {state: "available", label: buddyFront(view.agents) ? "在线" : "可切换"};
    return {state: "off", label: "未读取"};
  }
  if (buddyChatReady() && view.home[person] && !view.unreachable && !view.error) {
    if (buddyHomeBusy(person)) return {state: "busy", label: "在办"};
    return {state: view.home[person].busy === false ? "idle" : "available", label: "主聊天"};
  }
  const signal = view.people?.[person];
  if (signal?.state === "idle" && buddyChatReady() && !buddyDirect(view.who) && !view.unreachable && !view.can[who] &&
      view.chats[who].messages.some(row => row.role === "me" && row.state === "taken" && !String(row.stage || "").startsWith("hold-")))
    return {state: "busy", label: "回复中"};
  return signal || {state: "off", label: "读取中"};
}
function buddyChatTabs() {
  const view = buddyChatView;
  return BUDDY_FACES.map(person => {
    const who = buddyMain(person);
    // 能力恢复时，原对话仍然选中本人，点切换才会打开另一个对话。
    const on = person === buddyPerson(view.who);
    const unread = who !== view.who && view.device === "allowed" && (buddyChatUnread(view.chats[who].messages, view.seen[who]) ||
      buddyAgent(who) && view.news[who] > view.seen[who]);
    const {state, label} = buddyTabStatus(person, on ? view.who : who);
    const title = buddyChatName(who) + " · " + label + (view.home[person] && !buddyAgent(who) ? " · 打开 Orca 主聊天" :
      on && who !== view.who ? " · 打开模型对话" : "");
    return `<button type="button" role="tab" id="buddy-chat-tab-${person}" class="buddy-chat-tab" aria-selected="${on}" aria-controls="buddy-chat-log" ` +
      `title="${e(title)}" data-action="buddy-chat-who" data-who="${who}" data-state="${state}"><span class="buddy-chat-ava">` +
      `<img src="${BUDDY_CHAT_AVATAR[person]}" alt="" width="26" height="26" decoding="async"><i aria-hidden="true"></i></span>` +
      `<span class="buddy-chat-name">${e(buddyChatName(who))}<small>${e(state === "fault" ? "故障" : label)}</small></span>` +
      `${unread ? '<i class="buddy-chat-dot" role="img" aria-label="有新回信"></i>' : ""}</button>`;
  }).join("");
}
function buddyModelRetry(label) {
  return `<button type="button" class="buddy-legacy-label buddy-model-retry" data-action="buddy-chat-reload" ` +
    `title="重新读取可用模型" aria-label="${label}，重新读取可用模型">${label}${icon("refresh", 14)}</button>`;
}
const buddyHomePair = (a, b) => a.model === b.model && a.effort === b.effort;
const buddyHomeLabel = info => [info.model || "模型未报告", BUDDY_HOME_EFFORT[info.effort]].filter(Boolean).join(" · ");
function buddyHomeBusy(who) {
  const view = buddyChatView, info = view.home[who];
  return info?.busy || info?.recent?.busy || view.chats[who].messages
    .some(row => row.role === "me" && ["queued", "taken"].includes(row.state));
}
function buddyHomeDescription(who, info) {
  const setting = [info.provider, buddyHomeLabel(info)].filter(Boolean).join(" · ");
  const hint = !info.options.length ? "请到 Orca 打开" + buddyChatName(who) + "的主聊天，调整模型和推理强度。" :
    buddyHomeChange ? "正在核对设置。" : buddyHomeBusy(who) ? "正在办事，办完后可调整。" :
    info.busy === null ? "暂时无法确认是否空闲。" : "可在上面调整模型和强度。";
  return buddyChatName(who) + "的 Orca 主聊天 · " + setting + "。" + hint;
}
function buddyHomeSelect(who, info) {
  const title = e(buddyHomeDescription(who, info));
  const effort = BUDDY_HOME_EFFORT[info.effort];
  const label = `<span>${e(info.model || "模型未报告")}</span>${effort ? `<small>· ${effort}</small>` : ""}`;
  if (!info.options.length) return `<details class="buddy-home-info"><summary class="buddy-model-pick" data-active="true" ` +
    `aria-label="${title}" title="${title}">${label}</summary><div class="buddy-home-card">` +
    `<strong>${buddyChatName(who)} · Orca 主聊天</strong><p>${e([info.provider, info.model || "模型未报告"].filter(Boolean).join(" · "))}` +
    `<br>推理强度 · ${effort || "未报告"}</p>请到 Orca 打开${buddyChatName(who)}的主聊天调整。</div></details>`;
  const current = info.options.findIndex(pair => buddyHomePair(pair, info));
  const locked = buddyHomeLocked(who);
  const options = info.options.map((pair, i) =>
    `<option value="${i}"${current === i ? " selected" : ""}>${e(buddyHomeLabel(pair))}</option>`).join("");
  return `<label class="buddy-model-pick" data-active="true" title="${title}">${label}` +
    `<select id="buddy-home-select" data-who="${who}" aria-label="${title}"${locked ? " disabled" : ""}>` +
    `${current < 0 ? `<option selected disabled value="">${e(buddyHomeLabel(info))}</option>` : ""}${options}</select></label>`;
}
function buddyModelSelect() {
  const view = buddyChatView, who = view.who;
  if (!buddyChatReady()) return "";
  if (!buddyFrontHere() && who === "agent-shutong") return "";
  if (view.home[who]) return buddyHomeSelect(who, view.home[who]);
  if (!buddyAgent(who)) {
    if (!BUDDY_CLI[who] && buddyMain(who) !== who) {
      return `<button type="button" class="buddy-model-pick" data-action="buddy-chat-who" data-who="${buddyMain(who)}" ` +
        `title="保留 Orca 原对话和草稿，打开${buddyChatName(who)}的模型对话">Orca · 切到模型对话</button>`;
    }
    if (!BUDDY_CLI[who]) return buddyModelRetry("Orca · 暂无可切换模型");
    return `<span class="buddy-legacy-label" id="buddy-chat-tab-${who}-old">${e(BUDDY_CLI[who])}</span>`;
  }
  const options = buddyOptions(who), selected = view.choices[who];
  if (!options.length || view.unreachable) return buddyModelRetry("模型未连接");
  const key = buddyChoiceKey(selected), valid = options.some(pair => buddyChoiceKey(pair) === key);
  const label = valid ? BUDDY_CLI[selected.model].split(" · ").at(-1).replace(/GPT-[\d.]+ |Gemini /g, "") + " · " + BUDDY_EFFORT[selected.effort] : "重新选择";
  const choices = options.map(pair => {
    const value = buddyChoiceKey(pair);
    return `<option value="${value}"${key === value ? " selected" : ""}>${e(BUDDY_CLI[pair.model])} · ${BUDDY_EFFORT[pair.effort]}强度</option>`;
  }).join("");
  return `<label class="buddy-model-pick" data-active="true" title="切换${buddyChatName(who)}的模型和强度，下一条生效">` +
    `<span>${buddyFrontHere() ? "快聊模型 · " : view.home[buddyPerson(who)] ? "固定 · " : ""}${e(label)}</span>` +
    `<select id="buddy-model-select" aria-label="${buddyChatName(who)}下一条消息的模型和强度">` +
    `${valid ? "" : '<option selected disabled value="">重新选择</option>'}${choices}</select></label>`;
}
// 六个直连模型和原来的记录都从这里进。各自的草稿、记录都还在，不影响三位的聊天。
function buddyHistorySelect() {
  const view = buddyChatView, front = buddyFront(view.agents);
  // 不走前台的旧「固定助手」记录：前台在线时三位的头像就是它们，不另列。
  const agents = front ? [] : Object.keys(BUDDY_AGENTS).filter(key => BUDDY_CHAT_WHO.includes(buddyPerson(key)) &&
    (view.home[buddyPerson(key)] || view.choices[key] || view.drafts[key] || view.outbox[key].length || buddyOptions(key).length));
  const option = (key, name) => `<option value="${key}">${e(name)}</option>`;
  return `<label class="buddy-chat-popover-item buddy-history">模型直连和原来的记录` +
    `<select id="buddy-history-select" aria-label="模型直连和原来的记录">` +
    `<option disabled selected value="">选择对话</option>` +
    `<optgroup label="模型直连">${Object.entries(BUDDY_CLI).map(([key, name]) => option(key, name)).join("")}</optgroup>` +
    `<optgroup label="Orca 主聊天">${BUDDY_CHAT_WHO.map(key => option(key, buddyChatName(key) + " · Orca 主聊天")).join("")}` +
    `${agents.map(key => option(key, buddyChatName(key) + " · 固定助手记录")).join("")}</optgroup></select></label>`;
}
const buddyTabId = who => "buddy-chat-tab-" + (Object.hasOwn(BUDDY_CLI, who) ? who + "-old" : buddyPerson(who));
function buddyChatBannerHtml() {
  const view = buddyChatView, who = view.who;
  const info = buddyChatBanner({device: view.device, loaded: view.loaded, can: view.can[who], mode: view.desk?.on?.[who],
    name: buddyChatName(who), unreachable: view.unreachable, error: view.error, list: buddyChatAll(who),
    main: buddyAgent(who) && view.mains?.[buddyPerson(who)]?.can === ""});
  const home = buddyPerson(who), go = info?.why === "off" && buddyAgent(who) && view.mains?.[home]?.can === "" ?
    ` <button type="button" class="buddy-chat-act" data-action="buddy-chat-who" data-who="${home}">改和主聊天说</button>` : "";
  return buddyChatWhere() + (info ? `<p class="buddy-chat-banner" role="status" data-tone="${e(info.tone)}" ` +
    `data-why="${e(info.why)}">${e(info.text)}${go}</p>` : "");
}
/** 从「⋯」进了直连或主聊天时，写明现在在和谁说，并能一下回到三位。 */
function buddyChatWhere() {
  const view = buddyChatView, who = view.who, direct = Object.hasOwn(BUDDY_CLI, who);
  if (!buddyChatReady() || !(direct || buddyFront(view.agents) && BUDDY_CHAT_WHO.includes(who))) return "";
  const back = direct ? BUDDY_FACES.includes(buddyPerson(view.previous)) ? buddyMain(buddyPerson(view.previous)) : buddyMain("aya") : "agent-" + who;
  return `<p class="buddy-chat-banner buddy-chat-where" data-tone="info">` +
    `<span>${e(direct ? "模型直连 · " + BUDDY_CLI[who] : buddyChatName(who) + "的 Orca 主聊天")}</span>` +
    `<button type="button" class="buddy-chat-act" data-action="buddy-chat-who" data-who="${back}">回到${e(buddyChatName(back))}</button></p>`;
}
function buddyLastQuestion() {
  const view = buddyChatView, previous = view.previous;
  if (!buddyChatReady() || !previous || previous === view.who) return null;
  return view.chats[previous].messages.findLast(row => row.role === "me" && row.kind === "say" && row.state !== "cancelled");
}
export function buddyCompareQuestion() {
  const row = buddyLastQuestion(), view = buddyChatView;
  buddyChatCloseMenu();
  if (!row || buddyChatVoice) return;
  buddyChatKeepDraft();
  if (view.drafts[view.who]) { toast("先处理当前草稿，再放入上个问题。"); return; }
  view.drafts[view.who] = row.text;
  view.transient[view.who] = true;
  view.heard[view.who] = true;
  buddyChatRemember(); buddyChatPaint({draft: true});
  buddyChatRoot()?.querySelector(".buddy-chat-text")?.focus?.({preventScroll: true});
}
// Uses only the explicitly selected person: the avatar's chat when the front is online,
// otherwise that person's main chat. Never post, queue, approve a device, replace a draft
// or fall back to another person or a CLI conversation.
export async function draftBuddyExcerpt(who,text,stillHere){
  const view=buddyChatView;
  if(!BUDDY_CHAT_WHO.includes(who)||!text?.trim()||text.length>BUDDY_CHAT_TEXT_MAX)throw Error("请核对所选原话。");
  const owner=buddyChatOwner(),session=buddyRuntime.sessionEpoch,grant=buddyChatReady()?view.grant:null;
  let selection=view.selection;
  const same=()=>owner&&owner===buddyChatOwner()&&session===buddyRuntime.sessionEpoch&&selection===view.selection&&
    buddyChatSite.page==="buddy"&&stillHere()&&!buddyChatVoice;
  // Navigation can swap the shell at the next view transition. Await that render,
  // then join its own read rather than starting a second request.
  for(let i=0;i<80&&same()&&!(buddyChatHere()&&(view.reading||buddyChatReady()));i++)
    await new Promise(done=>setTimeout(done,40));
  if(same()&&view.reading)await view.reading;
  if(!same()||!buddyChatHere()||!buddyChatReady()||grant&&grant!==view.grant)throw Error("这台设备暂时无法使用聊天，未放入草稿。");
  who=buddyMain(who);
  const bound=buddyChatBound(who);
  buddyChatKeepDraft();
  if(view.drafts[who])throw Error("这位助手还有未发的草稿，请先处理，原稿已保留。");
  buddyChatChoose(who);
  selection=view.selection;
  if(view.reading)await view.reading;
  if(!same()||!bound()||!buddyChatHere()||!buddyChatReady()||view.who!==who)throw Error("对话有变化，未放入草稿。");
  const gate=buddyChatGateNow(who);
  if(gate.blocked)throw Error("暂时联系不上这位助手，未放入草稿。");
  const field=buddyChatRoot()?.querySelector(".buddy-chat-text");
  if(!field||field.value||view.drafts[who])throw Error("草稿有变化，原稿已保留。");
  view.drafts[who]=text;
  view.transient[who]=true;
  view.heard[who]=true;
  buddyChatRemember();
  buddyChatPaint({draft:true});
  field.focus({preventScroll:true});
}
function buddyChatMenuHtml() {
  const view = buddyChatView, who = view.who, usable = buddyChatReady();
  const pending = view.pendingTasks > 0 ? `<small class="buddy-chat-menu-badge">${view.pendingTasks} 件待确认</small>` :
    '<span class="buddy-chat-menu-arrow" aria-hidden="true">›</span>';
  const count = usable && view.devices.length ? `${view.devices.length} 台 ›` : "›";
  const compare = buddyLastQuestion() ?
    '<button type="button" class="buddy-chat-popover-item" role="menuitem" data-action="buddy-chat-compare">上个问题放入草稿</button>' : "";
  const home = usable && view.home[who];
  const canNew = usable && !home && buddyChatCanReset(view.desk, who, view.chats[who].epoch);
  const newItem = canNew ? `<button type="button" class="buddy-chat-popover-item" role="menuitem" id="buddy-chat-new" ` +
    `data-action="buddy-chat-new"${Boolean(buddyChatVoice) || view.acting.has("new") || !view.loaded ? " disabled" : ""}>` +
    `<span>开新对话</span><span class="buddy-chat-menu-arrow" aria-hidden="true">›</span></button>` : "";
  const scope = usable && view.loaded ? buddyChatScope(who, view.desk?.on?.[who], buddyFrontHere() || who === "agent-shutong") :
    "开通后可直接和阿雅、二哈、小书童聊天和交办。发布、删除、付款、对外发送、改权限仍先在聊天里问你。";
  const note = !buddyAgent(who) && view.people?.note ? `<p class="buddy-chat-popover-meta">${e(view.people.note)}</p>` : "";
  const separate = home ? buddyHomeDescription(who, home) :
    usable && !buddyDirect(who) ? "Orca 原对话不能在这里换模型。" : "";
  return `<button type="button" class="buddy-chat-popover-item" role="menuitem" data-action="buddy-chat-tasks"><span>碎碎念交办记录</span>${pending}</button>` +
    `<button type="button" class="buddy-chat-popover-item" role="menuitem" data-action="buddy-security" data-tab="security">` +
    `<span>聊天设备管理</span><span class="buddy-chat-menu-sub">${e(count)}</span></button>${compare}${newItem}${usable ? buddyHistorySelect() : ""}` +
    `<div class="buddy-chat-popover-sep" role="separator"></div><p class="buddy-chat-popover-meta">${e(scope + separate)}</p>${note}`;
}
// 计时器由工作台每秒更新，独立于设备和聊天的局部刷新。手机原顶栏里的入口也放在这里。
function buddyChatTools() {
  return `<div class="buddy-chat-tools">${focusChip()}${readingEntry()}
<button type="button" data-action="site-search" aria-haspopup="dialog">${icon("search")}搜索</button>
<a data-nav="settings" href="?page=settings&amp;tab=todo">${icon("settings")}设置</a>
<a data-nav="review" href="?page=review">${icon("chart")}内容复盘</a>
<a data-nav="ai-reports" href="?page=ai-reports">${icon("calendar")}AI 日报</a></div>
<div class="buddy-chat-sync"><small class="sync-status"></small></div>`;
}
function buddyChatFoot() {
  const view = buddyChatView, who = view.who;
  if (view.device !== "allowed" || !view.loaded) return "";
  return view.heard[who] ? '<p class="buddy-chat-heard" role="status">这份草稿还没有发出。请核对文字，再点发送。</p>' : "";
}
function buddyChatVoiceBar() {
  const voice = buddyChatVoice;
  if (!voice) return "";
  const name = e(buddyChatName(voice.who));
  const button = (action, label, kind = "") => `<button type="button" class="btn small ${kind}" data-action="${action}">${label}</button>`;
  if (voice.phase === "asking") return `<span class="buddy-chat-rec-text">正在打开话筒…</span>${button("buddy-chat-voice-cancel", "取消")}`;
  if (voice.phase === "recording") return `<i class="buddy-chat-rec-dot" aria-hidden="true"></i><span class="buddy-chat-rec-text">说给${name}听 ` +
    `<b id="buddy-chat-rec-time">00:00</b> / 00:55</span>${button("buddy-chat-voice-done", "说完了，转成字", "primary")}${button("buddy-chat-voice-cancel", "取消")}`;
  if (voice.phase === "transcribing") return `<span class="buddy-chat-rec-text hdy-wait">正在转成文字…转好只放进输入框，不会自己发。</span>${
    button("buddy-chat-voice-cancel", "取消")}`;
  return `<span class="buddy-chat-rec-text" role="alert">${e(voice.problem || "没转成文字。")}</span>${
    button("buddy-chat-voice-cancel", "知道了")}`;
}
const buddyChatMicIcon = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg>';
/** 整块极简聊天。顶栏头像切换 + 右上角「⋯」，中间纯气泡流，底部输入框 + 麦克风 + 发送。 */
export function renderBuddyChat({enter = false} = {}) {
  buddyChatRecall();
  if (enter) buddyChatEnter();
  const view = buddyChatView, who = view.who, usable = buddyChatReady();
  const dot = view.pendingTasks > 0 ? '<span class="buddy-chat-more-dot" aria-hidden="true"></span>' : "";
  return `<section class="buddy-chat" id="buddy-chat" data-who="${who}" aria-label="和阿雅、二哈、小书童聊天">
<div class="buddy-chat-head">
<button class="icon-button site-back" type="button" aria-label="返回" title="返回">${icon("arrow", 20)}</button>
<div class="buddy-chat-tabs" id="buddy-chat-tabs" role="tablist" aria-label="和谁聊">${buddyChatTabs()}</div>
<button type="button" class="buddy-chat-more-btn" id="buddy-chat-more" data-action="buddy-chat-menu" aria-label="更多" aria-haspopup="menu" ` +
    `aria-expanded="${view.menuOpen}" aria-controls="buddy-chat-menu">⋯${dot}</button>
<div class="buddy-chat-popover" id="buddy-chat-menu" role="menu" aria-label="聊天选项"${view.menuOpen ? "" : " hidden"}>
${buddyChatTools()}<div id="buddy-model">${buddyFrontHere() ? "" : buddyModelSelect()}</div>
<div id="buddy-chat-options">${buddyChatMenuHtml()}</div></div></div>
<div id="buddy-front-model">${buddyFrontHere() ? buddyModelSelect() : ""}</div>
<div class="buddy-chat-banner-wrap" id="buddy-chat-banner">${buddyChatBannerHtml()}</div>
<div class="buddy-chat-log" id="buddy-chat-log" role="log" aria-live="polite" aria-relevant="additions" aria-labelledby="${buddyTabId(who)}" tabindex="0">${
    buddyChatLog()}</div>
<form id="buddy-chat-form" class="buddy-chat-compose" data-who="${who}" novalidate${usable ? "" : " hidden"}>
<div class="buddy-chat-foot" id="buddy-chat-foot">${buddyChatFoot()}</div>
<div class="buddy-chat-voice" id="buddy-chat-voice"${buddyChatVoice ? "" : " hidden"}>${buddyChatVoiceBar()}</div>
<div class="buddy-chat-row"><textarea class="buddy-chat-text" name="text" rows="1" maxlength="${BUDDY_CHAT_TEXT_MAX}"${usable ? "" : " readonly"} ` +
    `autocomplete="off" aria-label="跟${e(buddyChatName(who))}说的话" placeholder="跟${e(buddyChatName(who))}说…">${e(usable ? view.drafts[who] : "")}</textarea>
<button type="button" class="buddy-chat-mic" data-action="buddy-chat-mic"${usable ? "" : " disabled"}
 aria-label="语音输入：先转成字，核对后再发" title="语音输入：先转成字，核对后再发">${buddyChatMicIcon}</button>
<button type="submit" class="buddy-chat-send"${usable ? "" : " disabled"}>发送</button></div>
<p class="form-message" id="buddy-chat-problem" role="alert">${e(buddyChatProblem(who))}</p></form></section>`;
}
function buddyChatSet(root, id, html) {
  const node = root.querySelector("#" + id);
  if (!node || node.buddyChatHtml === html) return false;
  // 头像用原来那张接着放：新建的图片要重新解码，会空白一下。
  const faces = new Map(Array.from(node.querySelectorAll?.(".buddy-chat-ava img") || [], img => [img.getAttribute("src"), img]));
  node.innerHTML = html; node.buddyChatHtml = html;
  if (faces.size) for (const img of node.querySelectorAll(".buddy-chat-ava img")) {
    const had = faces.get(img.getAttribute("src"));
    if (had) img.replaceWith(had);
  }
  return true;
}
function buddyChatPaintTop(root) {
  const view = buddyChatView;
  buddyChatSet(root, "buddy-chat-tabs", buddyChatTabs());
  buddyChatSet(root, "buddy-model", buddyFrontHere() ? "" : buddyModelSelect());
  buddyChatSet(root, "buddy-front-model", buddyFrontHere() ? buddyModelSelect() : "");
  const more = root.querySelector("#buddy-chat-more");
  if (more) {
    more.setAttribute?.("aria-expanded", String(view.menuOpen));
    const dot = view.pendingTasks > 0 ? '<span class="buddy-chat-more-dot" aria-hidden="true"></span>' : "";
    const html = "⋯" + dot;
    if (more.buddyChatHtml !== html) { more.innerHTML = html; more.buddyChatHtml = html; }
  }
  const menu = root.querySelector("#buddy-chat-menu");
  if (menu) { menu.hidden = !view.menuOpen; buddyChatSet(root, "buddy-chat-options", buddyChatMenuHtml()); }
}
export function syncBuddyChatOverview({people, pendingCount} = {}) {
  buddyChatView.people = people || null;
  buddyChatView.pendingTasks = Number(pendingCount) || 0;
  const root = buddyChatRoot();
  if (root) buddyChatPaintTop(root);
}
/** 只换变了的那一块：正在打的字、光标、滚动的位置都不动。bottom：把聊天滚到最下面（自己刚发了一句、刚换了人）。 */
function buddyChatPaint({bottom = false, draft = false} = {}) {
  const root = buddyChatRoot(), view = buddyChatView, who = view.who;
  if (!root) return;
  if (view.device === "allowed" && (view.owner !== buddyChatOwner() || view.session !== buddyRuntime.sessionEpoch)) {
    buddyChatRecall();
    return;
  }
  const log = root.querySelector("#buddy-chat-log"), form = root.querySelector("#buddy-chat-form"), field = form?.querySelector(".buddy-chat-text");
  const usable = buddyChatReady(), gate = buddyChatGateNow(who), voice = buddyChatVoice;
  const stuck = log ? log.scrollHeight - log.scrollTop - log.clientHeight < 80 : true, below = log ? log.scrollHeight - log.scrollTop : 0;
  if (usable && view.loaded && !document.hidden) {
    const lastSeen = [view.chats[who].messages.filter(row => row.role === "buddy").at(-1)?.at, buddyAgent(who) && view.news[who]].filter(Boolean).sort().at(-1);
    if (lastSeen && lastSeen > view.seen[who]) { view.seen[who] = lastSeen; buddyChatRemember(); }
  }
  root.dataset.who = who;
  buddyChatPaintTop(root);
  const bannerChanged = buddyChatSet(root, "buddy-chat-banner", buddyChatBannerHtml());
  buddyChatKeepBottom(log);
  if ((buddyChatSet(root, "buddy-chat-log", buddyChatLog()) || bannerChanged) && log)
    log.scrollTop = bottom || stuck ? log.scrollHeight : Math.max(0, log.scrollHeight - below);
  else if (bottom && log) log.scrollTop = log.scrollHeight;
  if (who === "agent-shutong") watchBuddyCitations(log, buddyChatRich);
  log?.setAttribute("aria-labelledby", buddyTabId(who));
  buddyChatSet(root, "buddy-chat-foot", buddyChatFoot());
  const bar = root.querySelector("#buddy-chat-voice");
  let turned = false;
  if (bar) { bar.hidden = !voice; turned = buddyChatSet(root, "buddy-chat-voice", buddyChatVoiceBar()) && Boolean(voice); }
  if (!form || !field) return;
  const restored = form.hidden && usable, value = !usable && view.transient[who] ? "" : view.drafts[who];
  const changed = (restored || draft || !usable && view.transient[who]) && field.value !== value;
  form.hidden = !usable; form.dataset.who = who;
  if (changed) field.value = value;
  if (changed || restored) buddyChatGrow(field);
  // 重新进入时，HTML 里的草稿默认只有一行、光标停在最前。此时直接录音也应接在草稿后面。
  if (restored && field.value) {
    field.setSelectionRange?.(field.value.length, field.value.length);
    field.scrollTop = field.scrollHeight;
  }
  field.placeholder = "跟" + buddyChatName(who) + "说…"; field.setAttribute("aria-label", "跟" + buddyChatName(who) + "说的话");
  field.readOnly = !usable || Boolean(voice);
  const send = form.querySelector(".buddy-chat-send"), mic = form.querySelector(".buddy-chat-mic");
  if (send) send.disabled = gate.blocked || Boolean(voice) || !view.loaded;
  if (mic) { mic.disabled = !usable || Boolean(voice); mic.classList.toggle("is-on", voice?.phase === "recording"); }
  const problem = form.querySelector("#buddy-chat-problem");
  if (problem && problem.textContent !== buddyChatProblem(who)) problem.textContent = buddyChatProblem(who);
  if (turned) buddyChatVoiceShow();
}
// 只在语音换了一步、手机横过来时滚一次，录着音自己往上翻聊天时不拽回来。先照顾整个输入区，放不下时保语音这一条。
function buddyChatVoiceShow() {
  const root = buddyChatRoot();
  if (!root || !buddyChatVoice) return;
  for (const part of ["#buddy-chat-form", "#buddy-chat-voice"]) root.querySelector(part)?.scrollIntoView?.({block: "nearest"});
}
function buddyChatGrow(field) {
  field.style.height = "auto";
  field.style.height = Math.min(160, Math.max(36, field.scrollHeight)) + "px";
}
function buddyChatKeepDraft() {
  const field = buddyChatRoot()?.querySelector(".buddy-chat-text");
  if (field && buddyChatReady()) buddyChatView.drafts[buddyChatView.who] = field.value;
}

// 主聊天读取不占用网站轮询。每次切走都中止旧请求，即使再切回同一人也不能借用旧响应。
let buddyHomeReading = null, buddyHomeChange = null, buddyChatObserver = null;
function buddyHomeStop() {
  buddyHomeReading?.controller.abort();
  buddyHomeReading = null;
  clearTimeout(buddyHomeChange?.timer);
  buddyHomeChange?.controller.abort();
  buddyHomeChange = null;
}
function buddyHomeHere(who) {
  return buddyChatHere() && !document.hidden && Boolean(buddyChatView.owner) && buddyChatReady() && buddyChatView.who === who;
}
function buddyHomeLocked(who) {
  const view = buddyChatView;
  return !buddyHomeHere(who) || Boolean(view.error || buddyHomeChange || buddyChatVoice) ||
    buddyChatGateNow(who).blocked || view.home[who]?.busy !== false || buddyHomeBusy(who) ||
    view.outbox[who].some(row => ["sending", "unsent"].includes(row.state));
}
function buddyHomeExpired(who, info, error) {
  if (!["HOME_CHANGED", "HOME_EXPIRED"].includes(error?.code)) return false;
  const current = buddyChatView.home[who];
  if (current?.version === info.version && current.revision === info.revision) {
    buddyHomeReading?.controller.abort();
    buddyHomeReading = null;
    current.recent = null;
    buddyChatView.tag = "";
    buddyChatPaint();
  }
  return true;
}
async function buddyHomeSync() {
  const view = buddyChatView, who = view.who, info = view.home[who];
  if (!buddyHomeHere(who) || view.seq !== view.applied || view.error) return;
  if (buddyHomeChange && (!info || info.epoch !== buddyHomeChange.epoch)) buddyHomeFinish(false);
  else if (buddyHomeChange?.submitted && buddyHomePair(info, buddyHomeChange)) buddyHomeFinish(true);
  const {version, revision, epoch} = info || {};
  if (buddyHomeReading) {
    if (info?.history && buddyHomeReading.version === version && buddyHomeReading.revision === revision &&
        buddyHomeReading.epoch === epoch) return;
    buddyHomeReading.controller.abort();
    buddyHomeReading = null;
  }
  if (!info?.history) return;
  const controller = new AbortController(), bound = buddyChatBound(who);
  const job = buddyHomeReading = {controller, version, revision, epoch};
  const current = () => job === buddyHomeReading && bound() && buddyHomeHere(who) &&
    view.home[who]?.version === version && view.home[who].revision === revision && view.home[who].history;
  try {
    const result = await readBuddyHome({who, grant: view.grant, version, revision, signal: controller.signal, refresh: !info.recent});
    if (!current() || !result || result.version !== version || result.revision !== revision || !Array.isArray(result.messages)) return;
    view.home[who].recent = result;
    buddyChatPaint();
  } catch (error) {
    if (!current()) return;
    if (buddyChatDenied(error)) buddyChatClose("unknown");
    else if (!buddyHomeExpired(who, info, error) && !isRequestAbort(error))
      toast("暂时没读到主聊天的最新记录。", true, true, controller.signal);
  } finally {
    if (job === buddyHomeReading) buddyHomeReading = null;
  }
}
function buddyHomeFinish(confirmed) {
  const job = buddyHomeChange;
  clearTimeout(job.timer);
  job.controller.abort();
  buddyHomeChange = null;
  buddyChatPaint();
  toast(confirmed ? "已核实主聊天的新设置。" : "未能确认设置是否生效，请到 Orca 主聊天核对。", !confirmed);
}
async function buddyHomePick(select) {
  const view = buddyChatView, who = view.who, info = view.home[who];
  if (!info || who !== select.dataset.who) return;
  const pair = info.options.find((_, i) => String(i) === select.value);
  // 原生选择框先恢复到已确认值。只有 /buddy/chat 回读过的设置才显示为当前值。
  const index = info.options.findIndex(option => buddyHomePair(option, info));
  select.value = index < 0 ? "" : String(index);
  if (!pair || buddyHomePair(pair, info) || buddyHomeLocked(who)) return;
  const controller = new AbortController(), bound = buddyChatBound(who);
  const job = buddyHomeChange = {who, ...pair, epoch: info.epoch, controller, submitted: false};
  const current = () => job === buddyHomeChange && bound() && buddyHomeHere(who);
  job.timer = setTimeout(() => { if (current()) buddyHomeFinish(false); }, 20000);
  buddyChatPaint();
  try {
    await changeBuddyHome({who, grant: view.grant, version: info.version, ...pair, signal: controller.signal});
    if (!current()) return;
    job.submitted = true;
    view.tag = "";
    await loadBuddyChat();
  } catch (error) {
    if (!current()) return;
    if (buddyChatDenied(error)) buddyChatClose("unknown");
    else {
      buddyHomeExpired(who, info, error);
      buddyHomeFinish(false);
    }
  }
}

// ---- 读 ----
async function buddyChatDevice() {
  const view = buddyChatView, current = buddyChatBound();
  try {
    const data = await buddyChatRequest(BUDDY_CHAT_DEVICES);
    if (!current()) return "unknown";
    const device = ["allowed", "waiting", "none"].includes(data?.state) ? data.state : "unknown";
    if (buddyChatReady()) {
      if (device !== "allowed" || data.grant !== view.grant) buddyChatClose(device === "allowed" ? "unknown" : device);
      else { view.devices = Array.isArray(data.devices) ? data.devices : []; buddyChatPaint(); }
    }
    return device;
  } catch (error) {
    if (current() && buddyChatReady() && buddyChatDenied(error)) buddyChatClose("unknown");
    return "unknown";
  }
}
// 先同步关掉旧视图，再决定是否发起一次独立复核。复核失败、挂起或只读到设备列表时都不能重新开放。
function buddyChatClose(device = "checking") {
  if (buddyChatReady()) { buddyChatKeepDraft(); buddyChatRemember(); }
  buddyChatForget();
  if (device !== "idle") buddyChatClearTransient();
  Object.assign(buddyChatView, {device, unreachable: false, error: device === "unknown" ? BUDDY_CHAT_UNVERIFIED : ""});
  buddyChatPaint();
  if (device === "checking") void loadBuddyChat().catch(() => {});
}
// 每次重新进页面，组装第一帧之前就清掉旧记录和在途请求。两位各自的草稿和未确认的发送编号留在本机。
function buddyChatEnter() {
  buddyChatLastUse = buddyChatClock();
  if (buddyChatReady()) { buddyChatKeepDraft(); buddyChatRemember(); }
  buddyChatForget();
  Object.assign(buddyChatView, {reading: null, error: "", unreachable: false, again: false, tries: 0});
}
/** 这台设备不能看了（没开通、撤销了、退出了）：页面上已经读到的聊天记录马上清掉。自己没发出去的草稿是本机的，留着。 */
function buddyChatForget() {
  buddyFlowEnd();
  buddyChatViewDue = 0;
  buddyHomeStop();
  clearBuddyHome();
  clearTimeout(buddyChatTimer); buddyChatTimer = 0;
  clearTimeout(buddyChatAccessTimer); buddyChatAccessTimer = 0;
  buddyChatAccess.abort();
  buddyChatAccess = new AbortController();
  Object.assign(buddyChatView, {device: "checking", loaded: false, grant: null, checkingGrant: null, tag: "", desk: null, agents: {},
    agentActivity: {}, home: {}, mains: null, news: {}, paused: false,
    acting: new Set(), menuOpen: false, inspected: null, previous: null,
    can: buddyFields(() => "silent"), chats: buddyChatBlank(), older: buddyFields(() => []), olderMore: buddyFields(() => null), devices: []});
  buddyChatVoiceEnd("");
  buddyChatPaint();
}
/** 首开时该看哪一屏。已选、在办、未发的会话始终留在原处。 */
function buddyChatDefault(view) {
  const who = view.who, person = buddyPerson(who);
  if (!BUDDY_CHAT_WHO.includes(person) || view.drafts[who] || view.outbox[who].length) return who;
  // 前台上线以后，原来停在主聊天的改看这一位的聊天：主聊天的话也都在那一屏。自己从「⋯」点进主聊天的不动。
  if (!view.main && BUDDY_CHAT_WHO.includes(who) && buddyFront(view.agents)) return "agent-" + who;
  return !view.pinned && !["taken", "queued"].includes(view.agentActivity?.[who]) &&
    !view.chats[who].messages.some(row => ["queued", "taken"].includes(row.state)) ? buddyMain(person) : who;
}
/** 这一次读带哪些头。没有的就不带，旧版网站不认的头照样回整份。 */
function buddyChatReadHeaders(view, target, seen) {
  return {...buddyChatViewing(),
    // 主人正看着三位里的一位：东京好先备着，第一个字来得快。
    // 看了一会儿没说话就不再叫它醒着，动一下键盘或屏幕又算在看。
    ...(target && buddyAgent(view.who) && !document.hidden && !(view.quietReads >= 3) ? {"X-Buddy-Front": "1"} : {}),
    // 有书在找、在存时才让网站去看书房那边。
    ...(target && view.who === "agent-shutong" && buddyChatFinding(view.chats[view.who].messages) ? {"X-Buddy-Finds": view.finds || "0"} : {}),
    ...(seen ? {"X-Buddy-Seen": seen} : {})};
}
async function buddyChatRead(discover = !buddyChatView.loaded && buddyDirect(buddyChatView.who) && !(buddyAgent(buddyChatView.who) && buddyChatView.front),
  chooseDefault = true) {
  const view = buddyChatView, seq = ++view.seq, current = buddyChatBound();
  view.again = false;
  try {
    // 带上手上那份的版本号：没有新内容时网站只回一句「没变」，不重读聊天。旧版网站不认这个头，照样回整份。
    const seen = buddyChatReady() ? view.tag : "";
    // 从直聊或固定助手重新进入时，先核对这次授权下的两个头像。直聊自己的快照没有主聊天能力。
    // 前台那一屏自己带着三位和两边主聊天的情况，上次见过前台就直接读它，少一趟。
    const target = !discover && buddyDirect(view.who) ? "/" + view.who : "";
    const data = await buddyChatRequest("/buddy/chat" + target, {headers: buddyChatReadHeaders(view, target, seen)});
    if (!current() || seq !== view.seq) return;
    if (target && data?.model !== view.who) throw new Error("没有收到所选模型的对话");
    if (!target && data?.model) throw new Error("没有收到本人对话");
    view.quietReads = data?.same === true ? (view.quietReads || 0) + 1 : 0;
    if (typeof data?.finds === "string") view.finds = data.finds;
    if (data?.same === true && data.device === "allowed" && data.grant) {
      if (view.grant && data.grant !== view.grant) { buddyChatClose(); return; }
      if (!buddyChatSame(view, data, seq)) { view.tag = ""; return await buddyChatRead(); }
      Object.assign(view, {unreachable: false, error: ""});
      if (!view.devices.length) void buddyChatDevice();
      buddyChatRemember();
      return;
    }
    if (!data?.grant || data.device !== "allowed" || !data.chats) {
      buddyChatClose("unknown");
      return;
    }
    if (seq !== view.seq) return;
    if (!view.grant && view.checkingGrant && view.checkingGrant !== data.grant) { buddyChatClose(); return; }
    if (view.grant && data.grant !== view.grant) buddyChatForget();
    if (view.transientGrant && data.grant !== view.transientGrant) buddyChatClearTransient();
    view.transientGrant = data.grant;
    if (!buddyChatApply(view, data, seq)) return;
    buddySyncChoices(view);
    if (buddyFront(view.agents)) view.front = true;
    const prefer = chooseDefault && !discover && !view.loaded ? buddyChatDefault(view) : view.who;
    if (discover || prefer !== view.who) {
      view.who = prefer;
      view.checkingGrant = data.grant;
      view.tag = "";
      return buddyChatRead(false, discover);
    }
    for (const who of buddyTargets) {
      const epoch = view.problem[who]?.resetEpoch;
      if (epoch !== undefined && epoch !== view.chats[who].epoch) view.problem[who] = "";
    }
    view.grant = data.grant;
    if (buddyChatVoice) buddyChatCurrent(buddyChatVoice);
    const first = view.device !== "allowed";
    Object.assign(view, {loaded: true, device: "allowed", checkingGrant: null, unreachable: false, error: "", code: null});
    if (first || !view.devices.length) void buddyChatDevice();
  } catch (error) {
    if (!current() || isRequestAbort(error) || error.staleSession) return;
    if (buddyChatDenied(error)) {
      // 开着的先关掉再说。本来就没开的（等本人核对 6 位码、刚进页面）没有东西要收，原样留着去查，不抹码、不闪错。
      if (error.status !== 403 || view.loaded || view.grant || view.device === "allowed") buddyChatClose("unknown");
      // 完整请求已明确拒绝，下面只等设备清单解释原因，不再为这次读取另开复核。
      if (view.device === "checking") view.device = "unknown";
      const check = buddyChatBound();
      const device = error.status === 403 ? await buddyChatDevice() : "";
      if (!check() || seq !== view.seq) return;
      // 设备列表只能提示下一步，不能代替完整聊天读取授权。
      if (device === "waiting" || device === "none") Object.assign(view, {device, error: "", unreachable: false});
      else if (device && !["waiting", "none"].includes(view.device)) Object.assign(view, {device: "unknown", error: BUDDY_CHAT_UNVERIFIED, again: true});
    } else if (seq !== view.seq) {
      return;
    } else if (error.status === 404) {
      buddyChatForget(); Object.assign(view, {device: "unknown", error: "聊天现在没有打开。"});
    } else {
      Object.assign(view, {unreachable: !(error.status >= 400), error: error?.message || "没读出来，请稍后再试。"});
      if (view.device === "checking") view.device = "unknown";
      view.again = view.device === "unknown";
    }
  }
  buddyChatRemember();
}
// 已开通的聊天闲置十分钟后，先清屏再停查。定时概览、自动滚到底部和迟到的旧回包都不能续期或唤醒。
function buddyChatRest() {
  if (buddyChatView.device === "idle") return true;
  if (!buddyChatReady() || buddyChatClock() - buddyChatLastUse < 600000) return false;
  if (buddyChatSpeaking() && buddyChatVoice.phase !== "asking") return false;
  buddyChatClose("idle");
  return true;
}
function buddyChatActivity() {
  if (!buddyChatHere() || document.hidden) return;
  buddyChatLastUse = buddyChatClock();
  // 停了一会儿又动了：马上报一声「在看」，东京趁主人打字先备好。
  if (buddyChatReady() && buddyAgent(buddyChatView.who) && buddyChatView.quietReads >= 3 && !buddyChatView.reading) {
    buddyChatView.quietReads = 0;
    void loadBuddyChat().catch(() => {});
  }
  if (buddyChatView.device !== "idle") return;
  buddyChatEnter();
  void loadBuddyChat().catch(() => {});
}
/** 聊天与概览独立读取。读聊天记录卡住时，授权复核仍按时开始。 */
export async function loadBuddyChat() {
  buddyChatRecall();
  if (!buddyChatRoot() || buddyChatRest()) return;
  buddyChatListen();
  if (!buddyChatObserver && globalThis.MutationObserver && document.body) {
    buddyChatObserver = new MutationObserver(() => {
      if (buddyChatHere()) { buddyChatRecall(); return; }
      buddyChatObserver.disconnect();
      buddyChatObserver = null;
      buddyChatForget();
      buddyChatSized?.stop();
      buddyChatSized = null;
    });
    buddyChatObserver.observe(document.body, {childList: true, subtree: true});
  }
  buddyChatWideViewport();
  const reading = buddyChatView.reading = buddyChatRead();
  buddyChatWatchAccess();
  try {
    await reading;
    if (buddyChatView.reading !== reading) return;
    if (buddyChatView.owner !== buddyChatOwner() || buddyChatView.session !== buddyRuntime.sessionEpoch) { buddyChatRecall(); return; }
  } finally { if (buddyChatView.reading === reading) buddyChatView.reading = null; }
  buddyChatPaint({draft: !buddyChatRoot()?.querySelector(".buddy-chat-text")?.matches(":focus")});
  buddyFlowResume();
  void buddyHomeSync();
  buddyChatWatch();
  buddyChatWatchAccess();
}
function buddyChatListen() {
  if (!buddyChatListening && globalThis.document?.addEventListener) {
    buddyChatListening = true;
    document.addEventListener("visibilitychange", buddyChatVisible);
    document.addEventListener("input", buddyChatTyped);
    document.addEventListener("change", event => {
      const {id, value} = event.target || {};
      if (!["buddy-model-select", "buddy-home-select", "buddy-history-select"].includes(id) ||
          !buddyChatRoot()?.contains(event.target)) return;
      buddyChatActivity();
      if (!buddyChatReady()) return;
      if (id === "buddy-home-select") { void buddyHomePick(event.target); return; }
      if (id === "buddy-history-select") {
        event.target.value = "";
        buddyChatCloseMenu();
        buddyChatChoose(value);
        return;
      }
      const view = buddyChatView, who = view.who;
      const choice = buddyOptions(who).find(pair => buddyChoiceKey(pair) === value);
      if (!choice) return;
      view.choices[who] = choice;
      if (view.can[who] === "agent-option") view.can[who] = "";
      buddyChatRemember();
      buddyChatPaint();
    });
    document.addEventListener("keydown", buddyChatKeydown);
    document.addEventListener("toggle", buddyChatToggled, true);
    document.addEventListener("click", buddyChatOutsideClick);
    document.addEventListener("mousedown", buddyChatPress);
    // 滚轮、触摸滑动和拖滚动条都算本人操作。直接监听 scroll 会把程序滚屏也当成操作。
    for (const type of ["wheel", "touchmove", "pointerdown"]) document.addEventListener(type, buddyChatActivity, {passive: true});
    globalThis.addEventListener?.("online", () => {
      if (buddyChatHere() && !document.hidden && buddyChatView.device === "unknown") void loadBuddyChat().catch(() => {});
    });
    globalThis.addEventListener?.("pagehide", () => buddyChatEnter());
    globalThis.addEventListener?.("pageshow", event => {
      if (event.persisted && buddyChatHere() && !document.hidden && !buddyChatView.reading) void loadBuddyChat().catch(() => {});
    });
    globalThis.visualViewport?.addEventListener?.("resize", buddyChatViewportResize);
    globalThis.visualViewport?.addEventListener?.("scroll", buddyChatWideViewport);
    let width = globalThis.innerWidth;   // 只认宽度变了（横竖屏）：手机滑动时地址栏收起也会报 resize，那时不能抢着滚
    globalThis.addEventListener?.("resize", () => {
      if (width === globalThis.innerWidth) return;
      width = globalThis.innerWidth;
      buddyChatVoiceShow();
    });
  }
}
// 只核对本次登录和批准。发话、切换对话、刷新聊天都不能重置计时；上一轮没回来也照常发起下一轮。
// 任一明确拒绝都收起，允许只作本轮核对，绝不能用来开通、恢复旧画面或代替上传、发送前的核对。
function buddyChatWatchAccess() {
  const watching = () => buddyChatReady() || buddyChatView.device === "checking" && buddyChatView.reading &&
    buddyChatView.owner === buddyChatOwner() && buddyChatView.session === buddyRuntime.sessionEpoch;
  if (!buddyChatHere() || document.hidden || !watching()) return;
  // 普通查看每十秒复核。等待首读、开麦、录音或转写缩到两秒，只能提前，不能推迟已有的复核。
  const delay = buddyChatView.device === "checking" || buddyChatSpeaking() ? 2000 : 10000;
  const due = buddyChatClock() + delay;
  if (buddyChatAccessTimer && buddyChatAccessAt <= due) return;
  clearTimeout(buddyChatAccessTimer);
  buddyChatAccessAt = due;
  buddyChatAccessTimer = setTimeout(async () => {
    buddyChatAccessTimer = 0;
    if (!buddyChatHere() || document.hidden || !watching() || buddyChatRest()) return;
    buddyChatWatchAccess();
    // 首次读取还没有 grant。每次进页面、撤销、换授权都会中止旧 signal。
    const signal = buddyChatAccess.signal, current = () => !signal.aborted && watching();
    const check = async (path, key) => {
      if (!current() || !buddyChatHere() || document.hidden) return;
      const data = await buddyChatAsk("/api/v1" + path, signal, true, path === BUDDY_CHAT_DEVICES ? buddyChatViewing(true) : {});
      if (!current() || !data) return data;
      const grant = buddyChatView.grant || buddyChatView.checkingGrant;
      if (data[key] === "allowed" && data.grant) {
        if (grant && data.grant !== grant) buddyChatClose();
        else if (!grant) buddyChatView.checkingGrant = data.grant;
      } else if (buddyChatReady()) buddyChatClose();
      else {
        buddyChatClose(["none", "waiting"].includes(data.state) ? data.state : "unknown");
        buddyChatWatch();
      }
      return data;
    };
    // 设备请求卡住或没问到时，另走聊天接口，只读授权。两个请求最长各等 5 秒，不把断网当撤销。
    const fallback = setTimeout(() => check("/buddy/chat", "device"), 500);
    if (await check(BUDDY_CHAT_DEVICES, "state")) clearTimeout(fallback);
  }, delay);
}
// ---- 边写边出 ----
// 问网站「这一句写到哪了」，有新字就回，没有就在那次请求里等两三秒。只有发问的这台设备看得到半截。
let buddyFlow = null;
const buddyFlowEnd = () => { buddyFlow = null; };
function buddyFlowResume() {
  const view = buddyChatView, who = view.who;
  if (!buddyAgent(who) || !buddyChatReady()) return;
  const row = view.chats[who].messages.findLast(item => item.cli && item.role === "me" && ["queued", "taken"].includes(item.state));
  if (row && !view.strangers.has(row.id)) void buddyFlowRun(who, row.id);
}
async function buddyFlowRun(who, id) {
  if (buddyFlow?.id === id) return;
  const view = buddyChatView, flow = buddyFlow = {who, id, text: ""}, bound = buddyChatBound(who);
  const here = () => flow === buddyFlow && bound() && view.who === who && buddyChatHere() && !document.hidden && buddyChatReady();
  const rest = ms => new Promise(done => setTimeout(done, ms));
  clearTimeout(buddyChatTimer); buddyChatTimer = 0;
  let lost = 0;
  while (here()) {
    const from = buddyChatClock();
    let data;
    try {
      data = await buddyChatRequest("/buddy/chat/" + who + "?id=" + id + "&seen=" + flow.text.length, {headers: {"X-Buddy-Grant": view.grant}}, who);
      lost = 0;
    } catch (error) {
      if (!here()) break;
      if (buddyChatDenied(error)) { buddyFlowEnd(); buddyChatClose(); return; }
      if (++lost > 3) break;
      await rest(700 * lost);
      continue;
    }
    if (!here()) break;
    // 别的设备问的：看不到半截，照平常的节奏等结果。
    if (!data?.found || data.id !== id) { view.strangers.add(id); break; }
    const messages = view.chats[who].messages, row = messages.find(item => item.id === id && item.cli);
    if (!row || !["queued", "taken"].includes(row.state)) break;
    if (!["queued", "taken"].includes(data.state)) {
      // 终态回执先落在本轮对话里。整屏断网也不撤回已显示的答案，不再轮询这个编号。
      if (["done", "failed", "cancelled"].includes(data.state)) {
        Object.assign(row, {state: data.state, why: data.why, receipt: true});
        if (BUDDY_CHAT_WHO.includes(data.to)) row.to = data.to;
        if (data.state === "done" && typeof data.answer === "string" && data.answer && !data.to && !messages.some(item => item.id === id + ":answer"))
          messages.push({id: id + ":answer", to: id, role: "buddy", tag: "said", text: data.answer, at: data.at || row.at});
        view.tag = "";
        buddyChatPaint();
      }
      break;
    }
    const moved = row && row.state !== data.state;
    if (moved) Object.assign(row, {state: data.state, ...(data.state === "taken" ? {stage: "working"} : {})});
    const more = typeof data.partial === "string" && data.partial.length > flow.text.length;
    if (more) flow.text = data.partial;
    if (moved || more) buddyFlowPaint(flow, moved);
    if (buddyChatClock() - from < 250) await rest(250);
  }
  if (flow !== buddyFlow) return;
  buddyFlowEnd();
  if (bound() && view.who === who && buddyChatHere() && !document.hidden) await loadBuddyChat().catch(() => buddyChatWatch());
}
/** 只换正在写的那一个气泡里的字，不重画整屏，选中的字和滚动位置不动。 */
function buddyFlowPaint(flow, whole) {
  const log = buddyChatRoot()?.querySelector("#buddy-chat-log"), node = !whole && log?.querySelector?.(".is-live .buddy-chat-txt");
  if (!node) { buddyChatPaint(); return; }
  const stuck = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  node.textContent = flow.text;
  if (stuck) log.scrollTop = log.scrollHeight;
}
// 有待回消息的第 1 分钟 1.2 秒一次、1–3 分钟 3 秒一次，之后阶梯退避；闲时 20 秒，连续三次没变化后 45 秒；切到后台或离开这一页立刻停。
function buddyChatWatch() {
  clearTimeout(buddyChatTimer); buddyChatTimer = 0;
  // 正在一边写一边收时，不另外读整屏。收完自己会读一次。
  if (!buddyChatHere() || document.hidden || buddyFlow) return;
  const view = buddyChatView, now = buddyChatNow();
  const messages = (buddyDirect(view.who) ? [view.who] : BUDDY_CHAT_WHO).flatMap(who => [...view.chats[who].messages, ...view.outbox[who]]);
  view.tries = view.again ? view.tries + 1 : 0;
  const delay = buddyHomeChange?.submitted ? 2000 :
    buddyChatPollDelay({device: view.device, code: view.code, again: view.again, tries: view.tries, messages, now, quiet: view.quietReads >= 3});
  if (!delay) return;
  buddyChatTimer = setTimeout(async () => {
    buddyChatTimer = 0;
    if (!buddyChatHere() || document.hidden) return;
    if (buddyChatView.reading) { buddyChatWatch(); return; }
    try { await loadBuddyChat(); } catch { buddyChatWatch(); }
  }, delay);
}
function buddyChatVisible() {
  if (!buddyChatHere()) { buddyChatVoiceEnd(""); return; }
  // 切到后台：立刻停掉全部轮询，正在录的不留着偷偷接着录，这段不要了，说清楚。
  if (document.hidden) {
    buddyHomeStop();
    clearTimeout(buddyChatTimer); buddyChatTimer = 0;
    clearTimeout(buddyChatAccessTimer); buddyChatAccessTimer = 0;
    buddyChatVoiceEnd("切到后台了，这段录音没有保留。");
    return;
  }
  if (buddyChatReady() || ["checking", "idle"].includes(buddyChatView.device)) buddyChatEnter();
  buddyChatPaint();
  buddyChatWatchAccess();
  if (!buddyChatView.reading) void loadBuddyChat().catch(() => {});
}
function buddyChatToggled(event) {
  const box = event.target;
  if (!box?.classList?.contains("buddy-chat-prog") || !buddyChatRoot()?.contains(box)) return;
  const id = box.dataset?.progId;
  if (!id) return;
  if (box.open) buddyChatView.openProg.add(id); else buddyChatView.openProg.delete(id);
}
function buddyChatOutsideClick(event) {
  buddyChatActivity();
  const info = buddyChatRoot()?.querySelector(".buddy-home-info[open]");
  if (info && !info.contains(event.target)) info.open = false;
  if (!buddyChatView.menuOpen) return;
  if (event.target?.closest?.(".buddy-chat-tools button,.buddy-chat-tools a")) { buddyChatCloseMenu(); return; }
  if (event.target?.closest?.("#buddy-chat-menu,#buddy-chat-more")) return;
  buddyChatCloseMenu();
}
// 手机上键盘开着时点按钮：手指按下的一瞬间输入框会失去焦点，底栏的位置跟着留回来，按钮挪走，松手就点空了（「发送」会没反应）。
// 所以按这一块里能点的东西时不让输入框失焦：键盘留着，和平常的聊天软件一样；点话筒由 buddyChatMic 自己收键盘。
function buddyChatPress(event) {
  const root = buddyChatRoot(), hit = event.target?.closest?.("button,summary,a,.is-tappable");
  if (!hit || !root?.contains(hit)) return;
  if (hit.classList?.contains("buddy-chat-mic") || document.activeElement?.classList?.contains("buddy-chat-text") &&
    globalThis.matchMedia?.("(pointer: coarse)").matches) event.preventDefault();
}
// 手机横过来超过 767px 时，工作台不再跟踪软键盘。仅聊天页按实际可见区域排版。
function buddyChatWideViewport() {
  const viewport = globalThis.visualViewport;
  if (!viewport || buddyChatSite.page !== "buddy" || !globalThis.matchMedia?.("(min-width:768px) and (pointer:coarse)").matches) return;
  const chat = buddyChatRoot(), shell = chat?.closest(".shell");
  if (!shell) return;
  const top = viewport.offsetTop || 0;
  shell.style.setProperty("--buddy-viewport-height", Math.round(viewport.height) + "px");
  shell.style.setProperty("--buddy-viewport-top", Math.round(top) + "px");
  chat.toggleAttribute("data-keyboard", globalThis.innerHeight - viewport.height - top > 80);
}
function buddyChatViewportResize() {
  if (!buddyChatHere()) return;
  buddyChatWideViewport();
  if (buddyChatVoice) return buddyChatVoiceShow();
  // 键盘弹起会缩短多行草稿框。浏览器只滚动页面，不会把末尾的光标一起带上来。
  const field = document.activeElement;
  if (field?.classList?.contains("buddy-chat-text") && field.selectionStart === field.value.length)
    field.scrollTop = field.scrollHeight;
}
// 聊天区变矮变高（键盘弹起收起、语音条展开、输入框长高）：原来停在最下面的就还停在最下面；自己往上翻着的不动。
// 不能等变完再看离底多远：键盘一下子占掉三百多像素，那时已经分不清是不是在翻旧话。
let buddyChatSized = null;
function buddyChatKeepBottom(log) {
  if (!log || typeof ResizeObserver !== "function" || log === buddyChatSized?.log) return;
  buddyChatSized?.stop();
  let height = log.clientHeight, width = log.clientWidth;
  const resized = () => height !== log.clientHeight || width !== log.clientWidth;
  const nearEnd = () => log.scrollHeight - log.scrollTop - height < 80;
  let pinned = nearEnd();
  // WebView2 放大时可能先改变滚动位置，再通知尺寸变化。只在尺寸稳定时记位置，不把自动滚动算作聊天操作。
  const remember = () => { if (!resized()) pinned = nearEnd(); };
  log.addEventListener("scroll", remember, {passive: true});
  const watch = new ResizeObserver(() => {
    if (!resized()) return;
    height = log.clientHeight; width = log.clientWidth;
    if (pinned) log.scrollTop = log.scrollHeight;
    remember();
  });
  watch.observe(log);
  buddyChatSized = {log, stop() { watch.disconnect(); log.removeEventListener("scroll", remember); }};
}
function buddyChatTyped(event) {
  buddyChatActivity();
  const field = event.target;
  if (!buddyChatReady() || !field?.classList?.contains("buddy-chat-text") || !buddyChatRoot()?.contains(field)) return;
  const who = buddyChatView.who;
  buddyChatView.drafts[who] = field.value;
  if (!field.value) delete buddyChatView.transient[who];
  const emptied = !field.value && buddyChatView.heard[who], problem = Boolean(buddyChatView.problem[who]);
  if (emptied) buddyChatView.heard[who] = false;
  if (problem) buddyChatView.problem[who] = "";
  if (emptied || problem) buddyChatPaint();
  buddyChatGrow(field); buddyChatRemember();
}
// 电脑上回车就发，Shift+回车换行；手机上回车是换行，点「发送」才发。Esc 收起右上角菜单。
function buddyChatKeydown(event) {
  buddyChatActivity();
  if (event.key === "Escape") {
    const info = buddyChatRoot()?.querySelector(".buddy-home-info[open]");
    if (info) { info.open = false; return; }
  }
  if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229 && buddyChatView.menuOpen) {
    buddyChatCloseMenu();
    buddyChatRoot()?.querySelector("#buddy-chat-more")?.focus?.();
    return;
  }
  const field = event.target;
  if ((event.key === "Enter" || event.key === " ") && field?.classList?.contains("is-tappable") && buddyChatRoot()?.contains(field)) {
    event.preventDefault(); buddyChatInspect(field.dataset.id); return;
  }
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229 || !field?.classList?.contains("buddy-chat-text")) return;
  if (buddyChatView.heard[buddyChatView.who]) return; // 语音转好的字只在点「发送」时发。
  if (!(event.ctrlKey || event.metaKey) && globalThis.matchMedia?.("(pointer: coarse)").matches) return;
  event.preventDefault();
  field.form?.requestSubmit?.();
}

// ---- 点 ----
export function buddyChatCloseMenu() {
  if (!buddyChatView.menuOpen) return;
  buddyChatView.menuOpen = false;
  const root = buddyChatRoot();
  if (root) buddyChatPaintTop(root);
}
export function buddyChatMenu() {
  buddyChatView.menuOpen = !buddyChatView.menuOpen;
  const root = buddyChatRoot();
  if (root) buddyChatPaintTop(root);
  if (buddyChatView.menuOpen && buddyChatReady()) void buddyChatDevice();
}
export function buddyChatInspect(id) {
  if (!id) return;
  const found = buddyChatFind(id), view = buddyChatView;
  if (!found) return;
  const row = found.row, stale = row.state === "queued" && buddyChatNow() - Date.parse(row.at) > 30 * 60000;
  if (row.state === "unsent" || row.state === "draft" || stale) {
    if (view.collapsed.has(id)) view.collapsed.delete(id); else view.collapsed.add(id);
  } else view.inspected = view.inspected === id ? null : id;
  buddyChatPaint();
  const root = buddyChatRoot(), safe = globalThis.CSS?.escape ? globalThis.CSS.escape(id) : id;
  root?.querySelector?.(`[data-id="${safe}"] :is(.buddy-chat-detail,.buddy-chat-inline-acts)`)?.scrollIntoView?.({block: "nearest"});
}
export function buddyChatQuickReply(id, reply) {
  const view = buddyChatView, who = view.who, text = String(reply || "").trim();
  if (!text || !buddyChatReady() || buddyChatVoice || buddyHomeChange) return;
  const need = buddyChatGroupMessages(buddyHomeTimeline(buddyChatAll(who), view.home[who]?.recent))
    .find(row => row.id === id && row.role === "buddy" && row.tag === "need" && !row.fromHome && !row.answered);
  if (!need || !buddyChatConfirmActions(need.text, need.ask).some(action => action.reply === text)) return;
  const gate = buddyChatGateNow(who);
  if (gate.blocked) { view.problem[who] = gate.text; buddyChatPaint(); return; }
  const key = "quick:" + id;
  if (view.acting.has(key)) return;
  // 主聊天在问的，直接回给它，不过前台。网站只认问完以后的第一次回话，连点或两台设备同时点也只有一次。
  // 问了很久的，网站先不送，回一句是多久以前问的；主人看过再点一次才算。
  if (buddyAgent(who) && need.from) {
    return buddyChatActing(key, () => buddyChatTell(key, need.from, {id: crypto.randomUUID(), to: need.from, text, epoch: view.chats[who].epoch, reply: id}));
  }
  view.acting.add(key);
  const row = buddyChatDraftRow(who, {text, kind: "say", heard: false});
  view.outbox[who].push(row);
  view.problem[who] = "";
  void buddyChatDeliver(who, row).finally(() => { view.acting.delete(key); buddyChatPaint(); });
}
/** 主人自己点的转交：把这句原话送进主聊天。编号还是这句的，点几次都只有一条。 */
export function buddyChatHand(id, to) {
  const found = buddyChatFind(id), view = buddyChatView;
  if (!found || !buddyAgent(found.who) || found.row.role !== "me" || found.row.via || !BUDDY_CHAT_WHO.includes(to)) return;
  return buddyChatActing(id, async () => { await buddyChatTell("hand:" + id, to, {id, to}, found.who); view.inspected = null; });
}
/** 主人点的按钮，直接交给主聊天。带上刚才看到的那个主聊天的记号，换过了就不送。 */
async function buddyChatTell(key, to, body, who = buddyChatView.who) {
  const view = buddyChatView, late = view.stale === key;
  view.stale = "";
  try { await buddyChatPost(who, {...body, ...(late ? {late: true} : {})}, "/tell", view.grant, view.mains?.[to]?.route || ""); }
  catch (error) { if (error?.code === "CHAT_STALE") view.stale = key; throw error; }
  finally { await loadBuddyChat(); }
}
/** 找到的书后面那个「存」。 */
export function buddyChatSave(find, ref) {
  const view = buddyChatView, who = "agent-shutong";
  if (view.who !== who || !buddyChatReady()) return;
  return buddyChatActing("save:" + find + ":" + ref, async () => {
    try { await buddyChatPost(who, {find, ref}, "/tell"); }
    finally { await loadBuddyChat(); }
  });
}
export function buddyChatChoose(who) {
  const view = buddyChatView;
  if (!buddyTargets.includes(who) || view.owner !== buddyChatOwner()) return;
  view.pinned = true;
  view.main = BUDDY_CHAT_WHO.includes(who) && buddyFront(view.agents);
  if (who === view.who) { buddyChatRemember(); return; }
  view.selection++;
  buddyHomeStop();
  buddyFlowEnd();
  buddyChatVoiceEnd("");
  buddyChatKeepDraft();
  const refresh = buddyDirect(who) || buddyDirect(view.who);
  if (refresh) {
    view.seq++;
    view.tag = "";
    view.can[who] = "checking";
    view.desk = null;
  }
  view.previous = view.who;
  view.who = who;
  view.menuOpen = false;
  view.inspected = null;
  buddyChatRemember();
  buddyChatPaint({bottom: true, draft: true});
  if (refresh || view.home[who] || view.home[view.previous]) void loadBuddyChat().catch(() => {});
  buddyChatRoot()?.querySelector(".buddy-chat-text")?.focus?.({preventScroll: true});
}
/** 把一句存到网站。row 是本机那一份（编号早就定好了）；回来以后只动它自己那一位的那一句，换没换人都不会落到别处。 */
async function buddyChatDeliver(who, row, webQuery) {
  const view = buddyChatView, owner = view.owner, current = buddyChatBound(who);
  if (!owner || !buddyChatReady()) return;
  if (!row.grant || row.grant !== view.grant) return;
  if (row.transient) view.transientSent.add(row.id);
  Object.assign(row, {state: "sending", problem: ""});
  buddyChatRemember(); buddyChatPaint({bottom: who === view.who});
  let done;
  try {
    done = await buddyChatSend({who, id: row.id, text: row.text, stop: row.kind === "stop" ? row.target : null,
      post: (person, body) => buddyChatPost(person, {...body, epoch: row.epoch, ...(webQuery ? {webQuery} : {}),
        ...(buddyAgent(person) ? {model: row.model, effort: row.effort} : {})}, "", row.grant, row.route)});
  } catch (error) {
    done = {sent: false, keep: true, problem: "没收到网站回话，请先核对原编号。"};
  }
  if (owner !== view.owner || owner !== buddyChatOwner()) return;
  const mine = view.outbox[who].indexOf(row);
  if (!current()) {
    // 旧回执不能改新对话。没有确定结果的仅留原编号供核对。
    if (mine >= 0) {
      if (done.sent) view.outbox[who].splice(mine, 1);
      else Object.assign(row, {state: done.keep ? "unsent" : "draft", problem: done.problem});
      buddyChatRemember();
    }
    return;
  }
  if (done.sent) {
    if (mine >= 0) view.outbox[who].splice(mine, 1);
    if (view.grant === row.grant && !view.chats[who].messages.some(other => other.id === done.message.id)) view.chats[who].messages.push(done.message);
  } else if (done.keep) Object.assign(row, {state: "unsent", problem: done.problem});
  else {
    if (mine < 0) {
      if (buddyChatDenied(done)) buddyChatClose();
      return;
    }
    if (row.kind === "stop") view.outbox[who].splice(mine, 1);
    else buddyChatRestore(who, row);
    view.problem[who] = row.kind === "stop" ? "停止请求可能没转达，事情可能还在办。" :
      buddyChatDenied(done) ? "上一条发送时未获授权，原稿已保留。" :
      done.code === "CHAT_BUSY" && buddyFrontHere(who) ? "这句没发出，已保留草稿。上一句可能还在回复，或对话已变化。请核对后再发，不会自动重发。" :
      done.code === "CHAT_BUSY" ? "原稿已保留。上次发送时网站提示“" + done.problem + "”。" : done.problem;
    if (buddyChatDenied(done)) {
      buddyChatPaint({draft: who === view.who});
      buddyChatClose();
      return;
    }
  }
  buddyChatRemember();
  buddyChatPaint({bottom: who === view.who && done.sent, draft: who === view.who && !done.sent && !done.keep});
  if (done.sent && buddyAgent(who) && who === view.who) void buddyFlowRun(who, row.id);
  else if (done.sent || !done.keep || (buddyFrontHere(who) && who === view.who)) void loadBuddyChat().catch(() => {}); else buddyChatWatch();
}
/** 新的一句：编号在这里定下，之后不管重试几次都用它。 */
const buddyChatDraftRow = (who, more) => ({id: crypto.randomUUID(), role: "me", grant: buddyChatView.grant, epoch: buddyChatView.chats[who].epoch,
  ...(buddyChatView.home[who]?.route ? {route: buddyChatView.home[who].route} : {}),
  at: new Date(buddyChatNow()).toISOString(), state: "sending", ...(buddyAgent(who) ? buddyChatView.choices[who] : {}), ...more});
export async function submitBuddyChat({form}) {
  const view = buddyChatView, who = view.who, field = form.querySelector(".buddy-chat-text");
  if (form !== buddyChatRoot()?.querySelector("#buddy-chat-form") || form.dataset.who !== who ||
      !field || buddyChatVoice || buddyHomeChange || !buddyChatReady()) return;
  const text = field.value.replace(/\r\n?/g, "\n").trim(), gate = buddyChatGateNow(who);
  if (!text) { field.focus(); return; }
  if (gate.blocked) { view.problem[who] = gate.text; buddyChatPaint(); return; }
  if (buddyDirect(who) && buddyChatAll(who).some(r => r.role === "me" && !r.via && ["queued", "taken", "sending"].includes(r.state))) {
    toast(buddyChatName(who) + "还在回上一句，等它说完，或者先点「停下」。"); return;
  }
  let webQuery;
  if (who === "agent-shutong" && webRequest(text)) {
    webQuery = confirmWeb(text, toast);
    if (!webQuery) return;
  }
  const row = buddyChatDraftRow(who, {text, kind: "say", heard: view.heard[who], transient: view.transient[who]});
  view.outbox[who].push(row);
  delete view.transient[who];
  Object.assign(view.drafts, {[who]: ""}); view.heard[who] = false; view.problem[who] = "";
  field.value = ""; buddyChatGrow(field);
  await buddyChatDeliver(who, row, webQuery);
}
const buddyChatFind = id => {
  if (!buddyChatReady()) return null;
  const who = buddyChatView.who, row = buddyChatAll(who).find(item => item.id === id);
  return row ? {who, row} : null;
};
async function buddyChatActing(key, work, who = buddyChatView.who) {
  const {acting} = buddyChatView, current = buddyChatBound(who);
  if (acting.has(key)) return;
  acting.add(key); buddyChatPaint();
  try { await work(); } catch (error) {
    if (!current() || isRequestAbort(error) || error.staleSession) return;
    if (buddyChatDenied(error)) buddyChatClose();
    toast(error?.message || "没办成，请稍后再试。", true);
  } finally {
    acting.delete(key);
    if (acting === buddyChatView.acting) buddyChatPaint();
  }
}
export function buddyChatRetry(id) {
  const found = buddyChatFind(id), view = buddyChatView;
  if (!found || found.row.role !== "me") return;
  const {who, row} = found;
  // 本机那份（不知道存没存上）：用原来的编号再发，网站上只会有一句。
  if (view.outbox[who].includes(row)) {
    if (row.state !== "unsent") return;
    return buddyChatActing(id, async () => {
      const current = buddyChatBound(who), seq = view.seq + 1;
      await loadBuddyChat();
      if (!current() || view.applied !== seq || view.seq !== seq || !buddyChatReady() || view.error) return;
      if (view.who !== who || !view.outbox[who].includes(row)) return;
      if (!row.grant || row.grant !== view.grant) { toast("授权已经变化，无法确认原话是否送达，请先核对，不会重投。", true); return; }
      if (view.chats[who].epoch !== row.epoch) { toast("对话已经换了，不能把旧话送到这里。", true); return; }
      if (globalThis.confirm?.("暂时没查到这句。要用原编号再提交一次吗？网站只会存一句。")) await buddyChatDeliver(who, row);
    });
  }
}
// 退回来的话与正在写的草稿各留一份。点「放回」交换两稿，语音标记也跟着走。
function buddyChatRestore(who, row, swap = false) {
  const view = buddyChatView;
  if (who === view.who) buddyChatKeepDraft();
  const text = view.drafts[who], heard = view.heard[who], transient = view.transient[who];
  if (swap || !text) {
    view.drafts[who] = row.text;
    view.heard[who] = row.heard === true;
    view.transient[who] = row.transient;
    if (text) Object.assign(row, {text, heard, transient});
    else { view.outbox[who].splice(view.outbox[who].indexOf(row), 1); return; }
  }
  row.state = "draft";
}
export function buddyChatDrop(id) {
  const found = buddyChatFind(id), view = buddyChatView;
  if (!found || found.who !== view.who || !view.outbox[found.who].includes(found.row) || found.row.state !== "draft") return;
  buddyChatRestore(found.who, found.row, true);
  buddyChatRemember(); buddyChatPaint({draft: true});
}
const buddyChatMainPost = ({who, row}, body, more = "") => buddyChatRequest("/buddy/chat/" + row.via + more, {method: "POST", body,
  headers: {...BUDDY_CHAT_HEADERS, "X-Buddy-Grant": buddyChatView.grant || "",
    ...(buddyChatView.mains?.[row.via]?.route ? {"X-Buddy-Route": buddyChatView.mains[row.via].route} : {})}}, who);
export const buddyChatCancel = id => buddyChatActing(id, async () => {
  const found = buddyChatFind(id), view = buddyChatView;
  if (!found || found.row.state !== "queued" || found.who !== view.who) return;
  const current = buddyChatBound(found.who);
  try {
    await (found.row.via ? buddyChatMainPost(found, {id}, "/cancel") : buddyChatPost(found.who, {id}, "/cancel"));
    if (!current()) return;
    if (found.row.kind !== "stop") {
      const row = buddyChatDraftRow(found.who, {text: found.row.text, kind: "say", heard: true,
        transient: Boolean(view.home[found.who]) || view.transientSent.has(id)});
      view.outbox[found.who].push(row);
      buddyChatRestore(found.who, row);
      buddyChatRemember(); buddyChatPaint({draft: found.who === view.who});
    }
    toast("已撤回，没有送出。");
  }
  catch (error) {
    if (buddyChatDenied(error) || error?.status !== 409) throw error;
    toast(error.message || "这句已经送出去了，撤不回来。", true);
  }
  await loadBuddyChat();
});
export function buddyChatStop(id) {
  const found = buddyChatFind(id), view = buddyChatView;
  if (!found || found.who !== view.who || found.row.state !== "taken") return;
  const {who} = found;
  // 已经转进主聊天的：请那边停。
  if (found.row.via && buddyAgent(who)) {
    if (buddyChatAll(who).some(row => row.kind === "stop" && row.target === id && !row.stopRetry && row.state !== "cancelled")) return;
    return buddyChatActing(id, async () => {
      try { await buddyChatMainPost(found, {id: crypto.randomUUID(), stop: id, epoch: view.mains?.[found.row.via]?.epoch || 0}); }
      finally { await loadBuddyChat(); }
    });
  }
  if (buddyDirect(who)) return buddyChatActing(id, async () => {
    try { await buddyChatPost(who, {id, stop: true}, "/cancel"); }
    finally { await loadBuddyChat(); }
  });
  if (buddyChatAll(who).some(row => row.kind === "stop" && row.target === id && !row.stopRetry && row.state !== "cancelled")) return;
  const row = buddyChatDraftRow(who, {text: "", kind: "stop", target: id});
  view.outbox[who].push(row);
  void buddyChatDeliver(who, row);
}
export const buddyChatNew = () => buddyChatActing("new", async () => {
  buddyChatCloseMenu();
  const view = buddyChatView, who = view.who, name = buddyChatName(who);
  if (buddyChatVoice || !buddyChatReady() || view.home[who]) return;
  if (!globalThis.confirm?.("和" + name + "开一个新对话？\n\n新对话从空白开始，" + name + "不会带着前面聊的内容。以前的话还能往上翻到。")) return;
  try {
    const epoch = view.chats[who].epoch, current = buddyChatBound(who), grant = view.grant;
    let result = await buddyChatPost(who, {epoch}, "/reset", grant);
    const challenge = result.challenge;
    while (result.pending && challenge) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (!current() || view.who !== who || !buddyChatHere() || document.hidden || !buddyChatReady()) return;
      result = await buddyChatPost(who, {epoch, challenge}, "/reset", grant);
    }
    view.problem[who] = result.started ? "" : "对话已经变化，请核对后再操作。";
  } catch (error) {
    if (buddyChatDenied(error) || error?.status !== 409) throw error;
    view.problem[who] = error.code === "CHAT_BUSY" ?
      {resetEpoch: view.chats[who].epoch, text: "上次开新对话时还有话在办，未切换。办完或撤回后可以再试。"} : error.message;
  }
  await loadBuddyChat();
  buddyChatPaint({bottom: true});
});
export const buddyChatOlder = () => buddyChatActing("older", async () => {
  const view = buddyChatView, {who, selection} = view, current = buddyChatBound(who);
  if (!buddyChatReady()) return;
  const before = buddyChatAll(who)[0]?.at || new Date(buddyChatNow()).toISOString();
  const data = await buddyChatRequest("/buddy/chat" + (buddyDirect(who) ? "/" + who : "") + "?who=" + who + "&before=" + encodeURIComponent(before), {}, who);
  if (!current() || selection !== view.selection || (data?.who && data.who !== who)) return;
  const known = new Set(buddyChatAll(who).map(row => row.id));
  view.older[who] = [...(Array.isArray(data?.messages) ? data.messages : []).filter(row => !known.has(row.id)), ...view.older[who]];
  view.olderMore[who] = data?.more === true;
});
export const buddyChatApplyDevice = () => buddyChatActing("apply", async () => {
  const view = buddyChatView;
  if (!["none", "waiting"].includes(view.device)) return;
  try {
    view.code = await buddyChatRequest(BUDDY_CHAT_DEVICES + "/apply", {method: "POST", body: {}}, null);
    view.device = "waiting";
  } catch (error) {
    if (error?.code !== "ALREADY_ALLOWED") throw error;
  }
  await loadBuddyChat();
}, null);
export const buddyChatRevoke = id => buddyChatActing(id, async () => {
  const row = buddyChatView.devices.find(item => item.id === id);
  if (!buddyChatReady() || !row || !globalThis.confirm?.("撤销「" + row.label + "」的聊天开通？\n\n撤销后那台设备马上不能在鱼搭子里发话，也看不到聊天记录。")) return;
  if (row.current) buddyChatVoiceEnd("");
  const current = buddyChatBound(null);
  const result = await buddyChatRequest(BUDDY_CHAT_DEVICES + "/revoke", {method: "POST", body: {id}}, null);
  if (!current()) return;
  if (!result?.revoked) throw new Error("没有确认撤销成功，请重新核对。");
  if (row.current) buddyChatClose();
  toast("已撤销。已提交投递的话仍可能送到，无法撤回。");
  if (!row.current) {
    buddyChatView.devices = buddyChatView.devices.filter(item => item.id !== id);
    buddyChatPaint();
    await buddyChatDevice();
  }
}, null);
export async function reloadBuddyChat(target) {
  if (!target?.classList?.contains("buddy-model-retry")) return loadBuddyChat();
  target.disabled = true;
  try {
    await loadBuddyChat();
    if (target.isConnected && buddyChatReady() && !buddyChatView.error)
      toast("暂时没有可切换的模型。右上角「⋯」里可打开模型直连。", false, true);
  } finally { target.disabled = false; }
}
// 在账号安全里撤销本机后，返回鱼搭子时也不能先画上一次读到的记录。
export const buddyChatRevokedHere = () => buddyChatClose("none");

// ---- 语音：只为了把话变成输入框里的字。录完、转完都不会自己发；原声只在这一页的内存里，转完（或不要了）就丢。 ----
function buddyChatVoiceRelease(voice) {
  clearInterval(voice.guard); clearTimeout(voice.wait);
  voice.observer?.disconnect(); voice.observer = null;
  if (voice.recorder) voice.recorder.ondataavailable = voice.recorder.onstop = voice.recorder.onerror = null;
  clearInterval(voice.tick); voice.tick = 0;
  clearTimeout(voice.limit); voice.limit = 0;
  try { voice.abort?.abort(); } catch { /* 已经结束 */ }
  try { if (voice.recorder && voice.recorder.state !== "inactive") voice.recorder.stop(); } catch { /* 已经停了 */ }
  try { voice.stream?.getTracks?.().forEach(track => { track.onended = null; track.stop(); }); } catch { /* 已经放开 */ }
  voice.abort = null; voice.stream = null; voice.recorder = null; voice.chunks = []; voice.blob = null;
}
/** 结束这一段：放开话筒、丢掉原声。words 不为空就把原因留在语音那一条上，等主人点「知道了」。 */
function buddyChatVoiceEnd(words) {
  const voice = buddyChatVoice;
  if (!voice) return;
  voice.cancelled = true;
  buddyChatVoiceRelease(voice);
  if (words) Object.assign(voice, {phase: "failed", problem: words}); else buddyChatVoice = null;
  buddyChatPaint();
}
const buddyChatMicProblem = error => ({NotAllowedError: "没有话筒权限。请在浏览器里允许这个网站用话筒，再点一次。", PermissionDeniedError: "没有话筒权限。请在浏览器里允许这个网站用话筒，再点一次。",
  NotFoundError: "没找到能用的话筒。", DevicesNotFoundError: "没找到能用的话筒。", NotReadableError: "话筒正被别的应用占着，等它用完再试。",
  TrackStartError: "话筒正被别的应用占着，等它用完再试。"}[error?.name] || "话筒没打开。可以直接打字。");
function buddyChatCurrent(voice) {
  if (buddyChatVoice !== voice || voice.cancelled) return false;
  if (voice.owner !== buddyChatOwner() || voice.session !== buddyRuntime.sessionEpoch) { buddyChatRecall(); return false; }
  if (buddyChatHere() && !document.hidden &&
    buddyChatView.device === "allowed" && voice.grant === buddyChatView.grant &&
    voice.who === buddyChatView.who && voice.epoch === buddyChatView.chats[voice.who].epoch) return true;
  buddyChatVoiceEnd("");
  return false;
}
// 明确拒绝时先封住旧视图，再联网。迟到的失败只属于原录音，不能撤掉新一轮的授权。
function buddyChatVoiceDenied(voice) {
  if (!buddyChatCurrent(voice)) return false;
  buddyChatClose();
  toast("无法核实原来的聊天授权。这段录音没有保留，请重新录。", true);
  return false;
}
/** 返回网站的明确答复（拒绝时是空对象，一定对不上授权）；没问到（断网、超时、网站一时出错）返回 null。 */
async function buddyChatAsk(url, signal, checkOnly = false, viewing = {}) {
  // WebView 113 没有 AbortSignal.any。取消和超时都要管到核验正文读完为止。
  if (signal.aborted) return null;
  const request = new AbortController(), abort = () => request.abort();
  const timer = setTimeout(abort, checkOnly ? 5000 : BUDDY_CHAT_ASK_MS);
  signal.addEventListener("abort", abort, {once: true});
  try {
    const reply = await fetch(url, {credentials: "same-origin", cache: "no-store", ...(checkOnly ? {headers: {"X-Buddy-Check": "1", ...viewing}} : {}),
      signal: request.signal});
    if (reply.status >= 500 || reply.status === 408 || reply.status === 429) return null;
    return reply.ok ? (await reply.json())?.data || {} : {};
  } catch { return null; }
  finally { clearTimeout(timer); signal.removeEventListener("abort", abort); }
}
export async function buddyChatMic() {
  const view = buddyChatView, who = view.who;
  if (buddyChatVoice || !buddyChatReady()) return;
  if (!view.owner || view.owner !== buddyChatOwner() || document.hidden || !buddyChatHere()) return;
  // 别处正在录（录音库、日记话筒、碎碎念的语音）：不去抢话筒，也不打断那边。
  if (document.getElementById("rl-rec-layer") || document.querySelector(".is-recording")) { toast("别处正在录音。等那边录完，再用这里的语音。", true); return; }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder !== "function") { toast("这个浏览器录不了音，直接打字吧。", true); return; }
  buddyChatKeepDraft(); buddyChatRemember();
  const field = buddyChatRoot()?.querySelector(".buddy-chat-text");
  const voice = buddyChatVoice = {who, owner: view.owner, grant: view.grant, abort: new AbortController(),
    session: buddyRuntime.sessionEpoch, epoch: view.chats[who].epoch,
    phase: "asking", cancelled: false, chunks: [], blob: null, ms: 0, problem: "", startedAt: 0,
    from: Number.isInteger(field?.selectionStart) ? field.selectionStart : null, to: Number.isInteger(field?.selectionEnd) ? field.selectionEnd : null};
  // 手机上收起键盘：这时不能打字，键盘还会盖住录音的按钮。光标位置上面已经记下，转好后放回去。
  if (globalThis.matchMedia?.("(pointer: coarse)").matches) field?.blur?.();
  buddyChatPaint();
  // 等待开麦和转写时也看着页面，离开或退出后不等网络回话。
  voice.guard = setInterval(() => buddyChatCurrent(voice), 200);
  // 等待开麦、录音和转写期间共用页面的授权复核，上传前和收字后还要单独核对。
  buddyChatWatchAccess();
  if (globalThis.MutationObserver && document.body) {
    voice.observer = new MutationObserver(() => buddyChatCurrent(voice));
    voice.observer.observe(document.body, {childList: true, subtree: true});
  }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({audio: true}); }
  catch (error) { if (buddyChatVoice === voice && !voice.cancelled) buddyChatVoiceEnd(buddyChatMicProblem(error)); return; }
  if (!buddyChatCurrent(voice)) { // 等权限的时候已经取消、离开了：马上放开话筒
    try { stream.getTracks().forEach(track => track.stop()); } catch { /* 已经放开 */ }
    if (buddyChatVoice === voice && !voice.cancelled) buddyChatVoiceEnd("");
    return;
  }
  voice.stream = stream;
  const type = pickVoiceMimeType();
  try { voice.recorder = type ? new MediaRecorder(stream, {mimeType: type, audioBitsPerSecond: 32000}) : new MediaRecorder(stream); }
  catch { buddyChatVoiceEnd("这个浏览器录不了音，直接打字吧。"); return; }
  const recorder = voice.recorder;
  recorder.ondataavailable = event => { if (!voice.cancelled && event.data?.size > 0) voice.chunks.push(event.data); };
  recorder.onerror = () => { if (buddyChatVoice === voice) buddyChatVoiceEnd("录音出错了，这段没有保留。请重说一遍，或者直接打字。"); };
  recorder.onstop = () => {
    if (!buddyChatCurrent(voice)) return;
    if (voice.phase !== "transcribing") { buddyChatVoiceEnd("录音被打断，请重新录。"); return; }
    voice.blob = new Blob(voice.chunks, {type: recorder.mimeType || type || "audio/webm"}); voice.chunks = [];
    try { voice.stream?.getTracks?.().forEach(track => { track.onended = null; track.stop(); }); } catch { /* 已经放开 */ }
    voice.stream = null;
    void buddyChatTranscribe(voice);
  };
  // 话筒中途被收走（来电、别的应用抢占、拔了耳机）：这段不完整，不要了，说清楚。
  const cut = () => { if (buddyChatVoice === voice && voice.phase === "recording") buddyChatVoiceEnd("录音被打断了，这段没有保留。请重说一遍。"); };
  for (const track of stream.getTracks()) track.onended = cut;
  try { recorder.start(250); } catch { buddyChatVoiceEnd("录音没能开始。可以直接打字。"); return; }
  Object.assign(voice, {phase: "recording", startedAt: Date.now()});
  voice.tick = setInterval(() => {
    if (buddyChatVoice !== voice) { clearInterval(voice.tick); return; }
    if (!buddyChatHere()) { buddyChatVoiceEnd(""); return; }   // 离开了这一页
    const seconds = Math.min(55, Math.floor((Date.now() - voice.startedAt) / 1000)), clock = buddyChatRoot()?.querySelector("#buddy-chat-rec-time");
    if (clock) clock.textContent = "00:" + String(seconds).padStart(2, "0");
  }, 250);
  voice.limit = setTimeout(() => { if (buddyChatCurrent(voice)) buddyChatVoiceEnd("已到 55 秒，未上传。请重新录一段短的。"); }, BUDDY_CHAT_VOICE_MS);
  buddyChatPaint();
}
/** 说完了：停下来转成字。不发送。 */
export function buddyChatVoiceDone() {
  const voice = buddyChatVoice;
  if (!voice || voice.phase !== "recording" || !buddyChatCurrent(voice)) return;
  clearInterval(voice.tick); clearTimeout(voice.limit); voice.tick = voice.limit = 0;
  voice.ms = Math.min(BUDDY_CHAT_VOICE_MS, Math.max(1, Date.now() - voice.startedAt));
  voice.phase = "transcribing";
  buddyChatPaint();
  try { voice.recorder.stop(); } catch { buddyChatVoiceEnd("录音没能收尾，这段没有保留。"); }
}
export const buddyChatVoiceCancel = () => buddyChatVoiceEnd("");
async function buddyChatTranscribe(voice) {
  const fail = words => { if (buddyChatCurrent(voice)) buddyChatVoiceEnd(words + " 这段录音没有保留，请重新录。"); };
  if (!voice.blob?.size) { fail("没有录到声音。"); return; }
  buddyChatPaint();
  const me = buddyChatSite.me, abort = voice.abort;
  voice.wait = setTimeout(() => fail("转写超时。"), BUDDY_CHAT_VOICE_WAIT_MS);
  // 另一个设备可能刚撤销了这台。上传前和收字时都重新核实，不能用之前缓存的状态。
  // 要问到明确的「可以」才往下走。一时没问到就接着问；明确拒绝马上收起；一直问不到就放弃这一段，不上传、不收字。
  const allowed = async () => {
    for (const until = Date.now() + BUDDY_CHAT_ASK_FOR_MS; ;) {
      const data = await buddyChatAsk("/api/v1/buddy/chat" + (buddyDirect(voice.who) ? "/" + voice.who : ""), abort.signal);
      if (!buddyChatCurrent(voice)) return false;
      if (data) return data.device === "allowed" && data.grant === voice.grant && data.chats?.[voice.who]?.epoch === voice.epoch || buddyChatVoiceDenied(voice);
      if (Date.now() >= until) { fail("网络不稳，没能核实聊天授权。"); return false; }
      await new Promise(done => setTimeout(done, 1000));
      if (!buddyChatCurrent(voice)) return false;
    }
  };
  let spoken;
  try {
    if (!await allowed() || !buddyChatCurrent(voice)) return;
    const response = await fetch("/api/v1/speech/transcribe", {method: "POST", credentials: "same-origin", cache: "no-store",
      signal: abort.signal, body: voice.blob,
      headers: {Accept: "application/json", "Content-Type": voice.blob.type || "audio/webm", "X-Audio-Duration-Ms": String(voice.ms),
        "X-Buddy-Chat": "1", "X-Buddy-Grant": voice.grant, "X-Recording-Owner": me.recordingScope || "unverified",
        ...(me.publicBusiness ? {"X-Public-Business": "1"} : {"X-CSRF-Token": me.csrfToken || ""})}});
    if (!buddyChatCurrent(voice)) return;
    if (response.status === 401 || response.status === 403) { buddyChatVoiceDenied(voice); return; }
    if (!response.ok) { fail("没转成文字。"); return; }
    spoken = String((await response.json())?.data?.text || "").trim();
    if (!buddyChatCurrent(voice) || !await allowed() || !buddyChatCurrent(voice)) return;
  } catch { fail("没能完成转写，请检查网络和聊天权限。"); return; }
  if (!spoken) { fail("没听清说了什么。"); return; }
  // 转好了：原声丢掉，字放进这一位的输入框，等主人核对。到这里为止什么都没发出去。
  const who = voice.who, view = buddyChatView, field = buddyChatRoot()?.querySelector(".buddy-chat-text");
  const base = who === view.who && field ? field.value : view.drafts[who];
  const put = insertVoiceText(base, spoken, {selectionStart: voice.from, selectionEnd: voice.to});
  if (put.value.length > BUDDY_CHAT_TEXT_MAX) { fail("合起来超过 2000 字，原草稿已保留。"); return; }
  buddyChatVoiceRelease(voice);
  buddyChatVoice = null;
  view.drafts[who] = put.value; view.heard[who] = true; view.problem[who] = "";
  buddyChatRemember();
  buddyChatPaint({draft: true});
  if (who === view.who && field) { buddyChatGrow(field); try { field.focus(); field.setSelectionRange(put.cursor, put.cursor); } catch { /* 光标放不了也没关系 */ } }
  toast("已转成文字，核对后再点发送。");
}
