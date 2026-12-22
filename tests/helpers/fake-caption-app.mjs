// 假的手机 App：照「云端字幕」协议第 1 版演手机那一半，安卓照着它写。只用合成的声音和文字。
// 这个函数会被原样放进浏览器里跑，不能引用外面的东西。env：window 和一套计时器（测试里可以换成假钟）。
//
// 页面 → 手机（window.HaoduoyuVoicePort，JSON，type 都是 cloud-captions，v 是 1，带 pageOwner）：
//   watch                                         这一页懂云端字幕，请告诉我录音的状态；每次打开页面、登录好了各发一次
//   start  {id, stream, sampleRate:16000}         从下一个声音起交给我，stream 是页面起的编号
//   text   {id, stream, from, final[], partial, covered}  听出来的字：final 从第 from 句起，partial 是还会变的那一截
//   stop   {id, stream, covered, reason}          不用再交了
// 手机 → 页面（window.__phoneCloudCaptions(事件)，返回 true 是收下了）：
//   take    {id, owner, state, showing}           state：recording / paused / finishing；没有在录时 id 是 null
//   chunk   {id, stream, seq, at, sampleRate, pcm16}  每 0.2 秒一段；at 是从 start 算起第几个采样；丢掉的段 seq 和 at 照样往前走
//   stopped {id, stream, reason}                  手机先停的：paused / finished / background / owner / stalled / refused
export function fakeCaptionApp(window, clock, { cloud = true, owner = () => window.__recordingOwner?.() || '' } = {}) {
  const RATE = 16000, CHUNK = 3200;
  const app = { sent: [], delivered: [], lines: [], partial: null, stream: null, take: null, watching: false, foreground: true, restarts: 0,
    pcm: () => null };
  const deliver = event => {
    const taken = window.__phoneCloudCaptions?.({ v: 1, ...event });
    if (event.event !== 'chunk') app.delivered.push(event);
    return taken;
  };
  const tell = () => { if (app.watching && app.foreground) deliver({ event: 'take', owner: owner(), ...(app.take || { id: null }) }); };

  // ---- 字幕：显示和初稿只有手机这一份账。lines 是定下来的，手机识别和云端都往这里写，但同一段声音只写一份。 ----
  /** 手机自己的识别。start 是这句开头在录音里的第几个采样；complete 是说完了。 */
  app.local = (text, start, complete = false) => {
    const { stream } = app, piece = { text, start };
    if (complete) app.partial = null; else app.partial = piece;
    if (!complete) return;
    if (stream) stream.spare.push(piece); else app.lines.push(text);
  };
  app.shown = () => {
    const { stream } = app;
    const rest = stream?.shown ? [stream.partial] : [...(stream?.spare || []).map(one => one.text), app.partial?.text];
    return [...app.lines, ...rest].filter(Boolean).join('\n');
  };
  app.draft = () => [...app.lines, app.stream?.shown ? app.stream.partial : app.partial?.text].filter(Boolean).join('\n');
  function endStream(covered) {
    const { stream } = app;
    if (!stream) return;
    app.stream = null;
    clock.clearInterval(stream.timer);
    const after = covered === undefined ? stream.covered : covered;
    if (!stream.shown) { app.lines.push(...stream.spare.map(one => one.text)); return; }
    if (stream.partial) app.lines.push(stream.partial);
    // 云端没听到的那点，用手机自己听的补上；从听过的地方开始的句子不要，免得重复。
    const fresh = one => one.start - stream.base >= after;
    app.lines.push(...stream.spare.filter(fresh).map(one => one.text));
    if (app.partial && !fresh(app.partial)) { app.partial = null; app.restarts++; }
  }
  function begin({ id, stream: key }) {
    if (!app.foreground || app.take?.id !== id || app.take.state !== 'recording') { deliver({ event: 'stopped', id, stream: key, reason: 'refused' }); return; }
    endStream();
    if (app.partial) { app.lines.push(app.partial.text); app.partial = null; }
    app.restarts++; // 手机识别从这里重新起一句，后面听到的都算 start 以后的
    const stream = app.stream = { id, key, base: app.position, at: 0, seq: 0, next: 0, spare: [], partial: '', covered: 0, shown: false };
    stream.timer = clock.setInterval(() => {
      const { seq, at } = stream;
      stream.seq++;
      stream.at += CHUNK;
      app.position += CHUNK;
      if (app.drop?.(seq)) return;
      const samples = app.pcm(at, CHUNK) || new Int16Array(CHUNK), bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
      let raw = '';
      for (const byte of bytes) raw += String.fromCharCode(byte);
      if (deliver({ event: 'chunk', id, stream: key, seq, at, sampleRate: RATE, pcm16: window.btoa(raw) }) === false && app.stream === stream) endStream();
    }, 200);
  }
  function hear({ stream: key, from, final, partial, covered }) {
    const { stream } = app;
    if (stream?.key !== key) return;
    stream.shown = true; // 手机在 start 以后听的那几句从这里起让位给云端的
    app.lines.push(...final.slice(Math.max(0, stream.next - from)));
    stream.next = Math.max(stream.next, from + final.length);
    stream.partial = partial;
    stream.covered = covered;
    stream.spare = stream.spare.filter(one => one.start - stream.base >= covered);
  }
  const receive = text => {
    const message = JSON.parse(text);
    if (message.type !== 'cloud-captions') { app.other?.(message); return; }
    app.sent.push(message);
    if (!cloud || message.v !== 1) return;
    if (message.action === 'watch') { app.watching = true; tell(); return; }
    if (message.pageOwner !== owner()) return;
    if (message.action === 'start') begin(message);
    if (message.action === 'text') hear(message);
    if (message.action === 'stop' && app.stream?.key === message.stream) endStream(message.covered);
  };

  // ---- 录音这边的动作 ----
  const stopFirst = reason => {
    const { stream } = app;
    if (!stream) return;
    endStream();
    if (app.foreground) deliver({ event: 'stopped', id: stream.id, stream: stream.key, reason });
  };
  app.position = 0;
  app.record = (id, showing = true) => { app.position = 0; app.take = { id, state: 'recording', showing }; tell(); };
  app.pause = () => { app.take.state = 'paused'; stopFirst('paused'); tell(); };
  app.resume = () => { app.take.state = 'recording'; tell(); };
  app.show = showing => { app.take.showing = showing; tell(); };
  app.finish = () => { app.take = null; stopFirst('finished'); tell(); };
  /** 锁屏、切走：手机自己先停，不等页面。回来时再说一次状态。 */
  app.background = () => { stopFirst('background'); app.foreground = false; };
  app.back = () => { app.foreground = true; tell(); };
  app.stall = () => stopFirst('stalled');
  window.HaoduoyuVoicePort = { postMessage: receive };
  window.HaoduoyuApp = Object.freeze({ version: cloud ? '5.4.0' : '5.3.9', nativeLecture: true, ...(cloud ? { cloudCaptions: 1 } : {}) });
  return app;
}
/** 合成的「说话」：说 talk 毫秒、停 rest 毫秒，一直循环。 */
export function talking(talk = 3000, rest = 800) {
  return (at, count) => {
    const samples = new Int16Array(count);
    for (let i = 0; i < count; i++) {
      const ms = (at + i) / 16 % (talk + rest);
      // 音节之间也会低下去，和真的说话一样。
      if (ms < talk) samples[i] = 6000 * Math.sin((at + i) / 9) * (ms % 300 < 220 ? 1 : 0.02);
    }
    return samples;
  };
}
