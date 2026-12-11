import { SILENCE_RMS } from '../shared/recording-level.mjs';

function rmsOf(samples, start, end) {
  let energy = 0;
  for (let i = start; i < end; i++) energy += samples[i] * samples[i];
  return Math.min(1, Math.sqrt(energy / (end - start)));
}

// 录音时从同一个麦克风取样。一旦听到声音就够了，安静时停录后核对整段，
// 避免暂停、切后台或定时器漏采把中间很短的一句话也当成静音。
export function monitorRecording(recorder) {
  let context, timer, peak = 0;
  try {
    context = new (window.AudioContext || window.webkitAudioContext)();
    const source = context.createMediaStreamSource(recorder.stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    timer = setInterval(() => {
      if (recorder.state !== 'recording' || context.state !== 'running' || peak >= SILENCE_RMS) return;
      analyser.getFloatTimeDomainData(samples);
      peak = Math.max(peak, rmsOf(samples, 0, samples.length));
    }, 50);
  } catch { /* 浏览器也可以在分段结束后读取整段音量。 */ }
  return () => {
    clearInterval(timer);
    void context?.close().catch(() => {});
    return peak >= SILENCE_RMS ? peak : null;
  };
}

export async function recordingActivity(blob) {
  const Decoder = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const decoder = new Decoder(1, 1, 8000);
  const audio = await decoder.decodeAudioData(await blob.arrayBuffer());
  const windowSize = Math.round(audio.sampleRate * 0.05);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  let peak = 0, voicedMs = 0, endMs = 0;
  for (let i = 0; i < channels[0].length; i += windowSize) {
    const end = Math.min(i + windowSize, channels[0].length);
    const rms = Math.max(...channels.map(samples => rmsOf(samples, i, end)));
    peak = Math.max(peak, rms);
    if (rms >= 0.0056) {
      voicedMs += (end - i) * 1000 / audio.sampleRate;
      endMs = end * 1000 / audio.sampleRate;
    }
  }
  return { peak, voicedMs: Math.round(voicedMs), endMs: Math.round(endMs) };
}

export async function recordingLevel(blob) {
  return (await recordingActivity(blob)).peak;
}
