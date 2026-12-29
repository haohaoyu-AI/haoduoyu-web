// 数据管理中心：把网站给的数字和回执，判成「正常 / 留意 / 异常 / 未核实」四种。只做判断，不碰页面、不联网，方便单独测。
// 铁律：拿不到可靠回执的，一律「未核实」（unknown），绝不算成正常。后台程序「来连过网站」只说明它来过，不代表它把事办成了。
const DC_HOUR = 3600000, DC_DAY = 24 * DC_HOUR;
export const DC_STATES = Object.freeze({ok: "正常", warn: "留意", bad: "异常", unknown: "未核实"});
/** 检查结果放了多久算旧：超过这个，打开页面时自动再查一次。 */
export const DC_STALE_MS = DC_DAY;
const DC_RULES = {dailyJobLate: 36 * DC_HOUR, backupLate: 36 * DC_HOUR, deskFresh: 5 * 60000, deliveryFresh: 30 * 60000,
  pendingLate: 48 * DC_HOUR, transcribeLate: DC_HOUR, diaryLateDays: 3, sizeWarn: .7, sizeBad: .9};

const dcTime = value => { const time = typeof value === "string" ? Date.parse(value) : NaN; return Number.isFinite(time) ? time : null; };
const dcNumber = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const dcPad = value => String(value).padStart(2, "0");
/** 北京时间「12-24 11:32」；跨年的带上年份。 */
export function dcWhen(value, now = Date.now()) {
  const time = typeof value === "number" ? value : dcTime(value);
  if (time == null) return "";
  const at = new Date(time + 8 * DC_HOUR), today = new Date(now + 8 * DC_HOUR);
  const day = `${dcPad(at.getUTCMonth() + 1)}-${dcPad(at.getUTCDate())}`, clock = `${dcPad(at.getUTCHours())}:${dcPad(at.getUTCMinutes())}`;
  return (at.getUTCFullYear() === today.getUTCFullYear() ? "" : at.getUTCFullYear() + "-") + day + " " + clock;
}
/** 「3 分钟前」「5 小时前」「2 天前」。 */
export function dcAgo(value, now = Date.now()) {
  const time = typeof value === "number" ? value : dcTime(value);
  if (time == null) return "";
  const gap = Math.max(0, now - time);
  if (gap < 60000) return "刚刚";
  if (gap < DC_HOUR) return Math.floor(gap / 60000) + " 分钟前";
  if (gap < 2 * DC_DAY) return Math.floor(gap / DC_HOUR) + " 小时前";
  return Math.floor(gap / DC_DAY) + " 天前";
}
export function dcBytes(value) {
  if (dcNumber(value) == null) return "";
  if (value < 1024) return value + " B";
  if (value < 1024 * 1024) return (value / 1024).toFixed(value < 10240 ? 1 : 0) + " KB";
  if (value < 1024 ** 3) return (value / 1024 / 1024).toFixed(value < 10 * 1024 * 1024 ? 1 : 0) + " MB";
  return (value / 1024 ** 3).toFixed(2) + " GB";
}
export const dcCount = value => dcNumber(value) == null ? "" : value.toLocaleString("en-US");
const dcItem = (id, label, state, text, detail = "") => ({id, label, state, text, detail});
const dcBeijingDay = now => new Date(now + 8 * DC_HOUR).toISOString().slice(0, 10);
const dcDayGap = (from, to) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / DC_DAY);

// 各业务模块：名字、单位、分项的叫法。
const DC_MODULES = {
  diary: ["日记", "篇", {main: ""}],
  recording: ["录音", "条", {main: "网站里", archive: "云盘归档"}],
  note: ["碎碎念", "条", {main: ""}],
  todo: ["待办", "条", {main: "按天的", unscheduled: "待安排"}],
  article: ["文章", "篇", {main: "内容复盘", ledger: "发文记录"}],
  heart: ["心灵交流", "篇", {main: ""}],
  report: ["AI 日报", "篇", {main: ""}],
  memo: ["备忘录", "条", {main: ""}],
};
/** 数据概览：每个模块一格。没数出来的（表不在、没检查过）写未核实，不给 0。 */
export function dcModules(snapshot, now = Date.now()) {
  const found = new Map((snapshot?.modules || []).map(item => [item.id, item]));
  return Object.entries(DC_MODULES).map(([id, [name, unit, names]]) => {
    const item = found.get(id), parts = Object.entries(names).map(([key, label]) => ({key, label, ...(item?.parts?.[key] || {})}))
      .filter(part => dcNumber(part.count) != null);
    if (!item?.known || !parts.length) return {id, name, unit, known: false, total: null, latest: "", parts: []};
    const total = parts.reduce((sum, part) => sum + part.count, 0);
    // 「最近更新」只认带时刻的那种；日记只有日期，写成「最新一篇」。
    const stamps = parts.filter(part => part.latest_kind !== "date").map(part => dcTime(part.latest)).filter(time => time != null);
    const dates = parts.filter(part => part.latest_kind === "date" && typeof part.latest === "string").map(part => part.latest).sort();
    const latest = stamps.length ? "最近更新 " + dcWhen(Math.max(...stamps), now) : dates.length ? "最新一" + unit + " " + dates.at(-1) :
      total ? "更新时间未核实" : "还没有内容";
    return {id, name, unit, known: true, total, latest, parts: parts.length > 1 ? parts.map(part => ({label: part.label, count: part.count})) : []};
  });
}

function dcDatabase(data, now) {
  const snapshot = data?.snapshot, db = snapshot?.database, quota = data?.quota || {}, items = [];
  if (!snapshot) {
    return [dcItem("db-link", "连接", "unknown", "还没检查过", "点「重新检查」看一次"),
      dcItem("db-schema", "表结构版本", "unknown", "未核实"), dcItem("db-size", "容量", "unknown", "未核实"),
      dcUsage(quota, null, now, data?.page_rows_read, data?.read_sample)];
  }
  items.push(dcItem("db-link", "连接", db?.connected === true ? "ok" : "unknown", db?.connected === true ? "检查时连得上" : "未核实",
    "检查于 " + dcWhen(snapshot.checked_at, now) + (dcNumber(snapshot.took_ms) != null ? `，用了 ${snapshot.took_ms} 毫秒` : "")));
  const schema = db?.schema || {}, expected = schema.expected || data.schema_expected || "";
  const tables = dcNumber(schema.tables) != null ? `，共 ${schema.tables} 张表` : "";
  if (!schema.found) items.push(dcItem("db-schema", "表结构版本", "unknown", "未核实", "数据库里认不出表结构到了哪一步"));
  else if (schema.found === expected) items.push(dcItem("db-schema", "表结构版本", "ok", schema.found, "和这版网站需要的一致" + tables));
  else items.push(dcItem("db-schema", "表结构版本", schema.found < expected ? "bad" : "warn", schema.found,
    (schema.found < expected ? "比这版网站需要的旧，网站需要 " : "比这版网站需要的新，网站只认到 ") + expected + tables));
  const size = dcNumber(db?.size_bytes), limit = dcNumber(quota.databaseBytes);
  if (size == null || !limit) items.push(dcItem("db-size", "容量", "unknown", "未核实", "这次检查没拿到数据库大小"));
  else {
    const ratio = size / limit, state = ratio >= DC_RULES.sizeBad ? "bad" : ratio >= DC_RULES.sizeWarn ? "warn" : "ok";
    items.push({...dcItem("db-size", "容量", state, `${dcBytes(size)} / ${dcBytes(limit)}`,
      `用了 ${ratio < .001 ? "不到 0.1" : (ratio * 100).toFixed(1)}%（免费版单个数据库上限 ${dcBytes(limit)}）`), meter: Math.min(1, ratio)});
  }
  items.push(dcUsage(quota, snapshot, now, data.page_rows_read, data.read_sample));
  return items;
}
// 读写用量：网站自己拿不到 Cloudflare 的用量统计，只能如实说未核实，再把额度、统计窗口和这一页自己花了多少摆出来。
function dcUsage(quota, snapshot, now, pageRows, sample) {
  const read = dcNumber(quota.rowsReadPerDay), written = dcNumber(quota.rowsWrittenPerDay), hour = dcNumber(quota.resetUtcHour) ?? 0;
  const next = new Date(now); next.setUTCHours(hour, 0, 0, 0);
  if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);
  const left = Math.max(1, Math.ceil((next.getTime() - now) / DC_HOUR));
  const lines = [];
  if (read && written) lines.push(`免费额度：每天读 ${dcCount(read)} 行、写 ${dcCount(written)} 行`);
  lines.push(`统计窗口：每天北京时间 ${dcPad((hour + 8) % 24)}:00 清零（Cloudflare 按 UTC 的一天算），离下次清零约 ${left} 小时`);
  const rows = dcNumber(snapshot?.rows_read);
  if (rows != null && read) lines.push(`最近这次检查读了 ${dcCount(rows)} 行，约占一天额度的 ${dcShare(rows / read)}`);
  if (dcNumber(pageRows) != null) lines.push(`打开这一页读了 ${dcCount(pageRows)} 行`);
  const names = {review: "内容复盘", focus: "专注", buddy: "鱼搭子", reading: "书房",
    queue: "长录音转写队列", accounts: "账号历史", todos: "待办", reports: "AI 日报", recordings: "录音库", diary: "日记"};
  const parts = Object.entries(names).filter(([key]) => dcNumber(sample?.[key]) > 0)
    .map(([key, name]) => name + " " + dcCount(sample[key]) + " 行");
  if (parts.length) lines.push("本周期部分查询的读取行数（分批记录，未覆盖全部请求）", parts.join("、"));
  return {...dcItem("db-usage", "今天已用的读写量", "unknown", "未核实", "网站里拿不到 Cloudflare 的用量统计，要到 Cloudflare 后台看"), lines};
}
const dcShare = ratio => ratio < .0001 ? "不到 0.01%" : (ratio * 100).toFixed(ratio < .01 ? 2 : 1) + "%";

const DC_PLACES = {server: "美国服务器", drive: "Google Drive", r2: "Cloudflare 存储", local: "本机", other: "其他位置"};
const DC_VERIFIED = {passed: "核验通过", failed: "核验没通过", none: "没核验"};
/** 备份：只认备份程序报回来的回执。没有回执就是未核实；计划跑了、程序来连过，都不算备份成功。 */
export function dcBackup(data, now = Date.now()) {
  const list = Array.isArray(data?.backups) ? data.backups.filter(item => dcTime(item?.at) != null) : [];
  const key = data?.keys?.server, used = key?.last_used_at;
  const visited = used ? `备份程序最近一次来网站取数据是 ${dcWhen(used, now)}（${dcAgo(used, now)}），但来取过不等于备份成功` :
    key ? "备份程序的钥匙还没用过" : "没有找到备份程序的钥匙";
  // 没备份成的那次没有大小，写「—」。
  const history = list.map(item => ({at: dcWhen(item.at, now), ok: item.ok === true, place: DC_PLACES[item.place] || "其他位置",
    size: item.ok === true || item.bytes > 0 ? dcBytes(item.bytes) : "—",
    verified: DC_VERIFIED[item.verified] || "没核验", state: !item.ok || item.verified === "failed" ? "bad" : item.verified === "passed" ? "ok" : "unknown"}));
  if (!list.length) {
    return {item: dcItem("backup", "备份", "unknown", "未核实", "网站还没收到过备份回执。" + visited), facts: [], history, visited};
  }
  const latest = list[0], success = list.find(item => item.ok === true), age = now - dcTime(latest.at);
  const facts = success ? [["最近一次成功备份", dcWhen(success.at, now) + "（" + dcAgo(success.at, now) + "）"], ["放在哪", DC_PLACES[success.place] || "其他位置"],
    ["大小", dcBytes(success.bytes)], ["核验结果", DC_VERIFIED[success.verified] || "没核验"]] : [["最近一次成功备份", "未核实（回执里没有成功的）"]];
  let state, text, detail = "";
  if (!latest.ok) { state = "bad"; text = "最近一次备份失败"; detail = `${dcWhen(latest.at, now)} 那次没备份成`; }
  else if (latest.verified === "failed") { state = "bad"; text = "备份了，但核验没通过"; detail = `${dcWhen(latest.at, now)} 那份备份核验失败`; }
  else if (latest.verified !== "passed") { state = "unknown"; text = "未核实"; detail = `${dcWhen(latest.at, now)} 备份了，但没有核验结果`; }
  else if (age > DC_RULES.backupLate) { state = "warn"; text = "备份有点旧"; detail = `最近一次核验通过的备份是 ${dcAgo(latest.at, now)}`; }
  else { state = "ok"; text = "备份正常"; detail = `${dcWhen(latest.at, now)} 备份成功并核验通过`; }
  return {item: dcItem("backup", "备份", state, text, detail), facts, history, visited};
}

// 每天跑一次的后台程序：只知道它最近一次什么时候来连过网站。
function dcJob(id, label, key, now) {
  if (!key) return dcItem(id, label, "unknown", "未核实", "没有找到这个程序的钥匙");
  if (!key.last_used_at) return dcItem(id, label, "unknown", "未核实", "这个程序还没来连过网站");
  const age = now - dcTime(key.last_used_at), when = `${dcWhen(key.last_used_at, now)}（${dcAgo(key.last_used_at, now)}）`;
  if (age > DC_RULES.dailyJobLate) return dcItem(id, label, "warn", "好久没来了", `最近一次来连网站是 ${when}，这个程序本该每天来`);
  return dcItem(id, label, "unknown", "来过，结果未核实", `最近一次来连网站是 ${when}；它没报回执，办没办成网站不知道`);
}
function dcSync(data, now, local) {
  const snapshot = data?.snapshot, items = [], checked = dcTime(snapshot?.checked_at);
  const rec = snapshot?.recording;
  if (!rec?.known) {
    items.push(dcItem("sync-drive", "录音原声进 Google Drive", "unknown", "未核实", "还没检查过"));
    items.push(dcItem("sync-transcribe", "录音转文字", "unknown", "未核实", "还没检查过"));
  } else {
    const done = dcCount(rec.drive_done), oldPending = dcTime(rec.drive_pending_oldest), oldBusy = dcTime(rec.transcribing_oldest);
    if (rec.drive_failed > 0) items.push(dcItem("sync-drive", "录音原声进 Google Drive", "bad", `${rec.drive_failed} 条没传成`,
      `已进 Drive ${done} 条，等着传 ${rec.drive_pending} 条，失败 ${rec.drive_failed} 条`));
    else if (rec.drive_pending > 0) {
      const late = oldPending != null && checked != null && checked - oldPending > DC_RULES.pendingLate;
      items.push(dcItem("sync-drive", "录音原声进 Google Drive", late || oldPending == null ? "warn" : "ok", `${rec.drive_pending} 条等着传`,
        `已进 Drive ${done} 条；等着的里面最早一条` + (oldPending == null ? "不知道等了多久" :
          late ? `从 ${dcWhen(oldPending, now)} 等到现在，超过两天了` : `是 ${dcWhen(oldPending, now)} 的，还在两天以内`)));
    } else items.push(dcItem("sync-drive", "录音原声进 Google Drive", "ok", "没有等着传的", `已进 Drive ${done} 条，失败 0 条`));
    if (rec.failed > 0) items.push(dcItem("sync-transcribe", "录音转文字", "bad", `${rec.failed} 条没转成`, `还在转 ${rec.transcribing} 条，失败 ${rec.failed} 条`));
    else if (rec.transcribing > 0) {
      const late = oldBusy == null || checked == null || checked - oldBusy > DC_RULES.transcribeLate;
      items.push(dcItem("sync-transcribe", "录音转文字", late ? "warn" : "ok", `${rec.transcribing} 条还在转`,
        oldBusy == null ? "不知道转了多久" : late ? `最早一条从 ${dcWhen(oldBusy, now)} 转到现在，超过一小时，可能卡住了` : `最早一条是 ${dcWhen(oldBusy, now)} 开始的`));
    } else items.push(dcItem("sync-transcribe", "录音转文字", "ok", "都转完了", `网站里 ${dcCount(rec.total)} 条录音，没有卡住和失败的`));
  }
  // 日记进网站：看网站上最新一篇是哪天的（真数出来的）。
  const diary = snapshot?.modules?.find(item => item.id === "diary")?.parts?.main, today = dcBeijingDay(now);
  if (!snapshot || dcNumber(diary?.count) == null) items.push(dcItem("sync-diary", "日记放上网站", "unknown", "未核实", "还没检查过"));
  else if (!diary.latest) items.push(dcItem("sync-diary", "日记放上网站", "unknown", "未核实", "网站上还没有带日期的日记"));
  else {
    const gap = dcDayGap(diary.latest, today);
    items.push(dcItem("sync-diary", "日记放上网站", gap >= DC_RULES.diaryLateDays ? "warn" : "ok", `最新一篇是 ${diary.latest}`,
      gap >= DC_RULES.diaryLateDays ? `已经 ${gap} 天没有新日记上来：可能是这几天没写，也可能是没放上来` : `共 ${dcCount(diary.count)} 篇`));
  }
  // 日记补记代存：后台服务半小时内报到过才收补记。
  const delivery = snapshot?.delivery, live = dcTime(delivery?.live_at);
  if (!delivery?.known || live == null) items.push(dcItem("sync-delivery", "日记补记送进 Drive", "unknown", "未核实", snapshot ? "代存服务没有报到记录" : "还没检查过"));
  else {
    const fresh = checked != null && checked - live <= DC_RULES.deliveryFresh, waiting = dcNumber(delivery.waiting) ?? 0;
    const queue = waiting ? `有 ${waiting} 份补记排着队` + (dcTime(delivery.oldest) != null ? `，最早一份是 ${dcWhen(delivery.oldest, now)} 的` : "") : "没有排队的补记";
    items.push(dcItem("sync-delivery", "日记补记送进 Drive", !fresh ? "warn" : waiting ? "warn" : "ok", !fresh ? "代存服务没报到" : waiting ? `${waiting} 份排着队` : "在线，没有排队的",
      `检查时，代存服务最近一次报到是 ${dcWhen(live, now)}` + (fresh ? "" : "，超过半小时了，这时候补记提交不了") + "；" + queue));
  }
  // 东京接单台：它每分钟报一次状态。
  const desk = data?.desk, deskAt = dcTime(desk?.at);
  if (deskAt == null) items.push(dcItem("sync-desk", "东京接单台", "unknown", "未核实", "没有收到过状态信号"));
  else if (now - deskAt > DC_RULES.deskFresh) items.push(dcItem("sync-desk", "东京接单台", "warn", "好一会儿没报到",
    `最近一次报到是 ${dcWhen(deskAt, now)}（${dcAgo(deskAt, now)}）`));
  else items.push(dcItem("sync-desk", "东京接单台", desk.desk === "ok" ? "ok" : desk.desk === "paused" ? "warn" : "bad",
    desk.desk === "ok" ? "在线" : desk.desk === "paused" ? "暂停着" : "报了故障", `最近一次报到是 ${dcWhen(deskAt, now)}`));
  const keys = data?.keys || {};
  items.push(dcJob("job-archive", "美国服务器每天往 Drive 抄", keys.archive, now));
  items.push(dcJob("job-diary", "东京每天放日记", keys.diary, now));
  items.push(dcJob("job-recording", "东京每天接录音", keys.recording, now));
  // 这台设备：手机 / 浏览器里还没传上网站的。
  if (local && typeof local === "object") {
    const conflicts = dcNumber(local.conflicts) ?? 0, pending = dcNumber(local.pending) ?? 0;
    items.push(dcItem("sync-local", "这台设备", conflicts ? "warn" : pending ? "warn" : "ok",
      conflicts ? `${conflicts} 处要你拿主意` : pending ? `${pending} 处等着传` : "没有等着传的",
      conflicts || pending ? "到「关于与更新」里的「本地待处理」看" : "这台设备上写的都已经传上网站"));
  } else items.push(dcItem("sync-local", "这台设备", "unknown", "未核实", "这台设备没有本地暂存"));
  return items;
}

const DC_ORDER = {bad: 0, warn: 1, unknown: 2, ok: 3};
/**
 * 一次算全：各分区的条目 + 提醒 + 总评。
 * data 是 GET /data-center 给的；local 是这台设备的本地暂存状态（{pending, conflicts}，没有就传 null）。
 */
export function dcAssess(data, {now = Date.now(), local = null} = {}) {
  const snapshot = data?.snapshot || null, checked = dcTime(snapshot?.checked_at);
  const database = dcDatabase(data, now), backup = dcBackup(data, now), sync = dcSync(data, now, local), modules = dcModules(snapshot, now);
  const all = [...database, backup.item, ...sync];
  const unknownModules = modules.filter(item => !item.known);
  if (snapshot && unknownModules.length) all.push(dcItem("modules", "数据概览", "unknown", "未核实", unknownModules.map(item => item.name).join("、") + " 没数出来"));
  const stale = checked != null && now - checked > DC_STALE_MS;
  if (stale) all.push(dcItem("stale", "检查结果", "warn", "有点旧了", `这份结果是 ${dcAgo(checked, now)} 查的，点「重新检查」更新`));
  const alerts = all.filter(item => item.state !== "ok").sort((a, b) => DC_ORDER[a.state] - DC_ORDER[b.state]);
  const counts = {ok: 0, warn: 0, bad: 0, unknown: 0};
  for (const item of all) counts[item.state]++;
  const overall = counts.bad ? "bad" : counts.warn ? "warn" : counts.unknown ? "unknown" : "ok";
  const summary = counts.bad ? `${counts.bad} 项异常` + (counts.warn ? `，${counts.warn} 项要留意` : "") : counts.warn ? `${counts.warn} 项要留意` :
    counts.unknown ? `核实过的都正常，另有 ${counts.unknown} 项未核实` : "都正常";
  return {checkedAt: checked, stale, never: !snapshot, modules, database, backup, sync, alerts, counts, overall, summary};
}
/** 设置入口上的小提醒：只在有异常（红）或要留意（黄）时亮；未核实不亮，免得一直挂着。 */
export const dcAlertLevel = assessed => assessed?.counts?.bad ? "bad" : assessed?.counts?.warn ? "warn" : "";
