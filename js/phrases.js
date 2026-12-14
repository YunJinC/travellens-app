// "자주 쓰는 말" screen: tap a phrase to show it full screen in large Chinese for the other person.
import { findPhrases } from './core/phrases.js';

const $ = (id) => document.getElementById(id);

export function initPhrases() {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  function render() {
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
    $('phrase-show').showModal();
  }

  $('phrases-open').addEventListener('click', () => { $('phrase-view').showModal(); render(); });
  $('phrase-close').addEventListener('click', () => $('phrase-view').close());
  $('phrase-search').addEventListener('input', render);
  $('phrase-show').addEventListener('click', () => $('phrase-show').close());
}
