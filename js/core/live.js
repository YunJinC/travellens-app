// Gemini Live translation (gemini-4-live-translate): messages and turn assembly. Pure, no DOM.
// The model translates everything it hears INTO one target language and stays silent when the speech is
// already in that language. A two-way conversation therefore runs two sessions on the same microphone:
//   target = Korean          -> the partner's speech, heard in Korean   (direction 'partner')
//   target = partner language -> my Korean speech, said in their language (direction 'me')
import { glossaryHint } from './interpreter.js';

export const LIVE_MODEL = 'gemini-4-live-translate';
export const LIVE_ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const CODES = {
  'ko-KR': 'ko', 'en-US': 'en', 'ja-JP': 'ja', 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', 'es-ES': 'es',
  'fr-FR': 'fr', 'de-DE': 'de', 'it-IT': 'it', 'vi-VN': 'vi', 'th-TH': 'th', 'id-ID': 'id',
};

/** BCP-47 tag used by the app ('ja-JP') -> code the Live translation API expects ('ja'). */
export function liveCode(tag) {
  return CODES[tag] ?? String(tag).split('-')[0];
}

export function liveSetup({ target, glossary = '' }) {
  const hint = glossaryHint(glossary).trim();
  const setup = {
    model: `models/${LIVE_MODEL}`,
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    generationConfig: {
      responseModalities: ['AUDIO'],
      translationConfig: { targetLanguageCode: target, echoTargetLanguage: false },
    },
  };
  if (hint) setup.systemInstruction = { parts: [{ text: `Live interpreting for a traveller. Keep names, numbers, prices and addresses exact. ${hint}` }] };
  return { setup };
}

/** Little-endian 16-bit PCM bytes from float samples in -1..1. */
export function pcm16Bytes(samples) {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return out;
}

/** One server message -> { setupComplete, inText, outText, audio: [base64], turnComplete, goAway }. */
export function parseLiveMessage(msg) {
  const sc = msg?.serverContent ?? {};
  const audio = [];
  for (const part of sc.modelTurn?.parts ?? []) {
    if (part.inlineData?.data) audio.push(part.inlineData.data);
  }
  return {
    setupComplete: msg?.setupComplete !== undefined,
    inText: String(sc.inputTranscription?.text ?? ''),
    outText: String(sc.outputTranscription?.text ?? ''),
    audio,
    turnComplete: !!(sc.turnComplete || sc.generationComplete),
    goAway: msg?.goAway ?? null,
  };
}

/**
 * Builds turns out of transcript pieces, per direction. A turn is shown as soon as the first translated
 * words arrive and grows while they stream in; it is closed by turnComplete or after `idleMs` of quiet.
 * Transcripts without any translation (the session whose target language was just spoken) are dropped.
 */
export function createLiveTurns({ onUpdate, idleMs = 1500, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const state = {};
  const get = (dir) => (state[dir] ??= { inText: '', outText: '', timer: null });

  function close(dir) {
    const s = get(dir);
    clearTimer(s.timer);
    s.timer = null;
    if (s.outText.trim()) onUpdate(dir, s.inText.trim(), s.outText.trim(), true);
    s.inText = '';
    s.outText = '';
  }

  return {
    feed(dir, { inText = '', outText = '', turnComplete = false }) {
      const s = get(dir);
      if (inText || outText) {
        s.inText += inText;
        s.outText += outText;
        if (s.outText.trim()) onUpdate(dir, s.inText.trim(), s.outText.trim(), false);
        clearTimer(s.timer);
        s.timer = setTimer(() => close(dir), idleMs);
      }
      if (turnComplete) close(dir);
    },
    closeAll() { for (const dir of Object.keys(state)) close(dir); },
  };
}
