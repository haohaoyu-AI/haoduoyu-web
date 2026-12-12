# Drive 日记与旧录音接入说明

[一页方案](drive-archive.md) · 本次只交付网站数据接口、同步脚本和说明。以下步骤留给获准上线后的部署人员。未配置时接口关闭。

## 发布、试跑和启用

1. **先保存回退点。** 核对批准的代码版本、现有 Worker 版本、生产 DB 绑定、剩余容量和当日用量。保存数据库备份并核验可读。新表和索引只需执行一次 [0034_drive_archive.sql](../drizzle/0034_drive_archive.sql)，通过 Cloudflare D1 控制台在目标 DB 按顺序执行两条 CREATE，核对表名和索引。无需重放旧迁移。这个 PR 含数据库变更，走 Manual Cloudflare production release，发布工作流不会替你迁移。
2. **配置 Worker。** 沿用公开站的 `PUBLIC_BUSINESS_MODE=1`。用密码管理器生成 32 个随机字节的十六进制字符串，在 Worker 新增加密 Secret `DRIVE_ARCHIVE_SYNC_TOKEN`，同步机保管同一份。未设置或短于 32 字符时所有新接口返回 404。设置后访客无需登录即可看、搜和听。导入前确认目录内所有内容都打算公开，包括原文中的注释、文件路径和附件引用。
3. **配置播放。** 另设 Worker Secret `DRIVE_ARCHIVE_AUDIO`，值为 JSON 对象。字符串字段 `dedao`、`haoduoyu` 分别是两个录音根文件夹网址末尾的 ID，`client_id`、`client_secret`、`refresh_token` 来自单独的 [Google OAuth 离线授权](https://developers.google.com/identity/protocols/oauth2/web-server)。启用 Drive API，仅申请 [drive.readonly](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)。它能读取授权账号可访问的全部文件，优先用已仅能读两个录音目录的账号，不把现有归档机的读写凭证交给网站。不要改 Drive 分享权限。未配置时文字可读、音频返回 503。Worker 每次核对音频名称、类型、条目目录和逐级父目录，直到匹配配置的根 ID，文件移走就停止转发。客户端只能传条目 ID 和段号。
4. **准备同步机。** 在美国服务器归档用户下准备 Node.js 24、rclone、ffprobe（ffmpeg 包），确保 PATH 可见。用有只读权限的 `gdrive:` 远端，核对 `Obsidian知识库/日记`、`得到大脑备份`、`好多鱼录音` 三处。把下列三个文件按相对路径放进 `~/opt/drive-archive/`，不依赖 npm 包。

   - `scripts/drive-archive-sync.mjs`
   - `scripts/drive-archive-files.mjs`
   - `shared/drive-archive.mjs`

5. **运行。** 归档用户在 `~/.config/drive-archive.env` 写两行安全的 shell 变量赋值，权限 600，设 `DRIVE_ARCHIVE_ORIGIN=https://haoduoyu.xyz` 和 `DRIVE_ARCHIVE_SYNC_TOKEN`。不要放入仓库、日志或命令行参数。先在隔离环境用合成数据验证，再按批准范围导入。下面三条脚本命令分别运行，核对上一步再继续。

```sh
cd ~/opt/drive-archive
umask 077
set -a
. ~/.config/drive-archive.env
set +a
# 首次试算，只读 Drive，不访问网站
node scripts/drive-archive-sync.mjs import
# 确认后首次写入，重复运行会核对全部文件，相同版本跳过写入
flock -n .sync.lock node scripts/drive-archive-sync.mjs import --apply
# 增量试算，只读网站清单与 Drive，刚同步完应显示 checked 为 0
node scripts/drive-archive-sync.mjs daily
```

6. **定时。** 待首次核对无误，在同一归档用户下新建独立定时任务，排在原有两个归档任务之后。若服务器使用 UTC，下面的 crontab 每天北京时间 06:30 执行。设置好该用户的 PATH 和失败通知，原有归档任务不用改。

```cron
30 22 * * * cd "$HOME/opt/drive-archive" && umask 077 && set -a && . "$HOME/.config/drive-archive.env" && set +a && flock -n .sync.lock node scripts/drive-archive-sync.mjs daily --apply
```

**录音搬完即补索引。** 等每小时搬运录音的任务启用后，建议在它成功完成后调用下面这条命令（使用上面的工作目录、环境和同一把锁）。hourly 只查「好多鱼录音」的变化，每日任务仍负责三个来源和丢失核对。不要把同步密钥传入搬运程序。原声已清、索引还没推完或某次失败时会有短暂空档，下一轮 hourly 或 daily 会补。这里不更改原有搬运或清缓存逻辑。

```sh
flock -w 300 .sync.lock node scripts/drive-archive-sync.mjs hourly --apply
```

## 怎么核对和恢复

- 三个来源各有一行统计。total 是目标条目数，checked 是本次读过正文的条目数，pending 和 missingDuration 只统计这批中的待核日期和未知时长，written 是实际写入数。即便只改路径或保留原修改时间，文件 MD5 或路径变化也会触发更新。解析规则变更时增加脚本内指纹版本。无本地进度文件，直接与网站对账。
- 脚本只使用 rclone lsjson 以及从 Drive 到本机新临时目录的 copy、copyto，跳过快捷方式和 versions。录音以文件夹为单位，按说明里的业务日、文件夹日期依次取值，明确待核优先。音频没有说明时长时，逐个临时下载并用 ffprobe 读取，首次可能要传约 570 MB 到同步机。预留文字加最大单条音频的临时空间。正常结束或报错都会清理，机器意外重启后注意检查临时目录。文字校验 MD5 和 UTF-8，不裁剪或重排。
- 非零退出要查看。退出 1 常见于校验失败、凭证失效、超出大小或写入冲突。修复后重跑 daily 即可，已提交的批次不会再写。退出 3 表示网站有 Drive 当前清单里找不到的编号，按机器接口与本地清单核对，保留网站副本，绝不自动删除。整条消失会保留，仍在的录音文件夹内某份文字被移走则该字段会随副本更新为空。改名请保留原文件或目录 ID。没有按日期去重，同一天可有多条。
- 验收时对照一条有分数的日记、一条日期待核记录、两种来源录音和中文搜索。对详情里的 audio URL 请求 `Range: bytes=0-1023`，核对 206 与 Content-Range。播放受 Google 可用性、授权及流量限制影响，首次请求还需检查目录。正文按不可信 Markdown 处理，后续页面须禁用原始 HTML 或做安全过滤。
- **回退**　停掉新增定时任务，移除这两个 Worker Secret 关闭新接口，通过手动发布恢复之前的 Worker，保留新增表即可。若明确要移除表，先另存并核验 D1 备份、确认没有只留在网站上的资料，再人工执行 `DROP TABLE IF EXISTS matrix_drive_archive;`（连带移除该索引）。恢复时重建表并从 Drive 重导。旧业务备份格式未变，恢复业务库不会自动带回此副本。

## 给页面和同步机的接口

统一前缀 `/api/v1/drive-archive`，成功返回 `{data: ...}`。以下为合成示例。

| 方法和路径 | 结果 |
| --- | --- |
| GET /diaries?year=2016 | 日记目录，按日期和 ID 倒序，summary 为一行纯文字摘要 |
| GET /diaries/months?year=2016 | 返回 year 字符串、total 篇数和 12 个按月升序的 months 项，每项如 {"month":"2016-02","count":2}，空月为 0 |
| GET /diaries?date=2016-02-29 | 当天全部日记，可按 next 翻页，同一天多篇分别计数 |
| GET /recordings?date=2020-01-03&category=01-语音速记 | 当天语音，另支持 source=haoduoyu 或 dedao |
| GET /recordings?drive_path=完整目录 | 用 URLSearchParams 编码录音的完整 drive_path，精确匹配，返回目录结构 |
| GET /recordings?month=2020-01&q=海风 | 该月录音，搜索标题、转写和 AI 整理 |
| GET /diaries?pending=1&q=海风 | 日期待核的日记，搜索标题和正文 |
| GET /diaries/{id} 或 /recordings/{id} | 详情含 drive_path、body 或 transcript、organized、audio |
| GET /recordings/{id}/audio/0 | 第一段音频，支持单个字节范围，按 audio 数组顺序播放 |
| GET /sync?after={id} | 仅同步机，每次最多 500 个 id 和 fingerprint，首轮省略 after，按 next 继续 |
| POST /sync | 仅同步机，JSON 对象 items 数组，一批最多 20 条、256 KiB，整批提交，返回 written |

两个目录的搜索项都返回命中句 snippet 和命中字段 match_field（title、body、transcript 或 organized），长句截取匹配点附近的文字，非搜索时两者为 null。摘要在正文开头 1280 字中取可读部分，最多 90 字加省略号。命中句来自原文，可能包含 Markdown 标记。务必按文本显示，例如 textContent，禁止作为 HTML 插入。date 只接受完整有效日期，和年月、待核互斥。

归档录音列表含 drive_path 和 audio，与详情格式一致。网站原有 /api/v1/recordings 的条目已带 drive_path。按相同路径去重，遇到 AUDIO_ARCHIVED 时用 drive_path 精确查找，按 audio 中的 URL 顺序播放。查不到时显示待同步，多个同名目录需核对，别凭日期或标题猜是哪条。路径请原样保留根目录名，无 gdrive: 前缀或尾斜杠。

两个目录均支持 year、month、pending、q、limit（默认 50，最多 100）、offset。pending=1 与年月互斥。不带日期条件时包含待核。q 最长 120 个 UTF-16 单元，按原文连续匹配，英文 ASCII 忽略大小写，百分号和下划线只匹配自身。返回 items 和 next，下一页传 offset=next，null 表示结束。目录含 id、kind、source、date（待核为 null）、weekday、title、score、category、duration_ms、audio_count。

同步机两个请求都带 `Authorization: Bearer <同步密钥>`。每条公共字段为 id（日记文件或录音目录的 Drive ID）、kind、source、date（YYYY-MM-DD 或 null）、title、drive_path（从上述根目录名开始）、fingerprint（64 位小写十六进制）、previous（首次 null，以后取上次指纹）。日记 kind=diary、source=obsidian，另传 weekday、score、body。录音 kind=recording、source=dedao 或 haoduoyu，另传 category、duration_ms、transcript、organized 和 audio（每项为 id、name）。空缺字段传 null，音频缺失传空数组。实际构造见 [materialize](../scripts/drive-archive-files.mjs)。旧指纹冲突返回 409，请重新拉清单。
