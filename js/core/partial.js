// Translates what is being said while it is still being said.
// Feed it the live (interim) text; it keeps at most one request in flight, waits `gapMs` between
// requests and always translates the newest text. Results of stale requests are dropped. No DOM.

export function createPartialRunner({
  translate, onResult, onClear = () => {}, gapMs = 600, minChars = 2,
  now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let pending = null; // { text, side } waiting for its turn
  let lastText = '';  // newest text already requested
  let startedAt = -Infinity;
  let busy = false;
  let timer = null;
  let seq = 0;
  let ctl = null;

  function pump() {
    clearTimer(timer);
    timer = null;
    if (busy || !pending) return;
    const wait = startedAt + gapMs - now();
    if (wait > 0) { timer = setTimer(pump, wait); return; }
    const { text, side } = pending;
    pending = null;
    lastText = text;
    startedAt = now();
    busy = true;
    const mine = seq;
    ctl = new AbortController();
    Promise.resolve()
      .then(() => translate(text, side, ctl.signal))
      .then((translation) => { if (mine === seq && translation) onResult(translation, text, side); })
      .catch(() => {}) // a failed preview must never disturb the real translation
      .finally(() => { busy = false; pump(); });
  }

  return {
    update(text, side) {
      const t = String(text ?? '').trim();
      if (t.length < minChars) return;
      if (t === lastText) return;
      pending = { text: t, side };
      pump();
    },
    /** The sentence ended (or listening stopped): forget everything and drop any answer still on its way. */
    cancel() {
      seq++;
      pending = null;
      lastText = '';
      clearTimer(timer);
      timer = null;
      ctl?.abort();
      ctl = null;
      busy = false;
      onClear();
    },
  };
}
