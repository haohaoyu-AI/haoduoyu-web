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
    status = age < BUDDY_SENT_MS ? {state: "sent", label: "已发出", detail: "已经写进碎碎念，等接单台接单，一般一分钟内会有回执。"} :
      {state: "silent", label: "还没接单", detail: key === "aya" ?
        "还没有接单回执。可能是没写清整理哪几天的碎碎念，或者这条不是在开通过的设备上亲手发的，也可能接单台没在运行。" :
        "还没有接单回执。现在只接「选三个选题」这一种说法，也可能接单台没在运行。"};
  }
  const first = ask.split("\n")[0].trim();
  return {id: note.id, key, who: person.name, date: note.date, category: note.category === "work" ? "work" : "life", created_at: note.created_at,
    ask, title: first.length > 60 ? first.slice(0, 60) + "…" : first, clipped: note.clipped === true,
    open: BUDDY_OPEN.has(status.state), pending: false, ...status};
}
export const buddyTasks = (notes, now = Date.now()) => (Array.isArray(notes) ? notes : []).map(note => buddyTask(note, now)).filter(Boolean);

/** 后台信号 → 一个人现在的样子。没有信号、信号旧了就是「无信号」；绝不拿交办记录去猜他在忙。 */
export function buddyPerson(signal, key) {
  const name = BUDDY_PEOPLE[key].name, mine = signal?.[key];
  if (!signal || signal.fresh !== true || !mine) return {key, name, state: "nosignal", label: "无信号", busy: false};
  if (signal.desk === "paused") return {key, name, state: "off", label: "已暂停", busy: false};
  if (mine.on !== true) return {key, name, state: "off", label: "未启用", busy: false};
  if (signal.desk === "fault") return {key, name, state: "fault", label: "接单台出故障", busy: false};
  return mine.busy === true ? {key, name, state: "busy", label: BUDDY_BUSY_WORDS[mine.kind] || BUDDY_BUSY_WORDS.other, busy: true} :
    {key, name, state: "idle", label: "休息中", busy: false};
}
/** 四种同框：0 都在休息，1 阿雅写日记，2 二哈戴耳机用电脑，3 两人各忙各的。 */
export const buddyPose = (aya, erha) => (aya.busy ? 1 : 0) | (erha.busy ? 2 : 0);
/** 头像下面那句说明：信号不正常时照实说，正常时不多话。 */
export function buddySignalNote(signal, now = Date.now()) {
  if (!signal) return "还没有收到后台的状态信号，所以不显示在不在忙。交办记录照常看。";
  if (signal.fresh !== true) {
    const minutes = Math.max(1, Math.round((now - Date.parse(signal.at)) / BUDDY_MINUTE));
    const ago = minutes < 60 ? minutes + " 分钟" : minutes < 1440 ? Math.round(minutes / 60) + " 小时" : Math.round(minutes / 1440) + " 天";
    return "后台已经 " + ago + "没有报状态，现在在不在忙不清楚。";
  }
  if (signal.desk === "paused") return "接单台现在是暂停的，新的交办要等它恢复才会接。";
  if (signal.desk === "fault") return "接单台报了故障，新的交办可能接不了，已经在办的可能会晚。";
  return "";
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
