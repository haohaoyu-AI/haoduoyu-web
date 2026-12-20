// 盯着麦克风是不是真有声音进来。只看，不碰录音。
// 锁屏、切走、来电话时，手机多半不报错，只是给一串全是 0 的声音；真麦克风再安静也有一点底噪，不会一直是 0。
const SAMPLE_MS = 100, ZERO_HERE_MS = 8000, ZERO_AWAY_MS = 3000, NO_DATA_MS = 4000;

export function watchMicrophone(stream) {
  const track = stream?.getAudioTracks?.()[0];
  let context = null, timer = 0, zeroSince = 0, heard = false, voicedMs = 0;
  try {
    context = new (window.AudioContext || window.webkitAudioContext)();
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    timer = setInterval(() => {
      if (context.state !== 'running') { zeroSince = 0; return; } // 量不了就不下结论
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const value of samples) energy += value * value;
      if (energy / samples.length >= 0.0056 ** 2) voicedMs += SAMPLE_MS;
      if (samples.some(value => value !== 0)) { heard = true; zeroSince = 0; }
      else zeroSince ||= Date.now();
    }, SAMPLE_MS);
  } catch { /* 这台设备量不了音量：只看麦克风自己报的状态 */ }
  const measuring = () => context?.state === 'running';
  const ended = () => track?.readyState === 'ended';
  return {
    /** 现在有声音进来。 */
    live: () => !ended() && !track?.muted && (!measuring() || heard && !zeroSince),
    /** 声音断了的原因，没断就是空。dataAt：录音机上一次交出音频的时间。 */
    problem(dataAt, now = Date.now()) {
      if (ended()) return 'ended';
      if (track?.muted) return 'muted';
      if (measuring() && zeroSince && now - zeroSince >= (document.hidden ? ZERO_AWAY_MS : ZERO_HERE_MS)) return 'silent';
      return now - dataAt >= NO_DATA_MS ? 'stalled' : '';
    },
    silentSince: () => zeroSince,
    voicedMs: () => voicedMs,
    /** 声音那边自己的钟，量不了就是空。页面卡住时它照走，整个应用被冻住时它也停。 */
    audioMs: () => measuring() ? context.currentTime * 1000 : null,
    stop() { clearInterval(timer); void context?.close?.().catch(() => {}); },
  };
}

const LOST_TEXT = {
  muted: ['声音被系统打断了，已停表', '可能是来电话，或别的应用占着麦克风。恢复后会自己接着录，也可以点「继续」。'],
  silent: ['没有声音进来，已停表', '可能是锁屏、切走了，或别的应用占着麦克风。恢复后会自己接着录，也可以点「继续」。'],
  stalled: ['录音停住了，已停表', '前面录的都在。点「继续」接着录。'],
  ended: ['麦克风断开了，已停表', '前面录的都在。点「继续」接着录。'],
};
/** 录音面板上那两行：大字说现在是什么状态，小字说该怎么办。 */
export function takeStatus(take, missed = '') {
  if (take.opening) return Date.now() - take.openedAt < 4000 ? ['正在打开麦克风…', '先别说，数字开始走了再说。']
    : ['还没有声音进来', '说句话试试，数字走起来就是录上了。一直不走，看看是不是别的应用占着麦克风。'];
  if (take.lost) return LOST_TEXT[take.lost];
  if (take.pausedAt) return ['已暂停', '点「继续」接着录。'];
  const where = take.storeFull ? '这台设备存不下了，请尽快结束，录好的才传得上去。'
    : take.offline ? '网站还没连上，先存在这台设备里，连上后自动补传。请保持屏幕亮着。' : '网页录音时请保持屏幕亮着、别切到别的应用。';
  // 点一下就录的（pick）：还没选种类，只存手机，录完再选。第一块真写进手机以后才说「已存到手机」。
  if (take.mode === 'pick') {
    const gap = missed ? `中间约 ${missed}没录上。` : '';
    if (take.storeFull) return ['手机空间不够，先别关', gap + '录的声音先留在这个页面里。腾出点手机空间会再存；录完选好种类，也会直接传上去。'];
    return [take.storedOnce ? '已存到手机' : '正在录音', gap + '不用先选种类，录完再选。请保持屏幕亮着、别切到别的应用。'];
  }
  return [take.mode === 'note' || take.storeFull ? '正在录音' : '边录边存', (missed ? `中间约 ${missed}没录上。` : '') + where];
}
