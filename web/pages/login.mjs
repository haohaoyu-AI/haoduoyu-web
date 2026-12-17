import { MIN_PASSWORD_LENGTH } from "../../shared/password-length.mjs";
import { unbindLecture } from '../native-lecture.mjs';
import { $, e, icon } from "../core/dom.mjs";
import { resetSessionIndexes } from "../core/session-index-state.mjs";
import { runtime } from "../core/state.mjs";
import { stopPageEntry } from "../ui/entry.mjs";
import { stopActiveVoiceRecording } from "../core/voice-input.mjs";
import { closePopover } from "../ui/popover.mjs";
import { siteLoginKeptNotice, siteLoginVeil } from "../core/site-login-local.mjs";
function siteLoginLeave() {
  unbindLecture();
  resetSessionIndexes();
  stopActiveVoiceRecording();
  stopPageEntry();
  closePopover({ restoreFocus: false });
  runtime.modalRequestVersion++;
  runtime.renderVersion++;
}
const siteLoginBrand = () => `<div class="brand login-brand"><span class="brand-mark">${icon("fish", 27)}</span><h1 class="brand-title">好多鱼工作台</h1></div>`;
const siteLoginNameInput = (id, focus) => `<input class="input" id="${id}" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" ` +
  `required${focus ? " autofocus" : ""}>`;
function renderLogin() {
  siteLoginLeave();
  // 表单写明 post：万一脚本没接住提交，密码也只在请求正文里，不会跑进地址栏和日志。
  $("#app").innerHTML = `<main id="main" class="minimal-login"><section class="login-card">${siteLoginBrand()}<form id="login-form" aria-label="登录" \
method="post" action="/">\
<div class="form-field"><label for="username">用户名</label>${siteLoginNameInput("username", true)}</div><div \
class="form-field"><label for="password">密码</label><input class="input" id="password" name="password" type="password" \
autocomplete="current-password" required></div><p class="form-message" role="alert"></p><button class="btn primary" type="submit">登录 ${icon(
  "arrow", 15)}</button></form>${siteLoginKeptNotice() ? '<p class="hint">没传完的录音留在这台设备上，登录后自动补传。</p>' : ""}\
</section></main>`;
  // 整页换成了登录框：先摆好没露的（见过要登录的设备）这时才露，露出来的只有登录框（core/site-login-local.mjs）。
  siteLoginVeil(false);
}
// 主人第一次设用户名和密码：打开阿雅私下转来的一次性链接（?page=setup#一串字），设好就直接登录进去。
// 链接里 # 后面那串字不会发到网站的地址里，只在提交时放进请求正文。
let siteLoginSetupToken = "";
const siteLoginSetupCode = () => siteLoginSetupToken;
function siteLoginSetupForget() { siteLoginSetupToken = ""; }
const siteLoginSetupWanted = () => new URLSearchParams(location.search).get("page") === "setup";
function renderSiteLoginSetup() {
  siteLoginLeave();
  siteLoginSetupToken = /^#[a-f0-9]{64}$/.test(location.hash) ? location.hash.slice(1) : siteLoginSetupToken;
  // 读完就从地址栏去掉，别留在浏览历史里；只在这一页的内存里记着，设好就清掉（siteLoginSetupForget）。
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  const body = siteLoginSetupToken ? `<form id="setup-form" aria-label="设置用户名和密码" method="post" action="/"><p class="hint">设一个用户名和密码，以后用它登录。</p>\
<div class="form-field"><label for="setup-username">用户名</label>${siteLoginNameInput("setup-username", true)}</div>\
<div class="form-field"><label for="setup-password">密码</label><input class="input" id="setup-password" name="password" type="password" \
autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" required><span class="hint">至少 ${MIN_PASSWORD_LENGTH} 位</span></div>\
<div class="form-field"><label for="setup-confirm">再输一次</label><input class="input" id="setup-confirm" name="confirm" type="password" \
autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" required></div><p class="form-message" role="alert"></p>\
<button class="btn primary" type="submit">设好，进入 ${icon("arrow", 15)}</button></form>`
    : `<p role="alert">这个设置链接不完整。请把收到的链接整个复制到浏览器里打开。</p>`;
  $("#app").innerHTML = `<main id="main" class="minimal-login"><section class="login-card">${siteLoginBrand()}${body}</section></main>`;
  siteLoginVeil(false);
}
// A login that ran out: reload once, so a site that is open to everyone simply carries on as the public workspace
// instead of showing the login box. Only if that does not work (the site requires a login) is the login box shown.
const SESSION_RETRY = "haoduoyu.sessionEnded";
function sessionEnded(loginNeeded = false, me = null) {
  // 设置链接页本来就是没登录的时候用的：别把正在填的设置表单换成登录框。
  if (siteLoginSetupWanted()) return;
  unbindLecture();
  // 网站要登录、这台的登录没了：忘掉手机里存的身份和日记，直接回登录页，不用先刷新一次。
  if (loginNeeded) {
    if (runtime.loginLost) runtime.loginLost({me});
    else renderLogin();
    return;
  }
  let tried = false;
  try { tried = sessionStorage.getItem(SESSION_RETRY) === "1"; sessionStorage.setItem(SESSION_RETRY, "1"); } catch {}
  if (!tried && typeof location !== "undefined" && typeof location.reload === "function") { location.reload(); return; }
  renderLogin();
}
function sessionStarted() {
  try { sessionStorage.removeItem(SESSION_RETRY); } catch {}
  siteLoginKeptNotice(false);
}
// A failed network or initialization request does not mean that credentials
// are required. Keep this distinct from the real 401 login flow and retry the
// full identity check before showing any account data.
function renderInitializationError(message, onRetry, {status} = {}) {
  stopPageEntry();
  closePopover({ restoreFocus: false });
  runtime.modalRequestVersion++;
  runtime.renderVersion++;
  const explanation = status === 429 ? "请求较多，请稍后重试。" : "未能完成连接或读取，请检查网络后重试。";
  $("#app").innerHTML = `<main id="main" class="minimal-login"><section class="login-card" role="alert"><div class="brand login-brand"><span ` +
    `class="brand-mark">${icon("fish", 27)}</span><h1 class="brand-title">工作台暂时无法打开</h1></div><p>${explanation}</p><p>${e(message || "请稍后重试。")}</p><button ` +
      `id="init-retry" class="btn primary" type="button">重新连接</button></section></main>`;
  siteLoginVeil(false);
  $("#init-retry")?.addEventListener("click", onRetry);
}
export {
  renderLogin, renderInitializationError, sessionEnded, sessionStarted, renderSiteLoginSetup, siteLoginSetupWanted, siteLoginSetupCode,
  siteLoginSetupForget
};
