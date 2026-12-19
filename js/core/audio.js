// Utterance segmentation and WAV encoding for the "LLM audio" mode. Pure, no DOM.

export function rms(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / (frame.length || 1));
}

/**
 * Energy-based voice activity detector. Feed mono Float32 frames with push();
 * onUtterance(samples) fires once per utterance.
 */
export function createSegmenter({
  sampleRate, onUtterance,
  minThreshold = 0.015, ratio = 3,
  silenceMs = 650, minSpeechMs = 350, maxMs = 20000, prerollMs = 300,
}) {
  const ms = (n) => (n / sampleRate) * 1000;
  let noise = minThreshold / ratio;
  let preroll = [];
  let prerollLen = 0;
  let chunks = null;
  let len = 0;
  let voiced = 0;
  let quiet = 0;

  function reset() {
    chunks = null;
    len = 0;
    voiced = 0;
    quiet = 0;
    preroll = [];
    prerollLen = 0;
  }

  function emit() {
    if (voiced >= minSpeechMs) {
      const out = new Float32Array(len);
      let at = 0;
      for (const c of chunks) { out.set(c, at); at += c.length; }
      onUtterance(out);
    }
    reset();
  }

  return {
    reset,
    get active() { return chunks !== null; },
    push(input) {
      const frame = Float32Array.from(input); // the caller may reuse its buffer
      const level = rms(frame);
      const loud = level > Math.max(minThreshold, noise * ratio);
      if (!chunks) {
        if (!loud) {
          noise = noise * 0.95 + level * 0.05;
          preroll.push(frame);
          prerollLen += frame.length;
          while (preroll.length > 1 && ms(prerollLen - preroll[0].length) >= prerollMs) prerollLen -= preroll.shift().length;
          return;
        }
        chunks = [...preroll];
        len = prerollLen;
        preroll = [];
        prerollLen = 0;
      }
      chunks.push(frame);
      len += frame.length;
      if (loud) {
        voiced += ms(frame.length);
        quiet = 0;
      } else {
        quiet += ms(frame.length);
      }
      if (quiet >= silenceMs || ms(len) >= maxMs) emit();
    },
  };
}

export function downsample(samples, fromRate, toRate = 16000) {
  if (fromRate <= toRate) return samples;
  const step = fromRate / toRate;
  const out = new Float32Array(Math.floor(samples.length / step));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * step);
    const b = Math.min(samples.length, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = a; j < b; j++) sum += samples[j];
    out[i] = sum / (b - a);
  }
  return out;
}

/** 16-bit mono PCM WAV. */
export function encodeWav(samples, sampleRate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Uint8Array(view.buffer);
}

export function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
