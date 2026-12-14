// speechSynthesis wrapper. onStart/onEnd let the app mute the microphone meanwhile.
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
