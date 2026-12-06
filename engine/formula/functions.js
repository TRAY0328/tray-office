/*
 * 코셀 수식 · 함수 라이브러리 (§4.3, 약 120개)
 *   각 함수: (args, ctx) => 값.  오류값은 그대로 전파합니다. eval/new Function 없음.
 *   IF/IFS/IFERROR/IFNA/SWITCH/AND/OR 는 evaluator 가 지연 평가합니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./values.js'), require('./refs.js'), require('../format.js'));
  else root.TrayFunctions = factory(root.TrayValues, root.TrayRefs, root.TrayFormat);
})(typeof self !== 'undefined' ? self : this, function (V, R, F) {
  'use strict';
  const E = V.err, CO = V.CODES, isErr = V.isErr, flat = V.flatten, num = V.toNumber, scalar = V.scalar;

  const FUNCS = {};
  const def = (names, fn, meta) => { String(names).split(' ').forEach(n => { FUNCS[n] = { fn, meta: meta || {} }; }); };
  const errIn = args => { for (const a of args) if (isErr(a)) return a; return null; };
  const nums = args => V.numbers(args);
  const firstErr = v => isErr(v) ? v : null;

  // ───────── 수학/통계 ─────────
  def('SUM', (args) => {
    const ns = nums(args); if (isErr(ns)) return ns;
    return ns.reduce((a, b) => a + b, 0);
  }, { sig: 'SUM(값1, [값2], …)', desc: '숫자를 모두 더합니다. 범위를 넣을 수 있습니다.' });
  def('PRODUCT', (args) => { const ns = nums(args); if (isErr(ns)) return ns; return ns.length ? ns.reduce((a, b) => a * b, 1) : 0; });
  def('SUMPRODUCT', (args) => {
    const arrs = args.map(a => Array.isArray(a) ? a : [[a]]);
    const h = Math.max(...arrs.map(a => a.length));
    let sum = 0;
    for (let r = 0; r < h; r++) {
      const w = Math.max(...arrs.map(a => (a[r] || []).length));
      for (let c = 0; c < w; c++) {
        let p = 1;
        for (const a of arrs) { const x = num((a[r] || [])[c]); if (isErr(x)) return x; p *= x; }
        sum += p;
      }
    }
    return sum;
  });
  const stat = (args, pick) => { const ns = nums(args); if (isErr(ns)) return ns; return ns.length ? pick(ns) : E(CO.DIV0); };
  def('AVERAGE', (args) => stat(args, ns => ns.reduce((a, b) => a + b, 0) / ns.length));
  def('COUNT', (args) => { let n = 0; for (const v of flat(args)) if (!isErr(v) && typeof v === 'number') n++; else if (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) { /* 엑셀은 범위의 숫자 문자열을 세지 않음 */ } return n; });
  def('COUNTA', (args) => flat(args).filter(v => !(v === null || v === undefined || v === '')).length);
  def('COUNTBLANK', (args) => flat(args).filter(v => v === null || v === undefined || v === '').length);
  def('MIN', (args) => stat(args, ns => Math.min(...ns)));
  def('MAX', (args) => stat(args, ns => Math.max(...ns)));
  def('MEDIAN', (args) => stat(args, ns => { const s = ns.slice().sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }));
  def('MODE', (args) => {
    const ns = nums(args); if (isErr(ns)) return ns;
    if (!ns.length) return E(CO.NA);
    const m = new Map(); ns.forEach(n => m.set(n, (m.get(n) || 0) + 1));
    let best = null, bc = 1;
    for (const [k, c] of m) if (c > bc) { best = k; bc = c; }
    return best == null ? E(CO.NA) : best;
  });
  const variance = (ns, sample) => {
    const mean = ns.reduce((a, b) => a + b, 0) / ns.length;
    const ss = ns.reduce((a, b) => a + (b - mean) * (b - mean), 0);
    const d = ns.length - (sample ? 1 : 0);
    return d > 0 ? ss / d : E(CO.DIV0);
  };
  def('STDEV STDEV.S', (args) => { const ns = nums(args); if (isErr(ns)) return ns; if (ns.length < 2) return E(CO.DIV0); const v = variance(ns, true); return isErr(v) ? v : Math.sqrt(v); });
  def('STDEVP STDEV.P', (args) => { const ns = nums(args); if (isErr(ns)) return ns; if (!ns.length) return E(CO.DIV0); const v = variance(ns, false); return isErr(v) ? v : Math.sqrt(v); });
  def('VAR VAR.S', (args) => { const ns = nums(args); if (isErr(ns)) return ns; return ns.length < 2 ? E(CO.DIV0) : variance(ns, true); });
  def('VARP VAR.P', (args) => { const ns = nums(args); if (isErr(ns)) return ns; return ns.length ? variance(ns, false) : E(CO.DIV0); });
  def('LARGE', (args) => { const ns = nums([args[0]]); if (isErr(ns)) return ns; const k = num(args[1]); if (isErr(k)) return k; const s = ns.slice().sort((a, b) => b - a); return (k >= 1 && k <= s.length) ? s[k - 1] : E(CO.NUM); });
  def('SMALL', (args) => { const ns = nums([args[0]]); if (isErr(ns)) return ns; const k = num(args[1]); if (isErr(k)) return k; const s = ns.slice().sort((a, b) => a - b); return (k >= 1 && k <= s.length) ? s[k - 1] : E(CO.NUM); });
  def('RANK', (args) => {
    const x = num(args[0]); if (isErr(x)) return x;
    const ns = nums([args[1]]); if (isErr(ns)) return ns;
    const asc = args[2] != null && num(args[2]) !== 0;
    const s = ns.slice().sort((a, b) => asc ? a - b : b - a);
    const i = s.indexOf(x); return i < 0 ? E(CO.NA) : i + 1;
  });
  def('ROUND', (args) => { const x = num(args[0]), d = num(args[1] == null ? 0 : args[1]); if (isErr(x)) return x; if (isErr(d)) return d; const f = Math.pow(10, d); return Math.round((x * f) + (x >= 0 ? 1e-9 : -1e-9)) / f; });
  def('ROUNDUP', (args) => { const x = num(args[0]), d = num(args[1] == null ? 0 : args[1]); if (isErr(x)) return x; if (isErr(d)) return d; const f = Math.pow(10, d); return (x >= 0 ? Math.ceil(Math.abs(x) * f - 1e-9) : -Math.ceil(Math.abs(x) * f - 1e-9)) / f; });
  def('ROUNDDOWN', (args) => { const x = num(args[0]), d = num(args[1] == null ? 0 : args[1]); if (isErr(x)) return x; if (isErr(d)) return d; const f = Math.pow(10, d); return (x >= 0 ? Math.floor(Math.abs(x) * f + 1e-9) : -Math.floor(Math.abs(x) * f + 1e-9)) / f; });
  def('INT', (args) => { const x = num(args[0]); return isErr(x) ? x : Math.floor(x); });
  def('MOD', (args) => { const a = num(args[0]), b = num(args[1]); if (isErr(a)) return a; if (isErr(b)) return b; if (b === 0) return E(CO.DIV0); return a - b * Math.floor(a / b); });
  def('ABS', (args) => { const x = num(args[0]); return isErr(x) ? x : Math.abs(x); });
  def('POWER', (args) => { const a = num(args[0]), b = num(args[1]); if (isErr(a)) return a; if (isErr(b)) return b; const r = Math.pow(a, b); return isFinite(r) ? r : E(CO.NUM); });
  def('SQRT', (args) => { const x = num(args[0]); if (isErr(x)) return x; return x < 0 ? E(CO.NUM) : Math.sqrt(x); });
  def('CEILING', (args) => { const x = num(args[0]), s = args[1] == null ? 1 : num(args[1]); if (isErr(x)) return x; if (isErr(s)) return s; if (s === 0) return 0; return Math.ceil(x / s) * s; });
  def('FLOOR', (args) => { const x = num(args[0]), s = args[1] == null ? 1 : num(args[1]); if (isErr(x)) return x; if (isErr(s)) return s; if (s === 0) return 0; return Math.floor(x / s) * s; });
  def('RAND', (args, ctx) => (ctx && ctx.rand ? ctx.rand() : Math.random()));
  def('RANDBETWEEN', (args, ctx) => { const a = num(args[0]), b = num(args[1]); if (isErr(a)) return a; if (isErr(b)) return b; const lo = Math.ceil(Math.min(a, b)), hi = Math.floor(Math.max(a, b)); return lo + Math.floor((ctx && ctx.rand ? ctx.rand() : Math.random()) * (hi - lo + 1)); });
  def('SIGN', (args) => { const x = num(args[0]); return isErr(x) ? x : Math.sign(x); });
  def('LN', (args) => { const x = num(args[0]); if (isErr(x)) return x; return x <= 0 ? E(CO.NUM) : Math.log(x); });
  def('LOG', (args) => { const x = num(args[0]), b = args[1] == null ? 10 : num(args[1]); if (isErr(x)) return x; if (isErr(b)) return b; return x <= 0 || b <= 0 ? E(CO.NUM) : Math.log(x) / Math.log(b); });
  def('EXP', (args) => { const x = num(args[0]); return isErr(x) ? x : Math.exp(x); });
  def('PI', () => Math.PI);

  // 조건부 집계
  function critIterate(range, crit, fn) {
    if (!Array.isArray(range)) range = [[range]];
    const c = V.parseCriteria(crit);
    if (isErr(c)) return c;
    let acc = 0;
    for (const row of range) for (const cell of row) { const m = V.matches(cell, crit); if (isErr(m)) return m; if (m) acc = fn(acc, cell); }
    return acc;
  }
  const sumRangeAt = (range, sumRange, idx) => {
    if (!sumRange) return idx.cell;
    const sr = Array.isArray(sumRange) ? sumRange : [[sumRange]];
    const r = Math.floor(idx.i / (range[0] ? range[0].length : 1));
    const c = idx.i % (range[0] ? range[0].length : 1);
    return (sr[r] || [])[c] == null ? null : (sr[r] || [])[c];
  };
  function iterate2(range, cb) {
    if (!Array.isArray(range)) range = [[range]];
    let i = 0;
    for (const row of range) for (const cell of row) cb(cell, i++, row);
  }
  def('SUMIF', (args) => {
    const range = Array.isArray(args[0]) ? args[0] : [[args[0]]];
    const sumRange = args[2] != null ? (Array.isArray(args[2]) ? args[2] : [[args[2]]]) : null;
    let total = 0, i = 0;
    let bad = null;
    iterate2(range, (cell, idx) => { if (bad) return; const m = V.matches(cell, args[1]); if (isErr(m)) { bad = m; return; } if (!m) return; const target = sumRange ? ((sumRange[Math.floor(idx / range[0].length)] || [])[idx % range[0].length]) : cell; const n = num(target); if (isErr(n)) { if (typeof target === 'string') return; bad = n; return; } total += n; i++; });
    return bad || total;
  });
  def('COUNTIF', (args) => critIterate(args[0], args[1], (a) => a + 1));
  def('AVERAGEIF', (args) => {
    const range = Array.isArray(args[0]) ? args[0] : [[args[0]]];
    const avgRange = args[2] != null ? (Array.isArray(args[2]) ? args[2] : [[args[2]]]) : null;
    let sum = 0, n = 0, bad = null;
    iterate2(range, (cell, idx) => { if (bad) return; const m = V.matches(cell, args[1]); if (isErr(m)) { bad = m; return; } if (!m) return; const target = avgRange ? ((avgRange[Math.floor(idx / range[0].length)] || [])[idx % range[0].length]) : cell; const x = num(target); if (isErr(x)) return; sum += x; n++; });
    if (bad) return bad;
    return n ? sum / n : E(CO.DIV0);
  });
  function multiCriteria(fn) {
    return (args) => {
      const range = Array.isArray(args[0]) ? args[0] : [[args[0]]];
      const pairs = [];
      for (let i = 1; i + 1 < args.length; i += 2) pairs.push([args[i], args[i + 1]]);
      let acc = fn === 'sum' ? 0 : fn === 'count' ? 0 : fn === 'min' ? Infinity : -Infinity;
      let any = false, bad = null;
      const w = range[0] ? range[0].length : 1;
      let idx = 0;
      iterate2(range, (cell) => {
        if (bad) return;
        const r = Math.floor(idx / w), c = idx % w; idx++;
        for (const [rng, crit] of pairs) {
          const rr = Array.isArray(rng) ? rng : [[rng]];
          const target = (rr[r] || [])[c] == null ? null : (rr[r] || [])[c];
          const m = V.matches(target, crit);
          if (isErr(m)) { bad = m; return; }
          if (!m) return;
        }
        const n = num(cell);
        if (isErr(n)) return;
        any = true;
        if (fn === 'sum') acc += n; else if (fn === 'count') acc++; else if (fn === 'min') acc = Math.min(acc, n); else acc = Math.max(acc, n);
      });
      if (bad) return bad;
      if (fn === 'count') return acc;
      return any ? acc : (fn === 'sum' ? 0 : E(CO.NA));
    };
  }
  def('SUMIFS', multiCriteria('sum'));
  def('COUNTIFS', (args) => {
    const range = Array.isArray(args[0]) ? args[0] : [[args[0]]];
    const pairs = [];
    for (let i = 0; i + 1 < args.length; i += 2) pairs.push([args[i], args[i + 1]]);
    const w = range[0] ? range[0].length : 1;
    let count = 0, bad = null;
    for (let idx = 0; idx < range.length * w; idx++) {
      const r = Math.floor(idx / w), c = idx % w;
      let ok = true;
      for (const [rng, crit] of pairs) {
        const rr = Array.isArray(rng) ? rng : [[rng]];
        const m = V.matches((rr[r] || [])[c], crit);
        if (isErr(m)) { bad = m; ok = false; break; }
        if (!m) { ok = false; break; }
      }
      if (bad) break;
      if (ok) count++;
    }
    return bad || count;
  });
  def('AVERAGEIFS', (args) => {
    const range = Array.isArray(args[0]) ? args[0] : [[args[0]]];
    const pairs = [];
    for (let i = 1; i + 1 < args.length; i += 2) pairs.push([args[i], args[i + 1]]);
    let sum = 0, n = 0, bad = null, idx = 0;
    const w = range[0] ? range[0].length : 1;
    iterate2(range, (cell) => {
      if (bad) return;
      const r = Math.floor(idx / w), c = idx % w; idx++;
      for (const [rng, crit] of pairs) {
        const rr = Array.isArray(rng) ? rng : [[rng]];
        const m = V.matches((rr[r] || [])[c], crit);
        if (isErr(m)) { bad = m; return; }
        if (!m) return;
      }
      const x = num(cell); if (isErr(x)) return; sum += x; n++;
    });
    if (bad) return bad;
    return n ? sum / n : E(CO.DIV0);
  });
  def('MINIFS', multiCriteria('min'));
  def('MAXIFS', multiCriteria('max'));

  // ───────── 논리 (IF 계열은 evaluator 지연 평가) ─────────
  def('IF', (a) => a[0]);
  def('IFS', (a) => a[0]);
  def('IFERROR', (a) => a[0]);
  def('IFNA', (a) => a[0]);
  def('AND', (a) => { const vs = flat(a); for (const v of vs) { const b = V.toBool(v); if (isErr(b)) return b; if (!b) return false; } return true; });
  def('OR', (a) => { const vs = flat(a); for (const v of vs) { const b = V.toBool(v); if (isErr(b)) return b; if (b) return true; } return false; });
  def('NOT', (a) => { const b = V.toBool(a[0]); return isErr(b) ? b : !b; });
  def('XOR', (a) => { let t = 0; for (const v of flat(a)) { const b = V.toBool(v); if (isErr(b)) return b; if (b) t++; } return t % 2 === 1; });
  def('SWITCH', (a) => a[0]);
  def('TRUE', () => true);
  def('FALSE', () => false);

  // ───────── 조회 ─────────
  const asGrid = v => Array.isArray(v) ? v : [[v]];
  function lkEqual(a, b) {
    if (typeof a === 'string' && /[*?]/.test(String(b))) return V.matches(a, b);
    return V.compare(a, b) === 0;
  }
  def('VLOOKUP', (args) => {
    const key = scalar(args[0]); const tbl = asGrid(args[1]);
    const ci = num(args[2]); if (isErr(ci)) return ci;
    const approx = args[3] == null ? true : !!V.toBool(args[3]);
    if (ci < 1) return E(CO.REF);
    if (approx) {
      let best = -1;
      for (let r = 0; r < tbl.length; r++) { const c = V.compare((tbl[r] || [])[0], key); if (isErr(c)) continue; if (c <= 0) best = r; else break; }
      return best < 0 ? E(CO.NA) : ((tbl[best] || [])[ci - 1] == null ? null : tbl[best][ci - 1]);
    }
    for (let r = 0; r < tbl.length; r++) { const m = V.matches((tbl[r] || [])[0], typeof key === 'string' && /[*?]/.test(key) ? key : key); if (isErr(m)) return m; if (m) return (tbl[r] || [])[ci - 1] == null ? null : tbl[r][ci - 1]; }
    return E(CO.NA);
  });
  def('HLOOKUP', (args) => {
    const key = scalar(args[0]); const tbl = asGrid(args[1]);
    const ri = num(args[2]); if (isErr(ri)) return ri;
    if (!tbl.length || ri < 1) return E(CO.REF);
    const width = tbl[0].length;
    for (let c = 0; c < width; c++) { const m = V.matches(tbl[0][c], key); if (isErr(m)) return m; if (m) return (tbl[ri - 1] || [])[c] == null ? null : tbl[ri - 1][c]; }
    return E(CO.NA);
  });
  def('XLOOKUP', (args) => {
    const key = scalar(args[0]);
    const look = asGrid(args[1]), ret = asGrid(args[2]);
    const nf = args[3], mode = args[4] == null ? 0 : num(args[4]);
    const lookFlat = look.length > 1 && look[0].length > 1 ? look[0] : flat(look);
    const retFlat = ret.length === lookFlat.length && ret[0] && ret[0].length === 1 ? ret.map(r => r[0]) : flat(ret);
    for (let i = 0; i < lookFlat.length; i++) {
      const m = V.matches(lookFlat[i], typeof key === 'string' && /[*?]/.test(key) ? key : key);
      if (isErr(m)) return m;
      if (m) return retFlat[i] == null ? null : retFlat[i];
    }
    return nf != null ? nf : E(CO.NA);
  });
  def('INDEX', (args) => {
    const grid = asGrid(args[0]);
    const r = num(args[1] == null ? 0 : args[1]);
    if (isErr(r)) return r;
    if (args.length < 3) {
      if (grid.length === 1) { const c = r; return grid[0][c - 1] == null ? E(CO.REF) : grid[0][c - 1]; }
      if (grid[0] && grid[0].length === 1) return grid[r - 1] ? grid[r - 1][0] : E(CO.REF);
      return grid[r - 1] || E(CO.REF);
    }
    const c = num(args[2]);
    if (isErr(c)) return c;
    if (r === 0 && c === 0) return grid;
    if (r === 0) return grid.map(row => [row[c - 1] == null ? null : row[c - 1]]);
    if (c === 0) return [grid[r - 1] || []];
    const row = grid[r - 1];
    if (!row || row[c - 1] === undefined) return E(CO.REF);
    return row[c - 1];
  });
  def('MATCH', (args) => {
    const key = scalar(args[0]);
    const arr = flat(args[1]);
    const type = args[2] == null ? 1 : num(args[2]);
    if (type === 0) {
      for (let i = 0; i < arr.length; i++) { const m = V.matches(arr[i], key); if (isErr(m)) return m; if (m) return i + 1; }
      return E(CO.NA);
    }
    let best = -1;
    for (let i = 0; i < arr.length; i++) { const c = V.compare(arr[i], key); if (isErr(c)) return c; if (type > 0 && c <= 0) best = i; if (type < 0 && c >= 0) best = i; }
    return best < 0 ? E(CO.NA) : best + 1;
  });
  def('CHOOSE', (args) => { const i = num(args[0]); if (isErr(i)) return i; return args[i] == null ? E(CO.VALUE) : args[i]; });
  def('ROW', (args, ctx, astArgs) => {
    if (!args.length) return ctx && ctx.cell ? ctx.cell.row : E(CO.NA);
    const rg = args[0] && args[0].__range;
    if (rg) return rg.r1;
    const n = astArgs && astArgs[0];
    if (n && n.type === 'ref') return n.row;
    return E(CO.VALUE);
  });
  def('COLUMN', (args, ctx, astArgs) => {
    if (!args.length) return ctx && ctx.cell ? ctx.cell.col : E(CO.NA);
    const rg = args[0] && args[0].__range;
    if (rg) return rg.c1;
    const n = astArgs && astArgs[0];
    if (n && n.type === 'ref') return n.col;
    return E(CO.VALUE);
  });
  def('ROWS', (args) => { const g = asGrid(args[0]); return g.length; });
  def('COLUMNS', (args) => { const g = asGrid(args[0]); return g[0] ? g[0].length : 0; });
  def('OFFSET', (args, ctx, astArgs) => {
    let base = args[0] && args[0].__range;
    const node = astArgs && astArgs[0];
    if (!base && node) {
      if (node.type === 'ref') base = { sheet: node.sheet || ctx.sheet, r1: node.row, c1: node.col, r2: node.row, c2: node.col };
      else if (node.type === 'range') base = { sheet: node.sheet || ctx.sheet, r1: node.r1, c1: node.c1, r2: node.r2, c2: node.c2 };
    }
    if (!base) return E(CO.REF);
    const dr = num(args[1]), dc = num(args[2]);
    if (isErr(dr)) return dr; if (isErr(dc)) return dc;
    const h = args[3] == null ? (base.r2 - base.r1 + 1) : num(args[3]);
    const w = args[4] == null ? (base.c2 - base.c1 + 1) : num(args[4]);
    if (isErr(h)) return h; if (isErr(w)) return w;
    const r1 = base.r1 + dr, c1 = base.c1 + dc;
    if (r1 < 1 || c1 < 1 || h < 1 || w < 1) return E(CO.REF);
    if (h === 1 && w === 1) return ctx.getCell(base.sheet, r1, c1);
    return ctx.getRange(base.sheet, r1, c1, r1 + h - 1, c1 + w - 1);
  });
  def('INDIRECT', (args, ctx) => {
    const text = V.toText(args[0]);
    const parts = R.splitSheet(text);
    if (!R.parseRange(parts.ref)) return E(CO.REF);
    if (parts.sheet && !ctx.hasSheet(parts.sheet)) return E(CO.REF);
    const rg = R.parseRange(parts.ref);
    if (rg.r1 === rg.r2 && rg.c1 === rg.c2) return ctx.getCell(parts.sheet || ctx.sheet, rg.r1, rg.c1);
    return ctx.getRange(parts.sheet || ctx.sheet, rg.r1, rg.c1, rg.r2, rg.c2);
  });

  // ───────── 텍스트 ─────────
  const txt = v => V.toText(v);
  def('CONCAT CONCATENATE', (args) => { let s = ''; for (const v of flat(args)) { if (isErr(v)) return v; if (v !== null && v !== undefined) s += txt(v); } return s; });
  def('TEXTJOIN', (args) => {
    const d = txt(args[0]); const ignore = V.toBool(args[1]);
    const parts = []; for (const v of flat(args.slice(2))) { if (isErr(v)) return v; if (v === null || v === '') { if (!ignore) parts.push(''); continue; } parts.push(txt(v)); }
    return parts.join(d);
  });
  def('LEFT', (args) => { const s = txt(args[0]); const n = args[1] == null ? 1 : num(args[1]); return isErr(n) ? n : s.slice(0, Math.max(0, n)); });
  def('RIGHT', (args) => { const s = txt(args[0]); const n = args[1] == null ? 1 : num(args[1]); return isErr(n) ? n : (n <= 0 ? '' : s.slice(-n)); });
  def('MID', (args) => { const s = txt(args[0]); const st = num(args[1]), n = num(args[2]); if (isErr(st)) return st; if (isErr(n)) return n; return s.substr(Math.max(0, st - 1), Math.max(0, n)); });
  def('LEN', (args) => txt(args[0]).length);
  def('FIND', (args) => { const f = txt(args[0]), w = txt(args[1]); const st = args[2] == null ? 1 : num(args[2]); if (isErr(st)) return st; const i = w.indexOf(f, st - 1); return i < 0 ? E(CO.VALUE) : i + 1; });
  def('SEARCH', (args) => { const f = txt(args[0]).toLowerCase(), w = txt(args[1]).toLowerCase(); const st = args[2] == null ? 1 : num(args[2]); if (isErr(st)) return st; const i = w.indexOf(f, st - 1); return i < 0 ? E(CO.VALUE) : i + 1; });
  def('SUBSTITUTE', (args) => { const s = txt(args[0]), a = txt(args[1]), b = txt(args[2]); if (args[3] == null) return a === '' ? s : s.split(a).join(b); const n = num(args[3]); if (isErr(n)) return n; let i = 0; return s.replace(new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), m => (++i === n ? b : m)); });
  def('REPLACE', (args) => { const s = txt(args[0]); const st = num(args[1]), n = num(args[2]); const rep = txt(args[3]); if (isErr(st)) return st; if (isErr(n)) return n; return s.slice(0, st - 1) + rep + s.slice(st - 1 + n); });
  def('UPPER', (args) => txt(args[0]).toUpperCase());
  def('LOWER', (args) => txt(args[0]).toLowerCase());
  def('PROPER', (args) => txt(args[0]).toLowerCase().replace(/\b\p{L}/gu, m => m.toUpperCase()));
  def('TRIM', (args) => { txt(args[0]); return String(args[0] == null ? '' : args[0]).trim().replace(/ +/g, ' '); });
  def('TEXT', (args) => { const v = args[0]; if (isErr(v)) return v; return F.text(v, txt(args[1])); });
  def('VALUE', (args) => { const v = args[0]; if (typeof v === 'number') return v; const n = Number(String(v == null ? '' : v).replace(/[,\s₩$%]/g, '')); return isNaN(n) || String(v).trim() === '' ? E(CO.VALUE) : n; });
  def('REPT', (args) => { const n = num(args[1]); if (isErr(n)) return n; return txt(args[0]).repeat(Math.max(0, Math.floor(n))); });
  def('EXACT', (args) => txt(args[0]) === txt(args[1]));
  def('CLEAN', (args) => txt(args[0]).replace(/[\u0000-\u001F\u007F]/g, ''));

  // ───────── 날짜 ─────────
  def('TODAY', (args, ctx) => F.toSerial(ctx && ctx.now ? ctx.now : new Date()));
  def('NOW', (args, ctx) => { const d = ctx && ctx.now ? ctx.now : new Date(); return F.toSerial(d) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400; });
  def('DATE', (args) => { const y = num(args[0]), m = num(args[1]), d = num(args[2]); if (isErr(y)) return y; if (isErr(m)) return m; if (isErr(d)) return d; const dt = new Date(Date.UTC(y, m - 1, d)); return F.toSerial(dt); });
  def('DATEVALUE', (args) => { const m = /^(\d{4})[-./년\s]+(\d{1,2})[-./월\s]+(\d{1,2})/.exec(txt(args[0])); return m ? F.toSerial(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))) : E(CO.VALUE); });
  def('TIMEVALUE', (args) => { const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(txt(args[0])); return m ? ((+m[1]) * 3600 + (+m[2]) * 60 + (+(m[3] || 0))) / 86400 : E(CO.VALUE); });
  def('YEAR', (args) => { const d = F.fromSerial(num(args[0])); return isNaN(d.getTime()) ? E(CO.NUM) : d.getFullYear(); });
  def('MONTH', (args) => { const d = F.fromSerial(num(args[0])); return isNaN(d.getTime()) ? E(CO.NUM) : d.getMonth() + 1; });
  def('DAY', (args) => { const d = F.fromSerial(num(args[0])); return isNaN(d.getTime()) ? E(CO.NUM) : d.getDate(); });
  def('HOUR', (args) => { const n = num(args[0]); if (isErr(n)) return n; return Math.floor((n - Math.floor(n)) * 24 + 1e-9) % 24; });
  def('MINUTE', (args) => { const n = num(args[0]); if (isErr(n)) return n; return Math.floor((n * 1440) + 1e-9) % 60; });
  def('SECOND', (args) => { const n = num(args[0]); if (isErr(n)) return n; return Math.round(n * 86400) % 60; });
  def('WEEKDAY', (args) => { const n = num(args[0]); const type = args[1] == null ? 1 : num(args[1]); if (isErr(n)) return n; const d = F.fromSerial(n); const w = d.getDay(); if (type === 1) return w + 1; if (type === 2) return w === 0 ? 7 : w; if (type === 3) return w === 0 ? 6 : w - 1; return w + 1; });
  def('EDATE', (args) => {
    const d = F.fromSerial(num(args[0])); const m = num(args[1]);
    if (isNaN(d.getTime())) return E(CO.NUM);
    if (isErr(m)) return m;
    const target = new Date(d.getFullYear(), d.getMonth() + m, 1);
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    return F.toSerial(new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), last)));
  });
  def('EOMONTH', (args) => { const d = F.fromSerial(num(args[0])); const m = num(args[1]); if (isNaN(d.getTime())) return E(CO.NUM); if (isErr(m)) return m; return F.toSerial(new Date(d.getFullYear(), d.getMonth() + m + 1, 0)); });
  def('DATEDIF', (args) => {
    const a = F.fromSerial(num(args[0])), b = F.fromSerial(num(args[1])); const u = txt(args[2]).toUpperCase();
    if (isNaN(a.getTime()) || isNaN(b.getTime())) return E(CO.NUM);
    if (b < a) return E(CO.NUM);
    const y = b.getFullYear() - a.getFullYear(); const m = b.getMonth() - a.getMonth(); const d = b.getDate() - a.getDate();
    switch (u) {
      case 'Y': return y - (m < 0 || (m === 0 && d < 0) ? 1 : 0);
      case 'M': return y * 12 + m - (d < 0 ? 1 : 0);
      case 'D': return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
      case 'YM': { const mm = (m - (d < 0 ? 1 : 0) + 12) % 12; return mm; }
      case 'MD': { let dd = d; if (dd < 0) { const prev = new Date(b.getFullYear(), b.getMonth(), 0); dd += prev.getDate(); } return dd; }
      case 'YD': { let days = Math.abs(Math.round((Date.UTC(2008, b.getMonth(), b.getDate()) - Date.UTC(2008, a.getMonth(), a.getDate())) / 86400000)); return days; }
    }
    return E(CO.NUM);
  });
  def('DAYS', (args) => { const b = num(args[0]), a = num(args[1]); if (isErr(b)) return b; if (isErr(a)) return a; return b - a; });
  def('NETWORKDAYS', (args) => {
    const s = num(args[0]), e = num(args[1]); if (isErr(s)) return s; if (isErr(e)) return e;
    const hol = new Set(flat(args.slice(2)).map(v => num(v)).filter(v => !isErr(v)));
    let n = 0; const dir = s <= e ? 1 : -1;
    for (let d = s; dir > 0 ? d <= e : d >= e; d += dir) { const w = F.fromSerial(d).getDay(); if (w !== 0 && w !== 6 && !hol.has(d)) n += dir; }
    return n;
  });

  // ───────── 재무 ─────────
  def('PMT', (args) => {
    const rate = num(args[0]), nper = num(args[1]), pv = num(args[2]);
    const fv = args[3] == null ? 0 : num(args[3]), type = args[4] == null ? 0 : num(args[4]);
    if ([rate, nper, pv, fv, type].some(isErr)) return [rate, nper, pv, fv, type].find(isErr);
    if (nper === 0) return E(CO.NUM);
    if (rate === 0) return -(pv + fv) / nper;
    const pmt = -(pv * Math.pow(1 + rate, nper) + fv) * rate / ((1 + rate * type) * (Math.pow(1 + rate, nper) - 1));
    return pmt;
  });
  def('FV', (args) => {
    const rate = num(args[0]), nper = num(args[1]), pmt = num(args[2]);
    const pv = args[3] == null ? 0 : num(args[3]), type = args[4] == null ? 0 : num(args[4]);
    if ([rate, nper, pmt, pv, type].some(isErr)) return [rate, nper, pmt, pv, type].find(isErr);
    if (rate === 0) return -(pv + pmt * nper);
    return -(pv * Math.pow(1 + rate, nper) + pmt * (1 + rate * type) * (Math.pow(1 + rate, nper) - 1) / rate);
  });
  def('PV', (args) => {
    const rate = num(args[0]), nper = num(args[1]), pmt = num(args[2]);
    const fv = args[3] == null ? 0 : num(args[3]), type = args[4] == null ? 0 : num(args[4]);
    if ([rate, nper, pmt, fv, type].some(isErr)) return [rate, nper, pmt, fv, type].find(isErr);
    if (rate === 0) return -(fv + pmt * nper);
    return -(fv + pmt * (1 + rate * type) * (Math.pow(1 + rate, nper) - 1) / rate) / Math.pow(1 + rate, nper);
  });
  def('NPV', (args) => { const rate = num(args[0]); if (isErr(rate)) return rate; const ns = nums(args.slice(1)); if (isErr(ns)) return ns; return ns.reduce((a, v, i) => a + v / Math.pow(1 + rate, i + 1), 0); });
  function irrOf(vals, guess) {
    const npv = r => vals.reduce((a, v, i) => a + v / Math.pow(1 + r, i), 0);
    let lo = -0.9999, hi = 10, fLo = npv(lo), fHi = npv(hi);
    if (fLo * fHi > 0) {
      // guess 주변 스캔
      let g = guess || 0.1;
      for (let k = 0; k < 100; k++) { const f = npv(g), d = (npv(g + 1e-6) - f) / 1e-6; if (!isFinite(f) || Math.abs(d) < 1e-12) break; const ng = g - f / d; if (!isFinite(ng)) break; if (Math.abs(ng - g) < 1e-9) return ng; g = ng; }
      return null;
    }
    for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2, f = npv(mid); if (Math.abs(f) < 1e-9) return mid; if (fLo * f < 0) { hi = mid; fHi = f; } else { lo = mid; fLo = f; } }
    return (lo + hi) / 2;
  }
  def('IRR', (args) => { const vals = nums([args[0]]); if (isErr(vals)) return vals; const g = args[1] == null ? 0.1 : num(args[1]); if (isErr(g)) return g; const r = irrOf(vals, g); return r == null ? E(CO.NUM) : r; });
  def('RATE', (args) => {
    const nper = num(args[0]), pmt = num(args[1]), pv = num(args[2]);
    const fv = args[3] == null ? 0 : num(args[3]), type = args[4] == null ? 0 : num(args[4]), guess = args[5] == null ? 0.1 : num(args[5]);
    if ([nper, pmt, pv, fv, type, guess].some(isErr)) return [nper, pmt, pv, fv, type, guess].find(isErr);
    const f = r => r === 0 ? pv + pmt * nper + fv : pv * Math.pow(1 + r, nper) + pmt * (1 + r * type) * (Math.pow(1 + r, nper) - 1) / r + fv;
    let lo = -0.9999, hi = 10, flo = f(lo), fhi = f(hi);
    if (isFinite(flo) && isFinite(fhi) && flo * fhi <= 0) {
      for (let i = 0; i < 300; i++) { const mid = (lo + hi) / 2, fm = f(mid); if (Math.abs(fm) < 1e-9) return mid; if (flo * fm < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; } }
      return (lo + hi) / 2;
    }
    let r = guess;
    for (let i = 0; i < 100; i++) { const y = f(r), d = (f(r + 1e-7) - y) / 1e-7; if (!isFinite(y) || Math.abs(d) < 1e-14) break; const nr = r - y / d; if (!isFinite(nr)) break; if (Math.abs(nr - r) < 1e-10) return nr; r = nr; }
    return isFinite(r) && Math.abs(f(r)) < 1e-6 ? r : E(CO.NUM);
  });

  // ───────── 정보 ─────────
  def('ISNUMBER', (a) => typeof a[0] === 'number');
  def('ISTEXT', (a) => typeof a[0] === 'string');
  def('ISBLANK', (a) => a[0] === null || a[0] === undefined || a[0] === '');
  def('ISERROR', (a) => isErr(a[0]));
  def('ISNA', (a) => isErr(a[0]) && a[0].code === CO.NA);
  def('ISLOGICAL', (a) => typeof a[0] === 'boolean');

  // ───────── 동적 배열 (2차) — 결과가 이웃 칸으로 퍼짐 ─────────
  def('FILTER', (args) => {
    const grid = asGrid(args[0]); const cond = asGrid(args[1]);
    const out = [];
    for (let r = 0; r < grid.length; r++) { const c = cond[r] ? cond[r][0] : (cond.length === 1 ? cond[0][0] : null); const b = V.toBool(c); if (isErr(b)) return b; if (b) out.push(grid[r]); }
    return out.length ? out : (args[2] != null ? args[2] : E(CO.NA));
  });
  def('SORT', (args) => {
    const grid = asGrid(args[0]).map(r => r.slice());
    const idx = args[1] == null ? 1 : num(args[1]);
    const order = args[2] == null ? 1 : num(args[2]);
    if (isErr(idx)) return idx;
    const k = Math.max(0, idx - 1);
    grid.sort((a, b) => { const c = V.compare(a[k], b[k]); return order < 0 ? -c : c; });
    return grid;
  });
  def('UNIQUE', (args) => {
    const grid = asGrid(args[0]); const seen = new Set(); const out = [];
    for (const row of grid) { const key = JSON.stringify(row.map(v => V.display(v))); if (seen.has(key)) continue; seen.add(key); out.push(row); }
    return out;
  });
  def('SEQUENCE', (args) => {
    const rows = num(args[0]), cols = args[1] == null ? 1 : num(args[1]);
    const start = args[2] == null ? 1 : num(args[2]), step = args[3] == null ? 1 : num(args[3]);
    if ([rows, cols, start, step].some(isErr)) return [rows, cols, start, step].find(isErr);
    if (rows < 1 || cols < 1) return E(CO.NUM);
    if (rows * cols > 10000) return E(CO.NUM);
    const out = []; let v = start;
    for (let r = 0; r < rows; r++) { const row = []; for (let c = 0; c < cols; c++) { row.push(v); v += step; } out.push(row); }
    return out;
  });

  /** 이름 제안(did-you-mean) */
  function suggest(name) {
    const up = String(name).toUpperCase();
    let best = null, bd = 99;
    for (const k of Object.keys(FUNCS)) {
      const d = editDistance(up, k);
      if (d < bd) { bd = d; best = k; }
    }
    return bd <= Math.max(2, Math.floor(up.length / 3)) ? best : null;
  }
  function editDistance(a, b) {
    const m = a.length, n = b.length;
    if (Math.abs(m - n) > 3) return 99;
    const dp = Array.from({ length: m + 1 }, (_, i) => [i]);
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return dp[m][n];
  }

  return { FUNCS, suggest, names: () => Object.keys(FUNCS).sort(), editDistance };
});
