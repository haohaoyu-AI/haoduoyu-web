# 安卓录一堂课

在新版安卓 App 里，依次点「碎碎念 → 录音 → 录一段 → 长录音」，可选填课名，再点「开始录音」。课间点暂停，再点继续。点通知回到原课，下课点「结束并整理」。网络或免费额度暂时不可用时，保留手机原声。失败卡可以重试，也可以确认删除。

空闲时在碎碎念点「＋ 写一条」，再点发送左边的话筒，就开始录随手记，边说边出字，再点一下保存。正在录课时，点这个话筒回到这堂课。录日记也从「碎碎念 → 录音 → 录一段」进入。

## 启用前核对

1. 网站保留 RECORDING_LIBRARY 和独立的 RECORDING_AUDIO 数据库。只有 Android 桥与网站都支持时才提供 3 小时。开关 ANDROID_LONG_RECORDING=0 暂停新建和手机补传，已有录音在手机收尾。临时库按原先 400 MiB 水位拒收，满了等归档释放空间。
2. 长录音暂时只保存原声、等待处理。普通 Workers AI 绑定和 RECORDING_AI_HARD_FREE=1 不能证明每次调用免费，即使同时配置也不发请求，不会切换付费密钥。真实绑定仅接受独立签名任务，并要求当前版本所属账户可证明为 Workers Free。未完成转写和整理的原声不能移交归档。
3. 美服归档端须同步支持网页和 WebView 最多 96 段、原生课堂最多 64 段。确认正文上限 12 KiB，沿用原签名。每次 Range 从 D1 读取不超过 128 KiB，拼成整段后核对 SHA-256，确认时一次盘点库存。旧整段的 900000 字节块和新版 64 KiB 块都按连续块号、非空及总长度核验。[D1 免费版](https://developers.cloudflare.com/d1/platform/limits/)每次调用最多 50 次查询。三小时原声约 43 MB，暂存块加整文件提交的上行约 86 MB，另计容器和重试。
4. 录音库首次使用时幂等新增 matrix_recording_lectures，仅存录音编号与结束时的文件总数。含该表数据的备份格式为 v23，v22 仍可恢复。旧程序不认识 v23，回退前请保留新版恢复程序并关闭新建入口。原声音频仍独立存放，不包含在文字备份里。
5. 接口保留旧调用方式。安卓带 X-Recording-Client 为 android-v1 获取会话作用域，建档时传 native_lecture 为 true，首次结束带 X-Recording-Files。服务端核对从 0 起的时间、连续性、整份 SHA-256 和块校验。归档核对全部签名清单、摘要、字节数及库存，旧键无摘要时只有完整签名下载能补记。无法取得可信整段摘要的分窗下载不能确认归档。

## 弱网和免费处理

- 第一次联网打开后，手机只记住当前账号已核准的范围。下次打开立即恢复，遇到超时、连不上、暂时限流时保留。系统重新联网或网络仍显示在线时会再问一次。明确关闭、退出或身份失效后取消。后台上传始终重新核对网站和账号。
- 独立签名任务只领取已收尾长录音。收齐并核对原声后，按样本切成最长 15 秒的单声道 16 kHz、16 位 PCM WAV。网站验签、核对文件头和样本数，再调用专用绑定。任务版本绑定原声和时间位置，按片号记录摘要和进度。重复提交同一片只回执，换内容、旧租约或越序交片会拒绝。中断或模型失败累计三次转为可重试失败，保留原声和先前片。整理每块不超过 6000 字，按块保存进度。
- 默认关闭。独立任务要求额外授权的归档签名身份、两个显式开关、专用 AI 绑定及只读套餐校验。通过[版本元数据](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/)比对同一账户的当前 Worker 版本及绑定，再查[账户订阅](https://developers.cloudflare.com/api/accounts/subscriptions/methods/get/)。只接受单一、有效期内、零价、已核实计划编号的 Workers Free 记录。缺项、付费、混合、过期、配置不符或查询失败时停止。官方没有保证免费账户一定返回这种记录，也无法把套餐核验和模型调用合成原子操作。没有确认前保持关闭。
- [官方价格](https://developers.cloudflare.com/workers-ai/platform/pricing/)列出每天 10,000 Neurons 共用免费额度，付费账户超量计费。[Whisper Large V3 Turbo](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/) 每分钟 46.63 Neurons，[GLM-4.7-Flash](https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/) 每百万输入和输出词元分别为 5,500 和 36,400 Neurons。真实路径按 UTC 日最多 9000，每片预扣整分钟再加舍入余量，共 48。整理按模型完整上下文 131072 和输出上限 2000 预扣 794。长课可能需多日完成。请求一旦发出就不退款。实测前必须先核实免费约束，不能直接用 wrangler dev 调模型，[本地推理也会计入用量](https://developers.cloudflare.com/workers-ai/platform/limits/)。
- 发布器只允许按[公开配置结构](https://developers.cloudflare.com/api/workers/legacy/scripts/versions/methods/get/)严格继承既有的 ai 类型 RECORDING_FREE_AI，不创建绑定，不替换密钥，不开计费。启用前核对生产配置、两个 v23 备份读取器和 96 文件归档端。合并会触发上线。

## 使用限制

手机被强停会中断，没写完的最后几分钟可能丢失。要重新打开点继续。跨设备删除后，请先在最近删除里找回，再重试手机的上传。手机主动删除会清手机原声，网站已收到的内容可在最近删除里找回 30 天。不会删除已归档的 Drive 文件。
