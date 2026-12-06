/*
 * 코셀 수식 · A1 참조 도우미 (순수 함수, 브라우저+Node 공용)
 *   - A1 / $A$1 / A:A / 1:1 / 시트!A1 / '1학기 성적'!A1
 *   - 범위 파싱, 참조 문자열 만들기
 *   - 행·열 삽입/삭제/이동 시 수식 안의 참조 자동 갱신 (shiftFormula)
 *   - 범위(서식·병합·차트 data 등) 문자열 갱신 (shiftRangeText)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrayRefs = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function colToNum(s) {
    s = String(s).toUpperCase();
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 65 || c > 90) return 0;
      n = n * 26 + (c - 64);
    }
    return n;
  }
  function numToCol(n) {
    n = Math.floor(n);
    if (n < 1) return '';
    let s = '';
    while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }

  const CELL_RE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/;
  const COL_RE = /^(\$?)([A-Za-z]{1,3})$/;
  const ROW_RE = /^(\$?)(\d{1,7})$/;

  function isCellRef(s) { return CELL_RE.test(String(s).trim()); }
  function isColRef(s) { return COL_RE.test(String(s).trim()); }
  function isRowRef(s) { return ROW_RE.test(String(s).trim()); }

  /** '$A$1' → {row:1,col:1,absRow:true,absCol:true}; 아니면 null */
  function parseCell(s) {
    const m = CELL_RE.exec(String(s).trim());
    if (!m) return null;
    const col = colToNum(m[2]), row = parseInt(m[4], 10);
    if (!col || !row) return null;
    return { row, col, absCol: !!m[1], absRow: !!m[3] };
  }

  /** 'A1:B5' / 'B:B' / '3:3' → {r1,c1,r2,c2} (1부터, 정렬됨). 아니면 null */
  function parseRange(text) {
    const s = String(text || '').trim();
    const parts = splitSheet(s);
    const body = parts.ref;
    const m = /^([^:]+):([^:]+)$/.exec(body);
    if (!m) {
      const c = parseCell(body);
      if (c) return { sheet: parts.sheet, r1: c.row, c1: c.col, r2: c.row, c2: c.col, wholeCol: false, wholeRow: false };
      return null;
    }
    let a = m[1].trim(), b = m[2].trim();
    let r1, c1, r2, c2, wholeCol = false, wholeRow = false;
    if (isCellRef(a) && isCellRef(b)) { const x = parseCell(a), y = parseCell(b); r1 = x.row; c1 = x.col; r2 = y.row; c2 = y.col; }
    else if (isColRef(a) && isColRef(b)) { c1 = colToNum(a.replace('$', '')); c2 = colToNum(b.replace('$', '')); r1 = 1; r2 = 1048576; wholeCol = true; }
    else if (isRowRef(a) && isRowRef(b)) { r1 = parseInt(a.replace('$', ''), 10); r2 = parseInt(b.replace('$', ''), 10); c1 = 1; c2 = 16384; wholeRow = true; }
    else return null;
    return { sheet: parts.sheet, r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2), wholeCol, wholeRow };
  }

  /** '성적!A1' → {sheet:'성적', ref:'A1'} — 시트 이름의 '!' 는 '' 로 이스케이프 */
  function splitSheet(text) {
    const s = String(text || '').trim();
    if (s[0] === "'") {
      let i = 1, name = '';
      while (i < s.length) {
        if (s[i] === "'" && s[i + 1] === "'") { name += "'"; i += 2; continue; }
        if (s[i] === "'") break;
        name += s[i++];
      }
      if (s[i] === "'" && s[i + 1] === '!') return { sheet: name, ref: s.slice(i + 2) };
      return { sheet: null, ref: s };
    }
    // 마지막 ! 기준. 이름/참조 어느 쪽에도 ! 가 없으면 시트 없음
    const i = s.lastIndexOf('!');
    if (i > 0) return { sheet: s.slice(0, i), ref: s.slice(i + 1) };
    return { sheet: null, ref: s };
  }

  function quoteSheet(name) {
    if (name == null) return '';
    return /^[A-Za-z0-9_\uAC00-\uD7A3 ]+$/.test(name) ? name : "'" + String(name).replace(/'/g, "''") + "'";
  }
  function cellText(row, col, absRow, absCol) { return (absCol ? '$' : '') + numToCol(col) + (absRow ? '$' : '') + row; }
  function rangeText(r) {
    const a = cellText(r.r1, r.c1, r.absRow1, r.absCol1), b = cellText(r.r2, r.c2, r.absRow2, r.absCol2);
    return (r.sheet ? quoteSheet(r.sheet) + '!' : '') + a + ':' + b;
  }
  function a1(row, col) { return numToCol(col) + row; }

  // ───── 참조 이동 ─────
  // op: {type:'row'|'col', action:'insert'|'delete'|'move', at, count, to}
  //  반환: 'keep' | 'shift' | 'ref'
  function moveIndex(index, op) {
    if (op.type !== 'row' && op.type !== 'col') return { state: 'keep', index };
    const first = op.at, last = op.at + (op.count || 1) - 1;
    if (op.action === 'insert') return index >= first ? { state: 'shift', index: index + (op.count || 1) } : { state: 'keep', index };
    if (op.action === 'delete') {
      if (index >= first && index <= last) return { state: 'ref', index: 0 };
      return index > last ? { state: 'shift', index: index - (op.count || 1) } : { state: 'keep', index };
    }
    if (op.action === 'move') { // 한 줄/열을 at 에서 to 로
      if (index === first) return { state: 'shift', index: op.to };
      if (first < op.to && index > first && index <= op.to) return { state: 'shift', index: index - 1 };
      if (first > op.to && index >= op.to && index < first) return { state: 'shift', index: index + 1 };
      return { state: 'keep', index };
    }
    return { state: 'keep', index };
  }
  function shiftCellRef(ref, op) {
    const axis = op.type === 'row' ? 'row' : 'col';
    const abs = axis === 'row' ? ref.absRow : ref.absCol;
    if (abs) return { ref, changed: false };
    const m = moveIndex(axis === 'row' ? ref.row : ref.col, op);
    if (m.state === 'ref') return { ref: null, changed: true };
    if (!m.changed && m.index === (axis === 'row' ? ref.row : ref.col)) return { ref, changed: false };
    const out = Object.assign({}, ref);
    out[axis] = m.index;
    return { ref: out, changed: true };
  }
  function shiftRange(range, op) {
    const axis = op.type === 'row' ? 'row' : 'col';
    let s = axis === 'row' ? range.r1 : range.c1;
    let e = axis === 'row' ? range.r2 : range.c2;
    if (op.action === 'insert') {
      const k = op.count || 1;
      if (op.at <= s) { s += k; e += k; }
      else if (op.at <= e) { e += k; }
    } else if (op.action === 'delete') {
      const k = op.count || 1, first = op.at, last = op.at + k - 1;
      if (last < s) { s -= k; e -= k; }
      else if (first > e) { /* 그대로 */ }
      else {
        const overlap = Math.min(e, last) - Math.max(s, first) + 1;
        const nS = s < first ? s : first;
        const nE = e - overlap;
        if (nE < nS) return null;
        s = nS; e = nE;
      }
    } else if (op.action === 'move') {
      const m1 = moveIndex(s, op), m2 = moveIndex(e, op);
      if (m1.state === 'ref' || m2.state === 'ref') return null;
      s = m1.index; e = m2.index;
      if (s > e) { const t = s; s = e; e = t; }
    }
    const out = Object.assign({}, range);
    if (axis === 'row') { out.r1 = s; out.r2 = e; } else { out.c1 = s; out.c2 = e; }
    return out;
  }

  // 수식 문자열 안의 참조만 바꿉니다. 문자열 리터럴("...")은 건드리지 않습니다.
  function shiftFormula(formula, op, onlySheet, formulaSheet) {
    const src = String(formula || '');
    if (src[0] !== '=' || !op) return src;
    if (op.type !== 'row' && op.type !== 'col') return src;
    let out = '=';
    let i = 1;
    const filter = onlySheet || op.sheet || null;
    const sheetOk = (prefix) => {
      if (!filter) return true;
      const name = prefix ? prefix.replace(/!$/, '').replace(/^'|'$/g, '').replace(/''/g, "'") : (formulaSheet || filter);
      return name === filter;
    };
    const axis = op.type === 'row' ? 'row' : 'col';
    while (i < src.length) {
      const ch = src[i];
      if (ch === '"') { // 문자열 리터럴 그대로
        let j = i + 1;
        while (j < src.length) { if (src[j] === '"' && src[j + 1] === '"') { j += 2; continue; } if (src[j] === '"') { j++; break; } j++; }
        out += src.slice(i, j); i = j; continue;
      }
      // 범위 A1:B5 는 양끝을 함께 옮깁니다 (삽입이 범위 안이면 늘어남)
      const mrng = /^(?:(?:'(?:[^']|'')+'|[A-Za-z0-9_\uAC00-\uD7A3.]+)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7}):(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/.exec(src.slice(i));
      if (mrng) {
        const bang = mrng[0].lastIndexOf('!');
        const prefix = bang >= 0 ? mrng[0].slice(0, bang + 1) : '';
        if (!sheetOk(prefix)) { out += mrng[0]; i += mrng[0].length; continue; }
        const rg = { r1: +mrng[4], c1: colToNum(mrng[2]), r2: +mrng[8], c2: colToNum(mrng[6]) };
        const sg = shiftRange(rg, op);
        if (!sg) { out += prefix + '#REF!'; i += mrng[0].length; continue; }
        out += prefix + (mrng[1] || '') + numToCol(sg.c1) + (mrng[3] || '') + sg.r1 + ':' + (mrng[5] || '') + numToCol(sg.c2) + (mrng[7] || '') + sg.r2;
        i += mrng[0].length; continue;
      }
      // 시트 접두(따옴표 포함) 가능한 참조 덩어리
      const m = /^(?:(?:'(?:[^']|'')+'|[A-Za-z0-9_\uAC00-\uD7A3.]+)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/.exec(src.slice(i));
      if (m) {
        const bangC = m[0].lastIndexOf('!');
        const sheetPrefix = bangC >= 0 ? m[0].slice(0, bangC + 1) : '';
        const cell = { row: parseInt(m[4], 10), col: colToNum(m[2]), absRow: !!m[3], absCol: !!m[1] };
        if (!sheetOk(sheetPrefix)) { out += m[0]; i += m[0].length; continue; }
        const r = shiftCellRef(cell, op);
        out += sheetPrefix + (r.ref ? cellText(r.ref.row, r.ref.col, r.ref.absRow, r.ref.absCol) : '#REF!');
        i += m[0].length; continue;
      }
      // 열 전체 B:C
      const mc = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9])/.exec(src.slice(i));
      if (mc && axis === 'col' && (!filter || !formulaSheet || formulaSheet === filter)) {
        const a = colToNum(mc[2]), b = colToNum(mc[4]);
        const rg = shiftRange({ r1: 1, r2: 1048576, c1: a, c2: b }, op);
        out += rg ? (mc[1] ? '$' : '') + numToCol(rg.c1) + ':' + (mc[3] ? '$' : '') + numToCol(rg.c2) : '#REF!';
        i += mc[0].length; continue;
      }
      // 행 전체 3:5
      const mr = /^(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![0-9])/.exec(src.slice(i));
      if (mr && axis === 'row' && (!filter || !formulaSheet || formulaSheet === filter)) {
        const rg = shiftRange({ r1: +mr[2], r2: +mr[4], c1: 1, c2: 16384 }, op);
        out += rg ? (mr[1] ? '$' : '') + rg.r1 + ':' + (mr[3] ? '$' : '') + rg.r2 : '#REF!';
        i += mr[0].length; continue;
      }
      out += ch; i++;
    }
    return out;
  }

  // 채우기 핸들/복사: 상대 참조를 (dr, dc) 만큼 옮깁니다. 절대 참조($)는 그대로.
  function offsetFormula(formula, dr, dc) {
    const src = String(formula || '');
    if (src[0] !== '=' || (!dr && !dc)) return src;
    let out = '=';
    let i = 1;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '"') {
        let j = i + 1;
        while (j < src.length) { if (src[j] === '"' && src[j + 1] === '"') { j += 2; continue; } if (src[j] === '"') { j++; break; } j++; }
        out += src.slice(i, j); i = j; continue;
      }
      const m = /^(?:(?:'(?:[^']|'')+'|[A-Za-z0-9_\uAC00-\uD7A3.]+)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/.exec(src.slice(i));
      if (m) {
        const bangO = m[0].lastIndexOf('!');
        const prefix = bangO >= 0 ? m[0].slice(0, bangO + 1) : '';
        const row = parseInt(m[4], 10) + (m[3] ? 0 : dr);
        const col = colToNum(m[2]) + (m[1] ? 0 : dc);
        if (row < 1 || col < 1) { out += prefix + '#REF!'; i += m[0].length; continue; }
        out += prefix + (m[1] || '') + numToCol(col) + (m[3] || '') + row;
        i += m[0].length; continue;
      }
      out += ch; i++;
    }
    return out;
  }

  // 'A1:B5' 같은 범위 문자열(시트 포함)을 참조 이동 규칙으로 갱신
  function shiftRangeText(text, op) {
    const parts = splitSheet(String(text || '').trim());
    const rg = parseRange(parts.ref);
    if (!rg) return text;
    rg.sheet = parts.sheet;
    const out = shiftRange(rg, op);
    if (!out) return '#REF!';
    return (parts.sheet ? quoteSheet(parts.sheet) + '!' : '') +
      cellText(out.r1, out.c1, false, false) + ':' + cellText(out.r2, out.c2, false, false);
  }

  return {
    colToNum, numToCol, isCellRef, isColRef, isRowRef, parseCell, parseRange, splitSheet,
    quoteSheet, cellText, rangeText, a1, moveIndex, shiftCellRef, shiftRange, shiftFormula, shiftRangeText, offsetFormula,
  };
});
