# 书房服务端接入

此目录只含独立 Worker 模块和建表脚本。没有修改工作台入口、迁移清单、线上绑定、账号或共享设置。

## 调用边界

在工作台登录和权限检查之后调用 `handleReading(request, env, {ownerId})`。入口在 [index.mjs](./index.mjs)，书房网关在 [gateway.mjs](../gateway.mjs)。

- 上游须确认当前会话属于站长本人。写请求还须通过同源和 CSRF 校验。只传入服务端核实后的稳定账号编号。任何非空账号编号都代表上游已经授权，模块本身无法判断一个登录用户是否为站长。
- 身份缺失时返回 403。客户端不能通过路径、查询参数、请求头或正文指定账号。模块不开放跨域访问，成功和错误响应都带 `private, no-store`。
- 不记录请求体、上游响应、书名、文件编号或密钥。接入时还须避免外层日志、分析工具、Service Worker 或缓存规则收集私人数据。

## 独立存储

`READING_DB` 是独立 D1 绑定。[schema.sql](./schema.sql) 含单条创建 `reading_state` 表的 SQL，未加入主站迁移。没有该绑定时进度只留在本机，云盘接口仍可独立使用。

| 路径 | 返回内容 |
| --- | --- |
| `GET /api/reading/state` | `{items}`，包含已从书架撤下的书，按最近更新排序 |
| `PUT /api/reading/state/:id` | 成功返回 `{item}`。版本冲突返回 409 和 `{item}`，其中为服务器当前记录 |
| `GET /api/reading/drive` | `{enabled,books,problems,weread,covers}`。`books` 每项含 `id, name, format, size`；`problems` 每项含 `name, problem`；`weread`、`covers` 各含 `version, size` 或为 `null` |
| `GET /api/reading/drive/:id` | 原文件流，`X-Reading-Size` 是总字节数。文件变了、移走或删掉返回 404，Drive 暂时不能读取时返回 503 |
| `GET /api/reading/weread` | 微信读书记录 `微信读书/books.json` 的内容 |
| `GET /api/reading/covers` | 封面表 `微信读书/covers.json` 的内容，最大 1 MiB。云盘里没有时返回 404 |
| `GET /api/reading/cover/:地址` | 代取微信读书封面。地址用 base64url 编码，只认微信读书的图片域名。502 是这个地址给不出图，503 是一时没连上 |

状态编号以 `lib-`、`drive-` 或 `local-` 开头，后面至少一个字符。全长不超过 90 个字符，只用小写字母、数字和连字符。使用书库返回的编号或文件摘要，避免将私人书名拼进编号。

PUT 只接收 `application/json`，最多 4096 字节，等待请求体最多 8 秒。五个字段必须全部提供。

```json
{"saved":true,"chapter":0,"offset":0.375,"progress":12.25,"revision":0}
```

`saved` 表示是否在架。章节从 0 起算，`offset` 是本章比例，取值 0 至 1。`progress` 是全书百分比，取值 0 至 100。服务端另返回 `id` 和毫秒时间戳 `updatedAt`。D1 仅保存账号、编号及这些状态字段。

初次写入传 `revision=0`，随后用服务端上次返回的版本。每次成功版本加 1。撤下时传 `saved=false`，保留进度和版本，以防旧设备把书加回来。冲突时先显示服务端进度，等用户确认或重新打开再编辑。若服务端尚无该书，冲突响应给出版本 0 的空记录。

## 云盘

沿用录音回听已有的只读服务账号（Secret `DRIVE_ARCHIVE_AUDIO`），只申请 `drive.readonly`，不加新密钥。启用前要把「好多鱼书房」文件夹以「查看者」共享给这个账号。没有配置或还没共享时，`GET drive` 返回 `enabled:false`，书架照常打开。

- 按名字找文件夹，并核对它和录音文件夹属于同一个主人。别人共享来的同名文件夹不算；找到两个时返回 503，不猜。
- 列根目录和一层子文件夹。`微信读书` 子文件夹只取 `books.json` 和 `covers.json`，里面的 Markdown 不当成书。
- TXT 上限 16 MiB，PDF 和整本取的 EPUB 上限 128 MiB。EPUB 另可带 `Range: bytes=起-止` 只取一段，每段最多 24 MiB，文件最大 512 MiB，图片书靠它翻页。其他格式和有问题的文件列进 `problems`。
- 书的编号是 `local-` 加 Drive 给出的 SHA-256，与本机导入同一个文件得到的编号相同。
- 清单在内存里留五分钟。取书前重新核对文件的位置、大小和摘要，内容变了就不给旧的。半截文件会中断，浏览器收完还会再核对一次摘要。
- 日志里不写书名、文件编号和密钥。

## 封面表

`covers.json` 由东京的「书房封面」工具写（在私有的运维仓库里），网站只读。没有这个文件、太大或读不懂时，书架当作没有，用书里自带的封面。

```json
{"kind":"haoduoyu-reading-covers","version":1,
 "books":{"local-<sha256>":{"url":"https://…","from":"weread","read":"看图核对过是同一版的微信书编号"},
          "local-<另一本>":{"skip":"看着是另一版的微信书编号"},
          "local-<再一本>":{"skip":"封面不用它的微信书编号","only":"cover"}},
 "reads":{"<微信书编号>":"换过的新地址"}}
```

书架还用它决定能不能和微信读书的那条自动合：

- `read` 等于那条，书名、作者、卷号也对得上，才合。自己传进微信读书的书（`CB_` 开头）书名常漏写「完全版」，没有核对结果就只问，不合。
- `skip` 那条绝不自动合，问的时候注明「封面看着是另一版」。
- `skip` 旁边写着 `"only":"cover"` 的，只是封面不用那一张，合不合照书名作者来。`only` 只认 `cover`，别的值当作没写。
- `kind` 和 `version` 对不上、编号格式不对的，核对结果当作没有。表可能比书单晚到，到之前先分开。
- 本人点过「是」或「不是」的，永远按本人的。

自己传进微信读书的书，封面地址是 `https://res.weread.qq.com/wrepub/CB_…_parsecover`，每次跳到腾讯云上一个十分钟过期的临时地址。`cover.mjs` 只为这一种地址跟一次跳转，目标必须是写死的那个域名、同一个编号；别的跳转一律不跟。

## 同步

网站没有写云盘的权限，只当中转站，不合并、不加表：

1. 浏览器把改动一条条放进现有的回执表（`PUT sync`，身份是 `reading-sync:<主人>`），每条写明是在哪些版本上改出来的。
2. 东京的收件程序用已有的归档同步密钥来取（`POST desk`，`pull`），和云盘里的 `records.json` 合并，写好、核对好，再销账（`ack`）。没销账的一直留在网站上。
3. 浏览器用 `GET sync` 拿到没销账的改动和云盘那份的版本号，版本变了才下载 `records`，在本机合并、写回。

合并规则在 `merge.mjs`，浏览器和收件程序用同一份：接着改的换新；两边同时改的笔记两份都留；一边删一边改，留改过的；进度用后动过的那台，另一台的位置留着，打开时问一次。`desk.mjs` 生成摘抄：主人在 Obsidian 里改过的段落不动，删掉的不再补回来。

没取走的最多 4000 条或 12 MiB，满了回 507，新改动先留在设备上。日志不写内容。收件程序和定时在私有的运维仓库里。

## 本地验证

在仓库根目录使用 Node 24 执行。仅使用合成账号、临时密钥和模拟文件，不会访问真实 Google Drive。

```sh
node --test reading/tests/server*.test.mjs
```

Worker 联调使用仓库根目录的 Miniflare，没有安装时会标明跳过。
