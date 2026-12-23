import { NativePcmQueue } from '../../public/native-record-pcm.js';

const RATE = 16000;
const MAX_DRAIN_MS = 1500;

function matchesFinishedAudio({totalSamples, chunks, durationMs}, samples, receivedChunks) {
  if (totalSamples !== undefined && totalSamples !== samples) return false;
  if (chunks !== undefined && chunks !== receivedChunks) return false;
  if (totalSamples !== undefined && chunks !== undefined) return true;
  // Older bridges measure wall time, including cold start and device clock drift.
  const toleranceMs = 300 + durationMs * 350 / 1e6 + 1; // allow millisecond rounding
  return Number.isFinite(durationMs) && durationMs > 0 && Math.abs(samples / RATE * 1000 - durationMs) <= toleranceMs;
}

/** 手机交来的 16 位单声道小端 PCM（base64）换成 -1..1 的小数。 */
export function decodePcm16(pcm16) {
  const raw = atob(pcm16);
  if (!raw.length || raw.length % 2) throw new Error('Invalid PCM chunk');
  const block = new Float32Array(raw.length / 2);
  for (let i = 0; i < block.length; i++) {
    const n = raw.charCodeAt(2 * i) | raw.charCodeAt(2 * i + 1) << 8;
    block[i] = (n >= 32768 ? n - 65536 : n) / 32768;
  }
  return block;
}

export function nativePcmStream(onStateChange) {
  const context = new AudioContext({ sampleRate: RATE });
  context.onstatechange = onStateChange;
  const destination = context.createMediaStreamDestination();
  destination.channelCount = 1;
  let node, write, ready = false, closed = false, nextSeq = 0, samples = 0, rendered = 0, drain;
  const pending = [];
  function consumed(count) {
    rendered += count;
    if (rendered === samples) drain?.();
  }
  function flush() {
    if (ready && write) while (pending.length) write(pending.shift());
  }
  return {
    stream: destination.stream,
    get running() { return context.state === 'running'; },
    get backlogMs() { return (samples - rendered) * 1000 / RATE; },
    get canDrain() { return this.running && this.backlogMs <= MAX_DRAIN_MS; },
    resume() { if (context.state === 'suspended') void context.resume().catch(() => {}); },
    async attach() {
      if (context.audioWorklet) {
        try {
          const version = document.querySelector('meta[name="haoduoyu-shell-version"]')?.content;
          const worklet = '/native-record-pcm.js' + (version ? '?__shell=' + encodeURIComponent(version) : '');
          await context.audioWorklet.addModule(worklet);
          if (closed) return;
          node = new AudioWorkletNode(context, 'haoduoyu-native-pcm', {numberOfInputs:0, numberOfOutputs:1, outputChannelCount:[1]});
          node.port.onmessage = ({data}) => consumed(data);
          write = block => node.port.postMessage(block, [block.buffer]);
        } catch { /* Older WebViews can use the same PCM queue on the main thread. */ }
      }
      if (closed) return;
      if (!node) {
        const queue = new NativePcmQueue();
        node = context.createScriptProcessor(1024, 0, 1);
        node.onaudioprocess = event => consumed(queue.read(event.outputBuffer.getChannelData(0)));
        write = block => queue.blocks.push(block);
      }
      node.connect(destination);
      flush();
    },
    play() { ready = true; flush(); },
    push({seq, sampleRate, pcm16}) {
      if (closed || seq !== nextSeq || sampleRate !== RATE || typeof pcm16 !== 'string' || pcm16.length > 2 * RATE)
        throw new Error('Invalid PCM chunk');
      const block = decodePcm16(pcm16);
      if (samples - rendered + block.length > RATE * 10) throw new Error('PCM stream interrupted');
      nextSeq++;
      this.add(block);
    },
    /** 已经换算好的一小段。积压多少由调用的人看着。 */
    add(block) {
      if (closed) return;
      samples += block.length;
      pending.push(block);
      flush();
    },
    async complete(event) {
      if (!ready || closed || !samples || !this.canDrain || !matchesFinishedAudio(event, samples, nextSeq)) return false;
      if (rendered < samples) await new Promise(resolve => {
        const timer = setTimeout(resolve, Math.ceil(this.backlogMs) + 100);
        drain = () => { clearTimeout(timer); resolve(); };
      });
      return !closed && rendered === samples;
    },
    close() {
      if (closed) return;
      closed = true;
      context.onstatechange = null;
      pending.length = 0;
      drain?.();
      node?.disconnect();
      node?.port?.close();
      destination.stream.getTracks().forEach(track => track.stop());
      void context.close().catch(() => {});
    },
  };
}
