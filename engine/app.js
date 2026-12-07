/*
 * TRAY Point · 앱 (편집기 / 발표자 뷰 / 뷰어 / 캡처 / 인쇄)
 */
(function () {
  'use strict';
  const P = TrayParser, R = TrayRender, V = TrayViz, S = TraySchema, FX = TrayFX, Player = TrayPlayer;
  const { h } = V;
  const $ = (s, r) => (r || document).querySelector(s);
  const debounce = (fn, ms) => { let t; const f = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; f.flush = () => { clearTimeout(t); }; return f; };
  const q = new URLSearchParams(location.search);
  const CH = 'tray-sync';

  // ───────── 인쇄(PDF) 루트 ─────────
  const Print = {
    build(model, opts) {
      Print.clear();
      const root = h('div', { class: 'tp-print measure' });
      R.applyTheme(root, model, model.meta.theme);
      const pages = model.slides.map((sm, i) => {
        const r = R.renderSlide(model, i, { base: opts.base, assets: opts.assets, static: true });
        const pg = h('div', { class: 'print-page' }, r.el); root.append(pg);
        if (sm.theme) R.applyTheme(r.el, model, sm.theme);
        return r.el;
      });
      document.body.append(root);
      pages.forEach(el => { R.layoutDynamic(el); R.runCounters(el, true); });
      root.classList.remove('measure');
      return root;
    },
    clear() { document.querySelectorAll('.tp-print').forEach(x => x.remove()); },
  };
  window.addEventListener('beforeprint', () => { if (window.__trayModel && !document.querySelector('.tp-print')) Print.build(window.__trayModel, window.__trayOpts || {}); });
  window.addEventListener('afterprint', () => { if (!q.get('print')) Print.clear(); });

  // ───────── 공통: 모델 로드/테마 적용 ─────────
  function applyThemeTo(el, model, name) {
    (el.__tk || []).forEach(k => el.style.removeProperty(k)); el.__tk = [];
    const ti = R.themeInfo(model, name);
    el.dataset.theme = ti.base;
    for (const k in ti.vars) { el.style.setProperty(k, ti.vars[k]); el.__tk.push(k); }
  }
  const slideHashes = m => m.slides.map(s => P.hash(m.source.slice(s.start, s.end)));

  async function api(path, opts) {
    const r = await fetch(path, opts);
    if (!r.ok) { let m = r.statusText; try { m = (await r.json()).error || m; } catch (e) {} throw new Error(m); }
    return r.json();
  }
  const post = (path, body, method) => api(path, { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // ───────── 로컬 모드용 기본 예제 ─────────
  const LOCAL_SAMPLE = `<deck theme="tray-white" title="TRAY Point" transition="fade" numbers="true" progress="true">
  <slide layout="title">
    <particles type="network" count="60"/>
    <h1 anim="up">TRAY Point</h1>
    <p class="sub" anim="up" delay="200">코드로 만드는 프레젠테이션</p>
  </slide>
  <slide>
    <h2>왼쪽 코드를 고치면 오른쪽이 바로 바뀝니다</h2>
    <ul animate="steps"><li>글자는 화면에서 직접 클릭해서 고칠 수 있어요</li><li>AI는 코드만 쓰면 됩니다</li></ul>
    <notes>서버 없이 연 로컬 모드입니다. 서버를 켜면 AI 연동(CLI·MCP)이 활성화됩니다.</notes>
  </slide>
</deck>
`;

  // ═══════════════════════════ 편집기 ═══════════════════════════
  class Editor {
    constructor(root) {
      this.root = root; this.name = q.get('deck') || ''; this.mode = 'local'; this.follow = true;
      this.source = ''; this.model = null; this.hashes = []; this.lastHash = ''; this.dirty = false; this.idx = 0; this.info = null;
    }
    async start() {
      try { const d = await api('/api/decks'); this.mode = 'server'; this.decks = d.decks; this.info = await api('/api/info').catch(() => null); }
      catch (e) { this.mode = 'local'; this.decks = []; }
      if (this.mode === 'server') {
        if (!this.name || !this.decks.find(d => d.name === this.name)) this.name = (this.decks[0] || {}).name || '';
      }
      this.buildUI();
      if (this.mode === 'server' && !this.decks.length) { this.showEmpty(); this.connect(); return; }
      await this.load();
      if (this.mode === 'server') this.connect();
    }

    // 아직 발표(덱)가 없을 때: 테마를 골라 바로 시작합니다.
    showEmpty() {
      this.hideEmpty();
      this.workspaceEl.style.display = 'none';
      // 발표가 없으면 덱/테마 선택은 감춥니다(툴바의 다른 버튼은 그대로).
      this.sel.hidden = true; this.themeSel.hidden = true;
      const themes = [
        { id: 'tray-white', label: '화이트', sub: '밝은 기본 테마' },
        { id: 'tray-dark', label: '다크', sub: '어두운 발표장' },
        { id: 'tray-ocean', label: '오션', sub: '파란 계열' },
        { id: 'tray-sunset', label: '선셋', sub: '따뜻한 색' },
      ];
      this.emptyEl = window.TrayOfficeUI.emptyState({
        icon: '▶',
        title: '아직 발표가 없습니다',
        text: '테마를 고르면 새 발표를 만들고 편집기를 엽니다. 만든 뒤에는 AI 대화로 “표지 다음에 목차를 넣어 줘”처럼 요청하세요.',
        cards: themes.map(t => ({ title: t.label, sub: t.sub, onClick: () => this.createDeck(t.id, t.label) })),
        note: '내보내기: 단일 HTML · PDF · 코드(.tp.html)',
      });
      this.root.append(this.emptyEl);
    }
    hideEmpty() { if (this.emptyEl) { this.emptyEl.remove(); this.emptyEl = null; } if (this.workspaceEl) this.workspaceEl.style.display = ''; this.sel.hidden = false; this.themeSel.hidden = false; }

    async createDeck(theme, label) {
      const base = label ? label + ' 발표' : '새 발표';
      const name = window.TrayOfficeUI ? window.TrayOfficeUI.uniqueName(base, this.decks.map(d => d.name)) : base;
      try {
        const r = await post('/api/deck/new', { name, title: base, theme });
        this.hideEmpty();
        this.decks = (await api('/api/decks')).decks;
        this.name = r.name;
        history.replaceState(null, '', '?deck=' + encodeURIComponent(this.name));
        await this.load();
        this.toast('새 발표를 만들었습니다');
      } catch (e) { this.toast('발표를 만들지 못했습니다: ' + e.message); }
    }
    // ───── UI ─────
    buildUI() {
      const r = this.root; r.className = 'editor';
      this.sel = h('select', { class: 'sel', title: '덱 선택' });
      this.themeSel = h('select', { class: 'sel', title: '테마' });
      this.status = h('span', { class: 'pill' }, '연결 중…');
      const btn = (label, fn, cls, title) => { const b = h('button', { class: 'btn ' + (cls || ''), type: 'button', title: title || '' }, label); b.addEventListener('click', fn); return b; };
      this.followChk = h('input', { type: 'checkbox', checked: '' }); this.followChk.checked = true;
      this.followChk.addEventListener('change', () => { this.follow = this.followChk.checked; });
      const exportBtn = btn('내보내기 ▾', e => { e.stopPropagation(); this.menu.classList.toggle('show'); }, '', '발표용 파일로 저장');
      this.menu = h('div', { class: 'menu' },
        this.mi('단일 HTML 파일 (인터넷 없이 발표)', () => this.exportHtml()),
        this.mi('PDF로 저장 (인쇄 창)', () => this.exportPdf()),
        this.mi('코드(.tp.html) 다운로드', () => this.downloadCode()),
        this.mi('코드 복사', () => { navigator.clipboard && navigator.clipboard.writeText(this.code.value); this.toast('코드를 복사했습니다'); }));
      document.addEventListener('click', () => this.menu.classList.remove('show'));
      const top = h('header', { class: 'topbar' },
        h('div', { class: 'logo' }, h('i'), h('span', null, 'TRAY Point')),
        this.sel, btn('＋', () => this.newDeck(), 'icon', '새 덱'),
        this.themeSel,
        h('span', { class: 'grow' }),
        h('label', { class: 'chk', title: 'AI가 파일을 고치면 그 슬라이드로 따라가서 보여줍니다' }, this.followChk, 'AI 따라가기'),
        this.status,
        btn('AI 연결', () => this.showAI(), '', 'CLI·MCP로 AI와 연결하는 방법'),
        (window.TrayOfficeUI ? window.TrayOfficeUI.helpButton('deck') : h('span')),
        btn('개요', () => this.player.toggleOverview(), '', '슬라이드 개요 (O)'),
        btn('발표자 뷰', () => this.openPresenter(), 'presenter-btn', '발표자 뷰 — 현재/다음 슬라이드 · 노트 · 타이머 (P)'),
        h('span', { class: 'menu-wrap' }, exportBtn, this.menu),
        (window.TRAY_I18N ? window.TRAY_I18N.settingsButton() : h('span')),
        btn('▶ 발표', () => this.present(), 'primary', '전체화면 발표 (Ctrl+Enter)'));
      // 썸네일
      this.rail = h('aside', { class: 'rail' });
      // 코드창
      this.code = h('textarea', { class: 'code', spellcheck: 'false', wrap: 'off', 'aria-label': '덱 코드' });
      this.gutter = h('pre', { class: 'gutter' });
      this.diagBox = h('div', { class: 'diag' });
      this.codeTab = h('div', { class: 'tab-head' }, h('b', null, '코드'), h('span', { class: 'grow' }), this.diagBadge = h('span', { class: 'badge-ok' }, '문제 없음'));
      const codepane = h('section', { class: 'codepane' }, this.codeTab, h('div', { class: 'code-wrap' }, this.gutter, this.code), this.diagBox);
      // 프리뷰
      this.prevHost = h('div', { class: 'preview-stage' });
      this.posLabel = h('span', { class: 'poslbl' }, '');
      const pbtn = (label, fn, title) => { const b = h('button', { class: 'btn sm', type: 'button', title }, label); b.addEventListener('click', fn); return b; };
      const bar = h('div', { class: 'previewbar' }, pbtn('‹', () => this.player.prev(), '이전 (←)'), this.posLabel, pbtn('›', () => this.player.next(), '다음 (→)'),
        h('span', { class: 'grow' }),
        h('span', { class: 'hint' }, '글자를 클릭하면 직접 고칠 수 있어요'),
        pbtn('↻ 애니메이션 보기', () => this.player.replaySlide(), '현재 슬라이드 등장 효과 다시 재생'));
      const prevPane = h('section', { class: 'previewpane' }, this.prevHost, bar);
      this.workspaceEl = h('main', { class: 'workspace' }, this.rail, codepane, prevPane);
      r.append(top, this.workspaceEl, this.toastEl = h('div', { class: 'toast' }));
      document.title = 'TRAY Point';

      this.sel.addEventListener('change', () => { this.name = this.sel.value; history.replaceState(null, '', '?deck=' + encodeURIComponent(this.name)); this.load(); });
      this.themeSel.addEventListener('change', () => this.setTheme(this.themeSel.value));
      this.code.addEventListener('input', () => { this.dirty = true; this.onCodeInput(); });
      this.code.addEventListener('scroll', () => { this.gutter.scrollTop = this.code.scrollTop; });
      this.code.addEventListener('keydown', e => {
        if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); }
      });
      const caret = debounce(() => this.onCaret(), 80);
      this.code.addEventListener('keyup', caret); this.code.addEventListener('click', caret);
      document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); this.present(); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); this.saveNow(); }
        else if (e.key === 'F5') { e.preventDefault(); this.present(); }
      });

      this.player = new Player(this.prevHost, {
        mode: 'preview', keyboard: 'focus', base: '/files/', editable: true, showAll: true,
        onChange: st => this.onSlideChange(st), onCommit: c => this.commitEdit(c), onPresenter: () => this.openPresenter(),
      });
      this.player._themeChanged = name => { this.themeSel.value = name; applyThemeTo(this.rail, this.model, name); };
      FX.onLevel((lv, why) => { if (why) this.toast(why); });
    }
    mi(label, fn) { const b = h('button', { class: 'mi', type: 'button' }, label); b.addEventListener('click', fn); return b; }
    toast(msg) { this.toastEl.textContent = msg; this.toastEl.classList.add('show'); clearTimeout(this._tt); this._tt = setTimeout(() => this.toastEl.classList.remove('show'), 2200); }
    setStatus(ok, text) { this.status.className = 'pill ' + (ok === true ? 'ok' : ok === false ? 'bad' : ''); this.status.textContent = text; }

    // ───── 로드/저장 ─────
    async load() {
      let src, hash = '';
      if (this.mode === 'server') {
        this.sel.textContent = '';
        this.decks.forEach(d => this.sel.append(h('option', { value: d.name, 'data-i18n-skip': '' }, d.title ? `${d.title}  ·  ${d.name}` : d.name)));
        if (!this.decks.length) { this.sel.append(h('option', { value: '' }, '(덱 없음)', 'data-i18n-skip', '')); src = LOCAL_SAMPLE; }
        else {
          this.sel.value = this.name;
          const d = await api('/api/deck?name=' + encodeURIComponent(this.name));
          src = d.source; hash = d.hash;
        }
        this.setStatus(true, '● 실시간 연결');
      } else {
        this.sel.append(h('option', null, '로컬 덱'));
        this.sel.disabled = true;
        src = localStorage.getItem('tray.local.deck') || LOCAL_SAMPLE;
        this.setStatus(null, '로컬 모드 (서버 없음)');
      }
      this.lastHash = hash || P.hash(src);
      if (window.TraySheetEmbed && /<chart\b[^>]*\bsrc=/.test(src)) { try { await window.TraySheetEmbed.prefetch([src]); } catch (e) {} }
      this.apply(src, { index: 0, fresh: true });
      this.code.value = this.model.source; this.updateGutter();
    }
    connect() {
      const es = new EventSource('/events');
      es.onopen = () => this.setStatus(true, '● 실시간 연결');
      es.onerror = () => this.setStatus(false, '연결 끊김 — 다시 연결 중…');
      es.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } this.onEvent(m); };
      this.es = es;
    }
    async onEvent(m) {
      if (m.type === 'decks') { try { this.decks = (await api('/api/decks')).decks; const cur = this.name; this.sel.textContent = ''; this.decks.forEach(d => this.sel.append(h('option', { value: d.name, 'data-i18n-skip': '' }, d.title ? `${d.title}  ·  ${d.name}` : d.name))); this.sel.value = cur; } catch (e) {} return; }
      if (m.type === 'goto' && m.deck === this.name) { this.player.goto(m.index, m.step || 0, { dir: 1 }); return; }
      if (m.type === 'deck' && m.name === this.name) {
        if (m.hash === this.lastHash) return;
        if (document.activeElement === this.code && this.dirty) { this.toast('⚠ 파일이 외부에서 바뀌었지만, 지금 입력 중이라 반영하지 않았습니다'); return; }
        const d = await api('/api/deck?name=' + encodeURIComponent(this.name));
        if (d.hash === this.lastHash) return;
        this.lastHash = d.hash;
        const old = this.hashes.slice();
        this.apply(d.source, { external: true });
        const st = this.code.scrollTop; this.code.value = this.model.source; this.code.scrollTop = st; this.updateGutter();
        const changed = [];
        this.hashes.forEach((x, i) => { if (old[i] !== x) changed.push(i); });
        if (changed.length) {
          this.flash(changed);
          this.toast(`✨ AI가 슬라이드 ${changed.map(i => i + 1).slice(0, 4).join(', ')}${changed.length > 4 ? ' 외' : ''}번을 수정했습니다`);
          if (this.follow) this.player.goto(changed[0], this.player.max[changed[0]] || 0, { dir: changed[0] >= this.idx ? 1 : -1 });
        }
      }
    }
    flash(list) { list.forEach(i => { const t = this.rail.children[i]; if (t) { t.classList.remove('flash'); void t.offsetWidth; t.classList.add('flash'); } }); }
    onCodeInput() {
      this.updateGutter();
      this.apply(this.code.value, { fromUser: true });
      this.saveSoon();
    }
    saveSoon() { clearTimeout(this._st); this._st = setTimeout(() => this.saveNow(), 650); }
    async saveNow() {
      clearTimeout(this._st);
      const src = this.code.value;
      this.lastHash = P.hash(src);
      try {
        if (this.mode === 'server' && this.name) await post('/api/deck', { name: this.name, source: src, force: true }, 'PUT');
        else if (this.mode === 'local') localStorage.setItem('tray.local.deck', src);
        this.dirty = false;
        if (this.mode === 'server') this.setStatus(true, '● 저장됨');
        setTimeout(() => this.mode === 'server' && this.setStatus(true, '● 실시간 연결'), 1200);
      } catch (e) { this.setStatus(false, '저장 실패: ' + e.message); }
    }

    // ───── 모델 적용 ─────
    apply(src, o) {
      o = o || {};
      const prevCount = this.model ? this.model.slides.length : -1;
      this.model = TrayRender.buildModel(src);
      window.__trayModel = this.model; window.__trayOpts = { base: '/files/' };
      const newHashes = slideHashes(this.model);
      const index = o.index != null ? o.index : this.player.idx;
      this.player.setModel(this.model, { index: Math.max(0, index), step: 9999, silent: true });
      this.idx = this.player.idx;
      this.renderRail(prevCount !== this.model.slides.length || o.fresh, newHashes);
      this.hashes = newHashes;
      this.fillThemes();
      this.showDiagnostics();
      this.markRail(); this.updatePos();
      if (this.presentPlayer) this.presentPlayer.setModel(this.model, { index: this.presentPlayer.idx });
      if (this.presenterBC) this.presenterBC.postMessage({ t: 'deck', source: this.model.source });
      if (this.hasDeckTitle !== this.model.meta.title) { this.hasDeckTitle = this.model.meta.title; document.title = (this.model.meta.title ? this.model.meta.title + ' · ' : '') + 'TRAY Point'; }
    }
    fillThemes() {
      const list = S.THEMES.concat(Object.keys(this.model.themes));
      const cur = this.player.themeName || this.model.meta.theme;
      this.themeSel.textContent = '';
      list.forEach(t => this.themeSel.append(h('option', { value: t }, '테마 · ' + t)));
      this.themeSel.value = list.includes(cur) ? cur : this.model.meta.theme;
      applyThemeTo(this.rail, this.model, this.themeSel.value);
    }
    setTheme(name) {
      // 코드의 <deck theme="..."> 속성을 직접 바꿔서 저장 (AI 코드와 항상 일치)
      const deck = P.findDeck(this.model.parsed);
      if (!deck) return;
      this.player.themeOverride = '';
      const src = P.setAttr(this.model.source, deck, 'theme', name);
      this.code.value = src; this.updateGutter(); this.apply(src, {}); this.saveSoon();
    }
    renderRail(all, newHashes) {
      const m = this.model, rail = this.rail;
      const old = [...rail.children];
      const frag = [];
      m.slides.forEach((sm, i) => {
        if (!all && old[i] && this.hashes[i] === newHashes[i]) { frag.push(old[i]); old[i].querySelector('.n').textContent = i + 1; return; }
        const r = R.renderSlide(m, i, { base: '/files/', static: true });
        const box = h('div', { class: 'thumb-box' }, r.el);
        const t = h('div', { class: 'thumb' }, h('span', { class: 'n' }, i + 1), box, h('div', { class: 'cap' }, sm.title));
        t.addEventListener('click', () => { this.player.goto(i, this.player.max[i], { dir: i >= this.idx ? 1 : -1 }); this.revealInCode(i); });
        frag.push(t);
      });
      rail.replaceChildren(...frag);
      frag.forEach((t, i) => {
        const box = t.querySelector('.thumb-box'), sl = box.firstChild;
        if (sl.__scaled !== box.clientWidth) {
          const sc = box.clientWidth / this.player.cw; sl.style.transform = `scale(${sc})`; sl.__scaled = box.clientWidth;
          R.layoutDynamic(sl); R.runCounters(sl, true);
          sl.querySelectorAll('canvas.slide-fx').forEach(cv => FX.drawFrozen(cv));
        }
        t.querySelector('.cap').textContent = m.slides[i].title;
      });
    }
    markRail() { [...this.rail.children].forEach((t, i) => t.classList.toggle('cur', i === this.idx)); const c = this.rail.children[this.idx]; if (c) c.scrollIntoView({ block: 'nearest' }); }
    updatePos() { if (this.model) this.posLabel.textContent = `${this.idx + 1} / ${this.model.slides.length}  ·  ${this.model.slides[this.idx] ? this.model.slides[this.idx].layout : ''}`; }
    onSlideChange(st) {
      if (st.index !== this.idx) { this.idx = st.index; this.markRail(); this.revealInCode(st.index, true); }
      this.updatePos();
    }
    showDiagnostics() {
      const ds = this.model.diagnostics.filter(d => d.level !== 'info' || true);
      const err = ds.filter(d => d.level === 'error').length, warn = ds.filter(d => d.level === 'warn').length;
      this.diagBadge.className = err ? 'badge-err' : warn ? 'badge-warn' : 'badge-ok';
      this.diagBadge.textContent = err ? `오류 ${err}` : warn ? `경고 ${warn}` : ds.length ? `참고 ${ds.length}` : '문제 없음';
      this.diagBox.textContent = '';
      this.diagBox.style.display = ds.length ? '' : 'none';
      ds.slice(0, 60).forEach(d => {
        const row = h('div', { class: 'dg ' + d.level }, h('span', { class: 'ln' }, '줄 ' + d.line), h('span', { class: 'msg' }, d.message));
        row.addEventListener('click', () => this.gotoLine(d.line));
        this.diagBox.append(row);
      });
      this.markGutter(ds);
    }
    // ───── 코드창 ─────
    updateGutter() {
      const n = this.code.value.split('\n').length;
      if (n !== this._gl) { this.gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); this._gl = n; }
      this.gutter.scrollTop = this.code.scrollTop;
    }
    markGutter(ds) {
      // 오류 줄 번호 강조: 간단히 CSS 배경 그라데이션으로 표시
      const lh = parseFloat(getComputedStyle(this.code).lineHeight) || 20;
      const errs = [...new Set(ds.filter(d => d.level === 'error').map(d => d.line))].slice(0, 30);
      this.gutter.style.backgroundImage = errs.length ? errs.map(l => `linear-gradient(rgba(220,38,38,.16),rgba(220,38,38,.16))`).join(',') : '';
      this.gutter.style.backgroundSize = errs.map(() => `100% ${lh}px`).join(',');
      this.gutter.style.backgroundPosition = errs.map(l => `0 ${14 + (l - 1) * lh}px`).join(',');
      this.gutter.style.backgroundRepeat = 'no-repeat';
    }
    gotoLine(line) {
      const lines = this.code.value.split('\n'); let off = 0;
      for (let i = 0; i < line - 1 && i < lines.length; i++) off += lines[i].length + 1;
      this.code.focus(); this.code.setSelectionRange(off, off + (lines[line - 1] || '').length);
      const lh = parseFloat(getComputedStyle(this.code).lineHeight) || 20;
      this.code.scrollTop = Math.max(0, (line - 4) * lh);
    }
    revealInCode(i, soft) {
      const sm = this.model.slides[i]; if (!sm) return;
      if (soft && document.activeElement === this.code) return;
      const lh = parseFloat(getComputedStyle(this.code).lineHeight) || 20;
      this.code.scrollTop = Math.max(0, (sm.line - 3) * lh);
      this.gutter.scrollTop = this.code.scrollTop;
      if (!soft) { try { this.code.setSelectionRange(sm.start, sm.start); } catch (e) {} }
    }
    onCaret() {
      const off = this.code.selectionStart;
      const i = this.model.slides.findIndex(s => off >= s.start && off < s.end);
      if (i >= 0 && i !== this.idx) this.player.goto(i, this.player.max[i], { noAnim: true, instant: true });
    }
    // 화면에서 글자를 직접 고쳤을 때: 코드의 해당 부분만 교체
    commitEdit(c) {
      const src = this.model.source;
      if (src.slice(c.start, c.end) === undefined) return;
      const next = P.splice(src, c.start, c.end, P.escapeText(c.text));
      const st = this.code.scrollTop;
      this.code.value = next; this.code.scrollTop = st; this.updateGutter();
      this.apply(next, { index: this.idx }); this.saveSoon();
      this.toast('코드에 반영했습니다 ✓');
    }
    // ───── 덱 만들기/내보내기 ─────
    async newDeck() {
      if (this.mode !== 'server') { this.toast('서버 모드에서만 새 덱을 만들 수 있습니다'); return; }
      const name = window.TRAY_I18N ? await window.TRAY_I18N.prompt({ title: '새 덱 이름 (영문/숫자/한글, 확장자 제외)', value: 'my-talk' }) : prompt('새 덱 이름 (영문/숫자/한글, 확장자 제외)', 'my-talk');
      if (!name) return;
      try {
        const r = await post('/api/deck/new', { name, title: name });
        this.hideEmpty();
        this.decks = (await api('/api/decks')).decks; this.name = r.name; history.replaceState(null, '', '?deck=' + encodeURIComponent(this.name)); await this.load();
        this.toast('새 덱을 만들었습니다');
      } catch (e) { this.toast('실패: ' + e.message); }
    }
    download(name, text, type) { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: type || 'text/plain' })), download: name }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); }
    downloadCode() { this.download((this.name || 'deck') + '.tp.html', this.code.value, 'text/html'); }
    async exportHtml() {
      if (this.mode !== 'server') { this.toast('단일 HTML 내보내기는 서버(앱)에서 사용할 수 있습니다'); return; }
      try {
        await this.saveNow();
        const r = await fetch('/api/export?deck=' + encodeURIComponent(this.name) + '&format=html');
        if (!r.ok) throw new Error((await r.json()).error);
        const t = await r.text(); this.download(this.name + '.html', t, 'text/html');
        this.toast(`내보내기 완료 (${(t.length / 1024).toFixed(0)}KB) — 더블클릭하면 바로 발표됩니다`);
      } catch (e) { this.toast('내보내기 실패: ' + e.message); }
    }
    exportPdf() {
      if (this.mode === 'server') window.open('/?deck=' + encodeURIComponent(this.name) + '&print=1&auto=1', '_blank', 'width=1000,height=700');
      else { Print.build(this.model, { base: '/files/' }); window.print(); }
    }
    // ───── 발표 ─────
    present() {
      if (this.presentLayer) return;
      this.saveNow();
      const layer = h('div', { class: 'present-layer' });
      document.body.append(layer);
      const pl = new Player(layer, {
        mode: 'present', ui: true, keyboard: 'global', click: true, base: '/files/', channel: CH,
        onPresenter: () => this.openPresenter(), onExit: () => this.stopPresent(),
        onChange: st => { this.presentIdx = st.index; },
      });
      pl.setModel(this.model, { index: this.idx, step: 0, silent: false });
      this.presentLayer = layer; this.presentPlayer = pl; this.presentIdx = this.idx;
      this.bindHello();
      if (layer.requestFullscreen) layer.requestFullscreen().catch(() => {});
      // 전체화면이 풀렸다는 이유로 발표를 자동 종료하지 않습니다.
      //  발표자 뷰 창을 열면 브라우저가 전체화면을 잠시 놓치는데, 그때 발표가 꺼지면
      //  화면이 검게 남습니다. 발표 종료는 Esc 또는 툴바의 '발표 종료' 버튼으로만 합니다.
      this._fsl = () => { if (this.presentPlayer) this.presentPlayer.fit(); };
      document.addEventListener('fullscreenchange', this._fsl);
      pl._wake();
    }
    stopPresent() {
      if (!this.presentLayer) return;
      document.removeEventListener('fullscreenchange', this._fsl);
      const i = this.presentIdx; const pl = this.presentPlayer;
      this.presentPlayer = null; const layer = this.presentLayer; this.presentLayer = null;
      if (this.presenterBC) { try { this.presenterBC.postMessage({ t: 'bye' }); } catch (e) {} }
      pl.destroy(); layer.remove();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      this.player.goto(i, this.player.max[i] || 0, { noAnim: true, instant: true });
      this.player.stage.focus();
    }
    bindHello() {
      if (this.presenterBC || typeof BroadcastChannel === 'undefined') return;
      this.presenterBC = new BroadcastChannel(CH);
      this.presenterBC.onmessage = e => {
        if (e.data && e.data.t === 'hello') {
          const pl = this.presentPlayer || this.player;
          this.presenterBC.postMessage({ t: 'deck', source: this.model.source, index: pl.idx, step: pl.step, theme: pl.themeOverride || '', name: this.name });
        } else if (e.data && e.data.t === 'end') {
          this.stopPresent();
        }
      };
    }
    openPresenter() {
      this.bindHello();
      this._suppressFsStop = Date.now() + 10000;
      const w = window.open(location.origin + '/?view=presenter&deck=' + encodeURIComponent(this.name || ''), 'tray-presenter', 'width=1360,height=860');
      if (!w) this.toast('팝업이 차단되었습니다. 브라우저에서 팝업을 허용해 주세요.');
    }
    // ───── AI 연결 안내 ─────
    showAI() {
      const i = this.info;
      const cli = i ? i.cli : 'node bin/tray-point.js';
      const mcp = i ? JSON.stringify(i.mcp, null, 2) : '(서버 모드에서 표시됩니다)';
      const prompt = `이 폴더의 TRAY Point 덱을 코드로 만들어 줘.\n- 문법: \`${cli} schema\` 로 확인\n- 덱 목록: \`${cli} list\`\n- 슬라이드 추가: \`${cli} slide add <덱> --json '{"layout":"title","title":"제목"}'\`\n- 수정 후 반드시: \`${cli} validate <덱>\` 과 \`${cli} check <덱>\` 로 오류/넘침을 검사\n- 화면 확인: \`${cli} shot <덱> --slide 3\` (PNG를 보고 디자인 점검)\n작업 폴더: ${i ? i.root : ''}`;
      const copy = (t, label) => { const b = h('button', { class: 'btn sm', type: 'button' }, label); b.addEventListener('click', () => { navigator.clipboard && navigator.clipboard.writeText(t); b.textContent = '복사됨 ✓'; }); return b; };
      const dlg = h('div', { class: 'modal' }, h('div', { class: 'dialog' },
        h('h3', null, 'AI(Claude Code · Codex)와 연결하기'),
        h('p', null, 'AI는 아래 세 가지 중 편한 방법으로 이 앱을 조종합니다. 어떤 방법이든 AI가 파일을 고치면 화면이 즉시 바뀝니다.'),
        h('h4', null, '① 파일 직접 편집'), h('p', { class: 'sm' }, `작업 폴더의 *.tp.html 파일을 AI가 직접 고쳐도 됩니다. 폴더: ${i ? i.root : '(서버 모드)'}`),
        h('h4', null, '② CLI 명령어'), h('pre', null, prompt), copy(prompt, 'AI에게 줄 안내문 복사'),
        h('h4', null, '③ MCP 서버 (AI가 도구로 자동 인식)'), h('p', { class: 'sm' }, 'Claude Code: 아래 JSON을 .mcp.json 에 넣거나 `claude mcp add` 로 등록하세요.'), h('pre', null, mcp), copy(mcp, 'MCP 설정 복사'),
        (() => { const c = h('button', { class: 'btn primary', type: 'button' }, '닫기'); c.addEventListener('click', () => dlg.remove()); return c; })()));
      dlg.addEventListener('click', e => { if (e.target === dlg) dlg.remove(); });
      document.body.append(dlg);
    }
  }

  // ═══════════════════════════ 발표자 뷰 ═══════════════════════════
  async function bootPresenter(embed) {
    document.body.className = 'presenter-body';
    const root = $('#app'); root.className = 'presenter';
    const curHost = h('div', { class: 'pv-cur' }), nextHost = h('div', { class: 'pv-next' });
    const notes = h('div', { class: 'pv-notes' }), timer = h('div', { class: 'pv-time' }), clock = h('div', { class: 'pv-clock' }), info = h('div', { class: 'pv-info' }), bar = h('div', { class: 'pv-bar' }, h('i'));
    let fs = 30;
    const btn = (l, fn, t) => { const b = h('button', { class: 'btn', type: 'button', title: t || '' }, l); b.addEventListener('click', fn); return b; };
    const notesHead = h('div', { class: 'pv-nh' }, h('b', null, '발표자 노트'), h('span', { class: 'grow' }), btn('A−', () => { fs = Math.max(18, fs - 2); notes.style.fontSize = fs + 'px'; }), btn('A＋', () => { fs = Math.min(64, fs + 2); notes.style.fontSize = fs + 'px'; }));
    const syncBadge = h('span', { class: 'pv-sync' }, '● 본 창과 동기화');
    const endBtn = h('button', { class: 'btn danger', type: 'button', title: '발표를 끝내고 편집기로 돌아갑니다' }, '발표 종료');
    const exitPresenter = () => {
      try { bc && bc.postMessage({ t: 'end' }); } catch (e) {}
      if (window.opener && !window.opener.closed) { try { window.opener.focus(); } catch (e) {} window.close(); }
      else location.href = location.pathname + (q.get('deck') ? '?deck=' + encodeURIComponent(q.get('deck')) : '');
    };
    endBtn.addEventListener('click', exitPresenter);
    root.append(
      h('div', { class: 'pv-left' }, curHost, h('div', { class: 'pv-ctl' },
        btn('‹ 이전', () => cur.prev()), info, btn('다음 ›', () => cur.next()),
        btn('블랙', () => cur.setBlack('black'), 'B — 화면 검게'), btn('화이트', () => cur.setBlack('white'), 'W — 화면 하얗게'),
        btn('개요', () => cur.toggleOverview(), 'O — 슬라이드 개요'),
        h('span', { class: 'grow' }), syncBadge, h('span', { class: 'pv-keys' }, '← → 이동 · B/W 블랙·화이트 · Esc 종료'), endBtn)),
      h('div', { class: 'pv-right' }, h('div', { class: 'pv-lbl' }, '다음 슬라이드'), nextHost, h('div', { class: 'pv-timer' }, timer, clock, bar, btn('타이머 초기화', () => { t0 = Date.now(); })), notesHead, notes));
    notes.style.fontSize = fs + 'px';
    let t0 = Date.now(), duration = 0, model = null;
    const bc = new BroadcastChannel(CH);
    const cur = new Player(curHost, { mode: 'presenter', keyboard: 'global', click: false, base: '/files/', channel: CH, onChange: st => update(st), onRemote: () => { syncBadge.className = 'pv-sync'; update({ index: cur.idx, step: cur.step, max: cur.max[cur.idx] }); } });
    const nxt = new Player(nextHost, { mode: 'thumb', keyboard: false, showAll: true, base: '/files/' });
    // 본 창(발표 화면)이 사라지면 동기화가 끊긴 것으로 표시합니다.
    bc.onmessage = e => { if (e.data && e.data.t === 'bye') { syncBadge.className = 'pv-sync off'; syncBadge.textContent = '● 발표 화면 종료됨'; } };
    function update(st) {
      if (!model) return;
      const i = cur.idx, n = model.slides.length;
      const sm = model.slides[i];
      info.textContent = `${i + 1} / ${n}` + (st && st.max ? ` · 클릭 ${cur.step}/${cur.max[i]}` : '') + ` · ${sm ? sm.title : ''}`;
      notes.textContent = (sm && sm.notes) || '(이 슬라이드에는 노트가 없습니다. <notes>…</notes> 로 추가하세요)';
      notes.classList.toggle('empty', !(sm && sm.notes));
      if (i + 1 < n) { nxt.setModel(model, { index: i + 1, step: 9999, silent: true }); nextHost.classList.remove('end'); } else { nextHost.classList.add('end'); nxt.setModel(model, { index: i, step: 9999, silent: true }); }
    }
    cur._themeChanged = name => nxt.setTheme(name, true);
    const setDeck = d => {
      const m = TrayRender.buildModel(d.source); model = m; duration = m.meta.duration;
      cur.setModel(m, { index: d.index || 0, step: d.step || 0, silent: true });
      if (d.theme) cur.setTheme(d.theme, true);
      nxt.setModel(m, { index: 0, silent: true }); update({});
      document.title = (window.TRAY_I18N ? window.TRAY_I18N.t('발표자 뷰') + ' · ' : '발표자 뷰 · ') + (m.meta.title || 'TRAY Point');
    };
    const tick = () => {
      const s = Math.floor((Date.now() - t0) / 1000), mm = String(Math.floor(s / 60)).padStart(2, '0'), ss = String(s % 60).padStart(2, '0');
      timer.textContent = `${mm}:${ss}`;
      const d = new Date(); const ko = !window.TRAY_I18N || window.TRAY_I18N.lang === 'ko';
      clock.textContent = (ko ? '현재 ' : 'Now ') + (window.TRAY_I18N ? window.TRAY_I18N.time(d) : d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }));
      if (duration) { const left = duration * 60 - s; bar.firstChild.style.width = Math.min(100, s / (duration * 60) * 100) + '%'; bar.className = 'pv-bar' + (left < 0 ? ' over' : left < 120 ? ' warn' : ''); const mm2 = Math.floor(Math.abs(left) / 60), ss2 = Math.abs(left) % 60; clock.textContent += ko ? ` · 남은 시간 ${left < 0 ? '-' : ''}${mm2}분 ${ss2}초` : ` · ${left < 0 ? '-' : ''}${mm2}m ${ss2}s left`; }
    };
    setInterval(tick, 500); tick();
    // 덱 소스 얻기: 내장 → 서버 → 발표 창에 요청(hello)
    if (embed) setDeck({ source: embed.source });
    else {
      let ok = false;
      const name = q.get('deck');
      if (name) { try { const d = await api('/api/deck?name=' + encodeURIComponent(name)); setDeck({ source: d.source }); ok = true; } catch (e) {} }
      const bc2 = new BroadcastChannel(CH);
      bc2.onmessage = e => { const m = e.data; if (m && m.t === 'deck' && m.source) { setDeck(m); ok = true; } };
      [0, 150, 500].forEach(d => setTimeout(() => { try { bc2.postMessage({ t: 'hello' }); } catch (e) {} }, d));
      if (name) { // 서버에서 AI가 수정하면 발표자 뷰도 갱신
        const es = new EventSource('/events');
        es.onmessage = async ev => { try { const m = JSON.parse(ev.data); if (m.type === 'deck' && m.name === name) { const d = await api('/api/deck?name=' + encodeURIComponent(name)); setDeck({ source: d.source, index: cur.idx, step: cur.step }); } } catch (e) {} };
      }
    }
    document.addEventListener('keydown', e => { if (e.key === 'f' || e.key === 'F') { e.preventDefault(); } });
  }

  // ═══════════════════════════ 뷰어 (내보낸 단일 HTML) ═══════════════════════════
  function bootViewer(embed) {
    document.body.className = 'viewer-body';
    const root = $('#app'); root.className = 'viewer';
    const model = TrayRender.buildModel(embed.source);
    window.__trayModel = model; window.__trayOpts = { assets: embed.assets || null };
    document.title = model.meta.title || embed.name || 'TRAY Point';
    const pl = new Player(root, {
      mode: 'viewer', ui: true, keyboard: 'global', click: true, hash: true, channel: CH, assets: embed.assets || null,
      onPresenter: () => { const w = window.open(location.href.split('#')[0].split('?')[0] + '?view=presenter', 'tray-presenter', 'width=1360,height=860'); if (!w) pl._toast('팝업을 허용해 주세요'); },
    });
    const n = parseInt((location.hash || '').slice(1)) || 1;
    pl.setModel(model, { index: n - 1, step: 0, silent: true });
    pl._wake(); pl._toast('F 전체화면 · ? 도움말 · P 발표자 뷰');
    const bc = new BroadcastChannel(CH);
    bc.onmessage = e => { if (e.data && e.data.t === 'hello') bc.postMessage({ t: 'deck', source: embed.source, index: pl.idx, step: pl.step, theme: pl.themeOverride || '' }); };
    if (q.get('print')) { Print.build(model, { assets: embed.assets }); }
  }

  // ═══════════════════════════ 캡처 (스크린샷 · 레이아웃 검사) ═══════════════════════════
  async function bootCapture() {
    document.documentElement.style.cssText = 'margin:0;background:#fff';
    document.body.style.cssText = 'margin:0;overflow:hidden';
    const root = $('#app');
    root.style.cssText = 'width:1920px;height:1080px;position:relative;overflow:hidden';
    const d = await api('/api/deck?name=' + encodeURIComponent(q.get('deck')));
    const model = TrayRender.buildModel(d.source);
    const pl = new Player(root, { mode: 'capture', capture: true, scaleLock: 1, base: '/files/', keyboard: false });
    pl.setModel(model, { index: 0, step: 9999, silent: true });
    if (q.get('theme')) pl.setTheme(q.get('theme'), true);
    try { await document.fonts.ready; } catch (e) {}
    const report = [];
    const measure = i => {
      pl.goto(i, 9999, { noAnim: true, instant: true, silent: true });
      const slide = pl.slides[i].el, sm = model.slides[i], issues = [];
      const inner = slide.querySelector('.slide-inner');
      const lim = sm.layout === 'blank' ? 1080 : 1010;
      const desc = e => (e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : '') + ' "' + (e.textContent || '').trim().slice(0, 24) + '"');
      slide.querySelectorAll('.slide-inner *').forEach(e => {
        if (e.closest('.slide-chrome')) return;
        const r = e.getBoundingClientRect(); if (!r.width || !r.height) return;
        if (r.right > 1925 || r.left < -5 || r.bottom > 1085 || r.top < -5) { issues.push({ type: 'off-canvas', el: desc(e), box: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)] }); }
        else if (r.bottom > lim && !e.closest('.abs') && e.children.length === 0 && (e.textContent || '').trim()) issues.push({ type: 'too-low', el: desc(e), bottom: Math.round(r.bottom), hint: '푸터 영역(약 1010px 아래)에 닿습니다. 내용을 줄이거나 나누세요.' });
        if (e.scrollWidth > e.clientWidth + 3 && getComputedStyle(e).overflow !== 'visible' && !e.closest('.tp-code')) issues.push({ type: 'clipped-x', el: desc(e) });
      });
      if (inner && inner.scrollHeight > inner.clientHeight + 4) issues.push({ type: 'overflow-y', scrollHeight: inner.scrollHeight, hint: '슬라이드 내용이 아래로 넘칩니다.' });
      slide.querySelectorAll('img').forEach(im => { if (!im.complete || im.naturalWidth === 0) issues.push({ type: 'broken-image', src: im.getAttribute('src') }); });
      const uniq = []; const seen = new Set();
      issues.forEach(x => { const k = x.type + (x.el || ''); if (!seen.has(k)) { seen.add(k); uniq.push(x); } });
      return { slide: i + 1, title: sm.title, issues: uniq.slice(0, 8) };
    };
    for (let i = 0; i < model.slides.length; i++) report.push(measure(i));
    const want = Math.max(1, Math.min(model.slides.length, parseInt(q.get('slide')) || 1)) - 1;
    pl.goto(want, 9999, { noAnim: true, instant: true, silent: true });
    // 이미지 로딩 대기
    await Promise.all([...document.images].map(im => im.complete ? 1 : new Promise(r => { im.onload = im.onerror = r; })));
    document.querySelectorAll('.tp-progress,.tp-toast').forEach(x => x.remove());
    window.__trayReport = { deck: d.name, diagnostics: model.diagnostics, slides: report };
    const s = document.createElement('script'); s.type = 'application/json'; s.id = 'tray-report'; s.textContent = JSON.stringify(window.__trayReport).replace(/</g, '\\u003c');
    document.body.append(s); document.body.dataset.ready = '1';
  }

  // ═══════════════════════════ 인쇄 ═══════════════════════════
  async function bootPrint() {
    const root = $('#app'); root.style.display = 'none';
    const d = await api('/api/deck?name=' + encodeURIComponent(q.get('deck')));
    const model = TrayRender.buildModel(d.source);
    window.__trayModel = model; window.__trayOpts = { base: '/files/' };
    document.title = model.meta.title || d.name;
    Print.build(model, { base: '/files/' });
    try { await document.fonts.ready; } catch (e) {}
    await Promise.all([...document.images].map(im => im.complete ? 1 : new Promise(r => { im.onload = im.onerror = r; })));
    document.body.dataset.ready = '1';
    if (q.get('auto')) setTimeout(() => window.print(), 400);
  }

  // ═══════════════════════════ 시작 ═══════════════════════════
  function main() {
    const root = $('#app');
    // 코글(문서)·코셀(시트)·영상(TRAY Cut) 화면은 doc-app.js / sheet-app.js / cut-app.js 가 맡습니다
    if (q.get('doc') != null || q.get('view') === 'doc' || q.get('sheet') != null || q.get('cut') != null) return;
    if (window.__TRAY_EMBED__) {
      if (q.get('view') === 'presenter') return bootPresenter(window.__TRAY_EMBED__);
      return bootViewer(window.__TRAY_EMBED__);
    }
    if (q.get('view') === 'presenter') return bootPresenter();
    if (q.get('capture')) return bootCapture();
    if (q.get('print')) return bootPrint();
    // 아무 인자도 없으면 시작 화면(발표/문서 선택)을 doc-app.js 가 그립니다
    if (q.get('deck') == null) return;
    const ed = new Editor(root); window.__editor = ed; ed.start();
  }
  window.TrayApp = { main, Print, Editor };
  if (window.TRAY_I18N) window.TRAY_I18N.ready(main); else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main); else main();
})();
