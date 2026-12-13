# 录音库（第 1 步）

开关 `RECORDING_LIBRARY=1` 才打开。默认关。关着的时候只有 `GET /api/v1/recordings/enabled` 返回 `{enabled:false}`，其余 `/recordings` 和 `/recording-sync` 都是 404。这个开关不放进 `/auth/me`。

入口只在碎碎念页加第四个标签「录音」。其他页面、导航、底栏不动。开关开着时，大按钮和开关关着时一样：按住说话松手存，点一下开始录、边说边出字、再点一下存。边说边出字用 OpenAI 的 gpt-live-transcribe：麦克风接上连接时，页面请 OpenAI 把这次会话换成它；换不成就留在服务器建的原会话，停顿约半秒后才出字（网站侧开关 `VOICE_LIVE_MODEL_ENABLED`，在 `web/app-voice-button.mjs`）。原声同时存进录音库。按下不到 400 毫秒就切到后台，这段丢掉、不保存。日记和长录音（以及没有大按钮的网页）在录音库里点「录一段」。手机上从「录一段」存好随手记后，碎碎念页马上重读，不等自动同步。

大按钮录完，原声先在这台设备留一份，再等字幕、转写和碎碎念确认。没转成文字就留着，联网后自动补传，到「录音」里看；已有文字的，等那条碎碎念按原文存好才归档，两边同一个编号，不会另写一条。碎碎念删了或改过字，本机这份一起作废，不上传。开关还没问到时按能录处理，先留着。点按最长 10 分钟，从开麦算起，上报时长也不超过 10 分钟。

随手记仍按原来的路径写进当天碎碎念，同时在录音库留一条。日记按开录的北京时间算哪一天，可以改成昨天。长录音每 5 分钟存一段、传一段、转一段，网页最长 60 分钟，录完做一句话、要点、带时间点的提纲和金句。提纲上的时间是按每段字数估的，可能差几十秒。这次不改美国那台服务器，只把那边要用的接口留好。

转写用网站现有的 AI 钥匙（OpenAI 优先，Gemini 补位），不改默认模型。失败的可以重试或删除。删除前要确认，30 天内能从「最近删除」找回，过期才真正删掉。列表打开时，如果带着 CSRF，会自动重试一条超过 10 分钟、还没试满 3 次的失败录音。手动「重试转文字」不受这 3 次限制，会把次数重置后再转。服务器重试只补文字，不写碎碎念；写碎碎念仍走网页上原来的保存。

## 音频放哪

这次按方案「乙」：音频进另一份独立的 D1，绑定名 `RECORDING_AUDIO`。网站正式的 wrangler 不添加这个绑定，也不开 R2。没绑定时，上传会失败并提示先留在设备上，不会去创建付费资源。存储只经过 `src/recording-audio.mjs` 的 put / get / remove / bytesUsed。以后换 R2 只改这一层。单块不超过 1.9MB。临时库接近 400MB（可用 `RECORDING_AUDIO_CACHE_BYTES` 改小，方便测试）就拒绝新的长录音。这份音频不进网站备份。随手记的音频留 7 天，列表或归档接口被调用时删掉缓存，文字还在。日记和长录音要等 Drive 回执才删音频。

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

有这两张表时，备份格式是 `haoduoyu-matrix-d1-v22`（51 张恢复表，48 条查询，给免费版 50 条上限留余量）。还没建表时仍是 v21。分段没有用户列，按所属录音圈定后单独查询。恢复时先写录音，再写分段。目标库缺表时，先确认是空的，再补建。

## 留给美国服务器的归档接口

这次不搬文件，也不改美国那台服务器。接口按日记小标题同一套钥匙，标签是 `recording-sync-v1`，不能拿日记小标题的签名来重放。字段说明在仓库外的 `recording-library/build-1/美国服务器接口.md`。

- `GET /api/v1/recording-sync/pending`：待搬的日记和长录音。每条有模式、算进哪天，以及四件套文字（目录、转写、AI 整理、本条说明）。随手记不在里面。
- `GET /api/v1/recording-sync/diary/{YYYY-MM-DD}`：这一天已转好的日记录音文字。搬进 Drive 之后仍然返回文字。
- `GET /api/v1/recording-sync/{id}/segments/{seq}/audio`：某一段缓存音频。每一段本身就是完整可播的文件，不能把多段字节接成一个文件。只有一段时，`GET /api/v1/recording-sync/{id}/audio` 仍返回这一段；多段返回 409 `AUDIO_SEGMENTED`。确认搬走之后是 404 `AUDIO_ARCHIVED`。
- `POST /api/v1/recording-sync/{id}/archived`。多段用 `{drive_path, segments:[{seq, sha256}]}`，校验和按段算。只有一段时，旧的 `{drive_path, sha256}` 仍可用。先把路径记进数据库，再删缓存。同一条路径再确认一次会把没删干净的缓存补掉。

GET 签名覆盖方法和目标地址。POST 再绑内容摘要。列表里没有音频字节。
