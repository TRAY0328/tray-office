/*
 * 코셀 · 편집기 화면 (왼쪽 코드 | 오른쪽 그리드, 수식 입력줄, 시트 탭, 상태줄)
 *   ?sheet=이름            편집기
 *   ?sheet=이름&print=1    인쇄/PDF 전용 (range 로 범위 지정)
 */
(function (root) {
  'use strict';
  const q = new URLSearchParams(location.search);
  const M = root.TraySheetModel, S = root.TraySheetSchema, R = root.TrayRefs, V = root.TrayValues, D = root.TrayDepGraph;
  const F = root.TrayFormat;

  const h = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    if (attrs) for (const k in attrs) { if (k === 'class') e.className = attrs[k]; else if (k === 'text') e.textContent = attrs[k]; else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]); else if (attrs[k] != null) e.setAttribute(k, attrs[k]); }
    for (const kid of kids.flat()) if (kid != null) e.append(kid && kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  };
  const api = (url, opts) => fetch(url, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {})).then(async r => {
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  });

  class SheetEditor {
    constructor(host) { this.host = host; this.name = q.get('sheet') || ''; this.source = ''; this.hash = ''; this.dirty = false; this.saveTimer = null; this._external = false; this.undoStack = []; this.redoStack = []; }
    async start() {
      this.host.className = 'cs-shell';
      this.host.innerHTML = '';
      this.buildChrome();
      let list = [];
      try { list = (await api('/api/sheet/list')).sheets || []; } catch (e) {}
      if (!this.name) this.name = list.length ? list[0].name : '';
      this.selList.innerHTML = '';
      for (const s of list) this.selList.appendChild(h('option', { value: s.name, selected: s.name === this.name ? 'selected' : null }, s.name));
      if (!this.name) {
        this.showEmpty();
        return;
      }
      await this.load(this.name, true);
      this.listen();
    }

    // 아직 시트가 없을 때: 템플릿을 골라 바로 시작합니다.
    showEmpty() {
      this.hideEmpty();
      this.main.style.display = 'none'; this.tabs.style.display = 'none'; this.diag.style.display = 'none';
      this.selList.hidden = true; this.badge.hidden = true;
      this.title.textContent = this.name || '';
      this.status.textContent = '새 시트를 만들면 여기에 계산 결과가 나타납니다.';
      const items = [
        { tpl: 'budget', label: '예산', sub: '수입·지출·합계' },
        { tpl: 'grades', label: '성적', sub: '과목별 점수·평균' },
        { tpl: 'inventory', label: '재고', sub: '품목·수량·금액' },
        { tpl: 'survey', label: '설문', sub: '응답 집계' },
        { tpl: 'schedule', label: '일정', sub: '날짜·할 일' },
        { tpl: 'blank', label: '빈 시트', sub: '아무것도 없는 표' },
      ];
      this.emptyEl = window.TrayOfficeUI.emptyState({
        icon: '▦',
        title: '아직 시트가 없습니다',
        text: '템플릿을 고르면 표와 수식이 들어 있는 시트를 바로 만듭니다. 그 뒤에는 칸을 눌러 값을 고치거나 AI에게 맡기면 됩니다.',
        cards: items.map(it => ({ title: it.label, sub: it.sub, onClick: () => this.createFromTemplate(it.tpl, it.label) })),
        note: '엑셀(xlsx) · CSV · Markdown · PDF 로 주고받을 수 있습니다.',
      });
      this.host.append(this.emptyEl);
    }
    hideEmpty() {
      if (this.emptyEl) { this.emptyEl.remove(); this.emptyEl = null; }
      this.main.style.display = ''; this.tabs.style.display = '';
      this.selList.hidden = false; this.badge.hidden = false;
      if (this.model) this.renderDiag();
    }
    async createFromTemplate(tpl, label) {
      const base = label || '시트';
      const name = window.TrayOfficeUI ? window.TrayOfficeUI.uniqueName(base, []) : base;
      try {
        const r = await api('/api/sheet/new', { method: 'POST', body: JSON.stringify({ name, template: tpl }) });
        this.hideEmpty();
        this.name = r.name;
        location.href = '/?sheet=' + encodeURIComponent(this.name);
      } catch (e) {
        this.status.textContent = '✗ ' + e.message;
      }
    }
    buildChrome() {
      const top = h('div', { class: 'cs-top' });
      this.selList = h('select', { class: 'cs-file' });
      this.title = h('span', { class: 'cs-title', 'data-i18n-skip': '' });
      this.badge = h('span', { class: 'cs-badge' });
      this.theme = h('select', { class: 'cs-theme' }, ...['tray-white', 'tray-dark', 'tray-ocean', 'tray-sunset'].map(t => h('option', { value: t }, t)));
      this.codeBtn = h('button', { class: 'cs-btn cs-code-btn', type: 'button', onclick: () => this.toggleCode() }, '코드');
      this.newBtn = h('button', { class: 'cs-btn cs-new', type: 'button', title: '새 시트 만들기', onclick: () => this.newSheet() }, '＋ 새 시트');
      this.rowAddBtn = h('button', { class: 'cs-btn', type: 'button', title: '현재 행 위에 빈 행 삽입', onclick: () => this.structOp('rows', 'add') }, '행+');
      this.rowRmBtn = h('button', { class: 'cs-btn', type: 'button', title: '현재 행 삭제', onclick: () => this.structOp('rows', 'rm') }, '행−');
      this.colAddBtn = h('button', { class: 'cs-btn', type: 'button', title: '현재 열 앞에 빈 열 삽입', onclick: () => this.structOp('cols', 'add') }, '열+');
      this.colRmBtn = h('button', { class: 'cs-btn', type: 'button', title: '현재 열 삭제', onclick: () => this.structOp('cols', 'rm') }, '열−');
      this.undoBtn = h('button', { class: 'cs-btn', type: 'button', onclick: () => this.undo() }, '되돌리기');
      this.redoBtn = h('button', { class: 'cs-btn', type: 'button', onclick: () => this.redo() }, '다시');
      this.exportBtn = h('button', { class: 'cs-btn cs-export', type: 'button', onclick: () => this.exportMenu() }, '내보내기');
      top.append(
        h('span', { class: 'cs-brand' }, '코셀'),
        this.selList, this.title, this.badge,
        h('span', { class: 'cs-spacer' }),
        this.theme, this.codeBtn, this.newBtn, this.rowAddBtn, this.rowRmBtn, this.colAddBtn, this.colRmBtn, this.undoBtn, this.redoBtn, this.exportBtn,
        (window.TrayOfficeUI ? window.TrayOfficeUI.helpButton('sheet', 'cs-help') : null));
      this.selList.addEventListener('change', () => { location.href = '/?sheet=' + encodeURIComponent(this.selList.value); });
      this.theme.addEventListener('change', () => this.setTheme(this.theme.value));
      this.left = h('div', { class: 'cs-left' });
      this.code = h('textarea', { class: 'code cs-code', spellcheck: 'false' });
      this.left.appendChild(this.code);
      this.fxBar = h('div', { class: 'cs-fx' });
      this.refBox = h('span', { class: 'cs-refbox' }, 'A1');
      this.fxInput = h('input', { class: 'cs-fx-input', spellcheck: 'false' });
      this.fxBar.append(this.refBox, h('span', { class: 'cs-fx-label' }, 'fx'), this.fxInput);
      this.gridHost = h('div', { class: 'cs-grid-host' });
      this.right = h('div', { class: 'cs-right' }, this.fxBar, this.gridHost);
      this.tabs = h('div', { class: 'cs-tabs' });
      this.status = h('div', { class: 'cs-status' });
      this.diag = h('div', { class: 'cs-diag' });
      this.main = h('div', { class: 'cs-main' }, this.left, this.right);
      this.host.append(top, this.main, this.tabs, this.status, this.diag);
      this.code.addEventListener('input', () => this.onCodeInput());
      this.host.addEventListener('keydown', e => {
        const ctrl = e.ctrlKey || e.metaKey;
        if (!ctrl || this.grid.editor) return;
        if (e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); }
        if (e.key.toLowerCase() === 'y') { e.preventDefault(); this.redo(); }
      });
      this.fxInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); this.commitCell(this.grid.sel.r, this.grid.sel.c, this.fxInput.value); this.grid.host.focus(); } });
      this.tabs.addEventListener('click', e => {
        const t = e.target.closest('[data-sheet]');
        if (t) { this.grid.setSheet(t.dataset.sheet); this.renderTabs(); return; }
        if (e.target.closest('.cs-tab-add')) this.addSheet();
      });
    }
    async load(name, first) {
      try {
        const r = await api('/api/sheet/read?name=' + encodeURIComponent(name));
        this.name = r.name; this.source = r.source; this.hash = r.hash;
        this.code.value = this.source;
        this.build();
        if (!first) this.renderTabs();
      } catch (e) { this.status.textContent = '✗ ' + e.message; }
    }
    build() {
      const m = M.buildModel(this.source, { name: this.name });
      this.model = m;
      this.wb = new D.SheetBook(m);
      this.title.textContent = m.book.title || this.name;
      this.theme.value = m.book.theme || 'tray-white';
      this.host.dataset.theme = m.book.theme || 'tray-white';
      if (!this.grid) {
        this.grid = new root.TraySheetGrid(this.gridHost, {
          model: m, wb: this.wb,
          onSelect: sel => this.showActive(sel),
          onCommit: (r, c, text, before) => this.commitCell(r, c, text),
          onPaste: (sel, grid) => this.pasteGrid(sel, grid),
          onFill: (box, target) => this.fillFrom(box, target),
          onResize: (c, w) => this.resizeCol(c, w),
          onStatus: st => this.showStatus(st),
        });
        this.grid.render();
      } else this.grid.setModel(m, this.wb, true);
      this.renderTabs();
      this.renderDiag();
      this.showActive(this.grid.sel);
    }
    renderTabs() {
      this.tabs.innerHTML = '';
      for (const s of this.model.book.sheets) {
        this.tabs.appendChild(h('button', { class: 'cs-tab' + (s.name === this.grid.sheetName ? ' on' : ''), type: 'button', 'data-sheet': s.name, 'data-i18n-skip': '' }, s.name));
      }
      this.tabs.appendChild(h('button', { class: 'cs-tab-add', type: 'button', title: '시트 추가' }, '+'));
    }
    renderDiag() {
      const errs = this.wb.diagnostics;
      const schema = S.validate(this.model, this.model.parsed, {});
      const all = schema.concat(errs.map(d => ({ level: d.level, line: 1, message: d.message })));
      const ne = all.filter(d => d.level === 'error').length, nw = all.filter(d => d.level === 'warn').length;
      this.badge.textContent = ne ? `오류 ${ne}` : nw ? `경고 ${nw}` : '문제 없음';
      this.badge.className = 'cs-badge ' + (ne ? 'bad' : nw ? 'warn' : 'ok');
      this.diag.innerHTML = '';
      for (const d of all.filter(x => x.level === 'error').slice(0, 4)) this.diag.appendChild(h('div', { class: 'cs-diag-line' }, `줄 ${d.line}: ${d.message}`));
      this.diag.style.display = ne ? 'block' : 'none';
    }
    showActive(sel) {
      if (!sel) return;
      const r = sel.r, c = sel.c;
      this.refBox.textContent = R.a1(r, c) + (sel.r2 !== r || sel.c2 !== c ? ':' + R.a1(sel.r2, sel.c2) : '');
      const cell = this.model.book.sheetByName[this.grid.sheetName].cells.get(r + ',' + c);
      this.fxInput.value = cell ? cell.raw : '';
      const v = this.wb.cellValue(this.grid.sheetName, r, c);
      if (V.isErr(v)) {
        const dg = this.wb.diagnostics.find(d => d.sheet === this.grid.sheetName && d.cell === R.a1(r, c));
        this.diag.style.display = 'block';
        this.diag.textContent = `✗ ${R.a1(r, c)}: ${v.code}` + (dg ? ' — ' + dg.message : (v.message ? ' — ' + v.message : ''));
        clearTimeout(this._vt);
        this._vt = setTimeout(() => this.renderDiag(), 6000);
      }
    }
    showStatus(st) {
      const s = st && st.sel ? st.sel : { r: 1, c: 1 };
      const range = st && st.sel && (st.sel.r !== st.sel.r2 || st.sel.c !== st.sel.c2) ? ` (${st.sel.r2 - st.sel.r + 1}×${st.sel.c2 - st.sel.c + 1})` : '';
      this.status.innerHTML = '';
      this.status.append(
        h('span', { class: 'cs-st' }, '합계 ' + (st.sum || 0)),
        h('span', { class: 'cs-st' }, '평균 ' + (st.avg || 0)),
        h('span', { class: 'cs-st' }, '개수 ' + (st.count || 0)),
        h('span', { class: 'cs-st cs-st-dim' }, `${R.a1(s.r, s.c)}${range}`),
        h('span', { class: 'cs-st cs-st-dim' }, `${this.model.book.sheets.length}개 시트 · ${this.model.book.sheetByName[this.grid.sheetName].cells.size}칸`));
    }
    onCodeInput() {
      this.dirty = true;
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        this.source = this.code.value;
        try { this.build(); } catch (e) { /* 오류가 있어도 편집은 가능 */ }
        this.saveSource(this.source, true);
      }, 600);
    }
    async saveSource(source, force) {
      try {
        const r = await api('/api/sheet/write', { method: 'PUT', body: JSON.stringify({ name: this.name, source, force: !!force }) });
        this.hash = r.hash;
        this.badge.textContent = r.errors ? `오류 ${r.errors}` : '문제 없음';
        this.dirty = false;
      } catch (e) {
        this.badge.textContent = '저장 안 됨';
        this.badge.className = 'cs-badge bad';
        this.diag.style.display = 'block';
        this.diag.innerHTML = '';
        this.diag.appendChild(h('div', { class: 'cs-diag-line' }, e.message.split('\n').slice(0, 4).join(' · ')));
      }
    }
    validateInput(r, c, text) {
      const sh = this.model.book.sheetByName[this.grid.sheetName];
      for (const v of sh.validates) {
        if (r < v.r1 || r > v.r2 || c < v.c1 || c > v.c2) continue;
        const t = String(text == null ? '' : text).trim();
        if (t === '' || t[0] === '=') continue; // 빈 칸·수식은 값 검사에서 제외
        let bad = null;
        if (v.type === 'number' || v.type === 'integer') {
          const n = Number(t.replace(/,/g, ''));
          if (isNaN(n)) bad = '숫자를 입력하세요.';
          else if (v.type === 'integer' && !Number.isInteger(n)) bad = '정수를 입력하세요.';
          else if (v.min != null && n < Number(v.min)) bad = `${v.min} 이상이어야 합니다.`;
          else if (v.max != null && n > Number(v.max)) bad = `${v.max} 이하여야 합니다.`;
        } else if (v.type === 'list') {
          const opts = String(v.list || '').split(',').map(x => x.trim());
          if (!opts.includes(t)) bad = `목록에 없는 값입니다: ${opts.join(', ')}`;
        } else if (v.type === 'date') {
          const pv = M.parseCellValue(t, 'ko-KR');
          if (pv.type !== 'date') bad = '날짜(예: 2026-12-06)를 입력하세요.';
        } else if (v.type === 'text-length') {
          if (v.min != null && t.length < Number(v.min)) bad = `${v.min}자 이상이어야 합니다.`;
          if (v.max != null && t.length > Number(v.max)) bad = `${v.max}자 이하여야 합니다.`;
        }
        if (bad) return v.message ? bad + ' (' + v.message + ')' : bad;
      }
      return null;
    }
    async commitCell(r, c, text) {
      const err = this.validateInput(r, c, text);
      if (err) {
        this.grid.render();
        this.diag.style.display = 'block';
        this.diag.textContent = '✗ 입력이 거부되었습니다: ' + err;
        clearTimeout(this._vt);
        this._vt = setTimeout(() => this.renderDiag(), 5000);
        return;
      }
      const ref = `${this.grid.sheetName}!${R.a1(r, c)}`;
      try {
        const res = await api('/api/sheet/set', { method: 'POST', body: JSON.stringify({ name: this.name, ref, values: [[text]] }) });
        await this.applyServerSource(res);
      } catch (e) { this.status.textContent = '✗ ' + e.message; this.grid.render(); }
    }
    async pasteGrid(sel, grid) {
      const r0 = Math.min(sel.r, sel.r2), c0 = Math.min(sel.c, sel.c2);
      const ref = `${this.grid.sheetName}!${R.a1(r0, c0)}:${R.a1(r0 + grid.length - 1, c0 + Math.max(...grid.map(g => g.length)) - 1)}`;
      try {
        const res = await api('/api/sheet/set', { method: 'POST', body: JSON.stringify({ name: this.name, ref, values: grid.map(row => row.map(x => x.text)) }) });
        await this.applyServerSource(res);
      } catch (e) { this.status.textContent = '✗ ' + e.message; }
    }
    async fillFrom(box, target) {
      const sh = this.model.book.sheetByName[this.grid.sheetName];
      const rows = Math.max(box.r2, target.r) - box.r1 + 1;
      const cols = Math.max(box.c2, target.c) - box.c1 + 1;
      const values = [];
      for (let i = 0; i < rows; i++) {
        const row = [];
        for (let j = 0; j < cols; j++) {
          const sr = box.r1 + (i % (box.r2 - box.r1 + 1));
          const sc = box.c1 + (j % (box.c2 - box.c1 + 1));
          const cell = sh.cells.get(sr + ',' + sc);
          let t = cell ? cell.raw : '';
          if (t[0] === '=') t = R.offsetFormula(t, box.r1 + i - sr, box.c1 + j - sc);
          row.push(t);
        }
        values.push(row);
      }
      const ref = `${this.grid.sheetName}!${R.a1(box.r1, box.c1)}:${R.a1(box.r1 + rows - 1, box.c1 + cols - 1)}`;
      try {
        const res = await api('/api/sheet/set', { method: 'POST', body: JSON.stringify({ name: this.name, ref, values }) });
        await this.applyServerSource(res);
      } catch (e) { this.status.textContent = '✗ ' + e.message; }
    }
    async applyServerSource(res) {
      if (!res || !res.source) return;
      if (this.source && this.source !== res.source) { this.undoStack.push(this.source); if (this.undoStack.length > 60) this.undoStack.shift(); this.redoStack = []; }
      this.source = res.source; this.hash = res.hash;
      this._external = true;
      this.code.value = this.source;
      this.build();
      this._external = false;
      if (res.diagnostics) this.renderDiag();
    }
    async setTheme(theme) {
      const src = this.source.replace(/(<book\b[^>]*?\btheme=")[^"]*(")/, `$1${theme}$2`);
      this.source = src; this.code.value = src;
      this.build();
      await this.saveSource(src, true);
    }
    async undo() {
      if (this.undoStack.length) {
        const prev = this.undoStack.pop(); this.redoStack.push(this.source);
        await this.saveRaw(prev); this.status.textContent = '되돌렸습니다 (편집기)'; return;
      }
      try {
        const r = await api('/api/sheet/undo', { method: 'POST', body: JSON.stringify({ name: this.name }) });
        await this.load(this.name);
        this.status.textContent = '되돌렸습니다: ' + (r.restored || '');
      } catch (e) { this.status.textContent = '✗ ' + e.message; }
    }
    async redo() {
      if (!this.redoStack.length) { this.status.textContent = '다시 실행할 변경이 없습니다.'; return; }
      const next = this.redoStack.pop(); this.undoStack.push(this.source);
      await this.saveRaw(next); this.status.textContent = '다시 실행했습니다.';
    }
    async saveRaw(src) {
      this.source = src; this._external = true; this.code.value = src;
      try { this.build(); } catch (e) {}
      this._external = false;
      await this.saveSource(src, true);
    }
    async structOp(kind, action) {
      const sel = this.grid.sel;
      const at = kind === 'rows' ? sel.r : sel.c;
      try {
        const r = await api('/api/sheet/' + kind, { method: 'POST', body: JSON.stringify({ name: this.name, sheet: this.grid.sheetName, action, at }) });
        await this.applyServerSource(r);
        this.status.textContent = `${kind === 'rows' ? '행' : '열'} ${action === 'add' ? '삽입' : '삭제'} 완료`;
      } catch (e) { this.status.textContent = '✗ ' + e.message; }
    }
    async resizeCol(c, width) {
      const col = R.numToCol(c);
      let src = this.source;
      const re = /<cols>([\s\S]*?)<\/cols>/;
      const token = `${col}:${Math.round(width)}`;
      if (re.test(src)) {
        src = src.replace(re, (all, body) => {
          const kept = body.split(/\s+/).filter(Boolean).filter(x => !new RegExp('^\\$?' + col + '(?::|:)').test(x));
          return `<cols>${kept.concat([token]).join(' ')}</cols>`;
        });
      } else {
        src = src.replace(/(<sheet\b[^>]*>)/, `$1\n    <cols>${token}</cols>`);
      }
      await this.saveRaw(src);
    }
    async exportMenu() {
      const fmt = prompt('내보낼 형식: xlsx | csv | tsv | md | html | pdf', 'xlsx');
      if (!fmt) return;
      try {
        const r = await api(`/api/sheet/export?name=${encodeURIComponent(this.name)}&format=${encodeURIComponent(fmt)}`);
        this.status.textContent = `${fmt.toUpperCase()} → ${r.file || ''}`;
        if (r.url) window.open(r.url, '_blank');
      } catch (e) { this.status.textContent = '✗ ' + e.message; }
    }
    async addSheet() {
      const name = prompt('새 시트 이름', '시트' + (this.model.book.sheets.length + 1));
      if (!name) return;
      try {
        const r = await api('/api/sheet/sheet', { method: 'POST', body: JSON.stringify({ name: this.name, action: 'add', sheet: name }) });
        await this.load(this.name);
      } catch (e) { this.status.textContent = '✗ ' + e.message; }
    }
    toggleCode() {
      this.left.classList.toggle('off');
      this.codeBtn.classList.toggle('on');
    }
    // 새 시트: 템플릿을 고르는 작은 창
    newSheet() {
      if (this.newModal) { this.newModal.remove(); this.newModal = null; return; }
      const items = [
        { tpl: 'budget', label: '예산', sub: '수입·지출·합계' },
        { tpl: 'grades', label: '성적', sub: '과목별 점수·평균' },
        { tpl: 'inventory', label: '재고', sub: '품목·수량·금액' },
        { tpl: 'survey', label: '설문', sub: '응답 집계' },
        { tpl: 'schedule', label: '일정', sub: '날짜·할 일' },
        { tpl: 'blank', label: '빈 시트', sub: '아무것도 없는 표' },
      ];
      const pick = (tpl, label) => { close(); this.createFromTemplate(tpl, label); };
      const close = () => { if (this.newModal) { this.newModal.remove(); this.newModal = null; } document.removeEventListener('keydown', esc, true); };
      const esc = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
      const dlg = h('div', { class: 'modal' },
        h('div', { class: 'dialog' },
          h('h3', null, '새 시트'),
          h('p', null, '템플릿을 고르면 표와 수식이 들어 있는 시트를 만듭니다.'),
          h('div', { class: 'ou-empty-cards' }, items.map(it => h('button', { class: 'ou-empty-card', type: 'button', onclick: () => pick(it.tpl, it.label) },
            h('b', null, it.label), h('span', null, it.sub)))),
          h('div', { class: 'ou-empty-foot' }, h('button', { class: 'btn', type: 'button', onclick: close }, '취소'))));
      dlg.addEventListener('click', e => { if (e.target === dlg) close(); });
      document.addEventListener('keydown', esc, true);
      document.body.append(dlg);
      this.newModal = dlg;
    }
    listen() {
      try {
        const es = new EventSource('/events');
        es.onmessage = ev => {
          let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
          if (d.type === 'sheet' && d.name === this.name && d.hash !== this.hash && !this._external) {
            this.load(this.name).then(() => { this.status.textContent = 'AI가 파일을 고쳐 화면을 새로 고쳤습니다.'; });
          }
        };
      } catch (e) {}
    }
  }

  // ═════════ 인쇄/PDF 전용 정적 표 ═════════
  async function bootPrint() {
    document.body.className = 'cs-print-body';
    const orient = q.get('orient') === 'portrait' ? 'portrait' : 'landscape';
    const ps = document.createElement('style');
    ps.textContent = `@page { size: A4 ${orient}; margin: 10mm; }`;
    document.head.append(ps);
    const name = q.get('sheet');
    const r = await api('/api/sheet/read?name=' + encodeURIComponent(name));
    const m = M.buildModel(r.source, { name });
    const wb = new D.SheetBook(m);
    const sheetName = q.get('sheetName') || m.book.sheets[0].name;
    const sh = m.book.sheetByName[sheetName] || m.book.sheets[0];
    let range = q.get('range');
    let r1 = 1, c1 = 1, r2 = Math.max(sh.maxRow, 1), c2 = Math.max(sh.maxCol, 1);
    const rg = range && M.rangeOf(range.split('!').pop());
    if (rg) { r1 = rg.r1; c1 = rg.c1; r2 = rg.r2; c2 = rg.c2; }
    const rootEl = document.getElementById('app');
    rootEl.innerHTML = '';
    rootEl.className = 'cs-print';
    rootEl.dataset.theme = m.book.theme || 'tray-white';
    const head = h('div', { class: 'cs-print-head' }, h('h1', null, m.book.title || name), h('span', null, sh.name));
    const table = h('table', { class: 'cs-print-table' });
    const cols = h('colgroup');
    for (let c = c1; c <= c2; c++) cols.appendChild(h('col', { style: `width:${sh.colWidths[c] || 96}px` }));
    table.appendChild(cols);
    const merged = new Map();
    for (let rr = r1; rr <= r2; rr++) for (let cc = c1; cc <= c2; cc++) { const mg = M.mergeAt(sh, rr, cc); if (mg) merged.set(mg.r1 + ',' + mg.c1, mg); }
    const skip = new Set();
    const tb = h('tbody');
    for (let rr = r1; rr <= r2; rr++) {
      const tr = h('tr');
      for (let cc = c1; cc <= c2; cc++) {
        if (skip.has(rr + ',' + cc)) continue;
        const mg = merged.get(rr + ',' + cc);
        const td = h('td');
        if (mg) { td.colSpan = Math.min(mg.c2, c2) - cc + 1; td.rowSpan = Math.min(mg.r2, r2) - rr + 1; for (let x = rr; x <= Math.min(mg.r2, r2); x++) for (let y = cc; y <= Math.min(mg.c2, c2); y++) if (x !== rr || y !== cc) skip.add(x + ',' + y); }
        const v = wb.cellValue(sh.name, rr, cc);
        const fmt = M.formatFor(sh, rr, cc);
        td.textContent = fmt && v != null && !V.isErr(v) ? F.format(fmt, V.scalar(v)) : V.display(v);
        const st = M.styleFor(sh, rr, cc);
        if (st.bold) td.style.fontWeight = '700';
        if (st.align) td.style.textAlign = st.align;
        else if (typeof v === 'number') td.style.textAlign = 'right';
        if (st.bg) td.style.background = st.bg[0] === '#' ? st.bg : `var(--${st.bg})`;
        if (st.color) td.style.color = st.color[0] === '#' ? st.color : `var(--${st.color})`;
        for (const cd of M.condsFor(sh, rr, cc, V.scalar(v))) {
          if (cd.props.bg) td.style.background = cd.props.bg[0] === '#' ? cd.props.bg : `var(--${cd.props.bg})`;
          if (cd.props.color) td.style.color = cd.props.color[0] === '#' ? cd.props.color : `var(--${cd.props.color})`;
        }
        if (V.isErr(v)) td.classList.add('err');
        tr.appendChild(td);
      }
      tb.appendChild(tr);
    }
    table.appendChild(tb);
    const foot = h('div', { class: 'cs-print-foot' }, `${name} · ${sh.name} · ${R.a1(r1, c1)}:${R.a1(r2, c2)}`);
    rootEl.append(head, table, foot);
    document.title = (m.book.title || name) + ' — 코셀';
    window.__csReport = { name, sheet: sh.name, rows: r2 - r1 + 1, cols: c2 - c1 + 1, sheets: m.book.sheets.length, title: m.book.title, errors: wb.errorCount() };
    document.body.dataset.ready = '1';
  }

  function boot() {
    const host = document.getElementById('app');
    if (q.get('sheet') && (q.get('print') || q.get('capture'))) return bootPrint();
    if (q.get('sheet') != null) { const ed = new SheetEditor(host); window.__csEditor = ed; return ed.start(); }
  }
  root.TraySheetApp = { boot, SheetEditor, bootPrint };
  if (root.TRAY_I18N) root.TRAY_I18N.ready(boot); else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})(typeof self !== 'undefined' ? self : this);
