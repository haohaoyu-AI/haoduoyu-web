# 写手表现 · 验收与二哈接入

登录后打开「内容复盘 → 写手表现」，或在复盘地址加上 `&review_section=writers`。进入这一栏才读写手资料。选全部时两个账号各有一张表，点列头排序，点数字或色格核对文章。默认不排名。下图来自本地浏览器，稿件全是模拟数据。

[电脑](1280.png) · [手机](390.png) · [电脑下钻](detail-1280.png) · [手机下钻](detail-390.png)

## 交稿后怎么传

原有草稿、发布、认回和快照接口照旧。二哈用现有服务钥匙向 `POST /api/v1/review/writers` 送一稿一次的 JSON。同源 Origin、X-Public-Business 为 1、Authorization 为 Bearer 加二哈服务钥匙。网页登录沿用复盘权限和防跨站校验。二哈仅新增此 POST，不给整表 GET、改文章或删除权限。

以下只演示字段，勿导入正式站。默认 apply 为 false。预检返回 changed、applied、missing 和 conflicts。missing 里 review_article 代表网站暂无对应稿件，可能只是尚未同步。确认过真实资料再传 apply 为 true。已有字段冲突整条跳过，人工核对后去掉冲突字段再补；风险证据按完整记录追加去重。重复请求不增加稿件或重复写回。无资料就省略，不能填假零。

```json
{
  "apply": false,
  "record": {
    "account": "V字", "pgc_id": "001", "final_pgc_id": "002",
    "draft_version": "v1", "final_version": "v3",
    "delivered_at": "2026-12-01T12:35:00+08:00",
    "title": "交稿原题", "alternate_titles": ["备选一", "备选二"], "manual_title": true,
    "planned_writer": "Claude", "writer": "反重力", "writer_model": "型号字符串", "takeover": true,
    "kind": "仿写", "pattern": "时间线", "topic": "社会", "title_type": "疑问", "skill": "v2",
    "image_editor": "配图人", "reviewer": "独立审稿人",
    "audit": {"suspect": true, "error": false},
    "risks": [{"type":"图片疑似AI","quote":"示例平台原话","source":"核查截图引用","at":"2026-12-03T09:00:00+08:00"}]
  }
}
```

- 本站文章平台为 toutiao。编号一律字符串，始终用同账号同一初稿编号补写，实发换号才附 final_pgc_id。多次修订保留初稿和最终版本，未采用的中间版本不另起交稿。网站认回回执优先。不能按相似标题或稿位关联。实际主笔始终写初稿作者，型号单列。接替没有明示时只比较已有的计划和实际主笔。
- 仍待发可传 pending 为 true，明确弃稿才传 discard_reason。实发以网站状态及实发时间为准。交稿缺时间时退到网站存稿时间，无时间不算交稿。改题匹配顺序为原题、备选、明确人工记录，其他标为待补。
- audit 只传独立审稿已核对的两项布尔值。risks 省略为未查，空数组为已查无提示。支持平台正文AI提示、图片疑似AI、作者自声明、仅推荐给粉丝、审核未通过、违规处罚。不得根据阅读或展现推断风险。
- 原判按同账号同文章最近保存的复盘报告优先，其次为补录的 verdict（爆、中、扑）和 basis（原依据），再用网站现有文章原判。旧判可能用不同小时的快照，页面单列其依据。阅读只用网站已有的首个 age_hours ≥ 24 且有阅读的快照。没有时保留待补，不再采样。
- 阅读、改题和正文按实发日，采用与审稿按交稿日追踪。全部时段按北京时间。每个比率点开显示分子和分母及对应稿件。小于五篇仅作参考。每日同号原判基线沿用网站逻辑，不随筛选重算。

## 历史预检与补录

在持有真实文件的机器人端设置 WRITER_ORIGIN（HTTPS 站点源，不带尾斜线）与 ERHA_TOKEN（只放环境变量）。先在隔离环境验证。以下文件路径由调用方传入，网页不读取机器人磁盘。

```sh
node scripts/import-review-writers.mjs runs/日期/state.json review/confirmed-links.json > preflight.jsonl
node scripts/import-review-writers.mjs runs/日期/state.json review/confirmed-links.json --apply > applied.jsonl
```

脚本递归查找含 pgc_id 或 writer 的对象，只上传上面的白名单字段。每个文件每条分别与服务器现有记录比较，预检不模拟前一条写入。冲突、错误退出码非零，认证或限流失败停止，可重跑。进度和 due-samples.json 若字段名不同，先整理为 confirmed-links.json 数组，每项带 account、pgc_id、确认的 final_pgc_id、verdict、basis。不要上传原始快照或原始敏感材料。缺脱敏样例时不猜嵌套路径、时区和版本对应关系。需提供这三类文件各一份，保留改题换号、时间、判定、证据字段及一致的假编号。

正文可给脚本 initial_blocks 和 final_blocks 两个数组，每项形如 `{"type":"body","text":"纯正文"}`。上游把标题、样本、备选、套路、图片分别标成其他类型。脚本只在本地对 body 去图片、HTML 和非文字数字，按段统计连续三字片段，重复按两边较少次数，交集除以初稿片段数。任一方没有片段则不传。接口只收 retention（0 到 1），不会保存正文。90% 起轻改，60% 起中改，可按改稿幅度筛选对照爆文率。

## 发布与回退

无需迁移、Worker 配置或定时任务。写手回执复用现有 matrix_idempotency 表，以 review-writers 加所有者作独立命名空间。上线前按站长批准流程和 Foundation CI 执行，真实补录另行核准并先备份。回退用手动发布先前获批版本，暂停二哈新增 POST，保留回执。旧版忽略这些记录，无需删库或恢复原判。
