// 鱼搭子里的聊天：在阿雅、二哈之间切换，各聊各的。话先存到网站，由东京的接单台取走、送进各自的专用对话，回信再写回这里。
// 这一页只做三件事：把网站上那份照实画出来、替主人把话存上去（一句只存一次）、把语音先转成字放进输入框（不会自己发）。
// 聊天不进碎碎念，也不进离线队列：连不上时话留在输入框或本机，连上后由主人自己再点。
import { apiNetwork } from "../core/api.mjs";
import { e } from "../core/dom.mjs";
import { isRequestAbort, requestAbort } from "../core/requests.mjs";
import { runtime as buddyRuntime, state as buddyChatSite } from "../core/state.mjs";
import { insertVoiceText, pickVoiceMimeType } from "../core/voice-input.mjs";
import { toast } from "../ui/toast.mjs";
import { BUDDY_CHAT_PEOPLE, BUDDY_CHAT_TEXT_MAX, BUDDY_CHAT_WHO, buddyChatApply, buddyChatGate, buddyChatIsOpen, buddyChatMerge, buddyChatScope,
  buddyChatSend, buddyChatStatus, buddyChatTag, buddyChatTimeMark, buddyChatUnread } from "../fish-buddy-chat.mjs";
import { BUDDY_CHAT_DEVICES } from "./buddy-device.mjs";

const BUDDY_CHAT_HEADERS = {"X-Public-Business": "1", "X-Buddy-Chat": "1"};
const BUDDY_CHAT_VOICE_MS = 55000, BUDDY_CHAT_VOICE_WAIT_MS = 70000;
// 录音时问一次授权最多等多久；上传前、收字后一时问不到，最多接着问多久。
const BUDDY_CHAT_ASK_MS = 15000, BUDDY_CHAT_ASK_FOR_MS = 20000;
const BUDDY_CHAT_UNVERIFIED = "无法核实本次聊天授权，请重新读取。";
const buddyChatBlank = () => ({aya: {epoch: 0, more: false, messages: []}, erha: {epoch: 0, more: false, messages: []}});
const buddyChatView = {owner: null, loaded: false, grant: null, device: "checking", unreachable: false, error: "",
  applied: 0, seq: 0, offset: 0, desk: null, paused: false,
  who: "aya", chats: buddyChatBlank(), can: {aya: "silent", erha: "silent"}, outbox: {aya: [], erha: []}, drafts: {aya: "", erha: ""},
  older: {aya: [], erha: []}, olderMore: {aya: null, erha: null}, seen: {aya: "", erha: ""}, problem: {aya: "", erha: ""}, heard: {aya: false, erha: false},
  acting: new Set(), code: null, devices: [], reading: null, again: false, tries: 0};
// 聊天、设备及历史读请求只属于当前登录和本次核验。每次复核独立请求，不加入撤权前的 GET。
let buddyChatAccess = new AbortController();
// 只有已经核实的登录、授权或会话变化才使拒绝过期。单纯开始下一次读取不能抵消拒绝。
function buddyChatBound(who) {
  const view = buddyChatView, {owner, session, grant} = view, access = buddyChatAccess;
  // 对某位助手的请求仅跟随该对话，设备写入（null）跟随整台设备授权。
  const chats = who === null ? [] : (who ? [who] : BUDDY_CHAT_WHO).map(key => [key, view.chats[key].epoch]);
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
const buddyChatNow = () => Date.now() + buddyChatView.offset;
const buddyChatName = who => BUDDY_CHAT_PEOPLE[who].name;
const buddyChatPost = (who, body, more = "", grant = buddyChatView.grant) => buddyChatRequest("/buddy/chat/" + who + more,
  {method: "POST", body, headers: {...BUDDY_CHAT_HEADERS, "X-Buddy-Grant": grant || ""}}, who);
// 重开被拒只属于当时的对话。其余提示仍跟着助手和未发草稿。
const buddyChatProblem = who => buddyChatView.problem[who]?.text ?? buddyChatView.problem[who];
const buddyChatAll = who => [...buddyChatView.older[who], ...buddyChatMerge(buddyChatView.chats[who].messages, buddyChatView.outbox[who])];
const buddyChatGateNow = (who = buddyChatView.who) => buddyChatGate({device: buddyChatView.device, can: buddyChatView.can[who],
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
  if (!buddyChatView.owner || buddyChatView.owner !== buddyChatOwner()) return;
  try {
    localStorage.setItem(buddyChatKey(), JSON.stringify({who: buddyChatView.who, drafts: buddyChatView.drafts, seen: buddyChatView.seen,
      outbox: buddyChatView.outbox, heard: buddyChatView.heard}));
  } catch { /* 存不下就只留在这一页 */ }
}
function buddyChatRecall() {
  const owner = buddyChatOwner();
  if (buddyChatView.owner === owner && buddyChatView.session === buddyRuntime.sessionEpoch) return;
  buddyChatForget();
  Object.assign(buddyChatView, {session: buddyRuntime.sessionEpoch, reading: null, error: "", unreachable: false});
  if (buddyChatView.owner === owner) return;
  // 换了登录的人：上一位的东西一点不留在页面上。
  Object.assign(buddyChatView, {owner, loaded: false, grant: null, device: "checking", applied: 0, desk: null, paused: false,
    who: "aya", chats: buddyChatBlank(),
    can: {aya: "silent", erha: "silent"}, outbox: {aya: [], erha: []}, drafts: {aya: "", erha: ""}, older: {aya: [], erha: []},
    olderMore: {aya: null, erha: null}, seen: {aya: "", erha: ""}, problem: {aya: "", erha: ""}, heard: {aya: false, erha: false}, code: null, devices: []});
  buddyChatPaint({draft: true});
  if (!owner) return;
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(buddyChatKey()) || "null"); } catch { kept = null; }
  if (!kept || typeof kept !== "object") return;
  if (BUDDY_CHAT_WHO.includes(kept.who)) buddyChatView.who = kept.who;
  for (const who of BUDDY_CHAT_WHO) {
    if (typeof kept.drafts?.[who] === "string") buddyChatView.drafts[who] = kept.drafts[who];
    if (typeof kept.seen?.[who] === "string") buddyChatView.seen[who] = kept.seen[who];
    buddyChatView.heard[who] = kept.heard?.[who] === true && Boolean(buddyChatView.drafts[who]);
    // 上次关页面时还在发的：不知道存没存上，等读回网站那份再对；对不上的留着让主人点重试（还是原来的编号）。
    buddyChatView.outbox[who] = (Array.isArray(kept.outbox?.[who]) ? kept.outbox[who] : []).filter(row => typeof row?.id === "string" &&
      typeof row.text === "string" && typeof row.at === "string").map(row => ({id: row.id, role: "me", grant: row.grant || null, epoch: Number(row.epoch) || 0,
      text: row.text, at: row.at, kind: row.kind === "stop" ? "stop" : "say", ...(typeof row.target === "string" ? {target: row.target} : {}),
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
function buddyChatMine(row, who, list, now) {
  const status = buddyChatStatus(row, buddyChatName(who), now);
  // 已经请求过停、那个请求还没处理完的，不再给第二个「请求停止」。
  const stopping = list.some(other => other.kind === "stop" && other.target === row.id && !other.stopRetry && other.state !== "cancelled");
  const acts = (status.check ? buddyChatButton("buddy-chat-retry", row.id, "核对这句") : "") +
    (status.drop ? buddyChatButton("buddy-chat-drop", row.id, "放回输入框") : "") +
    (status.cancel ? buddyChatButton("buddy-chat-cancel", row.id, "撤回") : "") +
    (status.stop && !stopping ? buddyChatButton("buddy-chat-stop", row.id, "请求停止") : "");
  const line = status.text || acts ? `<p class="buddy-chat-status" data-tone="${e(status.tone)}">${e(status.text)}${
    stopping && status.open ? "（已请求停止）" : ""}${acts}</p>` : "";
  if (row.kind === "stop") {
    const aim = list.find(other => other.id === row.target), about = aim?.text ? "「" + aim.text.slice(0, 24) + (aim.text.length > 24 ? "…" : "") + "」" : "那件事";
    const said = row.state === "done" ? (aim?.why === "stopped" ? "已停下。" : "已转达，是否停下要等回信。") : status.text;
    return `<p class="buddy-chat-note" data-id="${e(row.id)}">你请求停下${e(about)}。${e(said)}${acts}</p>`;
  }
  return `<div class="buddy-chat-msg me" data-id="${e(row.id)}" data-state="${e(row.state)}"><div class="buddy-chat-bubble">${e(row.text)}</div>${line}</div>`;
}
function buddyChatTheirs(row, who) {
  const tag = buddyChatTag(row.tag);
  return `<div class="buddy-chat-msg buddy" data-id="${e(row.id)}" data-tag="${e(row.tag || "said")}"><p class="buddy-chat-from"><i aria-hidden="true"></i>${
    e(buddyChatName(who))}${tag ? `<em>${e(tag)}</em>` : ""}</p><div class="buddy-chat-bubble">${buddyChatRich(row.text)}</div></div>`;
}
function buddyChatApplyCard() {
  const view = buddyChatView, code = view.code && Date.parse(view.code.expires_at) > Date.now() ? view.code.code : "";
  const about = "<p>开通以后，这台设备可以在这里给阿雅、二哈发话，也能看到这里的聊天记录。只管这一件事：" +
    "它和「交办给阿雅」是分开的两个开通，那边的码在这里不能用，也不会让这台设备多出别的权限。随时可以撤销。</p>";
  if (view.device === "checking") return '<p class="buddy-chat-empty hdy-wait">正在核对这台设备…</p>';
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
  const view = buddyChatView, who = view.who, name = buddyChatName(who), now = buddyChatNow();
  if (view.device !== "allowed") return buddyChatApplyCard();
  if (!view.loaded) return view.error ? `<div class="buddy-chat-card"><p>${e(view.error)}</p>` +
    '<button class="btn" type="button" data-action="buddy-chat-reload">重新读取</button></div>' : '<p class="buddy-chat-empty hdy-wait">正在读取聊天…</p>';
  const list = buddyChatAll(who), more = view.olderMore[who] ?? view.chats[who].more;
  let html = more ? `<button type="button" class="btn small text buddy-chat-older" data-action="buddy-chat-older"${
    view.acting.has("older") ? " disabled" : ""}>看更早的</button>` : "", last = "", typing = false;
  if (!list.some(row => row.role !== "mark")) html += `<p class="buddy-chat-empty">${view.chats[who].epoch ? "新对话，从空白开始。" : ""}想跟${e(name)}说什么，直接说。</p>`;
  for (const row of list) {
    if (row.role === "mark") { html += '<p class="buddy-chat-mark"><span>以下是新对话</span></p>'; last = ""; continue; }
    const mark = buddyChatTimeMark(last, row.at, now);
    if (mark) html += `<p class="buddy-chat-when">${e(mark)}</p>`;
    last = row.at;
    if (row.role === "buddy") html += buddyChatTheirs(row, who);
    else { html += buddyChatMine(row, who, list, now); typing ||= row.kind !== "stop" && buddyChatStatus(row, name, now).typing === true; }
  }
  if (typing) html += `<p class="buddy-chat-typing" role="status"><span class="sr-only">${e(name)}正在办</span><i></i><i></i><i></i></p>`;
  return html;
}
function buddyChatTabs() {
  const view = buddyChatView;
  return BUDDY_CHAT_WHO.map(who => {
    const on = who === view.who, unread = !on && view.device === "allowed" && buddyChatUnread(view.chats[who].messages, view.seen[who]);
    return `<button type="button" role="tab" id="buddy-chat-tab-${who}" class="buddy-chat-tab" aria-selected="${on}" aria-controls="buddy-chat-log" ` +
      `data-action="buddy-chat-who" data-who="${who}">${e(buddyChatName(who))}${
      unread ? '<i class="buddy-chat-dot" role="img" aria-label="有新回信"></i>' : ""}</button>`;
  }).join("");
}
function buddyChatFoot() {
  const view = buddyChatView, who = view.who, gate = buddyChatGateNow(who);
  if (view.device !== "allowed" || !view.loaded) return "";
  const scope = gate.blocked ? `<p class="buddy-gate" role="status" data-why="${e(gate.why)}">${e(gate.text)}</p>` :
    `<p class="buddy-chat-scope">${e(buddyChatScope(who, view.desk?.on?.[who]))}</p>`;
  const stale = view.error && !view.unreachable ? `<p class="buddy-hint" role="status">刚才没读到最新的：${e(view.error)}</p>` : "";
  const heard = view.heard[who] ? '<p class="buddy-chat-heard" role="status">这份草稿还没有发出。请核对文字，再点发送。</p>' : "";
  return scope + stale + heard;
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
function buddyChatDevices() {
  const view = buddyChatView;
  if (view.device !== "allowed" || !view.devices.length) return "";
  const rows = view.devices.map(row => `<li><span>${e(row.label)}${row.current ? "（这台）" : ""}</span><button type="button" class="btn small danger" ` +
    `data-action="buddy-chat-revoke" data-id="${e(row.id)}"${view.acting.has(row.id) ? " disabled" : ""}>撤销</button></li>`).join("");
  return `<details class="buddy-chat-devices"${view.devicesOpen ? " open" : ""}><summary>开通了聊天的设备（上次查到 ${view.devices.length} 台）</summary>` +
    `<p class="buddy-hint">撤销后那台设备马上不能发话、` +
    `也看不到聊天记录；未提交投递的话会作废，已提交的可能已经送到，无法撤回。这里只管聊天，不影响「交办给阿雅」的开通。</p><ul>${rows}</ul></details>`;
}
const buddyChatMicIcon = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg>';
/** 整块聊天。打开开关（网站已配两把独立公钥）才有；没开时鱼搭子页面和原来一样。 */
export function renderBuddyChat({enter = false} = {}) {
  buddyChatRecall();
  if (enter) buddyChatEnter();
  const view = buddyChatView, who = view.who, usable = buddyChatReady();
  return `<section class="buddy-chat" id="buddy-chat" data-who="${who}" aria-label="和阿雅、二哈聊天">
<div class="buddy-chat-head"><div class="buddy-chat-tabs" id="buddy-chat-tabs" role="tablist" aria-label="和谁聊">${buddyChatTabs()}</div>
<button type="button" class="btn small text" id="buddy-chat-new" data-action="buddy-chat-new"${usable ? "" : " hidden"}>新对话</button></div>
<div class="buddy-chat-log" id="buddy-chat-log" role="log" aria-live="polite" aria-relevant="additions" aria-labelledby="buddy-chat-tab-${who}" tabindex="0">${
    buddyChatLog()}</div>
<div class="buddy-chat-foot" id="buddy-chat-foot">${buddyChatFoot()}</div>
<form id="buddy-chat-form" class="buddy-chat-compose" data-who="${who}" novalidate${usable ? "" : " hidden"}>
<div class="buddy-chat-voice" id="buddy-chat-voice"${buddyChatVoice ? "" : " hidden"}>${buddyChatVoiceBar()}</div>
<div class="buddy-chat-row"><textarea class="buddy-chat-text" name="text" rows="1" maxlength="${BUDDY_CHAT_TEXT_MAX}"${usable ? "" : " readonly"} ` +
    `aria-label="跟${e(buddyChatName(who))}说的话" ` +
    `placeholder="跟${e(buddyChatName(who))}说…">${e(view.drafts[who])}</textarea>
<button type="button" class="buddy-chat-mic" data-action="buddy-chat-mic"${usable ? "" : " disabled"}
 aria-label="语音输入：先转成字，核对后再发" title="语音输入：先转成字，核对后再发">${buddyChatMicIcon}</button>
<button type="submit" class="buddy-chat-send"${usable ? "" : " disabled"}>发送</button></div>
<p class="form-message" id="buddy-chat-problem" role="alert">${e(buddyChatProblem(who))}</p></form>
<div id="buddy-chat-devices">${buddyChatDevices()}</div></section>`;
}
function buddyChatSet(root, id, html) {
  const node = root.querySelector("#" + id);
  if (!node || node.buddyChatHtml === html) return false;
  const open = node.querySelector("details")?.open === true;   // 展开着的（设备列表）重画后还展开着
  node.innerHTML = html; node.buddyChatHtml = html;
  if (open) node.querySelector("details")?.setAttribute("open", "");
  return true;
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
  // 这一位的回信正摆在眼前：记成看过了。
  if (usable && view.loaded && !document.hidden) {
    const lastSeen = view.chats[who].messages.filter(row => row.role === "buddy").at(-1)?.at;
    if (lastSeen && lastSeen > view.seen[who]) { view.seen[who] = lastSeen; buddyChatRemember(); }
  }
  root.dataset.who = who;
  buddyChatSet(root, "buddy-chat-tabs", buddyChatTabs());
  if (buddyChatSet(root, "buddy-chat-log", buddyChatLog()) && log) log.scrollTop = bottom || stuck ? log.scrollHeight : Math.max(0, log.scrollHeight - below);
  else if (bottom && log) log.scrollTop = log.scrollHeight;
  log?.setAttribute("aria-labelledby", "buddy-chat-tab-" + who);
  buddyChatSet(root, "buddy-chat-foot", buddyChatFoot());
  buddyChatSet(root, "buddy-chat-devices", buddyChatDevices());
  const bar = root.querySelector("#buddy-chat-voice");
  let turned = false;
  if (bar) { bar.hidden = !voice; turned = buddyChatSet(root, "buddy-chat-voice", buddyChatVoiceBar()) && Boolean(voice); }
  const fresh = root.querySelector("#buddy-chat-new");
  if (fresh) { fresh.hidden = !usable; fresh.disabled = Boolean(voice) || view.acting.has("new") || !view.loaded; }
  if (!form || !field) return;
  form.hidden = !usable; form.dataset.who = who;
  if (draft && field.value !== view.drafts[who]) { field.value = view.drafts[who]; buddyChatGrow(field); }
  field.placeholder = "跟" + buddyChatName(who) + "说…"; field.setAttribute("aria-label", "跟" + buddyChatName(who) + "说的话");
  field.readOnly = !usable || Boolean(voice);
  const send = form.querySelector(".buddy-chat-send"), mic = form.querySelector(".buddy-chat-mic");
  if (send) send.disabled = gate.blocked || Boolean(voice) || !view.loaded;
  if (mic) { mic.disabled = !usable || Boolean(voice); mic.classList.toggle("is-on", voice?.phase === "recording"); }
  const problem = form.querySelector("#buddy-chat-problem");
  if (problem && problem.textContent !== buddyChatProblem(who)) problem.textContent = buddyChatProblem(who);
  if (turned) buddyChatVoiceShow();
}
// 手机上语音这一条一展开，按钮可能正好落到底栏后面：滚到看得见的地方，让开多少写在 workbench.css 的 scroll-margin。
// 只在语音换了一步、手机横过来时滚一次，录着音自己往上翻聊天时不拽回来。先照顾整个输入区，放不下时保语音这一条。
function buddyChatVoiceShow() {
  const root = buddyChatRoot();
  if (!root || !buddyChatVoice) return;
  for (const part of ["#buddy-chat-form", "#buddy-chat-voice"]) root.querySelector(part)?.scrollIntoView?.({block: "nearest"});
}
function buddyChatGrow(field) {
  field.style.height = "auto";
  field.style.height = Math.min(160, Math.max(40, field.scrollHeight)) + "px";
}
function buddyChatKeepDraft() {
  const field = buddyChatRoot()?.querySelector(".buddy-chat-text");
  if (field && buddyChatView.owner === buddyChatOwner()) buddyChatView.drafts[buddyChatView.who] = field.value;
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
  Object.assign(buddyChatView, {device, unreachable: false, error: device === "unknown" ? BUDDY_CHAT_UNVERIFIED : ""});
  buddyChatPaint();
  if (device === "checking") void loadBuddyChat().catch(() => {});
}
// 每次重新进页面，组装第一帧之前就清掉旧记录和在途请求。两位各自的草稿和未确认的发送编号留在本机。
function buddyChatEnter() {
  if (buddyChatReady()) { buddyChatKeepDraft(); buddyChatRemember(); }
  buddyChatForget();
  Object.assign(buddyChatView, {reading: null, error: "", unreachable: false, again: false, tries: 0});
}
/** 这台设备不能看了（没开通、撤销了、退出了）：页面上已经读到的聊天记录马上清掉。自己没发出去的草稿是本机的，留着。 */
function buddyChatForget() {
  clearTimeout(buddyChatTimer); buddyChatTimer = 0;
  clearTimeout(buddyChatAccessTimer); buddyChatAccessTimer = 0;
  buddyChatAccess.abort();
  buddyChatAccess = new AbortController();
  Object.assign(buddyChatView, {device: "checking", loaded: false, grant: null, checkingGrant: null, desk: null, paused: false,
    acting: new Set(), devicesOpen: false,
    can: {aya: "silent", erha: "silent"}, chats: buddyChatBlank(), older: {aya: [], erha: []}, olderMore: {aya: null, erha: null}, devices: []});
  buddyChatVoiceEnd("");
  buddyChatPaint();
}
async function buddyChatRead() {
  const view = buddyChatView, seq = ++view.seq, current = buddyChatBound();
  view.again = false;
  try {
    const data = await buddyChatRequest("/buddy/chat");
    if (!current()) return;
    if (!data?.grant || data.device !== "allowed" || !data.chats) {
      buddyChatClose("unknown");
      return;
    }
    if (seq !== view.seq) return;
    if (!view.grant && view.checkingGrant && view.checkingGrant !== data.grant) { buddyChatClose(); return; }
    if (view.grant && data.grant !== view.grant) buddyChatForget();
    if (!buddyChatApply(view, data, seq)) return;
    for (const who of BUDDY_CHAT_WHO) {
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
/** 聊天与概览独立读取。读聊天记录卡住时，授权复核仍按时开始。 */
export async function loadBuddyChat() {
  buddyChatRecall();
  if (!buddyChatRoot()) return;
  const reading = buddyChatView.reading = buddyChatRead();
  buddyChatWatchAccess();
  try {
    await reading;
    if (buddyChatView.reading !== reading) return;
    if (buddyChatView.owner !== buddyChatOwner() || buddyChatView.session !== buddyRuntime.sessionEpoch) { buddyChatRecall(); return; }
  } finally { if (buddyChatView.reading === reading) buddyChatView.reading = null; }
  buddyChatPaint({draft: !buddyChatRoot()?.querySelector(".buddy-chat-text")?.matches(":focus")});
  buddyChatWatch();
  buddyChatWatchAccess();
  if (!buddyChatListening && globalThis.document?.addEventListener) {
    buddyChatListening = true;
    document.addEventListener("visibilitychange", buddyChatVisible);
    document.addEventListener("input", buddyChatTyped);
    document.addEventListener("keydown", buddyChatKeydown);
    document.addEventListener("toggle", buddyChatToggled, true);
    globalThis.addEventListener?.("online", () => {
      if (buddyChatHere() && !document.hidden && buddyChatView.device === "unknown") void loadBuddyChat().catch(() => {});
    });
    globalThis.addEventListener?.("pagehide", () => buddyChatVoiceEnd(""));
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
  if (buddyChatAccessTimer || !buddyChatHere() || document.hidden || !watching()) return;
  buddyChatAccessTimer = setTimeout(async () => {
    buddyChatAccessTimer = 0;
    if (!buddyChatHere() || document.hidden || !watching()) return;
    buddyChatWatchAccess();
    // 首次读取还没有 grant。每次进页面、撤销、换授权都会中止旧 signal。
    const signal = buddyChatAccess.signal, current = () => !signal.aborted && watching();
    const check = async (path, key) => {
      if (!current() || !buddyChatHere() || document.hidden) return;
      const data = await buddyChatAsk("/api/v1" + path, signal, true);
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
  }, 2000);
}
// 有话没办完时几秒看一次（越久越稀）；没事时 20 秒一次；等开通码时 5 秒一次。切到后台、离开这一页就停。
// 只因一时没连上而没读到的（again），5、10、20 秒地自己再试；网站明确拒绝的不自动试。
function buddyChatWatch() {
  clearTimeout(buddyChatTimer); buddyChatTimer = 0;
  if (!buddyChatHere()) return;
  const view = buddyChatView, now = buddyChatNow();
  const open = BUDDY_CHAT_WHO.flatMap(who => view.chats[who].messages.filter(buddyChatIsOpen)).map(row => now - Date.parse(row.at));
  const oldest = open.length ? Math.max(...open) : -1;
  view.tries = view.again ? view.tries + 1 : 0;
  const delay = view.device === "waiting" ? (view.code ? 5000 : 0) :
    view.device !== "allowed" ? (view.again ? Math.min(20000, 2500 * 2 ** view.tries) : 0) :
    oldest < 0 ? 20000 : oldest < 120000 ? 3000 : oldest < 600000 ? 6000 : 15000;
  if (!delay) return;
  buddyChatTimer = setTimeout(async () => {
    buddyChatTimer = 0;
    if (!buddyChatHere()) return;
    if (document.hidden || buddyChatView.reading) { buddyChatWatch(); return; }
    try { await loadBuddyChat(); } catch { buddyChatWatch(); }
  }, delay);
}
function buddyChatVisible() {
  if (!buddyChatHere()) { buddyChatVoiceEnd(""); return; }
  // 切到后台：正在录的不留着偷偷接着录，这段不要了，说清楚。
  if (document.hidden) { buddyChatVoiceEnd("切到后台了，这段录音没有保留。"); return; }
  if (buddyChatReady() || buddyChatView.device === "checking") buddyChatEnter();
  buddyChatPaint();
  buddyChatWatchAccess();
  if (!buddyChatView.reading) void loadBuddyChat().catch(() => {});
}
// 展开设备清单时现读一遍：别的设备是后来才开通的，也要列得出来、撤得掉。
function buddyChatToggled(event) {
  const box = event.target;
  if (!box?.classList?.contains("buddy-chat-devices") || !buddyChatRoot()?.contains(box)) return;
  const opened = box.open === true, was = buddyChatView.devicesOpen === true;
  buddyChatView.devicesOpen = opened;
  if (opened && !was) void buddyChatDevice();
}
function buddyChatTyped(event) {
  const field = event.target;
  if (!buddyChatReady() || !field?.classList?.contains("buddy-chat-text") || !buddyChatRoot()?.contains(field)) return;
  const who = buddyChatView.who;
  buddyChatView.drafts[who] = field.value;
  const emptied = !field.value && buddyChatView.heard[who], problem = Boolean(buddyChatView.problem[who]);
  if (emptied) buddyChatView.heard[who] = false;
  if (problem) buddyChatView.problem[who] = "";
  if (emptied || problem) buddyChatPaint();
  buddyChatGrow(field); buddyChatRemember();
}
// 电脑上回车就发，Shift+回车换行；手机上回车是换行，点「发送」才发。输入法选字时的回车不算。
function buddyChatKeydown(event) {
  const field = event.target;
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229 || !field?.classList?.contains("buddy-chat-text")) return;
  if (buddyChatView.heard[buddyChatView.who]) return; // 语音转好的字只在点「发送」时发。
  if (!(event.ctrlKey || event.metaKey) && globalThis.matchMedia?.("(pointer: coarse)").matches) return;
  event.preventDefault();
  field.form?.requestSubmit?.();
}

// ---- 点 ----
export function buddyChatChoose(who) {
  const view = buddyChatView;
  if (!BUDDY_CHAT_WHO.includes(who) || who === view.who || view.owner !== buddyChatOwner()) return;
  buddyChatVoiceEnd("");
  buddyChatKeepDraft();
  view.who = who;
  buddyChatRemember();
  buddyChatPaint({bottom: true, draft: true});
  buddyChatRoot()?.querySelector(".buddy-chat-text")?.focus?.({preventScroll: true});
}
/** 把一句存到网站。row 是本机那一份（编号早就定好了）；回来以后只动它自己那一位的那一句，换没换人都不会落到别处。 */
async function buddyChatDeliver(who, row) {
  const view = buddyChatView, owner = view.owner, current = buddyChatBound(who);
  if (!owner || !buddyChatReady()) return;
  if (!row.grant || row.grant !== view.grant) return;
  Object.assign(row, {state: "sending", problem: ""});
  buddyChatRemember(); buddyChatPaint({bottom: who === view.who});
  let done;
  try {
    done = await buddyChatSend({who, id: row.id, text: row.text, stop: row.kind === "stop" ? row.target : null,
      post: (person, body) => buddyChatPost(person, {...body, epoch: row.epoch}, "", row.grant)});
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
      done.code === "CHAT_BUSY" ? "原稿已保留。上次发送时网站提示“" + done.problem + "”。" : done.problem;
    if (buddyChatDenied(done)) {
      buddyChatPaint({draft: who === view.who});
      buddyChatClose();
      return;
    }
  }
  buddyChatRemember();
  buddyChatPaint({bottom: who === view.who && done.sent, draft: who === view.who && !done.sent && !done.keep});
  if (done.sent || !done.keep) void loadBuddyChat().catch(() => {}); else buddyChatWatch();
}
/** 新的一句：编号在这里定下，之后不管重试几次都用它。 */
const buddyChatDraftRow = (who, more) => ({id: crypto.randomUUID(), role: "me", grant: buddyChatView.grant, epoch: buddyChatView.chats[who].epoch,
  at: new Date(buddyChatNow()).toISOString(), state: "sending", ...more});
export async function submitBuddyChat({form}) {
  const view = buddyChatView, who = view.who, field = form.querySelector(".buddy-chat-text");
  if (form.dataset.who !== who || !field || buddyChatVoice || !buddyChatReady()) return;
  const text = field.value.replace(/\r\n?/g, "\n").trim(), gate = buddyChatGateNow(who);
  if (!text) { field.focus(); return; }
  if (gate.blocked) { view.problem[who] = gate.text; buddyChatPaint(); return; }
  const row = buddyChatDraftRow(who, {text, kind: "say", heard: view.heard[who]});
  view.outbox[who].push(row);
  Object.assign(view.drafts, {[who]: ""}); view.heard[who] = false; view.problem[who] = "";
  field.value = ""; buddyChatGrow(field);
  await buddyChatDeliver(who, row);
}
const buddyChatFind = id => {
  if (!buddyChatReady()) return null;
  for (const who of BUDDY_CHAT_WHO) { const row = buddyChatAll(who).find(item => item.id === id); if (row) return {who, row}; }
  return null;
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
  const text = view.drafts[who], heard = view.heard[who];
  if (swap || !text) {
    view.drafts[who] = row.text;
    view.heard[who] = row.heard === true;
    if (text) Object.assign(row, {text, heard});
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
export const buddyChatCancel = id => buddyChatActing(id, async () => {
  const found = buddyChatFind(id), view = buddyChatView;
  if (!found || found.row.state !== "queued" || found.who !== view.who) return;
  const current = buddyChatBound(found.who);
  try {
    await buddyChatPost(found.who, {id}, "/cancel");
    if (!current()) return;
    if (found.row.kind !== "stop") {
      const row = buddyChatDraftRow(found.who, {text: found.row.text, kind: "say", heard: true});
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
  if (buddyChatAll(who).some(row => row.kind === "stop" && row.target === id && !row.stopRetry && row.state !== "cancelled")) return;
  const row = buddyChatDraftRow(who, {text: "", kind: "stop", target: id});
  view.outbox[who].push(row);
  void buddyChatDeliver(who, row);
}
export const buddyChatNew = () => buddyChatActing("new", async () => {
  const view = buddyChatView, who = view.who, name = buddyChatName(who);
  if (buddyChatVoice || !buddyChatReady()) return;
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
  const view = buddyChatView, who = view.who, current = buddyChatBound(who);
  if (!buddyChatReady()) return;
  const before = buddyChatAll(who)[0]?.at || new Date(buddyChatNow()).toISOString();
  const data = await buddyChatRequest("/buddy/chat?who=" + who + "&before=" + encodeURIComponent(before), {}, who);
  if (!current()) return;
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
export const reloadBuddyChat = () => loadBuddyChat();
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
async function buddyChatAsk(url, signal, checkOnly = false) {
  try {
    const reply = await fetch(url, {credentials: "same-origin", cache: "no-store", ...(checkOnly ? {headers: {"X-Buddy-Check": "1"}} : {}),
      signal: AbortSignal.any([signal, AbortSignal.timeout(checkOnly ? 5000 : BUDDY_CHAT_ASK_MS)])});
    if (reply.status >= 500 || reply.status === 408 || reply.status === 429) return null;
    return reply.ok ? (await reply.json())?.data || {} : {};
  } catch { return null; }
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
      const data = await buddyChatAsk("/api/v1/buddy/chat", abort.signal);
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
