// 鱼搭子聊天的纯计算：每句话现在该怎么说、能不能发、两位各自的状态怎么互不串、发一句的整个过程。不碰页面、不碰网络。
// 状态只认网站回来的那几个固定代号（接单台按真实回执报的）。没有回执的不猜，认不出的代号照实说「状态不明」。
export const BUDDY_CHAT_PEOPLE = Object.freeze({
  aya: Object.freeze({name: "阿雅", tasks: "整理某几天的碎碎念（要写清哪几天）", example: "把上周的碎碎念按主题整理一下",
    old: "由原来那套一次性的整理来办，不是阿雅本人在回"}),
  erha: Object.freeze({name: "二哈", tasks: "给 V字 或 Z极客 选三个科技新闻选题", example: "帮我给 V字 选三个科技新闻选题",
    old: "走原来的选题派单，每次单独一单，不接着聊"})
});
export const BUDDY_CHAT_WHO = Object.freeze(["aya", "erha"]);
export const BUDDY_CHAT_TEXT_MAX = 2000;
export const BUDDY_CHAT_STALE_MS = 30 * 60000;
const BUDDY_CHAT_OPEN = new Set(["sending", "unsent", "queued", "taken"]);
const BUDDY_CHAT_TAGS = {progress: "进度", done: "完成", need: "要你确认", refused: "办不了"};

/** 回信开头的小标签。没标的（普通回复）不加标签，不冒充「完成」。 */
export const buddyChatTag = tag => BUDDY_CHAT_TAGS[tag] || "";

const buddyChatWhy = (why, name) => ({
  stale: "存下半小时还没被取走，这句作废了，没有送给" + name + "。",
  revoked: "发这句的设备已经撤销，这句没有送出。",
  lost: "接单台失去了这句的记录，可能已送到，结果不确定。",
  maybe: "这句可能已送到，结果不确定。请先核实，避免重复办理。",
  detached: "原来的专用对话已撤销，事情可能还在办，这里不再收它的回信。",
  nostop: "没能确认停止请求已转达，事情可能还在办。",
  over: "事情已经办完了。",
  rejected: "网站没收下回信，事情可能已经办完，请先核实。",
  closed: "这类事现在还不能在这里办，没有送给" + name + "。",
  unverified: name + "的专用对话没通过权限核对，这句没有送出。",
  toolong: "太长了，没有送出。",
  offline: name + "现在是暂停的，等了很久没恢复，这句没有送出。",
  unsent: "一直没能送进" + name + "的专用对话，这句没有送出。",
  unsure: "送的时候断了线，没法确认送到没有。为免送两遍，先停在这里。",
  timeout: name + "很久没有回信。",
  ended: name + "这一轮收工了，没有回信。",
  crashed: name + "那边运行出错了。",
  unclear: name + "那边运行出错了，原因不明。",
  quota: name + "的额度用完，等了很久没恢复。",
  approval: name + "停下来等你批准，一直没等到。请到 Orca 里打开它的对话处理。",
  withdrawn: "这句在 Orca 那边被撤掉了。",
  stopped: "已按你的请求停下。",
  scope: "阿雅要读碎碎念才能整理，这台设备还没开通「交办给阿雅」。到「设置 → 账号安全」开通后再说一遍。",
  nodate: "没写要整理哪几天。再说一遍并写上日期，比如「上周」「12月1日到7日」。",
  baddate: "日期没看懂，或者写了不止一段。再说一遍，只写一段日期。",
  toomany: "一次最多整理 31 天。缩短日期后再说一遍。",
  oversize: "这段时间的碎碎念太多，一次整理不完。缩短日期后再说一遍。",
  diary: "日记不在这里整理，只整理碎碎念。",
  open: "网站现在不登录也能看到碎碎念，为免泄露先不整理。",
  unread: "网站一直读不出来，没办成。过一会儿再说一遍。",
  tired: "AI 额度用完了，没整理。等额度恢复后再说一遍。",
  unfit: "整理了两次都没得到可靠的结果，所以没有写出来。可以缩短日期再说一遍。",
  malformed: name + "回了信，但没按要求给全结果，已自动重试 1 次仍未成功。",
  cutoff: "Orca 断线太久，收不到" + name + "的回信。连上后要是有结果会补在这里。"
}[why] || "没办成，原因不明。");
const buddyChatStage = (stage, name) => ({
  accepted: name + "已接单，正在办",
  queued: name + "已接单，排队中：前面还有一件",
  sent: "已送进" + name + "的专用对话，等回信",
  working: name + "正在办",
  "hold-quota": name + "的额度用完了，恢复后会自动接着办",
  "hold-approval": name + "停下来等你批准：请到 Orca 里打开它的对话看一眼"
}[stage] || "接单台已取走，正在安排");

/**
 * 主人的一句话现在的样子。
 * open：还没有结果（页面要接着看）；typing：对方确实在办（显示三个点）；
 * retry / cancel / stop：这时候能点的。text 为空就是不用另外说什么。
 */
export function buddyChatStatus(message, name, now = Date.now()) {
  const state = message?.state, stop = message?.kind === "stop";
  if (state === "sending") return {tone: "wait", text: "发送中…", open: true};
  if (state === "unsent") return {tone: "bad", text: message.problem || "不确定这句存没存上。", open: true, check: true};
  if (state === "queued") {
    if (now - Date.parse(message.at) > BUDDY_CHAT_STALE_MS) return {tone: "bad", text: buddyChatWhy("stale", name), retry: !stop};
    return {tone: "wait", text: "已存到网站，等接单台来取", open: true, cancel: true};
  }
  if (state === "taken") {
    const hold = String(message.stage || "").startsWith("hold-");
    return {tone: hold ? "hold" : "work", text: buddyChatStage(message.stage, name), open: true,
      typing: ["accepted", "sent", "working"].includes(message.stage), stop: !stop};
  }
  if (state === "failed") return {tone: message.why === "stopped" ? "" : "bad",
    text: buddyChatWhy(stop && message.why !== "over" ? "nostop" : message.why, name),
    retry: !stop && ["stale", "unverified", "offline", "unsent"].includes(message.why)};
  if (state === "cancelled") return {tone: "", text: "已撤回，没有送出。"};
  if (state === "done") return {tone: "", text: ""};
  return {tone: "", text: "状态不明。"};
}
export const buddyChatIsOpen = message => BUDDY_CHAT_OPEN.has(message?.state);

/** 网站上的一份（权威）加上本机还没确认发出去的几句：网站上已经有的以网站为准，本机那份丢掉。按时间排。 */
export function buddyChatMerge(messages, outbox) {
  const list = Array.isArray(messages) ? messages : [], known = new Set(list.map(row => row.id));
  const mine = (Array.isArray(outbox) ? outbox : []).filter(row => !known.has(row.id));
  return [...list, ...mine].map((row, index) => ({row, index})).sort((a, b) => Date.parse(a.row.at) - Date.parse(b.row.at) || a.index - b.index)
    .map(item => item.row);
}
/** 本机那几句里，网站已经认下来的可以丢了。 */
export const buddyChatSettled = (messages, outbox) => {
  const known = new Set((messages || []).map(row => row.id));
  return (outbox || []).filter(row => !known.has(row.id));
};

/**
 * 读回来的一份该不该用：只用比手上那份更晚发出去的请求的回话。
 * 慢的旧回话晚到（比如切到后台前发的），不会把新的盖回去。返回 true 表示用了。
 */
export function buddyChatApply(view, data, seq) {
  if (!(seq > view.applied) || !data?.chats) return false;
  const now = Date.parse(data.now);
  view.applied = seq;
  view.offset = Number.isFinite(now) ? now - Date.now() : view.offset;
  view.desk = data.desk || null; view.paused = data.paused === true;
  for (const who of BUDDY_CHAT_WHO) {
    const chat = data.chats[who] || {}, before = view.chats[who];
    // 开了新对话：往前翻出来的旧话不再接在这一屏上面。
    if (before.epoch !== (chat.epoch || 0)) { view.older[who] = []; view.olderMore[who] = null; }
    view.chats[who] = {epoch: chat.epoch || 0, more: chat.more === true, messages: Array.isArray(chat.messages) ? chat.messages : []};
    view.can[who] = typeof data.can?.[who] === "string" ? data.can[who] : "silent";
    view.outbox[who] = buddyChatSettled(view.chats[who].messages, view.outbox[who]);
  }
  return true;
}

/** 现在能不能给这一位发话。blocked 时 text 是原因；go 表示给一个「开通这台设备」的按钮。 */
export function buddyChatGate({device, can, mode, name, unreachable = false}) {
  if (device === "checking") return {blocked: true, why: "checking", text: "正在核对这台设备…"};
  if (device === "waiting" || device === "none")
    return {blocked: true, why: "device", go: true, text: "这台设备还没开通鱼搭子聊天，所以这里既不能发，也看不到以前的话。"};
  if (device !== "allowed") return {blocked: true, why: "unknown", text: "没读到这台设备开没开通，过一会儿再试。"};
  if (unreachable) return {blocked: true, why: "offline", text: "现在连不上网站。写的话留着，连上后再发。"};
  if (can === "paused") return {blocked: true, why: "paused", text: "接单台现在是暂停的，发了也没人接。写的话留着，等它恢复。"};
  if (can === "off" || mode === "off")
    return {blocked: true, why: "off", text: name + "本人的聊天还没开通，这里发不出去。原来那两类交办在下面「写进碎碎念的交办和记录」里，照旧能用。"};
  if (can) return {blocked: true, why: "silent", text: "现在联系不上接单台，发了也送不到" + name + "那里。写的话留着，过一会儿再试。"};
  return {blocked: false, why: "", text: ""};
}
/**
 * 这一位现在能办什么，说清楚。
 * all：连着本人的专用对话，说什么都只送给本人。tasks：本人的聊天没开，这里只是原来那类交办的兼容入口（另有开关，默认关着），照实写不是本人在回。
 */
export function buddyChatScope(who, mode) {
  const person = BUDDY_CHAT_PEOPLE[who];
  if (mode === "all") return "这里连着" + person.name + "本人的专用对话：可以聊天、直接交办、补充和追问。发布、删除、付款、对外发送、改权限这些，" +
    "需要等你到 Orca 里单独确认。";
  if (mode === "tasks") return person.name + "本人的聊天还没开通。这里现在只是原来交办的入口，只能办：" + person.tasks + "（" + person.old +
    "）。比如「" + person.example + "」。别的话不会送出去。";
  return person.name + "本人的聊天还没开通。";
}

/** 两句话之间要不要插一行时间：隔了十分钟以上，或者换了一天。 */
export function buddyChatTimeMark(before, at, now = Date.now()) {
  const stamp = Date.parse(at), last = Date.parse(before);
  if (!Number.isFinite(stamp) || Number.isFinite(last) && stamp - last < 600000 && buddyChatDay(last) === buddyChatDay(stamp)) return "";
  const date = new Date(stamp + 28800000), clock = String(date.getUTCHours()).padStart(2, "0") + ":" + String(date.getUTCMinutes()).padStart(2, "0");
  const gap = Math.round((Date.parse(buddyChatDay(now)) - Date.parse(buddyChatDay(stamp))) / 86400000);
  return (gap === 0 ? "今天" : gap === 1 ? "昨天" : (date.getUTCMonth() + 1) + "月" + date.getUTCDate() + "日") + "　" + clock;
}
function buddyChatDay(stamp) { return new Date(stamp + 28800000).toISOString().slice(0, 10); }

/** 这一位有没有还没看过的回信（只在这台设备上记）。 */
export const buddyChatUnread = (messages, seenAt) => (messages || []).some(row => row.role === "buddy" && (!seenAt || row.at > seenAt));

const buddyChatLost = error => error?.code === "NETWORK_UNAVAILABLE" || error?.notFromSite === true || error?.status >= 500;
/**
 * 发一句的整个过程。post 从外面传进来：页面传真接口，测试传合成的。
 * 编号在第一次发之前就定下，以后重试都用它，所以网站上永远只有一句。
 * 返回 {sent, message}（成了），或 {sent:false, keep, problem}：keep 表示这句留在本机等重试（没收到网站回话，不知道存没存上）；
 * 不 keep 的是网站明确不收，话退回输入框。
 */
export async function buddyChatSend({who, id, text, stop = null, post}) {
  const body = stop ? {id, stop} : {id, text};
  try {
    const data = await post(who, body);
    if (!data?.message || data.message.id !== id) return {sent: false, keep: true, problem: "网站回的话对不上，不确定这句存没存上。请先核对，不会发成两句。"};
    return {sent: true, message: data.message};
  } catch (error) {
    if (buddyChatLost(error)) return {sent: false, keep: true, problem: "没收到网站回话，不确定这句存没存上。请先核对，不会发成两句。"};
    if (!(error?.status >= 400)) throw error;
    return {sent: false, keep: false, code: error.code, problem: error.message || "没发出去，请稍后再试。"};
  }
}
