// Small UI sounds made with Web Audio (no files, works offline).
let ctx = null;

const TUNES = {
  add: [[660, 0, .09], [880, .09, .14]],            // rising two-note: saved
  ready: [[523, 0, .08], [659, .08, .08], [784, .16, .16]], // arpeggio: translation arrived
  delete: [[440, 0, .08], [330, .08, .12]],         // falling: removed
  error: [[220, 0, .18]],
};

export function playSfx(kind, enabled = true) {
  if (!enabled) return;
  const Ctx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  const tune = TUNES[kind];
  if (!Ctx || !tune) return;
  try {
    ctx ??= new Ctx();
    ctx.resume?.();
    const t0 = ctx.currentTime + 0.01;
    for (const [freq, at, len] of tune) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + at);
      gain.gain.exponentialRampToValueAtTime(0.18, t0 + at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + at);
      osc.stop(t0 + at + len + 0.02);
    }
  } catch { /* no audio output: silently skip */ }
}
