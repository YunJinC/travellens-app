// Continuous listening on top of the Web Speech API.
// One recognition session per utterance, restarted automatically (continuous=true
// duplicates results on Android Chrome). Each result is tagged with the side whose
// language that session was started with.

const FATAL = {
  'not-allowed': '마이크 권한이 필요합니다',
  'service-not-allowed': '이 브라우저에서 음성 인식을 쓸 수 없습니다',
  'language-not-supported': '선택한 언어의 음성 인식을 지원하지 않습니다',
  'audio-capture': '마이크를 찾을 수 없습니다',
};

export function createSpeechListener({
  Recognition, getSide, onInterim = () => {}, onFinal, onError,
  setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let wanted = false;
  let paused = false;
  let rec = null;
  let timer = null;
  let failures = 0;

  function schedule(delay) {
    clearTimer(timer);
    timer = setTimer(open, delay);
  }

  function open() {
    if (!wanted || paused || rec) return;
    const side = getSide(); // { speaker, lang }
    const r = new Recognition();
    rec = r;
    r.lang = side.lang;
    r.continuous = false;
    r.interimResults = true;
    let failed = false;
    r.onresult = (event) => {
      if (rec !== r) return;
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result[0].transcript.trim();
        if (!result.isFinal) interim += text;
        else if (text) { failures = 0; onFinal(text, side); }
      }
      onInterim(interim, side);
    };
    r.onerror = (event) => {
      if (rec !== r) return;
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      failed = true;
      if (FATAL[event.error]) {
        stop();
        onError(FATAL[event.error], true);
      } else if (++failures > 3) {
        stop();
        onError(`음성 인식 연결 실패 (${event.error})`, true);
      } else {
        onError(`음성 인식 재시도 중 (${event.error})`, false);
      }
    };
    r.onend = () => {
      if (rec !== r) return;
      rec = null;
      onInterim('', side);
      schedule(failed ? 750 * 2 ** (failures - 1) : 250);
    };
    try {
      r.start();
    } catch {
      rec = null;
      if (++failures > 3) { stop(); onError('음성 인식을 시작할 수 없습니다', true); }
      else schedule(750);
    }
  }

  function abort() {
    clearTimer(timer);
    const r = rec;
    rec = null;
    r?.abort();
  }

  function stop() {
    wanted = false;
    abort();
  }

  return {
    start() { wanted = true; paused = false; failures = 0; open(); },
    stop,
    /** The side or language changed: finish the current utterance, then reopen. */
    refresh() {
      if (rec) rec.stop();
      else if (wanted && !paused) schedule(0);
    },
    /** Stop hearing ourselves while text-to-speech plays. */
    pause() { paused = true; abort(); },
    resume() { if (!paused) return; paused = false; open(); },
    get listening() { return wanted; },
  };
}
