import { NativePcmQueue } from '../../public/native-record-pcm.js';

const RATE = 16000;

export function nativePcmStream() {
  const context = new AudioContext({ sampleRate: RATE });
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
    resume() { if (context.state === 'suspended') void context.resume().catch(() => {}); },
    async attach() {
      if (context.audioWorklet) {
        try {
          await context.audioWorklet.addModule('/native-record-pcm.js');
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
      const raw = atob(pcm16);
      if (!raw.length || raw.length % 2 || samples - rendered + raw.length / 2 > RATE * 10) throw new Error('PCM stream interrupted');
      const block = new Float32Array(raw.length / 2);
      for (let i = 0; i < block.length; i++) {
        const n = raw.charCodeAt(2 * i) | raw.charCodeAt(2 * i + 1) << 8;
        block[i] = (n >= 32768 ? n - 65536 : n) / 32768;
      }
      nextSeq++;
      samples += block.length;
      pending.push(block);
      flush();
    },
    async complete(duration) {
      if (!ready || closed || !samples || !Number.isFinite(duration) || Math.abs(samples / RATE * 1000 - duration) > 200) return false;
      if (rendered < samples) await new Promise(resolve => {
        const timer = setTimeout(resolve, 2000);
        drain = () => { clearTimeout(timer); resolve(); };
      });
      return !closed && rendered === samples;
    },
    close() {
      if (closed) return;
      closed = true;
      pending.length = 0;
      drain?.();
      node?.disconnect();
      node?.port?.close();
      destination.stream.getTracks().forEach(track => track.stop());
      void context.close().catch(() => {});
    },
  };
}
