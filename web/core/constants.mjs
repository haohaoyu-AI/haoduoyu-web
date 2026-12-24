const platforms = { toutiao: "今日头条", zhihu: "知乎", wechat: "微信公众号", other: "其他平台" };
const modeLabels = { manual: "人工", automatic: "自动化", mixed: "人工＋自动化", unknown: "未记录" };
const kindLabels = { latest: "最新数据", d1: "第 1 天观察", d3: "第 3 天观察", d7: "第 7 天观察" };
const statusLabels = { drafting: "起草中", illustrated: "已配图", draft_saved: "草稿已存", published: "已发布", failed: "受阻" };
const slotLabels = { zh1: "知乎 1", zh2: "知乎 2", tt1: "头条 1", tt2: "头条 2", zh3: "知乎 3", tt3: "头条 3", gzh: "公众号" };
const writerLabels = { dedao: "得到大脑", gemini_web: "Gemini", human: "本人", other: "其他" };
const illustratorLabels = { codex: "Codex", pil: "PIL", human: "本人" };
const metrics = { reads: "阅读", impressions: "展现", likes: "点赞", comments: "评论", favorites: "收藏", shares: "分享", approvals: "赞同", reading_users: "阅读人数" };
export const diaryNav = { id: "diary", label: "日记", icon: "diary" };
const nav = [
  { id: "review", label: "内容复盘", icon: "chart" },
  { id: "todos", label: "每日待办", icon: "check" },
  { id: "notes", label: "碎碎念", icon: "edit" },
  { id: "ideas", label: "想法池", icon: "bulb" },
  { id: "ai-reports", label: "AI 日报", icon: "calendar" },
  { id: "settings", label: "设置", icon: "settings" }
];
const settingsTabs = { appearance: "通用", todo: "待办与挂件", recording: "录音", ai: "API 管理", data: "数据管理中心", security: "账号安全", about: "关于与更新", log: "操作日志" };
// 名字、图标、时长、录完怎么处理：录音库和设置里的「录音」共用这一份。
export const recordingKinds = {
  note: ["随手记", "mic", "最长 10 分钟", "转成文字，存进今天的碎碎念"],
  diary: ["日记", "diary", "最长 3 小时", "转成文字，第二天早上整理进那天的日记"],
  long: ["长录音", "long", "最长 3 小时", "上课、讲座：录完转成文字，存一份到 Drive"],
};
const legacyPages = { management: "todo", accounts: "todo", keys: "ai", openai: "ai", workspace: "todo" };
const defaultFilters = () => ({ mode: "", from: "", to: "", sort: "published_at", order: "desc", group: "", platform: "", topic: "",
  data_status: "", status: "published", slot: "", writer: "", has_warnings: "", has_pending_verify: "", series_no_min: "", series_no_max: "" });
const articleColumns = { reads: ["阅读", "reads"], likes: ["点赞", "likes"], comments: ["评论", "comments"], as_of: ["数据截至", "latest_as_of"],
   approvals: ["赞同", "approvals"], mode: ["生产方式", ""], duration: ["耗时", "duration"], published: ["发布日期",
"published_at"], account: ["账号", ""], status: ["状态", ""], slot: ["槽位", ""], writer: ["写作者", ""],
char_count: ["字数", ""], subheading_count: ["小标题", ""], image_count: ["图数", ""], draft_ref: ["草稿凭证", ""],
total_duration: ["流水线耗时", ""], warnings: ["警告", ""], verify: ["待核", ""], topic: ["题材", ""] };
const articleStatuses = { no_snapshot: "未采集", missing_reads: "缺阅读数据", missing_likes: "缺点赞数据", missing_comments: "缺评论数据", incomplete:
   "指标不完整", zero_reads: "真实0阅读", date_unverified: "日期待核实" };
const articleChoices = { topic: { entertainment: "文娱（推断）", insurance: "保险（推断）", unknown: "未推断" }, mode: modeLabels,
group: { account: "按账号", mode: "按生产方式" } };
const defaultColumns = ["account", "reads", "likes", "comments", "as_of"];
export {
  articleChoices,
  articleColumns,
  articleStatuses,
  defaultColumns,
  defaultFilters,
  kindLabels,
  legacyPages,
  metrics,
  modeLabels,
  nav,
  platforms,
  settingsTabs
  ,statusLabels, slotLabels, writerLabels, illustratorLabels
};
