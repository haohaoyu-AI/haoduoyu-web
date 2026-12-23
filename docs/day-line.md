# 日记 · 一句话总结今天

日记详情最上面的一块，一天一句。还没写、当天又有录音或碎碎念时，显示「让 AI 写一句」，点了才请求 AI。写过以后显示那句话和「重写」。当天内容太少、正文没读齐或没登录时不显示按钮。

## 怎么写进去

- 网页：`POST /assistant/day-line`，带 `date`、`version` 和 `source`。`source` 是页面上这一天的录音总结（没有就用原文）加碎碎念，20 到 16000 字，不含心灵交流。只限主人登录的网页会话。用的是「API 管理」里「一句话总结今天」选的服务，算进每天的 AI 次数。
- 助理：主人授权的 MCP 连接用 `get_day_line` 读、`set_day_line` 写，等同于 `GET /assistant/day-line?date=YYYY-MM-DD` 和 `PUT /assistant/day-line`（`date`、`text`、`version`）。一句中文，最多 120 字，不换行。独立服务钥匙不能用。
- 都要先读，带回读到的 `version`。别处改过返回 409 `VERSION_CONFLICT`，重新读取后再决定。同一句话重发不算改动。

## 存储

复用打字日记的持久存储 `matrix_idempotency`，归属为 `diary-input:<主人编号>`，键为 `day-line:<日期>`，每天只有一行，改写时原地更新。没有数据库迁移。清理临时回执时必须排除它，备份和恢复沿用现有格式。日记原文、录音总结、碎碎念和心灵交流不受影响。
