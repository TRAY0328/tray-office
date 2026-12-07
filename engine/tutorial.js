/*
 * TRAY Office · 인터랙티브 튜토리얼
 *
 *   실제 화면의 버튼·패널을 어둡게 가리고 한 곳만 밝게 비추면서,
 *   옆의 카드로 "여기를 누르면 됩니다"를 알려 줍니다.
 *   · 첫 실행(시작 화면)에서 한 번 자동으로 시작
 *   · 건너뛰기 · 이전 · 다음 · 다시 보기
 *   · 상단 "?" 버튼이나 왼쪽 아래 도움말 버튼으로 언제든 다시 시작
 *   · 한국어 / English (화면 언어를 따릅니다)
 */
(function () {
  'use strict';
  const el = (t, a, ...k) => window.TrayOfficeUI.el(t, a, ...k);
  const q = new URLSearchParams(location.search);
  const KEY = 'tray-office.tour.';
  const lang = () => (window.TRAY_I18N ? window.TRAY_I18N.lang : 'ko');
  const T = s => (window.TRAY_I18N ? window.TRAY_I18N.t(s) : s);

  const TOURS = {
    home: [
      { sel: '.home-hero', title: 'TRAY Office에 오신 것을 환영합니다', text: 'AI가 코드로 쓰고, 사람은 결과를 봅니다. 발표·문서·시트·영상을 한 앱에서 만들 수 있어요.' },
      { sel: '.home-card:nth-child(1)', title: '코드포인트 · 발표', text: '슬라이드 덱입니다. AI에게 "3번 슬라이드를 더 임팩트 있게"처럼 말하면 코드가 바뀌고 화면이 바로 갱신됩니다.' },
      { sel: '.home-card:nth-child(2)', title: '코글 · 문서', text: 'A4 문서를 코드로 씁니다. PDF·한글(hwpx)·워드(docx)로 내보낼 수 있고, 화면의 글자를 눌러 바로 고칠 수도 있어요.' },
      { sel: '.home-card:nth-child(3)', title: '코셀 · 시트', text: '엑셀처럼 계산합니다. 수식·차트·조건부 서식이 모두 코드로 남아서 AI가 고치기 좋습니다.' },
      { sel: '.home-card:nth-child(4)', title: 'TRAY Cut · 영상', text: '영상도 코드로 편집합니다. 원본은 건드리지 않고, 렌더는 ffmpeg가 맡습니다.' },
      { sel: '.tray-chat-fab', title: 'AI 대화', text: '오른쪽 아래 버튼을 누르면 어느 화면에서든 AI와 대화할 수 있습니다. 처음이라면 "AI 연결 가이드"에서 무료 AI를 한 번만 연결하세요.', before: () => {} },
    ],
    deck: [
      { sel: '.rail', title: '슬라이드 목록', text: '왼쪽에는 슬라이드 썸네일이 있습니다. 눌러서 이동하고, AI가 고친 슬라이드는 초록색으로 반짝입니다.' },
      { sel: '.code-wrap', title: '코드 창', text: 'AI는 이 코드를 고칩니다. 직접 고쳐도 오른쪽 미리보기가 바로 바뀌고 자동 저장됩니다.' },
      { sel: '.preview-stage', title: '미리보기', text: '글자를 클릭하면 그 자리에서 고칠 수 있습니다. 고친 내용은 코드에 정확히 반영됩니다.' },
      { sel: '.btn.presenter-btn', title: '발표자 뷰', text: '현재·다음 슬라이드, 노트, 타이머를 한 화면에서 봅니다. 실제 발표는 ▶ 발표 버튼입니다.' },
      { sel: '.tray-chat-fab', title: 'AI에게 고치라고 하기', text: '대화창을 열고 "제목을 더 짧게", "3번 슬라이드에 차트를 넣어 줘"처럼 말해 보세요.' },
    ],
    doc: [
      { sel: '.codepane .code-wrap', title: '문서 코드', text: '제목·문단·표·그림·목차가 모두 코드입니다. AI가 이 코드를 쓰고 고칩니다.' },
      { sel: '.kg-preview', title: 'A4 미리보기', text: '실제 인쇄와 같은 쪽 나눔으로 보여 줍니다. 글자를 눌러 바로 고칠 수 있어요.' },
      { sel: '.menu-wrap', title: '내보내기', text: 'PDF·한글(hwpx)·워드(docx)·HTML·Markdown으로 저장합니다. 인쇄 버튼은 인쇄 창을 엽니다.' },
      { sel: '.tray-chat-fab', title: 'AI에게 맡기기', text: '"3장에 예산 표를 넣고 각주를 달아 줘"처럼 요청하면 문서가 바로 바뀝니다.' },
    ],
    sheet: [
      { sel: '.cs-grid-host', title: '계산되는 표', text: '칸을 눌러 값을 입력하면 수식이 다시 계산됩니다. Enter로 확정, 방향키로 이동합니다.' },
      { sel: '.cs-code', title: '시트 코드', text: '코드 버튼을 누르면 시트 전체가 코드로 보입니다. AI는 이 코드로 표를 고칩니다.' },
      { sel: '.cs-export', title: '내보내기', text: '엑셀(xlsx)·CSV·Markdown·PDF로 저장합니다.' },
      { sel: '.tray-chat-fab', title: 'AI에게 맡기기', text: '"B열에 전월 대비 증감률을 넣어 줘"처럼 요청해 보세요.' },
    ],
    cut: [
      { sel: '.cut-frame', title: 'TRAY Cut 편집 화면', text: '영상 프로젝트를 코드로 표현한 결과를 그대로 보여 줍니다. 이 화면은 확인용이고, 수정은 AI가 코드로 합니다.' },
      { sel: '.topbar .btn.icon', title: '새 영상 프로젝트', text: '＋ 를 눌러 프로젝트를 만들면 편집 화면이 열립니다.' },
      { sel: '.tray-chat-fab', title: 'AI에게 편집 요청', text: '"앞 3초를 자르고 자막을 넣어 줘"처럼 말하면 코드가 바뀌고 미리보기가 다시 그려집니다.' },
    ],
    chat: [
      { sel: '.tc-badge', title: '연결 상태', text: '지금 어떤 AI와 연결되어 있는지 보여 줍니다. 누르면 AI 연결 가이드가 열립니다.', before: () => { if (window.TrayChat && !document.querySelector('.tray-chat.open')) window.TrayChat.toggle(true); } },
      { sel: '.tc-sel', title: 'AI 고르기', text: '연결된 AI 중에서 골라 대화합니다. 무료 로컬 AI부터 API 키 방식까지 있습니다.' },
      { sel: '.tc-input', title: '무엇이든 물어보기', text: '"지금 열린 문서를 더 짧게" 처럼 지금 화면 기준으로 말하면 됩니다. Enter로 보내고 Shift+Enter로 줄을 바꿉니다.' },
    ],
  };

  const state = { tour: null, steps: [], i: 0, roots: [], active: false };

  function buildChrome() {
    const shade = el('div', { class: 'tour-shade' });
    const ring = el('div', { class: 'tour-ring' });
    const card = el('div', { class: 'tour-card', role: 'dialog', 'aria-live': 'polite' });
    const root = el('div', { class: 'tour-root', hidden: true }, shade, ring, card);
    document.body.append(root);
    return { root, shade, ring, card };
  }

  function ensure() {
    if (!state.roots.length) {
      const c = buildChrome();
      state.el = c;
      state.roots.push(c.root);
    }
    return state.el;
  }

  function place(rect, card, ring) {
    const pad = 8;
    ring.style.cssText = `left:${rect.left - pad}px; top:${rect.top - pad}px; width:${rect.width + pad * 2}px; height:${rect.height + pad * 2}px;`;
    const vw = window.innerWidth, vh = window.innerHeight;
    const cw = Math.min(380, vw - 40);
    card.style.width = cw + 'px';
    const h = card.offsetHeight || 190;
    // 화면을 크게 차지하는 대상(코드 창·표)은 카드를 아래쪽에 괴서 둡니다.
    if (rect.height > vh * 0.45) {
      card.style.left = Math.max(16, Math.min(vw - cw - 16, rect.left + 24)) + 'px';
      card.style.top = Math.max(16, vh - h - 24) + 'px';
      return;
    }
    let top = rect.bottom + 16;
    if (top + h > vh - 16) top = Math.max(16, rect.top - h - 16);
    let left = rect.left + rect.width / 2 - cw / 2;
    left = Math.max(16, Math.min(vw - cw - 16, left));
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  function target(sel) {
    const list = String(sel).split(',');
    for (const s of list) {
      const n = document.querySelector(s.trim());
      if (n) return n;
    }
    return null;
  }

  function show(i) {
    const { root, card, ring } = ensure();
    const steps = state.steps;
    if (!steps.length) return close();
    i = Math.max(0, Math.min(steps.length - 1, i));
    state.i = i;
    const st = steps[i];
    const node = target(st.sel);
    if (st.before) { try { st.before(); } catch (e) { /* step hook */ } }
    root.hidden = false;
    // 카드 내용을 먼저 채우고(높이를 알기 위해), 그다음 위치를 잡습니다.
    card.style.transform = '';
    card.textContent = '';
    card.append(
      el('div', { class: 'tour-step' }, `${i + 1} / ${steps.length}`),
      el('h3', null, T(st.title)),
      el('p', null, T(st.text)),
      el('div', { class: 'tour-actions' },
        el('button', { class: 'tour-btn', type: 'button', onclick: () => close(true) }, T('건너뛰기')),
        el('span', { class: 'grow' }),
        i > 0 ? el('button', { class: 'tour-btn', type: 'button', onclick: () => show(i - 1) }, T('이전')) : null,
        el('button', { class: 'tour-btn primary', type: 'button', onclick: () => (i + 1 >= steps.length ? close(true) : show(i + 1)) }, i + 1 >= steps.length ? T('완료') : T('다음')),
      ));
    if (!node) {
      // 대상이 없는 화면이면 가운데 카드로 안내합니다(튜토리얼이 끊기지 않게).
      ring.style.cssText = 'left:50%;top:50%;width:0;height:0;';
      card.style.left = '50%';
      card.style.top = '50%';
      card.style.transform = 'translate(-50%,-50%)';
    } else {
      try { node.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* ignore */ }
      const r = node.getBoundingClientRect();
      place(r, card, ring);
    }
    state.el.shade.style.pointerEvents = 'none';
  }

  function close(done) {
    state.active = false;
    if (state.el) {
      state.el.root.hidden = true;
      state.el.card.textContent = '';
    }
    if (done && state.tour) markSeen(state.tour);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
  }

  /** 발표 중에는 튜토리얼을 띄우지 않습니다. */
  function presenting() { return !!document.querySelector('.present-layer'); }

  function onResize() { if (state.active) show(state.i); }
  function onKey(e) {
    if (!state.active) return;
    if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); show(state.i + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); show(state.i - 1); }
  }

  function markSeen(id) {
    try { localStorage.setItem(KEY + id, '1'); } catch (e) { /* private mode */ }
  }
  function seen(id) {
    try { return localStorage.getItem(KEY + id) === '1'; } catch (e) { return true; }
  }

  function currentTour() {
    if (q.get('doc') != null || q.get('view') === 'doc') return 'doc';
    if (q.get('sheet') != null) return 'sheet';
    if (q.get('cut') != null) return 'cut';
    if (q.get('deck') != null) return 'deck';
    return 'home';
  }

  function start(id, opts) {
    opts = opts || {};
    const tour = id || currentTour();
    const steps = TOURS[tour] || [];
    if (!steps.length) return;
    if (presenting()) return;
    // 다른 창(연결 가이드)이 열려 있으면 먼저 닫습니다.
    if (window.TrayAIGuide && document.getElementById('tray-ai-guide')) {
      const x = document.querySelector('#tray-ai-guide .ag-x');
      if (x) x.click();
    }
    state.tour = tour;
    state.steps = steps;
    state.active = true;
    ensure();
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    show(opts.step || 0);
  }

  /* ── 왼쪽 아래 도움말 버튼 (시작 화면) ──
       편집기 화면은 상단 툴바에 「?」 버튼이 있어 겹치지 않게 띄우지 않습니다. */
  function helpButton() {
    if (q.get('view') === 'presenter' || q.get('capture') || q.get('print') || window.__TRAY_EMBED__ || window.__KG_EMBED__) return;
    if (document.querySelector('.topbar, .cs-top')) return;
    const b = el('button', { class: 'tour-help', type: 'button', title: T('사용법 보기'), 'aria-label': T('사용법 보기') }, '?');
    const menu = el('div', { class: 'tour-menu', hidden: true });
    const tours = [
      ['home', '시작 화면 둘러보기'],
      ['deck', '코드포인트(발표) 사용법'],
      ['doc', '코글(문서) 사용법'],
      ['sheet', '코셀(시트) 사용법'],
      ['cut', 'TRAY Cut(영상) 사용법'],
      ['chat', 'AI 대화 사용법'],
    ];
    tours.forEach(([id, label]) => menu.append(el('button', {
      class: 'tour-mi', type: 'button', onclick: () => { menu.hidden = true; start(id); },
    }, T(label))));
    menu.append(el('button', {
      class: 'tour-mi', type: 'button', onclick: () => { menu.hidden = true; if (window.TrayAIGuide) window.TrayAIGuide.open(); },
    }, T('AI 연결 가이드')));
    b.addEventListener('click', e => { e.stopPropagation(); menu.hidden = !menu.hidden; });
    document.addEventListener('click', e => { if (!menu.contains(e.target) && e.target !== b) menu.hidden = true; });
    document.body.append(el('div', { class: 'tour-help-wrap' }, b, menu));
  }

  function boot() {
    helpButton();
    // 첫 실행: 시작 화면에서 한 번만 자동으로 안내합니다.
    //  (연결 가이드 링크 ?ai=1 처럼 다른 창이 먼저 뜨는 경우에는 자동 시작하지 않음)
    const quiet = q.get('ai') || q.get('print') || q.get('view') === 'presenter' || q.get('tour') === '0' || q.get('capture');
    if (currentTour() === 'home' && !seen('home') && !quiet) {
      setTimeout(() => { if (!state.active) start('home'); }, 900);
    }
  }

  window.TrayTutorial = { start, close, get active() { return state.active; }, tours: TOURS, helpButton };
  if (window.TRAY_I18N) window.TRAY_I18N.ready(boot); else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
