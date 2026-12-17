# 314 受保护预览的启用条件

本分支只改手动发布的预览。下面的配置须由主人另行授权和核定。任一项做不到就保持 Version URLs 关闭，不直接开通预览试错。

1. Cloudflare 管理员先核对 314 的完整 Version URL 和所属账户。所有版本默认拒绝访问，包括仍保留的旧版本。仅允许本次专属的 Access Service Auth 身份读取该 314 主机上脚本列出的静态资源，禁止 API、写入和跨版本访问。确认访问控制已生效后才可启用版本地址。不得把此身份复用于其他应用或授予 Cloudflare 管理权限。
2. GitHub 仓库 Settings → Environments 单独建立 `pwa-preview-314`。只允许 main 分支，禁止标签和 PR，设独立审批人，关闭绕过。审批前核对仓库、手动发布工作流、主线提交和首次运行的 313 → 314 输入。不得向其他工作流或重跑授权。不能把同名密钥放到仓库或组织一级。
3. 只在该环境的 Secrets 中存放 `PWA_314_ORIGIN`（完整 HTTPS 源，不含尾斜线）、`PWA_314_ID` 和 `PWA_314_SECRET`。由审批人独立核对源地址，在此环境 Variables 登记原始源字符串的 SHA-256 小写十六进制 `PWA_314_ORIGIN_SHA256`，不含换行。另将 Access 实际签发和到期时间以 Unix 秒登记为 `PWA_314_ISSUED` 和 `PWA_314_EXPIRES`。在 Access 签发时就把有效期限制在一小时内，使用后撤销。时间变量只用于提前拒绝错误或过期配置，无法缩短远端令牌寿命或证明权限范围。
4. 不把密钥、原始地址或请求头发到聊天、PR、运行输入、调试日志或截图。禁止调试和追踪。失败即停，重新核对部署、候选、两项公开开关、权限和时间，禁止重传、重跑或退回旧版本。

预览只发固定 GET。禁用脚本的临时上下文逐项取回并比对受审静态文件，随后销毁。页面验收使用新上下文，只接受这些已核实的字节和合成 API 响应。保留触控、切页、外壳版本与资源校验，发布前仍须通过原有制品、基线、候选和写前复查。

参考 [Version URLs 的访问保护](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)、[Access 服务令牌](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) 和 [GitHub 环境保护](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)。
