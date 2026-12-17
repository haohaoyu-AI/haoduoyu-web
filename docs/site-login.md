# 网站登录（2026-12-17）

网站原来谁打开都能看能改（公开模式）。有人闯了进来，所以改成：**没登录的人什么都看不到、改不了**。
网站只有一个主人，用用户名和密码登录；登录一次管一年，一直用着就一直顺延。

## 怎么打开

代码合并上线以后什么都不变，要翻 Cloudflare 上的两个变量才生效：

| 变量 | 打开登录 | 说明 |
|---|---|---|
| `LOGIN_REQUIRED` | 设成 `1` | 登录总闸 |
| `PUBLIC_BUSINESS_MODE` | 删掉 | 公开模式。总闸打开后这个变量本来就不起作用（认出人以后照旧按工作台处理） |

**只删这一个**。`PUBLIC_BUSINESS_USER_ID`、`DAILY_NOTES_OWNER_ID`、公开工作台的账号清单这些归属变量都要留着，
认出人以后还是按它们找到主人的工作台，删了会报「配置错误」。

没动数据库结构，没有迁移，备份格式不变。

### 打开的顺序

1. 合并上线（总闸关着，什么都不变）。
2. 登记后台钥匙，把美国服务器、两个 bot、东京放日记的工具换成钥匙；公开模式下逐个核对能用（钥匙在总闸打开前就能用）。
3. 安卓 App、桌面端发好新版（原生请求会借 WebView 里的登录）。
4. 跑「第一次打开」（`first-setup`，见下面），紧接着翻变量。
5. 阿雅把设置链接私下转给主人，主人设好用户名和密码。
6. 主人在各台设备、两个 App 里各登录一次。

## 打开以后，谁能进

- **主人的浏览器**：登录 cookie（`matrix_session`，HttpOnly、Secure、SameSite=Strict，一年，用着就顺延，每台设备一天最多改一次库）。
- **后台程序**：各用自己的专用钥匙，`Authorization: Bearer hdys_<64 位十六进制>`，原来带的 `Origin`、`X-Public-Business: 1` 照旧带。
  每把钥匙只开它的调用方实际用到的方法和路径，没列的一律拒绝（以后新加的接口默认也拒绝）；永久删除、改规则、管钥匙只给主人：
  - `xiaoxiaoyu`（小小鱼）：`GET /review/**`；`PUT`、`PATCH /review/benchmark-articles/<编号>`；`POST /review/drafts`、`/review/publications`、
    `/review/publications/reconcile`；`PATCH /review/articles/<编号>`；`PUT /review/snapshots:batch`；`PUT`、`PATCH /review/notes/<编号>`；
    `PUT /review/ai/tags`；`PUT`、`PATCH /review/reports/<编号>`（每周日的周报）；`GET /work-reminders`、`PUT /work-reminders/<编号>`；
    AI 日报（见下）。
  - `erha`（二哈写作）：`GET /review/reports`、`GET`/`PUT`/`PATCH /review/reports/<编号>`；AI 日报（见下）。
  - AI 日报（两个机器人都有）：`GET /ai-reports`（没有按编号读的接口，改之前要从列表拿 content_hash）、`PUT`/`PATCH /ai-reports/<编号>`。不能删、不能读修订记录。
  - `server`（美国服务器）：`GET /backup`、`POST /todos`。备份是整站数据，钥匙按整站密码一样保管。
  - `diary`（东京放日记的工具）：`GET /drive-archive/diaries/<编号>`，只读一篇。
  - `archive`（美国服务器上每天往 Drive 抄的两个任务：日记归档、工作台镜像）：只读 `GET /note-entries`、`/note-entries/month`、
    `/daily-scores`、`/ai-reports`、`/memos`、`/memos/notes/<编号>`、`/todos`、`/work-reminders`。
  - 每把都能 `GET /auth/me`。
- **以前在设置页建的老 API 凭证**（`hdy_`，按运营账号给读或写）：只开原本就按账号范围核对的文章和数据接口
  （读：`/accounts`、`/account-profiles`、`/article-reconciliation`、`/articles`、`/articles/<编号>`、`/due-reviews`、`/observations`、
  `/daily-metrics`、`/dashboard`、`/overview`，要有 read；写：`POST /articles`、`PUT /articles/<编号>`、`PATCH /articles`、
  `POST /observations`、`POST /daily-metrics`，要有 write）。碎碎念、备忘录、提醒、日记、归档这些一律不开。「第一次打开」时全部作废。
- **照旧自己核对凭证的**：初始化（`POST /bootstrap`）、归档同步（`/drive-archive/sync`、`/drive-archive/sync/v2`，同步密钥只能开这两个）、
  录音搬运签名（`/recording-sync*`）、日记小标题签名（`/diary-titles/*`）。
- **AI 连接器（MCP）**：照旧用各自的 OAuth 令牌，以主人身份调用业务接口；碰不到登录、钥匙（含网站存的 AI 服务商钥匙 `/ai-keys`）、
  审计记录、备份恢复。新连一个要主人在同一个浏览器里先登录网站。
- 其余一律 `401 LOGIN_REQUIRED`（「请先登录」）。以后新加的接口不用登记，默认就拦。
- 网页外壳和静态文件（`/`、`/app.js`、样式、图标、`/llms.txt`、`/api-docs`）不拦，里面没有内容。

## 第一次打开：冻住旧的，再让主人设

不让第一个打开网站的人去设，也不让旧管理员在中间溜进来。「Site login keys」流程选 `first-setup`，一次做完：

- 旧密码作废（怎么输都不对），直到主人用设置链接设好新的；
- 以前所有设备的登录、没兑换的连接授权码全部作废；
- AI 连接只留主人核准的那几个（`keep` 填编号，逗号隔开；一个都不留写 `none`），其余撤销；
- 老 API 凭证全部作废；后台钥匙（`hdys_`）不动；
- 发一个一次性设置链接（库里只存哈希，默认 6 小时过期，用一次就作废，发新的旧的自动作废）。

在这之后、主人设好之前，网站只认设置链接、后台钥匙和核准留下的 AI 连接。链接过期了就再跑一次 `first-setup`（同样的 `keep`），旧密码一直是冻着的。

主人的步骤：

1. 东京：`bash artifacts/site-login-20261217/钥匙/设置链接.sh first 6 <留下的连接编号,…>`。链接写进 `../私有/设置链接.txt`。
2. 阿雅私下把链接转给主人。**密码不经过聊天**，主人自己在页面上设。
3. 主人在手机浏览器（Edge）里打开链接，设用户名（3–80 个英文字母、数字或 `. _ @ -`）和密码（至少 12 位），点「设好，进入」，这台浏览器就登录好了。
4. 电脑、安卓 App、桌面端各自打开网站，用新用户名密码登录一次，之后一年不用再登。

链接要在总闸打开**以后**用（提前点了页面会说「网站还没打开登录」，链接不作废）。

**以后忘了密码**用 `reset`（`设置链接.sh reset 6`）：只发链接、不冻结；主人用它设好新密码时，以前所有设备的登录一起作废。

## 设置 → 安全

登录以后「设置」里多一页「安全」：用户名、登录着几台设备、退出、退出所有设备、改密码（改完别的设备退出，这台留着），
还有「已连接」：能读写网站的 AI 连接、后台钥匙和老 API 凭证，不认识的点「撤销」，马上失效。

退出、退出所有设备、被别处退出或登录过期时，这台设备上存着的、随时能从网站再读到的内容（待办、碎碎念、日记、复盘的副本）一起删掉，
别的标签页一起回到登录页；还没传上去的修改、草稿和冲突留着，登录回来接着传。

打开过登录的设备，每次打开先等网站认出是谁再显示内容（不再先按手机里存的画）。网站认不出（断网、网站一时出错，或 10 秒没回应）时，
只有 7 天内登录核实过的设备能先看手机里存的，公开时期存下的身份、7 天没核实过的都不算；网站一答「没登录」就马上删掉、回登录页。
慢网和断网按同一条规矩：拿着手机的人随时能开飞行模式，单卡慢网挡不住什么，真正的上限是这 7 天。
从没见过登录的设备（总闸打开前最后一次打开过的）第一次打开时还会先画一下手机里本来就存着的，网站一说「没登录」就删。

## 登记、撤销钥匙

仓库里的手动流程「Site login keys」（`.github/workflows/site-login-keys.yml`）只收哈希，钥匙本身在东京生成：

- `bash 钥匙/后台钥匙.sh <名字> <xiaoxiaoyu|erha|server|diary|archive>`：钥匙写进 `私有/钥匙-<名字>.key`（只有东京本机账号能读）。
- `bash 钥匙/设置链接.sh <first|reset> [小时] [留下的连接编号]`：见上面。
- `bash 钥匙/撤销.sh <编号>`：也可以在网站「设置 → 安全」里点撤销。

输入框里只填哈希，**千万别把钥匙或链接本身填进去**。流程从事件文件读输入，不放进步骤环境变量；公开日志里只打印编号、种类、到期时间和改了几行。

## 输错密码

同一个用户名连着输错 5 次以后，每次要等 2、4、8……秒，最长 15 分钟；最后一次输错 1 小时后清零。原来的整体限速也还在：
正式站没开 `TRUST_CF_CONNECTING_IP`，所有人共用一份（15 分钟 100 次），被人刷满时新登录要等，已经登录的设备不受影响；
主人急着登录就让东京发 `reset` 链接（设置链接不走登录限速，设好马上进得去）。确认网站是 Cloudflare 直接进 Worker、中间没有别的转发后，
可以考虑打开 `TRUST_CF_CONNECTING_IP=1` 让限速按来源分开（不要信请求里自己报的地址）。
设置页改密码、旧的改密码接口（`PUT /auth/password`）和登录共用这份计数，交替输错也一样要等。设置链接设好以后，所有限速清零。
页面会说清是哪种情况：用户名或密码不对、试太多次要等多久、连不上网站、网站出错。

## 回退

**旧代码（#422 之前）没有总闸。**退回旧代码时，删掉公开模式只能挡住匿名改，碎碎念、备忘录、提醒这些接口仍会把正文和日期交给没登录的人；
旧版的登录页挡不住直接访问接口，也不认设置链接。所以：

- **出问题先退到也带总闸的版本**（#422 以后、能正常工作的那一版），变量不动。回退包要从带总闸的版本打。
- 真要退到 #422 之前：先在 Cloudflare 外层把 `/api/v1/*`、`/mcp`、`/oauth/*` 对外关掉（WAF 规则或维护页），
  用没登录的浏览器直接请求 `/api/v1/daily-notes`、`/api/v1/note-entries`、`/api/v1/memos`、`/api/v1/work-reminders`、
  `/api/v1/drive-archive/diaries`，确认都被拒，再退。主人这段时间用不了网站。
- 主人进不去时（忘了密码、链接过期）：东京跑 `reset`（或主人还没设过就再跑 `first-setup`）发新链接，阿雅私下转。
- 回退演练要直接请求上面几类正文接口核对被拒，不能只看首页。
- **重新开放给所有人**（去掉 `LOGIN_REQUIRED`、加回 `PUBLIC_BUSINESS_MODE=1`）：就是闯入发生时的状态，只有主人明确同意才做。

## 打开前要先换好的调用方

| 调用方 | 要改什么 | 在哪改 |
|---|---|---|
| 美国服务器每天备份 | 不再用密码登录，改成带 `server` 钥匙 `GET /api/v1/backup` | 美国服务器 haoyu 用户的备份脚本；钥匙放服务器上只有该用户能读的文件 |
| 美国服务器健康检查出错记待办 | `POST /api/v1/todos` 带 `server` 钥匙 + `Origin` + `X-Public-Business: 1`（检查本身读 `/` 和 `/api/v1/auth/me`，401 也算网站正常，不用改） | 同上 |
| 美国服务器日记归档（每天北京 06:13） | 读当天碎碎念 `GET /api/v1/note-entries?date=&category=life`、评分 `GET /api/v1/daily-scores?date=` 时带 `archive` 钥匙 | 美国服务器 OS Login 用户的 `haoduoyu_archive/sources/website_live.py` |
| 美国服务器工作台镜像（每天北京 04:45） | 读碎碎念月表、AI 日报、备忘、待办、提醒时带 `archive` 钥匙 | 同一用户的 `haoduoyu-workstation-daily/workstation_mirror.py` |
| 小小鱼 | 所有请求加 `Authorization: Bearer <xiaoxiaoyu 钥匙>` | 小小鱼自己的配置 |
| 二哈写作 | 所有请求加 `Authorization: Bearer <erha 钥匙>` | 二哈自己的配置 |
| 东京每天放日记的工具 | 放完核对时读 `GET /drive-archive/diaries/<编号>` 带 `diary` 钥匙（同步照旧用同步密钥） | 东京本机工具 |
| 日记录音补整理、录音搬运 | 不用改（同步密钥、签名） | — |
| 桌面端 3.10.0、安卓 App | 网页部分登录一次就行；原生直接发请求的（桌面录音整理、语音转写，安卓挂件）要借 WebView 里的登录，需要发新版 | 两个 App 的仓库 |
