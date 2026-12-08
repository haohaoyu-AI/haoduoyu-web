// Shared by the audio render thread and the ScriptProcessor fallback.
export class NativePcmQueue {
  blocks = [];
  offset = 0;
  read(output) {
    let written = 0, completed = 0;
    while (this.blocks.length && written < output.length) {
      const block = this.blocks[0], size = Math.min(output.length - written, block.length - this.offset);
      output.set(block.subarray(this.offset, this.offset + size), written);
      written += size;
      this.offset += size;
      if (this.offset === block.length) {
        completed += block.length;
        this.blocks.shift();
        this.offset = 0;
      }
    }
    output.fill(0, written);
    return completed;
  }
}

if (typeof registerProcessor === 'function') {
  class NativePcmProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.queue = new NativePcmQueue();
      this.port.onmessage = ({data}) => this.queue.blocks.push(data);
    }
    process(_inputs, outputs) {
      const completed = this.queue.read(outputs[0][0]);
      if (completed) this.port.postMessage(completed);
      return true;
    }
  }
  registerProcessor('haoduoyu-native-pcm', NativePcmProcessor);
}
