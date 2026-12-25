# 源码保全范围

codex/ui-refactor-20261021 的 f8050c8 是 Sites v6 运行源码备份。opt/phase1-foundation 在其上恢复经审查的合成测试、预览和 CI。远端保存与 CI 成功必须以实际 GitHub 提交和 PR 状态为准，不能用本地 commit 代替。

公开材料不包含生产数据库、原生产派生复刻、运行凭据、完整旧证据包或私有历史 bundle。已有源码业务识别常量不是生产数据库导出。不要加入 .preview、.env、备份或整体截图证据。

原始扫描与详细取证留在受限工作区，本分支仅提交净化摘要及精确历史误报指纹；这不证明所有历史和其他存储绝无隐私数据。GitHub 保存、正式 Sites 源仓保存、版本保存和部署分别核验，见 docs/RUNBOOK.md。

## OpenAI review backup v16 (migration 0020)

New exports use `haoduoyu-matrix-d1-v16`: 36 restored tables plus 3 intentionally
reset runtime tables in the independent inventory. They now include all eight
content-review tables introduced in migrations 0015–0018, together with
`matrix_openai_review_config` and `matrix_openai_review_runs`. Earlier v15 exports
omitted the eight content-review collections. Those omitted rows cannot be
recovered from an old backup; retain the original database and obtain a new
complete export before any migration or recovery. Do not substitute a scoped
HTTP export for an operator's whole-database backup.

All ten review collections are private to the exporting session user in HTTP
backups. The operator-only export includes every owner. Run history retains
successful, failed, running, uncertain, and explicitly released uncertain runs,
including full local source captures, model input, instructions, and summaries.
Provider API keys are environment secrets, have no database column, and are not
exported or restored. A released run is not a successful checkpoint.

Restore accepts formats v1–v15 with their exact original columns and defaults
new review collections to empty. v16 keeps the same fenced, empty-target-only
restore and post-restore foreign-key/inventory checks. Old full inventories do
not prove completeness of newer review data. Migration 0020 only creates two
new tables and two indexes; it changes no existing business rows. Its exact SQL
is pinned by the migration contract hash. Successful run immutability and
config optimistic-version updates are enforced by the application write paths.

## V字内容归档备份 v19（迁移 0029）

`haoduoyu-matrix-d1-v19` 增加六张归档表，补齐旧复盘文章表的发布状态、入草稿时间和备选标题，并保全未来待办的周期、重复规则和截止日期。归档记录、平台编号、指标历史、修改记录、导入和分页进度均随所属用户导出。会话备份中的私有正文匹配回执也限定为当前用户。独立库存校验覆盖 45 张恢复表和 3 张运行时重置表。

v18 及更早格式继续可恢复。旧备份缺失的草稿和排期字段恢复为空，旧备份也没有归档记录。生产迁移前需要独立验证完整数据库备份及其库存。会话范围内的网页备份和曾遗漏草稿与排期字段的 v18 导出均不能证明当前生产数据已经完整保全。

`0029_review_archive.sql` 只新增六张表及索引，不改写历史文章或快照。离线恢复与迁移测试使用禁用外联的临时 D1 和合成记录，覆盖迁移失败回滚、旧记录逐行保留、跨用户外键约束和备份往返。生产发布工作流只负责版本切换，数据库备份与迁移仍需核对实际操作权限和数据源。[归档恢复演练](docs/review-archive-release-rehearsal.md)

`haoduoyu-matrix-d1-v20` 增加按所有者和北京时间日期保存的手填日记小标题。需要先完成仅新增表的 `0030_diary_titles`，旧备份仍可恢复到已迁移的空数据库，旧备份中无小标题的日期不会补写。版本和内容由原子保存保护，匿名访客不可读写，日记原件和分数不变。

`haoduoyu-matrix-d1-v21` 增加专注记录（`focus_sessions`，含已删除的软删除行）、挂件标签设置（`widget_settings`）和待办标签（`todo_tags`），都随所属用户导出。这三张表来自只新增表的 `0032_focus_widget_tags`，生产库在第一次用到专注接口时才建；还没建过的库仍导出 v20。恢复时目标库没有这三张表就先确认其余表为空、占住目标，再补建后写入。旧备份照常恢复，不会补写专注数据。免费版 D1 每次请求最多 50 条查询，v20 已经用满，所以 v21 把八张很小的表（待办偏好、AI 复盘设置、标签归档、日记小标题、挂件标签、待办标签、每日分数、标签名）合成一条查询导出，整次备份 46 条；专注记录会长期变多，仍单独查询。

`haoduoyu-matrix-d1-v22` 增加录音目录（`recordings`）和分段（`recording_segments`）。两张表来自只新增表的 `0033_recordings`，生产库在第一次用到录音库接口时才建；还没建齐就仍导出 v21。分段没有所属用户列，导出时按「属于该用户的录音」圈定，单独一条查询，不和那六张小表捆在一起。v22 整次备份 48 条查询，没有顶满免费版 50 条的上限。音频字节在另一份临时库里，不进这份备份。恢复时目标库没有这两张表，就先确认其余表为空、占住目标，再补建后写入；录音先于分段写入。旧备份照常恢复，不会补写录音。独立库存校验覆盖 51 张恢复表和 3 张运行时重置表。

`haoduoyu-matrix-d1-v23` 沿用安卓长录音的规则。导出范围内有长课标记时，备份增加 `recording_lectures`（录音编号和最终段数）。录音表已齐、长课表未建或导出范围内没有长课时仍为 v22。按用户导出只保留能核实归属的录音关联回执，全量导出保留全部回执。

`0034_drive_archive` 仅新增 Drive 文字副本和目录索引。业务备份及恢复格式不变，`matrix_drive_archive` 与私有一页纸一样单独排除。恢复后请按[同步与回退说明](docs/drive-archive-operations.md)从 Drive 重建。已从 Drive 消失的条目无法靠重新导入找回，清表前必须另做数据库备份。当天打字稿按账号和日期存入持久回执，每次覆盖或清空时，另在保存回执中保留修改前的打字稿、日期、版本和保存时间。每版最多 64 KiB，每天最多 200 版，达到上限时还能清空一次，保留旧稿。[从本机备份取回某版](docs/drive-archive-operations.md#从备份取回打字稿)无需恢复整个数据库。手工撤下回执只记条目编号和状态。它们随现有 idempotency 表备份恢复。修订转写随 recordings 恢复。

### 历史录音索引的恢复

历史录音索引也在 `matrix_drive_archive`，不进业务备份，普通归档同步会跳过这类条目。请在私有位置长期保留原始清单、更正后的最新清单及 Drive 原件。恢复后按[历史录音清单说明](docs/history-recordings-manifest.md)重新只读核对文件编号、预检，再获准重导。仅有关联回执不能还原索引。
