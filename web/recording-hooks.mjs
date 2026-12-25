// 碎碎念页和说话按钮只经过这一层，避免和录音库互相引用。
import { state } from './core/state.mjs';

// 能不能录：网站明确说开着；或这次还没问到，但上次核实过身份时网站说开着（日记页就是跟着它开的）。明确关着才不能。
export const recordingOpen = () => state.recordingLibrary === true || state.recordingLibrary === null &&
  (state.diaryPage === true || Boolean(state.pendingRecordingScope && state.me?.login && state.me.recordingScope === state.pendingRecordingScope));
// Windows 宿主自带录音机。普通网页支持录音时也提供独立入口。
export function phoneRecorder() {
  if (typeof window === 'undefined' || window.chrome?.webview) return false;
  if (typeof window.HaoduoyuApp?.version === 'string') return true;
  const device = window.navigator;
  if (window.MediaRecorder && device?.mediaDevices?.getUserMedia) return true;
  return Boolean((device?.standalone || window.matchMedia?.('(display-mode: standalone)').matches) &&
    (device?.userAgentData?.mobile || /Android|iPhone|iPod/i.test(device?.userAgent || '')));
}
// me：默认现在的身份；登录没了那一下身份已经清掉，用清之前的（runtime.loginLost 的 me）。
// 公开编辑是共用别名。旧行照留，但它、缺归属的行和未核实的身份都不能交原声。
export const voiceOwner = (me = state.me) => me?.login && me.recordingScope ? JSON.stringify(['login', me.recordingScope])
  : me?.id ? JSON.stringify([me.id, !!me.publicBusiness]) : '';
export function voiceCanSend(owner, me = state.me) {
  if (!owner || !me?.id || owner !== voiceOwner(me) || me.offlineIdentity) return false;
  if (me.login === true) return /^[a-f0-9]{64}$/.test(me.recordingScope || '');
  return !me.publicBusiness && me.id !== 'public-business' && Boolean(me.csrfToken);
}

// 登录页缓存、公开别名都不能证明当前 cookie 的主人。先向网站核对，再把原归属带给实际写请求复核。
export async function verifiedVoiceHeaders(owner, request, signal) {
  const changed = () => Object.assign(new Error('登录身份已变化，原声暂停上传'), {name: 'AbortError'});
  if (!voiceCanSend(owner)) throw changed();
  if (!state.me.login) return {}; // 老管理员接口逐次核对会话和 CSRF
  const me = await request('/auth/me', {cache: 'no-store', signal});
  if (!voiceCanSend(owner, me) || !voiceCanSend(owner)) throw changed();
  return { 'X-Recording-Owner': me.recordingScope };
}

const hooks = {
  openSheet() {},
  taking: () => false,
  navClock: () => null,
  archiveHeld() {},
  holdVoice() {},
  linkVoice() {},
  releaseVoice() {},
  flushVoices() {},
  ensureTab() {},
  render() {},
  clearHeader() {},
  keepForLogin() {},
  search() {},
  autoOrganize() {},
};
// 登录没了（退出、过期、在别处被退出；controller 里的 runtime.loginLost）：正在录的停下，说到这里的原声按开录时的身份
// 落进这台设备，不传、不收尾、不问种类。重新登录同一个人后照「App 被收掉重开」那样补传（同一编号、同一段号只存一份），
// 换了人不发。录音库那条（keepForLogin）和说话按钮那条（registerLoginKeepVoice 登记）都在这里等存完。
let loginKeepVoice = () => {};
export function registerLoginKeepVoice(keep) { loginKeepVoice = keep; }
// owner：登录没了之前是谁（voiceOwner，那时身份已经清掉了）。这台还有这个人没传完的录音（刚停下的、早先没传完的），也算留下了。
export async function loginKeepRecordings(owner = '') {
  const kept = await Promise.allSettled([() => hooks.keepForLogin(owner), () => loginKeepVoice()].map(keep => Promise.resolve().then(keep)));
  return kept.some(result => result.status === 'fulfilled' && result.value === true); // 留着没传完的：登录页上说一句
}
// 录音面板的「随手记」在 App 里借说话按钮那条路（边说边出字）。按钮装好后在这里登记，面板只经过这一层去开、去停。
const panelHooks = { available: () => false, start: () => false, stop() {} };
export function voicePanelHooks() {
  return panelHooks;
}
export function registerVoicePanel(next) {
  Object.assign(panelHooks, next);
}
// 「已存进碎碎念」这类成功提示会在屏幕下方停 4.5 秒。这时点开编辑框、打开手机录音面板去贴标签，它正好盖在标签上
// （事项 78）：一打开就把它撤掉；面板开着的时候才存好的，也不再弹。待核对、原声没归档这些要人处理的提示不走这里，照旧留着。
let savedNotices = null;
function recordPanelOpen() {
  return typeof document !== 'undefined' && Boolean(document.querySelector?.('#rl-sheet-layer .rl-entry'));
}
export function voiceSavedSignal() {
  const notices = savedNotices ??= new AbortController();
  if (recordPanelOpen()) dismissVoiceSaved();
  return notices.signal;
}
export function dismissVoiceSaved() {
  savedNotices?.abort(); savedNotices = null;
}
// 「没拿到麦克风权限」是报错，会停 8 秒。人转去打字时它正好横在编辑框的两排标签上：一打开编辑框就撤掉。
// 只管这一条；没存成、待核对、原声没归档那些照旧留着。
let micNotice = null;
export function micDeniedSignal() {
  return (micNotice ??= new AbortController()).signal;
}
export function dismissMicDenied() {
  micNotice?.abort(); micNotice = null;
}
let loading = null;
export function recordingLibraryHooks() {
  return hooks;
}
export function registerRecordingLibrary(next) {
  Object.assign(hooks, next);
}
export function installRecordingLibrary() {
  if (!loading) loading = import('./recording-library.mjs').then(mod => mod.install()).catch(() => {});
  return loading;
}
