// "자주 쓰는 말" screen: tap a phrase to show it full screen in large Chinese for the other person.
import { findPhrases } from './core/phrases.js';
import { MEMO_LANGUAGES, normalizeMemos, addMemo, removeMemo, withTranslation, memoRequest, guessLang, matchesMemo } from './core/memos.js';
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
  const view = new Map(); // memo id -> language tag being shown ('orig' = as written)
  const busy = new Set();
  let memoError = '';

  const memos = () => normalizeMemos(getMemos());
  const persist = (list) => { saveMemos(list); renderMemos(); };

  async function translateMemo(memo, tag) {
    if (memo.tr[tag]) { view.set(memo.id, tag); return renderMemos(); }
    busy.add(memo.id + tag);
    view.set(memo.id, tag);
    memoError = '';
    renderMemos();
    try {
      const out = await getClient().generate({ ...memoRequest(memo.text, tag), maxTokens: 1500 });
      persist(withTranslation(memos(), memo.id, tag, out.trim()));
      playSfx('ready', sfx());
    } catch (e) {
      view.set(memo.id, 'orig');
      memoError = e.message;
      playSfx('error', sfx());
    } finally {
      busy.delete(memo.id + tag);
      renderMemos();
    }
  }

  function renderMemos() {
    const box = $('memo-list');
    const q = $('phrase-search').value;
    box.replaceChildren();
    if (memoError) box.append(el('p', 'note error', memoError));
    for (const memo of memos().filter((m) => matchesMemo(m, q))) {
      const tag = view.get(memo.id) ?? 'orig';
      const card = el('div', 'memo');
      const loading = busy.has(memo.id + tag);
      const text = tag === 'orig' ? memo.text : (memo.tr[tag] ?? '번역 중…');
      card.append(el('p', `memo-text${loading ? ' loading' : ''}`, loading ? '번역 중…' : text));
      const chips = el('div', 'chips');
      for (const [t, label] of [['orig', '원문'], ...MEMO_LANGUAGES.map((l) => [l.tag, l.label])]) {
        const chip = el('button', `chip${t === tag ? ' current' : ''}${memo.tr[t] ? ' done' : ''}`, label);
        chip.type = 'button';
        chip.addEventListener('click', () => (t === 'orig' ? (view.set(memo.id, 'orig'), renderMemos()) : translateMemo(memo, t)));
        chips.append(chip);
      }
      card.append(chips);
      const acts = el('div', 'memo-actions');
      const big = el('button', 'pill', '크게 보기');
      big.type = 'button';
      big.addEventListener('click', () => !loading && show(text, tag === 'orig' ? '' : memo.text));
      const say = el('button', 'pill', '🔊 읽기');
      say.type = 'button';
      say.addEventListener('click', () => !loading && speaker.speak(text, tag === 'orig' ? guessLang(text) : tag));
      const del = el('button', 'pill quiet', '삭제');
      del.type = 'button';
      del.addEventListener('click', () => { if (confirm('이 메모를 지울까요?')) { persist(removeMemo(memos(), memo.id)); playSfx('delete', sfx()); } });
      acts.append(big, say, del);
      card.append(acts);
      box.append(card);
    }
  }

  $('memo-add').addEventListener('click', () => {
    const text = $('memo-text').value;
    if (!text.trim()) return;
    persist(addMemo(memos(), text));
    $('memo-text').value = '';
    playSfx('add', sfx());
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
