import { MIN_PASSWORD_LENGTH } from "../../shared/password-length.mjs";
// 设置 → 账号安全（网站要登录以后，2026-12-17）：改用户名、退出、退出所有设备、改密码。
// 设置 → API 管理最下面的「连进网站的助理」：能读写网站的 AI 连接和后台程序，不认识的可以撤销。
import { ayahDeviceCard } from "./ayah-device.mjs";
import { buddyDeviceCard } from "./buddy-device.mjs";
import { api, apiNetwork } from "../core/api.mjs";
import { e, icon } from "../core/dom.mjs";
import { time } from "../core/format.mjs";
import { runtime, state } from "../core/state.mjs";
import { isRequestAbort } from "../core/requests.mjs";
import { formEnd } from "../ui/components.mjs";
import { closeModal, openModal } from "../ui/modal.mjs";
import { toast } from "../ui/toast.mjs";

const CONNECTORS_TITLE = "连进网站的 AI 助理";
const siteLoginKinds = { assistant: "外部助理", ai: "AI 连接", service: "后台程序", key: "老 API 凭证" };
function siteLoginConnectorRow(row) {
  const used = row.last_used_at ? `最近用过 ${e(time(row.last_used_at))}` : "还没用过";
  return `<li class="site-login-connector"><div><strong>${e(row.name)}</strong><div class="cell-sub">${e(siteLoginKinds[row.kind] || "")} · ` +
    `${e(time(row.created_at))} 连上 · ${used}</div>${assistantStatus(row)}</div><button class="btn small danger" type="button" ` +
    `data-action="site-login-revoke" ` +
    `data-id="${e(row.id)}" data-name="${e(row.name)}">撤销</button></li>`;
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
  const username = e(account?.username || "");
  return `<section class="card panel security-panel site-login-panel"><h2>登录</h2><p class="muted security-context">用户名：` +
    `<strong>${username}</strong> · 登录着的设备 ${e(String(account?.devices ?? 0))} 台</p>` +
    `<div class="form-actions site-login-actions"><button class="btn" type="button" data-action="site-login-sign-out">${icon("logout", 14)}退出` +
    `</button><button class="btn" type="button" data-action="site-login-everywhere">退出所有设备</button></div>` +
    `<details class="settings-fold settings-row"><summary>改用户名</summary>` +
    `<form id="site-login-username-form" class="detail-section" method="post" action="/" data-current-username="${username}">` +
    `<div class="form-field"><label for="site-login-username">新用户名</label><input class="input" id="site-login-username" ` +
    `name="newUsername" autocomplete="off" autocapitalize="none" spellcheck="false" required aria-describedby="site-login-name-hint">` +
    `<span class="hint" id="site-login-name-hint">3 到 80 位，可用英文字母、数字和 . _ @ -</span></div>` +
    `<div class="form-field field-spaced"><label for="site-login-name-password">当前密码</label><input class="input" type="password" ` +
    `id="site-login-name-password" name="currentPassword" autocomplete="current-password" required aria-describedby="site-login-rename-hint">` +
    `<span class="hint" id="site-login-rename-hint">密码不变，已登录的设备不用重登。</span></div><p class="form-message" role="alert"></p>` +
    `<div class="form-actions"><button class="btn primary" type="submit">改用户名</button></div></form></details>` +
    `<details class="settings-fold settings-row"><summary>改密码</summary>` +
    `<form id="site-login-password-form" class="detail-section" method="post" action="/">` +
    `<div class="form-field"><label for="site-login-current">当前密码</label><input class="input" type="password" id="site-login-current" ` +
    `name="currentPassword" autocomplete="current-password" required></div>` +
    `<div class="form-field field-spaced"><label for="site-login-new">新密码</label><input class="input" type="password" id="site-login-new" ` +
    `name="newPassword" autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" required>` +
    `<span class="hint">至少 ${MIN_PASSWORD_LENGTH} 位；改好后别的设备要重新登录</span></div>` +
    `<div class="form-field field-spaced"><label for="site-login-confirm">再输一次</label><input class="input" type="password" ` +
    `id="site-login-confirm" name="confirmPassword" autocomplete="new-password" ` +
    `minlength="${MIN_PASSWORD_LENGTH}" required></div><p class="form-message" ` +
    `role="alert"></p><div class="form-actions"><button class="btn primary" type="submit">改密码</button></div></form></details>` +
    `<button class="settings-row settings-link" type="button" data-action="settings-tab" data-tab="ai">连进网站的 AI 助理</button></section>`;
}
// 网站 211：「授权外部助理」（给 HTTP 连接器签专用钥匙）拿掉了，助理都改走 MCP。已签出去的钥匙照旧能用，在「已连接」里撤销。
function siteLoginConnectorsHtml(account) {
  const connectors = Array.isArray(account?.connectors) ? account.connectors : [];
  return `<section class="card panel site-login-connectors"><h2>${CONNECTORS_TITLE}</h2>` +
    `<p class="hint">这里管谁能读写网站，和上面的钥匙无关。</p>` +
    `<p>在助理里添加 MCP 连接器，地址 <code>https://haoduoyu.xyz/mcp</code></p>` +
    `<p class="hint">新旧 MCP 助理都能按条读取站内、口述日记、得到和有道历史录音的原声及文字，另存转写、改稿和总结，找回旧版。原件保留，不开放任意云盘文件。</p>` +
    `<h3>已连接</h3><p class="hint">不认识的就撤销。</p>` +
    (connectors.length ? `<ul class="site-login-connector-list">${connectors.map(siteLoginConnectorRow).join("")}</ul>` : `<p class="muted">没有</p>`) +
    `</section>`;
}
async function siteLoginAccountTab(context) {
  const [account, buddy, ayah] = await Promise.all([api("/auth/account", { context }), buddyDeviceCard(context), ayahDeviceCard(context)]);
  return siteLoginAccountHtml(account) + buddy + ayah;
}
// 不等它：先画出钥匙和模型，这一块读到了再填；读不到只在这一块提示。后台安静重读时先留着原来的，读不到也不换掉。
const connectorsBox = () => globalThis.document?.querySelector?.(".site-login-connectors");
function siteLoginConnectors(context) {
  void fillSiteLoginConnectors(context);
  return context?.silent && connectorsBox()?.outerHTML || siteLoginConnectorsNote(`<p class="muted" role="status">正在读取…</p>`);
}
function siteLoginConnectorsNote(note) {
  return `<section class="card panel site-login-connectors" data-unread><h2>${CONNECTORS_TITLE}</h2>${note}</section>`;
}
async function fillSiteLoginConnectors(context) {
  let html;
  try { html = siteLoginConnectorsHtml(await api("/auth/account", { context })); }
  catch (error) {
    if (isRequestAbort(error) || error.staleSession || !state.me) return;
    if (context?.silent && connectorsBox()?.dataset.unread === undefined) return;
    html = siteLoginConnectorsNote(`<p role="alert">${e(error.message || "读取失败")}</p>` +
      `<button class="btn small" type="button" data-action="refresh">重试</button>`);
  }
  const box = connectorsBox();
  if (box && box.outerHTML !== html) box.outerHTML = html;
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
async function siteLoginUsernameSubmit({ form, data }) {
  const { currentUsername } = form.dataset;
  const newUsername = data.newUsername.trim();
  if (newUsername === currentUsername) throw new Error("新用户名和现在一样");
  // 只在线核对。密码输错的 403 不表示会话失效，不能让离线层忘掉草稿归属。
  await apiNetwork("/auth/change-username", { method: "POST", body: { currentUsername, newUsername, currentPassword: data.currentPassword } });
  form.reset();
  toast("用户名改好了，下次登录请用新用户名。");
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
  siteLoginAccountTab, siteLoginConnectors, fillSiteLoginConnectors, siteLoginSignOut, siteLoginEverywhere, siteLoginEverywhereSubmit, siteLoginRevokeAsk,
  siteLoginRevokeSubmit, siteLoginPasswordSubmit, siteLoginUsernameSubmit
};
