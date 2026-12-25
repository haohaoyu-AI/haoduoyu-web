import { MIN_PASSWORD_LENGTH } from "../../shared/password-length.mjs";
import { platforms } from "../core/constants.mjs";
import { e, icon } from "../core/dom.mjs";
import { accountLabel, accountName, bjtDate, displayTime, num, rowsForAccount, time } from "../core/format.mjs";
import { state } from "../core/state.mjs";
import { empty, field, formEnd, platformLogo } from "../ui/components.mjs";
import { openModal } from "../ui/modal.mjs";
import { toast } from "../ui/toast.mjs";
import { normalizeAccountProfile } from "../../src/account-profiles.mjs";
function profileForAccount(id) {
  return (state.accountProfiles || []).find((profile) => profile.account_id === id);
}
function profileLink(account) {
  const profile = profileForAccount(account.id);
  if (!profile?.profile_url) return `<div class="cell-sub">尚未关联公开主页</div>`;
  let url;
  try { url = new URL(profile.profile_url); } catch { return ""; }
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
    !["www.zhihu.com", "www.toutiao.com", "mp.weixin.qq.com"].includes(url.hostname)) return "";
  return `<div class="cell-sub"><a href="${e(url.href)}" target="_blank" rel="noopener noreferrer">打开主页核验 ${icon("link", 11)}</a> · 访问状态未自动验证</div>`;
}
function renderAccounts() {
  const accounts = state.accounts;
  return `<section class="card"><div class="section-heading"><div><h2>运营账号</h2><p class="hint">只需填写公开主页链接即可添加账号。</p></div><button type="button" class="btn ` +
    `primary" data-action="new-account">${icon("plus")}添加账号</button></div>${accounts.length ? `<div class="table-scroll"><table class="data-table ` +
      `accounts-table"><thead><tr><th>账号\
</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead><tbody>${accounts.map((a) => `<tr><td><span class="account-title">${platformLogo(
  a.platform)}${e(a.name)}</span><div class="cell-sub">${e(platforms[a.platform] || a.platform)}</div>${profileLink(a)}</td><td><span class="badge ${a.active ?
  "up" : ""}">${a.active ? "使用中" : "已停用"}</span></td><td>${e(time(a.created_at))}</td><td><button class="btn small" \
data-action="edit-account" data-id="${e(a.id)}">${icon("edit", 13)}编辑</button></td></tr>`).join("")}</tbody></table></div>` : empty("暂无账号")}</section>`;
}
function renderKeys(keys) {
  const head = '<div class="section-heading"><div><h2>AI 接入凭证</h2>' +
    '<p class="hint">供自动化工具按账号范围读取或录入数据；凭据创建后仅显示一次。</p></div>' +
    '<div class="head-actions"><a href="/api-docs" class="btn small" target="_blank" rel="noopener noreferrer">' +
    `${icon("link", 14)}接入文档</a><button type="button" class="btn primary small" data-action="new-key">` +
    `${icon("plus", 14)}创建凭证</button></div></div>`;
  return `<section class="card">${head}${keys.length ? `<div class="table-scroll"><table class="data-table"><thead><tr><th>凭证名称</th><th>账号范围</th>` +
    '<th>权限</th><th>最近使用</th><th>状态</th><th></th></tr></thead><tbody>' + keys.map((k) => {
    let ids = k.account_ids || k.account_ids_json || [], permissions = k.permissions || k.permissions_json || [];
    if (typeof ids === "string") {
      try {
        ids = JSON.parse(ids);
      } catch {
        ids = [];
      }
    }
    if (typeof permissions === "string") {
      try {
        permissions = JSON.parse(permissions);
      } catch {
        permissions = [];
      }
    }
    return `<tr><td>${e(k.name)}<div class="cell-sub">创建 ${e(time(k.created_at))}</div></td><td class="key-scope">${ids.map((id) => e(accountName(
    id))).join("<br>") || "无账号权限"}</td><td>${permissions.map((p) => `<span class="badge ${p === "write" ? "up" : ""}">${p === "read" ?
       "读取" : p === "write" ? "写入" : e(p)}</span>`).join(" ")}</td><td>${k.last_used_at ? e(time(k.last_used_at)) : "尚未使用"}</td><td><span ` +
      `class="badge ${k.revoked_at ? "" : "up"}">${k.revoked_at ? "已撤销" : "有效"}</span></td><td>${k.revoked_at ? "" : `<button class="btn ` +
      `small danger" data-action="revoke-key" data-id="${e(k.id)}" data-name="${e(k.name)}">撤销</button>`}</td></tr>`;
  }).join("") + '</tbody></table></div>' : empty("暂无凭证", "供自动化工具按账号范围读取或录入数据。")}</section>`;
}
function auditLabel(action) {
  const labels = [["合并存稿", "PATCH /articles"], ["新增文章", "article.create", "POST /articles"], ["修改文章", "article.update", "PUT /articles/:id"], ["追加复盘快照",
  "observation.create", "POST /observations"], ["填写每日数据", "daily_metrics.upsert", "POST /daily-metrics"], ["添加账号", "account.create",
     "POST /accounts"], ["修改账号", "account.update", "PUT /accounts/:id"], ["创建 AI 凭证", "api_key.create", "api_key.created",
        "POST /api-keys"], ["撤销 AI 凭证", "api_key.revoke", "api_key.revoked", "DELETE /api-keys/:id"], ["修改密码", "auth.password",
  "auth.password_changed", "PUT /auth/password"], ["登录网站", "auth.login", "POST /auth/login"], ["退出登录", "auth.logout", "POST /auth/logout"],
     ["修改用户名", "auth.username_changed"], ["初始化网站", "auth.bootstrap"]];
  const route = String(action || "").replace(/^(PUT|DELETE) \/(articles|accounts|api-keys)\/[^/]+$/, "$1 /$2/:id");
  return labels.find((row) => row.includes(route))?.[0] || route || "未知操作";
}
function renderSecurity() {
  const logoutSection = state.me && !state.me.publicBusiness
    ? `<div class="detail-section security-logout"><h3>工作台会话</h3><p class="hint">退出当前账号登录状态。</p>` +
      `<button class="btn" type="button" data-action="logout">${icon("logout", 14)}退出登录</button></div>`
    : "";
  return `<section class="card panel security-panel"><h2>登录与安全</h2><p class="muted security-context">当前登录：${e(state.me.username)}</p>` +
    `<details class="settings-fold settings-row"><summary>改密码</summary><form id="password-form" method="post" action="/">` +
    `<div class="form-field"><label for="current-password">当前密码</label><input class="input" type="password" ` +
    `id="current-password" name="currentPassword" autocomplete="current-password" required></div><div class="form-field field-spaced"><label ` +
    `for="new-password">新密码</label><input class="input" type="password" id="new-password" name="newPassword" autocomplete="new-password" ` +
    `minlength="${MIN_PASSWORD_LENGTH}" required>` +
    `<span class="hint">至少 ${MIN_PASSWORD_LENGTH} 位</span></div><div class="form-field field-spaced"><label for="confirm-password">再次输入新密码` +
    `</label><input class="input" type="password" id="confirm-password" name="confirmPassword" autocomplete="new-password" ` +
    `minlength="${MIN_PASSWORD_LENGTH}" ` +
    `required></div><p class="form-message" role="alert"></p><div class="form-actions"><button class="btn primary" type="submit">更新密码</button>` +
    `</div></form></details>` +
    `<div class="detail-section"><h3>数据导出</h3><a class="btn" href="/api/v1/export" download>${icon("download", 14)}导出发布记录 CSV</a></div>` +
    `${logoutSection}</section>`;
}
function renderAudit(audit, keys = []) {
  const actors = [...new Set(audit.map((r) => r.actor))], groups = [];
  const actor = (value) => state.me?.id && value === "user:" + state.me.id ? "我" : keys.find((k) => value === "key:" + k.id)?.name || `${String(
  value).startsWith("user:") ? "用户" : String(value).startsWith("key:") ? "未识别凭据" : "未知来源"} ${num(actors.indexOf(value) +
  1)}`;
  for (const row of audit) {
    const day2 = Number.isFinite(Date.parse(row.created_at)) ? bjtDate(row.created_at) : "日期未知", label = auditLabel(row.action), last = groups.
    at(-1);
    if (last && day2 !== "日期未知" && last.day === day2 && last.actor === row.actor && last.label === label) last.rows.push(row);
    else groups.push({ day: day2, actor: row.actor, label, rows: [row] });
  }
  let day = "";
  return `<section class="card panel"><h2>最近操作</h2><div class="audit-list">${groups.map((g) => {
    const heading = day === g.day ? "" : `<h3>${e(g.day === bjtDate() ? "今天" : g.day === bjtDate(Date.now() - 864e5) ? "昨天" : g.day)}</h3>`;
    day = g.day;
    return `${heading}<details class="audit-item"><summary><div><strong>${e(g.label)} ×${e(num(g.rows.length))}</strong><div \
class="audit-meta">${e(actor(g.actor))} · ${e(time(g.rows.at(-1).created_at, true))}${g.rows.length > 1 ? " — " + e(time(g.rows[0].created_at, true)) :
    ""}</div></div></summary><ol class="snapshot-timeline">${g.rows.map((r) => {
      const article = r.entity_id && typeof r.entity_label === "string" && r.entity_label ? r : null;
      return `<li>${e(auditLabel(r.action))} · <time datetime="${e(r.created_at)}" title="${e(time(r.created_at))}">${e(displayTime(r.
        created_at))}</time>${article ? `<br><span class="article-title">${e(article.entity_label)}</span>` : ""}</li>`;
    }).join("")}</ol></details>`;
  }).join("") || empty("暂无操作记录")}</div></section>`;
}
function accountModal(id = "") {
  const a = state.accounts.find((a2) => a2.id === id) || { platform: "", name: "", active: true };
  const profile = profileForAccount(id);
  const homepage = `<div class="form-field full"><label for="field-profile-url">公开主页链接</label><input class="input" type="url" \
id="field-profile-url" name="profile_url" value="${e(profile?.profile_url || "")}" maxlength="2048" \
placeholder="粘贴今日头条、知乎或微信公众号主页" ${id ? "" : "required"}><span class="hint">只校验和保存主页地址，不自动访问平台。支持知乎 /people/ 或 /org/ 主页、今日头条用户主页，以及微信公众平台 ` +
  `profile_ext?action=home&amp;__biz=… 主页；文章链接不可用。知乎的动态、回答等子页面会规范化为对应主页；后台统计仍需另行录入。</span><button type="button" class="btn small" ` +
    `data-action="test-profile">测试链接格式</button><div id="profile-test-result" class="hint" role="status" aria-live="polite"></div></div>`;
  openModal(id ? "管理运营账号" : "添加运营账号", `<form id="account-form" data-id="${e(id)}"><div class="form-grid">${homepage}\
<div class="form-field"><label \
for="field-platform">所属平台</label><select class="input" id="field-platform" name="platform" disabled>${Object.entries(
  id ? platforms : { "": "根据主页自动识别", ...platforms }).map(([key, label]) => `<option value="${key}" ${a.platform === key ?
  "selected" : ""}>${label}</option>`).join(
  "")}</select></div>${id ? field("name", '账号名称 <span class="required">*</span>', "text", a.name, 'required maxlength="100"') : '<p class="hint ' +
    'full">平台自动识别，账号名称暂用主页标识，可在保存后编辑。</p>'}${id ? `<div \
class="form-field full"><label class="check-option"><input type="checkbox" name="active" ${a.active ? "checked" : ""}>启用此账号</label><span \
class="hint">停用保留历史数据。</span></div>` : ""}</div>${formEnd(id ? "保存账号" : "添加账号")}</form>`);
  document.querySelector('#field-profile-url')?.addEventListener?.('input', () => {
    const result = document.querySelector('#profile-test-result');
    if (result) result.textContent = '';
  });
}
function testProfile() {
  const input = document.querySelector('#field-profile-url'), result = document.querySelector('#profile-test-result');
  if (!input || !result) return;
  try {
    const id = document.querySelector('#account-form')?.dataset.id;
    const account = state.accounts.find(a => a.id === id);
    const profile = normalizeAccountProfile(input.value, account?.platform);
    result.innerHTML = `格式有效（${e(platforms[profile.platform])}）；访问情况无法自动核验。<a href="${e(profile.profile_url)}" target="_blank" rel="noopener ` +
      `noreferrer">打开官方主页自行核验</a>`;
  } catch (error) { result.textContent = `格式未通过：${error.message}`; }
}
function keyModal() {
  if (!state.accounts.some((a) => a.active)) {
    toast("请先添加一个启用的运营账号。", true);
    return;
  }
  openModal("创建 AI 接入凭证", `<form id="key-form"><div class="form-grid">${field("name", '凭证名称 <span class="required">*</span>',
  "text", "", 'required maxlength="80"', true)}<fieldset class="form-field permission-fields"><legend class="field-label">允许访问的账号 <span \
class="required">*</span></legend><div class="checkboxes">${state.accounts.filter((a) => a.active).map((a) => `<label class="check-option">\
<input type="checkbox" name="account_ids" value="${e(a.id)}" ${state.account === a.id ? "checked" : ""}>${e(accountLabel(a))}</label>`).
  join("")}</div></fieldset>\
<fieldset class="form-field permission-fields"><legend class="field-label">允许的操作</legend><div class="checkboxes"><label \
class="check-option"><input type="checkbox" name="permissions" value="read" checked>读取文章与数据</label><label class="check-option"><input \
type="checkbox" name="permissions" value="write">新增与更新数据</label></div></fieldset></div>${formEnd("创建凭证")}</form>`);
}
export {
  accountModal,
  auditLabel,
  keyModal,
  renderAccounts,
  renderAudit,
  renderKeys,
  renderSecurity,
  profileForAccount,
  testProfile
};
