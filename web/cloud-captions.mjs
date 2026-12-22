// 长录音的云端字幕（API 管理里的开关，默认关）。录音和存文件都在手机那边，这里碰不到；手机把同一份声音再交一份过来，
// 页面经 WebRTC 发给 OpenAI，听出来的字交回手机，由手机决定显示哪一份、初稿存哪一份。手机自己的识别一直开着当后备。
// 和手机说的话（协议第 1 版）写在 tests/helpers/fake-caption-app.mjs 开头，那里还有一个照协议演的假手机。
// 只有这几样都成立才连：手机支持、开关开着、正在录、录音页露在前台、有网、没到上限。少一样就断开，不再计时。
import { state } from './core/state.mjs';
import { decodePcm16, nativePcmStream } from './core/native-record-pcm.mjs';
import { LIVE_MODEL_SESSION, liveFailure, voiceAuthHeaders, voiceWaitChannel } from './app-voice-button.mjs';
import { captionBlocks, captionText, captionTurns } from './cloud-caption-text.mjs';
import { setCaptionSource } from './caption-scroll.mjs';

const VERSION = 1, RATE = 16000;
const CONNECT_MS = 20000; // 手机走代理时建一条要十秒上下
const RETRY_MS = [2000, 5000, 15000, 30000, 60000, 120000], REFUSED_MS = 5 * 60000, HEALTHY_MS = 60000;
// 官方文档：一次会话最长 60 分钟。50 分钟起先连好下一条，在停顿处换过去；没换成的到 58 分钟断开重连。
const ROLL_MS = 50 * 60000, LAST_MS = 58 * 60000, ROLL_RETRY_MS = 60000, DRAIN_MS = 10000;
const ANSWER_MS = 15000, REPORT_MS = 60000, KEEP_MS = 10000, UNREPORTED_MS = 5 * 60000;
const NO_AUDIO_MS = 5000, NO_ANSWER_MS = 15000, HIDE_GRACE_MS = 10000;
const CATCH_UP_MS = 800, BEHIND_MS = 6000, SEND_LAG_MS = 120, WORDS_MS = 150, BLANKS = 2;
const NO_MONEY = /quota|billing|credit|rate_limit/; // 额度用完、限流：隔五分钟再说
const SECONDS_KEY = 'haoduoyu:caption-seconds';
const WORDS = { live: '云端字幕', minutes: '本月云端字幕用满了，先用手机字幕', cap: 'OpenAI 到了每月上限，先用手机字幕',
  lost: '云端字幕没连上，先用手机字幕' };

let capTake = null, capPolicy = null, capStream = null, capOpening = null;
let capRetryAt = 0, capFails = 0, capTimer = 0, capHideAt = 0, capInstalled = false;
const capNow = () => performance.now();
const capAble = () => window.HaoduoyuApp?.cloudCaptions === VERSION && typeof window.HaoduoyuVoicePort?.postMessage === 'function' &&
  typeof window.RTCPeerConnection === 'function' && typeof window.AudioContext === 'function';
const capOwner = () => window.__recordingOwner?.() || '';
const tellApp = (action, fields = {}) => window.HaoduoyuVoicePort.postMessage(
  JSON.stringify({ type: 'cloud-captions', v: VERSION, action, pageOwner: capOwner(), ...fields }));

// ---- 时长：每条连接记着「到现在一共几秒」，每 10 秒在手机里留一份，每分钟报给网站，断开时再报一次。 ----
function readSeconds() {
  try { const saved = JSON.parse(localStorage.getItem(SECONDS_KEY)); return saved && typeof saved === 'object' ? saved : {}; } catch { return {}; }
}
function keepSeconds(session, seconds) {
  const saved = readSeconds();
  if (seconds === null) delete saved[session]; else saved[session] = seconds;
  try { localStorage.setItem(SECONDS_KEY, JSON.stringify(saved)); } catch { /* 留不下就只靠每分钟报的那次。 */ }
}
async function capSite(path = '', body) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('字幕请求没等到回答')), ANSWER_MS); });
  const send = body && { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', ...voiceAuthHeaders() }, body: JSON.stringify(body) };
  try {
    const response = await Promise.race([late, fetch('/api/v1/speech/captions' + path, { credentials: 'same-origin', cache: 'no-store', ...send })]);
    const data = (await response.json().catch(() => null))?.data;
    if (!response.ok || !data) throw Object.assign(new Error('字幕请求没成'), { status: response.status });
    return data;
  } finally { clearTimeout(timer); }
}
const legSeconds = leg => Math.floor(((leg.closedAt || capNow()) - leg.fromAt) / 1000);
async function reportLeg(leg) {
  if (!leg.session || !leg.fromAt) return;
  const seconds = legSeconds(leg);
  keepSeconds(leg.session, seconds);
  leg.sentAt = capNow();
  try {
    const data = await capSite('/usage', { session: leg.session, seconds });
    if (!capPolicy?.asking) learnPolicy(data); // 正在重新问的，以那次的回答为准
    leg.heardAt = capNow();
    if (leg.closedAt) keepSeconds(leg.session, null);
    if (Object.keys(readSeconds()).length > 1) void reportLeftovers(); // 网站刚才不通时关掉的那几条，趁现在补上
  } catch (error) { if (leg.closedAt && [400, 404].includes(error.status)) keepSeconds(leg.session, null); }
}
/** 上次没报完的（App 被收掉、断网）：补报一次。没有就不发请求。 */
async function reportLeftovers() {
  const mine = new Set([...(capStream?.legs || []), capStream?.next].map(leg => leg?.session));
  for (const [session, seconds] of Object.entries(readSeconds())) {
    if (mine.has(session)) continue;
    try { await capSite('/usage', { session, seconds }); keepSeconds(session, null); }
    catch (error) { if ([400, 404].includes(error.status)) keepSeconds(session, null); else return; }
  }
}
function learnPolicy(data) {
  capPolicy = { stop: data.on ? data.stop : 'off', until: capNow() + data.remaining_seconds * 1000 };
}
const capStopped = () => capPolicy?.stop || (capPolicy && capNow() >= capPolicy.until ? 'minutes' : '');

// ---- 一条连接 ----
function closeLeg(leg) {
  if (!leg || leg.closedAt) return;
  leg.closedAt = capNow();
  leg.abort.abort();
  for (const timer of leg.timers) clearTimeout(timer);
  try { leg.channel?.close(); } catch { /* 已经断了 */ }
  try { leg.peer?.close(); } catch { /* 已经断了 */ }
  leg.pcm?.close();
  void reportLeg(leg);
}
function legSend(leg, type, more = {}) {
  try { leg.channel.send(JSON.stringify({ type, event_id: 'haoduoyu_caption_' + (++leg.sent), ...more })); return true; } catch { return false; }
}
/** 连一条。born(leg)：刚开始连，中途不要了就 closeLeg；lost(leg, reason)：连上以后断了；event：收到一条事件。
 *  没连成就抛出带 reason 的错误。 */
async function openLeg(born, lost, event) {
  const leg = { abort: new AbortController(), timers: new Set(), turns: captionTurns(), sent: 0, fromAt: 0, openAt: 0, closedAt: 0, lastAt: Infinity,
    waitingAt: 0, blanks: 0, asked: [], said: new Map(), turnAt: 0, asking: false, session: '', sentAt: 0, heardAt: 0 };
  born(leg);
  const deadline = setTimeout(() => leg.abort.abort(), CONNECT_MS);
  leg.lost = reason => { if (leg.openAt && !leg.closedAt) lost(leg, reason); };
  try {
    leg.pcm = nativePcmStream(() => { if (!leg.pcm?.running) leg.lost('A5'); });
    leg.pcm.resume();
    const peer = leg.peer = new RTCPeerConnection();
    peer.addTrack(leg.pcm.stream.getAudioTracks()[0], leg.pcm.stream);
    const channel = leg.channel = peer.createDataChannel('oai-events');
    channel.addEventListener('message', message => {
      let data; try { data = JSON.parse(message.data); } catch { return; }
      if (!leg.closedAt) event(leg, data);
    });
    channel.addEventListener('close', () => leg.lost('D2'));
    channel.addEventListener('error', () => leg.lost('D2'));
    peer.addEventListener('connectionstatechange', () => {
      if (peer.connectionState === 'connected') leg.fromAt ||= capNow(); // 接通了就起算时长：声音那一路（先是静音）已经在走
      if (['failed', 'disconnected', 'closed'].includes(peer.connectionState)) leg.lost('P1');
    });
    const attached = leg.pcm.attach().catch(() => { throw liveFailure('A3'); });
    attached.catch(() => {}); // 下面别处先失败时，这里的失败不算没人管
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    const response = await fetch('/api/v1/speech/captions', { method: 'POST', credentials: 'same-origin', signal: leg.abort.signal,
      headers: { 'Content-Type': 'application/sdp', ...voiceAuthHeaders() }, body: offer.sdp });
    if (!response.ok) {
      const code = (await response.json().catch(() => null))?.error?.code || '';
      throw Object.assign(liveFailure('H' + response.status), { stop: /^CAPTIONS_(OFF|MINUTES|CAP)$/.exec(code)?.[1].toLowerCase(),
        refused: [401, 402, 403, 404, 429, 502, 503].includes(response.status) });
    }
    leg.session = response.headers.get('X-Haoduoyu-Caption-Session') || '';
    const remaining = Number(response.headers.get('X-Haoduoyu-Caption-Remaining'));
    if (!leg.session || !(remaining > 0)) throw liveFailure('R1');
    capPolicy = { stop: null, until: capNow() + remaining * 1000 };
    await peer.setRemoteDescription({ type: 'answer', sdp: await response.text() });
    if (channel.readyState !== 'open') await voiceWaitChannel(channel, leg.abort.signal, CONNECT_MS);
    await attached;
    if (leg.abort.signal.aborted) throw liveFailure('T1');
    leg.openAt = leg.sentAt = leg.heardAt = capNow();
    leg.fromAt ||= leg.openAt;
    leg.lastAt = Math.min(leg.lastAt, leg.openAt + LAST_MS);
    keepSeconds(leg.session, 0);
    if (response.headers.get('X-Haoduoyu-Speech-Session') === 'basic')
      leg.asking = legSend(leg, 'session.update', { session: LIVE_MODEL_SESSION });
    if (!leg.pcm.running) {
      leg.pcm.resume();
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (!leg.pcm.running) throw liveFailure('A2');
    }
    if (leg.closedAt) throw liveFailure('P1');
    leg.pcm.play();
    return leg;
  } catch (error) {
    const late = leg.abort.signal.aborted;
    closeLeg(leg);
    throw error?.reason ? error : liveFailure(late ? 'T1' : 'N1');
  } finally { clearTimeout(deadline); }
}

// ---- 一段字幕：从手机开始交声音，到断开为止。中途换连接，手机那边看着还是同一段。 ----
function legAct(stream, leg, act) {
  const { talked } = leg.turns;
  // 等这一段声音真的送出去了再提交，不然会切在话中间。
  const timer = setTimeout(() => {
    leg.timers.delete(timer);
    if (leg.closedAt) return;
    if (!legSend(leg, act === 'commit' ? 'input_audio_buffer.commit' : 'input_audio_buffer.clear')) { leg.lost('D2'); return; }
    if (act === 'commit') { leg.waitingAt ||= capNow(); leg.asked.push(talked); }
  }, leg.pcm.backlogMs + SEND_LAG_MS);
  leg.timers.add(timer);
  leg.turnAt = stream.at;
  if (!stream.next?.openAt || leg !== stream.now) return;
  // 下一条已经连好：旧的这句收尾，后面的声音都给新的。
  leg.retiredAt = capNow();
  stream.now = stream.next;
  stream.next = null;
  stream.now.text = stream.text.leg();
  stream.legs.push(stream.now);
}
function hearChunk(stream, data) {
  if (data.pcm16.length > 4 * RATE) throw new Error('chunk too long');
  const samples = decodePcm16(data.pcm16);
  stream.heardAt = capNow();
  stream.at = data.at + samples.length;
  for (const block of captionBlocks(samples)) {
    const leg = stream.now, act = leg.turns.hear(block);
    // 卡过一下以后声音会一直晚到：没人说话的那几小段不送，慢慢追上。
    if (leg.pcm.backlogMs < CATCH_UP_MS || leg.turns.quietMs < 400) leg.pcm.add(block);
    if (act) legAct(stream, leg, act);
  }
  if (stream.now.pcm.backlogMs > BEHIND_MS) capFailed('behind');
}
function legEvent(stream, leg, event) {
  if (event.type === 'session.created' || event.type === 'session.updated') {
    if (event.type === 'session.updated') leg.asking = false;
    // 会话自己写了到期时间就提前两分钟。二十分钟以内的多半是连接凭据的期限，不管它。
    const left = event.session?.expires_at * 1000 - Date.now();
    if (left > 20 * 60000) leg.lastAt = Math.min(leg.lastAt, capNow() + left - 120000);
    return;
  }
  // 空的提交、没换成的写法，都不碍事。
  if (event.type === 'error') {
    const { code, event_id: id } = event.error || {};
    if (code === 'input_audio_buffer_commit_empty') { leg.waitingAt = 0; leg.asked.pop(); }
    else if (leg.asking) leg.asking = false; // 没换成边说边出字的模型：这种拒绝不一定带编号。留在原来的会话，停顿后出字
    else if (!String(id || '').startsWith('haoduoyu_caption_')) leg.lost(NO_MONEY.test(code) ? 'quota' : 'E1');
    return;
  }
  if (event.type?.endsWith('.failed') && NO_MONEY.test(event.error?.code)) { leg.lost('quota'); return; }
  // 出了字才算有回音。只回「收到了」的不算：不然字幕一直停在老地方，分钟数还在走。
  const result = /transcription\.(delta|completed|failed)$/.exec(event.type)?.[1];
  if (String((result === 'delta' ? event.delta : result === 'completed' && event.transcript) || '').trim()) leg.waitingAt = leg.blanks = 0;
  else if (result && result !== 'delta') {
    leg.waitingAt = 0;
    leg.blanks += Number(result === 'failed' || leg.said.get(event.item_id) === true);
    leg.said.delete(event.item_id);
    if (leg.blanks >= BLANKS) { leg.lost('silent'); return; } // 明明有人说话，接连几句都没有字：先回手机字幕
  } else if (event.type === 'input_audio_buffer.committed') leg.said.set(event.item_id, leg.asked.shift());
  if (!stream || !leg.text) return;
  if (!stream.text.apply(leg.text, event)) return;
  if (leg === stream.now) leg.turns.words();
  // 新字到了，说明一秒前的声音都听过了；定稿到了，说明提交的那一句都听过了。手机据此把没听到的那点用自己的补上。
  stream.covered = Math.max(stream.covered, !event.type.endsWith('.delta') ? leg.turnAt : leg !== stream.now ? 0 :
    stream.at - Math.round((leg.pcm.backlogMs / 1000 + 1) * RATE));
  stream.wordsTimer ||= setTimeout(() => sendWords(stream), WORDS_MS);
}
function sendWords(stream) {
  clearTimeout(stream.wordsTimer);
  stream.wordsTimer = 0;
  if (capStream !== stream) return;
  const { final, partial } = stream.text.take();
  if (!final.length && partial === stream.partial) return;
  tellApp('text', { id: stream.id, stream: stream.key, from: stream.sent, final, partial, covered: stream.covered });
  stream.sent += final.length;
  stream.partial = partial;
  setCaptionSource(WORDS.live);
}
/** 停掉云端这一段。先把已经出的字都交给手机，再说停；录音不受影响。 */
function dropStream(reason, tell = true) {
  const stream = capStream;
  capOpening?.abort();
  capOpening = null;
  if (!stream) return;
  if (tell) {
    sendWords(stream);
    tellApp('stop', { id: stream.id, stream: stream.key, covered: stream.covered, reason });
  }
  clearTimeout(stream.wordsTimer);
  capStream = null;
  for (const leg of [...stream.legs, stream.next]) closeLeg(leg);
  stream.nextAbort?.();
  if (capNow() - stream.startedAt > HEALTHY_MS) capFails = 0;
  setCaptionSource('');
}
/** 出了问题：先回到手机字幕，隔一会儿再连，越隔越久。 */
function capFailed(reason, { stop, refused } = {}) {
  dropStream(reason);
  if (stop) capPolicy = { stop, until: 0 };
  else {
    capRetryAt = capNow() + (refused ? REFUSED_MS : RETRY_MS[Math.min(capFails, RETRY_MS.length - 1)]);
    capFails++;
  }
  setCaptionSource(WORDS[stop || 'lost'] || '');
}
async function startStream() {
  const id = capTake.id, ticket = { live: true, leg: null, abort() { this.live = false; closeLeg(this.leg); } };
  capOpening = ticket;
  let stream = null;
  try {
    const leg = await openLeg(one => { ticket.leg = one; }, (one, reason) => legLost(stream, one, reason),
      (one, event) => legEvent(stream, one, event));
    if (!ticket.live || !capWanted() || capTake.id !== id) { closeLeg(leg); return; }
    stream = { id, key: crypto.randomUUID(), text: captionText(), legs: [leg], now: leg, next: null, seq: -1, at: 0, covered: 0, sent: 0,
      partial: '', startedAt: capNow(), heardAt: capNow(), rollAt: 0 };
    leg.text = stream.text.leg();
    capStream = stream;
    capOpening = null;
    tellApp('start', { id, stream: stream.key, sampleRate: RATE });
  } catch (error) {
    if (ticket.live) { capOpening = null; capFailed(error?.reason || 'N1', error); }
  } finally { capTick(); }
}
function legLost(stream, leg, reason) {
  if (!stream || capStream !== stream) { closeLeg(leg); return; }
  if (leg === stream.now) capFailed(reason, { refused: reason === 'quota' });
  else if (leg === stream.next) { stream.next = null; closeLeg(leg); }
  else retireLeg(stream, leg);
}
function retireLeg(stream, leg) {
  stream.text.end(leg.text);
  stream.legs = stream.legs.filter(one => one !== leg);
  closeLeg(leg);
  sendWords(stream);
}
async function openNext(stream) {
  let gone = false, coming = null;
  stream.rollAt = capNow() + ROLL_RETRY_MS;
  stream.rolling = true;
  stream.nextAbort = () => { gone = true; closeLeg(coming); };
  try {
    const leg = await openLeg(one => { coming = one; }, (one, reason) => legLost(stream, one, reason),
      (one, event) => legEvent(stream, one, event));
    if (gone || capStream !== stream) closeLeg(leg); else { stream.next = leg; stream.nextAbort = null; }
  } catch (error) { if (!gone && error?.stop) capFailed('cap', error); }
  finally { stream.rolling = false; }
}

// ---- 该不该连 ----
function capWanted() {
  if (!capTake || capTake.state !== 'recording' || document.hidden || navigator.onLine === false || !state.me?.id) return false;
  if (!capTake.owner || capTake.owner !== capOwner()) return false;
  return capTake.showing || capNow() < capHideAt;
}
async function askPolicy() {
  const asked = capPolicy = { asking: true };
  try {
    const data = await capSite();
    if (capPolicy !== asked) return;
    learnPolicy(data);
    if (WORDS[capPolicy.stop]) setCaptionSource(WORDS[capPolicy.stop]);
  } catch (error) {
    if (capPolicy !== asked) return;
    if ([401, 403, 404].includes(error.status)) { capPolicy = { stop: 'off' }; return; } // 网站还没有这个功能
    capPolicy = null;
    capRetryAt = capNow() + RETRY_MS[Math.min(capFails++, RETRY_MS.length - 1)];
  } finally { capTick(); }
}
function streamTick(stream) {
  const now = capNow(), stop = capStopped();
  if (stop) { capFailed(stop, { stop }); return; }
  if (now - stream.heardAt > NO_AUDIO_MS) { capFailed('no-audio'); return; }
  for (const leg of [...stream.legs, stream.next]) {
    if (!leg || capStream !== stream) continue;
    if (now - leg.heardAt > UNREPORTED_MS) { capFailed('unreported'); return; } // 记不上时长就不接着花
    if (leg.waitingAt && now - leg.waitingAt > NO_ANSWER_MS && leg === stream.now) { capFailed('silent'); return; }
    if (leg.retiredAt && (now - leg.retiredAt > DRAIN_MS || now - leg.retiredAt > 2000 && !leg.waitingAt && stream.text.settled(leg.text))) {
      retireLeg(stream, leg);
      continue;
    }
    if (now - leg.sentAt >= REPORT_MS) void reportLeg(leg);
    else if (now - (leg.keptAt || 0) >= KEEP_MS) { leg.keptAt = now; keepSeconds(leg.session, legSeconds(leg)); }
  }
  const { now: current } = stream;
  if (now >= current.lastAt) { capFailed('expired'); return; }
  if (!stream.next && !stream.rolling && now >= stream.rollAt && now >= Math.min(current.openAt + ROLL_MS, current.lastAt - 5 * 60000))
    void openNext(stream);
  if (stream.text.sweep()) sendWords(stream);
}
/** 每秒看一次，只在正在录、开关开着时才有这个钟；关着时一下都不走。 */
function capTick() {
  clearTimeout(capTimer);
  capTimer = 0;
  if (!capWanted()) {
    if (capStream || capOpening) dropStream(document.hidden ? 'background' : 'idle');
    return;
  }
  if (capStream) streamTick(capStream);
  const due = capNow() >= capRetryAt;
  if (!capPolicy && due) void askPolicy();
  else if (capPolicy && !capPolicy.asking && !capStopped() && !capStream && !capOpening && due) void startStream();
  // 连着的时候钟一直走（报时长、看上限都靠它）；没连着、在等回答或不让用时不走。
  if (capStream || capOpening || !capPolicy || !capPolicy.asking && !capStopped()) capTimer = setTimeout(capTick, 1000);
}

/** 手机 → 页面。返回 true 表示这一条收下了；声音那种返回 false，手机就停交。 */
function receiveCaptions(event) {
  if (event?.v !== VERSION) return false;
  const stream = capStream;
  if (event.event === 'chunk') {
    if (!stream || event.stream !== stream.key || event.id !== stream.id) return false;
    if (event.sampleRate !== RATE || !Number.isInteger(event.at) || event.at < stream.at || event.seq <= stream.seq) return true; // 重复的不要
    stream.seq = event.seq;
    try { hearChunk(stream, event); } catch { capFailed('chunk'); }
    return capStream === stream;
  }
  if (event.event === 'stopped') {
    if (!stream || event.stream !== stream.key) return true;
    // 手机先停的：它已经自己收了尾，不用再告诉它。暂停、录完、切走不算出错，等它下一次说在录了再连。
    dropStream(event.reason, false);
    if (!['paused', 'finished', 'background', 'owner'].includes(event.reason)) capFailed(event.reason);
    else if (capTake) capTake = { ...capTake, state: 'held' };
    capTick();
    return true;
  }
  if (event.event !== 'take') return false;
  const before = capTake;
  capTake = event.id ? { id: event.id, owner: event.owner, state: event.state, showing: event.showing !== false } : null;
  if (capTake?.id !== before?.id) { dropStream('finished', false); capPolicy = null; capRetryAt = capFails = 0; setCaptionSource(''); }
  if (capTake?.showing) capHideAt = 0;
  else if (before?.showing) { capHideAt = capNow() + HIDE_GRACE_MS; }
  capTick();
  return true;
}
function leaveCaptions() {
  if (capStream || capOpening) dropStream('background');
  clearTimeout(capTimer);
  capTimer = 0;
}
function installCloudCaptions() {
  if (capInstalled || !capAble()) return;
  capInstalled = true;
  window.__phoneCloudCaptions = receiveCaptions;
  const watch = () => { tellApp('watch'); if (state.me?.id) void reportLeftovers(); };
  window.addEventListener('haoduoyu:session-ready', watch);
  document.addEventListener('visibilitychange', () => { if (document.hidden) leaveCaptions(); else { capRetryAt = 0; capTick(); } });
  window.addEventListener('haoduoyu:audio-background', leaveCaptions);
  window.addEventListener('pagehide', leaveCaptions);
  window.addEventListener('online', () => { capRetryAt = capFails = 0; capTick(); });
  window.addEventListener('offline', capTick);
  window.addEventListener('haoduoyu:lecture-reset', () => { dropStream('owner'); capTake = capPolicy = null; clearTimeout(capTimer); });
  // 在设置里拨了开关、改了小时数：正在录的这一段马上照新的来。
  window.addEventListener('haoduoyu:cloud-captions', () => { capPolicy = null; capRetryAt = capFails = 0; capTick(); });
  watch();
}
export function registerCloudCaptions() {
  if (typeof window === 'undefined') return;
  installCloudCaptions();
  window.addEventListener('haoduoyu-app-ready', installCloudCaptions);
}
