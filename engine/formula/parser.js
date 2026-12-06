/*
 * 코셀 수식 · 파서 (Pratt, AST) — eval/new Function 사용 안 함
 *   수식 → AST → evaluator.js 가 해석합니다.
 *   노드: num, str, bool, err, ref, range, colref, rowref, name, call, unary, percent, bin, array
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./tokenizer.js'), require('./refs.js'));
  else root.TrayFormulaParser = factory(root.TrayFormulaTokenizer, root.TrayRefs);
})(typeof self !== 'undefined' ? self : this, function (T, R) {
  'use strict';

  class ParseError extends Error {
    constructor(message, pos) { super(message); this.pos = pos || 0; this.parse = true; }
  }

  const PREC = { ':': 9, '^': 7, '*': 6, '/': 6, '+': 5, '-': 5, '&': 4, '=': 3, '<>': 3, '<': 3, '>': 3, '<=': 3, '>=': 3 };

  function parse(src) {
    const text = String(src == null ? '' : src);
    const tokens = T.tokenize(text);
    let i = 0;
    const peek = (k) => tokens[i + (k || 0)] || { t: 'eof', v: '' };
    const next = () => tokens[i++];
    const isOp = (v, tok) => { const t = tok || peek(); return t.t === 'op' && t.v === v; };
    const expectOp = (v) => { const t = next(); if (t.t !== 'op' || t.v !== v) throw new ParseError(`'${v}' 가 필요합니다.`, t.pos); return t; };

    function parseExpr(minPrec) {
      let left = parseUnary();
      for (;;) {
        const tok = peek();
        if (tok.t === 'op' && tok.v === '%' && 8 >= minPrec) { next(); left = { type: 'percent', arg: left }; continue; }
        if (tok.t === 'op' && tok.v === ':') {
          if (9 < minPrec) break;
          next();
          const right = parseUnary();
          left = makeRange(left, right, tok.pos);
          continue;
        }
        const prec = tok.t === 'op' ? PREC[tok.v] : 0;
        if (!prec || prec < minPrec) break;
        next();
        const right = parseExpr(tok.v === '^' ? prec : prec + 1); // ^ 는 오른쪽 결합
        left = { type: 'bin', op: tok.v, a: left, b: right };
      }
      return left;
    }
    function parseUnary() {
      const tok = peek();
      if (tok.t === 'op' && (tok.v === '-' || tok.v === '+')) {
        next();
        const arg = parseUnary();
        if (tok.v === '+') return arg;
        if (arg.type === 'num') return { type: 'num', v: -arg.v };
        return { type: 'unary', op: '-', arg };
      }
      return parsePrimary();
    }
    function makeRange(a, b, pos) {
      // A1:B5 / B:B / 1:1 / 시트!A1:B5
      const norm = n => {
        if (!n) return null;
        if (n.type === 'ref') return { row: n.row, col: n.col, sheet: n.sheet };
        if (n.type === 'colref') return { col: n.col, sheet: n.sheet };
        if (n.type === 'rowref') return { row: n.row, sheet: n.sheet };
        if (n.type === 'num' && Number.isInteger(n.v) && n.v >= 1) return { row: n.v, sheet: null };
        if (n.type === 'name' && R.isColRef(n.name)) return { col: R.colToNum(n.name.replace(/\$/g, '')), sheet: null };
        return null;
      };
      const x = norm(a), y = norm(b);
      if (!x || !y) throw new ParseError('범위(:)의 양쪽은 셀 주소(A1)나 열/행(A, 1)이어야 합니다.', pos);
      const sheet = x.sheet || y.sheet || null;
      if (x.row != null && y.row != null && x.col != null && y.col != null) {
        return { type: 'range', sheet, r1: Math.min(x.row, y.row), c1: Math.min(x.col, y.col), r2: Math.max(x.row, y.row), c2: Math.max(x.col, y.col) };
      }
      if (x.col != null && y.col != null && x.row == null && y.row == null) {
        return { type: 'range', sheet, r1: 1, c1: Math.min(x.col, y.col), r2: 1048576, c2: Math.max(x.col, y.col), wholeCol: true };
      }
      if (x.row != null && y.row != null && x.col == null && y.col == null) {
        return { type: 'range', sheet, r1: Math.min(x.row, y.row), c1: 1, r2: Math.max(x.row, y.row), c2: 16384, wholeRow: true };
      }
      throw new ParseError('범위 형식이 올바르지 않습니다. 예: A1:B5, B:B, 3:5', pos);
    }

    function parsePrimary() {
      const tok = next();
      switch (tok.t) {
        case 'num': return { type: 'num', v: tok.v };
        case 'str': return { type: 'str', v: tok.v };
        case 'bool': return { type: 'bool', v: tok.v };
        case 'err': return { type: 'err', v: '#' + tok.v };
        case 'ref': {
          if (R.isCellRef(tok.v)) { const c = R.parseCell(tok.v); return { type: 'ref', row: c.row, col: c.col, absRow: c.absRow, absCol: c.absCol, sheet: tok.sheet || null }; }
          if (R.isColRef(tok.v)) return { type: 'colref', col: R.colToNum(tok.v.replace(/\$/g, '')), sheet: tok.sheet || null };
          if (R.isRowRef(tok.v)) return { type: 'rowref', row: parseInt(tok.v.replace(/\$/g, ''), 10), sheet: tok.sheet || null };
          return { type: 'name', name: tok.v, sheet: tok.sheet || null };
        }
        case 'name': {
          if (isOp('(', peek())) {
            next();
            const args = [];
            if (!isOp(')', peek())) {
              for (;;) {
                args.push(parseExpr(1));
                const n = peek();
                if (n.t === 'op' && (n.v === ',' || n.v === ';')) { next(); continue; }
                break;
              }
            }
            expectOp(')');
            return { type: 'call', name: tok.v.toUpperCase(), args };
          }
          if (R.isCellRef(tok.v)) { const c = R.parseCell(tok.v); return { type: 'ref', row: c.row, col: c.col, absRow: c.absRow, absCol: c.absCol, sheet: null }; }
          if (R.isColRef(tok.v)) return { type: 'colref', col: R.colToNum(tok.v.replace(/\$/g, '')), sheet: null };
          return { type: 'name', name: tok.v, sheet: null };
        }
        case 'op': {
          if (tok.v === '(') { const e = parseExpr(1); expectOp(')'); return e; }
          if (tok.v === '{') return parseArray(tok.pos);
          break;
        }
      }
      throw new ParseError(`수식에서 예상하지 못한 부분: ${tok.v === '' ? '(끝)' : tok.v}`, tok.pos);
    }
    function parseArray(pos) {
      const rows = []; let row = [];
      for (;;) {
        const t = peek();
        if (t.t === 'op' && t.v === '}') { next(); if (row.length) rows.push(row); break; }
        const e = parseExpr(1);
        if (e.type === 'num' || e.type === 'str' || e.type === 'bool' || e.type === 'err') row.push(e);
        else if (e.type === 'unary' && e.arg.type === 'num') row.push({ type: 'num', v: -e.arg.v });
        else throw new ParseError('배열 상수에는 숫자·문자열·TRUE/FALSE만 쓸 수 있습니다.', pos);
        const sep = next();
        if (sep.t === 'op' && sep.v === ',') continue;
        if (sep.t === 'op' && sep.v === ';') { rows.push(row); row = []; continue; }
        if (sep.t === 'op' && sep.v === '}') { rows.push(row); break; }
        throw new ParseError('배열 상수 형식이 올바르지 않습니다.', sep.pos);
      }
      return { type: 'array', rows };
    }

    if (!tokens.length) throw new ParseError('수식이 비어 있습니다.', 0);
    const ast = parseExpr(1);
    if (i < tokens.length) throw new ParseError(`수식 뒤에 남는 부분: ${tokens[i].v}`, tokens[i].pos);
    return { ast, source: text };
  }

  /** AST 안의 참조·범위 목록 (의존성 그래프용) */
  function collectRefs(ast, out) {
    out = out || [];
    if (!ast) return out;
    switch (ast.type) {
      case 'ref': out.push({ kind: 'cell', sheet: ast.sheet, row: ast.row, col: ast.col }); break;
      case 'range': out.push({ kind: 'range', sheet: ast.sheet, r1: ast.r1, c1: ast.c1, r2: ast.r2, c2: ast.c2, wholeCol: !!ast.wholeCol, wholeRow: !!ast.wholeRow }); break;
      case 'colref': out.push({ kind: 'range', sheet: ast.sheet, r1: 1, c1: ast.col, r2: 1048576, c2: ast.col, wholeCol: true }); break;
      case 'rowref': out.push({ kind: 'range', sheet: ast.sheet, r1: ast.row, c1: 1, r2: ast.row, c2: 16384, wholeRow: true }); break;
      case 'name': out.push({ kind: 'name', name: ast.name }); break;
      case 'call': ast.args.forEach(a => collectRefs(a, out)); break;
      case 'bin': collectRefs(ast.a, out); collectRefs(ast.b, out); break;
      case 'unary': case 'percent': collectRefs(ast.arg, out); break;
      case 'array': ast.rows.forEach(r => r.forEach(x => collectRefs(x, out))); break;
    }
    return out;
  }
  /** AST 안의 함수 이름 목록 (휘발성 판별용) */
  function collectCalls(ast, out) {
    out = out || [];
    if (!ast) return out;
    if (ast.type === 'call') { out.push(ast.name); ast.args.forEach(a => collectCalls(a, out)); }
    else if (ast.type === 'bin') { collectCalls(ast.a, out); collectCalls(ast.b, out); }
    else if (ast.type === 'unary' || ast.type === 'percent') collectCalls(ast.arg, out);
    else if (ast.type === 'array') ast.rows.forEach(r => r.forEach(x => collectCalls(x, out)));
    return out;
  }

  return { parse, ParseError, collectRefs, collectCalls };
});
