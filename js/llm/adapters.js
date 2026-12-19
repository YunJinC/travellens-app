// LLM adapters: OpenRouter / Gemini / Claude behind one interface.
// No DOM, no storage — everything is passed in, so this file ports 1:1 to Android (phase 2).
//
//   const llm = createClient({ provider, apiKey, model, fetchImpl });
//   await llm.generate({ system, prompt, image?, audio?, maxTokens?, signal? })  -> string
//   await llm.listModels({ signal? })                                            -> string[]
//
// image / audio are { mimeType, data } where data is base64 without a data: prefix.

export class LlmError extends Error {
  constructor(message, { status = 0, kind = 'api' } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.kind = kind; // 'config' | 'network' | 'timeout' | 'aborted' | 'api' | 'refusal' | 'empty' | 'unsupported'
  }
}

const TIMEOUT_MS = 60000;
const RETRY_DELAYS = [700, 1500];
const RETRIES = RETRY_DELAYS.length;

function hint(status) {
  if (status === 401 || status === 403) return 'API 키를 확인하세요';
  if (status === 402) return '크레딧/결제를 확인하세요';
  if (status === 404) return '모델 ID를 확인하세요';
  if (status === 429) return '요청 한도를 넘었습니다. 잠시 후 다시';
  if (status === 400) return 'API 키·모델 ID·입력 형식을 확인하세요';
  if (status >= 500) return '서버 오류. 잠시 후 다시';
  return '';
}

async function requestJson(fetchImpl, url, { method = 'GET', headers = {}, body, signal, timeoutMs = TIMEOUT_MS } = {}) {
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  const onAbort = () => ctl.abort();
  if (signal) {
    if (signal.aborted) ctl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let res;
  let json = null;
  try {
    res = await fetchImpl(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    try {
      json = await res.json();
    } catch (e) {
      if (ctl.signal.aborted) throw e;
    }
  } catch {
    if (timedOut) throw new LlmError('응답 시간 초과', { kind: 'timeout' });
    if (ctl.signal.aborted) throw new LlmError('요청 취소', { kind: 'aborted' });
    throw new LlmError('네트워크 오류 — 연결을 확인하세요', { kind: 'network' });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  if (!res.ok) {
    const detail = String(json?.error?.message ?? '').slice(0, 200);
    const msg = [`HTTP ${res.status}`, hint(res.status), detail].filter(Boolean).join(' — ');
    throw new LlmError(msg, { status: res.status });
  }
  if (json === null) throw new LlmError('응답 형식 오류', { status: res.status });
  return json;
}

/** POST that reads a Server-Sent-Events reply and calls onData(json) for every `data:` event. */
async function requestSse(fetchImpl, url, { headers = {}, body, signal, onData, timeoutMs = TIMEOUT_MS } = {}) {
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  const onAbort = () => ctl.abort();
  if (signal) {
    if (signal.aborted) ctl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const res = await fetchImpl(url, {
      method: 'POST', headers, body: JSON.stringify(body), signal: ctl.signal, redirect: 'error', referrerPolicy: 'no-referrer',
    });
    if (!res.ok) {
      let json = null;
      try { json = await res.json(); } catch { /* not JSON */ }
      const detail = String(json?.error?.message ?? '').slice(0, 200);
      throw new LlmError([`HTTP ${res.status}`, hint(res.status), detail].filter(Boolean).join(' — '), { status: res.status });
    }
    const feed = (line) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let json;
      try { json = JSON.parse(data); } catch { return; }
      onData(json);
    };
    if (!res.body?.getReader) {
      for (const line of (await res.text()).split(/\r?\n/)) feed(line);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.search(/\r?\n/)) >= 0) {
        feed(buf.slice(0, nl));
        buf = buf.slice(buf.indexOf('\n', nl) + 1);
      }
    }
    feed(buf + decoder.decode());
  } catch (e) {
    if (e instanceof LlmError) throw e;
    if (timedOut) throw new LlmError('응답 시간 초과', { kind: 'timeout' });
    if (ctl.signal.aborted) throw new LlmError('요청 취소', { kind: 'aborted' });
    throw new LlmError('네트워크 오류 — 연결을 확인하세요', { kind: 'network' });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function finish(text) {
  const out = String(text ?? '').trim();
  if (!out) throw new LlmError('텍스트 응답 없음', { kind: 'empty' });
  return out;
}

// ---------------------------------------------------------------- OpenRouter

const OPENROUTER = 'https://openrouter.ai/api/v1';

const openrouter = {
  label: 'OpenRouter',
  defaultModel: 'google/gemini-3.5-flash',
  supportsAudio: true, // depends on the chosen model
  async generate({ fetchImpl, apiKey, model }, { system, prompt, images, audio, maxTokens, signal }) {
    const content = [{ type: 'text', text: prompt }];
    for (const image of images) content.push({ type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.data}` } });
    if (audio) content.push({ type: 'input_audio', input_audio: { data: audio.data, format: 'wav' } });
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content });
    const json = await requestJson(fetchImpl, `${OPENROUTER}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: { model, messages, max_tokens: maxTokens },
      signal,
    });
    // OpenRouter can report an upstream failure inside a 200 response.
    if (json.error) throw new LlmError(String(json.error.message ?? '업스트림 오류').slice(0, 200), { status: Number(json.error.code) || 0 });
    const message = json.choices?.[0]?.message;
    const text = Array.isArray(message?.content)
      ? message.content.map((p) => p.text ?? '').join('')
      : message?.content;
    return finish(text);
  },
  // true/false from the public catalogue, null when unknown (then we just try)
  async audioSupported({ fetchImpl, model }) {
    try {
      const json = await requestJson(fetchImpl, `${OPENROUTER}/models`, { headers: {} });
      const m = (json.data ?? []).find((x) => x.id === model);
      return m?.architecture?.input_modalities ? m.architecture.input_modalities.includes('audio') : null;
    } catch {
      return null;
    }
  },
  noKeyForModels: true, // the model catalogue is public
  async listModels({ fetchImpl, apiKey }, { signal } = {}) {
    const json = await requestJson(fetchImpl, `${OPENROUTER}/models`, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, signal,
    });
    return (json.data ?? [])
      .filter((m) => m.architecture?.input_modalities?.includes('image') !== false)
      .map((m) => m.id)
      .sort();
  },
};

// ---------------------------------------------------------------- Gemini

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_SKIP = /(tts|image|embedding|live|audio|robotics|computer-use|aqa|research)/;

function geminiThinking(model) {
  if (/^gemini-3/.test(model)) return { thinkingLevel: 'minimal' };
  if (/^gemini-2\.5-flash/.test(model)) return { thinkingBudget: 0 };
  return null;
}

const gemini = {
  label: 'Gemini',
  defaultModel: 'gemini-3.5-flash',
  supportsAudio: true,
  async generate({ fetchImpl, apiKey, model }, { system, prompt, images, audio, maxTokens, signal, onPartial }) {
    if (!/^[A-Za-z0-9._-]+$/.test(model)) throw new LlmError('모델 ID를 확인하세요', { kind: 'config' });
    const parts = [{ text: prompt }];
    for (const image of images) parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
    if (audio) parts.push({ inlineData: { mimeType: audio.mimeType, data: audio.data } });
    const body = { contents: [{ role: 'user', parts }], generationConfig: { maxOutputTokens: maxTokens } };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    // With onPartial the reply is streamed: onPartial(textSoFar) fires as text arrives, the final text is still returned.
    const callStream = async (payload) => {
      let text = '';
      let last = null;
      await requestSse(fetchImpl, `${GEMINI}/models/${model}:streamGenerateContent?alt=sse`, {
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: payload,
        signal,
        onData(chunk) {
          last = chunk;
          const add = (chunk.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
          if (!add) return;
          text += add;
          try { onPartial(text.trim()); } catch { /* a display error must not break the request */ }
        },
      });
      if (!last?.candidates?.length) throw new LlmError('응답 없음 (안전 필터일 수 있음)', { kind: 'refusal' });
      return { candidates: [{ content: { parts: [{ text }] } }] };
    };
    const call = (payload) => (onPartial ? callStream(payload) : requestJson(fetchImpl, `${GEMINI}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: payload,
      signal,
    }));
    // Thinking is the largest latency cost for translation/description; ask for as little as the model allows.
    const thinking = geminiThinking(model);
    let json;
    if (thinking) {
      try {
        json = await call({ ...body, generationConfig: { ...body.generationConfig, thinkingConfig: thinking } });
      } catch (e) {
        if (e.status !== 400) throw e;
      }
    }
    json ??= await call(body);
    const candidate = json.candidates?.[0];
    if (!candidate) throw new LlmError('응답 없음 (안전 필터일 수 있음)', { kind: 'refusal' });
    const text = (candidate.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
    return finish(text);
  },
  async listModels({ fetchImpl, apiKey }, { signal } = {}) {
    const names = new Set();
    let pageToken = '';
    for (let page = 0; page < 20; page++) {
      const qs = new URLSearchParams({ pageSize: '100' });
      if (pageToken) qs.set('pageToken', pageToken);
      const json = await requestJson(fetchImpl, `${GEMINI}/models?${qs}`, {
        headers: { 'x-goog-api-key': apiKey }, signal,
      });
      for (const m of json.models ?? []) {
        const id = String(m.name ?? '').replace(/^models\//, '');
        if (id.startsWith('gemini-') && m.supportedGenerationMethods?.includes('generateContent') && !GEMINI_SKIP.test(id)) {
          names.add(id);
        }
      }
      pageToken = json.nextPageToken ?? '';
      if (!pageToken) break;
    }
    return [...names].sort();
  },
};

// ---------------------------------------------------------------- Claude

const CLAUDE = 'https://api.anthropic.com/v1';
// output_config.effort is rejected by some older models, so only send it where it is known to work.
const CLAUDE_EFFORT = /^claude-(opus-5|sonnet-5|haiku-5-5|fable-5)/;
// Models for which a server-side refusal fallback is available.
const CLAUDE_FALLBACK = /^claude-(opus-5|sonnet-5-5|fable-5-[12])/;

function claudeHeaders(apiKey) {
  return {
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    // Required for calling the API directly from a browser (CORS).
    'anthropic-dangerous-direct-browser-access': 'true',
  };
}

const claude = {
  label: 'Claude',
  defaultModel: 'claude-opus-5-5',
  supportsAudio: false, // the Messages API takes no audio input
  async generate({ fetchImpl, apiKey, model }, { system, prompt, images, audio, maxTokens, signal }) {
    if (audio) throw new LlmError('Claude API는 음성 입력을 지원하지 않습니다', { kind: 'unsupported' });
    const content = [];
    for (const image of images) content.push({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } });
    content.push({ type: 'text', text: prompt });
    // No temperature/top_p and no thinking config: current models reject them.
    const body = { model, max_tokens: maxTokens, messages: [{ role: 'user', content }] };
    if (system) body.system = system;
    if (CLAUDE_EFFORT.test(model)) body.output_config = { effort: 'low' };
    const headers = { 'content-type': 'application/json', ...claudeHeaders(apiKey) };
    if (CLAUDE_FALLBACK.test(model)) {
      headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
      body.fallbacks = 'default';
    }
    const json = await requestJson(fetchImpl, `${CLAUDE}/messages`, { method: 'POST', headers, body, signal });
    if (json.stop_reason === 'refusal') throw new LlmError('모델이 요청을 거절했습니다', { kind: 'refusal' });
    const text = (json.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    return finish(text);
  },
  async listModels({ fetchImpl, apiKey }, { signal } = {}) {
    const ids = [];
    let after = '';
    for (let page = 0; page < 10; page++) {
      const qs = new URLSearchParams({ limit: '100' });
      if (after) qs.set('after_id', after);
      const json = await requestJson(fetchImpl, `${CLAUDE}/models?${qs}`, { headers: claudeHeaders(apiKey), signal });
      ids.push(...(json.data ?? []).map((m) => m.id));
      if (!json.has_more) break;
      after = json.last_id;
    }
    return ids;
  },
};

export const PROVIDERS = { openrouter, gemini, claude };

export function createClient({ provider, apiKey, model, fetchImpl = globalThis.fetch.bind(globalThis) }) {
  const p = PROVIDERS[provider];
  if (!p) throw new LlmError(`알 수 없는 제공자: ${provider}`, { kind: 'config' });
  const ctx = { fetchImpl, apiKey: String(apiKey ?? '').trim(), model: String(model || p.defaultModel).trim() };
  const needKey = () => {
    if (!ctx.apiKey) throw new LlmError(`설정에서 ${p.label} API 키를 입력하세요`, { kind: 'config' });
  };
  return {
    provider,
    model: ctx.model,
    supportsAudio: p.supportsAudio,
    audioSupported: () => (p.audioSupported ? p.audioSupported(ctx) : Promise.resolve(p.supportsAudio ? true : false)),
    async generate({ system = '', prompt, image = null, images = [], audio = null, maxTokens = 8000, signal, onPartial } = {}) {
      images = image ? [image, ...images] : images; // providers always get a list (menus send several pages)
      needKey();
      // Overloaded models (503/502/504) are usually back within a second or two: retry quietly before showing an error.
      for (let attempt = 0; ; attempt++) {
        try {
          return await p.generate(ctx, { system, prompt, images, audio, maxTokens, signal, onPartial });
        } catch (e) {
          const transient = e instanceof LlmError && [500, 502, 503, 504].includes(e.status);
          if (!transient || attempt >= RETRIES || signal?.aborted) throw e;
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]));
        }
      }
    },
    async listModels(opts) {
      if (!p.noKeyForModels) needKey();
      return p.listModels(ctx, opts);
    },
  };
}
