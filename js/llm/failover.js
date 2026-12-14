// Tries the chosen AI service first and quietly moves on to the next one that has a key
// when it cannot be reached (blocked network, outage, bad key, quota). No DOM, no storage.
import { LlmError } from './adapters.js';

/**
 * candidates: createClient() results, preferred one first.
 * state: shared object that remembers which fallback worked, so later calls do not wait for the dead one again.
 */
export function createFailoverClient({ candidates, state = {}, onSwitch, firstTimeoutMs = 25000, retryPrimaryMs = 300000, now = Date.now }) {
  const primary = candidates[0];

  function ordered() {
    if (state.use && now() < state.until) {
      const pick = candidates.find((c) => c.provider === state.use);
      if (pick) return [pick, ...candidates.filter((c) => c !== pick)];
    }
    return candidates;
  }

  return {
    provider: primary.provider,
    model: primary.model,
    supportsAudio: primary.supportsAudio,
    audioSupported: () => primary.audioSupported(),
    listModels: (opts) => primary.listModels(opts),

    async generate(opts = {}) {
      let list = ordered();
      if (opts.audio) {
        const hear = list.filter((c) => c.supportsAudio);
        if (hear.length) list = hear;
      }
      let firstError = null;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const last = i === list.length - 1;
        const ctl = new AbortController();
        let timedOut = false;
        const onAbort = () => ctl.abort();
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        if (opts.signal?.aborted) ctl.abort();
        const timer = last ? null : setTimeout(() => { timedOut = true; ctl.abort(); }, firstTimeoutMs);
        try {
          const out = await c.generate({ ...opts, signal: ctl.signal });
          if (c === primary) { state.use = null; } else if (state.use !== c.provider) {
            state.use = c.provider;
            state.until = now() + retryPrimaryMs;
            onSwitch?.(c, firstError);
          }
          return out;
        } catch (e) {
          if (opts.signal?.aborted) throw e;
          const err = timedOut ? new LlmError('응답이 없습니다 (네트워크 확인)', { kind: 'timeout' }) : e;
          if (!(err instanceof LlmError) || err.kind === 'refusal' || err.kind === 'empty') throw err;
          firstError ??= err;
        } finally {
          clearTimeout(timer);
          opts.signal?.removeEventListener('abort', onAbort);
        }
      }
      throw firstError;
    },
  };
}
