// 鱼搭子的纯计算：从碎碎念里的回执认出一件交办办到哪了，从后台信号认出两人在不在忙。不碰页面、不碰网络。
// 回执的写法是接单台定的（【二哈已接单 · 进行中】【阿雅没办成】…【二哈选题 · V字】…），这里只认、不改、不补。
export const BUDDY_PEOPLE = Object.freeze({
  aya: Object.freeze({name: "阿雅", call: /^阿雅[，,]/, job: "阿雅日常", ask: true,
    hint: "整理某几天的碎碎念，结果写回这一条。要写清哪几天。",
    presets: Object.freeze([["这周", "阿雅，把这周的碎碎念按主题整理一下"], ["昨天", "阿雅，把昨天的碎碎念整理一下"],
      ["上周", "阿雅，把上周的碎碎念按主题整理一下"]])}),
  erha: Object.freeze({name: "二哈", call: /^二哈(?:写作)?(?:[，,：:、\s]+|(?=帮我|给我|请|选|挑))/, job: "二哈选题", ask: false,
    hint: "选三个科技新闻选题，只选题，不写稿、不发布。",
    presets: Object.freeze([["V字", "二哈，帮我给 V字 选三个科技新闻选题"], ["Z极客", "二哈，帮我给 Z极客 选三个科技新闻选题"]])})
});
export const BUDDY_TEXT_MAX = 400; // 接单台不接更长的
const BUDDY_MINUTE = 60000, BUDDY_SENT_MS = 3 * BUDDY_MINUTE, BUDDY_SILENT_MS = 24 * 60 * BUDDY_MINUTE, BUDDY_FRESH_DAYS = 2;
export const BUDDY_SIGNAL_MS = 5 * BUDDY_MINUTE; // 信号超过这么久没更新就不算数
const BUDDY_BUSY_WORDS = {digest: "整理中", topics: "选题中", writing: "写作中", other: "工作中"};
const BUDDY_OPEN = new Set(["sent", "silent", "queued", "working", "hold", "confirm"]);

export const buddyKeyOf = who => who === "阿雅" ? "aya" : who === "二哈" ? "erha" : null;
const buddyDayNumber = day => Math.round(Date.parse(day + "T00:00:00Z") / 86400000);
const buddyBeijingDay = stamp => new Date(stamp + 8 * 3600000).toISOString().slice(0, 10);

/** 主人的话和接单台写的尾巴分开。主人那部分里不会有「【阿雅」「【二哈」：带着的接单台本来就不接。 */
export function buddySplit(text, who) {
  const value = String(text || ""), at = value.indexOf("【" + who);
  return at < 0 ? {ask: value.trim(), tail: ""} : {ask: value.slice(0, at).trim(), tail: value.slice(at).trim()};
}
function buddyTailState(tail, who, recent) {
  const close = tail.indexOf("】"), head = close < 0 ? "" : tail.slice(1, close), rest = close < 0 ? "" : tail.slice(close + 1).trim();
  if (head === who + "没办成") return {state: "failed", label: "没办成", detail: rest || "没有办成，接单台没写原因。"};
  if (head.startsWith(who + "已接单")) {
    const word = head.slice((who + "已接单").length).replace(/^\s*·\s*/, "").trim();
    if (word === "进行中") return {state: "working", label: "进行中", detail: who + "正在办。办完结果会写回原来这条碎碎念。"};
    if (word === "排队中") return {state: "queued", label: "排队中", detail: "已经接单，前面还有一件在办，轮到就开始。"};
    if (word.startsWith("额度用完")) return {state: "hold", label: "等额度恢复", detail: word + "。"};
    if (word.startsWith("在等你批准")) return {state: "confirm", label: "等你批准", detail: word + "。", pending: true};
    return {state: "working", label: word.slice(0, 12) || "已接单", detail: word || "已经接单。"};
  }
  if (!head) return null;
  // 其余带称呼的方括号开头都是结果，比如【二哈选题 · V字】【阿雅整理 · 12月1日–7日】。写着「待核实」的，两天内算等主人看。
  const check = /^待核实/.test(rest) && recent;
  return {state: "done", label: check ? "已完成 · 待你核实" : "已完成", result: head, detail: rest, pending: check};
}
/** 一条喊过名字的碎碎念 → 一件交办。认不出是谁、或早就没回音的旧话，返回 null（那是普通记录，不算交办）。 */
export function buddyTask(note, now = Date.now()) {
  const key = buddyKeyOf(note?.who), person = key && BUDDY_PEOPLE[key];
  if (!person || typeof note.text !== "string" || !person.call.test(note.text.trimStart())) return null;
  const {ask, tail} = buddySplit(note.text, person.name), created = Date.parse(note.created_at), age = now - created;
  const recent = buddyDayNumber(buddyBeijingDay(now)) - buddyDayNumber(note.date) < BUDDY_FRESH_DAYS;
  let status = tail ? buddyTailState(tail, person.name, recent) : null;
  if (!status) {
    if (!(age < BUDDY_SILENT_MS)) return null;
    status = age < BUDDY_SENT_MS ? {state: "sent", label: "已发出", detail: "已经写进碎碎念，还没有接单回执。接单台正常时一般一分钟内接。"} :
      {state: "silent", label: "还没接单", detail: key === "aya" ?
        "还没有接单回执。可能是阿雅没启用、接单台没在运行，也可能是没写清整理哪几天，或者这条不是在开通过的设备上亲手发的。" :
        "还没有接单回执。可能是二哈没启用、接单台没在运行；另外现在只接「选三个选题」这一种说法。"};
  }
  const first = ask.split("\n")[0].trim();
  return {id: note.id, key, who: person.name, date: note.date, category: note.category === "work" ? "work" : "life", created_at: note.created_at,
    ask, title: first.length > 60 ? first.slice(0, 60) + "…" : first, clipped: note.clipped === true,
    open: BUDDY_OPEN.has(status.state), pending: false, ...status};
}
export const buddyTasks = (notes, now = Date.now()) => (Array.isArray(notes) ? notes : []).map(note => buddyTask(note, now)).filter(Boolean);

/** 信号还算不算数：只看它自己带的时间。网站回话时说的「新」不作数——连不上网站时那句话会一直留在页面上。 */
export function buddyFresh(signal, now = Date.now()) {
  const at = Date.parse(signal?.at);
  return Number.isFinite(at) && Math.abs(now - at) < BUDDY_SIGNAL_MS;
}
/** 后台信号 → 一个人现在的样子。没有信号、信号旧了就是「无信号」；连不上网站读不到就说「读不到」。绝不拿交办记录去猜他在忙。 */
export function buddyPerson(signal, key, now = Date.now(), unreachable = false) {
  const name = BUDDY_PEOPLE[key].name, mine = signal?.[key];
  if (!buddyFresh(signal, now) || !mine) return {key, name, state: "nosignal", label: unreachable ? "读不到" : "无信号", busy: false};
  if (signal.desk === "paused") return {key, name, state: "off", label: "已暂停", busy: false};
  if (mine.on !== true) return {key, name, state: "off", label: "未启用", busy: false};
  if (signal.desk === "fault") return {key, name, state: "fault", label: "接单台出故障", busy: false};
  return mine.busy === true ? {key, name, state: "busy", label: BUDDY_BUSY_WORDS[mine.kind] || BUDDY_BUSY_WORDS.other, busy: true} :
    {key, name, state: "idle", label: "休息中", busy: false};
}
/** 四种同框：0 都在休息，1 阿雅写日记，2 二哈戴耳机用电脑，3 两人各忙各的。 */
export const buddyPose = (aya, erha) => (aya.busy ? 1 : 0) | (erha.busy ? 2 : 0);
const buddyAgo = minutes => minutes < 60 ? minutes + " 分钟" : minutes < 1440 ? Math.round(minutes / 60) + " 小时" : Math.round(minutes / 1440) + " 天";
/** 头像下面那句说明：信号不正常时照实说，正常时不多话。连不上网站和接单台没报状态是两回事，分开说。 */
export function buddySignalNote(signal, now = Date.now(), unreachable = false) {
  const fresh = buddyFresh(signal, now);
  if (unreachable && !fresh) return "现在连不上网站，读不到两人的状态。连上后会自己更新。";
  if (!signal) return "还没有收到后台的状态信号，所以不显示在不在忙。交办记录照常看。";
  if (!fresh) return "后台已经 " + buddyAgo(Math.max(1, Math.round((now - Date.parse(signal.at)) / BUDDY_MINUTE))) + "没有报状态，现在在不在忙不清楚。";
  const late = unreachable ? "刚才没连上网站，上面是最后一次读到的状态。" : "";
  if (signal.desk === "paused") return late + "接单台现在是暂停的，新的交办要等它恢复才会接。";
  if (signal.desk === "fault") return late + "接单台报了故障，新的交办可能接不了，已经在办的可能会晚。";
  return late;
}
/** 信号还有多久过期（毫秒）。页面到点要自己重画一次，不等下一次读取。已经过期或没有信号返回 0。 */
export function buddyFadesIn(signal, now = Date.now()) {
  return buddyFresh(signal, now) ? Math.max(1, Date.parse(signal.at) + BUDDY_SIGNAL_MS - now) : 0;
}
/** 交办前核对这句话：开头要喊对名字、不能太长、不能带回执的写法。返回要提示的话，没问题返回空。 */
export function buddyAskProblem(key, text, tasks = []) {
  const person = BUDDY_PEOPLE[key], value = String(text || "").trim();
  if (!person) return "先选交给谁。";
  if (!value) return "先写要办的事。";
  if (!person.call.test(value)) return "开头要喊「" + person.name + "，」，接单台才认。";
  if (value.replace(person.call, "").trim().length < 2) return "喊完名字，再写要办的事。";
  if (value.length > BUDDY_TEXT_MAX) return "太长了，最多 " + BUDDY_TEXT_MAX + " 个字。";
  if (/【(?:阿雅|二哈)/.test(value)) return "不能带「【" + person.name + "」这样的字样，那是回执的写法。";
  if (tasks.some(task => task.open && task.key === key && task.ask === value)) return "同样的一件已经交办过，还在办，不用再发。";
  return "";
}

const BUDDY_DEVICE_WORDS = {checking: "正在核对这台设备能不能交办给阿雅…", closed: "交办给阿雅还没开放，暂时只能看记录。",
  unknown: "没读到这台设备能不能交办给阿雅，过一会儿再试。",
  waiting: "这台设备还没开通交办给阿雅。开通一次要你本人在专属聊天里核对，之后才认你在这里发的。",
  none: "这台设备还没开通交办给阿雅。开通一次要你本人在专属聊天里核对，之后才认你在这里发的。"};
/**
 * 现在能不能交办给这一位，要先提醒什么。
 * blocked：不让发（设备没开通，或后台明说这一位没启用）。sure：后台正常开着；不 sure 时可以先记下，但不说会有人接、多久接。
 */
export function buddyAskState({key, signal, now = Date.now(), device = "allowed", unreachable = false}) {
  const person = BUDDY_PEOPLE[key];
  if (person.ask && device !== "allowed")
    return {blocked: true, why: "device", sure: false, text: BUDDY_DEVICE_WORDS[device] || BUDDY_DEVICE_WORDS.unknown,
      go: ["none", "waiting"].includes(device)};
  const fresh = buddyFresh(signal, now);
  if (fresh && signal[key]?.on !== true)
    return {blocked: true, why: "off", sure: false, text: person.name + "现在没有启用，交办了也没人接。等启用以后再来。", go: false};
  if (fresh && signal.desk === "ok") return {blocked: false, why: "", sure: true, text: "", go: false};
  const why = !fresh ? (unreachable ? "现在读不到接单台的状态" : "现在收不到接单台的信号") :
    signal.desk === "paused" ? "接单台现在是暂停的" : "接单台报了故障";
  return {blocked: false, why: fresh ? signal.desk : "nosignal", sure: false, text: why + "。可以先记下，但还没有人确认接单，也说不准什么时候接。", go: false};
}
/** 写成功以后说的话：后台正常才说一般多久接；别的时候只说记下了、还没确认。 */
export function buddySentWords(ask) {
  if (ask.sure) return "已交办：写进了今天的碎碎念，一般一分钟内接单。";
  const why = {paused: "接单台现在是暂停的，恢复后才会接", fault: "接单台报了故障", nosignal: "现在收不到接单台的信号"}[ask.why] || "接单台状态不明";
  return "已记下：写进了今天的碎碎念。" + why + "，还没有确认接单。";
}
const buddyLost = error => error?.code === "NETWORK_UNAVAILABLE" || error?.status >= 500;
/**
 * 交办的整个过程。读和写从外面传进来：页面传真接口，测试传合成的。
 * 1. 先读最新的记录、状态（交给阿雅时连设备一起）。读不到就不发，写的话原样留着。
 * 2. 上次没收到回话、其实已经写上了：按原编号认下来，不写第二条。
 * 3. 设备没开通、这一位没启用：不发。同样的一件别的设备刚交办过、还在办：不发。
 * 4. 写。没收到回话时留着这次的编号，下次从第 1 步再来，所以不会写成两条。
 * 返回 {sent, problem, words, attempt, fresh, saved, id}；attempt 是要留到下次的编号（没有就是 null）。
 */
export async function buddySend({key, text, attempt = null, today, read, put, uuid}) {
  const person = BUDDY_PEOPLE[key], value = String(text ?? "").replace(/\r\n?/g, "\n").trim(), early = buddyAskProblem(key, value);
  if (early) return {sent: false, problem: early, attempt};
  let fresh;
  try { fresh = await read(key); } catch (error) {
    if (!buddyLost(error) && !(error?.status >= 400)) throw error;
    return {sent: false, problem: "没连上网站，没法先核对，所以这条还没交办。写的话留着，连上后再点。", attempt};
  }
  const mine = attempt && attempt.key === key && attempt.text === value && attempt.date === today ? attempt : null;
  const ask = buddyAskState({key, signal: fresh.signal, now: fresh.now, device: fresh.device});
  const found = id => fresh.notes.some(note => note.id === id);
  if (mine && found(mine.id)) return {sent: true, recovered: true, fresh, id: mine.id, words: buddySentWords(ask), attempt: null};
  if (ask.blocked) return {sent: false, problem: ask.text, blocked: ask.why, fresh, attempt: mine};
  const twice = buddyAskProblem(key, value, buddyTasks(fresh.notes, fresh.now));
  if (twice) return {sent: false, problem: twice, fresh, attempt: null};
  const next = mine || {key, text: value, date: today, id: uuid(), save_id: uuid()};
  try {
    const saved = await put(next, person.ask === true);
    return {sent: true, fresh, saved, id: next.id, words: buddySentWords(ask), attempt: null};
  } catch (error) {
    if (buddyLost(error)) return {sent: false, fresh, attempt: next,
      problem: "没收到网站回话，不确定这条写没写上。再点一次会先核对，不会写成两条。"};
    if (!(error?.status >= 400)) throw error;
    // 网站明确不收：这次的编号不留，免得以后一直卡在它上面。409 是这个编号上已经有东西了，多半是刚才其实写上了。
    const problem = error.status === 409 ? "网站上这一条已经有了变化，没有再写。看看下面的记录里是不是已经有了。" : error.message || "没交办成，请稍后再试。";
    return {sent: false, fresh, attempt: null, problem, reread: error.status === 409};
  }
}
