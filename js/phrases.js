// "자주 쓰는 말" screen: tap a phrase to show it full screen in large Chinese for the other person.
import { findPhrases } from './core/phrases.js';
import { MEMO_LANGUAGES, normalizeMemos, saveMemo, removeMemo, fillRequest, parseFill, matchesMemo } from './core/memos.js';
import { MY_LANGUAGE } from './core/languages.js';
import { createSpeaker } from './platform/tts.js';
import { playSfx } from './platform/sound.js';

const $ = (id) => document.getElementById(id);

export function initPhrases({ getMemos, saveMemos, getClient, sfx = () => true }) {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const speaker = createSpeaker({ onStart() {}, onEnd() {} });
  const LANG_KEY = 'travellens.memo.lang';
  let memoLang = (() => { try { return localStorage.getItem(LANG_KEY); } catch { return null; } })();
  if (!MEMO_LANGUAGES.some((l) => l.tag === memoLang)) memoLang = 'zh-CN';
  let editing = null;     // { id|null } while the editor is open

  const memos = () => normalizeMemos(getMemos());
  const persist = (list) => { saveMemos(list); renderMemos(); };

  $('memo-lang').replaceChildren(...MEMO_LANGUAGES.map((l) => new Option(`${l.label} · ${l.native}`, l.tag)));
  $('memo-lang').value = memoLang;
  $('memo-lang').addEventListener('change', () => {
    memoLang = $('memo-lang').value;
    try { localStorage.setItem(LANG_KEY, memoLang); } catch { /* storage blocked */ }
    renderMemos();
  });

  /** Every memo in the same look as the phrase list: Korean small on top, the chosen language big below. */
  function renderMemos() {
    const box = $('memo-list');
    const q = $('phrase-search').value;
    box.replaceChildren();
    const lang = MEMO_LANGUAGES.find((l) => l.tag === memoLang);
    for (const memo of memos().filter((m) => matchesMemo(m, q))) {
      const ko = memo.tr[MY_LANGUAGE.tag] ?? '';
      const text = memo.tr[memoLang];
      const card = el('div', 'memo');
      const main = el('button', 'phrase');
      main.type = 'button';
      const small = memoLang === MY_LANGUAGE.tag ? '' : ko;
      main.append(el('span', 'phrase-ko', small || (text ? '' : '한국어 없음')));
      main.append(el('span', `phrase-zh${text ? '' : ' missing'}`, text || `${lang.label} 번역이 없어요 · 편집에서 적거나 AI로 채우세요`));
      if (!small) main.firstChild.hidden = true;
      main.addEventListener('click', () => text && show(text, small));
      card.append(main);
      const acts = el('div', 'memo-actions');
      const mk = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', fn); acts.append(b); };
      mk('🔊 읽기', 'pill', () => text && speaker.speak(text, memoLang));
      mk('편집', 'pill', () => openEditor(memo));
      mk('삭제', 'pill quiet', () => { if (confirm('이 메모를 지울까요?')) { persist(removeMemo(memos(), memo.id)); playSfx('delete', sfx()); } });
      card.append(acts);
      box.append(card);
    }
  }

  // ---- editor: one box per language; saving is local and never calls an AI
  function openEditor(memo) {
    editing = { id: memo?.id ?? null };
    const box = $('memo-fields');
    box.replaceChildren();
    for (const l of MEMO_LANGUAGES) {
      const wrap = el('label', 'memo-field');
      wrap.append(el('span', '', l.label));
      const ta = el('textarea');
      ta.rows = 2;
      ta.maxLength = 2000;
      ta.dataset.tag = l.tag;
      ta.value = memo?.tr[l.tag] ?? '';
      ta.placeholder = l.tag === MY_LANGUAGE.tag ? '한국어로 적기' : '비워 둬도 돼요';
      wrap.append(ta);
      box.append(wrap);
    }
    $('memo-edit-error').textContent = '';
    $('memo-delete').hidden = !memo;
    $('memo-edit').showModal();
  }
  const readFields = () => Object.fromEntries([...document.querySelectorAll('#memo-fields textarea')].map((t) => [t.dataset.tag, t.value]));

  $('memo-new').addEventListener('click', () => openEditor(null));
  $('memo-cancel').addEventListener('click', () => $('memo-edit').close());
  $('memo-save').addEventListener('click', () => {
    const tr = readFields();
    if (!Object.values(tr).some((v) => v.trim())) { $('memo-edit-error').textContent = '내용을 한 칸 이상 적어 주세요'; return; }
    persist(saveMemo(memos(), editing.id, tr));
    $('memo-edit').close();
    playSfx('add', sfx());
  });
  $('memo-delete').addEventListener('click', () => {
    if (!editing?.id || !confirm('이 메모를 지울까요?')) return;
    persist(removeMemo(memos(), editing.id));
    $('memo-edit').close();
    playSfx('delete', sfx());
  });
  $('memo-fill').addEventListener('click', async () => {
    const btn = $('memo-fill');
    const tr = readFields();
    $('memo-edit-error').textContent = '';
    let req;
    try { req = fillRequest(tr); } catch (e) { $('memo-edit-error').textContent = e.message; return; }
    btn.disabled = true;
    btn.textContent = 'AI 번역 중…';
    try {
      const out = parseFill(await getClient().generate({ system: req.system, prompt: req.prompt, maxTokens: 3000 }), req.tags);
      for (const ta of document.querySelectorAll('#memo-fields textarea')) if (out[ta.dataset.tag] && !ta.value.trim()) ta.value = out[ta.dataset.tag];
      playSfx('ready', sfx());
    } catch (e) {
      $('memo-edit-error').textContent = e.message;
      playSfx('error', sfx());
    } finally {
      btn.disabled = false;
      btn.textContent = '빈 칸을 AI로 채우기';
    }
  });

  function render() {
    renderMemos();
    const box = $('phrase-list');
    box.replaceChildren();
    const groups = findPhrases($('phrase-search').value);
    if (!groups.length) box.append(el('p', 'note', '찾는 문장이 없어요'));
    for (const g of groups) {
      box.append(el('h3', 'phrase-group', g.group));
      for (const [ko, zh] of g.items) {
        const b = el('button', 'phrase');
        b.type = 'button';
        b.append(el('span', 'phrase-ko', ko), el('span', 'phrase-zh', zh));
        b.addEventListener('click', () => show(zh, ko));
        box.append(b);
      }
    }
  }

  function show(zh, ko) {
    $('phrase-big').textContent = zh;
    $('phrase-big-ko').textContent = ko;
    $('phrase-big-ko').hidden = !ko;
    $('phrase-show').showModal();
  }

  $('phrases-open').addEventListener('click', () => { $('phrase-search').value = ''; $('phrase-view').showModal(); render(); });
  $('phrase-close').addEventListener('click', () => $('phrase-view').close());
  $('phrase-search').addEventListener('input', render);
  $('phrase-show').addEventListener('close', () => speaker.stop());
  $('phrase-show').addEventListener('click', () => $('phrase-show').close());
}
