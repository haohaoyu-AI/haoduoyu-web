# Drive 日记与旧录音接入说明

[一页方案](drive-archive.md) · 本次只交付网站数据接口、同步脚本和说明。以下步骤留给获准上线后的部署人员。未配置时接口关闭。

## 发布、试跑和启用

1. **先保存回退点。** 核对批准的代码版本、现有 Worker 版本、生产 DB 绑定、剩余容量和当日用量。保存数据库备份并核验可读。新表和索引只需执行一次 [0034_drive_archive.sql](../drizzle/0034_drive_archive.sql)，通过 Cloudflare D1 控制台在目标 DB 按顺序执行两条 CREATE，核对表名和索引，确认有 visibility 列。若隔离库用过本 PR 的旧草案，CREATE 不会补列，先备份后另建空测试库核对。无需重放旧迁移。这个 PR 含数据库变更，走 Manual Cloudflare production release，发布工作流不会替你迁移。
2. **配置 Worker。** 沿用公开站的 `PUBLIC_BUSINESS_MODE=1`。用密码管理器生成 32 个随机字节的十六进制字符串，在 Worker 新增加密 Secret `DRIVE_ARCHIVE_SYNC_TOKEN`，同步机保管同一份。未设置或短于 32 字符时归档目录和同步接口返回 404。设置后访客无需登录即可看、搜和听。导入前确认目录内所有内容都打算公开，包括原文中的注释、文件路径和附件引用。
3. **配置播放。** 另设 Worker Secret `DRIVE_ARCHIVE_AUDIO`，值为 JSON 对象。字符串字段 `dedao`、`haoduoyu` 分别是两个录音根文件夹网址末尾的 ID，`client_id`、`client_secret`、`refresh_token` 来自单独的 [Google OAuth 离线授权](https://developers.google.com/identity/protocols/oauth2/web-server)。启用 Drive API，仅申请 [drive.readonly](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)。它能读取授权账号可访问的全部文件，优先用已仅能读两个录音目录的账号，不把现有归档机的读写凭证交给网站。不要改 Drive 分享权限。未配置时文字可读、音频返回 503。Worker 每次核对音频名称、类型、条目目录和逐级父目录，直到匹配配置的根 ID，文件移走就停止转发。客户端只能传条目 ID 和段号。
4. **准备同步机。** 在美国服务器归档用户下准备 Node.js 24、rclone、ffprobe（ffmpeg 包），确保 PATH 可见。用有只读权限的 `gdrive:` 远端，核对 `Obsidian知识库/日记`、`得到大脑备份`、`好多鱼录音` 三处。把下列四个文件按相对路径放进 `~/opt/drive-archive/`，不依赖 npm 包。

   - `scripts/drive-archive-sync.mjs`
   - `scripts/drive-archive-files.mjs`
   - `scripts/drive-archive-review.mjs`
   - `shared/drive-archive.mjs`

5. **运行。** 归档用户在 `~/.config/drive-archive.env` 写两行安全的 shell 变量赋值，权限 600，设 `DRIVE_ARCHIVE_ORIGIN=https://haoduoyu.xyz` 和 `DRIVE_ARCHIVE_SYNC_TOKEN`。不要放入仓库、日志或命令行参数。先在隔离环境用合成数据验证，再按批准范围导入。下面三条脚本命令分别运行，核对上一步再继续。

```sh
cd ~/opt/drive-archive
umask 077
set -a
. ~/.config/drive-archive.env
set +a
# 首次试算，只读 Drive，不访问网站
flock -n .sync.lock node scripts/drive-archive-sync.mjs import
# 确认后首次写入，重复运行会核对全部文件，相同版本跳过写入
flock -n .sync.lock node scripts/drive-archive-sync.mjs import --apply
# 增量试算，只读网站清单与 Drive，重新核对待确认内容，已放行且未变的条目直接跳过
flock -n .sync.lock node scripts/drive-archive-sync.mjs daily
```

6. **定时。** 待首次核对无误，在同一归档用户下新建独立定时任务，排在原有两个归档任务之后。若服务器使用 UTC，下面的 crontab 每天北京时间 06:30 执行。设置好该用户的 PATH 和失败通知，原有归档任务不用改。

```cron
30 22 * * * cd "$HOME/opt/drive-archive" && umask 077 && set -a && . "$HOME/.config/drive-archive.env" && set +a && flock -n .sync.lock node scripts/drive-archive-sync.mjs daily --apply
```

**录音搬完即补索引。** 等每小时搬运录音的任务启用后，建议在它成功完成后调用下面这条命令（使用上面的工作目录、环境和同一把锁）。hourly 只查「好多鱼录音」的变化，每日任务仍负责三个来源和丢失核对。不要把同步密钥传入搬运程序。原声已清、索引还没推完或某次失败时会有短暂空档，下一轮 hourly 或 daily 会补。这里不更改原有搬运或清缓存逻辑。

```sh
flock -w 300 .sync.lock node scripts/drive-archive-sync.mjs hourly --apply
```

## 公开前核对、撤下和重新放行

- 只收日记根目录内按完整年月日命名的 Markdown、年度日记目录中的 Markdown，以及日期待核目录内按完整年月日命名的 Markdown。跳过其他资料目录、待合并副本和隐藏文件。没有可靠日期的年度日记仍进入待核。
- 「反思」默认不导入。主人同意后才可在 Worker 和同步机同时设置 `DRIVE_ARCHIVE_INCLUDE_REFLECTIONS=1`，只收这个目录直接存放的 Markdown，仍做内容检查，缺日期进待核。启用时先配 Worker 再配同步机。关闭 Worker 开关即停止展示该目录，关闭同步机开关并完成 daily 后，旧副本也会隐藏。
- 对将公开的路径、标题、正文、转写和整理稿检查常见密码标志、证件号、银行卡号和接口密钥。命中时整条略过，已有副本会在本轮成功结束时隐藏。同步机和网站各检查一次。导入时保留敏感词筛查。证件号单独识别带出生日期的 18 位号码，银行卡号核对开头、长度和校验位。跳过归档校验码和常见图片链接的参数名。未放行的录音不下载原声量时长。这是启发式检查，不检查音频内容，不能保证发现所有隐私。
- 试算也会更新本机 `~/.local/state/haoduoyu-drive-archive/` 中的 `obsidian-review.json`、`dedao-review.json` 和 `haoduoyu-review.json`。目录权限 700、文件权限 600。待确认清单只列路径和命中类型，单独的版本文件只存摘要。不要把这些文件放进 Git、Drive 或公开日志。脚本只记录条数。主人核对原件并明确同意后，才可放行所核对的那一版。先锁定任务，核对当前清单顺序，序号从 1 开始。更改内容或路径后旧放行自动失效，仍可疑的条目会再次列入清单。

```sh
# 仅示范命令格式，序号须替换成主人确认的项目
flock -n .sync.lock node scripts/drive-archive-sync.mjs approve obsidian "$REVIEW_NUMBER"
flock -n .sync.lock node scripts/drive-archive-sync.mjs daily --apply
# id 是目录接口返回的单篇日记或录音条目编号
flock -n .sync.lock node scripts/drive-archive-sync.mjs withdraw "$ENTRY_ID" --apply
# 只有再次获准时才解除手动撤下，下一轮重新检查后再公开
flock -n .sync.lock node scripts/drive-archive-sync.mjs release "$ENTRY_ID" --apply
```

完整 import 或 daily 成功读完三处清单才会自动隐藏缺失条目。撤下只影响归档目录、搜索、月统计、详情和原声地址，不删除数据库或 Drive 的内容，也不会删除原有录音库和碎碎念中的独立来源。手工撤下按 Drive ID 持续生效，换了 ID 的副本要另行检查。对自动隐藏的条目，原文件回到范围后会重新扫描。试算只报告预计撤下数。并发时按上一版指纹核对，冲突后重跑。

## 怎么核对和恢复

- 三个来源各有一行统计。total 是目标条目数，checked 是本次读过正文的条目数，pending 和 missingDuration 只统计这批中的待核日期和未知时长，review 是待确认数，written 是实际写入数。即便只改路径或保留原修改时间，文件 MD5 或路径变化也会触发更新。解析规则变更时增加脚本内指纹版本。无本地进度文件，直接与网站对账。
- 脚本只使用 rclone lsjson 以及从 Drive 到本机新临时目录的 copy、copyto，跳过快捷方式和 versions。录音以文件夹为单位，按说明里的业务日、文件夹日期依次取值，明确待核优先。音频没有说明时长时，逐个临时下载并用 ffprobe 读取，首次可能要传约 570 MB 到同步机。预留文字加最大单条音频的临时空间。正常结束或报错都会清理，机器意外重启后注意检查临时目录。文字校验 MD5 和 UTF-8，不裁剪或重排。
- 非零退出要查看。退出 1 常见于校验失败、凭证失效、超出大小或写入冲突。修复后重跑 daily 即可，已提交的批次不会再写。仍在的录音文件夹内某份文字被移走则该字段会随副本更新为空。改名请保留原文件或目录 ID。没有按日期去重，同一天可有多条。
- 验收时对照一条有分数的日记、一条日期待核记录、两种来源录音和中文搜索。对详情里的 audio URL 请求 `Range: bytes=0-1023`，核对 206 与 Content-Range。播放受 Google 可用性、授权及流量限制影响，首次请求还需检查目录。正文按不可信 Markdown 处理，后续页面须禁用原始 HTML 或做安全过滤。
- **回退**　停掉新增定时任务，关闭 DIARY_PAGE，移除这两个 Worker Secret 关闭归档接口，通过手动发布恢复之前的 Worker，保留新增表即可。若明确要移除表，先另存并核验 D1 备份、确认没有只留在网站上的资料，再人工执行 `DROP TABLE IF EXISTS matrix_drive_archive;`（连带移除该索引）。恢复时重建表并从 Drive 重导。旧业务备份格式未变，恢复业务库不会自动带回此副本。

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

同步机两个请求都带 `Authorization: Bearer <同步密钥>`。每条公共字段为 id（日记文件或录音目录的 Drive ID）、kind、source、date（YYYY-MM-DD 或 null）、title、drive_path（从上述根目录名开始）、fingerprint（64 位小写十六进制）、previous（首次 null，以后取上次指纹）。日记 kind=diary、source=obsidian，另传 weekday、score、body。分数只收 0 到 10，最多一位小数。拿不准的分数仍用 null 兼容页面，score_label 返回 ?，不计入均分。录音 kind=recording、source=dedao 或 haoduoyu，另传 category、duration_ms、transcript、organized 和 audio（每项为 id、name）。空缺字段传 null，音频缺失传空数组。实际构造见 [materialize](../scripts/drive-archive-files.mjs)。旧指纹冲突返回 409，请重新拉清单。


## 日记页保存和早晨归档

三个开关 `PUBLIC_BUSINESS_MODE=1`、`RECORDING_LIBRARY=1`、`DIARY_PAGE=1` 都打开后，新保存接口才可用。沿用同源公开写入（Origin 和 X-Public-Business），已有登录会话仍核对本人身份与 CSRF。网站仍然公开，任何能打开页面的访客也能提交修改。按页面约定只编辑北京时间的今天，往日只从归档读取。

- GET /api/v1/diary-inputs/{日期} 取今天的打字稿，data 为 {date,text,version}，未写时空串、版本 0。PUT 同地址提交 {text,version,save_id}。传空字符串可清空，照常核对版本并留存清空前的原稿。页面需允许打字稿提交空字符串。每版最多 64 KiB（UTF-8 字节），每天最多 200 版，超出分别返回 413、409。第 200 版有内容时仍能用最新版本号提交一次空字符串，得到第 201 版空稿。旧稿全部保留，当天不能再追加版本。同一个保存编号仍可安全重试。
- PUT /api/v1/recordings/{id}/transcript 提交 {transcript,version,save_id}，返回更新后的录音详情。限当天已完成且尚未归档的日记录音。保留原声和每段原始识别结果。转写仍需非空。两种文字都不自动改字。公开保存允许提到证件、银行卡、密码这些词，识别疑似真实凭据时拒收并说明类型，不回显号码或密钥。次日从 Drive 导入仍按更严格的词语规则重新核对。
- save_id 用 UUID。相同请求重试不重复写，过时版本和复用编号提交不同内容返回 409。保留输入后重新加载核对。打字稿按账号和日期保留最新版，每次覆盖或清空都在独立回执里留下上一版。公开接口不返回旧稿。
- 原签名 GET /api/v1/recording-sync/diary/{日期} 仍返回 items，录音的 transcript 和 bundle.transcript_md 都是修订后的全文。当天有非空打字稿时另加 input，含 date、text、version、updated_at。清空后和只含空白时省略 input。录音待搬清单不混入打字稿。
- 在隔离副本上应用 [早晨归档补丁](../scripts/diary-morning.patch)。目标是已含 recording_sync.py、recording_diary.py 的归档候选版本，在副本根目录用 `patch --dry-run --fuzz=0 -p1 < /path/to/diary-morning.patch` 检查，再去掉 --dry-run 应用。先备份，重新走该归档程序的校验、打包、验收和回退流程，不能在旧签名包上直接替换文件。补丁使用原签名请求，将打字稿作为独立来源放进当日网站文字区，无录音也能写。按天和来源去重，已入库后再变更时转人工核对，不覆盖手改。旧版本会忽略 input，故先更新归档程序再启用日记页。

## 从备份取回打字稿

用站长账号导出的最新业务备份，在有本仓库代码的本机用 Node.js 24 运行。以下命令只读本地备份，核对校验和后按日期找稿，不访问网站或 Drive，也不改数据库。备份和取出的原稿应保存在私有目录。每日备份若为 .json.gz，先在本机私有目录设置 `umask 077`，使用 `gunzip -k "$BACKUP_GZ"` 保留压缩原件，再将 BACKUP_FILE 设为解压出的 .json 路径。

```sh
# 查看目标日期的版本号和保存时间，不打印正文
node scripts/diary-input-recover.mjs "$BACKUP_FILE" "$DAY"
# DAY 用 YYYY-MM-DD，VERSION 为要取回的版本号
node scripts/diary-input-recover.mjs "$BACKUP_FILE" "$DAY" "$VERSION"
```

第二条命令会在用户主目录下新建仅本人可读的目录，单独写出原文并提示路径。核对后，今天的稿件可用当天最新版本重新保存，历史稿件留给主人核对。脚本不会自动覆盖当前内容。备份中没有的版本无法取回。旧稿也会增加备份体积，若每天都达到上限，单日正文最多约 12.5 MiB，另有 JSON 和数据库开销。
