// Menu translation screen: collect photos -> one LLM call -> Korean menu -> order sheet for the waiter.
import { openCamera, closeCamera, snapFrame, fileToFrame, cropImage } from './platform/camera.js';
import { menuRequest, parseMenu, MAX_MENU_PHOTOS, allItems, setQty, orderLines, orderTotal, matches } from './core/menu.js';

const $ = (id) => document.getElementById(id);
const SAVED = 'travellens.menu';
const EDGE = 1600; // menus are small print: keep more pixels than for scenes

export function initMenu({ getClient }) {
  let photos = [];       // [{ mimeType, data, dataUrl }]
  let menu = null;
  let cart = new Map();
  let job = null;
  let cameraOn = false;
  let timer = null;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  function stage(name) {
    for (const s of ['capture', 'busy', 'result', 'show']) $(`menu-${s}`).hidden = s !== name;
    $('menu-title').textContent = name === 'result' || name === 'show' ? (menu?.restaurant || '한글 메뉴판') : '메뉴판 번역';
  }

  // ------------------------------------------------------------ capture

  function hint(text) { $('menu-hint').textContent = text; $('menu-hint').hidden = !text; }

  async function startCamera() {
    hint('카메라를 켜는 중…');
    try {
      await openCamera($('menu-video'));
      cameraOn = true;
      hint('');
    } catch (e) {
      cameraOn = false;
      hint(e.name === 'NotAllowedError' ? '카메라 권한이 없어요. 앨범에서 사진을 고를 수 있어요' : '카메라를 열지 못했어요. 앨범에서 사진을 고를 수 있어요');
    }
    renderCapture();
  }

  function stopCamera() { closeCamera($('menu-video')); cameraOn = false; }

  function renderCapture() {
    const full = photos.length >= MAX_MENU_PHOTOS;
    $('menu-snap').disabled = !cameraOn || full;
    $('menu-album').disabled = full;
    $('menu-make').disabled = photos.length === 0;
    $('menu-make').textContent = photos.length ? `한글 메뉴판 만들기 · ${photos.length}장 (${(photos.reduce((n, p) => n + p.data.length * 0.75, 0) / 1048576).toFixed(1)}MB)` : '한글 메뉴판 만들기';
    if (cameraOn) hint(photos.length ? '' : '메뉴판을 한 면씩 찍어 주세요. 여러 장 가능');
    $('menu-thumbs').replaceChildren(...photos.map((p, i) => {
      const li = el('li', 'thumb');
      const img = el('img');
      img.src = p.dataUrl;
      img.alt = `${i + 1}번째 사진`;
      const x = el('button', 'x', '삭제');
      x.type = 'button';
      x.setAttribute('aria-label', `${i + 1}번째 사진 삭제`);
      x.addEventListener('click', () => { photos.splice(i, 1); renderCapture(); });
      li.append(img, x);
      return li;
    }));
    const saved = loadSaved();
    $('menu-last').hidden = !saved || photos.length > 0;
    if (saved) $('menu-last').textContent = `지난 메뉴판 다시 보기${saved.menu.restaurant ? ` · ${saved.menu.restaurant}` : ''}`;
  }

  function snap() {
    if (photos.length >= MAX_MENU_PHOTOS) return;
    try {
      photos.push(snapFrame($('menu-video'), EDGE));
      $('menu-video').classList.add('flash');
      setTimeout(() => $('menu-video').classList.remove('flash'), 160);
    } catch (e) {
      hint(e.message);
    }
    renderCapture();
  }

  async function addFiles(files) {
    for (const f of [...files].slice(0, MAX_MENU_PHOTOS - photos.length)) {
      try { photos.push(await fileToFrame(f, EDGE)); } catch { hint('읽을 수 없는 사진은 건너뛰었어요'); }
    }
    renderCapture();
  }

  // ------------------------------------------------------------ translate

  async function make() {
    if (!photos.length) return;
    stopCamera();
    stage('busy');
    const started = performance.now();
    $('menu-busy-text').textContent = `메뉴판 ${photos.length}장을 읽는 중…`;
    timer = setInterval(() => {
      $('menu-busy-text').textContent = `메뉴판 ${photos.length}장을 읽는 중… ${Math.round((performance.now() - started) / 1000)}초`;
    }, 500);
    job = new AbortController();
    const mine = job;
    try {
      const reply = await getClient().generate({
        ...menuRequest(),
        images: photos.map(({ mimeType, data }) => ({ mimeType, data })),
        maxTokens: 8000,
        signal: mine.signal,
      });
      if (mine.signal.aborted) return;
      menu = parseMenu(reply, photos.length);
      $('menu-busy-text').textContent = '음식 사진을 정리하는 중…';
      await Promise.all(allItems(menu).filter((it) => it.img).map(async (it) => {
        it.thumb = await cropImage(photos[it.img.p].dataUrl, it.img.box);
        it.big = await cropImage(photos[it.img.p].dataUrl, it.img.box, 900); // in memory only: too large to store
      }));
      if (mine.signal.aborted) return;
      cart = new Map();
      save();
      showResult();
    } catch (e) {
      if (mine.signal.aborted) return;
      stage('capture');
      hint(e.message);
      await startCamera();
      hint(e.message);
    } finally {
      clearInterval(timer);
    }
  }

  // ------------------------------------------------------------ result

  function save() {
    try { localStorage.setItem(SAVED, JSON.stringify({ at: Date.now(), menu }, (k, v) => (k === 'big' ? undefined : v))); } catch { /* full or private mode: not essential */ }
  }

  function loadSaved() {
    try {
      const v = JSON.parse(localStorage.getItem(SAVED));
      return v?.menu?.sections?.length ? v : null;
    } catch { return null; }
  }

  function showResult() {
    stage('result');
    $('menu-search').value = '';
    renderSections();
    renderList();
    renderOrderButton();
    $('menu-note').hidden = !allItems(menu).some((it) => it.thumb);
  }

  function renderSections() {
    const chips = menu.sections.map((s, i) => {
      const b = el('button', 'chip', s.ko);
      b.type = 'button';
      b.addEventListener('click', () => {
        const target = $('menu-list').querySelector(`[data-section="${i}"]`);
        if (target) $('menu-list').scrollTo({ top: target.offsetTop - 4, behavior: 'smooth' });
      });
      return b;
    });
    $('menu-sections').replaceChildren(...chips);
    $('menu-sections').hidden = chips.length < 2;
  }

  function stepper(item) {
    const box = el('div', 'qty');
    const qty = cart.get(item.id) ?? 0;
    const add = (n) => { cart = setQty(cart, item.id, (cart.get(item.id) ?? 0) + n); renderList(true); renderOrderButton(); };
    if (qty === 0) {
      const b = el('button', 'add', '담기');
      b.type = 'button';
      b.addEventListener('click', () => add(1));
      box.append(b);
    } else {
      const minus = el('button', 'step', '−');
      const plus = el('button', 'step', '+');
      minus.type = 'button';
      plus.type = 'button';
      minus.setAttribute('aria-label', `${item.ko} 하나 빼기`);
      plus.setAttribute('aria-label', `${item.ko} 하나 더`);
      minus.addEventListener('click', () => add(-1));
      plus.addEventListener('click', () => add(1));
      box.append(minus, el('span', 'n', String(qty)), plus);
    }
    return box;
  }

  function renderList(keepScroll = false) {
    const top = $('menu-list').scrollTop;
    const q = $('menu-search').value;
    const nodes = [];
    menu.sections.forEach((s, i) => {
      const items = s.items.filter((it) => matches(it, q));
      if (!items.length) return;
      const head = el('h3', 'sec');
      head.dataset.section = String(i);
      head.append(el('span', '', s.ko), ...(s.name && s.name !== s.ko ? [el('small', '', s.name)] : []));
      nodes.push(head);
      for (const it of items) {
        const row = el('article', `item${cart.has(it.id) ? ' picked' : ''}`);
        if (it.thumb) {
          const pic = el('button', 'pic');
          pic.type = 'button';
          pic.title = '눌러서 크게 보기';
          pic.setAttribute('aria-label', `${it.ko} 사진 크게 보기`);
          const img = el('img');
          img.src = it.thumb;
          img.alt = '';
          pic.append(img);
          pic.addEventListener('click', () => zoom(it));
          row.append(pic);
        }
        const text = el('div', 'text');
        text.append(el('p', 'ko', it.ko));
        if (it.name && it.name !== it.ko) text.append(el('p', 'orig', it.name));
        if (it.desc) text.append(el('p', 'desc', it.desc));
        if (it.tags.length) {
          const tags = el('p', 'tags');
          for (const t of it.tags) tags.append(el('span', `tag t-${t === '추천' ? 'best' : t === '매운맛' ? 'hot' : 'plain'}`, t));
          text.append(tags);
        }
        const side = el('div', 'side');
        if (it.price) side.append(el('p', 'price', it.price));
        side.append(stepper(it));
        row.append(text, side);
        nodes.push(row);
      }
    });
    if (!nodes.length) nodes.push(el('p', 'empty', q ? '검색 결과가 없어요' : '메뉴가 없어요'));
    $('menu-list').replaceChildren(...nodes);
    if (keepScroll) $('menu-list').scrollTop = top;
  }

  let zoomed = null;
  function zoom(it) {
    zoomed = it;
    $('zoom-img').src = it.big || it.thumb;
    $('zoom-cap').textContent = it.ko;
    $('menu-zoom').hidden = false;
    $('zoom-close').focus();
  }
  function unzoom() { $('menu-zoom').hidden = true; $('zoom-img').removeAttribute('src'); zoomed = null; }
  $('zoom-close').addEventListener('click', unzoom);
  $('menu-zoom').addEventListener('click', (ev) => { if (ev.target.id !== 'zoom-hide') unzoom(); });
  $('zoom-hide').addEventListener('click', () => { if (zoomed) { zoomed.thumb = ''; zoomed.big = ''; save(); } unzoom(); renderList(true); $('menu-note').hidden = !allItems(menu).some((x) => x.thumb); });

  function renderOrderButton() {
    const count = [...cart.values()].reduce((a, b) => a + b, 0);
    $('menu-order').disabled = count === 0;
    $('menu-order').textContent = count ? `주문서 보기 · ${count}개` : '주문서 보기';
  }

  // ------------------------------------------------------------ order sheet (for the waiter)

  function showOrder() {
    const lines = orderLines(menu, cart);
    $('menu-lines').replaceChildren(...lines.map((l) => {
      const li = el('li', 'line');
      li.append(el('span', 'q', `${l.qty}`), el('span', 'o', l.name));
      if (l.ko && l.ko !== l.name) li.append(el('span', 'k', l.ko));
      return li;
    }));
    const total = orderTotal(lines);
    $('menu-total').textContent = total === null ? '' : `합계 약 ${total.toLocaleString('ko-KR')}${menu.currency ? ` ${menu.currency}` : ''} (메뉴판 가격 기준, 참고용)`;
    stage('show');
  }

  // ------------------------------------------------------------ open / close

  async function open() {
    photos = [];
    job?.abort();
    $('menu-search').value = '';
    stage('capture');
    renderCapture();
    if (!$('menu-view').open) $('menu-view').showModal();
    await startCamera();
  }

  function close() {
    unzoom();
    job?.abort();
    clearInterval(timer);
    stopCamera();
    if ($('menu-view').open) $('menu-view').close();
  }

  $('menu-open').addEventListener('click', open);
  $('menu-close').addEventListener('click', close);
  $('menu-view').addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
  $('menu-snap').addEventListener('click', snap);
  $('menu-album').addEventListener('click', () => $('menu-file').click());
  $('menu-file').addEventListener('change', async () => { await addFiles($('menu-file').files); $('menu-file').value = ''; });
  $('menu-make').addEventListener('click', make);
  $('menu-cancel').addEventListener('click', async () => { job?.abort(); clearInterval(timer); stage('capture'); await startCamera(); });
  $('menu-last').addEventListener('click', () => {
    const saved = loadSaved();
    if (!saved) return;
    stopCamera();
    menu = saved.menu;
    cart = new Map();
    showResult();
  });
  $('menu-search').addEventListener('input', () => renderList());
  $('menu-order').addEventListener('click', showOrder);
  $('menu-back').addEventListener('click', () => { stage('result'); renderList(true); renderOrderButton(); });
  $('menu-clear').addEventListener('click', () => { cart = new Map(); stage('result'); renderList(true); renderOrderButton(); });
  $('menu-new').addEventListener('click', async () => { photos = []; stage('capture'); renderCapture(); await startCamera(); });

  return { open, close, allItems };
}
