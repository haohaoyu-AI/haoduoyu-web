# 私密一页纸（2026-12-16 已停用）
- 主人 2026-12-16 决定不再用一页纸：AI 日报页没有「一页纸」标签了，小鱼的定时任务也不再写。
- `GET /api/v1/ai-reports/one-page`、`GET /api/v1/ai-reports/one-page/status`、`PUT /api/v1/ai-reports/one-page` 一律回 410 `FEATURE_RETIRED`「一页纸已停用」；连接器的 `api_request` 也直接报「一页纸已停用」。
- 数据库里的旧记录原样保留（`matrix_private_one_page` 表和普通日报表里署名以「一页纸」开头的旧行），没有迁移、没有删除，只是不再读出、不再写入。普通日报列表照旧排除这些旧行，新汇报也不能用「一页纸」开头的署名。
- Drive 里的原件不受影响。
