// Settings and API keys in localStorage (phase 2 moves keys into Android Keystore).
const KEY = 'travellens.settings.v1';

const DEFAULTS = {
  provider: 'gemini',
  keys: {},      // per provider
  models: {},    // per provider
  favorites: [], // quick-switch list: 'provider|model'
  partner: 'en-US',
  engine: 'webspeech', // 'webspeech' | 'audio'
  tts: true,
  partial: true, // translate while speaking (Gemini only)
  glossary: '', // "마운자로 = Mounjaro" per line
  flipTop: true,
  voices: {}, // language tag -> speechSynthesis voiceURI (empty = device default)
  rate: 1,    // speech speed
};

export function loadSettings(storage = globalThis.localStorage) {
  let saved = {};
  try {
    saved = JSON.parse(storage.getItem(KEY)) ?? {};
  } catch { /* unreadable or blocked storage: use defaults */ }
  return { ...DEFAULTS, ...saved, keys: { ...saved.keys }, models: { ...saved.models }, favorites: [...(saved.favorites ?? [])] };
}

export function saveSettings(settings, storage = globalThis.localStorage) {
  try {
    storage.setItem(KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
