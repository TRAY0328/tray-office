/*
 * 코셀 · 가상 스크롤 그리드 렌더러 (브라우저)
 *   - 보이는 행·열만 DOM 으로 그립니다 (1만 행에서도 가볍게).
 *   - 틀 고정(행/열): 스크롤 컨테이너 안의 고정 레이어로 처리.
 *   - 선택·키보드 이동·직접 편집·복사/붙여넣기·채우기 핸들.
 */
(function (root) {
  'use strict';
  const M = root.TraySheetModel, F = root.TrayFormat, R = root.TrayRefs, V = root.TrayValues;

  const el = (tag, cls, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; if (parent) parent.appendChild(e); return e; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  class SheetGrid {
    constructor(host, opts) {
      opts = opts || {};
      this.host = host;
      this.model = opts.model;
      this.book = this.model.book;
      this.wb = opts.wb;
      this.onSelect = opts.onSelect || (() => {});
      this.onCommit = opts.onCommit || (() => {});
      this.onPaste = opts.onPaste || (() => {});
      this.onFill = opts.onFill || (() => {});
      this.onResize = opts.onResize || (() => {});
      this.onStatus = opts.onStatus || (() => {});
      this.readOnly = !!opts.readOnly;
      this.rowH = 24;
      this.defColW = 96;
      this.sel = { r: 1, c: 1, r2: 1, c2: 1 };
      this.anchor = { r: 1, c: 1 };
      this.sheetName = this.book.sheets[0].name;
      this.scrollTop = 0; this.scrollLeft = 0;
      this.stats = { renders: 0, lastRenderMs: 0, maxRenderMs: 0, rows: 0 };
      root.__csStats = this.stats;
      this.build();
    }
    get sheet() { return this.book.sheetByName[this.sheetName]; }

    build() {
      const host = this.host;
      host.innerHTML = '';
      host.classList.add('cs-app');
      host.tabIndex = 0;
      this.wrap = el('div', 'cs-grid', host);
      this.corner = el('div', 'cs-corner', this.wrap);
      this.colhead = el('div', 'cs-colhead', this.wrap);
      this.colheadInner = el('div', 'cs-head-inner', this.colhead);
      this.rowhead = el('div', 'cs-rowhead', this.wrap);
      this.rowheadInner = el('div', 'cs-head-inner', this.rowhead);
      this.body = el('div', 'cs-body', this.wrap);
      this.canvas = el('div', 'cs-canvas', this.body);
      this.rowsLayer = el('div', 'cs-rows', this.canvas);
      this.ftop = el('div', 'cs-ftop', this.canvas);
      this.fleft = el('div', 'cs-fleft', this.canvas);
      this.fcorner = el('div', 'cs-fcorner', this.canvas);
      this.selBox = el('div', 'cs-selbox', this.canvas);
      this.fill = el('div', 'cs-fill', this.canvas);
      this.editor = null;
      this.vline = el('div', 'cs-vline', this.canvas);
      this.body.addEventListener('scroll', () => this.onScroll(), { passive: true });
      this.body.addEventListener('mousedown', e => this.onMouseDown(e));
      if (this.readOnly) return;
      host.addEventListener('keydown', e => this.onKeyDown(e));
      host.addEventListener('copy', e => this.onCopy(e));
      host.addEventListener('paste', e => this.onPasteEvent(e));
      host.addEventListener('cut', e => this.onCopy(e, true));
    }
    setModel(model, wb, keepSheet) {
      this.model = model; this.book = model.book; this.wb = wb;
      if (!keepSheet || !this.book.sheetByName[this.sheetName]) this.sheetName = this.book.sheets[0].name;
      this.stats.rows = 0;
      this.render();
    }
    setSheet(name) {
      if (!this.book.sheetByName[name]) return;
      this.sheetName = name;
      this.sel = { r: 1, c: 1, r2: 1, c2: 1 }; this.anchor = { r: 1, c: 1 };
      this.body.scrollTop = 0; this.body.scrollLeft = 0; this.scrollTop = 0; this.scrollLeft = 0;
      this.render();
      this.onSelect(this.sel, this.activeCell(), this.sheetName);
    }

    // ── 좌표 ──
    colW(c) { const w = this.sheet.colWidths[c]; return w ? Math.max(24, w) : this.defColW; }
    rowHeight(r) { const h = this.sheet.rowHeights[r]; return h ? Math.max(16, h) : this.rowH; }
    colX(c) { let x = 0; for (let i = 1; i < c; i++) x += this.colW(i); return x; }
    rowY(r) { let y = 0; for (let i = 1; i < r; i++) y += this.rowHeight(i); return y; }
    totalW() { return this.colX(this.colCount() + 1); }
    totalH() { return this.rowY(this.rowCount() + 1); }
    colCount() { return Math.max(this.sheet.maxCol + 2, 12); }
    rowCount() { return Math.max(this.sheet.maxRow + 20, 60); }

    visible() {
      const vw = this.body.clientWidth || 800, vh = this.body.clientHeight || 400;
      const fr = this.sheet.freeze.rows, fc = this.sheet.freeze.cols;
      let c1 = 1, x = 0;
      while (c1 < this.colCount() && x + this.colW(c1) < this.scrollLeft) { x += this.colW(c1); c1++; }
      c1 = Math.max(1, c1);
      let r1 = 1, y = 0;
      while (r1 < this.rowCount() && y + this.rowHeight(r1) < this.scrollTop) { y += this.rowHeight(r1); r1++; }
      r1 = Math.max(1, r1);
      let c2 = c1, cx = x + this.colW(c1);
      while (c2 <= this.colCount() && cx < this.scrollLeft + vw) { c2++; cx += this.colW(c2); }
      let r2 = r1, ry = y + this.rowHeight(r1);
      while (r2 <= this.rowCount() && ry < this.scrollTop + vh) { r2++; ry += this.rowHeight(r2); }
      return { r1, r2: Math.min(r2 + 1, this.rowCount()), c1, c2: Math.min(c2 + 1, this.colCount()), fr, fc };
    }

    // ── 값/서식 ──
    value(r, c) { return this.wb ? this.wb.cellValue(this.sheetName, r, c) : null; }
    raw(r, c) { const cell = this.sheet.cells.get(r + ',' + c); return cell ? cell.raw : ''; }
    display(r, c) {
      const v = this.value(r, c);
      const fmt = M.formatFor(this.sheet, r, c);
      if (fmt && v != null && !V.isErr(v)) { try { return F.format(fmt, V.scalar(v), { currency: this.book && this.book.currency }); } catch (e) { return V.display(v); } }
      return V.display(v);
    }
    styleOf(r, c) { return M.styleFor(this.sheet, r, c); }
    mergeOf(r, c) { return M.mergeAt(this.sheet, r, c); }

    // ── 렌더 ──
    render() {
      const t0 = (root.performance && performance.now()) || Date.now();
      const sh = this.sheet;
      if (!sh) return;
      const { r1, r2, c1, c2, fr, fc } = this.visible();
      const W = this.totalW(), H = this.totalH();
      this.canvas.style.width = W + 'px';
      this.canvas.style.height = H + 'px';
      // 머리글
      this.renderColHead(c1, c2, fc);
      this.renderRowHead(r1, r2, fr);
      // 본문
      this.rowsLayer.innerHTML = '';
      const rows = [];
      for (let r = Math.max(r1, fr + 1); r <= r2; r++) rows.push(this.renderRow(r, c1, c2, fc));
      rows.forEach(x => this.rowsLayer.appendChild(x));
      // 고정 행
      this.ftop.innerHTML = '';
      this.ftop.style.width = W + 'px';
      this.ftop.style.transform = `translateY(${this.scrollTop}px)`;
      if (fr > 0) for (let r = 1; r <= fr; r++) this.ftop.appendChild(this.renderRow(r, c1, c2, fc, true));
      this.ftop.style.display = fr > 0 ? 'block' : 'none';
      // 고정 열
      this.fleft.innerHTML = '';
      this.fleft.style.height = H + 'px';
      this.fleft.style.transform = `translateX(${this.scrollLeft}px)`;
      if (fc > 0) {
        for (let r = Math.max(r1, fr + 1); r <= r2; r++) {
          const row = el('div', 'cs-row cs-row-f', this.fleft);
          row.style.top = this.rowY(r) + 'px'; row.style.height = this.rowHeight(r) + 'px';
          for (let c = 1; c <= fc; c++) row.appendChild(this.renderCell(r, c, true));
        }
      }
      this.fleft.style.display = fc > 0 ? 'block' : 'none';
      // 모서리
      this.fcorner.innerHTML = '';
      this.fcorner.style.display = (fr > 0 && fc > 0) ? 'block' : 'none';
      this.fcorner.style.transform = `translate(${this.scrollLeft}px,${this.scrollTop}px)`;
      if (fr > 0 && fc > 0) for (let r = 1; r <= fr; r++) {
        const row = el('div', 'cs-row cs-row-fc', this.fcorner);
        row.style.top = this.rowY(r) + 'px'; row.style.height = this.rowHeight(r) + 'px';
        for (let c = 1; c <= fc; c++) row.appendChild(this.renderCell(r, c, true));
      }
      this.renderSelection();
      const ms = ((root.performance && performance.now()) || Date.now()) - t0;
      this.stats.renders++; this.stats.lastRenderMs = Math.round(ms * 100) / 100;
      this.stats.maxRenderMs = Math.max(this.stats.maxRenderMs, this.stats.lastRenderMs);
      this.stats.rows = this.rowCount(); this.stats.cols = this.colCount();
      this.stats.scrollTop = this.scrollTop;
      this.updateStatus();
    }
    renderColHead(c1, c2, fc) {
      const inner = this.colheadInner;
      inner.innerHTML = '';
      const vw = this.body.clientWidth || 800;
      inner.style.width = this.totalW() + 'px';
      inner.style.transform = `translateX(${-this.scrollLeft}px)`;
      for (let c = c1; c <= c2; c++) {
        const h = el('div', 'cs-ch', inner);
        h.style.left = this.colX(c) + 'px'; h.style.width = this.colW(c) + 'px';
        h.textContent = R.numToCol(c);
        h.dataset.c = c;
        if (c <= fc) h.classList.add('cs-frozen');
        if (c >= this.sel.c && c <= this.sel.c2) h.classList.add('cs-active');
        if (!this.readOnly) {
          const rh = el('span', 'cs-col-resize', h);
          rh.addEventListener('mousedown', ev => {
            ev.preventDefault(); ev.stopPropagation();
            const startX = ev.clientX, startW = this.colW(c);
            const move = e2 => { this.sheet.colWidths[c] = Math.max(24, Math.round(startW + e2.clientX - startX)); this.render(); };
            const up = e2 => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); this.onResize(c, Math.round(this.sheet.colWidths[c])); };
            document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
          });
        }
      }
      this.corner.textContent = '';
    }
    renderRowHead(r1, r2, fr) {
      const inner = this.rowheadInner;
      inner.innerHTML = '';
      inner.style.height = this.totalH() + 'px';
      inner.style.width = (this.rowhead.clientWidth || 48) + 'px';
      inner.style.transform = `translateY(${-this.scrollTop}px)`;
      for (let r = r1; r <= r2; r++) {
        const h = el('div', 'cs-rh', inner);
        h.style.top = this.rowY(r) + 'px'; h.style.height = this.rowHeight(r) + 'px';
        h.textContent = r;
        h.dataset.r = r;
        if (r <= fr) h.classList.add('cs-frozen');
        if (r >= this.sel.r && r <= this.sel.r2) h.classList.add('cs-active');
      }
    }
    renderRow(r, c1, c2, fc, overlay) {
      const row = el('div', 'cs-row' + (overlay ? ' cs-row-ov' : ''));
      row.style.top = this.rowY(r) + 'px';
      row.style.height = this.rowHeight(r) + 'px';
      row.dataset.r = r;
      for (let c = c1; c <= c2; c++) row.appendChild(this.renderCell(r, c, overlay));
      return row;
    }
    renderCell(r, c, overlay) {
      const cell = el('div', 'cs-cell');
      cell.dataset.r = r; cell.dataset.c = c;
      const m = this.mergeOf(r, c);
      let width = this.colW(c), height = this.rowHeight(r);
      if (m) {
        if (r !== m.r1 || c !== m.c1) { cell.classList.add('cs-merged-hidden'); cell.style.width = '0px'; return cell; }
        width = 0; height = 0;
        for (let cc = m.c1; cc <= m.c2; cc++) width += this.colW(cc);
        for (let rr = m.r1; rr <= m.r2; rr++) height += this.rowHeight(rr);
        cell.classList.add('cs-merged');
      }
      cell.style.left = this.colX(c) + 'px';
      cell.style.top = overlay ? '0px' : '0px';
      cell.style.width = width + 'px';
      cell.style.height = height + 'px';
      const v = this.value(r, c);
      const text = this.display(r, c);
      cell.textContent = text;
      const st = this.styleOf(r, c);
      if (st.bold) cell.style.fontWeight = '700';
      if (st.italic) cell.style.fontStyle = 'italic';
      if (st.underline) cell.style.textDecoration = 'underline';
      if (st.wrap) cell.classList.add('cs-wrap');
      if (st.align) cell.style.textAlign = st.align;
      else if (typeof v === 'number') cell.style.textAlign = 'right';
      if (st.color) cell.style.color = cssColor(st.color);
      if (st.bg) cell.style.background = cssColor(st.bg);
      if (st.border) cell.style.boxShadow = 'inset 0 0 0 1px ' + cssColor(st.border);
      // 조건부 서식 (top-n·above-avg·data-bar·color-scale 는 범위 값과 비교)
      for (const cd of M.condsFor(this.sheet, r, c, V.scalar(v))) {
        const hit = this.condHit(cd, V.scalar(v));
        if (!hit) continue;
        if (cd.props.bg) cell.style.background = cssColor(cd.props.bg);
        if (cd.props.color) cell.style.color = cssColor(cd.props.color);
        if (cd.props.bold) cell.style.fontWeight = '700';
        if (cd.rule === 'data-bar') {
          const bar = el('div', 'cs-bar', cell);
          bar.style.width = Math.round(hit.ratio * 100) + '%';
        }
        if (cd.rule === 'color-scale') cell.style.background = hit.bg;
      }
      if (V.isErr(v)) cell.classList.add('cs-err');
      const raw = this.raw(r, c);
      if (raw && raw[0] === '=') cell.classList.add('cs-formula');
      const note = this.sheet.notes.find(n => n.range && r >= n.range.r1 && r <= n.range.r2 && c >= n.range.c1 && c <= n.range.c2);
      if (note) { const d = el('span', 'cs-note-dot', cell); d.title = note.text; }
      const val = this.sheet.validates.find(x => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2);
      if (val && val.type === 'list') el('span', 'cs-dd', cell).textContent = '▾';
      if (r >= this.sel.r && r <= this.sel.r2 && c >= this.sel.c && c <= this.sel.c2) cell.classList.add('cs-sel');
      if (r === this.sel.r && c === this.sel.c) cell.classList.add('cs-active-cell');
      return cell;
    }
    renderSelection() {
      const s = this.sel;
      const x = this.colX(Math.min(s.c, s.c2)), y = this.rowY(Math.min(s.r, s.r2));
      let w = 0, h = 0;
      for (let c = Math.min(s.c, s.c2); c <= Math.max(s.c, s.c2); c++) w += this.colW(c);
      for (let r = Math.min(s.r, s.r2); r <= Math.max(s.r, s.r2); r++) h += this.rowHeight(r);
      this.selBox.style.display = 'block';
      this.selBox.style.left = x + 'px'; this.selBox.style.top = y + 'px';
      this.selBox.style.width = w + 'px'; this.selBox.style.height = h + 'px';
      this.fill.style.display = this.readOnly ? 'none' : 'block';
      this.fill.style.left = (x + w - 4) + 'px'; this.fill.style.top = (y + h - 4) + 'px';
      this.fill.style.transform = `translate(${this.scrollLeft}px,${this.scrollTop}px)`;
      this.selBox.style.transform = `translate(${this.scrollLeft}px,${this.scrollTop}px)`;
      const ax = this.colX(s.c), ay = this.rowY(s.r);
      this.vline.style.display = 'block';
      this.vline.style.left = ax + 'px'; this.vline.style.top = ay + 'px';
      this.vline.style.height = this.rowHeight(s.r) + 'px';
      this.vline.style.transform = `translateX(${this.scrollLeft}px)`;
    }
    condHit(cd, value) {
      if (cd.rule === 'top-n' || cd.rule === 'above-avg' || cd.rule === 'data-bar' || cd.rule === 'color-scale') {
        const vals = [];
        for (let r = cd.r1; r <= cd.r2; r++) for (let c = cd.c1; c <= cd.c2; c++) { const x = this.value(r, c); if (typeof x === 'number') vals.push(x); }
        if (typeof value !== 'number' || !vals.length) return null;
        const max = Math.max(...vals), min = Math.min(...vals), avg = vals.reduce((a, b) => a + b, 0) / vals.length;
        if (cd.rule === 'top-n') { const k = parseInt(cd.value, 10) || 1; const sorted = vals.slice().sort((a, b) => b - a); const rank = sorted.filter(x => x > value).length + 1; return rank <= k ? { ratio: 0 } : null; }
        if (cd.rule === 'above-avg') return value > avg ? { ratio: 0 } : null;
        if (cd.rule === 'data-bar') return { ratio: max > 0 ? Math.max(0, value / max) : 0 };
        if (cd.rule === 'color-scale') { const t = max === min ? 0.5 : (value - min) / (max - min); const mix = (a, b) => Math.round(a + (b - a) * t); return { bg: `rgb(${mix(254, 209)},${mix(226, 250)},${mix(226, 229)})` }; }
      }
      return { ratio: 0 };
    }
    updateStatus() {
      let sum = 0, n = 0, cnt = 0;
      for (let r = Math.min(this.sel.r, this.sel.r2); r <= Math.max(this.sel.r, this.sel.r2); r++)
        for (let c = Math.min(this.sel.c, this.sel.c2); c <= Math.max(this.sel.c, this.sel.c2); c++) {
          const v = this.value(r, c);
          if (typeof v === 'number') { sum += v; n++; }
          if (v !== null && v !== undefined && v !== '') cnt++;
        }
      this.onStatus({ sum: n ? round(sum) : 0, avg: n ? round(sum / n) : 0, count: cnt, nums: n, sel: this.sel, active: this.activeCell() });
    }
    activeCell() { const cell = this.sheet.cells.get(this.sel.r + ',' + this.sel.c); return cell || null; }

    onScroll() {
      this.scrollTop = this.body.scrollTop;
      this.scrollLeft = this.body.scrollLeft;
      this.render();
    }

    // ── 선택/이동 ──
    select(r, c, extend) {
      r = clamp(r, 1, this.rowCount()); c = clamp(c, 1, this.colCount());
      if (extend) this.sel = { r: this.anchor.r, c: this.anchor.c, r2: r, c2: c };
      else { this.sel = { r, c, r2: r, c2: c }; this.anchor = { r, c }; }
      this.scrollIntoView(r, c);
      this.render();
      this.onSelect(this.sel, this.activeCell(), this.sheetName);
    }
    scrollIntoView(r, c) {
      const fr = this.sheet.freeze.rows, fc = this.sheet.freeze.cols;
      if (r <= fr || c <= fc) return;
      const x = this.colX(c), y = this.rowY(r), w = this.colW(c), h = this.rowHeight(r);
      const vw = this.body.clientWidth, vh = this.body.clientHeight;
      if (x < this.scrollLeft) this.body.scrollLeft = x;
      else if (x + w > this.scrollLeft + vw) this.body.scrollLeft = x + w - vw;
      if (y < this.scrollTop) this.body.scrollTop = y;
      else if (y + h > this.scrollTop + vh) this.body.scrollTop = y + h - vh;
      this.scrollTop = this.body.scrollTop; this.scrollLeft = this.body.scrollLeft;
    }
    onMouseDown(e) {
      if (e.target === this.fill && !this.readOnly) { this.beginFill(e); return; }
      const cell = e.target.closest && e.target.closest('.cs-cell');
      if (!cell) return;
      const r = +cell.dataset.r, c = +cell.dataset.c;
      if (!r || !c) return;
      this.host.focus({ preventScroll: true });
      if (this.editor && !this.commitEdit()) return;
      if (e.shiftKey) this.select(r, c, true);
      else {
        this.select(r, c, false);
        if (e.detail === 2) this.beginEdit();
        else this.dragStart(e);
      }
      e.preventDefault();
    }
    dragStart(e) {
      const move = ev => {
        const cell = document.elementFromPoint(ev.clientX, ev.clientY);
        const t = cell && cell.closest && cell.closest('.cs-cell');
        if (t && t.dataset.r) this.select(+t.dataset.r, +t.dataset.c, true);
      };
      const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
      document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
    }
    onKeyDown(e) {
      if (this.editor) return;
      const sel = this.sel;
      const ctrl = e.ctrlKey || e.metaKey;
      const dataEnd = (dr, dc) => {
        let r = sel.r, c = sel.c;
        const has = (rr, cc) => { const cell = this.sheet.cells.get(rr + ',' + cc); return cell && cell.raw !== ''; };
        while (has(r + dr, c + dc) && r + dr > 0 && c + dc > 0) { r += dr; c += dc; }
        this.select(r, c, e.shiftKey);
      };
      switch (e.key) {
        case 'ArrowUp': if (ctrl) dataEnd(-1, 0); else e.shiftKey ? this.select(sel.r2 - 1, sel.c2, true) : this.select(sel.r - 1, sel.c, false); break;
        case 'ArrowDown': if (ctrl) dataEnd(1, 0); else e.shiftKey ? this.select(sel.r2 + 1, sel.c2, true) : this.select(sel.r + 1, sel.c, false); break;
        case 'ArrowLeft': if (ctrl) dataEnd(0, -1); else e.shiftKey ? this.select(sel.r2, sel.c2 - 1, true) : this.select(sel.r, sel.c - 1, false); break;
        case 'ArrowRight': if (ctrl) dataEnd(0, 1); else e.shiftKey ? this.select(sel.r2, sel.c2 + 1, true) : this.select(sel.r, sel.c + 1, false); break;
        case 'Tab': this.select(sel.c + (e.shiftKey ? -1 : 1), sel.r, false); break;
        case 'Enter': this.select(sel.r + (e.shiftKey ? -1 : 1), sel.c, false); break;
        case 'Home': this.select(1, 1, false); break;
        case 'PageDown': this.select(sel.r + Math.floor(this.body.clientHeight / this.rowH), sel.c, false); break;
        case 'PageUp': this.select(sel.r - Math.floor(this.body.clientHeight / this.rowH), sel.c, false); break;
        case 'F2': this.beginEdit(); break;
        case 'Delete': case 'Backspace': this.commitCells([[{ text: '' }]], sel); break;
        case 'Escape': this.select(sel.r, sel.c, false); break;
        default:
          if (ctrl && e.key.toLowerCase() === 'a') { this.sel = { r: 1, c: 1, r2: this.sheet.maxRow || 1, c2: this.sheet.maxCol || 1 }; this.render(); }
          else if (!ctrl && e.key.length === 1) this.beginEdit(e.key);
          else return;
      }
      e.preventDefault();
    }

    // ── 직접 편집 ──
    beginEdit(initial) {
      if (this.readOnly) return;
      if (this.editor) return;
      const r = this.sel.r, c = this.sel.c;
      const cell = this.sheet.cells.get(r + ',' + c);
      const val = this.sheet.validates.find(v => v.type === 'list' && r >= v.r1 && r <= v.r2 && c >= v.c1 && c <= v.c2);
      if (val) {
        const sel = document.createElement('select');
        sel.className = 'cs-editor cs-select';
        const opts = String(val.list || '').split(',').map(x => x.trim()).filter(Boolean);
        const cur = cell ? cell.raw : '';
        if (cur && !opts.includes(cur)) opts.unshift(cur);
        opts.forEach(o => { const op = document.createElement('option'); op.value = o; op.textContent = o; if (o === cur) op.selected = true; sel.appendChild(op); });
        sel.style.left = (this.colX(c) + this.scrollLeft) + 'px';
        sel.style.top = (this.rowY(r) + this.scrollTop) + 'px';
        sel.style.width = Math.max(80, this.colW(c)) + 'px';
        this.body.appendChild(sel); this.editor = sel; sel.focus();
        sel.addEventListener('change', () => this.commitEdit(false));
        sel.addEventListener('blur', () => { if (this.editor === sel) this.commitEdit(false); });
        return;
      }
      const input = document.createElement('input');
      input.className = 'cs-editor';
      input.value = initial != null ? initial : (cell ? cell.raw : '');
      const x = this.colX(c), y = this.rowY(r);
      input.style.left = (x + this.scrollLeft) + 'px';
      input.style.top = (y + this.scrollTop) + 'px';
      input.style.width = Math.max(60, this.colW(c)) + 'px';
      input.style.height = Math.max(20, this.rowHeight(r)) + 'px';
      input.dataset.r = r; input.dataset.c = c;
      this.body.appendChild(input);
      this.editor = input;
      input.focus();
      if (initial == null) input.select();
      input.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); this.commitEdit(true); }
        else if (ev.key === 'Tab') { ev.preventDefault(); this.commitEdit(false, ev.shiftKey ? -1 : 1); }
        else if (ev.key === 'Escape') { ev.preventDefault(); this.cancelEdit(); }
      });
      input.addEventListener('blur', () => { if (this.editor === input) this.commitEdit(false); });
    }
    commitEdit(moveDown, tabDir) {
      if (!this.editor) return true;
      const input = this.editor;
      const r = +input.dataset.r, c = +input.dataset.c;
      const text = input.value;
      this.editor = null;
      input.remove();
      const before = this.raw(r, c);
      this.onCommit(r, c, text, before);
      if (moveDown) this.select(r + 1, c, false);
      else if (tabDir) this.select(r, c + tabDir, false);
      return true;
    }
    cancelEdit() {
      if (!this.editor) return;
      this.editor.remove(); this.editor = null;
      this.select(this.sel.r, this.sel.c, false);
    }

    // ── 복사/붙여넣기 ──
    onCopy(e, cut) {
      const s = this.sel;
      const lines = [];
      for (let r = Math.min(s.r, s.r2); r <= Math.max(s.r, s.r2); r++) {
        const row = [];
        for (let c = Math.min(s.c, s.c2); c <= Math.max(s.c, s.c2); c++) row.push(this.display(r, c));
        lines.push(row.join('\t'));
      }
      const text = lines.join('\n');
      root.__csClipboard = { text, r: Math.min(s.r, s.r2), c: Math.min(s.c, s.c2), cut: !!cut };
      if (e && e.clipboardData) { e.preventDefault(); e.clipboardData.setData('text/plain', text); }
      if (cut) this.commitCells([[{ text: '' }]].length ? Array.from({ length: s.r2 - s.r + 1 }, () => Array.from({ length: s.c2 - s.c + 1 }, () => ({ text: '' }))) : [], s);
    }
    onPasteEvent(e) {
      const text = e.clipboardData ? e.clipboardData.getData('text/plain') : (root.__csClipboard && root.__csClipboard.text);
      if (!text) return;
      e.preventDefault();
      const grid = text.replace(/\r/g, '').split('\n').filter((l, i, a) => !(i === a.length - 1 && l === '')).map(l => l.split('\t').map(x => x));
      this.commitCells(grid.map(row => row.map(x => ({ text: x }))), this.sel);
    }
    commitCells(grid, sel) {
      if (this.readOnly) return;
      this.onPaste(sel, grid);
    }

    // ── 채우기 핸들 ──
    beginFill(e) {
      const start = { r: this.sel.r, c: this.sel.c, r2: this.sel.r2, c2: this.sel.c2 };
      const box = { r1: Math.min(start.r, start.r2), c1: Math.min(start.c, start.c2), r2: Math.max(start.r, start.r2), c2: Math.max(start.c, start.c2) };
      let target = null;
      const hint = el('div', 'cs-fill-hint', this.canvas);
      const move = ev => {
        const cell = document.elementFromPoint(ev.clientX, ev.clientY);
        const t = cell && cell.closest && cell.closest('.cs-cell');
        if (!t) return;
        const r = +t.dataset.r, c = +t.dataset.c;
        target = { r, c };
        const x = this.colX(Math.min(box.c1, c)), y = this.rowY(Math.min(box.r1, r));
        let w = 0, h = 0;
        for (let cc = Math.min(box.c1, c); cc <= Math.max(box.c2, c); cc++) w += this.colW(cc);
        for (let rr = Math.min(box.r1, r); rr <= Math.max(box.r2, r); rr++) h += this.rowHeight(rr);
        hint.style.display = 'block';
        hint.style.left = x + 'px'; hint.style.top = y + 'px'; hint.style.width = w + 'px'; hint.style.height = h + 'px';
        hint.style.transform = `translate(${this.scrollLeft}px,${this.scrollTop}px)`;
      };
      const up = () => {
        document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
        hint.remove();
        if (target && (target.r !== box.r2 || target.c !== box.c2)) this.onFill(box, target);
      };
      document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
      e.preventDefault(); e.stopPropagation();
    }
  }

  function cssColor(v) {
    if (!v) return '';
    if (/^#/.test(v)) return v;
    return `var(--${v})`;
  }
  function round(n) { return Math.round(n * 1000) / 1000; }

  root.TraySheetGrid = SheetGrid;
})(typeof self !== 'undefined' ? self : this);
