# Drive 日记与录音归档操作说明

[一页方案](drive-archive.md) · **公开读取默认关闭。** 建表、发布、试算、同步写入、首次公开、核准原声和启用定时各自需要批准。只安装程序时，到核对文件为止。日记页开关不能保护归档接口。

| 时点 | 访客能看到什么 |
| --- | --- |
| `DRIVE_ARCHIVE_PUBLIC_READ` 缺省或值不是字符串 `1` | 归档列表、月历、搜索、详情和原声均返回 404。带同步令牌也不能预览。获授权的写入和两类索引回读仍可用 |
| 开读，但公开业务模式关闭或未设有效同步密钥 | 归档仍不可读 |
| 开读、公开业务模式开启且同步密钥有效 | 访客免登录读取符合条件的条目，包括原文、编号和路径。仍按条目状态、录音归属和反思开关筛选 |
| 上述条件满足、该段已核准且该来源播放配置齐全 | 列表和详情才给出该段的播放地址。原声留在 Drive，每次请求重新核权 |

## 先核对版本、备份与身份

1. 记录获准的站点、读端和同步程序版本，核对 Worker、目标数据库、容量和用量。备份并验证可恢复，另存归档表及私有核对资料。首次仅执行一次 [0034_drive_archive.sql](../drizzle/0034_drive_archive.sql) 的两条建表和建索引语句，核对 `visibility`、`audio_json` 和索引。已有表须核对结构，`IF NOT EXISTS` 不会补列。协议 2 沿用该表。数据库变更走手动发布，发布流程不负责迁移。
2. 停旧任务，确认相关进程已退出且锁空闲。网站同时核对 `src/drive-archive.mjs`、`src/drive-archive-audio.mjs`、`src/recording-links.mjs`、`src/recordings.mjs`、`src/backup.mjs` 及共用文件。**旧同步包及其核对程序不可沿用**，即使同为协议 2，也要重新打包并复核握手、回执、试算导出、待核账和汇总字段。同步程序从**同一提交**完整打包 `scripts/drive-archive-sync.mjs`、`scripts/drive-archive-files.mjs`、`scripts/drive-archive-review.mjs` 和 `shared/drive-archive.mjs`。核验整包、四个文件、配套 Node.js 24、ffprobe、许可和安装清单的摘要与权限。新版本单独安装，保留旧版本，禁止就地替换脚本或复用旧音频批次。
3. 同步机只用获准的独立只读 `gdrive:`，按 `shared/drive-archive.mjs` 的 `roots` 核实三个来源。跳过快捷方式。网站播放另用获准的独立只读身份，权限限获准的录音根目录，范围仅 `drive.readonly`。不得使用个人账号、归档写入身份或把同步机配置交给网站。不新增共享、不扩大权限。身份或范围无法确认就停。
4. 网站沿用 `PUBLIC_BUSINESS_MODE=1`。批准同步写入后才设置加密的 `DRIVE_ARCHIVE_SYNC_TOKEN`，至少 32 字符，建议用 32 个随机字节生成。同步机通过受限环境传入同一密钥和 `DRIVE_ARCHIVE_ORIGIN`（仅 HTTPS 源，无尾斜杠）。密钥也能核准原声，严禁交给页面、搬运任务、日志或命令行。首次 `import` 试算无需此密钥。
5. 公开读取另批。Worker 文本变量 `DRIVE_ARCHIVE_PUBLIC_READ` 在首次写入及恢复前保持未设置或文本 `0`。发布器会继承已有值，包括 `1`，每次切换前后都要核对实际运行的版本和配置。
6. 播放默认不设 `DRIVE_ARCHIVE_AUDIO`。批准后只在 Worker 加密配置 JSON 字符串，按下表选择一种身份，不混用。开读后若播放未配置、必填项缺失或来源无根，该来源的 `audio` 为空，仍在库内的有效旧地址返回 503，不访问上游。列表和详情只做本地检查，实际签名、令牌、目录和下载权限在取流时验证。配置齐全并不保证上游授权有效。

| 身份 | 必填项 |
| --- | --- |
| 独立服务账号 | `type` 为 `service_account`，本人的 `client_email`、PKCS#8 `private_key`、两个不同的根目录 ID `dedao` 与 `haoduoyu`。`private_key_id` 可选。不使用代用户授权 |
| 已批准的独立 OAuth 只读身份 | `client_id`、`client_secret`、`refresh_token` 以及该来源对应的根目录 ID。兼容单来源，另一来源不自动开启 |

## 私有执行目录与首次试算

- 预检主机、运行用户、磁盘、系统库和工具版本。核对 `rclone lsjson/copy/copyto/cat`、`--drive-skip-shortcuts`、`--files-from-raw -`、`--no-traverse`、`--count`、`--transfers`、`--retries`、`--low-level-retries`。先用合成文件在隔离目录实测只取指定一项，并确认 ffprobe 可经 `/proc/self/fd/3` 读已解除目录链接的探测文件。
- 只用本人私有的 `$HOME/drive-archive-runtime`。先对照已核准的版本目录、相对链接 `current`、属主及权限，拒绝额外文件、残缺版本和忙锁。目录和可执行工具 0700，普通文件和锁 0600。新旧版本的锁可能不同，切换期间禁止并跑。
- 每次先查上轮残留，再在家目录下新建带时间和随机后缀的独立空目录，权限 0700。核对真实位置、属主、无链接，向程序和子进程传入绝对 `TMPDIR`，以 `os.tmpdir()` 和实际建空文件确认。避开安装目录、长期状态和共享临时区。
- 下列为运行约定，须由已核对的入口逐次执行。`APPROVED_RELEASE` 是独立核验过的物理路径，不能从当前链接自行推定。先进入实际目录，始终用**相对脚本路径**和同一把锁。经 `current` 传绝对脚本名可能退出 0 却未执行。

```sh
run_drive_archive() (
  set -eu
  umask 077
  cd -P "$HOME/drive-archive-runtime/current" || exit 1
  test "$PWD" = "${APPROVED_RELEASE:?}" || exit 1
  export PATH="$HOME/drive-archive-runtime/current/bin:/usr/bin:/bin"
  export TMPDIR="${ARCHIVE_TMPDIR:?}"
  if [ "$#" -eq 1 ] && [ "$1" = import ]; then
    exec /usr/bin/env -i HOME="$HOME" PATH="$PATH" TMPDIR="$TMPDIR" \
      /usr/bin/flock -n .sync.lock node scripts/drive-archive-sync.mjs import
  fi
  /usr/bin/flock -n .sync.lock node scripts/drive-archive-sync.mjs "$@"
)
```

**首次只读试算**需另获授权。用干净环境和独立只读配置，不传站点密钥，不带 `--apply`，仅调用 `run_drive_archive import`。先取得独立可信的当次清单，逐源核准快照时间、筛选规则、基准数和已核变化。逐项检查以下结果，外层核对程序全部通过才可报 PASS。

- 原命令退出 0。`obsidian` 按日记篇数，`dedao` 与 `haoduoyu` 按录音条目数。每个来源恰好一行，`total` 均大于 0 且分别等于对应可信数，`checked == total`、`written == 0`、`waiting == 0`、`conflicts == 0`。末行必须是 `{ withdrawals: 0, apply: false }`。无输出、分布不符、来源缺失或重复、变化未解释、残留未查清都要停。
- `pending` 是日期待核，`missingDuration` 是未知时长，`review` 是疑似敏感内容。只报告汇总，私下复核异常。**试算默认无持久写入**，仅读取已有私有状态，不建状态目录，不刷新待核文字、版本和关联待核账，也不改网站。旧清单不能当成本轮结果。日记按原文读取，日期不足保留待核。没有可靠分数时返回 `null`，`score_label` 为 `?`。
- 如需留存试算依据，另行批准后由核对程序显式调用 `synchronize({mode:'import', apply:false, review, exportVersions})`。整轮成功后按来源交给回调本轮待核文字的 `[SHA-256(完整路径), 指纹]` 数组，空来源也要核对。与同轮三份来源清单一起写入全新私有目录（0700，文件 0600），拒绝覆盖，逐份核对摘要。不得另扫拼接。导出中断就隔离整组重做。普通命令行不导出，`apply:true` 禁止同时导出。
- 试算正文走管道，缺时长时可能读取整段媒体。正式导入仍需临时暂存文字并可能下载音频，预留足够空间。完成后只对确认仍属本轮且已空的目录执行 `rmdir`。中断时先确认子进程退出、锁空闲，再核对现场。保留异常残留，禁止按名称批量清理。

## 文字导入、撤下与日常同步

只读试算通过后，逐项核对公开范围，包括正文、注释、标题、附件引用、路径、编号、转写和整理。内容检查能识别部分凭据和号码，不能保证发现所有隐私，也不检查原声。默认跳过非日记目录、隐藏文件和待合并副本。根目录和日期待核目录只收完整日期命名的 Markdown，年度日记目录也可收缺日期的日记。反思目录默认排除，仅在明确获准后先在网站再在同步机设置 `DRIVE_ARCHIVE_INCLUDE_REFLECTIONS=1`。关掉网站端即可停止展示，再关闭同步机端并完成全源核对。

| 单独获准的动作 | 执行方式与边界 |
| --- | --- |
| 放行命中内容 | `run_drive_archive approve obsidian "$REVIEW_NUMBER"` 只对正式同步生成并已核对的对应清单和版本生效，不能解除录音关联冲突，替换来源和从 1 起的清单序号。路径或内容变更后须重审。未放行项跳过，已有副本在成功核对后隐藏 |
| 正式导入 | 保持关读，获准后执行 `run_drive_archive import --apply`。先写入再核对，访客仍不可读。相同版本跳过，普通导入不会核准原声 |
| 三源增量 | `run_drive_archive daily` 先核预计变化和撤下数，再单独批准 `run_drive_archive daily --apply`。完成全源核对后自动隐藏移出范围或已缺失的条目，回到范围后会重查 |
| 录音增量 | `run_drive_archive hourly` 只检查 `haoduoyu`。批准后在每次搬运成功后执行 `run_drive_archive hourly --apply`。不做全源丢失核对 |
| 手动撤下整条 | `run_drive_archive withdraw "$ENTRY_ID" --apply` 按条目 ID 持续撤下，列表、搜索、月统计、详情与播放均不再提供。不同 ID 的副本须另查 |
| 解除撤下 | `run_drive_archive release "$ENTRY_ID" --apply` 先置隐藏，待后续重新扫描。原声仍需核对授权状态 |

**首次公开前**，保持独立的外部隔离、关读和停播。逐版核对原件与批准范围，带授权分别读完 `GET /sync` 和 `GET /sync?media=1` 的所有分页，直至 `next=null`。前者核编号、指纹、状态及关联依据，后者核库内状态为 `public` 的录音、分段和当前核准资格。库内标记不能单独证明访客可读。两者均不返回正文，不能代替原件、隐藏项和撤销记录的核对。部分写入、缺账或有冲突时保持隔离。

**另获公开指令后**，才可将 `DRIVE_ARCHIVE_PUBLIC_READ` 设为文本 `1`。先在隔离内核实可见范围、撤下条目和旧链接，再按批准解除隔离。开读会整批放行符合条件的条目。此后每批新写入的可见文字也会立即公开，须逐轮核准的批次先关读。原声另批。

`daily` 与 `hourly` 即使试算也要读取网站。定时须在人工验收后另行启用，共用上述入口与锁。全源任务排在早晨归档成功后，避免重叠。锁忙、非零退出、清单变化异常和空输出都须报告。先核对已写部分，再决定重跑。

### 好多鱼录音的归属和删除

- 每轮重核全部好多鱼录音的说明，按可信站内号、来源、模式、原行归属和双向回执配对。缺可信站内号、双编号矛盾或未确权重号须另审，不凭路径、标题或日期认领，不删账解锁。核对原站归属配置 `DAILY_NOTES_OWNER_ID`，不得为凑数切换归属。得到大脑按原规则处理。
- 删除网站录音后，同条归档文字、搜索结果和原声一并隐藏，旧播放地址不可用。Drive 原件不动。找回只按当前状态和逐段授权恢复，不能解除手动撤下或撤音。未关联、缺原行、仍被删除或未验收的录音均隐藏，不得核准或重核准。
- 关联回执的 `200` 表示已验收，`410` 表示已删除，`202` 表示找回后仍待验收，均为内部状态码。只有原搬运端签名验收才能解除 `202`，不能靠同步、试算或修改搬运状态绕过。
- `waiting` 是等待验收数，`conflicts` 是归属待核数。任一非零都不能签本轮完整，即使只剩等待项也会非零退出。其余条目可能已写入，先按回读对账。等待项下轮重查，不永久锁定。试算不提交批次，不能代替站点验收。

`$HOME/.local/state/haoduoyu-drive-archive` 在项目之外，仅运行用户可读写。`<来源>-review.json` 只列路径与命中类型，版本摘要另存。`recording-link-review.json` 只放未确权重号的 `ambiguous` 和当轮冲突的 `conflicts` 两组摘要。保留历史重号依据，核对账本连续性。`audio-plan.json` 包含私有路径、编号和摘要。均不得上传、打印或写入仓库。

## 原声须逐段核准

**制单前先核准动作和范围，提交前再逐段确认本轮清单。** 首次优先点名一条。条数限制按录音条目计，一条可能包含多段。任一段未获准，整单不提交。省略范围或指定 `all` 会覆盖全部符合条件的条目，未经整批授权不得运行。以下各行是独立选择，不能顺序照跑。

| 目的 | 单独制单 |
| --- | --- |
| 核准待核段 | `run_drive_archive audio-plan audio-approve "ids:$ENTRY_ID"`。已确认来源时也可限 `dedao:1` 或 `haoduoyu:1` |
| 撤回已批段 | `run_drive_archive audio-plan audio-revoke "ids:$ENTRY_ID"`。撤回不下载原声，不改变文字和条目路径原有可见性 |
| 重新核准暂停段 | `run_drive_archive audio-plan audio-reauthorize "ids:$ENTRY_ID"`。必须点名，普通核准不会解除暂停 |

1. 制单只处理状态为 `public` 且匹配的条目，关读时也能制单。好多鱼录音核准和重核准还要求在本页 `eligible` 中，提交时站点再核一次。为便于停播，失去资格的已批段仍可撤回。优先使用清单的 SHA-256。只有核准所选段缺此摘要时，才按需读该段并核对长度、MD5、SHA-256 和版本。首次全选可能读完全部音频。第一份有效站点清单会使旧单失效，早于此步失败仍可能留旧单。
2. 仅使用本轮成功生成并经复核的单。核对动作、来源、条目、段名、数量、大小和摘要。获准后单独执行 `run_drive_archive audio-apply "$BATCH_SHA256" --apply`，摘要取本轮 `batch`。空单可能成功退出但没有任何写入。核对 `written` 和最终状态。冲突或中断须先对账，再重新制单和确认。
3. 待核、暂停、缺失的段均无链接。新增或换版需重新核准，普通同步不能解除撤回。获准开读和播放后用实际返回的地址请求单段 `Range: bytes=0-1023`，核对 206 和 `Content-Range`。Worker 逐级检查父目录与根、文件名、下载许可和 SHA-256，在转发前复查文件版本与站内授权。撤回后列表和详情去掉链接，旧地址 404，已下载或已缓冲的内容无法收回。

## 接口与版本互拒

统一前缀 `/api/v1/drive-archive`，成功响应包装为 `{data: ...}`。同步机每次请求都带 `Authorization: Bearer <同步密钥>`。版本头不能替代身份验证。

- 先 `GET /sync`，要求 `data.audioProtocol` 为数字 `2`、`data.recordingLinks === true` 且 `data.links` 为数组。每页最多 500 条，行字段仍为 `id`、`fingerprint`、`visibility`，有 `next` 就传 `after` 续取。`links` 每项为 `[本页目录号, SHA-256(JSON.stringify([站内号, 模式, 来源])), 回执状态码]`，目录号不能重复。未核实的配对没有该项。`GET /sync?media=1` 每页最多 20 条，`data.eligible` 仅列本页具备核准资格的目录号，仍须另行逐段授权。
- 新客户端只写 `POST /sync/v2`，带 `X-Archive-Audio-Version: 2`。兼容入口 `POST /sync` 也执行相同检查。令牌不符返回 401，已授权但缺版本头或版本不符返回 409，拒绝发生在读取正文前。缺版本头的旧工具不能写入。旧协议 2 工具可能仍能发请求，必须停用。新工具在普通握手缺少上述任一依据时停止写入。握手后站点退版遇 404 也要停，禁止降级重试。
- 普通写入提交 JSON 对象的 `items`，每请求最多 20 条、256 KiB。共用字段为 `id, kind, source, date, title, drive_path, fingerprint, previous`。首次 `previous` 为 `null`，以后取上次指纹。日记另传 `weekday, score, body`，分数限 0 到 10、至多一位小数。录音另传 `category, duration_ms, transcript, organized, audio`。好多鱼录音须再传私有 `site_recording`，含 `id, mode, source`。每段含 `{id, name, md5}`，无原声传空数组。同步缺 MD5 会被拒绝，授权由独立动作管理。构造见 [materialize](../scripts/drive-archive-files.mjs)。每请求独立提交，跨请求可能部分成功。
- 仅普通写入收到 `409 ARCHIVE_LINK_CONFLICT`，并同时具备 `atomic=true`、`written=0`、与本次请求体摘要一致的 `batch`、指向本批录音的合法零基 `index` 和布尔 `wait` 时，才可剔除该项后重提其余条目。`wait=true` 记为等待，`false` 记为冲突。缺少证明、其他错误或传输中断均须停下并核对，不得盲目重放。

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
| GET /recordings/{id}/audio/{playId} | 只使用本条目 `audio` 返回的 `{name,url}` 中的同源 `url`，按数组顺序播放，禁止拼接数字序号或保留旧链接 |

两个目录的搜索项都返回命中句 snippet 和命中字段 match_field（title、body、transcript 或 organized），长句截取匹配点附近的文字，非搜索时两者为 null。摘要在正文开头 1280 字中取可读部分，最多 90 字加省略号。命中句来自原文，可能包含 Markdown 标记。务必按文本显示，例如 textContent，禁止作为 HTML 插入。date 只接受完整有效日期，和年月、待核互斥。

归档录音列表含 drive_path 和 audio，与详情格式一致。网站原有 /api/v1/recordings 的条目，只在原录音归属、来源和类型都对得上，双向回执都已验收，且归档当前可公开读取时，才多带一个归档目录编号 archive_id。合并卡片、打开详情和改名后回听，都只用 archive_id 查 /recordings/{archive_id}，再按 audio 中的 URL 顺序播放。drive_path、标题或日期相同都不合并，也不代找原声。没有 archive_id 时两边分开显示，网站那条提示暂无原声，原因可能是尚未同步、未关联、已删除、被撤下或待验收。drive_path 只用于显示和搬运端核对，不能证明归属或授权。路径请原样保留根目录名，无 gdrive: 前缀或尾斜杠。

两个目录均支持 year、month、pending、q、limit（默认 50，最多 100）、offset。pending=1 与年月互斥。不带日期条件时包含待核。q 最长 120 个 UTF-16 单元，按原文连续匹配，英文 ASCII 忽略大小写，百分号和下划线只匹配自身。返回 items 和 next，下一页传 offset=next，null 表示结束。目录含 id、kind、source、date（待核为 null）、weekday、title、score、category、duration_ms、audio_count。

公开的 `id` 是日记文件或录音目录编号，用于详情和播放路由。`drive_path` 可能含可识别的名称。需隐藏时须先为读写两端约定稳定代号和去重依据。段文件 ID、校验值、审批信息和令牌不属于公开字段。

## 撤销与回退

只停公开读取时关闭 `DRIVE_ARCHIVE_PUBLIC_READ`。仅停播可移除播放配置。要连同步一起停，先维持外部隔离，停任务、关闭公开读取，移除同步密钥和播放配置，确认在途请求结束。核查进程、锁、两端版本、已提交批次与可恢复副本。关读不会撤销已批段，需要撤销时在受控条件下使用协议 2 对账和撤回。

**关停要分两步核验。** 已知可见的详情返回 404 只说明当前请求读不到，不能证明同步也停了。在已确认数据库初始化完成、`PUBLIC_BUSINESS_MODE=1` 且请求直达目标 Worker 时，另查不带令牌的 `GET /api/v1/drive-archive/sync`。有效同步密钥仍在时返回 401，未配置或长度不足时返回 404。外部拦截、错误版本或关闭公开业务模式也可能导致 404，须核实实际配置。

该开关只保护当前版本的归档入口，不能替代独立隔离和公开审批。旧版本、别名、缓存、已发响应以及原录音、打字稿等独立接口须另查。**退回不识别开关的旧版前，先确认目标版本也已移除同步密钥和播放配置**，无法确认就保持隔离、不切换。不要让旧工具写新表。

按已核验的安装回退流程撤下运行入口，保留版本目录、清单与锁。撤链接不会恢复数据库或撤销已发授权。优先保留新增表，业务备份不含归档副本及 `audio_json` 的核准状态。关联回执复用 `idempotency` 表，按归属导出仅保留本人的可核实关联回执，全量备份保留全部。恢复时先关读，对照同一时点的原行、双向回执、待核账、归档副本、撤下记录和当前授权。旧版可能不识别删除联动，回退时保持隔离、关读和停播，核查缺原行、已删除和待验收项确实不可见后才能另行申请开放。

## 日记页保存和早晨归档

三个开关 `PUBLIC_BUSINESS_MODE=1`、`RECORDING_LIBRARY=1`、`DIARY_PAGE=1` 都打开后，新保存接口才可用。沿用同源公开写入（Origin 和 X-Public-Business），已有登录会话仍核对本人身份与 CSRF。网站仍然公开，任何能打开页面的访客也能提交修改。按页面约定只编辑北京时间的今天，往日只从归档读取。

- GET /api/v1/diary-inputs/{日期} 取今天的打字稿，data 为 {date,text,version}，未写时空串、版本 0。PUT 同地址提交 {text,version,save_id}。传空字符串可清空，照常核对版本并留存清空前的原稿。页面需允许打字稿提交空字符串。每版最多 64 KiB（UTF-8 字节），每天最多 200 版，超出分别返回 413、409。第 200 版有内容时仍能用最新版本号提交一次空字符串，得到第 201 版空稿。旧稿全部保留，当天不能再追加版本。同一个保存编号仍可安全重试。
- PUT /api/v1/recordings/{id}/transcript 提交 {transcript,version,save_id}，返回更新后的录音详情。限当天已完成且尚未归档的日记录音。保留原声和每段原始识别结果。转写仍需非空。两种文字都不自动改字。公开保存允许提到证件、银行卡、密码这些词，识别疑似真实凭据时拒收并说明类型，不回显号码或密钥。次日从 Drive 导入仍按更严格的词语规则重新核对。
- save_id 用 UUID。相同请求重试不重复写，过时版本和复用编号提交不同内容返回 409。保留输入后重新加载核对。打字稿按账号和日期保留最新版，每次覆盖或清空都在独立回执里留下上一版。公开接口不返回旧稿。
- 原签名 GET /api/v1/recording-sync/diary/{日期} 仍返回 items，录音的 transcript 和 bundle.transcript_md 都是修订后的全文。当天有非空打字稿时另加 input，含 date、text、version、updated_at。清空后和只含空白时省略 input。录音待搬清单不混入打字稿。
- 早晨归档程序须单独验收。先在隔离环境确认无录音也能归档、修订转写生效、清空和重跑正确。旧版会忽略 input，确认获准的归档程序已兼容后才可另行开启日记页。

## 从备份取回打字稿

用站长账号导出的最新业务备份，在有本仓库代码的本机用 Node.js 24 运行。以下命令只读本地备份，核对校验和后按日期找稿，不访问网站或 Drive，也不改数据库。备份和取出的原稿应保存在私有目录。每日备份若为 .json.gz，先在本机私有目录设置 `umask 077`，使用 `gunzip -k "$BACKUP_GZ"` 保留压缩原件，再将 BACKUP_FILE 设为解压出的 .json 路径。

```sh
# 查看目标日期的版本号和保存时间，不打印正文
node scripts/diary-input-recover.mjs "$BACKUP_FILE" "$DAY"
# DAY 用 YYYY-MM-DD，VERSION 为要取回的版本号
node scripts/diary-input-recover.mjs "$BACKUP_FILE" "$DAY" "$VERSION"
```

第二条命令会在用户主目录下新建仅本人可读的目录，单独写出原文并提示路径。核对后，今天的稿件可用当天最新版本重新保存，历史稿件留给主人核对。脚本不会自动覆盖当前内容。备份中没有的版本无法取回。旧稿也会增加备份体积，若每天都达到上限，单日正文最多约 12.5 MiB，另有 JSON 和数据库开销。

## 旧录音的声音现去 Drive 取（网站 114 起）

网站不存声音，也不做缓存。访客点播放，网站用只读服务账号去 Drive 取一块转给他。网站 112 的原声副本（`ARCHIVE_AUDIO_*` 绑定和 `/drive-archive/sync/v2/audio`）已停用并从代码里去掉。没有数据库迁移。

- 只回分块请求，一次最多 512 KB，24 kbps 的录音约 3 分钟。播放器自己接着要下一块。没带 `Range` 的整份请求回 416，不去问 Drive。
- 每一块都重新核对：条目还公开、播放编号还有效、文件的位置、名字、格式、下载许可和放行时的 SHA-256 没变，各层目录一直连到获准的根目录。核对完之前一个字节也不发。
- 文件取之前、取之后各核对一次，两次的 Drive 修订号（`version`）必须一样。取之前就换过内容的，声音都不去取；取的时候换了又换回来，指纹看不出来，修订号看得出来，这一块不发，回 503，再点一次会重新取。
- 听到一半撤下，就要不到后面的块。但播放器会提前多取一些，已经取到手的还能听完，长的可能有十来分钟；下载走的收不回来。
- 放行时可以多带 `folders`，是从录音目录往上数的各层目录编号，最多 4 个。它只用来同时发出查询，少等几个来回，不代替核对。`folders[0]` 是录音目录本身，所以条目编号可以另取一个不透明的，公开网址里就没有 Drive 编号。没带 `folders` 的，条目编号仍须是录音目录编号。
- 访问 Google 的短令牌只留在内存里，最多 55 分钟，换了配置或被拒就作废。作废钥匙后，内存里的短令牌最多还能用这么久；要马上停播，就移除 `DRIVE_ARCHIVE_AUDIO`，或把录音全部撤下。
- Google 每个请求最多等 8 秒，超时、断网、限流都回 503「Google Drive 暂时没给出声音，请稍后再试」。页面等 4 秒没出声会先说一句，失败后再点一次从断的地方接着取。

同步索引可加 `kind=diary` 或 `kind=recording`，只看一类；不带时和原来一样。
