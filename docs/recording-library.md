# 录音库（第 1 步）

开关 `RECORDING_LIBRARY=1` 才打开。默认关。关着的时候只有 `GET /api/v1/recordings/enabled` 返回 `{enabled:false}`，其余 `/recordings` 和 `/recording-sync` 都是 404。这个开关不放进 `/auth/me`。

入口只在碎碎念页加第四个标签「录音」。其他页面、导航、底栏不动。手机 App 里点一下说话大按钮会弹出模式（随手记 / 日记 / 长录音）；按住仍是现在的随手记，包括预连。没有大按钮的网页，在录音库里点「录一段」。

随手记仍按原来的路径写进当天碎碎念，同时在录音库留一条。日记按开录的北京时间算哪一天，可以改成昨天；录完只在录音库里等第二天早上整理，这次不改美国那台服务器。长录音每 5 分钟存一段、传一段、转一段，网页最长 60 分钟，录完做一句话、要点、带时间点的提纲和金句。提纲上的时间是按每段字数估的，可能差几十秒。

转写用网站现有的 AI 钥匙（OpenAI 优先，Gemini 补位），不改默认模型。失败的可以重试或删除。删除前要确认，30 天内能从「最近删除」找回，过期才真正删掉。列表打开时，如果带着 CSRF，会自动重试一条超过 10 分钟、还没试满的失败录音。服务器重试只补文字，不写碎碎念；写碎碎念仍走网页上原来的保存。

## 音频放哪

这次按方案「乙」：音频进另一份独立的 D1，绑定名 `RECORDING_AUDIO`。网站正式的 wrangler 不添加这个绑定，也不开 R2。没绑定时，上传会失败并提示先留在设备上，不会去创建付费资源。存储只经过 `src/recording-audio.mjs` 的 put / get / remove / bytesUsed。以后换 R2 只改这一层。单块不超过 1.9MB。临时库接近 400MB（可用 `RECORDING_AUDIO_CACHE_BYTES` 改小，方便测试）就拒绝新的长录音。这份音频不进网站备份。

## 表

只新增，不改旧表：

- `matrix_recordings`
- `matrix_recording_segments`

迁移文件 `drizzle/0033_recordings.sql`。生产库不会因为发版就执行迁移，所以第一次用到录音库接口时，Worker 用同样的 `CREATE TABLE IF NOT EXISTS` 补建（`src/recording-schema.mjs`）。

回退（只在确认没有要留的录音之后，手工执行，不要写进迁移文件）：

```sql
DROP TABLE IF EXISTS matrix_recording_segments;
DROP TABLE IF EXISTS matrix_recordings;
```

临时音频库如果曾经单独建过，再执行 `DROP TABLE IF EXISTS recording_audio;`。然后把 `RECORDING_LIBRARY` 设回非 `1`。

## 备份

有这两张表时，备份格式是 `haoduoyu-matrix-d1-v22`（51 张恢复表，50 条查询）。还没建表时仍是 v21。分段没有用户列，按所属录音圈定后单独查询。恢复时先写录音，再写分段。目标库缺表时，先确认是空的，再补建。

## 留给以后的归档接口

这次不搬 Drive，也不改日记读入。接口按日记小标题同一套钥匙预留，标签是 `recording-sync-v1`，不能拿日记小标题的签名来重放：

- `GET /api/v1/recording-sync/pending`
- `GET /api/v1/recording-sync/diary/{YYYY-MM-DD}`
- `GET /api/v1/recording-sync/{id}/audio`
- `POST /api/v1/recording-sync/{id}/archived`，正文是 `{drive_path, sha256}`

GET 签名覆盖方法和目标地址。POST 再绑内容摘要。归档成功后记下 Drive 路径，并删掉临时音频。
