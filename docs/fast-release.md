# 快速发布

日常小改默认不等待完整功能测试。`Manual Cloudflare production release` 的 `run_regression_tests` 默认为 `false`，跳过发布任务里的 `node --test` 功能回归与离线自测。需要完整发布回归时显式设为 `true`；测试失败仍会停止这次回归发布，不使用 `continue-on-error`。

## 已有权限的 AI 使用同一条发布通道

Claude、Grokbot 或其他已获用户授权且已经拥有该仓库访问能力的助手，使用同一个 GitHub 手动发布工作流。它们不需要持有、复制或相互转交 Cloudflare 密钥。流程为：

1. 完成改动并固定远端源提交。按现有 `release-policy.mjs` 登记精确 commit/tree、Worker 字节和 SHA-256，保留可回退的生产基线。
2. 只读回读当前生产版本，确认没有并发本地上传和未核清的提交结果。
3. 在 main 上触发该工作流，填入已经登记的 `target_commit`、刚回读的 `expected_current_version` 和真实的 `local_upload_stopped: true`。省略 `run_regression_tests` 或设为 `false`。
4. 等这一次发布的结果，核对生产版本及页面可访问。只有失败或未确认时报告对应阻塞；未知上传结果先只读核查，不能重放提交。

新式固定 tree 候选不额外等待另一个控制提交的 Foundation CI。历史 round5/round6 仍按原策略检查固定成功 CI。本文件不改变源登记要求，也不授权未登记代码、动态 main 产物或任何 AI 自动获得新权限。

## 一直执行的实际保护

保留全历史密钥扫描、固定 action 和 lockfile、构建前前端一致性、构建与产物字节校验、仓库/main/manual 校验、当前 100% 生产版本检查、现有绑定继承、生产互斥、单次上传与回读确认。Cloudflare token 只在最后发布步骤注入。没有数据库迁移、数据删除、DNS/路由或安全设置变更。

跳过离线测试不会跳过 `release-policy.mjs` 或 `cloudflare-publish.mjs` 在真正发布时执行的保护。源码和产物校验失败仍不能发布。

## 权限边界

本改动不新增或扩大任何 AI/账号的仓库、GitHub 环境或 Cloudflare 访问权，不创建、复制或共享 token。若另一个 AI 尚无授权通道，需要分别确认该具体 AI/账号、目标仓库、所需写入/工作流权限和持续访问范围；不能以“所有 AI”替代具体的新增持续访问确认。

最近两次实际发布分别为 45 秒和 71 秒，Cloudflare 上传步骤均为 3 秒。完整 Foundation CI 的串行测试约 12–14 分钟，不应作为新式已登记候选的额外人工发布等待。此模式省去实际发布里的回归步骤；准确耗时以首次使用快速模式的 Actions 运行结果为准。

## 含 #235 的候选先验触屏再切流

#235 曾在手机模拟里切页正常，但真实触点按住时没有变暗，生产已回滚到旧源码 133d4fe。下一次发布须先合入按住反馈修复、通过 CI，再请站长在本次窗口确认家里电脑和其他 AI 都没有发布。核对 GitHub 在途发布、Cloudflare 当前唯一 100% 部署及最新版本，写下回滚点。

1. 在 Cloudflare 后台核对 haoduoyu-prod 的 Settings → Domains & Routes → Version URLs 和访问权限。仓库生成的 Wrangler 配置显式设置了 `workers_dev: false` 和 `preview_urls: false`；实际托管设置须另行核实。独立验收作业读取仓库级 Actions secret `PWA_PREVIEW_SUBDOMAIN`（账号的 workers.dev 子域标签）。未确认可用、需要开启公开访问或调整 Access 时先请站长决定。浏览器仅向该版本读取同源静态外壳。会话和业务接口在浏览器内使用合成数据，因此关闭公开业务模式也可验收。无需站长登录或改变生产数据可见性。若 Cloudflare Access 拦截静态外壳，验收会在切流前停止，应由站长决定预览访问方式。
2. 按原流程登记修复后的固定源与 Worker 摘要。首次运行手动发布工作流时留空 `uploaded_version`。对于包含 #235 的提交，上传并校验成功后返回 `awaiting_preview / UPLOAD_VERIFIED`，线上流量保持原样。若上传回读异常，先用只读诊断核实，勿重复上传。
3. 核对候选 UUID、提交注释、相邻版本号及回滚基线，按续发流程登记精确的 `uploadedVersion`。从 Deployments 打开该版本的专属地址。续发运行先在该地址用 Chromium 触屏核对 HTML 的 shell 版本和实际 CSS、JS 字节，发送真实触摸序列，检查按住、松手及切页。预览与发布使用不同的临时运行器。验收自动校验锁文件和固定浏览器镜像，只读仓库，没有生产环境或发布 token。成功和失败日志均省略地址。预览不可访问或任一断言失败，工作流止于切流前，线上继续旧版。
4. 预览通过后，同一次续发运行再次核对候选提交及生产基线，才将该 UUID 切到 100%。保留生产首页、登录、触屏和桌面截图回归，以及异常回滚流程。旧版回滚源码不含 #235，沿用其登记的回滚通道。

候选地址格式为 `<版本前缀>-<Worker 名>.<账号子域>.workers.dev`。Cloudflare 的 Version URLs 支持在正式部署前验收已上传版本；未启用时不能据此确认界面。[Cloudflare 官方说明](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)

## 生产验收先等页面版本生效

切流回执确认后，用实际验收的浏览器打开首页和目标页，禁用 Service Worker，拦截业务写入。页面的 `haoduoyu-shell-version` 应与已验证候选的 `public/index.html` 相同。以切流回执时间为起点，每 5 秒重读一次仍在返回已知旧标记的页面，默认最多等 180 秒，参数 `timeoutMs` 可按本次窗口设定。多个页面共用同一截止时间。保留每次读取的时间和标记。

浏览器脚本可导入 `scripts/wait-release-shell.mjs`，调用 `await waitForReleaseShell(page, url, {expected, previous, cutoverAt, timeoutMs, onSample})`，直接在返回新标记的这次导航上核对 JS/CSS 和界面。如果两版 HTML 标记相同（例如后端改动），改为核对能区分版本的只读接口特征。

超过时限仍未读到新版，或遇到异常状态码、未知版本、资源或界面验收失败，按本次回滚点立即回滚。首页通常返回 `Cache-Control: no-store`。记录 `CF-Cache-Status`、`Age`、`Cache-Control` 和 `ETag`；仅凭一次旧标记不清缓存。部署状态与浏览器观察均写入发布记录。

### 按页面实际加载的资源验收

对 PWA 执行生产验收时，用 `scripts/check-release-page.mjs` 的 `readReleaseNavigation` 记录每次完整导航的 HTML、app.js、mobile.css 响应体 SHA-256、状态码及版本参数。预期摘要取自已验证的固定构建。保存每次读取和每项断言，失败时也保留该次导航的证据。

`checkReleasePage` 在每份文档上都执行原有功能检查。页面报错、白屏、数据异常、导航或勾选失效、桌面截图变化直接抛错，立即按已登记的版本回滚。轻点底色、长按暗态、过渡、前台刷新等新增反馈用缺失项目列表返回。遇到旧版或混合资产，或新增反馈暂未通过，在同一切流后 180 秒窗口内最多重新导航 3 次。资产全部匹配且各项通过时结束。最终在完整候选资产上仍有功能反馈缺失则回滚；只有旧版或混合资产证据时记为「待确认」，保留流量并报告。

### 实际生产验收的注意事项（2026-12-02 第 209 版切流时核实）

- Cloudflare Web Analytics 会在发给浏览器的 HTML 末尾插入 `static.cloudflareinsights.com/beacon.min.js` 脚本，Worker 本身的字节里没有它。`readReleaseNavigation` 只去掉这一个标签再计算 HTML 摘要，同时保留原始摘要 `rawSha256`。不去掉的话，生产 HTML 永远对不上候选构建，验收只会停在「待确认」。
- 传播期间两种混合都出现过：新 HTML 配旧 JS（12 月 2 日 01:48），以及旧 HTML 配新 JS/CSS（02:26，切流后约 50 秒）。两种都按「版本未就绪」处理，等资产一致后重试。
- 生产接口偶尔连续几秒返回空 body 的 503/500（响应头 `cf-placement: remote-…`），原版和候选版都会遇到，接口代码两版相同。验收脚本对只读接口可以重试几次并记录每次重试。重试后仍失败的，算这次验收失败。
- 每日待办的勾选会先写进本机离线队列（IndexedDB `haoduoyu-offline` 的 `outbox`），不一定马上发出 PATCH。验收勾选时，「请求已发出」或「队列里有这条写入」都算成功。浏览器内一律拦截写入，不写生产数据。
- 服务器只有 2 核。四个浏览器上下文并行会让真实页面超时，所以各项验收按顺序执行，共用切流后的 180 秒截止时间。
- 目前 Foundation CI 约 22–26 分钟，规划发布窗口时按这个时间估算。
