// UI wiring only. LLM calls live in llm/, rules in core/, browser devices in platform/.
import { createClient, PROVIDERS } from './llm/adapters.js';
import { MY_LANGUAGE, PARTNER_LANGUAGES, partnerLanguage } from './core/languages.js';
import { textRequest, audioRequest, parseAudioTurns, toTurn } from './core/interpreter.js';
import { createPartialRunner } from './core/partial.js';
import { isPhotoCommand, photoRequest, speechText } from './core/photo.js';
import { createSpeechListener } from './platform/speech.js';
import { createMicListener } from './platform/mic.js';
import { openCamera, closeCamera, snapFrame } from './platform/camera.js';
import { createSpeaker, setVoicePrefs, availableVoices } from './platform/tts.js';
import { voicesFor, voiceLabel, clampRate } from './core/voices.js';
import { loadSettings, saveSettings as saveLocal } from './platform/store.js';
import { initMenu } from './menu.js';
import { initPhrases } from './phrases.js';
import { VERSION } from './version.js';
import { applyMigrations } from './core/migrations.js';
import { createFailoverClient } from './llm/failover.js';
import { normalizeMemos, mergeMemos } from './core/memos.js';
import { getSession, login, logout, pullSettings, pushSettings } from './platform/account.js';
import { createCloud } from './platform/cloud.js';

const $ = (id) => document.getElementById(id);
const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
const MAX_TURNS = 100;

let settings = applyMigrations(loadSettings());
saveLocal(settings);
let accountOn = false; // true once logged in (cloud or personal server): settings are mirrored there
const cloudOff = (() => { try { return localStorage.getItem('travellens.cloud.off') === '1'; } catch { return false; } })();
const cloud = cloudOff ? null : createCloud();

/** Saves locally and, when logged in, to the server (best effort, latest wins). */
function saveSettings(value) {
  const ok = saveLocal(value);
  if (accountOn) (cloud ? cloud.push(value) : pushSettings(value)).catch(() => status('서버에 설정을 저장하지 못했습니다 (이 기기에는 저장됨)', true));
  return ok;
}
let turnSide = 'me';
let running = false;
let session = new AbortController();  // aborted on stop
let audioQueue = Promise.resolve();   // keeps audio turns in spoken order
let pendingAudio = 0;
let wakeLock = null;
let photoJob = null;                  // AbortController of the open photo request
let lastAnswer = '';

const partner = () => partnerLanguage(settings.partner);

const failState = {}; // remembers which fallback service worked, so later calls skip the one that is down

/** The chosen AI service first, then any other service that has an API key (automatic switch when one cannot be reached). */
function client() {
  const order = [settings.provider, ...Object.keys(PROVIDERS).filter((p) => p !== settings.provider)];
  const candidates = order
    .filter((p, i) => i === 0 || settings.keys[p])
    .map((p) => createClient({ provider: p, apiKey: settings.keys[p], model: settings.models[p] }));
  return createFailoverClient({
    candidates,
    state: failState,
    onSwitch: (c) => status(`${PROVIDERS[settings.provider].label}에 연결되지 않아 ${PROVIDERS[c.provider].label}(으)로 바꿨습니다`),
  });
}

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}

function idleStatus() {
  if (!running) return status('');
  status(settings.engine === 'audio' ? '듣는 중 · 화자 자동 구분' : `듣는 중 · ${turnSide === 'me' ? '내' : '상대'} 차례`);
}

// ------------------------------------------------------------ conversation log

function addItem(log) {
  const li = document.createElement('li');
  const big = document.createElement('p');
  const small = document.createElement('p');
  big.className = 'big';
  small.className = 'small';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'turn-edit-btn';
  edit.textContent = '✏️';
  edit.setAttribute('aria-label', '수정');
  li.append(big, small, edit);
  log.append(li);
  while (log.children.length > MAX_TURNS) log.firstChild.remove();
  return li;
}

function setItem(li, log, speaker, big, small, failed = false) {
  li.className = `${speaker}${failed ? ' failed' : ''}`;
  li.children[0].textContent = big;
  li.children[1].textContent = small;
  log.scrollTop = log.scrollHeight;
}

/**
 * Dialog to correct a turn: both the Korean side and the partner side are editable
 * (fix a misheard original, or fix the translation). Correcting the translation can be kept in the glossary.
 */
function editTurn(turn, mine, done) {
  $('turn-ko').value = turn.ko;
  $('turn-other').value = turn.other;
  $('turn-ko-label').textContent = `한국어${mine ? ' (내가 한 말)' : ' (번역)'}`;
  $('turn-other-label').textContent = `${partner().label}${mine ? ' (번역)' : ' (상대가 한 말)'}`;
  $('turn-edit').dataset.mine = mine ? '1' : '';
  $('turn-edit').returnValue = '';
  const dlg = $('turn-edit');
  dlg.onclose = () => {
    if (dlg.returnValue !== 'save') return;
    const ko = $('turn-ko').value.trim();
    const other = $('turn-other').value.trim();
    if (!ko || !other) return;
    const koChanged = ko !== turn.ko;
    const otherChanged = other !== turn.other;
    if (!koChanged && !otherChanged) return;
    // Exactly one side changed: the AI re-translates the other side from it. Both changed: keep both as typed.
    const source = koChanged && !otherChanged ? 'ko' : otherChanged && !koChanged ? 'other' : null;
    const correctedTranslation = source === (mine ? 'other' : 'ko');
    const askGlossary = correctedTranslation
      ? () => confirm('이 수정을 용어집에 추가할까요?\n다음부터 같은 말이 나오면 이 번역을 씁니다.')
      : () => false;
    const glossaryLine = correctedTranslation
      ? `${(mine ? turn.ko : turn.other).replace(/=/g, ' ')} = ${(mine ? other : ko).replace(/=/g, ' ')}`
      : '';
    done({ ko, other, source, askGlossary, glossaryLine });
  };
  dlg.showModal();
}

/** Adds one turn to both panes and returns a function that updates it. */
function addTurn() {
  const bottom = addItem($('bottom-log'));
  const top = addItem($('top-log'));
  let turn = null;
  const render = () => {
    setItem(bottom, $('bottom-log'), turn.speaker, turn.ko || '…', turn.other);
    setItem(top, $('top-log'), turn.speaker, turn.other || '…', turn.ko);
  };
  // Tap a turn to correct its translation (and optionally keep it in the glossary).
  for (const li of [bottom, top]) {
    li.addEventListener('click', (ev) => {
      if (!turn?.ko || !turn?.other || li.classList.contains('failed')) return;
      ev.stopPropagation();
      // Tap a line to hear it; the pencil opens the editor.
      if (!ev.target.closest('.turn-edit-btn')) {
        const p = ev.target.closest('p');
        const text = p?.textContent?.trim();
        if (!text || text === '…') return;
        const isKo = p.classList.contains('big') === (li === bottom);
        speaker.speak(text, isKo ? MY_LANGUAGE.tag : partner().tag);
        return;
      }
      const mine = turn.speaker === 'me'; // my words: the translation is the partner-language side
      editTurn(turn, mine, async ({ ko, other, source, askGlossary, glossaryLine }) => {
        const old = turn;
        const keepGlossary = askGlossary();
        if (!source) { turn = { ...turn, ko, other }; render(); return; }
        // show the edit at once with the other side pending, then let the AI redo that side
        turn = { ...turn, ko: source === 'ko' ? ko : '', other: source === 'other' ? other : '' };
        render();
        status('수정한 문장을 다시 번역하는 중…');
        try {
          const text = source === 'ko' ? ko : other;
          const out = await client().generate({ ...textRequest({ text, speaker: source === 'ko' ? 'me' : 'partner', partner: partner(), glossary: settings.glossary }), maxTokens: 500 });
          turn = source === 'ko' ? { ...old, ko, other: out.trim() } : { ...old, other, ko: out.trim() };
          status('');
        } catch (e) {
          turn = { ...old, ko: source === 'ko' ? ko : old.ko, other: source === 'other' ? other : old.other };
          status(`다시 번역하지 못해 ${source === 'ko' ? '상대어' : '한국어'}는 그대로 뒀습니다: ${e.message}`, true);
        }
        render();
        if (keepGlossary && glossaryLine) {
          settings = { ...settings, glossary: `${settings.glossary ? `${settings.glossary.trimEnd()}\n` : ''}${glossaryLine}` };
          saveSettings(settings);
          status('용어집에 추가했습니다');
        }
      });
    });
  }
  return {
    show(t) {
      turn = t;
      render();
    },
    fail(speaker, message, original = '') {
      turn = null;
      setItem(bottom, $('bottom-log'), speaker, message, original, true);
      // The other person only needs to see their own words, not our error details.
      setItem(top, $('top-log'), speaker, '…', speaker === 'partner' ? original : '', true);
    },
    remove() { bottom.remove(); top.remove(); },
  };
}

async function translateText(text, speaker) {
  const view = addTurn();
  view.show(toTurn({ speaker, original: text }));
  const { signal } = session;
  const t0 = performance.now();
  try {
    const translation = await client().generate({
      ...textRequest({ text, speaker, partner: partner(), glossary: settings.glossary }),
      maxTokens: 500,
      signal,
      onPartial: (translation) => view.show(toTurn({ speaker, original: text, translation })), // text appears as it is produced
    });
    view.show(toTurn({ speaker, original: text, translation }));
    console.info(`translate: ${Math.round(performance.now() - t0)}ms`);
    if (running) idleStatus();
  } catch (e) {
    if (e.kind === 'aborted') return view.fail(speaker, '취소됨', text);
    view.fail(speaker, e.message, text);
    status(e.message, true);
  }
}

function typed(speaker) {
  const input = $('type-text');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  if (!running) session = new AbortController(); // the previous stop aborted the old one
  void translateText(text, speaker);
}
$('type-form').addEventListener('submit', (ev) => { ev.preventDefault(); typed('me'); });
$('type-partner').addEventListener('click', () => typed('partner'));

const recent = []; // last few turns { speaker, original }: context for the audio mode
function remember({ speaker, original }) {
  recent.push({ speaker, original });
  if (recent.length > 4) recent.shift();
}

function translateAudio(audio) {
  const { signal } = session;
  const language = partner();
  const view = addTurn();
  view.show({ speaker: 'me', ko: '', other: '' });
  pendingAudio++;
  status('통역 중…');
  // Requests run in parallel; results are applied in the order they were spoken.
  const t0 = performance.now();
  // Context = what was said before this clip (read when the request is built, i.e. in spoken order).
  const request = client().generate({ ...audioRequest({ partner: language, glossary: settings.glossary, history: recent }), audio, maxTokens: 1200, signal });
  request.catch(() => {});
  audioQueue = audioQueue.then(async () => {
    try {
      const turns = parseAudioTurns(await request);
      if (!turns.length) return view.remove();
      if (turns.length === 1 && turns[0].speaker === 'me' && isPhotoCommand(turns[0].original)) {
        view.remove();
        return void openPhoto();
      }
      // One clip may hold several quick alternating turns: each gets its own row.
      turns.forEach((t, i) => {
        (i === 0 ? view : addTurn()).show(toTurn(t));
        remember(t);
      });
      console.info(`translate(audio): ${Math.round(performance.now() - t0)}ms`);
    } catch (e) {
      if (e.kind === 'aborted') return view.remove();
      if (e.status === 404 && /input audio/i.test(e.message) && speech) {
        // the model cannot take audio: switch to on-device recognition and keep going
        view.remove();
        stopListening();
        useWebSpeech('이 모델은 음성 입력이 안 돼서 "브라우저 음성 인식"으로 바꿨습니다. 다시 시작합니다');
        return void startListening();
      }
      view.fail('me', e.message);
      status(e.message, true);
      if (e.kind === 'config') stopListening(e.message);
    } finally {
      if (--pendingAudio === 0 && !$('status').classList.contains('error')) idleStatus();
    }
  });
}

// ------------------------------------------------------------ listening

// Preview translation while a sentence is still being spoken (Gemini only; a cheap model, never saved).
const PARTIAL_MODEL = 'gemini-3.5-flash-lite';
let interimHeard = '';
let interimSide = 'me';
let interimPreview = '';
function renderInterim() {
  const mine = interimSide === 'me';
  // me speaking: the partner reads the preview on the top screen; partner speaking: I read it under their words
  $('bottom-interim').textContent = !mine && interimPreview ? `${interimHeard}\n→ ${interimPreview}` : interimHeard;
  $('top-interim').textContent = mine ? interimPreview : interimHeard;
}
const partialRunner = createPartialRunner({
  translate(text, side, signal) {
    if (!settings.partial || settings.provider !== 'gemini' || !settings.keys.gemini) return '';
    const req = textRequest({ text, speaker: side.speaker, partner: partner(), glossary: settings.glossary });
    const system = `${req.system} The text may be an unfinished sentence: translate only what is there, do not complete it.`;
    return createClient({ provider: 'gemini', apiKey: settings.keys.gemini, model: PARTIAL_MODEL }).generate({ system, prompt: req.prompt, maxTokens: 200, signal });
  },
  onResult(translation) { interimPreview = translation; renderInterim(); },
  onClear() { interimPreview = ''; interimHeard = ''; renderInterim(); },
});

const speech = Recognition && createSpeechListener({
  Recognition,
  getSide: () => ({ speaker: turnSide, lang: turnSide === 'me' ? MY_LANGUAGE.tag : partner().tag }),
  onInterim(text, side) {
    // I see what is being heard either way; the partner only sees their own words.
    interimHeard = text;
    interimSide = side.speaker;
    renderInterim();
    if (text) partialRunner.update(text, side);
    else partialRunner.cancel();
  },
  onFinal(text, side) {
    partialRunner.cancel();
    if (side.speaker === 'me' && isPhotoCommand(text)) openPhoto();
    else translateText(text, side.speaker);
  },
  onError(message, fatal) {
    if (fatal) stopListening(message);
    else status(message, true);
  },
});

const mic = createMicListener({
  onUtterance: translateAudio,
  onSpeaking(active) { $('bottom-interim').textContent = active ? '듣고 있어요…' : ''; },
});

setVoicePrefs(settings);
const speaker = createSpeaker({
  onStart() { speech?.pause(); mic.pause(); },
  onEnd() { speech?.resume(); mic.resume(); },
});

let engineNotice = '';

function useWebSpeech(notice) {
  settings.engine = 'webspeech';
  saveSettings(settings);
  engineNotice = notice;
  renderControls();
}

async function startListening() {
  let llm;
  try {
    if (!settings.keys[settings.provider]) throw new Error(`설정에서 ${PROVIDERS[settings.provider].label} API 키를 입력하세요`);
    llm = client();
    if (settings.engine === 'audio' && (await llm.audioSupported()) === false && speech) {
      // This model cannot hear audio: fall back to on-device recognition instead of failing mid-conversation.
      useWebSpeech(`${llm.model}은(는) 음성 입력이 안 돼서 '브라우저 음성 인식'으로 바꿨습니다`);
    }
    if (settings.engine === 'audio' && !llm.supportsAudio) throw new Error('Claude는 음성 입력이 없습니다. 설정에서 브라우저 음성 인식을 고르세요');
    if (settings.engine === 'webspeech' && !speech) throw new Error('이 브라우저는 음성 인식을 지원하지 않습니다 (Chrome 권장)');
  } catch (e) {
    status(e.message, true);
    return openSettings(e.message);
  }
  running = true;
  session = new AbortController();
  renderControls();
  status('마이크 준비 중…');
  try {
    if (settings.engine === 'audio') await mic.start();
    else speech.start();
  } catch (e) {
    return stopListening(e.name === 'NotAllowedError' ? '마이크 권한이 필요합니다' : `마이크를 시작할 수 없습니다: ${e.message}`);
  }
  if (!running) return;
  idleStatus();
  if (engineNotice) { status(engineNotice); engineNotice = ''; }
  requestWakeLock();
}

function stopListening(errorMessage = '') {
  running = false;
  speech?.stop();
  mic.stop();
  session.abort();
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  partialRunner.cancel();
  $('top-interim').textContent = '';
  $('bottom-interim').textContent = '';
  renderControls();
  status(errorMessage, !!errorMessage);
}

async function requestWakeLock() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
  } catch { /* not available: the screen may dim */ }
}

// ------------------------------------------------------------ photo

const AUTO_SHOT_SECONDS = 3;
let countdown = null;

function stopCountdown() {
  if (countdown) clearInterval(countdown);
  countdown = null;
  $('snap').textContent = '촬영';
}

/** Opens the viewfinder. Nothing is captured until the shutter button (or the voice countdown) fires. */
async function openPhoto({ question = '', auto = false } = {}) {
  photoJob?.abort();
  const job = (photoJob = new AbortController());
  stopCountdown();
  speaker.stop();
  lastAnswer = '';
  $('speak').hidden = true;
  $('retake').hidden = true;
  $('shot').hidden = true;
  $('viewfinder').hidden = false;
  $('snap').hidden = false;
  $('snap').disabled = true;
  $('question').value = question;
  $('answer').textContent = '카메라를 켜는 중…';
  if (!$('photo-view').open) $('photo-view').showModal();
  try {
    await openCamera($('viewfinder'));
    if (job.signal.aborted) return closeCamera($('viewfinder'));
    $('snap').disabled = false;
    $('answer').textContent = '대상을 화면에 맞추고 질문을 적거나 말하기로 말한 뒤 촬영을 누르세요';
    if (auto) {
      let left = AUTO_SHOT_SECONDS;
      $('snap').textContent = `${left}초 뒤 촬영 (누르면 지금)`;
      countdown = setInterval(() => {
        left--;
        if (left <= 0) shoot();
        else $('snap').textContent = `${left}초 뒤 촬영 (누르면 지금)`;
      }, 1000);
    }
  } catch (e) {
    if (job.signal.aborted) return;
    $('viewfinder').hidden = true;
    $('answer').textContent = e.name === 'NotAllowedError' ? '카메라 권한이 필요합니다' : e.message;
  }
}

async function shoot() {
  if ($('snap').disabled || $('snap').hidden) return;
  stopCountdown();
  const job = photoJob;
  const question = $('question').value;
  const t0 = performance.now();
  try {
    const frame = snapFrame($('viewfinder'));
    closeCamera($('viewfinder'));
    $('viewfinder').hidden = true;
    $('shot').src = frame.dataUrl;
    $('shot').hidden = false;
    $('snap').hidden = true;
    $('retake').hidden = false;
    $('answer').textContent = '분석 중…';
    const image = { mimeType: frame.mimeType, data: frame.data };
    const t1 = performance.now();
    const answer = await client().generate({ ...photoRequest(question), image, maxTokens: 700, signal: job.signal });
    if (job.signal.aborted) return;
    const seconds = ((performance.now() - t1) / 1000).toFixed(1);
    console.info(`photo: capture ${Math.round(t1 - t0)}ms, llm ${Math.round(performance.now() - t1)}ms`);
    lastAnswer = answer;
    $('answer').textContent = `${answer}\n(분석 ${seconds}초)`;
    $('speak').hidden = !(settings.tts && speaker.available);
    if (settings.tts) speaker.speak(speechText(answer));
  } catch (e) {
    if (job.signal.aborted) return;
    $('answer').textContent = e.message;
    $('retake').hidden = false;
  }
}

function retake() {
  openPhoto({ question: $('question').value });
}

function askByVoice() {
  if (!Recognition) return void ($('answer').textContent = '이 브라우저는 음성 인식을 지원하지 않습니다');
  stopCountdown();
  const rec = new Recognition();
  rec.lang = MY_LANGUAGE.tag;
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  speech?.pause();
  $('ask-mic').disabled = true;
  $('ask-mic').textContent = '듣는 중';
  rec.onresult = (ev) => { $('question').value = ev.results[0][0].transcript.trim(); };
  rec.onerror = () => { $('answer').textContent = '음성을 인식하지 못했습니다. 다시 눌러 말하거나 글자로 적으세요'; };
  rec.onend = () => {
    $('ask-mic').disabled = false;
    $('ask-mic').textContent = '말하기';
    speech?.resume();
  };
  rec.start();
}

function closePhoto() {
  photoJob?.abort();
  stopCountdown();
  closeCamera($('viewfinder'));
  speaker.stop();
  if ($('photo-view').open) $('photo-view').close();
}

// ------------------------------------------------------------ settings

let draft; // settings being edited in the dialog

// ---- voice choice (candidates come from the voices installed on this device)
function fillVoicePick() {
  const tag = $('voice-lang').value;
  const list = voicesFor(availableVoices(), tag);
  const pick = $('voice-pick');
  pick.replaceChildren(new Option('기본 목소리', ''), ...list.map((v) => new Option(voiceLabel(v), v.voiceURI)));
  pick.value = list.some((v) => v.voiceURI === draft.voices?.[tag]) ? draft.voices[tag] : '';
}
function showVoiceFields() {
  const langs = [MY_LANGUAGE, ...PARTNER_LANGUAGES];
  $('voice-lang').replaceChildren(...langs.map((l) => new Option(l.label, l.tag)));
  $('voice-lang').value = partner().tag;
  $('voice-rate').value = clampRate(draft.rate);
  $('voice-rate-out').textContent = `${clampRate(draft.rate).toFixed(1)}배`;
  fillVoicePick();
}
function keepVoiceFields() {
  draft.voices = { ...draft.voices, [$('voice-lang').value]: $('voice-pick').value };
  draft.rate = clampRate($('voice-rate').value);
}
$('voice-lang').addEventListener('change', fillVoicePick); // the previous language's choice was stored when it was picked
$('voice-pick').addEventListener('change', () => { draft.voices = { ...draft.voices, [$('voice-lang').value]: $('voice-pick').value }; });
$('voice-rate').addEventListener('input', () => { $('voice-rate-out').textContent = `${clampRate($('voice-rate').value).toFixed(1)}배`; });
$('voice-test').addEventListener('click', () => {
  keepVoiceFields();
  setVoicePrefs(draft);
  const tag = $('voice-lang').value;
  const lang = [MY_LANGUAGE, ...PARTNER_LANGUAGES].find((l) => l.tag === tag);
  speaker.speak(tag === MY_LANGUAGE.tag ? '안녕하세요. 이 목소리로 읽어 드립니다.' : lang.waiting, tag);
});
globalThis.speechSynthesis?.addEventListener?.('voiceschanged', () => { if ($('settings')?.open) fillVoicePick(); });

function showProviderFields() {
  const p = draft.provider;
  $('key').value = draft.keys[p] ?? '';
  $('model').value = draft.models[p] ?? PROVIDERS[p].defaultModel;
  $('model-list').replaceChildren();
  $('model-pick').hidden = true;
  $('settings-status').textContent = p === 'claude' ? 'Claude는 "LLM 음성" 방식을 지원하지 않습니다.' : '';
}

function keepProviderFields() {
  draft.keys[draft.provider] = $('key').value.trim();
  draft.models[draft.provider] = $('model').value.trim();
}

function openSettings(message = '') {
  draft = structuredClone(settings);
  draft.favorites ??= [];
  $('provider').value = draft.provider;
  $('engine').value = draft.engine;
  $('tts').checked = draft.tts;
  $('partial').checked = draft.partial;
  $('sfx').checked = draft.sfx !== false;
  showVoiceFields();
  void checkNewVersion();
  $('glossary').value = draft.glossary ?? '';
  showProviderFields();
  renderFavList();
  if (message) $('settings-status').textContent = message;
  if (!$('settings').open) $('settings').showModal();
}

async function loadModels() {
  keepProviderFields();
  const provider = draft.provider;
  $('settings-status').textContent = '불러오는 중…';
  try {
    const ids = await createClient({ provider, apiKey: draft.keys[provider], model: draft.models[provider] }).listModels();
    if (draft.provider !== provider) return;
    const option = (value, label = value) => new Option(label, value);
    $('model-list').replaceChildren(...ids.map((id) => option(id)));
    $('model-pick').replaceChildren(option('', `모델 ${ids.length}개 — 선택`), ...ids.map((id) => option(id)));
    $('model-pick').hidden = ids.length === 0;
    $('settings-status').textContent = `모델 ${ids.length}개`;
  } catch (e) {
    $('settings-status').textContent = e.message;
  }
}

function saveDialog() {
  keepProviderFields();
  draft.engine = $('engine').value;
  draft.glossary = $('glossary').value;
  draft.tts = $('tts').checked;
  draft.partial = $('partial').checked;
  draft.sfx = $('sfx').checked;
  keepVoiceFields();
  if (running) stopListening();
  settings = { ...draft, partner: settings.partner, flipTop: settings.flipTop };
  setVoicePrefs(settings);
  renderControls();
  renderQuickModels();
  if (!saveSettings(settings)) status('브라우저가 저장을 막았습니다. 이번 화면에서만 적용됩니다', true);
  else status('저장했습니다');
  $('settings').close();
}

// ------------------------------------------------------------ controls

function renderControls() {
  $('start').textContent = running ? '통역 중지' : '통역 시작';
  $('start').classList.toggle('on', running);
  const manual = settings.engine === 'webspeech';
  $('turn').hidden = !manual;
  $('turn').textContent = turnSide === 'me' ? '내 차례' : '상대 차례';
  $('turn').className = `chip ${turnSide}`;
  $('top').classList.toggle('flipped', settings.flipTop);
  $('flip').setAttribute('aria-pressed', String(settings.flipTop));
  $('top-log').dataset.placeholder = partner().waiting;
  $('bottom-log').dataset.placeholder = '통역 시작을 누르면 여기에 번역이 나옵니다';
  $('top-log').lang = partner().tag;
}

function setTurn(side) {
  if (turnSide === side) return;
  turnSide = side;
  renderControls();
  speech?.refresh();
  idleStatus();
}

$('partner').replaceChildren(...PARTNER_LANGUAGES.map((l) => new Option(`${l.label} · ${l.native}`, l.tag)));
$('partner').value = partner().tag;
$('provider').replaceChildren(...Object.entries(PROVIDERS).map(([id, p]) => new Option(p.label, id)));

$('partner').addEventListener('change', () => {
  settings.partner = $('partner').value;
  saveSettings(settings);
  renderControls();
  speech?.refresh();
});
$('start').addEventListener('click', () => (running ? stopListening() : startListening()));
$('turn').addEventListener('click', () => setTurn(turnSide === 'me' ? 'partner' : 'me'));
// Tapping a pane also hands the turn to the person looking at it.
$('top').addEventListener('click', () => { if (running && settings.engine === 'webspeech') setTurn('partner'); });
$('bottom').addEventListener('click', () => { if (running && settings.engine === 'webspeech') setTurn('me'); });
$('flip').addEventListener('click', () => {
  settings.flipTop = !settings.flipTop;
  saveSettings(settings);
  renderControls();
});
initMenu({ getClient: client });
$('photo').addEventListener('click', () => openPhoto());
$('snap').addEventListener('click', shoot);
$('retake').addEventListener('click', retake);
$('ask-mic').addEventListener('click', askByVoice);
$('question').addEventListener('input', stopCountdown);
$('question').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') shoot(); });
$('speak').addEventListener('click', () => speaker.speak(speechText(lastAnswer)));
$('photo-close').addEventListener('click', closePhoto);
$('photo-view').addEventListener('cancel', closePhoto);
$('settings-open').addEventListener('click', () => openSettings());
$('provider').addEventListener('change', () => {
  keepProviderFields();
  draft.provider = $('provider').value;
  showProviderFields();
});
$('load-models').addEventListener('click', loadModels);
$('model-pick').addEventListener('change', () => { if ($('model-pick').value) $('model').value = $('model-pick').value; });
$('settings-save').addEventListener('click', saveDialog);
$('settings-cancel').addEventListener('click', () => $('settings').close());
$('clear-keys').addEventListener('click', () => {
  if (running) stopListening();
  settings.keys = {};
  draft.keys = {};
  saveSettings(settings);
  $('key').value = '';
  $('settings-status').textContent = '저장한 키를 삭제했습니다';
});

// Android drops the mic in the background; say so instead of silently looking alive.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && running) stopListening('화면을 벗어나 통역을 중지했습니다');
});

// ------------------------------------------------------------ quick model switch

const favId = (provider, model) => `${provider}|${model}`;
const currentModel = () => settings.models[settings.provider] || PROVIDERS[settings.provider].defaultModel;

function renderQuickModels() {
  const sel = $('quick-model');
  const current = favId(settings.provider, currentModel());
  const ids = [...new Set([current, ...settings.favorites])];
  sel.replaceChildren(...ids.map((id) => {
    const [provider, ...rest] = id.split('|');
    const o = document.createElement('option');
    o.value = id;
    o.textContent = `${PROVIDERS[provider]?.label ?? provider} · ${rest.join('|')}`;
    return o;
  }));
  sel.value = current;
}

$('quick-model').addEventListener('change', () => {
  const [provider, ...rest] = $('quick-model').value.split('|');
  if (!PROVIDERS[provider]) return;
  settings.provider = provider;
  settings.models[provider] = rest.join('|');
  saveSettings(settings);
  renderControls();
  status(settings.keys[provider] ? `모델 변경: ${$('quick-model').selectedOptions[0].textContent}` : `${PROVIDERS[provider].label} API 키가 없습니다. ⚙ 설정에서 입력하세요`, !settings.keys[provider]);
});

function renderFavList() {
  $('fav-list').textContent = draft.favorites.length ? `즐겨찾기: ${draft.favorites.map((f) => f.replace('|', ' · ')).join(', ')}` : '즐겨찾기가 없습니다. 모델을 정하고 ★로 추가하면 메인 화면에서 바로 바꿀 수 있습니다.';
}

$('fav-add').addEventListener('click', () => {
  keepProviderFields();
  const id = favId(draft.provider, draft.models[draft.provider] || PROVIDERS[draft.provider].defaultModel);
  if (!draft.favorites.includes(id)) draft.favorites.push(id);
  renderFavList();
});
$('fav-del').addEventListener('click', () => {
  keepProviderFields();
  const id = favId(draft.provider, draft.models[draft.provider] || PROVIDERS[draft.provider].defaultModel);
  draft.favorites = draft.favorites.filter((f) => f !== id);
  renderFavList();
});

// ------------------------------------------------------------ account

function askLogin({ configured }) {
  return new Promise((resolve) => {
    const dlg = $('login');
    let register = !configured;
    const paint = () => {
      $('login-title').textContent = register ? '계정 만들기' : '로그인';
      $('login-go').textContent = register ? '계정 만들기' : '로그인';
      $('login-switch').textContent = register ? '이미 계정이 있어요' : '계정 만들기';
      $('login-pass').autocomplete = register ? 'new-password' : 'current-password';
      $('login-note').textContent = cloud
        ? (register ? '아이디(또는 이메일)와 비밀번호(8자 이상)를 정하세요. API 키는 비밀번호로 암호화되어 저장되며, 비밀번호를 잊으면 키를 다시 입력해야 합니다.' : '설정과 API 키를 다른 기기와 같이 쓰려면 로그인하세요.')
        : (register ? '처음 한 번만: 사용할 아이디와 비밀번호(8자 이상)를 정하세요. 이 PC에 저장되고 다른 기기에서도 같은 설정을 씁니다.' : '');
    };
    $('login-user-label').textContent = cloud ? '아이디 또는 이메일' : '아이디';
    $('login-skip').hidden = !cloud;
    $('login-switch').hidden = !cloud;
    $('login-error').textContent = '';
    paint();
    dlg.addEventListener('cancel', (ev) => ev.preventDefault());
    $('login-switch').onclick = () => { register = !register; paint(); };
    $('login-skip').onclick = () => { try { sessionStorage.setItem('travellens.cloud.skip', '1'); } catch { /* ignore */ } dlg.close(); resolve(false); };
    $('login-form').onsubmit = async (ev) => {
      ev.preventDefault();
      $('login-go').disabled = true;
      $('login-error').textContent = '';
      try {
        if (cloud) await cloud.signIn($('login-user').value.trim(), $('login-pass').value, { register });
        else await login($('login-user').value.trim(), $('login-pass').value, { register });
        $('login-pass').value = '';
        dlg.close();
        resolve(true);
      } catch (e) {
        $('login-error').textContent = e.message;
      } finally {
        $('login-go').disabled = false;
      }
    };
    dlg.showModal();
  });
}

function applyRemote(remote) {
  // Remote settings win; the partner language and layout stay per device.
  const memos = mergeMemos(normalizeMemos(settings.memos), normalizeMemos(remote.memos));
  settings = applyMigrations({ ...loadSettings({ getItem: () => JSON.stringify(remote) }), partner: settings.partner, flipTop: settings.flipTop, memos });
  setVoicePrefs(settings);
  saveLocal(settings);
  renderQuickModels();
}

async function syncAccount() {
  let note;
  if (cloud) {
    let skipped = false;
    try { skipped = sessionStorage.getItem('travellens.cloud.skip') === '1'; } catch { /* ignore */ }
    if (!cloud.user() && !skipped) await askLogin({ configured: true });
    if (!cloud.user()) return;
    accountOn = true;
    try {
      const remote = await cloud.pull();
      if (remote) applyRemote(remote);
      else await cloud.push(settings); // first login: upload what this device already has
      note = `로그인됨 (${cloud.user().name}): 설정과 API 키가 암호화되어 저장되고 다른 기기와 같이 씁니다.`;
    } catch (e) {
      accountOn = e.code !== 'decrypt'; // never overwrite a copy we could not read
      note = `로그인됨 (${cloud.user()?.name ?? ''}) 하지만 ${e.message}. 이 기기의 설정을 사용합니다.`;
    }
  } else {
    const session = await getSession();
    if (!session.available) return;
    if (!session.loggedIn) await askLogin(session);
    accountOn = true;
    try {
      const remote = await pullSettings();
      if (remote) applyRemote(remote);
      else await pushSettings(settings);
    } catch { /* keep local settings */ }
    note = '로그인됨: 설정과 API 키가 이 PC 서버에 저장되어 다른 기기에서도 같이 씁니다.';
  }
  $('logout').hidden = false;
  $('account-note').hidden = false;
  $('account-note').textContent = note;
}

$('logout').addEventListener('click', async () => {
  if (cloud) await cloud.signOut(); else await logout();
  try { sessionStorage.removeItem('travellens.cloud.skip'); } catch { /* ignore */ }
  location.reload();
});

initPhrases({
  getMemos: () => settings.memos ?? [],
  saveMemos: (memos) => { settings = { ...settings, memos }; saveSettings(settings); },
  getClient: client,
  sfx: () => settings.sfx !== false,
});
$('version-note').textContent = `버전 ${VERSION}`;
$('refresh-app').addEventListener('click', async () => {
  $('refresh-app').disabled = true;
  $('refresh-app').textContent = '새 버전 받는 중…';
  try {
    // 1) forget the old app copy, 2) force-download every app file past the browser's HTTP cache, 3) reload
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    for (const k of await caches.keys()) await caches.delete(k);
    const sw = await (await fetch('sw.js', { cache: 'reload' })).text();
    const files = ['./', ...[...sw.matchAll(/'([^']+\.(?:js|css|html|webmanifest|png))'/g)].map((m) => m[1])];
    await Promise.all(files.map((f) => fetch(f, { cache: 'reload' }).catch(() => {})));
  } catch { /* best effort */ }
  location.reload();
});

/** Tells whether the server has a newer build than the one on screen (shown in settings). */
async function checkNewVersion() {
  try {
    const txt = await (await fetch(`js/version.js?t=${Date.now()}`, { cache: 'reload' })).text();
    const latest = /VERSION = '([^']+)'/.exec(txt)?.[1];
    $('version-note').textContent = latest && latest !== VERSION
      ? `버전 ${VERSION} · 새 버전 ${latest}이 있어요. 아래 "최신 버전으로 새로고침"을 누르세요`
      : `버전 ${VERSION} (최신)`;
  } catch {
    $('version-note').textContent = `버전 ${VERSION} (최신 여부는 인터넷이 되면 확인돼요)`;
  }
}

renderControls();
renderQuickModels();
await syncAccount();
renderControls();
renderQuickModels();
if (!settings.keys[settings.provider]) status('⚙ 설정에서 API 키를 먼저 입력하세요');

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
