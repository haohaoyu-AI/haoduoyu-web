# 书房服务端接入

此目录只含独立 Worker 模块和建表脚本。没有修改工作台入口、迁移清单、线上绑定、账号或共享设置。本地预览默认关闭 Drive，书架和进度只保存在内存里，重启后清空。

## 调用边界

在工作台登录和权限检查之后调用 `handleReading(request, env, {ownerId})`。入口在 [index.mjs](./index.mjs)，书房网关在 [gateway.mjs](../gateway.mjs)。

- 上游须确认当前会话属于站长本人。写请求还须通过同源和 CSRF 校验。只传入服务端核实后的稳定账号编号。任何非空账号编号都代表上游已经授权，模块本身无法判断一个登录用户是否为站长。
- 身份缺失时返回 403。客户端不能通过路径、查询参数、请求头或正文指定账号。模块不开放跨域访问，成功和错误响应都带 `private, no-store`。
- 不记录请求体、上游响应、书名、文件编号或密钥。接入时还须避免外层日志、分析工具、Service Worker 或缓存规则收集私人数据。

## 独立存储

`READING_DB` 是独立 D1 绑定。[schema.sql](./schema.sql) 含单条创建 `reading_state` 表的 SQL，未加入主站迁移。没有该绑定或表时，同步接口返回 503，Drive 接口仍可独立使用。

| 路径 | 返回内容 |
| --- | --- |
| `GET /api/reading/state` | `{items}`，包含已从书架撤下的书，按最近更新排序 |
| `PUT /api/reading/state/:id` | 成功返回 `{item}`。版本冲突返回 409 和 `{item}`，其中为服务器当前记录 |
| `GET /api/reading/drive` | `{enabled,books}`。每本书含 `id, title, author, format, version, size`，大小以字节计 |
| `GET /api/reading/drive/:id` | 原文件流。找不到旧版本时返回 404，Drive 暂时不能读取时返回 503 |

状态编号以 `lib-`、`drive-` 或 `local-` 开头，后面至少一个字符。全长不超过 90 个字符，只用小写字母、数字和连字符。使用书库返回的编号或文件摘要，避免将私人书名拼进编号。

PUT 只接收 `application/json`，最多 4096 字节，等待请求体最多 8 秒。五个字段必须全部提供。

```json
{"saved":true,"chapter":0,"offset":0.375,"progress":12.25,"revision":0}
```

`saved` 表示是否在架。章节从 0 起算，`offset` 是本章比例，取值 0 至 1。`progress` 是全书百分比，取值 0 至 100。服务端另返回 `id` 和毫秒时间戳 `updatedAt`。D1 仅保存账号、编号及这些状态字段。

初次写入传 `revision=0`，随后用服务端上次返回的版本。每次成功版本加 1。撤下时传 `saved=false`，保留进度和版本，以防旧设备把书加回来。冲突时先显示服务端进度，等用户确认或重新打开再编辑。若服务端尚无该书，冲突响应给出版本 0 的空记录。

## 只读 Drive 目录

`READING_DRIVE` 是独立的 JSON 字符串 Secret。仅在专用服务账号**已有**指定图书目录的读取权限时使用。保持未配置即可关闭，无须新建共享。模块不读取工作台其他 Drive 配置。

| 字段 | 要求 |
| --- | --- |
| `owner_id` | 与上游传入的主人账号编号完全相同 |
| `folder_id` | 专用图书目录的真实 ID，拒绝根目录别名 `root` |
| `type` | 固定为 `service_account` |
| `client_email` | 专用服务账号邮箱 |
| `private_key` | PKCS#8 PEM 私钥，限 Secret 保存 |
| `private_key_id` | 可选的私钥编号 |

未配置或账号不匹配时，目录接口返回 `{"enabled":false,"books":[]}`，取书接口返回 404。登录令牌只在本次请求中使用。模块仅申请 `drive.readonly`，不使用账号委托。该权限范围由 Google 定义，具体目录边界由模块核验。可参考 Google 的[服务账号授权](https://developers.google.com/identity/protocols/oauth2/service-account)、[目录分页](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list)和[读取文件](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get)说明。

只收录目录直属、可下载、未移入回收站的非空文件。TXT 上限 16 MiB，EPUB 和 PDF 上限 128 MiB。扩展名和文件类型须匹配，也接受通用二进制类型。文件名可用 `书名 - 作者.epub`，没有分隔符时作者留空。子目录和快捷方式不会被展开。每页请求 500 个条目，最多读取 10 页。目录不完整时返回 503，避免把半份书单当成完整结果。

书籍编号由账号、目录、文件及 Drive 版本共同生成。Drive 版本变化会生成新编号，旧进度不会自动转移。取书时重新查目录，下载前后都核对文件位置、权限和版本，在开始转发前再查目录。元数据和等待下载响应头共用 20 秒时限，文件传输最多 120 秒，客户端可提前取消。原书按流传输，超过声明大小或中途截断会终止，客户端须丢弃不完整的文件。

## 本地验证

在仓库根目录使用 Node 24 执行以下命令。仅使用合成账号、临时密钥和模拟文件，测试不会访问真实 Google Drive。

```sh
node --test reading/tests/server*.test.mjs
```

[server-db.mjs](../tests/server-db.mjs) 的 `openReadingDB()` 创建独立 SQLite 内存库并自动加载建表脚本，结束时调用 `close()`。预览代码可将它作为 `env.READING_DB` 传入。该适配器仅用于本地，不应打包进 Worker。

[Worker 联调测试](../tests/server-worker.test.mjs) 使用仓库根目录已有的 Miniflare，设置 `d1Persist: false`，在本地 D1 上通过 `prepare(sql).run()` 初始化整条 SQL，所有出站请求由模拟服务接收。单独取出书房且未安装 Miniflare 时，该项会明确标记为跳过。
