// 鱼搭子聊天的纯计算：每句话现在该怎么说、能不能发、两位各自的状态怎么互不串、发一句的整个过程。不碰页面、不碰网络。
// 状态只认网站回来的那几个固定代号（接单台按真实回执报的）。没有回执的不猜，认不出的代号照实说「状态不明」。
export const BUDDY_CLI = Object.freeze({
  "cli-astra": "Codex · GPT-6.3 Astra", "cli-sol": "Codex · GPT-6.2 Sol",
  "cli-opus": "Claude · Opus", "cli-sonnet": "Claude · Sonnet",
  "cli-neon": "反重力 · Gemini Neon", "cli-carbon": "反重力 · Gemini Carbon"
});
export const BUDDY_AGENTS = Object.freeze({"agent-aya": "aya", "agent-erha": "erha", "agent-shutong": "shutong"});
// 顶栏上的三位。小书童没有自己的 Orca 主聊天，要动手的事转给另外两位。
export const BUDDY_FACES = Object.freeze(["aya", "erha", "shutong"]);
/** 东京的前台在不在线：三位都报到了才算，原来只有两位的固定助手不算。 */
export const buddyFront = agents => Boolean(agents?.["agent-shutong"]);
export const BUDDY_EFFORT = Object.freeze({low: "低", medium: "中", high: "高", xhigh: "极高"});
// 主聊天由 Orca 报出实际组合，和固定助手可选的档位分开。
export const BUDDY_HOME_EFFORT = Object.freeze({...BUDDY_EFFORT, max: "最高", persistent: "持续"});
export const buddyAgent = who => Object.hasOwn(BUDDY_AGENTS, who);
export const buddyDirect = who => buddyAgent(who) || Object.hasOwn(BUDDY_CLI, who);
export const buddyChatSelection = (model, effort) => typeof model === "string" && typeof effort === "string" &&
  Object.hasOwn(BUDDY_CLI, model) && Object.hasOwn(BUDDY_EFFORT, effort) ?
  {model, effort} : null;
export function buddyAgentOptions(agents, who) {
  if (!buddyAgent(who)) return [];
  return Object.keys(BUDDY_CLI).flatMap(model => {
    const levels = agents?.[who]?.[model];
    return Array.isArray(levels) ? Object.keys(BUDDY_EFFORT).filter(effort => levels.includes(effort)).map(effort => ({model, effort})) : [];
  });
}
export const BUDDY_CHAT_PEOPLE = Object.freeze({
  ...Object.fromEntries(Object.entries(BUDDY_CLI).map(([key, name]) => [key, Object.freeze({name})])),
  "agent-aya": Object.freeze({name: "阿雅"}), "agent-erha": Object.freeze({name: "二哈"}),
  "agent-shutong": Object.freeze({name: "小书童"}), shutong: Object.freeze({name: "小书童"}),
  aya: Object.freeze({name: "阿雅"}), erha: Object.freeze({name: "二哈"})
});
export const BUDDY_CHAT_WHO = Object.freeze(["aya", "erha"]);
export const BUDDY_CHAT_TEXT_MAX = 2000;
export const BUDDY_CHAT_STALE_MS = 30 * 60000;
const BUDDY_CHAT_OPEN = new Set(["sending", "unsent", "queued", "taken"]);
const BUDDY_CHAT_TAGS = {progress: "进度", done: "完成", need: "要你确认", refused: "办不了"};

/** 回信开头的小标签。没标的（普通回复）不加标签，不冒充「完成」。 */
export const buddyChatTag = tag => BUDDY_CHAT_TAGS[tag] || "";

// 没转成的几种原因。只有网站确认排进了那边的主聊天，才说转给了谁。
const BUDDY_HAND_WHY = {"hand-paused": "接单台现在是暂停的", "hand-silent": "现在联系不上接单台", "hand-off": "那边的主聊天没打开",
  "hand-busy": "那边排队的已经满了，或者对话刚换过"};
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
  "cli-login": name + "需要重新登录。这句没有交给其他模型。",
  "cli-unavailable": name + "暂时不可用，可以稍后再试。",
  "cli-long": "回复太长，请试着分段提问。",
  "cli-quota": name + "暂时没有可用额度，可切换模型继续聊。",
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
  committed: "已提交投递，可能已经送到，无法撤回",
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
  if (message?.want && message.state === "failed" && BUDDY_HAND_WHY[message.why])
    return {tone: "bad", text: "没转给" + BUDDY_CHAT_PEOPLE[message.want].name + "：" + BUDDY_HAND_WHY[message.why] + "。这件事还没人办。", hand: [message.want]};
  if (message?.front && state === "failed") {
    const reason = {
      "cli-quota": "的额度用完了，这句没有答，也没有改用收费的。可在上方换模型。",
      "cli-login": "的模型登录失效，请在上方换模型或稍后再试。",
      "cli-unavailable": "的模型暂时连不上，请在上方换模型或稍后再试。",
      timeout: "等回复超时了。请先核对回执，避免重复办事。",
      crashed: "的快聊中断了。请先核对回执，避免重复办事。"
    };
    if (Object.hasOwn(reason, message.why)) return {tone: "bad", text: name + reason[message.why], refresh: true};
  }
  if (state === "draft") return {tone: "wait", text: "草稿已单独保留，放回时会保留正在写的另一份。", drop: true};
  if (state === "sending") return {tone: "wait", text: "发送中…", open: true};
  if (state === "unsent") return {tone: "bad", text: message.problem || "不确定这句存没存上。", open: true, check: true};
  if (state === "queued") {
    if (now - Date.parse(message.at) > BUDDY_CHAT_STALE_MS) return {tone: "bad", text: "状态可能已变化，请刷新核对，避免重复办理。", open: true, retry: false};
    return {tone: "wait", text: "已存到网站，等接单台来取", open: true, cancel: true};
  }
  if (state === "taken") {
    const hold = String(message.stage || "").startsWith("hold-");
    return {tone: hold ? "hold" : "work", text: buddyChatStage(message.stage, name), open: true,
      typing: ["accepted", "sent", "working"].includes(message.stage), stop: !stop};
  }
  if (state === "failed") return {tone: message.why === "stopped" ? "" : "bad",
    text: buddyChatWhy(stop && message.why !== "over" ? "nostop" : message.why, name),
    retry: false};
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

/** 前台聊天里，已经转进主聊天的那句现在怎样了。只照主聊天那边的状态说。 */
export function buddyHandLine(row, who) {
  if (!row?.via || row.role !== "me" || row.kind === "stop") return "";
  const name = BUDDY_CHAT_PEOPLE[row.via].name, from = row.by && row.by !== who ? "从" + BUDDY_CHAT_PEOPLE[row.by].name + "那里转来 · " : "";
  if (row.state === "queued") return from + (row.by ? "已转给" + name + "，等它接单" : "等" + name + "接单");
  if (row.state === "taken") return from + buddyChatStage(row.stage, name) + "，进度和回复会显示在这里";
  return from ? from.slice(0, -3) : "";
}

/** 只有本人对话的完整快照能启用主聊天。直连的 desk 只描述它自己。 */
function buddyHomeSnapshot(data, previous) {
  const home = {};
  for (const who of BUDDY_CHAT_WHO) {
    const info = data.home?.[who];
    if (!data.chats[who] || data.paused || data.can?.[who] !== "" || data.desk?.on?.[who] !== "all" ||
        typeof info?.version !== "string" || !info.version) continue;
    const options = [];
    for (const pair of Array.isArray(info.options) ? info.options : []) {
      const {model, effort} = pair || {};
      if (typeof model !== "string" || !model.trim() || typeof effort !== "string" ||
          (effort && !Object.hasOwn(BUDDY_HOME_EFFORT, effort))) continue;
      if (!options.some(item => item.model === model && item.effort === effort)) options.push({model, effort});
    }
    const old = previous?.[who], epoch = data.chats[who].epoch || 0;
    const route = typeof info.route === "string" && /^[0-9a-f]{32}$/.test(info.route) ? info.route : undefined;
    home[who] = {epoch, ...(route ? {route} : {}), version: info.version, revision: info.revision, history: info.history === true,
      busy: typeof info.busy === "boolean" ? info.busy : null, options,
      provider: typeof info.provider === "string" ? info.provider : "", model: typeof info.model === "string" ? info.model : "",
      effort: typeof info.effort === "string" && Object.hasOwn(BUDDY_HOME_EFFORT, info.effort) ? info.effort : "",
      // 同一主聊天也可能撤回原话。新修订一到先收起旧文，等这一版的读取确认。
      recent: info.history === true && old?.history && old.route === route && old.version === info.version &&
        old.epoch === epoch && old.revision === info.revision ? old.recent : null};
  }
  return home;
}

/** 只合并到显示列表，不参与网站的翻页、待发核对和转交。相同编号以网站为准。 */
export function buddyHomeTimeline(rows, recent) {
  if (!recent?.messages?.length) return rows;
  const ids = new Set(rows.map(row => row.id)), extra = [];
  for (const row of recent.messages) {
    if (typeof row?.id !== "string" || !row.id || ids.has(row.id) || row.epoch !== 0 || row.state !== "done" ||
        !["me", "buddy"].includes(row.role) || typeof row.text !== "string" || !Number.isFinite(Date.parse(row.at))) continue;
    ids.add(row.id);
    extra.push({id: row.id, at: row.at, role: row.role, text: row.text, state: "done", tag: row.tag, fromHome: true});
  }
  return buddyChatMerge(rows, extra);
}

// 同一授权、同一轮的旧快照不能把终态改回排队。正式回信或转进主聊天时，采用整屏里的完整记录。
function buddyKeepReceipts(previous, messages) {
  const keep = new Set();
  for (const row of previous) {
    if (!row.cli || row.role !== "me" || !["done", "failed", "cancelled"].includes(row.state)) continue;
    const next = messages.find(item => item.id === row.id);
    if (next ? next.cli && !next.via && ["queued", "taken"].includes(next.state) : row.receipt) {
      keep.add(row.id);
      keep.add(row.id + ":answer");
    }
  }
  if (!keep.size) return messages;
  return buddyChatMerge(messages.filter(row => !keep.has(row.id)), previous.filter(row => keep.has(row.id)));
}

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
  view.tag = typeof data.tag === "string" ? data.tag : "";
  if (!buddyDirect(data.model)) view.home = buddyHomeSnapshot(data, view.home);
  if (!Object.hasOwn(BUDDY_CLI, data.model)) view.agents = data.agents || {};
  view.agentActivity = buddyAgent(data.model) ? data.agentActivity || {} : {};
  // 前台那一屏顺带说两边主聊天能不能送、哪一位有新回信。别的快照没有这两样，保留上次的。
  if (data.mains) { view.mains = data.mains; view.news = data.news || {}; }
  for (const who of buddyDirect(data.model) ? [data.model] : BUDDY_CHAT_WHO) {
    const chat = data.chats[who] || {}, before = view.chats[who];
    // 开了新对话：往前翻出来的旧话不再接在这一屏上面。
    if (before.epoch !== (chat.epoch || 0)) { view.older[who] = []; view.olderMore[who] = null; }
    const rows = Array.isArray(chat.messages) ? chat.messages : [];
    const same = buddyAgent(who) && view.grant && view.grant === data.grant && before.epoch === (chat.epoch || 0);
    const messages = same ? buddyKeepReceipts(before.messages, rows) : rows;
    if (messages !== rows) view.tag = "";
    view.chats[who] = {epoch: chat.epoch || 0, more: chat.more === true, messages};
    view.can[who] = typeof data.can?.[who] === "string" ? data.can[who] : "silent";
    view.outbox[who] = buddyChatSettled(view.chats[who].messages, view.outbox[who]);
  }
  return true;
}

/**
 * 网站说「和你手上那份一样」：只有它说的就是手上这份时才算数，聊天原样留着，只更新时间。
 * 返回 true 用了；返回 false 就要把手上的版本号丢掉、整份重读。
 */
export function buddyChatSame(view, data, seq) {
  if (!(seq > view.applied) || !view.tag || data?.tag !== view.tag || data.grant !== view.grant) return false;
  const now = Date.parse(data.now);
  view.applied = seq;
  view.offset = Number.isFinite(now) ? now - Date.now() : view.offset;
  return true;
}

/** 现在能不能给这一位发话。blocked 时 text 是原因；go 表示给一个「开通这台设备」的按钮。 */
export function buddyChatGate({device, can, mode, name, unreachable = false}) {
  if (device === "checking") return {blocked: true, why: "checking", text: "正在核对这台设备…"};
  if (device === "waiting" || device === "none")
    return {blocked: true, why: "device", go: true, text: "这台设备还没开通鱼搭子聊天，所以这里既不能发，也看不到以前的话。"};
  if (device !== "allowed") return {blocked: true, why: "unknown", text: "没读到这台设备开没开通，过一会儿再试。"};
  if (unreachable) return {blocked: true, why: "offline", text: "现在连不上网站。写的话留着，连上后再发。"};
  if (can === "agent-option") return {blocked: true, why: "off", text: "原来的模型或强度暂不可用，请重新选择。"};
  if (can === "cli-offline") return {blocked: true, why: "off", text: name + "暂时没连上，草稿已保留。"};
  if (can === "paused") return {blocked: true, why: "paused", text: "接单台现在是暂停的，发了也没人接。写的话留着，等它恢复。"};
  // 接单台没来过（或太久没来）时，开没开通根本不知道，先说联系不上，别错怪成没开通。
  if (can && can !== "off") return {blocked: true, why: "silent", text: "现在联系不上接单台，发了也送不到" + name + "那里。写的话留着，过一会儿再试。"};
  if (can || mode !== "all")
    return {blocked: true, why: "off", text: name + "本人的聊天还没开通，这里发不出去。原来那两类交办在右上角「⋯」的「碎碎念交办记录」里，照旧能用。"};
  return {blocked: false, why: "", text: ""};
}
export function buddyChatScope(who, mode, front = false) {
  const person = BUDDY_CHAT_PEOPLE[who];
  if (front) return who === "agent-shutong" ?
    "小书童自己能办：查过去的资料、记住或忘掉、记待办和碎碎念、找书存书、整理摘抄。改网站转给阿雅，写文章转给二哈。忘掉之前会先问你。" :
    "平常聊天" + person.name + "直接回。要动手的事把你的原话转进它的主聊天，进度和结果回到这里。发布、删除、付款、对外发送、改权限仍先问你。";
  if (buddyAgent(who)) return "切换模型从下一条消息生效。同一助手最多参考当前对话最近 48 轮，长对话会减少轮数。只可查阅已配置的资料。";
  if (Object.hasOwn(BUDDY_CLI, who)) return person.name + " 只聊天，最多参考本对话最近 6 轮。切换后可把上个问题放进草稿，再自行发送。";
  if (mode === "all") return "当前连着" + person.name + "本人对话，可直接聊天和交办。发布、删除、付款、对外发送、改权限仍先在聊天里问你。";
  return person.name + "本人的聊天还没开通。";
}

/** 这一位是否允许开新对话：主聊天只有一个位置时隐藏；专用支线有备用位或旧接单台未报 slots 时保留。 */
export function buddyChatCanReset(desk, who, epoch = 0) {
  if (desk?.on?.[who] !== "all") return false;
  const list = desk?.slots?.[who];
  if (!Array.isArray(list)) return true;
  return list.some(slot => Number.isInteger(slot) && slot > epoch);
}

/** 这一屏里有没有还在找、还在存的书。 */
export const buddyChatFinding = rows => (rows || []).some(row => row.find?.waiting || row.find?.books?.some(book => book.save?.waiting));

/**
 * 网页端轮询间隔（毫秒）。
 * 有待回消息的第 1 分钟 1.2 秒一次；1–3 分钟 3 秒；3–10 分钟 4 秒；10–30 分钟 10 秒；更久或刚空闲时 20 秒，连续三次没变化时 45 秒。
 * 所有在办消息都处于额度/批准等待时温和退避（6 秒 / 15 秒），不白烧免费额度。
 */
export function buddyChatPollDelay({device, code, again = false, tries = 0, messages = [], now = Date.now(), quiet = false}) {
  if (device === "waiting") return code ? 5000 : 0;
  if (device !== "allowed") return again ? Math.min(20000, 2500 * 2 ** tries) : 0;
  const all = Array.isArray(messages) ? messages : [], open = all.filter(row => buddyChatIsOpen(row) && !row.via);
  if (!open.length) {
    // 转给主聊天的事一办就是几分钟，看得勤没有用，只白读。找书、存书也一样。
    const away = all.filter(row => row.via && buddyChatIsOpen(row)).map(row => Math.max(0, now - Date.parse(row.at)));
    if (buddyChatFinding(all)) away.push(60000);
    if (away.length && Math.min(...away) < 600000) return Math.min(...away) < 60000 ? 4000 : 8000;
    return quiet && !again ? 45000 : 20000;
  }
  const held = row => row.state === "taken" && String(row.stage || "").startsWith("hold-");
  const active = open.filter(row => !held(row));
  const pool = active.length ? active : open;
  const ages = pool.map(row => Math.max(0, now - Date.parse(row.at))).filter(Number.isFinite);
  const newest = ages.length ? Math.min(...ages) : 0;
  if (!active.length) return newest < 600000 ? 6000 : 15000;
  if (newest < 60000) return 1200;
  if (newest < 180000) return 3000;
  if (newest < 600000) return 4000;
  if (newest < 1800000) return 10000;
  return 20000;
}

/** 折进气泡顶部的进度摘要（单行短文）。 */
export function buddyChatProgressLabel(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return "";
  const first = String(list.at(-1)?.text || "").split("\n").map(line => line.trim()).find(Boolean) || "过程记录";
  const tidy = first.replace(/[。！!？?；;，,]+$/, "");
  const clipped = tidy.length > 18 ? tidy.slice(0, 18) + "…" : tidy;
  return list.length > 1 ? clipped + "（" + list.length + " 步）" : clipped;
}

/**
 * 「要你确认」气泡内嵌的快捷回复按钮。只看真正在问的那一句，而且只提到一种动作时才写明动作；
 * 提到两种以上、带否定、或看不出在问什么，一律用通用的「确认继续 / 先不用」，不替主人猜要办哪件。
 */
const BUDDY_CHAT_ASKS = [[/删除|删掉|移除/, "确认删除", "先不删"], [/发布|上线/, "确认发布", "先不发"], [/发出|发送|外发/, "确认发出", "先不发"],
  [/付款|支付|扣费/, "确认付款", "先不付"], [/权限/, "确认修改", "先不改"]];
export function buddyChatConfirmActions(text, ask = "") {
  // 忘掉一件记着的事：回话要一字不差，东京才认。
  if (ask === "forget") return [{label: "确认忘掉", reply: "确认忘掉", primary: true}, {label: "先不", reply: "先不", primary: false}];
  // 隔了很久才点头：前台又问了一句还要不要。
  if (ask === "late") return [{label: "还要，送过去", reply: "确认", primary: true}, {label: "先不", reply: "先不", primary: false}];
  const parts = String(text || "").split(/(?<=[。！!？?；;\n])/).map(part => part.trim()).filter(Boolean);
  const asks = parts.filter(part => /[？?]$/.test(part)), last = asks.length === 1 ? asks[0] : asks.length ? "" : parts.at(-1) || "";
  // 同一句里前半截常是背景（「正式发出属于对外发送，确认现在发出去吗？」），整句一起看：两种动作同时出现就不猜。
  const hits = /不|别|取消|撤|还是/.test(last) ? [] : BUDDY_CHAT_ASKS.filter(([words]) => words.test(last));
  const [yes, no] = hits.length === 1 ? hits[0].slice(1) : ["确认继续", "先不用"];
  return [{label: yes, reply: yes, primary: true}, {label: no, reply: no, primary: false}];
}

/**
 * 整理气泡流展示：
 * 1) 同一句提问下，已有正式回信时，把前面的 progress 折进正式回信顶部，不再单占一条气泡；
 * 2) 还没收到正式回信时的 progress 原样可见（比如排队或额度提醒）；
 * 3) 「要你确认」（need）只有最近那一条、且主人还没回新话时才带快捷回复按钮；已经回过、或后面又问了一件，就不显示，防误触和答错题。
 */
export function buddyChatGroupMessages(list) {
  const rows = Array.isArray(list) ? list : [];
  const finalTo = new Set(rows.filter(r => r.role === "buddy" && r.to && r.tag !== "progress").map(r => r.to));
  const pending = new Map(), out = [], lastNeed = rows.findLastIndex(r => r.role === "buddy" && r.tag === "need" && !r.from);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.role === "buddy" && row.tag === "progress" && row.to && finalTo.has(row.to)) {
      if (!pending.has(row.to)) pending.set(row.to, []);
      pending.get(row.to).push(row);
      continue;
    }
    if (row.role === "buddy" && row.to && row.tag !== "progress") {
      const folded = pending.get(row.to) || [];
      if (folded.length) pending.delete(row.to);
      // 主聊天在问的，只看后来有没有回给它、它有没有又问一件。中间跟前台闲聊几句不算回过。
      const later = rows.slice(i + 1), said = r => r.role === "me" && r.kind !== "stop" && r.state !== "cancelled";
      const answered = row.tag === "need" && (row.from ? later.some(r => said(r) && r.via === row.from || r.tag === "need" && r.from === row.from) :
        i !== lastNeed || later.some(said));
      out.push({...row, ...(folded.length ? {foldedProgress: folded} : {}), ...(row.tag === "need" ? {answered} : {})});
      continue;
    }
    out.push(row.role === "buddy" && row.tag === "progress" ? {...row, isLiveProgress: true} : row);
  }
  return out;
}

/** 对方侧底部的轻提示（「正在输入」或「排队中」）以及右侧极淡的「停下 / 撤回」目标。 */
export function buddyChatTypingState(list, now = Date.now()) {
  const rows = Array.isArray(list) ? list : [];
  const isStopping = id => rows.some(r => r.kind === "stop" && r.target === id && !r.stopRetry && r.state !== "cancelled");
  // 转给主聊天的那句在它自己下面写着办到哪了，不占「正在输入」。
  const open = rows.filter(r => r.role === "me" && r.kind !== "stop" && !r.via && ["sending", "queued", "taken"].includes(r.state));
  const taken = open.filter(r => r.state === "taken" && !String(r.stage || "").startsWith("hold-"));
  const working = taken.filter(r => r.stage !== "queued");
  if (working.length) {
    const target = working.at(-1), stopping = isStopping(target.id);
    return {active: true, kind: "typing", label: "正在输入", targetId: target.id, canStop: !stopping, stopping};
  }
  if (taken.length) {
    const target = taken.at(-1), stopping = isStopping(target.id);
    return {active: true, kind: "queued", label: "排队中", targetId: target.id, canStop: !stopping, stopping};
  }
  const freshQueued = open.filter(r => r.state === "queued" && !(now - Date.parse(r.at) > BUDDY_CHAT_STALE_MS));
  if (freshQueued.length) return {active: true, kind: "typing", label: "正在输入", targetId: freshQueued.at(-1).id, canCancel: true};
  if (open.some(r => r.state === "sending")) return {active: true, kind: "typing", label: "正在输入", targetId: ""};
  return null;
}

/** 顶栏下方的临时轻提示条：正常时返回 null，仅断网、暂停、未开通、额度用完、等批准、排队中或读失败时出现。 */
export function buddyChatBanner({device, loaded, can, mode, name, unreachable = false, error = "", list = [], main = false}) {
  if (device !== "allowed" || !loaded) return null;
  if (unreachable) return {tone: "bad", why: "offline", text: "现在连不上网站，写的话留着，连上后再发。"};
  if (can === "checking") return null;
  if (can === "agent-option") return {tone: "warn", why: "off", text: "原来的模型或强度暂不可用，请重新选择。"};
  if (can === "cli-offline") return {tone: "warn", why: "off", text: name + (main ? "快聊这边暂时没连上，主聊天还在。" : "暂时没连上，稍后再试。")};
  if (can === "paused") return {tone: "warn", why: "paused", text: "接单台已暂停，恢复后会继续处理。"};
  if (can && can !== "off") return {tone: "warn", why: "silent", text: "现在联系不上接单台，过一会儿再试。"};
  if (can === "off" || mode !== "all") return {tone: "warn", why: "off", text: name + "的聊天还没开通，右上角「⋯」可看碎碎念交办。"};
  const taken = (Array.isArray(list) ? list : []).filter(r => r.role === "me" && r.kind !== "stop" && r.state === "taken" && !r.via);
  if (taken.some(r => r.stage === "hold-quota"))
    return {tone: "warn", why: "hold-quota", text: name + "当前模型额度已用完，暂时等待中。急用可切另一位聊，或在 Orca 里换模型。"};
  if (taken.some(r => r.stage === "hold-approval"))
    return {tone: "warn", why: "hold-approval", text: name + "停下来等你批准，请到 Orca 里打开它的对话看一眼。"};
  if (taken.some(r => r.stage === "queued"))
    return {tone: "info", why: "queued", text: name + "前面还有事在办，这句已排队，轮到就会回。"};
  if (error) return {tone: "warn", why: "error", text: "刚才没读到最新的：" + error};
  return null;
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
