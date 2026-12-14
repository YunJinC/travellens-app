// Continuous microphone capture for the "LLM audio" mode: cuts utterances and hands out WAV.
import { createSegmenter, downsample, encodeWav, toBase64 } from '../core/audio.js';

export function createMicListener({ onUtterance, onSpeaking = () => {} }) {
  let stream = null;
  let context = null;
  let paused = false;
  let generation = 0;

  function release() {
    stream?.getTracks().forEach((t) => t.stop());
    context?.close().catch(() => {});
    stream = null;
    context = null;
  }

  return {
    async start() {
      const mine = ++generation;
      release();
      paused = false;
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (mine !== generation) { s.getTracks().forEach((t) => t.stop()); return; }
      stream = s;
      context = new AudioContext();
      await context.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
      if (mine !== generation) return;
      const sampleRate = context.sampleRate;
      const segmenter = createSegmenter({
        sampleRate,
        onUtterance(samples) {
          const wav = encodeWav(downsample(samples, sampleRate), Math.min(sampleRate, 16000));
          onUtterance({ mimeType: 'audio/wav', data: toBase64(wav) });
        },
      });
      const node = new AudioWorkletNode(context, 'capture', { numberOfOutputs: 0 });
      node.port.onmessage = (event) => {
        if (mine !== generation) return;
        if (paused) segmenter.reset();
        else segmenter.push(event.data);
        onSpeaking(segmenter.active);
      };
      context.createMediaStreamSource(stream).connect(node);
      await context.resume();
    },
    stop() { generation++; release(); onSpeaking(false); },
    pause() { paused = true; },
    resume() { paused = false; },
  };
}
