# 专注、挂件标签、待办标签

专注记录存在网站上，家里电脑、公司电脑、手机、网页合在一起算，长期保存；按北京时间切日。权限和碎碎念一样：公开工作区免登录可读写，写入要同源并带 `X-Public-Business: 1`。所有时间由服务器记。

数据表（迁移 `0032_focus_widget_tags`，三张新表，不改旧表）：`matrix_focus_sessions`、`matrix_widget_settings`、`matrix_todo_tags`。生产 D1 不经发布流程执行迁移，所以 Worker 第一次用到这些接口时会执行同样的 `CREATE TABLE IF NOT EXISTS`（见 `src/focus-schema.mjs`，测试核对两边一致）。这三张表进入网站备份格式 `haoduoyu-matrix-d1-v21`（见 BACKUP.md）。

## 专注接口（前缀 `/api/v1`）

| 用途 | 请求 | 说明 |
| --- | --- | --- |
| 开始 | `POST /focus/sessions` `{id, label?, todo_id?, todo_text?, planned_minutes?, device?}` | `id` 由客户端生成 UUID，重发只算一次。已有进行中的专注时返回 409 `FOCUS_ACTIVE`，请读 `/focus/current` 接着操作。|
| 暂停 | `POST /focus/sessions/{id}/pause` `{version, device?}` | |
| 继续 | `POST /focus/sessions/{id}/resume` `{version, device?}` | |
| 结束 | `POST /focus/sessions/{id}/finish` `{version, end_at?, device?}` | 定了时长的，网站按计划时长算到点时刻，结束时间不会晚于它，不用传 `end_at`。`end_at` 只能往前放（不早于本段开始、不晚于现在）。|
| 改标签/关联待办 | `PATCH /focus/sessions/{id}` `{version, label?, todo_id?, todo_text?}` | |
| 删除（不再计入统计） | `DELETE /focus/sessions/{id}` `{version}` | 软删除。|
| 补交离线记录 | `POST /focus/records` `{id, started_at, ended_at, focused_seconds, label?, todo_id?, todo_text?, device?}` | 本机离线完成的专注，联网后补交；同一 `id` 只算一次。和已有专注时间重叠的返回 409 `FOCUS_OVERLAP`。|
| 当前进行中 | `GET /focus/current` | `{session|null, today:{date,total_seconds}, server_time}`；`today` 含进行中的这次。|
| 按日期汇总 | `GET /focus/summary?period=day|week|month&date=YYYY-MM-DD&label=` | 周从周一算。返回 `total_seconds, session_count, days[], labels[], todos[], sessions[]`。`label=无标签` 只看没标签的。|
| 按天列表 | `GET /focus/daily?from=&to=&label=` | 默认最近 30 天，最多 367 天。|
| 按待办汇总 | `GET /focus/todos?ids=a,b,c` | 每条待办累计秒数、次数、最近一次；不带 `ids` 返回全部。|
| 读一条 | `GET /focus/sessions/{id}` | |

一条专注（`session`）：`id, status(running|paused|finished), label, todo_id, todo_text, planned_seconds, started_at, ended_at, device, focused_seconds, running_since, remaining_seconds, segments[[开始,结束|null]], version`。版本冲突返回 409 `VERSION_CONFLICT`，重新读 `/focus/current` 再操作。定了时长的一次最多计计划时长（到点没关也不多算），不限时的一次最多计 24 小时。`device` 是最近操作的设备。

## 挂件标签设置

- `GET /widget-settings` → `{tags, available, version, updated_at, is_default}`。默认 `["全部","工作","生活"]`；`available` = 全部、工作、生活 + 碎碎念自建标签（归档的不算）。碎碎念里删掉/归档的标签自动不再返回。
- `PUT /widget-settings` `{tags, version}`：`tags` 是有顺序的 1–30 个标签名，只能从 `available` 里选。

## 待办标签

和碎碎念同一套标签（「全部」除外），日期待办和未来待办都可以用。

- `GET /todo-tags?ids=a,b,c`（最多 200）→ `{tags:{id:标签}}`
- `PUT /todo-tags/{todo_id}` `{tag}`，`tag: null` 去掉标签。

## 桌面桥接（`window.haoduoyuDesktop`，网页版本里新增）

`createTodo({id,date,text,tag?,expectedScope})` 返回的行带 `tag`（待办建好但标签没存上时 `tag:null` 并多一个 `tag_error`，不会抛错）；`setTodoNote({id,note,version,expectedScope})` 返回更新后的行；`setTodoTag({id,tag})`；`todoTags({ids})`；`widgetTags()` → `{tags, available, version}`；`focusCurrent()`；`focusSummary({period,date,label})`；`focusStart({id?,label,todoId,todoText,plannedMinutes,device})`；`focusPause/focusResume({id,version,device})`；`focusFinish({id,version,endAt,device})`；`focusRecord({id,label,todoId,todoText,startedAt,endedAt,focusedSeconds,device})`。

## MCP

`focus_summary {period, date, label}`：读专注汇总。`api_request` 也可调用上面的接口。
