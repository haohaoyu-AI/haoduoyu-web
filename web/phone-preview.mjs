// First words only. Reuse the page's existing microphone stream. No second getUserMedia,
// no new network request, and no pathway from this scratch text to the saved transcript.
export function startPhonePreview(stream, show) {
  if (!window.HaoduoyuApp?.localPreview || !window.HaoduoyuVoicePort?.postMessage) return;
  let context, source, processor, timeout, id;
  function send(action, pcm) {
    window.HaoduoyuVoicePort.postMessage(JSON.stringify({ type: 'preview', id, action, pcm }));
  }
  function stop() {
    if (!id) return;
    clearTimeout(timeout);
    try { send('stop'); } catch {}
    id = '';
    if (processor) processor.onaudioprocess = null;
    try { processor?.disconnect(); source?.disconnect(); void context?.close().catch(() => {}); } catch {}
    if (window.__haoduoyuPreview === receive) delete window.__haoduoyuPreview;
  }
  function receive(result) {
    if (!id || result.id !== id) return;
    if (result.text) show(result.text);
    if (result.end) stop();
  }
  try {
    id = crypto.randomUUID();
    context = new AudioContext({ sampleRate: 16000 });
    if (context.sampleRate !== 16000) { stop(); return; }
    source = context.createMediaStreamSource(stream);
    processor = context.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = event => {
      if (!id) return;
      try {
        const samples = event.inputBuffer.getChannelData(0);
        const pcm = new Int16Array(samples.length);
        for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, samples[i] * 32768));
        send('audio', btoa(String.fromCharCode(...new Uint8Array(pcm.buffer))));
      } catch { stop(); }
    };
    window.__haoduoyuPreview = receive;
    send('start');
    source.connect(processor);
    processor.connect(context.destination);
    timeout = setTimeout(stop, 15000);
    return stop;
  } catch { stop(); }
}
