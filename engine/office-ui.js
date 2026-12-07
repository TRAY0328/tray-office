/*
 * TRAY Office · 공통 UI 조각
 *   - 빈 화면(아직 문서/시트가 없을 때) 카드: 템플릿을 골라 바로 만듭니다.
 *   - 이름 짓기: 같은 이름이 있으면 "보고서 2" 처럼 비켜 갑니다.
 *   - 상단 도움말(?) 버튼: 튜토리얼을 다시 봅니다.
 *   화면(app/doc/sheet/cut)이 달라도 같은 모양을 쓰도록 여기에 모읍니다.
 */
(function () {
  'use strict';

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  }

  /** 같은 이름이 이미 있으면 "이름 2", "이름 3" … 으로 비켜 갑니다. */
  function uniqueName(base, existing) {
    const taken = new Set((existing || []).map(s => String(s).toLowerCase()));
    let name = base, n = 2;
    while (taken.has(name.toLowerCase())) { name = base + ' ' + n; n++; }
    return name;
  }

  /**
   * 빈 화면.
   *  opts = { icon, title, text, cards:[{ title, sub, onClick }], note, cls }
   */
  function emptyState(opts) {
    opts = opts || {};
    const cards = (opts.cards || []).map(c => el('button', { class: 'ou-empty-card', type: 'button', onclick: c.onClick },
      el('b', null, c.title),
      c.sub ? el('span', null, c.sub) : null));
    return el('div', { class: 'ou-empty' + (opts.cls ? ' ' + opts.cls : '') },
      opts.icon ? el('div', { class: 'ou-empty-ico' }, opts.icon) : null,
      el('h2', null, opts.title || ''),
      opts.text ? el('p', null, opts.text) : null,
      cards.length ? el('div', { class: 'ou-empty-cards' }, cards) : null,
      opts.note ? el('p', { class: 'ou-empty-note' }, opts.note) : null,
      opts.footer || null);
  }

  /** 상단 도움말 버튼 — 튜토리얼이 로드되어 있을 때만 동작합니다. */
  function helpButton(tourId, cls) {
    const b = el('button', { class: 'btn ' + (cls || ''), type: 'button', title: '사용법 튜토리얼 보기', 'aria-label': '사용법 튜토리얼' }, '?');
    b.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      if (window.TrayTutorial) window.TrayTutorial.start(tourId);
    });
    return b;
  }

  /** 튜토리얼 첫 실행 질문 — "다시 보지 않기"를 고르면 다시 뜨지 않습니다. */
  function markTourSeen(id) {
    try { localStorage.setItem('tray-office.tour.' + id, '1'); } catch (e) { /* private mode */ }
  }
  function tourSeen(id) {
    try { return localStorage.getItem('tray-office.tour.' + id) === '1'; } catch (e) { return true; }
  }

  window.TrayOfficeUI = { el, uniqueName, emptyState, helpButton, markTourSeen, tourSeen };
})();
