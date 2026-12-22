import { startPhonePreview } from './phone-preview.mjs';
import { runtime, state } from './core/state.mjs';
import { nativePcmStream } from './core/native-record-pcm.mjs';
import { nativeRecordStorage } from './core/native-record-storage.mjs';
import { dailyNotesToday, setDailyNotesRouteDate } from './core/daily-notes-state.mjs';
import { navigate } from './controller.mjs';
import { collapseBlankNoteEditor, notesIdentityNow, openNoteComposer, prepareVoiceNote, saveRecordedNote,
  saveVoiceNote } from './daily-notes-controller.mjs';
import { dismissMicDenied, micDeniedSignal, recordingLibraryHooks, registerLoginKeepVoice, registerVoicePanel, voiceOwner,
  verifiedVoiceHeaders, voiceCanSend, voiceSavedSignal } from './recording-hooks.mjs';
import { apiNetwork, siteLoginLost } from './core/api.mjs';
import { recordBarSlot } from './record-bar.mjs';
import { setVoiceDock } from './voice-dock.mjs';
import { haptic } from './core/touch-feedback.mjs';
import { toast } from './ui/toast.mjs';
import { tellSwitch } from './ai-switch-notices.mjs';
import { pickVoiceMimeType } from './core/voice-input.mjs';

// App 说话大按钮 (2026-12-06, Claude). Only inside the Android App (window.HaoduoyuApp); web and desktop never show it.
// Hold to speak: the words appear on screen while speaking (OpenAI live transcription through /speech/realtime).
// Let go: the text is saved as one 生活碎碎念, then the 碎碎念 page opens, where "AI 看了这条" asks whether it should
// also become a 待办 or go into 想法池. Nothing goes anywhere else without a tap. Slide up while holding to cancel.
// If the live connection fails, the same recording is sent to /speech/transcribe once instead (text appears at the end).
// Tap mode (2026-12-07, Claude): a quick tap (shorter than VOICE_TAP_MS) keeps recording with a running clock instead;
// tap the button again to save, or 取消 on the overlay to drop it. Up to VOICE_TAP_MAX_MS; leaving the App saves what was said.
// 2026-12-13：录音库打开后，点一下曾改成弹出选择面板，那条路没有边说边出字。现在点一下仍走这里，原声照样进录音库；
// 日记和长录音从底部导航录好再选。
// 2026-12-14：按钮不再浮在页面上（主人反馈它盖着内容，打字不方便）。它待在碎碎念编辑框那一行、发送的左边；
// 没有打开的编辑框时不显示。按住说话、点一下开录、再点一下保存，都和原来一样。
// 2026-12-14 晚：主人定了新摆法。手机宽度下按钮待在碎碎念页底部那一条的左边（web/record-bar.mjs），写着
// 「按住说话 · 轻点打字」：按住和原来一样，轻点改成打开「写一条」（原来右下角的「＋」）。点一下开录、再点一下保存
// 那条路没有删，改由录音面板的大圆钮来开（voicePanelStart），时间、字幕和结束钮都画在面板里。
// 同日独审后改：底部那一条上按下先不开麦，只记下这根手指（voiceBarDown）。没按满 VOICE_TAP_MS 就抬手是轻点打字，
// 全程不碰麦克风、不动备好的连接，没给麦克风权限、上一段还在存也照样能打字；按满了才开麦，之后松手就是说完。
// 电脑宽度的 App 没有那一条，按钮照旧待在编辑框那一行，点一下照旧开录。
// 2026-12-14（下午）：按钮看不见时也预连，和它浮着时一样（见 VOICE_WARM_BUTTON_HIDDEN）；
// 每次说话留一条不带文字的计时记录，在 App 里点左上角版本号能看到。
// 2026-12-14（夜里）：主人手机走代理，建一条连接要 9–11 秒。备好的连接用掉就马上备下一条、按下时接着用正在备的那条
// （见 VOICE_WARM_KEEP_ENABLED）；计时记录里多了建连各段；保存前要读的那几轮趁说话先读（prepareVoiceNote）。

const VOICE_MAX_MS = 120000, VOICE_MIN_MS = 600, VOICE_CANCEL_DISTANCE = 80, VOICE_FINAL_WAIT_MS = 6000;
// A long take is transcribed again after release. Give that request 90 seconds, then keep the captions.
const VOICE_RETRANSCRIBE_TIMEOUT_MS = 90000;
const VOICE_LIVE_LATE_MS = 300; // live text missing more than this much of the start → use the full local recording
const VOICE_KEEP_MS = 10000;
const VOICE_TAP_MS = 400, VOICE_TAP_MAX_MS = 10 * 60 * 1000, VOICE_BITS = 32000;
// 轻点打字：等浏览器补发的那一下点击再打开编辑框，等不到就自己打开。
const VOICE_TYPE_WAIT_MS = 300, VOICE_FINGER_CLICK_MS = 1000, VOICE_BAR_IDLE = '按住说话 · 轻点打字';
let libraryPress = null, barPress = null;
const nativeStreams = new Map();
const recordings = new Map(), nativeBusy = new Set(), nativeFailures = new Map();
const SHORT_RECORDING_MS = 55000;
// 2026-12-08 (Claude, App 5.2.7): the App's caption microphone starts just after the whole recording. If it began
// more than this much later, the live text may miss the first words, so the whole recording is transcribed instead.
const NATIVE_LIVE_LATE_MS = 500, LIVE_CONNECT_MS = 10000, LIVE_DIAGNOSTICS_KEY = 'haoduoyu:voice-live';
const shortMessage = '说得太短了，请再试一次。';
// 网站侧开关 (2026-12-08, Claude). App 5.2.5–5.2.7 can record with the phone's own recorder, but on the owner's phone that
// left a 「没有听清录音内容。 / 点这里重试」 card coming back on every start. Off: every App version records on this page
// again (getUserMedia, live captions, the whole recording as fallback), as App 5.2.4 and the Edge PWA do. The App's
// native code stays unused; switching it back on takes only a website release, no new APK.
const NATIVE_RECORDING_ENABLED = false;
// 网站侧开关 (2026-12-09). 默认开：回到前台、录音按钮看得见时，提前把实时连接备好。按下才拿麦克风，再接到这条连接上。
// 改成 false 再发一版网站，就完全回到「按下才拿麦克风、取令牌、建连接」。和 #331 关掉 App 自带录音一样，不用发新版 App。
// 计费：这条链路是转写会话 gpt-4o-mini-transcribe，按送进去的音频计费（大约每分钟三分钱的音频），不是 gpt-realtime 那种
// 连着就算待机费的语音会话。临时令牌本身不计转写费，默认大约 10 分钟内有效，过期只影响「还没连上」的那一次。
// 预连只用一条不发声的音轨完成和现在相同的握手，数据通道一开就把音轨摘掉。空闲不打开麦克风，也不送音频，不产生转写费。
// 超过 2 分钟没按就断开。连接自己断了就隔 15 秒最多再补一次，仍失败就等到下一次回到前台或按下。切后台立刻拆掉。
let VOICE_PRECONNECT_ENABLED = true;
const VOICE_WARM_IDLE_MS = 2 * 60 * 1000, VOICE_WARM_RETRY_MS = 15000, VOICE_WARM_NEAR_PX = 160;
// 网站侧开关 (2026-12-14 晚)。主人手机走代理，建一条连接要 9–11 秒；备好的那条用掉以后，要等这一条存完才开始备下一条，
// 接着说第二条就赶上「按下才连」，8 秒多才出字。开着时：
// ① 备好的连接一被用掉（或这一条自己连上了），马上在后台备下一条，不等保存完；
// ② 停在碎碎念页（话筒所在的那一页）、App 在前台时，备好的那条快到 2 分钟就先备好下一条再换掉旧的，中间不断档；
//    最后一次动手过了 10 分钟就不再续（最多再连 6 次左右），之后在页面上动一下手才接着备；
// ③ 按下时连接正备到一半，就接着等它、连好直接用，不再扔掉重连；手指一按到底部那一条就开始备，不等按满 0.4 秒；
// ④ 备连接没成：隔 15 秒、再隔 60 秒各补一次，还不成就停，等回到前台或下一次按下；网站或 OpenAI 说限流、出错时不补。
// 空等的连接仍然不开麦、不送音频，不产生转写费。改成 false 再发一版网站，就回到「用掉以后等存完再备、2 分钟到点就断」。
let VOICE_WARM_KEEP_ENABLED = true;
const VOICE_WARM_RETRY_STEPS = [VOICE_WARM_RETRY_MS, 60000], VOICE_WARM_LEAD_MS = 25000, VOICE_WARM_ROLL_MS = 10 * 60 * 1000;
const VOICE_WARM_CONNECT_MS = 20000; // 后台备连接时等通道打开的上限：没有人在等，手机走代理时 10 秒不够
// The commit sent on release carries this id, so OpenAI's answer to it can be told apart from other errors.
const COMMIT_EVENT_ID = 'haoduoyu_release_commit';
// 网站侧开关 (2026-12-13)。服务器建的转写会话是 gpt-4o-mini-transcribe 加停顿检测：要等说话停下约半秒才开始出字，
// 一口气说 8 秒，就 8 秒多见不到一个字。开着时：麦克风接上连接的那一刻，请 OpenAI 把这次会话换成边说边出字的
// gpt-live-transcribe（它不用停顿检测，结束时由页面提交，和下面松手、再点一下时发的提交是同一个）。
// 换不成就留在原来的会话，照旧停顿后出字，录音和保存都不受影响。预连空等时不换，那时没有音频，也不计费。
// 计费：gpt-live-transcribe 按送进去的音频算，每分钟约 0.017 美元。改成 false 再发一版网站，就回到原来的走法。
let VOICE_LIVE_MODEL_ENABLED = true;
const LIVE_MODEL_EVENT_ID = 'haoduoyu_live_model';
export const LIVE_MODEL_SESSION = { type: 'transcription', audio: { input: {
  transcription: { model: 'gpt-live-transcribe', languages: ['zh-cn'] }, turn_detection: null } } };
// 网站侧开关 (2026-12-14)。话筒搬进编辑框那一行以后，它只在点开「＋」之后才看得见，预连从那一刻才开始，
// 手机上要两秒左右才连好。主人点完「＋」马上按话筒，几乎每次都是按下才现连：出字晚，开头几个字字幕没听到，
// 存之前还要把整段录音重新转一遍。开着时：话筒看不见也预连，和它还浮在每一页上时（网站 97 及以前）一样——
// App 回到前台就备好，2 分钟没用断开；之后点开编辑框、或在碎碎念页上动一下手，再备一次。
// 空闲仍不开麦、不送音频。改成 false 再发一版网站，就回到「话筒看得见才预连」。
let VOICE_WARM_BUTTON_HIDDEN = false;
// 每次说话留一条不带文字的记录（最近 5 条，只在这台手机上）：走的哪条路、用的哪个模型、各段花了几秒。
// 在 App 里点一下左上角的版本号就能看到，方便截图。
const VOICE_TAKES_KEY = 'haoduoyu:voice-takes', VOICE_TAKES_MAX = 5;
const recovering = new Set(); // recordings the App handed back on its own, retried without the progress line
let voiceSession = null, voiceMounted = false;
let voiceWarm = null, voiceWarming = false, voiceWarmGen = 0, voiceWarmTries = 0;
let voiceWarmHold = false, voiceWarmPaused = false, voiceWarmAgain = false, voiceWarmDeadline = 0, voiceWarmFlight = null;
let voiceTouchedAt = 0;
let voiceButtonOnScreen = true;
let voiceButtonEl = null, voiceRow = null, voicePanel = null, voiceTypePending = false, voiceTypeTimer = 0, voiceUpAt = 0;

export function appVoiceAvailable() {
  return typeof window !== 'undefined' && (typeof window.HaoduoyuApp?.version === 'string' ||
    Boolean(window.MediaRecorder && window.navigator?.mediaDevices?.getUserMedia));
}

/** App 5.2.5 and later: it can record by itself and hands back recordings it still holds, until the page confirms them. */
function nativeBridge() {
  return window.HaoduoyuApp?.nativeRecord === true || window.HaoduoyuApp?.nativeRecordStream === true;
}

function hasNativeRecording() {
  return (NATIVE_RECORDING_ENABLED || Array.isArray(window.__haoduoyuTextPending)) && nativeBridge();
}

function voicePreconnectOn() {
  return !state.lectureActive && VOICE_PRECONNECT_ENABLED && !hasNativeRecording() && appVoiceAvailable();
}

export function voiceAuthHeaders() {
  const isPublic = Boolean(state.me?.publicBusiness), csrf = state.me?.csrfToken;
  if (isPublic) return { 'X-Public-Business': '1' };
  return csrf ? { 'X-CSRF-Token': csrf } : null;
}

function voiceEl(tag, className, text = '') {
  const node = document.createElement(tag); node.className = className; if (text) node.textContent = text; return node;
}

function voiceOverlay() {
  let box = document.getElementById('app-voice-overlay');
  if (box) return box;
  box = voiceEl('div', 'app-voice-overlay'); box.id = 'app-voice-overlay'; box.hidden = true;
  box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite');
  const cancel = voiceEl('button', 'btn text app-voice-cancel', '取消');
  cancel.type = 'button'; cancel.hidden = true;
  cancel.addEventListener('click', () => { if (voiceSession?.tap) void voiceFinish(true); });
  box.append(voiceEl('p', 'app-voice-clock'), voiceEl('p', 'app-voice-state'), voiceEl('p', 'app-voice-text'),
    voiceEl('p', 'app-voice-hint', '松手保存 · 上滑取消'), cancel);
  document.body.append(box);
  return box;
}

/** 按钮该待在哪：编辑框那一行；没有那一行就收起来。录着的时候不搬动它（按住时搬走会收不到松手）。
 *  只有点按录音还在录、那一行却看不见了（收起了编辑框、换了页面），才临时浮出来，好让人点一下保存。 */
function voiceHome() {
  const button = voiceButtonEl;
  if (!button?.classList) return;
  if (voiceSession && !voiceSession.done) {
    const gone = button.isConnected === false || button.getClientRects?.().length === 0;
    const float = gone && voiceSession.tap && !voiceSession.saving && !voiceSession.panel; // 面板里录的，结束钮在面板上
    if (float) { document.body.append(button); button.classList.add('is-floating'); }
    return;
  }
  button.classList.remove('is-floating');
  // 手机宽度：家在碎碎念页底部那一条的左边。电脑宽度没有那一条，还是编辑框那一行。
  const row = recordBarSlot() || (voiceRow?.isConnected ? voiceRow : null);
  if (row && button.parentNode !== row) row.insertBefore(button, row.querySelector('.note-entry-send'));
  else if (!row && button.parentNode !== document.body) document.body.append(button);
}
function voiceDock(row) {
  voiceRow = row || null;
  voiceHome();
}
/** 字幕卡片放在按钮上方或下方里更宽的一边，高度收到碰不着按钮。按钮浮着时用原来的位置。 */
function voicePlaceOverlay(box, button) {
  if (!box.style) return;
  // 按钮在底部那一条上：卡片固定贴在那一条上面，位置由样式定。
  const inBar = voiceInBar();
  box.classList.toggle('is-bar', inBar);
  if (inBar) { box.classList.remove('is-docked', 'is-top'); box.style.maxHeight = ''; return; }
  const rect = button?.classList?.contains('is-floating') ? null : button?.getBoundingClientRect?.();
  box.classList.toggle('is-docked', Boolean(rect?.height));
  box.classList.remove('is-top');
  if (!rect?.height) { box.style.maxHeight = ''; return; }
  const below = box.getBoundingClientRect().bottom - rect.bottom;
  box.classList.add('is-top');
  const above = rect.top - box.getBoundingClientRect().top;
  box.classList.toggle('is-top', above >= below);
  box.style.maxHeight = Math.max(88, Math.round(Math.max(above, below) - 12)) + 'px';
}

function voicePaint() {
  if (nativeBridge()) paintNativeUploads();
  voiceHome();
  const box = voiceOverlay(), button = document.getElementById('app-voice-button');
  if (!voiceSession || voiceSession.identity !== notesIdentityNow()) {
    box.hidden = true; button?.classList.remove('is-recording', 'is-cancel', 'is-tap', 'is-ready');
    button?.setAttribute('aria-label', voiceIdleLabel());
    voicePaintLabel(button, null);
    const panel = voicePanel; voicePanel = null;
    panel?.over();
    return;
  }
  if (voiceSession.panel) { box.hidden = true; voicePanelPaint(voiceSession); return; }
  box.hidden = false;
  // 2026-12-07: speech is kept from the moment the microphone records, so 「请说话」 shows only then (with a buzz).
  const ready = !!voiceSession.recordingAt;
  box.classList.toggle('is-ready', ready);
  button?.classList.toggle('is-ready', ready);
  // A real boolean: classList.toggle(name, undefined) flips the class on every repaint (the button flickered red while held).
  const tap = Boolean(voiceSession.tap && !voiceSession.saving), clock = box.querySelector('.app-voice-clock');
  clock.hidden = !tap;
  clock.textContent = tap ? '● ' + voiceRecorded(voiceSession) : '';
  // 2026-12-08 (Claude): one hint sentence only; the line below it holds nothing but the words heard so far.
  const hint = box.querySelector('.app-voice-state');
  hint.textContent = voiceHint(voiceSession, ready, tap);
  // 准备麦克风、正在保存：字马上出来，前面三条小鱼等过 0.3 秒才出来；一直等着时重画不会让它重新淡入。
  const hintWait = !voiceSession.cancelling && (Boolean(voiceSession.saving) || !ready);
  hint.classList?.toggle?.('hdy-wait', hintWait); hint.classList?.toggle?.('is-text', hintWait);
  // 2026-12-09 (Claude): the box is at most 45vh tall and scrolls; on a long recording the newest words slipped below
  // its edge after about 50 seconds. Whenever the words change, show the end. Repaints without new words (the tap
  // clock, every second) leave the position alone, so someone who scrolled up to reread is not pulled back down.
  const textLine = box.querySelector('.app-voice-text'), words = voiceSession.text() || voiceSession.preview || '';
  const newWords = textLine.textContent !== words;
  if (voiceSession.text()) stopPhonePreview(voiceSession);
  textLine.textContent = words;
  box.querySelector('.app-voice-hint').hidden = true;
  box.querySelector('.app-voice-cancel').hidden = !tap;
  box.classList.toggle('is-tap', tap);
  box.classList.toggle('is-cancel', voiceSession.cancelling);
  voicePlaceOverlay(box, button);
  if (newWords) box.scrollTop = box.scrollHeight;
  button?.classList.toggle('is-recording', !voiceSession.saving);
  button?.classList.toggle('is-cancel', voiceSession.cancelling);
  button?.classList.toggle('is-tap', tap);
  button?.setAttribute('aria-label', tap ? '点一下保存录音' : voiceIdleLabel());
  voicePaintLabel(button, voiceSession);
}

function voiceInBar() {
  return Boolean(voiceButtonEl?.parentNode?.classList?.contains?.('record-bar-say'));
}
function voiceIdleLabel() {
  return '按住说话，轻点打字';
}
/** 底部那一条上按钮里的那行字。编辑框那一行里的话筒不显示字。 */
function voicePaintLabel(button, s) {
  const label = button?.querySelector?.('.app-voice-label');
  if (label) label.textContent = !s ? VOICE_BAR_IDLE : s.cancelling ? '松手取消' : s.saving ? '正在保存…' : '松手保存 · 上滑取消';
}
/** 面板里录的这一条：时间、提示和听到的字交给面板画。 */
function voicePanelPaint(s) {
  const ready = !!s.recordingAt, saving = Boolean(s.saving);
  if (s.text()) stopPhonePreview(s);
  s.panel.paint({ ready, saving, hint: voiceHint(s, ready, !saving), clock: voiceRecorded(s),
    words: s.text() || s.preview || '' });
}
/** 录音面板的大圆钮：开一条点按录音，就是原来「点一下话筒」那条路（边说边出字，最长 10 分钟）。
 *  panel.paint 画时间和字幕；存好后 panel.saved 拿到这条碎碎念的编号；这一条结束（存好、取消、没录成）时 panel.over。 */
export function voicePanelStart(panel) {
  if (voiceSession || !appVoiceAvailable() || hasNativeRecording()) return false;
  void voiceStart({ clientY: 0, pointerId: -1 });
  const s = voiceSession;
  if (!s) return false; // 没登录、这台手机不能录：voiceStart 已经提示过
  s.panel = panel; voicePanel = panel;
  voiceEnterTap(s);
  return true;
}
export function voicePanelStop(cancel = false) {
  if (voiceSession?.panel && !voiceSession.done) void voiceFinish(Boolean(cancel));
}
/** 底部那一条上按下：先不开麦，只记下这根手指和按下的位置。按满 VOICE_TAP_MS 还按着才开麦（voiceStart）。 */
function voiceBarDown(event) {
  voiceBarDrop();
  const press = { pointerId: event.pointerId, clientY: event.clientY, pressedAt: Date.now() };
  barPress = press;
  // 手指一按上来就开始备连接（不碰麦克风）：按满开麦时它已经连了一截，接着用。轻点打字的话，只是多备了一条。
  if (VOICE_WARM_KEEP_ENABLED && voicePreconnectOn()) { voiceAllowWarm(); voiceScheduleWarm(); }
  press.timer = setTimeout(() => {
    if (barPress !== press) return;
    barPress = null;
    void voiceStart(press);
  }, VOICE_TAP_MS);
}
/** 这次按压不算数了（抬手、上滑、系统收走、切到后台）：到点也不再开麦。 */
function voiceBarDrop() {
  clearTimeout(barPress?.timer);
  barPress = null;
}
/** 底部那一条上的轻点：打开「写一条」。麦克风从头到尾没开过。 */
function voiceTapToType() {
  // 不在这里直接打开：这一条一收起，浏览器补发的那一下点击会落到底下新露出来的东西上（事项 78 那类误触）。
  voiceTypePending = true;
  clearTimeout(voiceTypeTimer);
  voiceTypeTimer = setTimeout(voiceOpenComposer, VOICE_TYPE_WAIT_MS);
}
function voiceOpenComposer() {
  if (!voiceTypePending) return;
  voiceTypePending = false;
  clearTimeout(voiceTypeTimer);
  voiceTypeNow();
}
function voiceTypeNow() {
  // 上一段还在存：它存完时别把这个刚打开、还空着的编辑框收起来。
  if (voiceSession) voiceSession.typing = true;
  dismissMicDenied(); // 刚才按住被拒的那条权限报错，别横在编辑框的标签上
  void openNoteComposer();
}
/** 按钮上的点击。手指轻点：接上面那一步。键盘、读屏直接触发（没有按下和抬起）：也当作「写一条」。
 *  手指长按后浏览器补发的那一下点击 detail 也是 0，它紧跟在抬手后面，不能当成键盘触发，否则按住说完又弹出编辑框。 */
function voiceOnClick(event) {
  if (voiceTypePending) voiceOpenComposer();
  else if (!event.detail && Date.now() - voiceUpAt > VOICE_FINGER_CLICK_MS) voiceTypeNow();
}

/** The single hint line. A failed live connection names its reason code so a screenshot is enough to diagnose it. */
export function voiceHint(s, ready, tap) {
  if (s.cancelling) return '松手取消';
  if (s.saving) return '正在保存…';
  if (!ready) return '准备麦克风…';
  if (s.failedLive && s.nativeId && s.liveReason) return `字幕没连上（${s.liveReason}），${tap ? '再点一下保存' : '松手保存'}并转成文字`;
  if (s.failedLive) return '正在录音，录完出字';
  if (s.nativeId && !s.streamRequested) return `正在录音，${tap ? '再点一下保存' : '松手保存'}并转成文字`;
  // 按住说话时原有那一句改成「可以说了」。点一下继续录时仍要告诉人怎么结束。关掉开关就回到原来的「请说话 / 正在听」。
  if (VOICE_PRECONNECT_ENABLED && !s.nativeId) return tap ? '可以说了，再点一下保存' : '可以说了';
  return (s.live ? '正在听，' : '请说话，') + (tap ? '再点一下保存' : '松手保存 · 上滑取消');
}

/** The last live-caption attempt, for chrome://inspect: reason code, step and timings only, never words. */
function noteLive(s, outcome) {
  const info = { at: new Date().toISOString(), outcome, reason: s.liveReason || null, session: s.liveSession || null,
    connectMs: s.liveConnectMs ?? null, detail: s.liveDetail || null, app: window.HaoduoyuApp?.version || null };
  window.__haoduoyuVoiceLive = info;
  try { localStorage.setItem(LIVE_DIAGNOSTICS_KEY, JSON.stringify(info)); } catch { /* Diagnostics are optional. */ }
}

/** 这次说话走的哪条路、各段花了多久。不含任何文字，只留在这台设备上，最近 5 条。 */
function voiceNoteTake(s, result, saveMs = null) {
  const since = at => at ? at - s.startedAt : null;
  let web = null, takes = [];
  try { web = document.querySelector('meta[name="haoduoyu-web-build"]')?.content || null; } catch { /* 没有网站号也照记 */ }
  const take = { at: new Date(s.startedAt).toISOString(), web, app: window.HaoduoyuApp?.version || null,
    path: s.warm ? 'warm' : s.joined ? 'joined' : 'cold', model: s.model || 'none', modelCode: s.modelCode || null,
    live: s.failedLive ? 'failed' : s.liveAt ? 'connected' : 'none', reason: s.liveReason || null, connectMs: s.liveConnectMs ?? null,
    phases: s.phases || null, modelMs: s.modelMs ?? null,
    micMs: since(s.recordingAt), liveMs: since(s.liveAt), firstTextMs: since(s.firstTextAt), spokeMs: since(s.stopAt),
    finalsMs: s.finalsMs ?? null, retranscribeMs: s.retranscribeMs ?? null, saveMs, result };
  try { takes = JSON.parse(localStorage.getItem(VOICE_TAKES_KEY)) || []; } catch { /* 记录坏了就重新记 */ }
  takes = [...(Array.isArray(takes) ? takes : []), take].slice(-VOICE_TAKES_MAX);
  window.__haoduoyuVoiceTakes = takes;
  try { localStorage.setItem(VOICE_TAKES_KEY, JSON.stringify(takes)); } catch { /* Diagnostics are optional. */ }
}

/** 建连拆成几段各用了几秒：出请求、网站应答（括号里是网站内部：验身份、查钥匙、向 OpenAI 换凭据、建通话）、
 *  和 OpenAI 打通、加密握手、开数据通道；最后是走的 UDP 还是 TCP、到 OpenAI 往返一次多久。 */
function voicePhaseText(phases) {
  const sec = ms => (ms / 1000).toFixed(1), has = ms => Number.isFinite(ms), parts = [];
  if (has(phases.offerMs)) parts.push('出请求 ' + sec(phases.offerMs));
  if (has(phases.siteMs)) {
    const inner = ['auth', 'keys', 'secret', 'call'].map(key => phases.site?.[key]);
    parts.push('网站应答 ' + sec(phases.siteMs) + (inner.every(has) ? `（验身份 ${sec(inner[0])}＋钥匙 ${sec(inner[1])}＋换凭据 ${
      sec(inner[2])}＋建通话 ${sec(inner[3])}）` : ''));
  }
  if (has(phases.iceMs)) parts.push('打通 ' + sec(phases.iceMs));
  if (has(phases.dtlsMs)) parts.push('加密握手 ' + sec(phases.dtlsMs));
  if (has(phases.channelMs)) parts.push('开通道 ' + sec(phases.channelMs));
  if (phases.proto) parts.push('走 ' + String(phases.proto).toUpperCase());
  if (has(phases.rttMs)) parts.push('往返一次 ' + sec(phases.rttMs));
  return parts.length ? '建连分段（秒）：' + parts.join('、') : '';
}

/** 一条记录写成一行大白话，给人截图看。 */
export function voiceTakeText(take) {
  const sec = ms => (ms / 1000).toFixed(1) + ' 秒', has = ms => Number.isFinite(ms);
  const at = new Date(take.at), clock = String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
  const models = { live: '边说边出字的新模型', refused: `新模型没换成（${take.modelCode || '被拒'}），用的是老模型`,
    asked: '换新模型没等到答复', unsent: '换新模型的请求没发出去', off: '新模型开关关着' };
  const paths = { warm: '连接提前备好了', joined: '按下时连接正备到一半，接着用' };
  const parts = [`网站 ${take.web || '?'}`, clock, paths[take.path] || '按下才连'];
  if (take.live === 'failed') parts.push(`字幕没连上（${take.reason || '原因不明'}）`);
  else if (take.live === 'none') parts.push('字幕还没连上就停了');
  else parts.push(models[take.model] || '老模型');
  if (has(take.connectMs)) parts.push((take.path === 'cold' ? '连接用了 ' : '预连用了 ') + sec(take.connectMs));
  const phaseText = take.phases && typeof take.phases === 'object' ? voicePhaseText(take.phases) : '';
  if (phaseText) parts.push(phaseText);
  if (has(take.modelMs)) parts.push(`换模型来回 ${sec(take.modelMs)}`);
  if (has(take.liveMs)) parts.push(`按下 ${sec(take.liveMs)}字幕接上`);
  parts.push(has(take.firstTextMs) ? `按下 ${sec(take.firstTextMs)}出第一个字` : '说话时没出字');
  if (has(take.spokeMs)) parts.push(`录了 ${sec(take.spokeMs)}`);
  if (has(take.finalsMs)) parts.push(`说完等定稿 ${sec(take.finalsMs)}`);
  if (has(take.retranscribeMs)) parts.push(`整段重转 ${sec(take.retranscribeMs)}`);
  if (has(take.saveMs)) parts.push(`保存 ${sec(take.saveMs)}`);
  const results = { saved: '已存好', queued: '已存本机待同步', cached: '只在本机', draft: '保存未确认', unconfirmed: '保存未确认',
    'no-text': '没转成文字', 'no-speech': '没有听清' };
  parts.push(results[take.result] || '没存');
  return parts.join(' · ');
}

/** 点左上角版本号：摆出完整的版本（窄屏上版本号那一行会被截短）和最近两次说话的记录；再点一下收起。 */
function voiceShowTakes() {
  const host = document.getElementById('toasts');
  if (!host?.querySelectorAll) return;
  const shown = host.querySelectorAll('.voice-takes-note');
  if (shown.length) { shown.forEach(node => node.remove()); return; }
  let takes = [];
  try { takes = JSON.parse(localStorage.getItem(VOICE_TAKES_KEY)) || []; } catch { /* 读不到就当没有 */ }
  const meta = document.querySelector('meta[name="haoduoyu-web-build"]');
  const lines = [`网站第 ${meta?.content || '?'} 版 · ${meta?.dataset?.beijing || '?'} 发布 · App ${window.HaoduoyuApp?.version || '?'}`];
  if (Array.isArray(takes) && takes.length) lines.push(...takes.slice(-2).reverse().map(voiceTakeText));
  else lines.push('还没有语音记录。说一段话，再点这里看各段用了几秒。');
  for (const line of lines) {
    const node = voiceEl('div', 'toast voice-takes-note', line);
    node.setAttribute('role', 'status');
    node.addEventListener('click', () => node.remove());
    host.append(node);
    setTimeout(() => node.remove(), 30000);
  }
}

export const liveFailure = reason => Object.assign(new Error('live ' + reason), { reason });

export function voiceClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(total / 60), sec = total % 60;
  return String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
}

/** 麦克风开了才走表，不从按下那一刻算。 */
function voiceRecorded(s) {
  return voiceClock(s.recordingAt ? (s.stopAt || Date.now()) - s.recordingAt : 0);
}

function voiceStopAll(s) {
  try { if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop(); } catch {}
  voiceStopCapture(s);
}

/** Stop the microphone and the live connection. The local recording's chunks stay put. */
function stopPhonePreview(s) {
  s.preview = '';
  s.stopPreview?.();
  s.stopPreview = null;
}
function voiceStopCapture(s) {
  stopPhonePreview(s);
  s.captureClosed = true;
  try { s.channel?.close(); } catch {}
  try { s.peer?.close(); } catch {}
  try { s.stream?.getTracks().forEach(track => track.stop()); } catch {}
  clearTimeout(s.limit);
  clearInterval(s.tick);
}

/** Begin stopping the local recorder and resolve when its last chunk has arrived. */
function voiceStopRecorder(s) {
  const recorder = s.recorder;
  if (!recorder || recorder.state === 'inactive') return Promise.resolve();
  return new Promise(resolve => {
    recorder.addEventListener('stop', resolve, { once: true });
    try { recorder.stop(); } catch { resolve(); }
  });
}

function voiceCreateSession() {
  const s = {
    identity: notesIdentityNow(), owner: voiceOwner(), // owner：开口时的身份，原声按它存（登录中途没了也不丢、别人也拿不走）
    startedAt: Date.now(), order: [], parts: new Map(), finals: new Map(), committed: new Set(), chunks: [],
    live: false, failedLive: false, cancelling: false, saving: false, done: false, waiters: [],
    text() { return s.order.map(id => s.finals.get(id) ?? s.parts.get(id) ?? '').join('').trim(); },
  };
  return s;
}

/** Ask for word-by-word captions on this take. OpenAI answers with session.updated, or with an error when it refuses. */
function voiceAskLiveModel(s) {
  if (!VOICE_LIVE_MODEL_ENABLED) { s.model = 'off'; return; }
  try {
    s.channel.send(JSON.stringify({ type: 'session.update', event_id: LIVE_MODEL_EVENT_ID, session: LIVE_MODEL_SESSION }));
    s.modelAsked = true;
    s.modelAskedAt = Date.now();
    s.model = 'asked';
  } catch { s.model = 'unsent'; /* 发不出去就留在原来的会话 */ }
}

/** True for OpenAI's refusal of that request. Only some refusals carry our id (an unknown model does not), so the
 *  first error before the answer counts too: nothing else can fail before any audio has been transcribed. */
function voiceLiveModelRefused(s, event) {
  if (event.type === 'session.updated') {
    if (s.modelAsked) { s.model = 'live'; s.modelMs = Date.now() - s.modelAskedAt; }
    s.modelAsked = false;
    return false;
  }
  if (event.type !== 'error' || voiceCommitRefused(event)) return false;
  if (event.error?.event_id !== LIVE_MODEL_EVENT_ID && !s.modelAsked) return false;
  s.modelAsked = false;
  const code = event.error?.code;
  s.model = 'refused';
  s.modelCode = typeof code === 'string' && /^[a-z0-9_.]{1,64}$/.test(code) ? code : null;
  return true;
}

/** OpenAI refused the commit sent on release, normally because a pause had just committed everything already. */
function voiceCommitRefused(event) {
  return event.type === 'error' && (event.error?.code === 'input_audio_buffer_commit_empty'
    || event.error?.event_id === COMMIT_EVENT_ID);
}

/** The release is fully transcribed: OpenAI answered its commit and every committed item has its final text. */
export function voiceSettled(s) {
  return Boolean(s.commitAnswered) && [...s.committed].every(id => s.finals.has(id));
}

// 2026-12-08 (Claude): gpt-4o-mini-transcribe with server_vad (#330) commits each pause by itself, so one recording
// becomes several items. Each keeps its own text under its item id and they join in speaking order, so a later
// sentence never replaces an earlier one. After release, the page waits for the answer to its own commit (a new item,
// or input_audio_buffer_commit_empty when a pause had just committed everything), then for every committed item.
// Items only announced by speech_started are not waited for: a commit during speech may give the audio a new id.
function voiceOnEvent(s, raw) {
  if (s.captureClosed) return;
  let event; try { event = JSON.parse(raw); } catch { return; }
  // 没换成边说边出字的模型：不算字幕失败，留在原来的会话。
  if (voiceLiveModelRefused(s, event)) return;
  const refused = voiceCommitRefused(event);
  if (!s.streamRequested && !refused && ['error','conversation.item.input_audio_transcription.failed'].includes(event.type)) {
    s.failedLive=true;s.live=false;s.liveReason='E1';voicePaint();return;
  }
  if (s.streamRequested && !refused && ['error', 'conversation.item.input_audio_transcription.failed'].includes(event.type)) {
    const code = event.error?.code;
    if (typeof code === 'string' && /^[a-z0-9_.]{1,64}$/.test(code)) s.liveDetail = { ...s.liveDetail, peerError: code };
    closeNativeStream(s, event.type === 'error' ? 'E1' : 'E2'); return;
  }
  const id = event.item_id, type = event.type || '';
  if (id && !s.order.includes(id) && /input_audio/.test(type)) s.order.push(id);
  // After the release commit, input_audio_buffer.committed answers it (or, should that event be missed, the first
  // transcript event of an item not seen before).
  if (s.commitSent && (type === 'input_audio_buffer.committed'
    || id && !s.committed.has(id) && /^conversation\.item\.input_audio_transcription\./.test(type))) s.commitAnswered = true;
  if (type === 'input_audio_buffer.committed' && id) {
    s.committed.add(id);
  } else if (type === 'conversation.item.input_audio_transcription.delta' && id) {
    s.committed.add(id);
    s.parts.set(id, (s.parts.get(id) || '') + (event.delta || ''));
  } else if (type === 'conversation.item.input_audio_transcription.completed' && id) {
    s.committed.add(id);
    s.finals.set(id, event.transcript || '');
  } else if (type === 'conversation.item.input_audio_transcription.failed' && id) {
    s.committed.add(id);
    s.finals.set(id, s.parts.get(id) || '');
  } else if (refused && s.commitSent) {
    // Not a failure: the words already heard stay, and nothing more is coming for this commit.
    s.commitAnswered = true;
  } else return;
  // Words already shown stay with the recording, in case the whole-recording transcription hears nothing.
  const row = s.nativeId && recordings.get(s.nativeId);
  if (row && !row.saved) row.draft = s.text();
  if (!s.firstTextAt && s.text()) s.firstTextAt = Date.now();
  if (voiceSession === s) voicePaint();
  if (s.finalNative && voiceSettled(s)) s.finalNative(s.text());
  s.waiters.splice(0).forEach(resolve => resolve());
}

// Reason codes (2026-12-08, Claude): H = this site answered an error without detail, S/C = the site could not reach OpenAI
// (key step / call step, with OpenAI's status), N = no answer from the site, R = unusable answer, D = data channel,
// P = peer connection, E = OpenAI error event, A = Web Audio on the phone, M = the App's caption microphone, T = timeout.
function voiceListeningBuzz() {
  const hosts = [window.HaoduoyuApp, window.HaoduoyuNative, window.Android];
  for (const host of hosts) {
    const bridge = host?.vibrate || host?.haptic;
    if (typeof bridge !== 'function') continue;
    try { bridge.call(host); return; } catch { /* this bridge failed; try the next, then the page */ }
  }
  haptic();
}

// A track that never plays, only so the offer stays the same shape as a real microphone offer.
// The context is left suspended and is closed as soon as the data channel is open.
function voiceSilentStream() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (typeof Ctx !== 'function') return null;
  let ctx, stream, track;
  try { ctx = new Ctx(); stream = ctx.createMediaStreamDestination().stream; track = stream.getAudioTracks()[0]; }
  catch { try { ctx?.close(); } catch { /* already closed */ } return null; }
  // 现在说话时也会备下一条：刚按过按钮，浏览器可能让它一建好就运行。明确叫它停着，录音时不多开一路声音输出。
  try { ctx.suspend?.()?.catch?.(() => {}); } catch { /* 停不停都不影响握手 */ }
  if (!track) { try { ctx.close(); } catch { /* already closed */ } return null; }
  try { track.enabled = false; } catch { /* muting is optional; the track is removed as soon as the channel opens */ }
  return { stream, close() { try { track.stop(); } catch {} try { ctx.close(); } catch {} } };
}

/** 可以备着连接：话筒已经装好，并且看得见；开关开着时看不见也算（它平时收在页面里，点开编辑框才露出来）。 */
function voiceButtonVisible() {
  try {
    const button = document.getElementById('app-voice-button');
    return Boolean(button) && (VOICE_WARM_BUTTON_HIDDEN ||
      state.page === 'notes' && voiceButtonOnScreen !== false && button.getClientRects?.().length !== 0);
  }
  catch { return false; }
}

/** 话筒刚露出来（点开了编辑框）：算一次明确要用，重新给 2 分钟。已有的连接顺延，没有就现在连。 */
function voiceRenewWarm() {
  voiceWarmHold = false;
  if (!voiceButtonVisible()) return;
  voiceWarmDeadline = 0;
  const w = voiceWarm;
  if (!w) { voiceScheduleWarm(); return; }
  voiceWarmDeadline = Date.now() + VOICE_WARM_IDLE_MS;
  w.readyAt = Date.now();
  voiceArmWarmTimers(w, VOICE_WARM_IDLE_MS);
}

/** 备好的这条还能放多久。快到点时（提前 25 秒）先看要不要备下一条；到点就断开。 */
function voiceArmWarmTimers(w, left) {
  clearTimeout(w.idleTimer); clearTimeout(w.rollTimer);
  w.idleTimer = setTimeout(() => {
    if (voiceWarm !== w) return;
    const roll = voiceKeepRolling();
    voiceDropWarm('idle');
    // 提前备的那一条没赶上（或没连成），人还在：断开旧的以后照常再备一条，不成就按有限次补。
    if (roll) { voiceWarmHold = false; voiceWarmDeadline = 0; voiceScheduleWarm(); }
  }, left);
  if (!VOICE_WARM_KEEP_ENABLED) return;
  w.rollTimer = setTimeout(() => { if (voiceWarm === w && voiceKeepRolling() && !voiceWarming) void voiceWarmUp(true); },
    Math.max(0, left - VOICE_WARM_LEAD_MS));
}

/** 还要不要接着备：App 在前台、停在碎碎念页（话筒所在的那一页），最后一次动手还不到 10 分钟，也没被叫停。 */
function voiceKeepRolling() {
  if (!VOICE_WARM_KEEP_ENABLED || !voicePreconnectOn() || voiceWarmPaused || !voiceAuthHeaders()) return false;
  if (typeof document !== 'undefined' && document.hidden) return false;
  return state.page === 'notes' && voiceButtonVisible() && Date.now() - voiceTouchedAt < VOICE_WARM_ROLL_MS;
}

function voiceCloseFlight(flight) {
  if (!flight) return;
  try { flight.abort?.abort(); } catch { /* already aborted */ }
  try { flight.holder?.channel?.close(); } catch { /* already closed */ }
  try { flight.holder?.peer?.close(); } catch { /* already closed */ }
  try { flight.silent?.close(); } catch { /* already closed */ }
}

function voiceCloseWarm(w) {
  if (!w) return;
  clearTimeout(w.idleTimer); clearTimeout(w.rollTimer);
  try { w.holder?.liveAbort?.abort(); } catch { /* already aborted */ }
  try { w.channel?.close(); } catch { /* already closed */ }
  try { w.peer?.close(); } catch { /* already closed */ }
  try { w.closeSilent?.(); } catch { /* already closed */ }
}

function voiceDropWarm(reason) {
  const w = voiceWarm;
  if (!w) return;
  voiceWarm = null;
  voiceCloseWarm(w);
  if (reason === 'idle') voiceWarmHold = true;
}

function voiceCancelWarm() {
  voiceWarmGen += 1;
  voiceWarmAgain = false;
  const w = voiceWarm;
  const flight = voiceWarmFlight;
  voiceWarm = null;
  voiceWarmFlight = null;
  voiceCloseWarm(w);
  voiceCloseFlight(flight);
}

function voiceTakeWarm() {
  const w = voiceWarm;
  voiceWarm = null;
  clearTimeout(w?.idleTimer); clearTimeout(w?.rollTimer);
  return w;
}

function voiceWarmReady() {
  const w = voiceWarm;
  if (!w?.holder?.ready || w.holder.failedLive || w.channel?.readyState !== 'open') return false;
  const connection = w.peer?.connectionState;
  if (connection && ['failed', 'disconnected', 'closed'].includes(connection)) return false;
  if (Date.now() - w.readyAt >= VOICE_WARM_IDLE_MS) return false;
  return true;
}

function voiceAllowWarm() {
  voiceTouchedAt = Date.now();
  voiceWarmHold = false;
  voiceWarmPaused = false;
  voiceWarmTries = 0;
  voiceWarmDeadline = 0;
}

function voiceScheduleWarm() {
  if (!voicePreconnectOn() || voiceWarmHold || voiceWarmPaused || globalThis.navigator?.onLine === false) return;
  // 正在说的这一条自己还在连（按下才连的那条路）时先不备：两条一起连会互相拖慢。它连上或没连上以后再备下一条。
  if (voiceSession && (!VOICE_WARM_KEEP_ENABLED || voiceSession.connecting || voiceSession.nativeId)) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  if (!voiceButtonVisible() || !voiceAuthHeaders()) return;
  if (voiceWarmDeadline && Date.now() >= voiceWarmDeadline) { voiceWarmHold = true; return; }
  if (voiceWarm || voiceWarming) { if (voiceWarming) voiceWarmAgain = true; return; }
  voiceWarmAgain = false;
  void voiceWarmUp();
}

// A dead idle connection waits 15 seconds and tries again, then 60 seconds and once more (one try with the switch off).
// After that, only a foreground return or a press starts another.
function voicePlanWarmRetry() {
  const steps = VOICE_WARM_KEEP_ENABLED ? VOICE_WARM_RETRY_STEPS : [VOICE_WARM_RETRY_MS];
  if (voiceWarmTries >= steps.length || voiceWarmPaused) { voiceWarmPaused = true; return; }
  const wait = steps[voiceWarmTries];
  voiceWarmTries += 1;
  setTimeout(() => {
    if (voiceWarmPaused || voiceWarmHold || document.hidden || !voiceButtonVisible()) return;
    voiceScheduleWarm();
  }, wait);
}

function voiceRateLimited(error) {
  return /^[SCH](429|402|5\d\d)$/.test(String(error?.reason || ''));
}

function voiceArmWarmIdle(w) {
  if (!voiceWarmDeadline) voiceWarmDeadline = Date.now() + VOICE_WARM_IDLE_MS;
  w.readyAt = voiceWarmDeadline - VOICE_WARM_IDLE_MS;
  const left = voiceWarmDeadline - Date.now();
  if (left <= 0) { voiceDropWarm('idle'); return; }
  voiceArmWarmTimers(w, left);
  const lose = () => { if (voiceWarm !== w) return; voiceDropWarm('dead'); voicePlanWarmRetry(); };
  w.peer.addEventListener('connectionstatechange', () => {
    if (['failed', 'disconnected', 'closed'].includes(w.peer.connectionState)) lose();
  });
  w.channel.addEventListener('close', lose);
}

function voiceNoteWarmEvent(s, raw) {
  let event;
  try { event = JSON.parse(raw); } catch { return; }
  if (!['error', 'conversation.item.input_audio_transcription.failed'].includes(event.type)) return;
  s.failedLive = true;
  if (voiceWarm?.holder !== s) return;
  voiceDropWarm('dead');
  voicePlanWarmRetry();
}

async function voiceDetachSender(peer, track) {
  const senders = typeof peer.getSenders === 'function' ? peer.getSenders() : [];
  const sender = senders.find(item => item.track === track);
  if (!sender || typeof sender.replaceTrack !== 'function') throw liveFailure('P1');
  await sender.replaceTrack(null);
  try { track.stop(); } catch {}
}

/** 备一条连接。replace：已经有一条备好的也照样备，新的连好了才换下旧的（快到 2 分钟时用）。 */
function voiceWarmUp(replace = false) {
  if (voiceWarm && !replace || voiceWarming || !voicePreconnectOn()) return;
  voiceWarming = true;
  const flight = { abort: new AbortController(), holder: null, silent: null };
  voiceWarmFlight = flight;
  flight.promise = voiceWarmRun(flight, replace);
  return flight.promise;
}

async function voiceWarmRun(flight, replace) {
  const gen = ++voiceWarmGen;
  const alive = () => gen === voiceWarmGen && voicePreconnectOn() && !document.hidden
    && (VOICE_WARM_KEEP_ENABLED || !voiceSession) && voiceButtonVisible();
  try {
    const silent = voiceSilentStream();
    flight.silent = silent;
    if (!silent) throw liveFailure('A1');
    if (!alive()) return;
    const holder = voiceCreateSession();
    flight.holder = holder;
    holder.preconnect = true;
    holder.stream = silent.stream;
    holder.liveAbort = flight.abort;
    const headers = voiceAuthHeaders();
    if (!headers) throw liveFailure('N1');
    await voiceConnectLive(holder, headers);
    try { silent.close(); } catch { /* already closed */ }
    flight.silent = null;
    if (!alive() || !holder.ready || holder.failedLive || holder.channel?.readyState !== 'open') throw liveFailure('P1');
    const old = voiceWarm; // 只有续备时才有：旧的那条一直能用到这一刻
    if (old) voiceWarmDeadline = 0;
    voiceWarm = { peer: holder.peer, channel: holder.channel, holder, closeSilent: null };
    voiceCloseWarm(old);
    if (voiceWarmFlight === flight) voiceWarmFlight = null;
    voiceArmWarmIdle(voiceWarm);
  } catch (error) {
    if (alive() && voiceRateLimited(error)) voiceWarmPaused = true;
    // 续备没成时旧的那条还在：不在这里补，等它到点（voiceArmWarmTimers）再照常备一条。
    else if (alive() && !(replace && voiceWarm)) voicePlanWarmRetry();
  } finally {
    if (voiceWarmFlight === flight) { voiceCloseFlight(flight); voiceWarmFlight = null; }
    voiceWarming = false;
    if (voiceWarmAgain) { voiceWarmAgain = false; voiceScheduleWarm(); }
  }
}

function voiceMicConstraints() {
  return { audio: { echoCancellation: true, noiseSuppression: true } };
}

/** 网站在应答里带回的内部各段毫秒数（验身份、查钥匙、换凭据、建通话）。没带或不是数字就不记。 */
function voiceSiteTiming(res) {
  const out = {};
  for (const part of String(res.headers?.get?.('X-Haoduoyu-Speech-Timing') || '').split(',')) {
    const match = /^\s*(auth|keys|secret|call);dur=(\d{1,6})\s*$/.exec(part);
    if (match) out[match[1]] = Number(match[2]);
  }
  return Object.keys(out).length ? out : null;
}

/** 建连各段的秒表：每过一段记下它用了多久（只有数字）。打通（ICE）和加密握手（DTLS）由连接自己的状态变化来记。 */
function voicePhaseClock(peer) {
  const phases = {};
  let last = Date.now(), answered = false;
  const step = name => {
    if (phases[name] != null) return;
    const now = Date.now();
    phases[name] = now - last; last = now;
  };
  peer.addEventListener?.('iceconnectionstatechange', () => {
    if (answered && ['connected', 'completed'].includes(peer.iceConnectionState)) step('iceMs');
  });
  peer.addEventListener?.('connectionstatechange', () => { if (answered && peer.connectionState === 'connected') step('dtlsMs'); });
  return { phases, step, answer(res) { step('siteMs'); answered = true; phases.site = voiceSiteTiming(res); } };
}

/** 连上以后看一眼：走的是 UDP 还是 TCP，到 OpenAI 往返一次多久。看不到就不记。 */
async function voiceNoteRoute(peer, phases) {
  try {
    const stats = await peer.getStats();
    let pair = null;
    stats.forEach(row => { if (row.type === 'transport' && row.selectedCandidatePairId) pair = stats.get(row.selectedCandidatePairId); });
    const proto = String(stats.get(pair?.localCandidateId)?.protocol || stats.get(pair?.remoteCandidateId)?.protocol || '').toLowerCase();
    if (['udp', 'tcp'].includes(proto)) phases.proto = proto;
    if (Number.isFinite(pair?.currentRoundTripTime)) phases.rttMs = Math.round(pair.currentRoundTripTime * 1000);
  } catch { /* 这只是给人看的记录 */ }
}

async function voiceConnectLive(s, headers) {
  const begun = Date.now();
  const peer = new RTCPeerConnection();
  s.peer = peer;
  const clock = voicePhaseClock(peer);
  s.phases = clock.phases;
  const audioTrack = s.stream.getAudioTracks()[0];
  peer.addTrack(audioTrack, s.stream);
  const channel = peer.createDataChannel('oai-events');
  s.channel = channel;
  channel.addEventListener('message', event => {
    if (s.preconnect && !s.adopted) { voiceNoteWarmEvent(s, event.data); return; }
    voiceOnEvent(s.adopted || s, event.data);
  });
  if (s.streamRequested) {
    channel.addEventListener('close', () => closeNativeStream(s, 'D2'));
    channel.addEventListener('error', () => closeNativeStream(s, 'D2'));
    peer.addEventListener('connectionstatechange', () => {
      if (['failed', 'disconnected', 'closed'].includes(peer.connectionState)) closeNativeStream(s, 'P1');
    });
  }
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  clock.step('offerMs');
  let res;
  try {
    res = await fetch('/api/v1/speech/realtime', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/sdp', ...headers }, body: offer.sdp,
      signal: s.liveAbort?.signal,
    });
  } catch { throw liveFailure(s.liveAbort?.signal?.aborted ? 'T1' : 'N1'); }
  if (s.liveAbort?.signal?.aborted) throw liveFailure('T1');
  clock.answer(res);
  s.liveSession = res.headers?.get?.('X-Haoduoyu-Speech-Session') || '';
  if (!res.ok) {
    const error = (await res.json?.().catch(() => null))?.error;
    s.liveDetail = { status: res.status, stage: error?.stage, upstream: error?.upstream };
    throw liveFailure(/^[A-Z][0-9]{1,3}$/.test(error?.reason || '') ? error.reason : 'H' + res.status);
  }
  try { await peer.setRemoteDescription({ type: 'answer', sdp: await res.text() }); }
  catch { throw liveFailure(s.liveAbort?.signal?.aborted ? 'T1' : 'R1'); }
  if (s.liveAbort?.signal?.aborted) throw liveFailure('T1');
  const patient = s.preconnect && VOICE_WARM_KEEP_ENABLED;
  if (channel.readyState !== 'open') await voiceWaitChannel(channel, s.liveAbort?.signal, patient ? VOICE_WARM_CONNECT_MS : LIVE_CONNECT_MS);
  clock.step('channelMs');
  s.liveConnectMs = Date.now() - begun;
  if (typeof peer.getStats === 'function') void voiceNoteRoute(peer, clock.phases);
  if (s.preconnect) {
    await voiceDetachSender(peer, audioTrack);
    s.ready = true;
    return;
  }
  if (s.streamRequested || s.done || s.failedLive) return;
  voiceAskLiveModel(s);
  s.live = true; s.liveAt = Date.now(); noteLive(s, 'connected'); voicePaint();
}

export function voiceWaitChannel(channel, signal, waitMs = LIVE_CONNECT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error); else resolve();
    };
    const onAbort = () => finish(liveFailure('T1'));
    const timer = setTimeout(() => finish(liveFailure('D1')), waitMs);
    if (signal?.aborted) { finish(liveFailure('T1')); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    channel.addEventListener('open', () => finish(), { once: true });
  });
}

function sendNativeRecord(id, action, stream = false) {
  const detail = { type: 'native-record', action, id };
  // 2026-12-20 三端共用约定：按住说话只要文字（textOnly）。App 那份临时原声等这页确认文字存好（ack）才清；
  // 没存成的留在 App 里，人点「重试」时先发同一个编号的 retry，再照原来的路转字、保存。旧版 App 不认识的字段和动作会忽略。
  if (action === 'start') { detail.maxMs = VOICE_TAP_MAX_MS; detail.textOnly = true; }
  if (stream) detail.stream = true;
  window.dispatchEvent(new CustomEvent('haoduoyu:native-record', { detail }));
}

function closeNativeStream(s, reason = '') {
  if (nativeStreams.get(s.nativeId) !== s) return;
  nativeStreams.delete(s.nativeId);
  clearTimeout(s.streamTimeout);
  clearTimeout(s.contextTimer);
  clearTimeout(s.liveDeadline);
  if (reason && !s.finishing && !s.done) {
    // Shown in the hint while recording goes on; the App stops its caption microphone and keeps the whole recording.
    s.liveReason = reason;
    noteLive(s, 'failed');
    if (s.recordingAt) sendNativeRecord(s.nativeId, 'stream-off');
  }
  s.failedLive = true;
  s.live = false;
  s.finalNative?.('');
  s.liveAbort?.abort();
  s.channel?.close();
  s.peer?.close();
  s.pcm?.close();
  if (voiceSession === s) voicePaint();
}

function syncNativePlayback(s) {
  if (nativeStreams.get(s.nativeId) !== s) return;
  if (!s.pcm.running) {
    if (s.live) { closeNativeStream(s, 'A5'); return; }
    s.contextTimer ??= setTimeout(() => {
      if (!s.pcm.running) closeNativeStream(s, 'A2');
    }, 1000);
    return;
  }
  clearTimeout(s.contextTimer);
  s.contextTimer = null;
  if (s.connected && !s.done && !s.live) {
    s.pcm.play();
    s.live = true;
    noteLive(s, 'connected');
    voicePaint();
  }
}

function prepareNativeStream(s) {
  if (s.pcm || nativeStreams.get(s.nativeId) !== s) return;
  try {
    s.pcm = nativePcmStream(() => syncNativePlayback(s));
    s.pcm.resume();
    syncNativePlayback(s);
  } catch { closeNativeStream(s, 'A1'); }
}

async function startNativeLive(s) {
  prepareNativeStream(s);
  if (!s.pcm || s.failedLive || s.liveAbort) return;
  s.liveAbort = new AbortController();
  s.liveDeadline = setTimeout(() => closeNativeStream(s, 'T1'), LIVE_CONNECT_MS);
  try {
    s.stream = s.pcm.stream;
    await Promise.all([s.pcm.attach().catch(() => { throw liveFailure('A3'); }), voiceConnectLive(s, voiceAuthHeaders())]);
    s.connected = true;
    syncNativePlayback(s);
  } catch (error) { closeNativeStream(s, error?.reason || 'N1'); } finally { clearTimeout(s.liveDeadline); }
}

function liveStartedLate({durationMs, totalSamples}) {
  return Number.isFinite(durationMs) && Number.isFinite(totalSamples) && durationMs - totalSamples / 16 > NATIVE_LIVE_LATE_MS;
}

async function finishNativeLive(s, event) {
  try {
    if (!s.live || event.streamInterrupted === true || liveStartedLate(event) || document.hidden || !await s.pcm.complete(event)) return '';
    // Let the last rendered audio packet reach the peer before committing the turn.
    await new Promise(resolve => setTimeout(resolve, 150));
    if (s.channel.readyState !== 'open' || s.failedLive || document.hidden) return '';
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(''), VOICE_FINAL_WAIT_MS);
      s.finalNative = text => { clearTimeout(timer); resolve(text); };
      s.commitSent = true;
      try { s.channel.send(JSON.stringify({type:'input_audio_buffer.commit', event_id:COMMIT_EVENT_ID})); }
      catch (error) { clearTimeout(timer); reject(error); }
    });
  } catch { return ''; }
  finally { if (s) closeNativeStream(s); }
}

function nativeRelease(s) {
  clearTimeout(s.limit);
  clearInterval(s.tick);
  if (voiceSession === s) voiceSession = null;
  voicePaint();
}

function forgetNative(id) {
  recordings.delete(id);
  void nativeRecordStorage('delete', id).catch(() => {});
}

function cancelNative(s, message) {
  closeNativeStream(s);
  forgetNative(s.nativeId);
  nativeRelease(s);
  sendNativeRecord(s.nativeId, 'cancel');
  toast(message);
}

function transcriptionHint(duration) {
  return Number.isFinite(duration) && duration <= SHORT_RECORDING_MS ? '说完一两秒后出字' : '录音较长，转文字要稍等一会儿';
}

// 关闭只收起提示。持久化副本留到文字保存成功，旧版 dismissed 也不能冒充保存回执。
const hiddenNative = new Set();
function retryNative(row) {
  if (row.owner !== voiceOwner() || nativeBusy.has(row.id) || row.requesting || recordings.get(row.id)?.saved) return;
  if (!row.remote || !window.__haoduoyuTextPending?.includes(row.id)) { void processNative(row.id); return; }
  row.requesting = true;
  sendNativeRecord(row.id, 'retry');
  setTimeout(() => { row.requesting = false; }, 5000);
}

function paintNativeUploads() {
  const owner = voiceOwner();
  // Recordings the App hands back by itself are retried out of sight; only a real problem shows their card.
  const rows = [...recordings.values()].filter(row => row.owner === owner && !hiddenNative.has(row.id) && (row.awaitingAudio || row.blob || row.remote)
    && (!recovering.has(row.id) || nativeFailures.has(row.id)));
  const failed = rows.find(row => nativeFailures.has(row.id));
  let panel = document.getElementById('app-voice-uploads');
  if (!panel && !rows.length) return;
  if (!panel) {
    panel = voiceEl('div', 'app-voice-overlay');
    panel.id = 'app-voice-uploads';
    panel.setAttribute('role', 'status');
    document.body.append(panel);
  }
  const wasShown = !panel.hidden && panel.childElementCount > 0;
  panel.hidden = !!voiceSession || !rows.length;
  if (panel.hidden) { panel.replaceChildren(); return; }
  // 正在存、等出字：这张卡片只有这一句，整张等过 0.3 秒才出来，前面三条小鱼在转；本来就开着（比如点了重试）就不再藏。
  // 同一句话还在就不重画，免得重新淡入。出错的那张照旧马上写清楚。
  const waiting = rows.some(row => row.awaitingAudio) ? '正在保存录音…' : failed ? '' : transcriptionHint(rows.at(-1).duration);
  const shown = panel.childElementCount === 1 ? panel.firstElementChild : null;
  if (waiting && shown?.classList?.contains?.('hdy-wait') && shown.textContent === waiting) return;
  panel.replaceChildren();
  if (waiting && !wasShown) panel.classList?.add?.('is-wait');
  if (waiting) { panel.append(voiceEl('p', 'app-voice-state hdy-wait is-now', waiting)); return; }
  panel.classList?.remove?.('is-wait');
  const message = nativeFailures.get(failed.id);
  if (message) panel.append(voiceEl('p', 'app-voice-state', message));
  const retry = voiceEl('button', 'btn primary app-voice-retry', '点这里重试');
  retry.type = 'button';
  retry.onclick = () => retryNative(failed);
  const close = voiceEl('button', 'btn text app-voice-dismiss', '关闭');
  close.type = 'button';
  close.onclick = () => { hiddenNative.add(failed.id); paintNativeUploads(); };
  panel.append(retry, close);
}

async function persistNative(row,source = row) {
  recordings.set(row.id, row);
  // Android retains its copy until ack even when browser storage is full.
  return nativeRecordStorage('put', row,source).then(() => true, () => false);
}

async function processNative(id, event, liveText, recover = false) {
  if (nativeBusy.has(id)) return;
  nativeBusy.add(id);
  if (recover) recovering.add(id); else recovering.delete(id);
  let row;
  try {
    row = recordings.get(id) || await nativeRecordStorage('get', id).catch(() => null);
    if (!row || row.owner !== voiceOwner()) return;
    delete row.awaitingAudio;
    delete row.requesting;
    if (row.dismissed && !row.remote) return;
    if (row.saved) { sendNativeRecord(id, 'ack'); return; }
    if (!row.blob && typeof event?.base64 === 'string') {
      const decoded = atob(event.base64), bytes = new Uint8Array(decoded.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i);
      row.blob = new Blob([bytes], { type: 'audio/mp4' });
      row.duration = Number.isFinite(event.durationMs) && event.durationMs > 0 ? event.durationMs : 'unknown';
      await persistNative(row);
      if (liveText) {
        row.text = await liveText;
        if (row.text) await persistNative(row);
      }
    }
    if (!row.blob || document.hidden || !voiceCanSend(row.owner)) {
      if (row.remote || row.blob) nativeFailures.set(id, '原声暂存在本机，可以重试。');
      return;
    }
    nativeFailures.delete(id);
    paintNativeUploads();
    if (!row.text) {
      const headers = await verifiedVoiceHeaders(row.owner, apiNetwork);
      const heard = row.blob.size ? await voiceUpload(row.blob, { ...headers, 'X-Audio-Duration-Ms': String(row.duration) }) : '';
      row.text = heard || row.draft || '';
      if (!row.text.trim()) { row.text = ''; throw new Error('没听清，原声暂存在本机，可以重试。'); }
      await persistNative(row);
    }
    if (document.hidden || row.owner !== voiceOwner()) return;
    // 先落盘原始请求，失败时 App 仍持有原声。上次写失败后即使内存已有日期，也要再写一次才允许 PUT。
    row.date ||= dailyNotesToday();
    if (!await persistNative(row)) throw new Error('重试信息没存好，原声仍在本机，请腾出空间后重试。');
    if (document.hidden || row.owner !== voiceOwner()) return;
    await verifiedVoiceHeaders(row.owner, apiNetwork);
    if (!voiceCanSend(row.owner) || !row.text.trim()) return;
    try { await saveRecordedNote(row.id, row.text, row.date); }
    catch (error) {
      if (error?.code === 'NOTES_TODAY_ONLY') { delete row.date; await persistNative(row); }
      throw error;
    }
    await persistNative({ id, owner: row.owner, saved: true },row);
    recovering.delete(id);
    nativeFailures.delete(id);
    if (row.owner !== voiceOwner()) return;
    sendNativeRecord(id, 'ack');
    haptic();
    toast('已存进碎碎念');
    setDailyNotesRouteDate('');
    if (state.page !== 'notes') await navigate('notes');
    return 'saved';
  } catch (error) {
    if (row?.blob && !recordings.get(id)?.saved) {
      nativeFailures.set(id, /[㐀-鿿]/u.test(error.message) ? error.message : '录音还在，可以稍后再试。');
    } else if (row?.remote) nativeFailures.set(id, '录音读取失败，原声暂存在本机。');
    else if (!row?.blob) toast('录音读取失败，请返回 App 再试一次。', true);
  } finally {
    nativeBusy.delete(id);
    paintNativeUploads();
  }
}

async function resumeNative() {
  const owner = voiceOwner();
  if (!owner || document.hidden) return;
  const stored = await nativeRecordStorage('list', owner).catch(() => []);
  if (owner !== voiceOwner()) return;
  for (const row of stored) if (row.blob && !recordings.has(row.id)) recordings.set(row.id, row);
  const pending = new Set(Array.isArray(window.__haoduoyuTextPending) ? window.__haoduoyuTextPending : []);
  const disk = new Map(stored.map(row => [row.id,row]));
  for (const id of pending) {
    if (typeof id !== 'string' || !id || nativeBusy.has(id) || voiceSession?.nativeId === id) continue;
    const old = recordings.get(id) || disk.get(id);
    if (old && (old.owner !== owner || old.awaitingAudio)) continue;
    if (old?.saved) { sendNativeRecord(id,'ack'); continue; }
    recordings.set(id, {...old, id, owner, remote:true,textOnly:true});
    nativeFailures.set(id,'有一段碎碎念还没存好，原声暂存在本机。');
  }
  for (const row of [...recordings.values()]) {
    if (row.owner !== owner || nativeBusy.has(row.id)) continue;
    if (row.remote) {
      if (!pending.has(row.id) && !row.blob && !row.awaitingAudio && row.id !== voiceSession?.nativeId) {
        recordings.delete(row.id); nativeFailures.delete(row.id); }
      continue;
    }
    if (row.blob && !row.textOnly) await processNative(row.id, undefined, undefined, true);
    else if (row.blob) nativeFailures.set(row.id,'原声暂存在本机，可以重试。');
  }
  paintNativeUploads();
}

async function onNativeRecord(event) {
  if (!event?.id) return;
  const s = voiceSession?.nativeId === event.id ? voiceSession : null;
  const active = nativeStreams.get(event.id);
  if (event.event === 'chunk') {
    if (active?.recordingAt && !active.finishing) {
      try { active.pcm.push(event); } catch { closeNativeStream(active, 'A4'); }
    }
    return;
  }
  if (event.event === 'stream-error') {
    if (active) closeNativeStream(active, /^M[0-9]$/.test(event.code || '') ? event.code : 'M9');
    return;
  }
  if (event.event === 'finished') {
    if (active?.finishing) return;
    if (active) { active.finishing = true; clearTimeout(active.streamTimeout); }
    // Anything but the recording this page just ended is the App handing back one it still holds.
    const fresh = Boolean(s || recordings.get(event.id)?.awaitingAudio);
    if (s) { s.done = true; nativeRelease(s); }
    return processNative(event.id, event, active && finishNativeLive(active, event), !fresh);
  }
  if (event.event === 'started' && s && !s.recordingAt) {
    clearTimeout(s.limit);
    s.recordingAt = Date.now();
    s.limit = setTimeout(() => { if (voiceSession === s) voicePaint(); }, SHORT_RECORDING_MS + 1);
    haptic();
    voicePaint();
    if (active) void startNativeLive(active);
    // Captions already failed before Android answered: let it skip the caption microphone.
    else if (s.streamRequested) sendNativeRecord(s.nativeId, 'stream-off');
  } else if (event.event === 'error' || event.event === 'canceled') {
    if (active) closeNativeStream(active);
    if (!s && !recordings.has(event.id)) return;
    if (recordings.get(event.id)?.blob || recordings.get(event.id)?.saved) return;
    if (s) nativeRelease(s);
    forgetNative(event.id);
    paintNativeUploads();
    const messages = { short: shortMessage, permission: '请在手机设置里允许好多鱼使用麦克风，再试一次。', busy: '已经有一段录音了，请稍后再试。' };
    toast(event.event === 'canceled' ? '录音已取消' : messages[event.code] || '录音失败，请再试一次。', event.event === 'error');
  }
}

async function voiceStart(event) {
  if (voiceSession || !appVoiceAvailable()) return;
  if (recordingLibraryHooks().taking()) { toast('请先结束底栏的录音。', true); return; }
  if (state.lectureActive) { recordingLibraryHooks().openSheet(); return; }
  const headers = voiceAuthHeaders();
  if (!state.me || !headers) { toast(runtime.booting ? '正在连接网站，请过几秒再按。' : '请刷新页面后再试。', true); return; }
  const native = hasNativeRecording();
  if (!native && !navigator.mediaDevices?.getUserMedia) { toast('这台手机暂不支持录音。', true); return; }
  const s = voiceCreateSession(); voiceSession = s;
  s.pointerY = event.clientY; s.pointerId = event.pointerId;
  // 底部那一条上是按满了才走到这里：时间从手指按下算起，计时记录里的「按下几秒」才是人等的那么久。
  if (event.pressedAt) s.startedAt = s.pressedAt = event.pressedAt;
  if (native) {
    s.nativeId = crypto.randomUUID();
    window.__haoduoyuNativeRecord = onNativeRecord;
    voicePaint();
    const row = { id: s.nativeId, owner: voiceOwner(), textOnly:true, remote:Array.isArray(window.__haoduoyuTextPending) };
    void persistNative(row);
    s.limit = setTimeout(() => cancelNative(s, '麦克风还没准备好，请再按一次。'), 2000);
    s.streamRequested = window.HaoduoyuApp.nativeRecordStream === true;
    if (s.streamRequested) nativeStreams.set(s.nativeId, s);
    sendNativeRecord(s.nativeId, 'start', s.streamRequested);
    // Unlock Web Audio during the gesture, after Android has received the microphone command, and connect the
    // live captions right away: the App queues its audio until the connection is up.
    if (s.streamRequested) void startNativeLive(s);
    return;
  }
  if (voicePreconnectOn()) voiceAllowWarm();
  else haptic();
  // 预连已经就绪时先别画「准备麦克风…」，浮层第一句就是「可以说了」。
  // 没就绪时不要先 await：按下后第一件异步事仍是拿麦克风，和现在一样，系统的权限弹窗才跟得上这次按压。
  const warmReady = voicePreconnectOn() && voiceWarmReady();
  if (warmReady) {
    try { s.stream = await navigator.mediaDevices.getUserMedia(voiceMicConstraints()); }
    catch { voiceFailMic(s); return; }
    if (s.done || voiceSession !== s) { voiceStopAll(s); return; }
    if (await voiceUseWarm(s)) return;
    if (voiceSession !== s) return;
  } else if (voicePreconnectOn() && !voiceJoinable()) voiceCancelWarm(); // 正备到一半的留着，voiceBeginFresh 接着用
  if (!s.recordingAt) voicePaint();
  await voiceBeginFresh(s, headers);
}

function voiceFailMic(s) {
  try { s.stream?.getTracks?.().forEach(track => track.stop()); } catch { /* already stopped */ }
  clearInterval(s.tick);
  const cancelled = s.done;
  if (voiceSession === s) voiceSession = null;
  voicePaint();
  // 这次按压可能已经取消（上滑，或没认定前就切走了）。取消了就不要再报权限错误。
  if (cancelled) return;
  // 人已经转去打字了，拒绝的结果这时才回来：不弹，别盖住输入区。
  if (!s.typing) toast('没拿到麦克风权限，请在手机设置里允许好多鱼使用麦克风。', true, false, micDeniedSignal());
  voiceScheduleWarm();
}

function voiceClearLive(s) {
  s.peer = null; s.channel = null; s.recorder = null; s.recordingAt = 0;
  s.live = false; s.liveAt = 0; s.failedLive = false; s.liveReason = undefined; s.liveDetail = undefined;
  s.liveSession = ''; s.liveConnectMs = undefined;
}

function voiceLiveStillOpen(s) {
  if (s.failedLive || s.channel?.readyState !== 'open') return false;
  const connection = s.peer?.connectionState;
  return !connection || !['failed', 'disconnected', 'closed'].includes(connection);
}

/** 录着的时候约每 10 秒在本机留一次，同一个编号越存越长。App 被系统收掉，重开后从这里补传。 */
function voiceKeepChunks(s) {
  if (s.done || s.keeping || state.recordingLibrary === false || Date.now() - s.keptAt < VOICE_KEEP_MS || !s.owner) return;
  s.keptAt = Date.now();
  const blob = new Blob(s.chunks, { type: s.recorder?.mimeType || 'audio/webm' });
  s.keeping = Promise.resolve(recordingLibraryHooks().holdVoice({ id: s.heldId, blob, snapshot:true, startedAt: s.recordingAt,
    durationMs: voiceDuration(s, s.keptAt), owner: s.owner })).then(id => { if (id) s.heldId = id; }, () => {}).finally(() => { s.keeping = null; });
}
/** 不要这一条了（取消、太短）：路上留的那几份也拿掉。 */
async function voiceDropKept(s) {
  await s.keeping;
  if (s.heldId) await recordingLibraryHooks().releaseVoice(s.heldId, null);
}
/** 来电话、蓝牙断开：麦克风没声音了就不装作还在录，先把说到这里的存下。 */
function voiceWatchMic(s) {
  const track = s.stream?.getAudioTracks?.()[0];
  const cut = () => {
    if (voiceSession !== s || s.done) return;
    toast('麦克风被打断了，先存下说到这里的。', true);
    void voiceFinish(false);
  };
  track?.addEventListener?.('ended', cut, { once: true });
  // 换蓝牙耳机时会闪断一下，断着不回来才算。
  track?.addEventListener?.('mute', () => setTimeout(() => { if (track.muted) cut(); }, 1500));
}
function voiceArmRecorder(s) {
  try {
    const mimeType = pickVoiceMimeType();
    const options = { audioBitsPerSecond: VOICE_BITS, ...(mimeType ? { mimeType } : {}) };
    s.recorder = new MediaRecorder(s.stream, options);
    s.recorder.addEventListener('dataavailable', event => {
      if (!event.data?.size) return;
      s.chunks.push(event.data);
      voiceKeepChunks(s);
    });
    s.recorder.start(1000);
    s.recordingAt = s.keptAt = Date.now();
    voiceWatchMic(s);
    prepareVoiceNote(true); // 保存前要读的那几轮，趁说话先读着
    if (voicePreconnectOn()) voiceListeningBuzz();
    else haptic();
  } catch { /* a missing recorder still keeps the live captions */ }
  if (!s.recordingAt) s.recordingAt = Date.now();
  if (window.HaoduoyuApp?.localPreview && !s.stopPreview && !s.done) {
    s.stopPreview = startPhonePreview(s.stream, text => {
      if (voiceSession !== s || s.done || s.text()) return;
      s.preview = text;
      voicePaint();
    });
  }
}

async function voiceAttachMic(s) {
  const live = s.stream?.getAudioTracks?.().find(track => track.readyState === 'live');
  if (!live) throw liveFailure('P1');
  if (s.done || voiceSession !== s) return;
  const sender = s.peer?.getSenders?.().find(item => !item.track || item.track.kind === 'audio');
  if (!sender?.replaceTrack) throw liveFailure('P1');
  await sender.replaceTrack(live);
}

/** 把备好的那条连接交给这一次说话：之后它收到的事件都算这一条的，再请它换成边说边出字的模型，接上麦克风。 */
async function voiceAdoptWarm(s, w) {
  s.peer = w.peer;
  s.channel = w.channel;
  s.liveConnectMs = w.holder.liveConnectMs;
  s.liveSession = w.holder.liveSession || '';
  s.phases = w.holder.phases || null;
  w.holder.adopted = s;
  voiceAskLiveModel(s);
  await voiceAttachMic(s);
}

/** 正备到一半的连接可以接着用（开关开着时）。拿麦克风那一小会儿里它刚好备好了，也算。 */
function voiceJoinable() {
  if (!VOICE_WARM_KEEP_ENABLED || !voicePreconnectOn()) return false;
  return voiceWarming && Boolean(voiceWarmFlight?.promise) || voiceWarmReady();
}

/** 按下时连接正备到一半：不扔掉重连，录音照常先开着，等它连好直接接上麦克风。它没连成，再像原来一样为这一条现连。 */
async function voiceJoinWarm(s, headers) {
  if (!voiceWarmReady()) await voiceWarmFlight?.promise;
  if (s.done || voiceSession !== s) return; // 这一条已经说完了：备好的那条留给下一次
  if (!voiceWarmReady()) return voiceConnectLive(s, headers);
  const w = voiceTakeWarm();
  try {
    await voiceAdoptWarm(s, w);
    if (s.done || voiceSession !== s || !voiceLiveStillOpen(s)) throw liveFailure('P1');
    s.live = true; s.liveAt = Date.now(); s.joined = true;
    noteLive(s, 'connected'); voicePaint();
  } catch (error) {
    w.holder.adopted = null;
    try { w.channel?.close(); } catch { /* already closed */ }
    try { w.peer?.close(); } catch { /* already closed */ }
    if (s.peer === w.peer) { s.peer = null; s.channel = null; }
    throw error;
  }
}

async function voiceUseWarm(s) {
  if (!voiceWarmReady()) { voiceCancelWarm(); return false; }
  const w = voiceTakeWarm();
  try {
    await voiceAdoptWarm(s, w);
    if (s.done || voiceSession !== s) { voiceStopAll(s); return true; }
    if (!voiceLiveStillOpen(s)) throw liveFailure('P1');
    voiceArmRecorder(s);
    s.live = true;
    s.liveAt = s.recordingAt;
    s.warm = true;
    noteLive(s, 'connected');
    voiceArmLimit(s);
    if (voiceSession === s) voicePaint();
    if (VOICE_WARM_KEEP_ENABLED) voiceScheduleWarm(); // 这条用掉了：马上在后台备下一条，不等说完、存完
    return true;
  } catch {
    if (w?.holder) w.holder.adopted = null;
    try { w?.channel?.close(); } catch { /* already closed */ }
    try { w?.peer?.close(); } catch { /* already closed */ }
    voiceClearLive(s);
    return false;
  }
}

async function voiceBeginFresh(s, headers) {
  if (!s.stream) {
    try { s.stream = await navigator.mediaDevices.getUserMedia(voiceMicConstraints()); }
    catch { voiceFailMic(s); return; }
  }
  if (s.done || voiceSession !== s) { voiceStopAll(s); return; }
  // A local recording runs alongside, so a failed live connection can still be transcribed once at the end.
  voiceArmRecorder(s);
  voicePaint();
  voiceArmLimit(s);
  s.connecting = true;
  (voiceJoinable() ? voiceJoinWarm(s, headers) : voiceConnectLive(s, headers)).catch(error => {
    if (voiceRateLimited(error)) voiceWarmPaused = true; // 网站或 OpenAI 说限流、出错：这一条之后不接着备
    if (s.done) return;
    s.failedLive = true; s.liveReason = error?.reason || 'N1'; noteLive(s, 'failed');
    if (voiceSession === s) voicePaint();
  }).finally(() => {
    s.connecting = false;
    if (VOICE_WARM_KEEP_ENABLED) voiceScheduleWarm(); // 这一条连上（或没连上）了：接着备下一条，不等说完、存完
  });
}

function voiceWaitForFinals(s) {
  return new Promise(resolve => {
    const deadline = setTimeout(resolve, VOICE_FINAL_WAIT_MS);
    const check = () => {
      if (voiceSettled(s)) { clearTimeout(deadline); resolve(); }
      else s.waiters.push(check);
    };
    check();
  });
}

// 到点自动停时，定时器和停麦都可能晚一点点。时长不能超过服务器收随手记的上限，不然原声建不了档。
const voiceDuration = (s, endedAt) => Math.min(VOICE_TAP_MAX_MS, Math.max(1, endedAt - (s.recordingAt || s.startedAt)));

/** 最后一块音频一到就先在这台设备留一份，再等字幕、转写和碎碎念确认。录音库明确关着时不留。 */
async function voiceHoldAudio(s, endedAt, recorderStopped) {
  await s.keeping;
  if (state.recordingLibrary === false && !s.heldId) return null;
  await recorderStopped;
  // 登录在说话中途没了（身份已经清掉）也照样按开口时的身份存：原声不丢，只有同一个人登录回来才会传。
  if (!s.chunks?.length || !s.owner) return null;
  const held = { id: s.heldId,
    blob: new Blob(s.chunks, { type: s.recorder?.mimeType || 'audio/webm' }),
    startedAt: s.recordingAt || s.startedAt, durationMs: voiceDuration(s, endedAt), owner: s.owner,
  };
  held.id = await recordingLibraryHooks().holdVoice(held);
  if (!held.id && s.heldId) { held.id = s.heldId; held.memoryOnly = true; }
  return held;
}

/** 没拿到文字时怎么处理留下的那份。返回真表示原声还在，稍后补传。 */
async function voiceKeepWithoutText(s, held, failed) {
  if (!held?.id) return false;
  // 没拿到文字时保留这次临时音频，供手动重试。
  const keep = true;
  // 没转成文字（多半是断网）：面板里先选好的标签跟着这份原声一起留着，补传上去、字进了碎碎念再贴，不留给下一条。
  // 没听清的那种不会有字，标签留在面板上，接着再说一遍就行。
  const labels = failed ? s.panel?.labels?.() || [] : [];
  await recordingLibraryHooks().releaseVoice(held.id, keep ? { noSpeech: !failed, ...(labels.length ? { labels } : {}) } : null);
  return keep;
}

async function voiceTranscribeRecording(s, endedAt = Date.now(), timeoutMs = 0) {
  if (s.recorder && s.recorder.state !== 'inactive') await voiceStopRecorder(s);
  if (!s.chunks.length || s.identity !== notesIdentityNow()) return '';
  const blob = new Blob(s.chunks, { type: s.recorder?.mimeType || 'audio/webm' });
  // 2026-12-08: the length lets the server send recordings over 55 seconds to file transcription (Google's limit is one minute).
  // endedAt is the moment the finger went up, so the few seconds spent waiting for the last caption are not counted.
  const headers = await verifiedVoiceHeaders(s.owner, apiNetwork);
  return voiceUpload(blob, { ...headers, 'X-Audio-Duration-Ms': String(voiceDuration(s, endedAt)) }, timeoutMs);
}

/** 整段录音转成文字，顺手记下这一步花了多久。 */
async function voiceRetranscribe(s, endedAt, timeoutMs = 0) {
  const began = Date.now();
  try { return await voiceTranscribeRecording(s, endedAt, timeoutMs); }
  finally { s.retranscribeMs = Date.now() - began; }
}

async function voiceUpload(blob, extraHeaders = {}, timeoutMs = 0) {
  const controller = timeoutMs > 0 ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetch('/api/v1/speech/transcribe', {
      method: 'POST', credentials: 'same-origin', signal: controller?.signal,
      headers: { Accept: 'application/json', 'Content-Type': blob.type, ...extraHeaders, ...(voiceAuthHeaders() || {}) }, body: blob,
    });
  } catch (error) {
    if (controller?.signal.aborted || error?.name === 'AbortError') throw new Error('语音识别超时，请稍后重试。');
    throw new Error('录音没传上去，请检查网络后重试。');
  } finally {
    clearTimeout(timer);
  }
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && payload?.error?.code === 'LOGIN_REQUIRED') siteLoginLost(); // 先停录、存进手机，再回登录页
    const reason = payload?.error?.message;
    throw new Error(typeof reason === 'string' && /[㐀-鿿]/u.test(reason) ? reason : '语音识别失败，请稍后重试。');
  }
  // 2026-12-08: only this site's own answer can say "nothing heard". Any other page answering 200 (a Wi-Fi sign-in page,
  // a gateway) is a failure, so a recording kept for retry is never let go as empty.
  const text = payload?.data?.text ?? payload?.text;
  if (typeof text !== 'string') throw new Error('语音识别失败，请稍后重试。');
  if(payload?.data?.notice)void tellSwitch(apiNetwork,payload.data.notice);
  return text.trim();
}

/** 登录没了（recording-hooks 的 loginKeepRecordings）：正在说的这一条停下，说到这里的原声按开口时的身份存进这台设备、
 *  放行补传；重新登录同一个人后照「没转成文字」那样补传、转字，换了人不发。已经松手在收尾的，等它把原声存好。
 *  App 原生录的：照松手那样叫 App 停下，那段由 App 留着，登录回来再交给网页。 */
async function voiceKeepForLogin() {
  const s = voiceSession;
  if (!s) return false;
  if (s.nativeId) { await voiceFinish(false); return false; } // 发出停止请求还不能证明音频已经落盘
  if (s.done) { const kept = await s.holding?.catch(() => null); return Boolean(kept?.id && !kept.memoryOnly); }
  s.done = true;
  const held = await voiceHoldAudio(s, Date.now(), voiceStopRecorder(s)).catch(() => null);
  voiceStopAll(s);
  if (voiceSession === s) voiceSession = null;
  voicePaint();
  if (held?.id) await recordingLibraryHooks().releaseVoice(held.id, { noSpeech: false });
  return Boolean(held?.id && !held.memoryOnly);
}

function finishNativePress(s,cancel) {
  if (cancel || !s.recordingAt || Date.now() - s.recordingAt < VOICE_MIN_MS) {
    cancelNative(s, cancel ? '录音已取消' : s.recordingAt ? shortMessage : '麦克风还没准备好，请再按一次。');
  } else {
    recordings.get(s.nativeId).awaitingAudio = true;
    if (nativeStreams.has(s.nativeId)) {
      if (s.live && s.pcm.canDrain) s.streamTimeout = setTimeout(() => closeNativeStream(s), 10000);
      else closeNativeStream(s);
    }
    nativeRelease(s);
    sendNativeRecord(s.nativeId, 'stop');
  }
}
async function voiceFinish(cancel) {
  if (voiceSession) stopPhonePreview(voiceSession);
  const s = voiceSession;
  if (!s || s.done) return;
  s.done = true;
  if (s.nativeId) return finishNativePress(s,cancel);
  const tooShort = Date.now() - s.startedAt < VOICE_MIN_MS;
  if (cancel || tooShort || !s.stream) {
    voiceStopAll(s); voiceSession = null; voicePaint(); void voiceDropKept(s);
    if (tooShort && !cancel) toast('说得太短了，请再试一次。');
    voiceScheduleWarm();
    return;
  }
  s.saving = true; voicePaint(); prepareVoiceNote(); // 开头读的那份要是旧了，松手这一刻再读，和等定稿同时进行
  // Press-to-release length. Waiting for the last caption must not push a 53-second take over 55 seconds.
  const endedAt = s.stopAt = Date.now();
  const recorderStopped = voiceStopRecorder(s);
  const holding = s.holding = voiceHoldAudio(s, endedAt, recorderStopped);
  let text = '';
  try {
    let liveText = s.text();
    if (s.live && s.channel?.readyState === 'open') {
      try {
        s.commitSent = true;
        s.channel.send(JSON.stringify({ type: 'input_audio_buffer.commit', event_id: COMMIT_EVENT_ID }));
        await voiceWaitForFinals(s);
        liveText = s.text();
        s.finalsMs = Date.now() - endedAt;
      } catch {
        // The channel died as the finger came up. Keep the words already on screen and transcribe the file.
        s.live = false;
        liveText = s.text() || liveText;
      }
    }
    // Captions miss the opening when they start late. Past 55 seconds they are also the less accurate copy,
    // so the whole recording is transcribed again. A failed or timed-out pass keeps the captions.
    const fromRecording = voiceUseRecording(s, endedAt);
    if (fromRecording) {
      await recorderStopped;
      voiceStopCapture(s);
      try {
        text = await voiceRetranscribe(s, endedAt, liveText ? VOICE_RETRANSCRIBE_TIMEOUT_MS : 0);
      } catch (error) { if (!liveText) throw error; }
    }
    if (!text) text = liveText;
    if (!text && !fromRecording) {
      await recorderStopped;
      text = await voiceRetranscribe(s, endedAt);
    }
  } catch (error) {
    voiceNoteTake(s, 'no-text');
    const audio = await holding;
    const kept = await voiceKeepWithoutText(s, audio, true);
    voiceStopAll(s); voiceSession = null; voicePaint();
    toast(audio?.memoryOnly ? '转写失败，原声还没完整存入本机。先别关页面，请腾出空间后重试。'
      : kept ? '没转成文字。原声先暂存在这台设备上，联网后自动重试，也可以到录音库里点「重试」。' : error?.message || '语音识别失败，请稍后重试。', true);
    voiceScheduleWarm();
    return;
  }
  const held = await holding;
  voiceStopAll(s);
  if (!text && s.identity === notesIdentityNow() && await voiceKeepWithoutText(s, held, false)) {
    voiceNoteTake(s, 'no-speech');
    voiceSession = null; voicePaint(); voiceScheduleWarm();
    toast(held?.memoryOnly ? '没听清，原声还没完整存入本机。先别关页面，请腾出空间后重试。'
      : '没有听清。原声先暂存在这台设备上，可以到录音库里重试或删掉。', true);
    return;
  }
  await voiceSaveText(text, held);
}

async function voiceSaveText(text, held = null) {
  const session = voiceSession, active = () => session?.identity === notesIdentityNow();
  try {
    if (!active()) {
      // 登录没了、换了人：文字不存，原声已按开口时的身份留在这台设备上，放行补传（同一个人登录回来再传、再转字）。
      if (held?.id) await recordingLibraryHooks().releaseVoice(held.id, { noSpeech: false });
      toast(held?.id ? '登录状态已变化。原声先暂存在这台设备上，重新登录后自动重试。' : '登录状态已变化，本次录音未保存。', true);
      return;
    }
    if (!text) { voiceNoteTake(session, 'no-speech'); toast('没有听清，请再说一次。', true); return; }
    // A receipt can arrive before navigation finishes or while this entry's warning is still visible.
    // 面板里先选好的标签跟着文字一起进同一条草稿，第一次保存就带上；没存成、断网待同步时标签也留在那一条上。
    const warning = new AbortController(), into = { labels: session.panel?.labels?.() || [] }, began = Date.now();
    let result;
    try { result = await saveVoiceNote(text, held, session.identity, warning, into); }
    catch {
      voiceNoteTake(session, 'unconfirmed', Date.now() - began);
      if (active()) toast('保存未确认，请先复制原文：' + text, true, false, warning.signal);
      return;
    }
    voiceNoteTake(session, result || 'draft', Date.now() - began);
    if (!active()) return;
    try {
      setDailyNotesRouteDate('');
      if (state.page !== 'notes') await navigate('notes');
    } catch {
      if (active()) toast('未能打开碎碎念，请手动进入。', true);
    }
    if (!active()) return;
    if (!session.typing) collapseBlankNoteEditor(); // 空着的编辑框收起来，刚存的这条才看得见
    // 从底部那一条说的：人可能正停在页面上半截，新的一条排在最后，把它滚进眼前。
    if (into.id && voiceInBar()) document.querySelector?.('#daily-notes [data-note-entry="' + into.id + '"]')
      ?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    // 成功提示会盖住标签（事项 78）：人正在刚打开的编辑框里打字时不弹；手机录音面板开着时 voiceSavedSignal 自己拦下。
    const stored = message => { if (!session.typing) toast(message, false, false, voiceSavedSignal()); };
    // 面板里录的：「存好了」和标签都在面板那张卡片上，不另弹提示条。
    if (session.panel && into.id && ['saved', 'queued'].includes(result)) {
      haptic(); session.panel.saved({ id: into.id, text, queued: result === 'queued' });
    } else if (result === 'saved') { haptic(); stored(held ? '文字已存进碎碎念' : '已存进碎碎念'); }
    else if (result === 'queued') stored('已存本机，待同步');
    else if (result === 'cached') toast('仅在本机缓存，请联网核对。');
    else toast('保存未确认，请在今日碎碎念里查看草稿并核对。', true, false, warning.signal);
  } finally {
    if (voiceSession === session) voiceSession = null;
    voicePaint(); voiceScheduleWarm();
  }
}

function voiceClearLibraryPress() {
  if (!libraryPress) return;
  clearTimeout(libraryPress.timer);
  libraryPress = null;
}
function voiceArmLibraryPress(event) {
  voiceClearLibraryPress();
  const press = { pointerId: event.pointerId };
  libraryPress = press;
  // 麦已经按 #335 开了。到点只认定这次是按住；没到点就切后台时，这个定时器必须清掉。
  press.timer = setTimeout(() => {
    if (libraryPress === press) libraryPress = null;
  }, VOICE_TAP_MS);
}
function voiceDropUncommittedPress() {
  const press = libraryPress;
  if (!press) return;
  voiceClearLibraryPress();
  const s = voiceSession;
  if (!s || s.done || s.tap || s.pointerId !== press.pointerId) return;
  s.done = true;
  voiceStopAll(s);
  if (voiceSession === s) voiceSession = null;
  voicePaint();
  if (!document.hidden) voiceScheduleWarm();
}
function voiceOnMove(event) {
  // 还没开麦就上滑：这次不录，到点也不开麦。
  if (barPress && event.pointerId === barPress.pointerId) {
    if (barPress.clientY - event.clientY > VOICE_CANCEL_DISTANCE) voiceBarDrop();
    return;
  }
  const s = voiceSession;
  if (!s || s.done || s.tap || event.pointerId !== s.pointerId) return;
  const cancelling = s.pointerY - event.clientY > VOICE_CANCEL_DISTANCE;
  if (cancelling !== s.cancelling) { s.cancelling = cancelling; voicePaint(); }
}
/** True when the saved words should come from a fresh pass over the local recording.
 *  That is when captions started late, or the take ran past 55 seconds. A preconnected take starts
 *  captions with the microphone, so a shorter one keeps that text. The server sends a longer take
 *  through the AI key list (OpenAI, then Gemini). */
export function voiceUseRecording(s, now = Date.now()) {
  if (!s.recorder || !s.recordingAt) return false;
  if (now - s.recordingAt > SHORT_RECORDING_MS) return true;
  if (!s.live || !s.liveAt) return true;
  return s.liveAt - s.recordingAt > VOICE_LIVE_LATE_MS;
}
// A quick tap (released before VOICE_TAP_MS without sliding up) switches to tap mode: keep recording with a clock.
export function voiceIsTap(heldMs, cancelling, type) {
  return type === 'pointerup' && !cancelling && heldMs < VOICE_TAP_MS;
}
function voiceArmLimit(s) {
  clearTimeout(s.limit);
  // 点按从开麦算起录满 10 分钟，按下到松手那一小段也算在内。
  const left = s.tap ? Math.max(0, VOICE_TAP_MAX_MS - (Date.now() - (s.recordingAt || s.startedAt))) : VOICE_MAX_MS;
  s.limit = setTimeout(() => {
    if (voiceSession !== s) return;
    if (s.tap) toast('已录满 10 分钟，先存下这一段。');
    void voiceFinish(false);
  }, left);
}
function voiceEnterTap(s) {
  s.tap = true; s.cancelling = false;
  if (s.stream && !s.nativeId) voiceArmLimit(s); // otherwise voiceStart arms it once the microphone is ready
  s.tick = setInterval(() => { if (voiceSession === s) voicePaint(); }, 1000);
  voicePaint();
}
function voiceOnUp(event) {
  voiceUpAt = Date.now();
  if (libraryPress && event.pointerId === libraryPress.pointerId) voiceClearLibraryPress();
  // 底部那一条上没按满就抬手：轻点打字。和有没有麦克风权限、上一段存没存完都没关系。系统收走的按压什么都不做。
  if (barPress && event.pointerId === barPress.pointerId) {
    voiceBarDrop();
    if (event.type === 'pointerup') voiceTapToType();
    return;
  }
  const s = voiceSession;
  if (!s || s.done || s.tap || event.pointerId !== s.pointerId) return;
  s.pcm?.resume();
  // 编辑框那一行里的话筒（电脑宽度的 App）点一下开录。底部那一条上能走到这里的都是按满了的，松手就是说完。
  if (!s.pressedAt && !voiceInBar() && voiceIsTap(Date.now() - s.startedAt, s.cancelling, event.type)) { voiceEnterTap(s); return; }
  void voiceFinish(s.cancelling || event.type === 'pointercancel');
}
function voiceNearButton(event) {
  if (!voiceWarmHold || voiceWarmPaused || voiceWarm || voiceSession || !voicePreconnectOn()) return;
  const button = document.getElementById?.('app-voice-button');
  if (!button?.getBoundingClientRect) return;
  const rect = button.getBoundingClientRect();
  const dx = event.clientX - (rect.left + rect.width / 2);
  const dy = event.clientY - (rect.top + rect.height / 2);
  if (Math.hypot(dx, dy) > VOICE_WARM_NEAR_PX) return;
  voiceWarmHold = false;
  voiceScheduleWarm();
}

/** 空闲到点断开以后，人又在碎碎念页（话筒所在的那一页）上动了手：重新备好，再给 2 分钟。别的页面不管。 */
function voiceTouchNotes() {
  voiceTouchedAt = Date.now();
  if (!voiceWarmHold || voiceWarmPaused || voiceWarm || voiceWarming || voiceSession) return;
  if (state.page !== 'notes' || !voicePreconnectOn() || !voiceButtonVisible()) return;
  voiceRenewWarm();
}

function voiceWatchButton(button) {
  if (typeof IntersectionObserver !== 'function') return;
  const observer = new IntersectionObserver(entries => {
    const was = voiceButtonOnScreen;
    voiceButtonOnScreen = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0);
    if (voiceButtonOnScreen && !was) voiceRenewWarm();
    // 编辑框收起时话筒跟着不见了。开关开着时，备好的连接留着给下一次。
    else if (!voiceButtonOnScreen && was && !voiceButtonVisible()) voiceCancelWarm();
    if (!voiceButtonOnScreen) voiceHome(); // 那一行被换掉时按钮跟着离开了页面，接回来收好
  });
  try { observer.observe(button); } catch { voiceButtonOnScreen = true; }
}

function voiceOnHidden() {
  if (document.hidden) { voiceBarDrop(); voiceDropUncommittedPress(); }
  if (document.hidden) {
    for (const stream of nativeStreams.values()) closeNativeStream(stream, 'V1');
    voiceCancelWarm();
    voiceAllowWarm();
  } else {
    voiceAllowWarm();
    voiceScheduleWarm();
  }
  // Leaving the App stops the microphone; keep what was already said.
  if (document.visibilityState === 'hidden' && !voiceSession?.nativeId && voiceSession?.tap && !voiceSession.done) void voiceFinish(false);
}

function voiceOnPageHide() { voiceBarDrop(); voiceDropUncommittedPress(); voiceCancelWarm(); }

function voiceOnPageShow() {
  if (document.hidden) return;
  voiceAllowWarm();
  voiceScheduleWarm();
}

export function mountAppVoiceButton() {
  if (voiceMounted || !appVoiceAvailable() || typeof document === 'undefined') return;
  voiceMounted = true;
  installNativeReceiver();
  const button = voiceEl('button', 'app-voice-button');
  button.id = 'app-voice-button'; button.type = 'button';
  button.setAttribute('aria-label', voiceIdleLabel());
  button.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true" fill="none" stroke="currentColor" '
    + 'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/>'
    + '<path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg><span class="app-voice-label">' + VOICE_BAR_IDLE + '</span>';
  button.addEventListener('pointerdown', event => {
    event.preventDefault();
    try { button.setPointerCapture(event.pointerId); } catch {}
    voiceBarDown(event);
  });
  button.addEventListener('pointermove', voiceOnMove);
  button.addEventListener('pointerup', voiceOnUp);
  button.addEventListener('pointercancel', voiceOnUp);
  button.addEventListener('lostpointercapture', event => { if (barPress?.pointerId === event.pointerId) voiceBarDrop(); });
  button.addEventListener('click', voiceOnClick);
  button.addEventListener('contextmenu', event => event.preventDefault());
  // 先收在页面里（不显示）；手机宽度搬进碎碎念页底部那一条，电脑宽度等页面画出编辑框那一行时再搬进去。
  document.body.append(button);
  voiceButtonEl = button;
  setVoiceDock(voiceDock, voiceHome);
  registerVoicePanel({ available: () => appVoiceAvailable() && !hasNativeRecording(), start: voicePanelStart, stop: voicePanelStop });
  registerLoginKeepVoice(voiceKeepForLogin);
  voiceDock(document.querySelector?.('#notes-active-entry:not([hidden]) .note-entry-actions'));
  button.setAttribute('aria-label', voiceIdleLabel());
  voiceWatchButton(button);
  document.addEventListener('visibilitychange', voiceOnHidden);
  document.addEventListener('click', event => { if (event.target?.closest?.('.mobile-build-info')) voiceShowTakes(); });
  if (voicePreconnectOn()) document.addEventListener('pointermove', voiceNearButton);
  if (voicePreconnectOn()) document.addEventListener('pointerdown', voiceTouchNotes);
  window.addEventListener('haoduoyu:lecture-change', () => state.lectureActive ? voiceCancelWarm() : voiceScheduleWarm());
  window.addEventListener('pagehide', voiceOnPageHide);
  window.addEventListener('pageshow', voiceOnPageShow);
  window.addEventListener('haoduoyu:session-ready', () => { voiceAllowWarm(); voiceScheduleWarm(); });
  document.documentElement.classList.add('has-app-voice');
  voiceTouchedAt = Date.now(); // 刚打开 App 也算动过手
  voiceScheduleWarm();
}

let nativeReceiverReady = false;
function installNativeReceiver() {
  if (nativeReceiverReady || !nativeBridge()) return;
  nativeReceiverReady = true;
  window.__haoduoyuNativeRecord = onNativeRecord;
  window.addEventListener('haoduoyu:session-ready', () => { hiddenNative.clear(); void resumeNative(); });
  document.addEventListener('visibilitychange', resumeNative);
  void resumeNative();
}
export function registerAppVoiceButton() {
  window.addEventListener('haoduoyu-app-ready', installNativeReceiver);
  window.addEventListener('haoduoyu:text-pending', () => {
    if (nativeReceiverReady) void resumeNative(); else installNativeReceiver();
  });
  mountAppVoiceButton();
  window.addEventListener('haoduoyu-app-ready', mountAppVoiceButton);
}
