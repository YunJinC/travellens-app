// Real-time two-way interpreting on Gemini Live translation: microphone -> two WebSocket sessions -> turns + voice.
import { LIVE_ENDPOINT, liveCode, liveSetup, parseLiveMessage, createLiveTurns, pcm16Bytes } from '../core/live.js';
import { downsample, toBase64 } from '../core/audio.js';

const CHUNK = 1600; // 100 ms of 16 kHz audio, as the API recommends
const SILENCE = toBase64(new Uint8Array(CHUNK * 2)); // sent instead of the mic while translated audio plays (no feedback loop)
const MAX_RECONNECTS = 3;

function closeMessage(code, reason) {
  if (code === 1011 || /quota|exhaust|rate|limit|429/i.test(reason)) return `실시간 통역 사용 한도에 걸렸을 수 있습니다 (코드 ${code}${reason ? `: ${reason.slice(0, 120)}` : ''}). 잠시 뒤 다시 시작하세요`;
  if (code === 1008 && /inactiv/i.test(reason)) return '실시간 통역: 오래 말이 없어 연결이 끊겼습니다. 다시 시작하세요';
  if (code === 1008 || code === 1007 || code === 4001 || code === 4003) return `실시간 통역 연결이 거부됐습니다${reason ? ` — ${reason.slice(0, 140)}` : ''}`;
  return `실시간 통역 연결이 끊겼습니다${reason ? ` — ${reason.slice(0, 140)}` : ''}`;
}

/** Microphone as 16 kHz 16-bit PCM chunks (base64) of 100 ms. */
export function createLiveMic({ onChunk }) {
  let stream = null;
  let context = null;
  let generation = 0;
  return {
    async start() {
      const mine = ++generation;
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (mine !== generation) { s.getTracks().forEach((t) => t.stop()); return; }
      stream = s;
      context = new AudioContext();
      await context.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
      if (mine !== generation) return;
      const rate = context.sampleRate;
      let pending = new Float32Array(0);
      const node = new AudioWorkletNode(context, 'capture', { numberOfOutputs: 0 });
      node.port.onmessage = (event) => {
        if (mine !== generation) return;
        const small = downsample(event.data, rate);
        const joined = new Float32Array(pending.length + small.length);
        joined.set(pending);
        joined.set(small, pending.length);
        let at = 0;
        while (joined.length - at >= CHUNK) {
          onChunk(toBase64(pcm16Bytes(joined.subarray(at, at + CHUNK))));
          at += CHUNK;
        }
        pending = joined.slice(at);
      };
      context.createMediaStreamSource(stream).connect(node);
      await context.resume();
    },
    stop() {
      generation++;
      stream?.getTracks().forEach((t) => t.stop());
      context?.close().catch(() => {});
      stream = null;
      context = null;
    },
  };
}

/** Plays the 24 kHz 16-bit PCM audio the model returns, back to back. */
export function createLivePlayer() {
  let context = null;
  let next = 0;
  return {
    start() { context = new AudioContext({ sampleRate: 24000 }); next = 0; void context.resume(); },
    stop() { context?.close().catch(() => {}); context = null; },
    play(base64) {
      if (!context) return;
      const bin = atob(base64);
      const n = Math.floor(bin.length / 2);
      if (!n) return;
      // The model sends audio faster than real time. Skip what would play more than 1.5 s late: a long queue keeps the microphone muted and the user's own speech is lost.
      if (next - context.currentTime > 1.5) return;
      const buf = context.createBuffer(1, n, 24000);
      const data = buf.getChannelData(0);
      for (let i = 0; i < n; i++) {
        const v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
        data[i] = (v > 32767 ? v - 65536 : v) / 32768;
      }
      const src = context.createBufferSource();
      src.buffer = buf;
      src.connect(context.destination);
      next = Math.max(next, context.currentTime + 0.05);
      src.start(next);
      next += buf.duration;
    },
    /** true while audio is still queued (plus a short tail so the room echo has died away). */
    get busy() { return !!context && next + 0.15 > context.currentTime; },
  };
}

async function frameText(data) {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  return data.text(); // Blob
}

/**
 * getConfig() -> { apiKey, partnerTag, glossary, voice }.  Callbacks: onTurn(dir, original, translation, final),
 * onStatus(text), onFatal(text).  deps are injectable for tests.
 */
export function createLiveEngine({ getConfig, onTurn, onStatus = () => {}, onFatal = () => {}, deps = {} }) {
  const WS = deps.WebSocket ?? globalThis.WebSocket;
  const mic = (deps.createMic ?? createLiveMic)({ onChunk });
  const player = (deps.createPlayer ?? createLivePlayer)();
  let sessions = [];
  const handles = new Set(); // every socket opened, including ones still connecting
  let running = false;
  let muted = false;
  let cfg = null;
  const turns = createLiveTurns({ onUpdate: (...a) => onTurn(...a), idleMs: deps.idleMs ?? 1500 });

  function onChunk(b64) {
    if (!running) return;
    const quiet = muted || player.busy;
    for (const s of sessions) if (s.ws?.ready) s.ws.send(quiet ? SILENCE : b64);
  }

  function fail(s, ev) {
    const text = closeMessage(ev.code, ev.reason ?? '');
    if (!s.everReady || ev.code === 1008 || s.tries >= MAX_RECONNECTS) return onFatal(text);
    s.tries++;
    onStatus(`연결이 끊겨 다시 연결하는 중 (${s.tries}/${MAX_RECONNECTS}) — ${s.dir === 'me' ? '내 말' : '상대 말'} 쪽 세션, 코드 ${ev.code}${ev.reason ? `: ${String(ev.reason).slice(0, 100)}` : ''}`);
    setTimeout(() => { if (running) open(s); }, 500);
  }

  /** Opens one session. With `replacing` (server GoAway) the old one keeps working until the new one is ready. */
  function open(s, replacing = null) {
    const raw = new WS(`${LIVE_ENDPOINT}?key=${encodeURIComponent(cfg.apiKey)}`);
    const handle = {
      raw, ready: false, closing: false,
      send(b64) { raw.send(JSON.stringify({ realtimeInput: { audio: { data: b64, mimeType: 'audio/pcm;rate=16000' } } })); },
    };
    handles.add(handle);
    let queue = Promise.resolve(); // frames can arrive as Blobs: decode them in order
    raw.onopen = () => raw.send(JSON.stringify(liveSetup({ target: s.target, glossary: cfg.glossary })));
    raw.onmessage = (ev) => {
      queue = queue.then(async () => {
        let msg;
        try { msg = JSON.parse(await frameText(ev.data)); } catch { return; }
        const m = parseLiveMessage(msg);
        if (m.setupComplete) {
          handle.ready = true;
          s.everReady = true;
          s.tries = 0;
          s.renewing = false;
          if (replacing) { replacing.closing = true; replacing.raw.close(1000); }
          s.ws = handle;
          onStatus('');
          return;
        }
        if (m.goAway && !s.renewing) { s.renewing = true; open(s, s.ws); }
        if (cfg.voice) for (const a of m.audio) player.play(a);
        if (m.inText || m.outText || m.turnComplete) turns.feed(s.dir, m);
      });
    };
    raw.onerror = () => {};
    raw.onclose = (ev) => {
      handles.delete(handle);
      if (handle.closing || !running) return;
      if (s.ws === handle) s.ws = null;
      else if (replacing) { s.renewing = false; return; } // renewal failed: the old session still serves and reports its own end
      fail(s, ev);
    };
    return handle;
  }

  return {
    async start() {
      cfg = getConfig();
      running = true;
      muted = false;
      sessions = [
        { dir: 'partner', target: 'ko', ws: null, tries: 0, everReady: false, renewing: false },
        { dir: 'me', target: liveCode(cfg.partnerTag), ws: null, tries: 0, everReady: false, renewing: false },
      ];
      onStatus('실시간 통역 연결 중…');
      if (cfg.voice) player.start();
      for (const s of sessions) open(s);
      await mic.start();
    },
    stop() {
      running = false;
      mic.stop();
      player.stop();
      for (const h of handles) { h.closing = true; try { h.raw.close(1000); } catch { /* already closed */ } }
      handles.clear();
      turns.closeAll();
      sessions = [];
    },
    mute(on) { muted = on; },
  };
}
