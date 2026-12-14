// Collects ~40 ms blocks of mono samples and posts them to the main thread.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(Math.round(sampleRate * 0.04));
    this.at = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.buffer[this.at++] = channel[i];
      if (this.at === this.buffer.length) {
        this.port.postMessage(this.buffer.slice());
        this.at = 0;
      }
    }
    return true;
  }
}

registerProcessor('capture', Capture);
