/*
 * 코셀 · 의존성 그래프 · 증분 재계산 · 순환 탐지 (브라우저 + Node)
 *   - 셀 값이 바뀌면 영향을 받는 수식만 위상 정렬 순서로 다시 계산합니다.
 *   - 순환 참조는 #CIRC! 로 표시하고 "C5의 수식이 C5를 참조해 순환합니다" 진단을 남깁니다.
 *   - TODAY/NOW/RAND 는 문서를 열 때 한 번만 계산(휘발성), seed 로 재현 가능.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'), require('./evaluator.js'), require('./values.js'), require('./refs.js'));
  else root.TrayDepGraph = factory(root.TrayFormulaParser, root.TrayEvaluator, root.TrayValues, root.TrayRefs);
})(typeof self !== 'undefined' ? self : this, function (P, EV, V, R) {
  'use strict';
  const E = V.err, CO = V.CODES, isErr = V.isErr;
  const keyOf = (sheet, r, c) => sheet + '!' + r + ',' + c;
  const parseKey = k => { const i = k.lastIndexOf('!'); const [r, c] = k.slice(i + 1).split(',').map(Number); return { sheet: k.slice(0, i), row: r, col: c }; };
  const EXPAND_LIMIT = 400;

  class SheetBook {
    constructor(model, opts) {
      opts = opts || {};
      this.model = model;
      this.opts = opts;
      this.now = opts.now instanceof Date ? opts.now : new Date();
      this.seed = String(model.book.seed || opts.seed || 'tray');
      this.values = new Map();      // key -> computed value (수식 결과·스필)
      this.formulas = new Map();    // key -> node {key,sheet,row,col,ast,deps,parseError}
      this.dependents = new Map();  // depKey -> Set(formulaKey)
      this.rectDeps = {};           // sheet -> [{rect, key}]
      this.fdep = new Map();        // formulaKey -> Set(formulaKey) (직접 의존하는 수식)
      this.evaluations = 0;
      this.circ = new Set();
      this.diagnostics = [];
      this.spills = new Map();
      this.order = [];
      this.build();
    }

    // ── 그래프 구성 ──
    build() {
      this.formulas.clear(); this.dependents.clear(); this.rectDeps = {}; this.fdep.clear();
      for (const sheet of this.model.book.sheets) {
        this.rectDeps[sheet.name] = this.rectDeps[sheet.name] || [];
        for (const cell of sheet.cells.values()) {
          if (cell.kind !== 'formula') continue;
          this.addFormulaNode(sheet.name, cell.r, cell.c, cell.raw, cell);
        }
      }
      this.link();
      this.computeAll();
    }
    addFormulaNode(sheet, r, c, src, cell) {
      const key = keyOf(sheet, r, c);
      let ast = null, parseError = null;
      try { ast = P.parse(src).ast; } catch (e) { parseError = e.message; }
      const node = { key, sheet, row: r, col: c, src, ast, parseError, deps: [] };
      if (ast) {
        const refs = P.collectRefs(ast);
        for (const ref of refs) {
          const sh = ref.sheet || sheet;
          if (ref.kind === 'cell') node.deps.push({ kind: 'cell', sheet: sh, r1: ref.row, c1: ref.col, r2: ref.row, c2: ref.col });
          else if (ref.kind === 'range') node.deps.push({ kind: 'range', sheet: sh, r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2, wholeCol: ref.wholeCol, wholeRow: ref.wholeRow });
          else if (ref.kind === 'name') { const nm = this.model.book.names[ref.name] || this.model.book.names[ref.name.toUpperCase()]; if (nm && nm.range) node.deps.push({ kind: 'range', sheet: nm.sheet || sheet, r1: nm.range.r1, c1: nm.range.c1, r2: nm.range.r2, c2: nm.range.c2 }); }
        }
      }
      if (cell) cell.formulaNode = node;
      this.formulas.set(key, node);
      return node;
    }
    link() {
      const maxRow = {}, maxCol = {};
      for (const sh of this.model.book.sheets) { maxRow[sh.name] = Math.max(sh.maxRow, 1); maxCol[sh.name] = Math.max(sh.maxCol, 1); }
      for (const node of this.formulas.values()) {
        for (const d of node.deps) {
          if (d.kind === 'cell') {
            const k = keyOf(d.sheet, d.r1, d.c1);
            if (!this.dependents.has(k)) this.dependents.set(k, new Set());
            this.dependents.get(k).add(node.key);
            if (this.formulas.has(k)) this._fedge(k, node.key);
          } else {
            const r2 = d.wholeCol ? Math.max(maxRow[d.sheet] || 1, 1) : d.r2;
            const c2 = d.wholeRow ? Math.max(maxCol[d.sheet] || 1, 1) : d.c2;
            const rect = { sheet: d.sheet, r1: d.r1, c1: d.c1, r2, c2, key: node.key };
            this.rectDeps[d.sheet] = this.rectDeps[d.sheet] || [];
            const area = (r2 - d.r1 + 1) * (c2 - d.c1 + 1);
            if (area <= EXPAND_LIMIT) {
              for (let r = d.r1; r <= r2; r++) for (let c = d.c1; c <= c2; c++) {
                const k = keyOf(d.sheet, r, c);
                if (!this.dependents.has(k)) this.dependents.set(k, new Set());
                this.dependents.get(k).add(node.key);
                if (this.formulas.has(k)) this._fedge(k, node.key);
              }
            } else {
              this.rectDeps[d.sheet].push(rect);
              // 그래프(위상 정렬)용으로는 범위 안의 수식들을 훑습니다 (큰 범위)
              for (const k of this.formulas.keys()) {
                const p = parseKey(k);
                if (p.sheet === d.sheet && p.row >= d.r1 && p.row <= r2 && p.col >= d.c1 && p.col <= c2) this._fedge(k, node.key);
              }
            }
          }
        }
      }
    }
    _fedge(from, to) {
      if (!this.fdep.has(from)) this.fdep.set(from, new Set());
      this.fdep.get(from).add(to);
    }
    unlinkNode(key) {
      for (const [dep, set] of this.dependents) { set.delete(key); if (!set.size) this.dependents.delete(dep); }
      for (const [k, set] of this.fdep) { set.delete(key); if (!set.size) this.fdep.delete(k); }
      for (const sh of Object.keys(this.rectDeps)) this.rectDeps[sh].filter(r => r.key !== key);
    }

    // ── 순환 탐지 + 위상 정렬 ──
    buildOrder() {
      const indeg = new Map(), nodes = [...this.formulas.keys()];
      for (const k of nodes) indeg.set(k, 0);
      for (const [from, tos] of this.fdep) for (const to of tos) if (indeg.has(to)) indeg.set(to, (indeg.get(to) || 0) + 1);
      const q = nodes.filter(k => indeg.get(k) === 0);
      const order = [];
      while (q.length) {
        const k = q.shift(); order.push(k);
        for (const to of (this.fdep.get(k) || [])) { const n = indeg.get(to) - 1; indeg.set(to, n); if (n === 0) q.push(to); }
      }
      // 남은 노드 = 순환에 관여하거나 그에 의존
      const remaining = new Set(nodes.filter(k => !order.includes(k)));
      const inCycle = new Set();
      const color = new Map(); // 0 white 1 gray 2 black
      const stack = [];
      const dfs = (k) => {
        color.set(k, 1); stack.push(k);
        for (const to of (this.fdep.get(k) || [])) {
          if (!remaining.has(to)) continue;
          const c = color.get(to) || 0;
          if (c === 1) { const i = stack.indexOf(to); stack.slice(i).forEach(x => inCycle.add(x)); }
          else if (c === 0) dfs(to);
        }
        color.set(k, 2); stack.pop();
      };
      for (const k of remaining) if ((color.get(k) || 0) === 0) dfs(k);
      this.circ = inCycle;
      this.order = order;
      return { order, circ: inCycle };
    }

    // ── 계산 ──
    ctxFor(node) {
      const self = this;
      return {
        sheet: node.sheet,
        cell: { row: node.row, col: node.col },
        maxRow: this.model.book.sheetByName[node.sheet] ? this.model.book.sheetByName[node.sheet].maxRow : 1,
        maxCol: this.model.book.sheetByName[node.sheet] ? this.model.book.sheetByName[node.sheet].maxCol : 1,
        names: this.model.book.names,
        hasSheet: n => !!this.model.book.sheetByName[n],
        getCell: (sheet, r, c) => this.cellValue(sheet, r, c),
        getRange: (sheet, r1, c1, r2, c2) => {
          const out = [];
          for (let r = r1; r <= r2; r++) { const row = []; for (let c = c1; c <= c2; c++) row.push(this.cellValue(sheet, r, c)); out.push(row); }
          return out;
        },
        now: this.now,
        rand: this.randFor(node.key),
      };
    }
    randFor(key) {
      let n = 0;
      const base = this.seed + '|' + key + '|';
      return () => {
        let h = 2166136261;
        const s = base + (n++);
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
        return ((h >>> 0) % 1000000) / 1000000;
      };
    }
    cellValue(sheet, r, c) {
      const k = keyOf(sheet, r, c);
      if (this.values.has(k)) return this.values.get(k);
      if (this.spills.has(k)) return this.spills.get(k).value;
      const sh = this.model.book.sheetByName[sheet];
      if (!sh) return E(CO.REF);
      const cell = sh.cells.get(r + ',' + c);
      if (!cell) return null;
      if (cell.kind === 'formula') return this.values.has(k) ? this.values.get(k) : null;
      return cell.value;
    }
    evaluateNode(node) {
      this.evaluations++;
      if (node.parseError) return E(CO.VALUE, `수식 문법 오류: ${node.parseError}`);
      if (!node.ast) return E(CO.VALUE);
      try {
        const v = EV.evaluate(node.ast, this.ctxFor(node));
        return v;
      } catch (e) {
        return E(CO.VALUE, '수식 계산 중 오류: ' + (e && e.message || e));
      }
    }
    computeAll() {
      this.values.clear(); this.spills.clear(); this.evaluations = 0; this.diagnostics = [];
      const { order, circ } = this.buildOrder();
      for (const k of this.circ) {
        const node = this.formulas.get(k);
        this.values.set(k, E(CO.CIRC, `${cellName(node.row, node.col)}의 수식이 순환 참조에 포함되어 있습니다.`));
        this.diagnostics.push({ level: 'error', kind: 'circular', sheet: node.sheet, cell: cellName(node.row, node.col), row: node.row, col: node.col, message: `${cellName(node.row, node.col)}의 수식이 ${this.cyclePath(k)} 순환합니다.` });
      }
      for (const k of order) {
        const node = this.formulas.get(k);
        const v = this.evaluateNode(node);
        this.values.set(k, v);
        if (isErr(v)) this.diagnostics.push({ level: 'error', kind: 'formula', sheet: node.sheet, cell: cellName(node.row, node.col), row: node.row, col: node.col, message: `${cellName(node.row, node.col)}: ${v.code}${v.message ? ' — ' + v.message : ''}` });
        this.applySpill(node, v);
      }
      this._spillCleanup();
      return { evaluations: this.evaluations, order, circ };
    }
    _spillCleanup() {
      // 스필 칸이 나중에 값/수식으로 채워졌으면 스필 제거
      for (const [k, sp] of [...this.spills]) {
        const p = parseKey(k);
        const sh = this.model.book.sheetByName[p.sheet];
        const cell = sh && sh.cells.get(p.row + ',' + p.col);
        if ((cell && cell.raw !== '') || this.values.has(k)) this.spills.delete(k);
      }
    }
    applySpill(node, v) {
      if (!Array.isArray(v)) return;
      const rows = v.length, cols = v[0] ? v[0].length : 0;
      if (rows <= 1 && cols <= 1) return;
      const sh = this.model.book.sheetByName[node.sheet];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        if (r === 0 && c === 0) continue;
        const rr = node.row + r, cc = node.col + c;
        const target = sh && sh.cells.get(rr + ',' + cc);
        if (target && target.raw !== '') continue;
        this.spills.set(keyOf(node.sheet, rr, cc), { value: (v[r] || [])[c], from: node.key });
      }
    }
    cyclePath(k) {
      const node = this.formulas.get(k);
      if (!node) return '';
      const names = [];
      for (const d of node.deps) {
        if (d.kind === 'cell') { const dk = keyOf(d.sheet, d.r1, d.c1); if (dk === k || this.circ.has(dk)) names.push(cellName(d.r1, d.c1)); }
        if (d.kind === 'range' && this.circ.has(k) && d.r1 === node.row && d.c1 === node.col && d.r2 === node.row && d.c2 === node.col) names.push(cellName(d.r1, d.c1));
      }
      if (!names.length) {
        // 순환 상대 찾기
        for (const [to] of this.fdep) { if (this.circ.has(to) && (this.fdep.get(to) || new Set()).has(k)) { const p = parseKey(to); names.push(cellName(p.row, p.col)); } }
      }
      return names.length ? `${names.join(' → ')} → ${cellName(node.row, node.col)} 가` : '자기 자신을';
    }

    // ── 증분 재계산 ──
    dependentsOf(sheet, r, c) {
      const out = new Set();
      const k = keyOf(sheet, r, c);
      for (const f of (this.dependents.get(k) || [])) out.add(f);
      for (const rect of (this.rectDeps[sheet] || [])) {
        if (r >= rect.r1 && r <= rect.r2 && c >= rect.c1 && c <= rect.c2) out.add(rect.key);
      }
      return out;
    }
    affectedFrom(changedKeys) {
      const affected = new Set();
      const queue = [];
      for (const k of changedKeys) {
        for (const f of this.dependentsOf(parseKey(k).sheet, parseKey(k).row, parseKey(k).col)) { if (!affected.has(f)) { affected.add(f); queue.push(f); } }
      }
      while (queue.length) {
        const k = queue.shift();
        for (const f of (this.fdep.get(k) || [])) if (!affected.has(f)) { affected.add(f); queue.push(f); }
      }
      return affected;
    }
    recompute(changedKeys) {
      const affected = this.affectedFrom(changedKeys);
      const before = this.evaluations;
      // 순환/순서가 바뀌었을 수 있으므로 그래프 순서 재계산 (평가 횟수에는 포함하지 않음)
      const { order, circ } = this.buildOrder();
      for (const k of changedKeys) this.values.delete(k);
      for (const k of affected) { this.values.delete(k); for (const [sk, sp] of [...this.spills]) if (sp.from === k) this.spills.delete(sk); }
      for (const k of this.circ) {
        if (!affected.has(k)) continue;
        const node = this.formulas.get(k);
        this.values.set(k, E(CO.CIRC, `${cellName(node.row, node.col)}의 수식이 순환 참조에 포함되어 있습니다.`));
      }
      for (const k of order) {
        if (!affected.has(k)) continue;
        const node = this.formulas.get(k);
        const v = this.evaluateNode(node);
        this.values.set(k, v);
        this.applySpill(node, v);
      }
      this.diagnostics = this.diagnostics.filter(d => !(affected.has(keyOf(d.sheet, d.row, d.col))));
      for (const k of affected) {
        const v = this.values.get(k);
        if (isErr(v)) { const node = this.formulas.get(k); if (node) this.diagnostics.push({ level: 'error', kind: v.code === CO.CIRC ? 'circular' : 'formula', sheet: node.sheet, cell: cellName(node.row, node.col), row: node.row, col: node.col, message: `${cellName(node.row, node.col)}: ${v.code}${v.message ? ' — ' + v.message : ''}` }); }
      }
      this._spillCleanup();
      return { evaluations: this.evaluations - before, affected: affected.size };
    }
    setLiteral(sheet, r, c, value, raw) {
      const sh = this.model.book.sheetByName[sheet];
      if (!sh) throw new Error(`시트 "${sheet}"이(가) 없습니다.`);
      const k = keyOf(sheet, r, c);
      const prev = sh.cells.get(r + ',' + c);
      if (prev) { prev.value = value; prev.raw = raw == null ? prev.raw : raw; prev.kind = 'value'; }
      else sh.cells.set(r + ',' + c, { r, c, raw: raw == null ? '' : raw, value, kind: 'value' });
      if (this.formulas.has(k)) { this.unlinkNode(k); this.formulas.delete(k); this.values.delete(k); }
      sh.maxRow = Math.max(sh.maxRow, r); sh.maxCol = Math.max(sh.maxCol, c);
      return this.recompute([k]);
    }
    setFormula(sheet, r, c, src) {
      const sh = this.model.book.sheetByName[sheet];
      if (!sh) throw new Error(`시트 "${sheet}"이(가) 없습니다.`);
      const k = keyOf(sheet, r, c);
      this.unlinkNode(k); this.formulas.delete(k);
      const cell = sh.cells.get(r + ',' + c) || { r, c, span: null };
      cell.raw = src; cell.kind = 'formula'; sh.cells.set(r + ',' + c, cell);
      this.addFormulaNode(sheet, r, c, src, cell);
      this.link();
      return this.recompute([k]);
    }
    evalExpr(expr, sheet, cell) {
      const node = { key: keyOf(sheet, (cell && cell.row) || 1, (cell && cell.col) || 1), sheet, row: (cell && cell.row) || 1, col: (cell && cell.col) || 1 };
      const src = String(expr).startsWith('=') ? expr : '=' + expr;
      let ast = null;
      try { ast = P.parse(src).ast; } catch (e) { return { value: E(CO.VALUE, e.message), parseError: e.message }; }
      node.ast = ast;
      return { value: EV.evaluate(ast, this.ctxFor(node)) };
    }
    /** 표시용 문자열 */
    display(sheet, r, c) {
      const v = this.cellValue(sheet, r, c);
      return V.display(v);
    }
    cell(sheet, r, c) {
      const sh = this.model.book.sheetByName[sheet];
      return sh ? sh.cells.get(r + ',' + c) : null;
    }
    errorCount() { return this.diagnostics.filter(d => d.level === 'error').length; }
  }

  function cellName(r, c) { return R.numToCol(c) + r; }

  return { SheetBook, keyOf, parseKey, cellName };
});
