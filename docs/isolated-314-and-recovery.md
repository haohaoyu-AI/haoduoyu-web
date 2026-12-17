# 314 隔离验证和 #428 回退准备

站长已在事项 98（北京时间 2026-12-18 01:54）同意把本次隐私保护版及之后的登录加日记版改为隔离预览。此处只实现 314。独审时对照事项 98、PR 说明和锁定值。授权范围固化在受审代码中，操作者不能通过勾选扩大范围。回执是两个受信任任务之间的一致性校验，不能替代站长授权或独审。

## 上线前

1. 确认目标 `0a2e60a0f73be1ad6729390d4c63667a5efe67eb`、树 `9fef78394bad8759f931402f5a509548a352ff67`、4,585,173 字节和 SHA-256 `10e2ce694f97ff42b2c5b80cc6c50e605273d5b42b4d7e92a7e4abe2e9e8b6f6`。部署 `4f6deaae-968a-4d0f-841b-a999d2f74543` 必须仅由 313（`75e6b3c1-37d0-42a0-9fce-5dc2a1c12762`）承接 100%，唯一下一号和最新候选必须是已上传的 314（`1918ef86-02df-47e0-a91b-1432d09f58fd`）。
2. 合入前、手动前重新只读核实以上条件及绑定。两个版本必须分别缺失 `PUBLIC_BUSINESS_MODE` 和 `DRIVE_ARCHIVE_PUBLIC_READ`，版本地址关闭。必须全绿、独审通过、获上线许可，确认其他上传已停，合入后的自动发布因待发候选安全停止，且无排队或重跑。避开北京 03:30 美服备份，若可能重叠，等备份完成且核验成功再开始。
3. 原主线手动流程的预览任务在独立只读运行机重建精确目标，用回环 workerd、合成 API 和 Chromium 验证触控、导航、静态字节及 Service Worker。成功后才输出包含事项范围、运行号、尝试号、工作流提交、参数及登记值的摘要。发布任务须在首次运行接到一致结果，仍重新扫描、构建、核验制品和写前复读。只部署已有 314 一次。任何异常或写入结果不明，停下只读核对，禁止重试上传。
4. 回读 314 独占、绑定、开关和版本地址。正式域名无凭据，各一次检查 `/api/v1/` 下 `note-entries`、`daily-notes`、`memos`、`daily-scores`、`work-reminders` 返回 401，只看状态码。双端核对登录入口、脚本、样式、缓存接管。网页仍为 171，无需出现更新提示。隔离验证不证明线上边缘执行正常，314 也不恢复日记入口。

## #428 只做离线演练

锁定基线 `e299258e2a63fe5edb01ae0c29a2f9cd7e9b3359` 与 #428 头 `e82d44cf46af06522fbcc33f83f530d86ea9a7ec`（原树 `57fd53df69574288df6f8854b571e24c73eb03f1`）。本地试合并树 `807d3784d93c25a23bcc45f701702f70d0f52508` 相对基线只改公开资源清单、首页、sw.js 和 Worker。前端 174，保留当前 Service Worker 逻辑、主人读取保护、备份隔离和删除标记。

在有上述两个提交的干净仓库内，用 Node 24、独立临时目录和合成库逐步复核。下面只写本地临时文件和 Git 树对象，不合并分支、触发发布或上传。

```bash
set -euo pipefail
umask 077
base=e299258e2a63fe5edb01ae0c29a2f9cd7e9b3359
head=e82d44cf46af06522fbcc33f83f530d86ea9a7ec
tree=$(git merge-tree --write-tree "$base" "$head")
test "$tree" = 807d3784d93c25a23bcc45f701702f70d0f52508
git diff --name-status "$base" "$tree"
dir=$(mktemp -d /dev/shm/restore428.XXXXXXXX)
export TMPDIR="$dir" npm_config_cache="$dir/npm"
mkdir "$dir/source"
git archive "$tree" | tar -xC "$dir/source"
cd "$dir/source"
npm ci --ignore-scripts --no-audit --no-fund
node scripts/frontend-build.mjs --check
npm run build
npm run check:artifacts
test "$(wc -c < dist/server/index.js)" = 4584757
echo 'e6f1e062f3f86d893df2b36b8cad1f505e6433278a2dc2145c96965befd33ec9  dist/server/index.js' | sha256sum --check --strict
node --test --test-concurrency=1 tests/notes-login-closed.test.mjs tests/daily-notes.test.mjs tests/memos-api.test.mjs tests/note-entries.test.mjs
node --test --test-concurrency=1 --test-name-pattern='public deletion checks version' tests/ai-reports.test.mjs
```

## 如需回退

- 此次核对的包是 4,584,757 字节，摘要见上。它尚未上传，不能一键切换。不得在 314 切流前预上传 #428。禁止回 313、合并草稿借自动流程发布或打开公开开关。
- 回退需另行授权和独审。先停其他发布，回读失败部署的完整 ID、314 独占且最新、设置和绑定未漂移。主线若变，重新核对合并树、差异、包及 CI，不能沿用旧树审批。绑定错误或两版共有的问题先查根因。
- 只可在另行核准的流程中锁定回退源、树、字节和摘要、实际失败部署及 314 基线。演练错误基线、错误摘要、公开开关出现、写前漂移全部零写入。获准后严格继承绑定，仅一次上传已验包，记录新候选 ID 并复核来源、编号、绑定、开关及地址关闭，写前再读，才可切该新候选。遇 404、超时或丢回执，先只读核实，绝不盲重传。切换后按上述匿名及双端清单复验。
