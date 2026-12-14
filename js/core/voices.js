// Choosing a speech-synthesis voice per language. Pure functions over the browser's voice list.
const norm = (lang) => String(lang ?? '').replace('_', '-').toLowerCase();

/** Voices usable for a language tag: same region first (zh-CN), then the same language (zh-*). */
export function voicesFor(voices, tag) {
  const t = norm(tag);
  const base = t.split('-')[0];
  const exact = voices.filter((v) => norm(v.lang) === t);
  const rest = voices.filter((v) => norm(v.lang).split('-')[0] === base && norm(v.lang) !== t);
  return [...exact, ...rest];
}

/** The saved voice if it still exists and fits the language, else null (browser default). */
export function pickVoice(voices, tag, voiceURI) {
  if (!voiceURI) return null;
  return voicesFor(voices, tag).find((v) => v.voiceURI === voiceURI) ?? null;
}

export const clampRate = (r) => Math.min(1.5, Math.max(0.6, Number.isFinite(+r) && +r > 0 ? +r : 1));

/** Short hint for a voice in a list: name plus whether it works offline. */
export const voiceLabel = (v) => `${v.name}${v.localService ? '' : ' (온라인)'}`;
