/*
 * TRAY Office · 코글(TRAY Doc) 화면
 *   ?doc=<이름>        편집기 (왼쪽 코드 · 오른쪽 미리보기 · 직접 편집)
 *   ?doc=<이름>&print=1 인쇄/PDF 전용
 *   단일 HTML 내보내기(window.__KG_EMBED__) → 뷰어
 *   인자 없음 → 발표/문서 선택 화면
 */
(function () {
  'use strict';
  const P = TrayParser, S = TrayDocSchema, T = TrayDocToc, R = TrayDocRender, PG = TrayDocPaginate;
  const V = TrayViz;
  const { h } = V;
  const $ = (s, r) => (r || document).querySelector(s);
  const q = new URLSearchParams(location.search);
  const debounce = (fn, ms) => { let t; const f = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; f.flush = () => { clearTimeout(t); }; return f; };
  const isTrue = v => v != null && v !== 'false';

  async function api(path, opts) {
    const r = await fetch(path, opts);
    if (!r.ok) { let m = r.statusText; try { m = (await r.json()).error || m; } catch (e) {} throw new Error(m); }
    return r.json();
  }
  const post = (path, body, method) => api(path, { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // ═══════════════ 편집기 ═══════════════
  class DocEditor {
    constructor(root) {
      this.root = root;
      this.name = q.get('doc') || '';
      this.docs = [];
      this.source = '';
      this.model = null;
      this.result = null;
      this.mode = q.get('mode') || '';     // page | flow (비우면 문서 설정)
      this.zoom = 0.72;
      this.follow = true;
      this.dirty = false;
      this.lastHash = '';
      this.editBlock = null;
      this.stats = { render: 0, paginate: 0, passes: 0 };
    }

    async start() {
      this.buildUI();
      try { await this.loadList(); } catch (e) { this.toast('목록을 불러오지 못했습니다: ' + e.message); }
      if (!this.name) this.name = (this.docs[0] || {}).name || '';
      if (this.name) await this.load();
      else this.showEmpty();
      this.connect();
    }

    // 아직 문서가 하나도 없을 때: 템플릿을 골라 바로 시작합니다.
    showEmpty() {
      this.hideEmpty();
      const items = [
        { tpl: 'report', label: '보고서', sub: '제목·요약·본문·결론' },
        { tpl: 'official', label: '공문', sub: '기관 양식·수신·시행' },
        { tpl: 'paper', label: '논문', sub: '초록·각주·참고문헌' },
        { tpl: 'plan', label: '계획서', sub: '목표·일정·예산' },
        { tpl: 'resume', label: '이력서', sub: '경력·활동 정리' },
        { tpl: 'letter', label: '편지', sub: '짧은 안내문' },
      ];
      this.workspace.style.display = 'none';
      // 문서가 없으면 테마·확대 선택은 의미가 없어 감춥니다(툴바는 그대로 보입니다).
      this.themeSel.hidden = true; this.zoomSel.hidden = true; this.modeSel.hidden = true;
      this.emptyEl = window.TrayOfficeUI.emptyState({
        icon: '📄',
        title: '아직 문서가 없습니다',
        text: '템플릿을 고르면 바로 시작합니다. 만든 뒤에는 AI 대화로 “3장에 예산 표를 넣어 줘”처럼 요청할 수 있어요.',
        cards: items.map(it => ({ title: it.label, sub: it.sub, onClick: () => this.createFromTemplate(it.tpl, it.label) })),
        note: 'PDF · 한글(hwpx) · 워드(docx) · HTML · Markdown 로 내보낼 수 있습니다.',
      });
      this.root.append(this.emptyEl);
    }
    hideEmpty() {
      if (this.emptyEl) { this.emptyEl.remove(); this.emptyEl = null; }
      if (this.workspace) this.workspace.style.display = '';
      this.themeSel.hidden = false; this.zoomSel.hidden = false; this.modeSel.hidden = false;
    }

    async createFromTemplate(tpl, label) {
      const base = label || '문서';
      const name = window.TrayOfficeUI ? window.TrayOfficeUI.uniqueName(base, this.docs.map(d => d.name)) : base;
      try {
        const r = await post('/api/doc/new', { name, template: tpl, title: base });
        this.hideEmpty();
        this.name = r.name;
        await this.loadList();
        this.sel.value = this.name;
        history.replaceState(null, '', '?doc=' + encodeURIComponent(this.name));
        await this.load();
        this.toast('새 문서를 만들었습니다');
      } catch (e) {
        this.toast('문서를 만들지 못했습니다: ' + e.message);
      }
    }

    // ───── UI ─────
    buildUI() {
      const r = this.root;
      r.className = 'kg-editor';
      this.sel = h('select', { class: 'sel', title: '문서 선택' });
      this.status = h('span', { class: 'pill' }, '연결 중…');
      const btn = (label, fn, cls, title) => { const b = h('button', { class: 'btn ' + (cls || ''), type: 'button', title: title || '' }, label); b.addEventListener('click', fn); return b; };
      this.modeSel = h('select', { class: 'sel', title: '보기 방식' },
        h('option', { value: 'page' }, '쪽(A4) 보기'), h('option', { value: 'flow' }, '흐름(웹) 보기'));
      this.themeSel = h('select', { class: 'sel', title: '테마' });
      this.zoomSel = h('select', { class: 'sel', title: '확대' }, ...[0.5, 0.65, 0.72, 0.85, 1, 1.25, 1.5].map(z => h('option', { value: String(z) }, Math.round(z * 100) + '%')));
      this.zoomSel.value = String(this.zoom);
      this.followChk = h('input', { type: 'checkbox' }); this.followChk.checked = true;
      this.followChk.addEventListener('change', () => { this.follow = this.followChk.checked; });

      this.menu = h('div', { class: 'menu' });
      const exportBtn = btn('내보내기 ▾', e => { e.stopPropagation(); this.menu.classList.toggle('show'); }, '', '파일로 저장');
      this.menu.append(
        this.mi('PDF (A4 쪽 그대로)', () => this.exportDoc('pdf')),
        this.mi('단일 HTML (인터넷 없이 열림)', () => this.exportDoc('html')),
        this.mi('Word (.docx)', () => this.exportDoc('docx')),
        this.mi('한글 (.hwpx)', () => this.exportDoc('hwpx')),
        this.mi('Markdown (.md)', () => this.exportDoc('md')),
        this.mi('텍스트 (.txt)', () => this.exportDoc('txt')),
        this.mi('코드(.kg.html) 다운로드', () => this.download((this.name || 'document') + '.kg.html', this.code.value, 'text/html')));
      document.addEventListener('click', () => this.menu.classList.remove('show'));

      const top = h('header', { class: 'topbar' },
        h('div', { class: 'logo' }, h('i', { class: 'kg' }), h('span', null, '코글')),
        this.sel, btn('＋', () => this.newDoc(), 'icon', '새 문서'),
        this.modeSel, this.themeSel, this.zoomSel,
        h('span', { class: 'grow' }),
        h('label', { class: 'chk', title: 'AI가 파일을 고치면 화면이 따라갑니다' }, this.followChk, 'AI 따라가기'),
        this.status,
        h('span', { class: 'menu-wrap' }, exportBtn, this.menu),
        btn('↺ 되돌리기', () => this.undo(), '', '마지막 저장 이전으로'),
        btn('AI 연결', () => this.showAI(), '', 'CLI·MCP 연결 방법'),
        (window.TrayOfficeUI ? window.TrayOfficeUI.helpButton('doc') : h('span')),
        (window.TRAY_I18N ? window.TRAY_I18N.settingsButton() : h('span')),
        btn('⎙ 인쇄', () => this.print(), 'primary', '인쇄 / PDF'));

      this.code = h('textarea', { class: 'code', spellcheck: 'false', wrap: 'off', 'aria-label': '문서 코드' });
      this.gutter = h('pre', { class: 'gutter' });
      this.diagBox = h('div', { class: 'diag' });
      this.badge = h('span', { class: 'badge-ok' }, '문제 없음');
      const codepane = h('section', { class: 'codepane' },
        h('div', { class: 'tab-head' }, h('b', null, '코드'), h('span', { class: 'grow' }), this.badge),
        h('div', { class: 'code-wrap' }, this.gutter, this.code), this.diagBox);

      this.prevHost = h('div', { class: 'kg-preview' });
      this.posLabel = h('span', { class: 'poslbl' }, '');
      this.timing = h('span', { class: 'hint' }, '');
      const pbtn = (label, fn, t) => { const b = h('button', { class: 'btn sm', type: 'button', title: t || '' }, label); b.addEventListener('click', fn); return b; };
      const bar = h('div', { class: 'previewbar' },
        pbtn('‹ 이전 쪽', () => this.gotoPage(-1), '이전 쪽'), this.posLabel, pbtn('다음 쪽 ›', () => this.gotoPage(1), '다음 쪽'),
        h('span', { class: 'grow' }),
        h('span', { class: 'hint' }, '글자를 클릭하면 직접 고칠 수 있어요'),
        this.timing);
      const prevPane = h('section', { class: 'previewpane' }, this.prevHost, bar);
      this.workspace = h('main', { class: 'workspace' }, codepane, prevPane);
      r.append(top, this.workspace, this.toastEl = h('div', { class: 'toast' }));
      document.title = '코글 · TRAY Doc';

      this.sel.addEventListener('change', () => { this.name = this.sel.value; history.replaceState(null, '', '?doc=' + encodeURIComponent(this.name)); this.load(); });
      this.modeSel.addEventListener('change', () => { this.mode = this.modeSel.value; this.renderPreview({ keepScroll: true }); });
      this.themeSel.addEventListener('change', () => this.setTheme(this.themeSel.value));
      this.zoomSel.addEventListener('change', () => { this.zoom = parseFloat(this.zoomSel.value) || 0.72; this.applyZoom(); });
      this.code.addEventListener('input', () => { this.dirty = true; this.onCodeInput(); });
      this.code.addEventListener('scroll', () => { this.gutter.scrollTop = this.code.scrollTop; });
      this.code.addEventListener('keydown', e => { if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); } });
      document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); this.saveNow(); }
      });
      this.modeSel.value = this.mode || 'page';
    }
    mi(label, fn) { const b = h('button', { class: 'mi', type: 'button' }, label); b.addEventListener('click', fn); return b; }
    toast(msg) { this.toastEl.textContent = msg; this.toastEl.classList.add('show'); clearTimeout(this._tt); this._tt = setTimeout(() => this.toastEl.classList.remove('show'), 2600); }
    setStatus(ok, text) { this.status.className = 'pill ' + (ok === true ? 'ok' : ok === false ? 'bad' : ''); this.status.textContent = text; }

    // ───── 목록/로드 ─────
    async loadList() {
      const r = await api('/api/doc/list');
      this.docs = r.docs || [];
      this.sel.textContent = '';
      if (!this.docs.length) this.sel.append(h('option', { value: '' }, '(문서 없음)'));
      this.docs.forEach(d => this.sel.append(h('option', { value: d.name, 'data-i18n-skip': '' }, d.title && d.title !== d.name ? `${d.title} · ${d.name}` : d.name)));
      if (this.name) this.sel.value = this.name;
    }
    async load() {
      if (!this.name) return;
      const d = await api('/api/doc/read?name=' + encodeURIComponent(this.name));
      this.source = d.source; this.lastHash = d.hash;
      this.code.value = d.source; this.updateGutter();
      this.setStatus(true, '● 실시간 연결');
      await this.renderPreview({ fresh: true });
    }
    connect() {
      const es = new EventSource('/events');
      es.onopen = () => this.setStatus(true, '● 실시간 연결');
      es.onerror = () => this.setStatus(false, '연결 끊김 — 다시 연결 중…');
      es.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } this.onEvent(m); };
      this.es = es;
    }
    async onEvent(m) {
      if (m.type === 'docs') { const cur = this.name; try { await this.loadList(); } catch (e) {} if (cur) this.sel.value = cur; if (!this.name && this.docs.length) { this.hideEmpty(); this.name = this.docs[0].name; this.sel.value = this.name; await this.load(); } return; }
      if (m.type !== 'doc' || m.name !== this.name) return;
      if (m.hash === this.lastHash) return;
      if (document.activeElement === this.code && this.dirty) { this.toast('⚠ 파일이 외부에서 바뀌었지만 입력 중이라 반영하지 않았습니다'); return; }
      const d = await api('/api/doc/read?name=' + encodeURIComponent(this.name));
      if (d.hash === this.lastHash) return;
      this.lastHash = d.hash;
      this.source = d.source;
      const st = this.code.scrollTop;
      this.code.value = d.source; this.code.scrollTop = st; this.updateGutter();
      if (this.follow) { await this.renderPreview({ keepScroll: true }); this.toast('✨ AI가 문서를 수정했습니다'); }
      this.dirty = false;
    }
    onCodeInput() {
      this.updateGutter();
      this.renderSoon();
      this.saveSoon();
    }
    renderSoon() { clearTimeout(this._rt); this._rt = setTimeout(() => { this.source = this.code.value; this.renderPreview({ keepScroll: true }); }, 250); }
    saveSoon() { clearTimeout(this._st); this._st = setTimeout(() => this.saveNow(), 900); }
    async saveNow() {
      clearTimeout(this._st);
      if (!this.name) return;
      const src = this.code.value;
      this.lastHash = P.hash(src);
      try {
        await post('/api/doc/write', { name: this.name, source: src, force: true }, 'PUT');
        this.dirty = false;
        this.setStatus(true, '● 저장됨');
        setTimeout(() => this.setStatus(true, '● 실시간 연결'), 1200);
      } catch (e) { this.setStatus(false, '저장 실패: ' + e.message); }
    }

    // ───── 미리보기 ─────
    async renderPreview(opts) {
      opts = opts || {};
      let src = this.source;
      const t0 = performance.now();
      let files = {};
      try {
        const a = await api('/api/doc/assets?name=' + encodeURIComponent(this.name));
        files = a.includes || {};
      } catch (e) {}
      const base = '/files/';
      const readFile = rel => files[rel] ? { path: rel, source: files[rel] } : null;
      if (window.TraySheetEmbed) { try { src = await window.TraySheetEmbed.prefetchAndExpand(src, Object.values(files || {})); } catch (e) {} }
      let model;
      try {
        model = R.buildDocModel(src, { base, readFile, checkFile: null });
      } catch (e) {
        this.toast('문서를 읽지 못했습니다: ' + e.message);
        return;
      }
      this.model = model;
      this.showDiagnostics(model.diagnostics);
      this.fillThemes(model);
      const scroll = this.prevHost.querySelector('.kg-pages');
      const keepY = scroll ? scroll.parentElement.scrollTop : 0;
      const mode = this.mode || model.settings.mode;
      const t1 = performance.now();
      try {
        if (mode === 'flow') {
          const host = h('div', { class: 'kg-flow kg-doc' });
          R.applyTheme(host, model, model.settings.theme);
          const ctx = R.makeCtx(model, { base, assets: null });
          const blocks = R.collectBlocks(model);
          for (const b of blocks) {
            if (b.kind === 'cover') { host.append(R.renderCover(model, ctx)); continue; }
            if (b.kind === 'pagebreak') continue;
            try { host.append(R.renderBlock(b, ctx)); } catch (e) {}
          }
          this.prevHost.replaceChildren(h('div', { class: 'kg-flow-wrap' }, host));
          R.layoutDynamic(host);
          this.result = null;
          this.posLabel.textContent = `흐름 보기 · 블록 ${blocks.length}`;
        } else {
          await (document.fonts ? document.fonts.ready : Promise.resolve());
          const result = await PG.paginate(model, { base, themes: model.themes });
          this.result = result;
          PG.mount(result, this.prevHost, { themes: model.themes });
          this.applyZoom();
          this.attachEditing();
          this.posLabel.textContent = `${result.total}쪽${result.warnings.length ? ` · 경고 ${result.warnings.length}` : ''}`;
          if (keepY) this.prevHost.scrollTop = keepY;
        }
      } catch (e) {
        this.prevHost.replaceChildren(h('div', { class: 'kg-warnbox' }, '미리보기를 그리지 못했습니다: ' + e.message));
      }
      const t2 = performance.now();
      this.stats = { build: t1 - t0, paginate: t2 - t1, total: t2 - t0 };
      this.timing.textContent = `그리기 ${Math.round(this.stats.total)}ms · ${this.result ? this.result.total + '쪽' : '흐름'}`;
      window.__kgStats = this.stats;
      window.__kgResult = this.result;
      if (this.result && this.result.warnings.length) this.showWarnings(this.result.warnings);
    }
    applyZoom() {
      const wrap = this.prevHost.querySelector('.kg-pages');
      if (!wrap) return;
      // CSS zoom 은 레이아웃까지 같이 줄여서 스크롤·정렬이 어긋나지 않습니다
      wrap.style.zoom = String(this.zoom);
      wrap.style.transform = '';
      wrap.style.marginBottom = '';
      wrap.style.width = '';
    }
    gotoPage(dir) {
      const pages = this.prevHost.querySelectorAll('.kg-page');
      if (!pages.length) return;
      const top = this.prevHost.scrollTop;
      let idx = 0;
      pages.forEach((p, i) => { if (p.offsetTop - 20 <= top) idx = i; });
      const next = Math.max(0, Math.min(pages.length - 1, idx + dir));
      this.prevHost.scrollTo({ top: pages[next].offsetTop - 8, behavior: 'smooth' });
    }
    fillThemes(model) {
      const list = S.THEMES.concat(Object.keys(model.themes || {}));
      const cur = model.settings.theme;
      this.themeSel.textContent = '';
      list.forEach(t => this.themeSel.append(h('option', { value: t }, '테마 · ' + t)));
      this.themeSel.value = list.includes(cur) ? cur : list[0];
    }
    setTheme(name) {
      const doc = P.findDoc(P.parse(this.code.value));
      if (!doc) return;
      const src = P.setAttr(this.code.value, doc, 'theme', name);
      this.code.value = src; this.source = src; this.updateGutter();
      this.renderPreview({ keepScroll: true }); this.saveSoon();
    }

    // ───── 진단 ─────
    showDiagnostics(ds) {
      const err = ds.filter(d => d.level === 'error').length, warn = ds.filter(d => d.level === 'warn').length;
      this.badge.className = err ? 'badge-err' : warn ? 'badge-warn' : 'badge-ok';
      this.badge.textContent = err ? `오류 ${err}` : warn ? `경고 ${warn}` : '문제 없음';
      this.diagBox.textContent = '';
      this.diagBox.style.display = ds.length ? '' : 'none';
      ds.slice(0, 80).forEach(d => {
        const row = h('div', { class: 'dg ' + d.level }, h('span', { class: 'ln' }, '줄 ' + d.line), h('span', { class: 'msg' }, d.message));
        row.addEventListener('click', () => this.gotoLine(d.line));
        this.diagBox.append(row);
      });
    }
    showWarnings(ws) {
      if (this._warnShown === ws.length) return;
      this._warnShown = ws.length;
      this.toast(ws[0].message);
    }
    gotoLine(line) {
      const lines = this.code.value.split('\n'); let off = 0;
      for (let i = 0; i < line - 1 && i < lines.length; i++) off += lines[i].length + 1;
      this.code.focus(); this.code.setSelectionRange(off, off + (lines[line - 1] || '').length);
      const lh = parseFloat(getComputedStyle(this.code).lineHeight) || 20;
      this.code.scrollTop = Math.max(0, (line - 4) * lh);
    }
    updateGutter() {
      const n = this.code.value.split('\n').length;
      if (n !== this._gl) { this.gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); this._gl = n; }
      this.gutter.scrollTop = this.code.scrollTop;
    }

    // ───── 직접 편집 ─────
    attachEditing() {
      const EDIT = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'td', 'th', 'figcaption', 'div', 'caption']);
      const pages = this.prevHost.querySelectorAll('.kg-page');
      pages.forEach(pg => {
        pg.querySelectorAll('.kg-block').forEach(el => {
          const bi = +el.dataset.bi;
          const block = this.result.blocks[bi];
          if (!block || !block.node || block.kind === 'toc-entry' || block.kind === 'cover') return;
          if (block.node.generated) return;
          if (!EDIT.has(el.tagName.toLowerCase())) return;
          if (el.querySelector('.kg-block')) return;      // 묶음 상자(목록 등)는 개별 li 로
          if (!hasTextNodes(el)) return;
          el.setAttribute('contenteditable', 'plaintext-only');
          el.dataset.kge = String(bi);
          el.addEventListener('focus', () => { this.editBlock = bi; el.dataset.editing = '1'; });
          el.addEventListener('blur', () => { delete el.dataset.editing; this.commitBlockEdit(el, bi); });
          el.addEventListener('keydown', e => {
            if (e.key === 'Escape') { e.preventDefault(); el.blur(); }
            if (e.key === 'Enter' && !e.shiftKey && el.tagName !== 'LI') { e.preventDefault(); el.blur(); }
          });
          el.addEventListener('paste', e => { e.preventDefault(); const t = (e.clipboardData || window.clipboardData).getData('text'); document.execCommand('insertText', false, t); });
        });
      });
    }
    async commitBlockEdit(el, bi) {
      const block = (this.result.blocks[bi] || {});
      const srcNodes = sourceTextNodes(block.node);
      const domNodes = domTextNodes(el);
      if (!srcNodes.length) return;
      if (srcNodes.length !== domNodes.length) {
        // 서식이 섞인 문단을 통째로 고친 경우: 문단 전체 글자를 새 텍스트로 바꿉니다
        const first = srcNodes[0], last = srcNodes[srcNodes.length - 1];
        const text = domNodes.map(n => n.textContent).join('');
        const next = this.code.value.slice(0, first.start) + P.escapeText(text) + this.code.value.slice(last.end);
        this.code.value = next; this.source = next; this.updateGutter();
        const y2 = this.prevHost.scrollTop;
        await this.renderPreview({ keepScroll: true });
        this.prevHost.scrollTop = y2;
        this.toast('문단 글자를 반영했습니다 ✓ (안쪽 서식 태그는 정리됨)');
        this.saveSoon();
        return;
      }
      let src = this.code.value;
      let changed = 0;
      const edits = [];
      srcNodes.forEach((sn, i) => {
        const newText = domNodes[i].textContent;
        if (newText === sn.text) return;
        edits.push({ start: sn.start, end: sn.end, text: newText });
      });
      if (!edits.length) return;
      edits.sort((a, b) => b.start - a.start).forEach(e => {
        src = src.slice(0, e.start) + P.escapeText(e.text) + src.slice(e.end);
        changed++;
      });
      this.code.value = src; this.source = src; this.updateGutter();
      const y = this.prevHost.scrollTop;
      await this.renderPreview({ keepScroll: true });
      this.prevHost.scrollTop = y;
      this.toast(`코드에 반영했습니다 ✓ (${changed}곳)`);
      this.saveSoon();
    }

    // ───── 문서 만들기/내보내기 ─────
    async newDoc() {
      const I = window.TRAY_I18N;
      const name = I ? await I.prompt({ title: '새 문서 이름 (확장자 제외)', value: '새 문서' }) : prompt('새 문서 이름 (확장자 제외)', '새 문서');
      if (!name) return;
      const tpl = I ? await I.prompt({ title: '템플릿: report | official | paper | resume | plan | letter', value: 'report' }) : prompt('템플릿: report | official | paper | resume | plan | letter', 'report');
      if (!tpl) return;
      try {
        const r = await post('/api/doc/new', { name, template: tpl, title: name });
        this.hideEmpty();
        this.name = r.name; await this.loadList(); this.sel.value = this.name;
        history.replaceState(null, '', '?doc=' + encodeURIComponent(this.name));
        await this.load();
        this.toast(`새 문서: ${this.name} (${tpl})`);
      } catch (e) { this.toast('실패: ' + e.message); }
    }
    download(name, text, type) { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: type || 'text/plain' })), download: name }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); }
    async exportDoc(format) {
      if (!this.name) return;
      await this.saveNow();
      this.toast(format.toUpperCase() + ' 만드는 중…');
      try {
        const r = await api(`/api/doc/export?name=${encodeURIComponent(this.name)}&format=${format}`);
        if (r.url) {
          // 서버가 파일을 만들어 두었으면 다운로드 링크로 받습니다
          const a = h('a', { href: r.url, download: r.file || '' }); document.body.append(a); a.click(); a.remove();
          this.toast(`${format.toUpperCase()} 준비 완료${r.warnings && r.warnings.length ? ` · 경고 ${r.warnings.length}` : ''}`);
        } else if (r.text != null) {
          this.download(r.file || (this.name + '.' + format), r.text, r.mime || 'text/plain');
          this.toast(`${format.toUpperCase()} 완료${r.warnings && r.warnings.length ? ` · 경고 ${r.warnings.length}` : ''}`);
        } else if (r.download) {
          const a = h('a', { href: r.download }); document.body.append(a); a.click(); a.remove();
        }
      } catch (e) { this.toast('내보내기 실패: ' + e.message); }
    }
    print() {
      if (!this.name) return;
      window.open('/?doc=' + encodeURIComponent(this.name) + '&print=1', '_blank');
    }
    async undo() {
      if (!this.name) return;
      try { await post('/api/doc/undo', { name: this.name }); await this.load(); this.toast('이전 버전으로 되돌렸습니다'); }
      catch (e) { this.toast('되돌리기 실패: ' + e.message); }
    }
    showAI() {
      const cli = (this.info && this.info.cli) || 'node bin/tray-point.js';
      const prompt = `이 폴더의 코글 문서를 코드로 만들어 줘.
- 문법: \`${cli} doc schema\`
- 문서 목록: \`${cli} doc list\`
- 새 문서: \`${cli} doc new <이름> --template report --title "제목"\`
- 블록 추가: \`${cli} doc block add <이름> --at 1 --source '<p>내용</p>'\`
- 검사: \`${cli} doc validate <이름>\` → \`${cli} doc check <이름>\` → \`${cli} doc shot <이름> --page 1\`
작업 폴더: ${this.name ? this.name : ''}`;
      const copy = (t) => { const b = h('button', { class: 'btn sm', type: 'button' }, '복사'); b.addEventListener('click', () => { navigator.clipboard && navigator.clipboard.writeText(t); b.textContent = '복사됨 ✓'; }); return b; };
      const mcp = JSON.stringify({ mcpServers: { 'tray-point': { command: 'node', args: ['bin/tray-point.js', 'mcp'] } } }, null, 2);
      const dlg = h('div', { class: 'modal' }, h('div', { class: 'dialog' },
        h('h3', null, 'AI와 연결하기'),
        h('p', null, 'AI는 파일을 직접 고치거나, CLI·MCP로 문서를 만들고 검사합니다. 파일이 바뀌면 이 화면이 즉시 따라갑니다.'),
        h('h4', null, 'CLI 안내문'), h('pre', null, prompt), copy(prompt),
        h('h4', null, 'MCP 설정'), h('pre', null, mcp), copy(mcp),
        (() => { const c = h('button', { class: 'btn primary', type: 'button' }, '닫기'); c.addEventListener('click', () => dlg.remove()); return c; })()));
      dlg.addEventListener('click', e => { if (e.target === dlg) dlg.remove(); });
      document.body.append(dlg);
    }
  }

  // 텍스트 노드 도우미
  function hasTextNodes(el) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { if (w.currentNode.textContent.trim()) return true; }
    return false;
  }
  function domTextNodes(el) {
    const out = [];
    (function walk(n) {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) { const p = c.parentElement; if (!p || !p.closest('[data-gen="1"]')) out.push(c); }
        else if (c.nodeType === 1) { if (c.getAttribute && c.getAttribute('data-gen') === '1') continue; walk(c); }
      }
    })(el);
    return out;
  }
  const GEN_INLINE = new Set(['fn', 'cite', 'xref', 'v', 'field', 'sheet', 'include']);
  function sourceTextNodes(node) {
    const out = [];
    (function walk(n, gen) {
      if (!n) return;
      if (n.type === 'text') { if (!gen) out.push(n); return; }
      if (n.type !== 'el') return;
      const g = gen || GEN_INLINE.has(n.tag);
      (n.children || []).forEach(c => walk(c, g));
    })(node, false);
    return out;
  }

  // ═══════════════ 인쇄/PDF ═══════════════
  async function bootPrint() {
    document.body.className = 'kg-print-body';
    document.documentElement.style.width = 'auto';
    document.body.style.width = 'auto';
    document.body.style.margin = '0';
    const name = q.get('doc');
    const d = await api('/api/doc/read?name=' + encodeURIComponent(name));
    const a = await api('/api/doc/assets?name=' + encodeURIComponent(name)).catch(() => ({ includes: {} }));
    let src = d.source;
    if (window.TraySheetEmbed) { try { src = await window.TraySheetEmbed.prefetchAndExpand(src, Object.values(a.includes || {})); } catch (e) {} }
    const model = R.buildDocModel(src, { base: '/files/', readFile: rel => a.includes[rel] ? { path: rel, source: a.includes[rel] } : null });
    await (document.fonts ? document.fonts.ready : Promise.resolve());
    const result = await PG.paginate(model, { base: '/files/', themes: model.themes });
    const host = h('div');
    PG.mount(result, host, { themes: model.themes });
    document.body.append(host.firstChild);
    // 한 쪽만 캡처(스크린샷용)
    const only = parseInt(q.get('only')) || 0;
    if (only) {
      document.body.classList.add('kg-shot-body');
      [...document.querySelectorAll('.kg-page')].forEach((pg, i) => { if (i !== only - 1) pg.remove(); });
    }
    const st = document.createElement('style');
    const paper = PG.paperCss(model.settings);
    st.textContent = `@page { size: ${paper.w}mm ${paper.h}mm; margin: 0; }`;
    document.head.append(st);
    document.body.dataset.ready = '1';
    window.__kgPrint = { pages: result.total, paper };
    window.__kgResult = result;
    // 쪽 넘침·고아 제목·깨진 그림 점검
    const issues = [];
    result.warnings.forEach(w => issues.push({ type: w.type || 'layout', message: w.message }));
    const pages = [...document.body.querySelectorAll('.kg-page')];
    pages.forEach((pg, i) => {
      const body = pg.querySelector('.kg-page-body');
      if (body && body.scrollHeight > body.clientHeight + 2) issues.push({ type: 'overflow', page: i + 1, message: `쪽 ${i + 1}: 내용이 본문 높이를 ${body.scrollHeight - body.clientHeight}px 넘칩니다.` });
      const kids = [...(body ? body.children : [])];
      const last = kids[kids.length - 1];
      if (last && last.classList.contains('kg-h')) issues.push({ type: 'orphan-heading', page: i + 1, message: `쪽 ${i + 1}: 제목("${(last.textContent || '').trim().slice(0, 24)}")이 쪽 맨 아래에 홀로 남았습니다.` });
      pg.querySelectorAll('img').forEach(im => { if (!im.complete || !im.naturalWidth) issues.push({ type: 'broken-image', page: i + 1, message: `쪽 ${i + 1}: 그림을 불러오지 못했습니다 (${im.getAttribute('src')})` }); });
    });
    const modelWarn = model.diagnostics.filter(d => d.level !== 'info').map(d => ({ type: d.level, line: d.line, message: `줄 ${d.line}: ${d.message}` }));
    const report = { name, pages: result.total, sheetCount: pages.length, paper, warnings: issues.map(x => x.message), issues, diagnostics: modelWarn, check: !!q.get('check') };
    // 차트·다이어그램을 PNG 로 (docx/hwpx 이미지 삽입용 요청이면)
    if (q.get('capture-blocks')) {
      const imgs = [];
      for (const el of document.querySelectorAll('.kg-page .kg-chart, .kg-page .kg-diagram')) {
        const svg = el.querySelector('svg');
        if (!svg) continue;
        try { imgs.push({ bi: +el.dataset.bi, kind: el.dataset.kind, data: await svgToPng(svg) }); } catch (e) { }
      }
      const si = document.createElement('script');
      si.type = 'application/json'; si.id = 'kg-images';
      si.textContent = JSON.stringify(imgs).replace(/</g, '\\u003c');
      document.body.append(si);
    }
    const sc = document.createElement('script');
    sc.type = 'application/json'; sc.id = 'kg-report';
    sc.textContent = JSON.stringify(report).replace(/</g, '\\u003c');
    document.body.append(sc);
    window.__kgReport = report;
    if (q.get('auto')) setTimeout(() => window.print(), 300);
  }

  // SVG(차트·다이어그램)를 PNG data URL 로 — docx/hwpx 에 그림으로 넣기 위해
  async function svgToPng(svg, scale) {
    scale = scale || 2;
    const vb = svg.viewBox && svg.viewBox.baseVal;
    const r = svg.getBoundingClientRect();
    const w = Math.max(20, Math.round((vb && vb.width) || r.width));
    const h = Math.max(20, Math.round((vb && vb.height) || r.height));
    const clone = svg.cloneNode(true);
    const srcAll = [svg, ...svg.querySelectorAll('*')];
    const dstAll = [clone, ...clone.querySelectorAll('*')];
    const PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'opacity', 'fill-opacity', 'stop-color', 'stop-opacity', 'font-size', 'font-family', 'font-weight', 'letter-spacing', 'text-anchor', 'display', 'visibility'];
    for (let i = 0; i < srcAll.length; i++) {
      const d = dstAll[i]; if (!d || !d.style) continue;
      const cs = getComputedStyle(srcAll[i]);
      PROPS.forEach(pp => { const v = cs.getPropertyValue(pp); if (v && v !== 'none' || pp === 'fill' || pp === 'stroke') d.style.setProperty(pp, v); });
      if (cs.display === 'none') d.setAttribute('display', 'none');
    }
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));
    const xml = new XMLSerializer().serializeToString(clone);
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const cv = document.createElement('canvas');
    cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
    const cx = cv.getContext('2d');
    cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, cv.width, cv.height);
    cx.drawImage(img, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/png');
  }

  // ═══════════════ 뷰어 (단일 HTML) ═══════════════
  async function bootViewer(embed) {
    document.body.className = 'kg-view-body';
    document.documentElement.style.width = 'auto';
    document.body.style.width = 'auto';
    const model = R.buildDocModel(embed.source, {
      base: '', assets: embed.assets || null,
      readFile: rel => embed.includes && embed.includes[rel] ? { path: rel, source: embed.includes[rel] } : null,
    });
    R.applyTheme(document.body, model, model.settings.theme);
    await (document.fonts ? document.fonts.ready : Promise.resolve());
    const result = await PG.paginate(model, { base: '', assets: embed.assets || null, themes: model.themes });
    PG.mount(result, document.body, { themes: model.themes });
    document.title = model.settings.title || embed.name || '코글';
    document.body.dataset.ready = '1';
    window.__kgView = { pages: result.total, name: embed.name };
  }

  // ═══════════════ 시작 화면 ═══════════════
  async function bootHome() {
    const root = $('#app');
    root.className = 'home';
    let docs = [], decks = [], sheets = [], videos = [];
    try { docs = (await api('/api/doc/list')).docs || []; } catch (e) {}
    try { decks = (await api('/api/decks')).decks || []; } catch (e) {}
    try { sheets = (await api('/api/sheet/list')).sheets || []; } catch (e) {}
    try { videos = (await api('/api/cut/list')).videos || []; } catch (e) {}
    // 카드는 항상 해당 화면으로 이동합니다(목록이 비어 있어도 새로 만들 수 있는 화면으로).
    const hrefOf = (base, list) => (list && list.length) ? base + encodeURIComponent(list[0].name) : base;
    const card = (title, sub, items, href, icon, icoCls) => h('a', { class: 'home-card', href },
      h('div', { class: 'home-ico' + (icoCls ? ' ' + icoCls : '') }, icon),
      h('h2', null, title), h('p', null, sub),
      h('ul', null, ...(items.length ? items.slice(0, 6).map(i => h('li', { 'data-i18n-skip': '' }, i.title && i.title !== i.name ? `${i.title} · ${i.name}` : i.name)) : [h('li', { class: 'empty' }, '아직 없습니다 — 눌러서 새로 만드세요')])),
      h('span', { class: 'home-new' }, '＋ 새로 만들기'));
    const c1 = card('발표 (.tp)', '코드포인트 — 슬라이드로 발표합니다', decks, hrefOf('/?deck=', decks), '▶');
    const c2 = card('문서 (.kg)', '코글 — A4 문서를 쓰고 PDF·한글·워드로 내보냅니다', docs, hrefOf('/?doc=', docs), '📄');
    const c3 = card('시트 (.cs)', '코셀 — 표를 계산하고 엑셀·CSV로 주고받습니다', sheets, hrefOf('/?sheet=', sheets), '▦');
    const c4 = card('영상 (.cut)', 'TRAY Cut — AI가 코드로 편집하는 영상, ffmpeg로 렌더합니다', videos, hrefOf('/?cut=', videos), '🎬', 'cut');
    c4.setAttribute('data-kind', 'cut');
    root.append(
      (window.TRAY_I18N ? h('div', { class: 'home-settings' }, window.TRAY_I18N.settingsButton()) : h('span')),
      h('div', { class: 'home-hero' }, h('h1', null, 'TRAY Office'), h('p', null, 'AI가 코드로 쓰고, 사람은 결과를 봅니다. 발표·문서·시트·영상을 한 앱에서.')),
      h('div', { class: 'home-grid home-grid-4' }, c1, c2, c3, c4),
      h('div', { class: 'home-actions' },
        h('button', { class: 'home-cta', type: 'button', onclick: () => { if (window.TrayAIGuide) window.TrayAIGuide.open(); } }, 'AI 연결 가이드'),
        h('button', { class: 'home-cta ghost', type: 'button', onclick: () => { if (window.TrayTutorial) window.TrayTutorial.start('home'); } }, '사용법 둘러보기')),
      h('p', { class: 'home-foot' }, '시작: ', h('code', null, 'tray-point serve --open'), ' · AI: ', h('code', null, 'tray-point mcp'), ' · 영상: ', h('code', null, 'ffmpeg')));
    document.title = 'TRAY Office';
    document.body.dataset.ready = '1';
  }

  function main() {
    if (window.__KG_EMBED__) return bootViewer(window.__KG_EMBED__);
    const wantDoc = q.get('doc') != null || q.get('view') === 'doc';
    // 코드포인트(발표) 화면·내보낸 덱은 건드리지 않습니다
    if (window.__TRAY_EMBED__ || q.get('deck') != null || q.get('view') === 'presenter' || q.get('capture') || (q.get('print') && !wantDoc)) return;
    if (q.get('print') && wantDoc) return bootPrint();
    if (q.get('sheet') != null) return; // 코셀(sheet-app.js)이 처리
    if (q.get('cut') != null) return; // 영상(cut-app.js)이 처리
    if (wantDoc) { const ed = new DocEditor($('#app')); window.__kgEditor = ed; return ed.start(); }
    return bootHome();
  }
  window.TrayDocApp = { main, DocEditor };
  if (window.TRAY_I18N) window.TRAY_I18N.ready(main); else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main); else main();
})();
