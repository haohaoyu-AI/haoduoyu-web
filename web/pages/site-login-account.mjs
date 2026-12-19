import { MIN_PASSWORD_LENGTH } from "../../shared/password-length.mjs";
// 设置 → 安全（网站要登录以后，2026-12-17）：用户名、退出、退出所有设备、改密码，
// 还有能读写网站的 AI 连接和后台程序，不认识的可以撤销。
import { api, apiNetwork } from "../core/api.mjs";
import { e, icon } from "../core/dom.mjs";
import { time } from "../core/format.mjs";
import { runtime } from "../core/state.mjs";
import { formEnd } from "../ui/components.mjs";
import { closeModal, openModal } from "../ui/modal.mjs";
import { toast } from "../ui/toast.mjs";

const siteLoginKinds = { assistant: "外部助理", ai: "AI 连接", service: "后台程序", key: "老 API 凭证" };
function siteLoginConnectorRow(row) {
  const used = row.last_used_at ? `最近用过 ${e(time(row.last_used_at))}` : "还没用过";
  return `<li class="site-login-connector"><div><strong>${e(row.name)}</strong><div class="cell-sub">${e(siteLoginKinds[row.kind] || "")} · ` +
    `${e(time(row.created_at))} 连上 · ${used}</div>${assistantStatus(row)}</div><button class="btn small danger" type="button" ` +
    `data-action="site-login-revoke" ` +
    `data-id="${e(row.id)}" data-name="${e(row.name)}">撤销</button></li>`;
}
function assistantAccess(connectors, drive) {
  const first = !connectors.some(row => row.kind === "assistant" && !row.expired);
  return `<section class="card panel security-panel"><h2>AI 助理管理</h2>
    <p>云电脑用浏览器登录后就能直接办事。只有从网页外调用时，才需要单独授权。</p>
    <details><summary>授权外部助理</summary>
    <p>可读写待办（含未来）、碎碎念、日记、AI 日报和内容复盘。录音原声和转写只读。不能删除或管理账号和钥匙。</p>
    <p class="hint">${drive ? '含 Drive 历史补记和归档更正，保留原文。' : '未开通 Drive 历史补记。开通后需重新授权才可补记。'}
      每个助理单独授权，改密码或退出浏览器不会断开，可在「已连接」撤销。</p>
    <form id="site-login-assistant-form" method="post" action="/" data-drive="${drive ? 'yes' : 'no'}">
      <label class="form-field field-spaced">名称（选填）<input class="input" name="name" value="${first ? 'Muse 1' : ''}"
        placeholder="留空自动命名" maxlength="32" autocomplete="off"></label>
      <label class="form-field field-spaced">有效期<select class="input" name="term">
        <option value="day">24 小时</option><option value="long" ${first ? 'selected' : ''}>长期，直到撤销</option></select></label>
      <label class="form-field field-spaced">用当前密码确认身份<input type="password" autocomplete="current-password"
        class="input" name="currentPassword" required></label>
      <p class="field-spaced"><label><input type="checkbox" name="confirm" value="assistant" required> 同意在所选期限内授予以上权限</label></p>
      <p class="form-message" role="alert"></p><div class="form-actions"><button class="btn primary" type="submit">确认授权</button></div>
    </form></details></section>`;
}
function assistantStatus(row) {
  if (row.kind !== "assistant") return "";
  const term = row.expired ? "已过期" : row.expires_at ? `${time(row.expires_at)} 到期` : "长期有效";
  const module = row.last_write?.route?.split("/")[1];
  const label = {"ai-reports":"AI 日报",review:"内容复盘",todos:"待办","unscheduled-todos":"未来待办","note-entries":"碎碎念"};
  const last = row.last_write ? ` · 最近写入${label[module] || "日记"} ${time(row.last_write.at)}` : "";
  return `<div class="cell-sub">${e(term)} · ${row.drive ? "含历史补记" : "未授权历史补记"}${e(last)}</div>`;
}
function siteLoginAccountHtml(account) {
  const connectors = Array.isArray(account?.connectors) ? account.connectors : [];
  return `<section class="card panel security-panel site-login-panel"><h2>登录</h2><p class="muted security-context">用户名：` +
    `<strong>${e(account?.username || "")}</strong> · 登录着的设备 ${e(String(account?.devices ?? 0))} 台</p>` +
    `<div class="form-actions site-login-actions"><button class="btn" type="button" data-action="site-login-sign-out">${icon("logout", 14)}退出` +
    `</button><button class="btn" type="button" data-action="site-login-everywhere">退出所有设备</button></div>` +
    `<form id="site-login-password-form" class="detail-section" method="post" action="/"><h3>改密码</h3>` +
    `<div class="form-field"><label for="site-login-current">当前密码</label><input class="input" type="password" id="site-login-current" ` +
    `name="currentPassword" autocomplete="current-password" required></div>` +
    `<div class="form-field field-spaced"><label for="site-login-new">新密码</label><input class="input" type="password" id="site-login-new" ` +
    `name="newPassword" autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" required>` +
    `<span class="hint">至少 ${MIN_PASSWORD_LENGTH} 位；改好后别的设备要重新登录</span></div>` +
    `<div class="form-field field-spaced"><label for="site-login-confirm">再输一次</label><input class="input" type="password" ` +
    `id="site-login-confirm" name="confirmPassword" autocomplete="new-password" ` +
    `minlength="${MIN_PASSWORD_LENGTH}" required></div><p class="form-message" ` +
    `role="alert"></p><div class="form-actions"><button class="btn primary" type="submit">改密码</button></div></form></section>` +
    assistantAccess(connectors, account?.driveReady) +
    `<section class="card panel site-login-connectors"><h2>已连接</h2><p class="hint">这些能读写网站。不认识的就撤销。</p>` +
    (connectors.length ? `<ul class="site-login-connector-list">${connectors.map(siteLoginConnectorRow).join("")}</ul>` : `<p class="muted">没有</p>`) +
    `</section>`;
}
async function siteLoginAccountTab(context) {
  return siteLoginAccountHtml(await api("/auth/account", { context }));
}
// 退出以后：这台存着的身份和副本一起删（没传完的留着），别的标签页一起退，回登录页（controller 里的 runtime.loginLost）。
async function siteLoginSignOut() {
  await api("/auth/sign-out", { method: "POST" });
  runtime.loginLost?.();
}
function siteLoginEverywhere() {
  openModal("退出所有设备", `<p>手机、电脑、App 上的登录都会退出，这台也一样，之后每台都要重新登录。</p>` +
    `<form id="site-login-everywhere-form">${formEnd("全部退出")}</form>`);
}
async function siteLoginEverywhereSubmit() {
  await api("/auth/sign-out-everywhere", { method: "POST" });
  closeModal();
  runtime.loginLost?.();
}
function siteLoginRevokeAsk({ target, id }) {
  openModal("撤销连接", `<p>撤销「${e(target.dataset.name)}」后，它马上就不能再读写网站了。已经写进来的内容保留。</p>` +
    `<form id="site-login-revoke-form" data-id="${e(id)}">${formEnd("撤销")}</form>`);
}
async function siteLoginRevokeSubmit({ form }) {
  await api(`/auth/connectors/${encodeURIComponent(form.dataset.id)}/revoke`, { method: "POST" });
  closeModal();
  toast("已撤销。");
  runtime.loginRefresh?.();
}
async function siteLoginAssistantSubmit({ form, data }) {
  if (!navigator.clipboard?.writeText) throw new Error("请在支持安全复制的浏览器中打开网站");
  const epoch = runtime.sessionEpoch;
  const { token } = await apiNetwork("/auth/assistants", { method: "POST", redirect: "error", cache: "no-store",
    body: { currentPassword: data.currentPassword, confirm: data.confirm, term: data.term, name: data.name, drive: form.dataset.drive === "yes" } });
  form.reset();
  if (epoch !== runtime.sessionEpoch || !form.isConnected) return;
  openModal("外部助理已授权", `<p>请先打开该助理的安全凭据输入框。关闭剪贴板同步和历史记录，再复制并直接粘贴。不要发到聊天里。</p>` +
    `<p class="hint">两分钟内可复制一次。关闭后无法再取，请在「已连接」撤销后重新授权。</p>` +
    `<p role="status" id="assistant-status"></p><button class="btn primary" type="button" id="assistant-copy">复制一次</button>`);
  const button = document.getElementById("assistant-copy"), status = document.getElementById("assistant-status");
  const expires = Date.now() + 120000;
  const end = message => {
    button.disabled = true;
    button.onclick = null;
    status.textContent = message;
  };
  const timer = setTimeout(() => end("复制已过期"), 120000);
  button.onclick = async () => {
    if (epoch !== runtime.sessionEpoch || Date.now() >= expires) return end("复制已过期");
    button.disabled = true;
    try {
      await navigator.clipboard.writeText(token);
      clearTimeout(timer);
      end("已复制。填入安全凭据框后请清空剪贴板。");
    } catch {
      button.disabled = false;
      status.textContent = "复制失败，请允许浏览器复制后重试。";
    }
  };
  runtime.loginRefresh?.();
}
async function siteLoginPasswordSubmit({ form, data }) {
  if (String(data.newPassword) !== String(data.confirmPassword)) throw new Error("两次输入的新密码不一样");
  if (String(data.newPassword).length < MIN_PASSWORD_LENGTH) throw new Error(`新密码至少 ${MIN_PASSWORD_LENGTH} 位`);
  await api("/auth/change-password", { method: "POST", body: { currentPassword: data.currentPassword, newPassword: data.newPassword } });
  form.reset();
  toast("密码改好了，别的设备已退出。");
  runtime.loginRefresh?.();
}
export {
  siteLoginAccountTab, siteLoginSignOut, siteLoginEverywhere, siteLoginEverywhereSubmit, siteLoginRevokeAsk, siteLoginRevokeSubmit,
  siteLoginPasswordSubmit, siteLoginAssistantSubmit
};
