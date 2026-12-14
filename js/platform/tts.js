// speechSynthesis wrapper. onStart/onEnd let the app mute the microphone meanwhile.
import { pickVoice, clampRate } from '../core/voices.js';

// Voice choices from settings, shared by every speaker: { voices: { 'zh-CN': voiceURI }, rate: 1 }
let prefs = { voices: {}, rate: 1 };
export const setVoicePrefs = (p) => { prefs = { voices: { ...p?.voices }, rate: clampRate(p?.rate) }; };
export const availableVoices = () => globalThis.speechSynthesis?.getVoices?.() ?? [];

export function createSpeaker({ onStart, onEnd }) {
  const synth = globalThis.speechSynthesis;
  let current = null;

  function done(utterance) {
    if (current !== utterance) return;
    current = null;
    onEnd();
  }

  return {
    available: !!synth,
    speak(text, lang = 'ko-KR') {
      if (!synth || !text) return;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang;
      const voice = pickVoice(availableVoices(), lang, prefs.voices[lang]);
      if (voice) { try { u.voice = voice; } catch { /* unusable voice object: device default */ } }
      u.rate = prefs.rate;
      u.onend = () => done(u);
      u.onerror = () => done(u);
      current = u;
      onStart();
      synth.speak(u);
    },
    stop() {
      if (!current) return;
      const u = current;
      synth.cancel();
      done(u);
    },
  };
}
