/*
 * 코셀 수식 · 평가기 (AST 인터프리터) — eval / new Function 을 쓰지 않습니다.
 *   evaluate(ast, ctx) → number | string | boolean | null | 오류값 | 2차원 배열
 *   ctx: { sheet, cell:{row,col}, names, getCell, getRange, hasSheet, maxRow, maxCol, now, rand }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./values.js'), require('./parser.js'), require('./functions.js'), require('./refs.js'));
  else root.TrayEvaluator = factory(root.TrayValues, root.TrayFormulaParser, root.TrayFunctions, root.TrayRefs);
})(typeof self !== 'undefined' ? self : this, function (V, P, FN, R) {
  'use strict';
  const E = V.err, CO = V.CODES, isErr = V.isErr;

  function evaluate(ast, ctx) {
    if (!ast) return E(CO.VALUE, '수식이 없습니다.');
    switch (ast.type) {
      case 'num': return ast.v;
      case 'str': return ast.v;
      case 'bool': return ast.v;
      case 'err': return E(ast.v);
      case 'ref': {
        const sheet = ast.sheet || ctx.sheet;
        if (!ctx.hasSheet(sheet)) return E(CO.REF, `시트 "${sheet}"이(가) 없습니다.`);
        if (ast.row < 1 || ast.row > 1048576 || ast.col < 1 || ast.col > 16384) return E(CO.REF);
        return ctx.getCell(sheet, ast.row, ast.col);
      }
      case 'range': {
        const sheet = ast.sheet || ctx.sheet;
        if (!ctx.hasSheet(sheet)) return E(CO.REF, `시트 "${sheet}"이(가) 없습니다.`);
        let r2 = ast.wholeCol ? Math.max(ctx.maxRow || 1, 1) : ast.r2;
        let c2 = ast.wholeRow ? Math.max(ctx.maxCol || 1, 1) : ast.c2;
        if (ast.r1 < 1 || ast.c1 < 1) return E(CO.REF);
        if (r2 < ast.r1 || c2 < ast.c1) return E(CO.REF);
        if ((r2 - ast.r1 + 1) * (c2 - ast.c1 + 1) > 2000000) return E(CO.NUM, '범위가 너무 큽니다.');
        const grid = ctx.getRange(sheet, ast.r1, ast.c1, r2, c2);
        grid.__range = { sheet, r1: ast.r1, c1: ast.c1, r2, c2 };
        return grid;
      }
      case 'colref': return E(CO.VALUE, `열 ${R.numToCol(ast.col)} 은(는) 범위로 써야 합니다. (예: ${R.numToCol(ast.col)}:${R.numToCol(ast.col)})`);
      case 'rowref': return E(CO.VALUE, `행 ${ast.row} 은(는) 범위로 써야 합니다. (예: ${ast.row}:${ast.row})`);
      case 'name': {
        const nm = ctx.names && (ctx.names[ast.name] || ctx.names[ast.name.toUpperCase()]);
        if (!nm) return Object.assign(E(CO.NAME, `이름 "${ast.name}"을(를) 찾을 수 없습니다.`), { hint: '이름 정의(<names>)를 확인하세요.' });
        if (nm.ast) return evaluate(nm.ast, Object.assign({}, ctx, { sheet: nm.sheet || ctx.sheet }));
        if (nm.range) {
          if (nm.range.r1 === nm.range.r2 && nm.range.c1 === nm.range.c2) return ctx.getCell(nm.sheet || ctx.sheet, nm.range.r1, nm.range.c1);
          const g = ctx.getRange(nm.sheet || ctx.sheet, nm.range.r1, nm.range.c1, nm.range.r2, nm.range.c2);
          g.__range = { sheet: nm.sheet || ctx.sheet, r1: nm.range.r1, c1: nm.range.c1, r2: nm.range.r2, c2: nm.range.c2 };
          return g;
        }
        if (nm.value !== undefined) return nm.value;
        return E(CO.NAME, `이름 "${ast.name}"의 정의가 비어 있습니다.`);
      }
      case 'call': return callFn(ast, ctx);
      case 'percent': { const v = V.toNumber(evaluate(ast.arg, ctx)); return isErr(v) ? v : v / 100; }
      case 'unary': { const v = V.toNumber(evaluate(ast.arg, ctx)); return isErr(v) ? v : -v; }
      case 'array': return ast.rows.map(row => row.map(x => evaluate(x, ctx)));
      case 'bin': return binary(ast, ctx);
    }
    return E(CO.VALUE, '알 수 없는 수식 노드');
  }

  function binary(ast, ctx) {
    const op = ast.op;
    const a = evaluate(ast.a, ctx);
    if (isErr(a)) return a;
    const b = evaluate(ast.b, ctx);
    if (isErr(b)) return b;
    if (Array.isArray(a) || Array.isArray(b)) return broadcastBinary(op, a, b);
    if (op === '&') return V.toText(a) + V.toText(b);
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      const c = V.compare(a, b);
      if (isErr(c)) return c;
      switch (op) {
        case '=': return c === 0;
        case '<>': return c !== 0;
        case '<': return c < 0;
        case '>': return c > 0;
        case '<=': return c <= 0;
        case '>=': return c >= 0;
      }
    }
    const x = V.toNumber(a), y = V.toNumber(b);
    if (isErr(x)) return x;
    if (isErr(y)) return y;
    switch (op) {
      case '+': return x + y;
      case '-': return x - y;
      case '*': return x * y;
      case '/': return y === 0 ? E(CO.DIV0, '0으로 나눌 수 없습니다.') : x / y;
      case '^': { const r = Math.pow(x, y); return isFinite(r) ? r : E(CO.NUM); }
    }
    return E(CO.VALUE, `연산자 ${op} 를 계산할 수 없습니다.`);
  }

  // 범위끼리(또는 범위와 값) 연산 → 같은 크기의 2차원 배열 (동적 배열/조건 계산)
  function broadcastBinary(op, a, b) {
    const A = Array.isArray(a) ? a : [[a]];
    const B = Array.isArray(b) ? b : [[b]];
    const rows = Math.max(A.length, B.length);
    const cols = Math.max(A[0] ? A[0].length : 1, B[0] ? B[0].length : 1);
    const out = [];
    for (let r = 0; r < rows; r++) {
      const row = [];
      for (let c = 0; c < cols; c++) {
        const x = Array.isArray(a) ? ((A[r] || [])[c] === undefined ? null : A[r][c]) : a;
        const y = Array.isArray(b) ? ((B[r] || [])[c] === undefined ? null : B[r][c]) : b;
        row.push(scalarOp(op, x, y));
      }
      out.push(row);
    }
    return out;
  }
  function scalarOp(op, a, b) {
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    if (op === '&') return V.toText(a) + V.toText(b);
    if (['=', '<>', '<', '>', '<=', '>='].includes(op)) {
      const c = V.compare(a, b);
      if (isErr(c)) return c;
      return op === '=' ? c === 0 : op === '<>' ? c !== 0 : op === '<' ? c < 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : c >= 0;
    }
    const x = V.toNumber(a), y = V.toNumber(b);
    if (isErr(x)) return x;
    if (isErr(y)) return y;
    switch (op) {
      case '+': return x + y;
      case '-': return x - y;
      case '*': return x * y;
      case '/': return y === 0 ? E(CO.DIV0, '0으로 나눌 수 없습니다.') : x / y;
      case '^': { const r = Math.pow(x, y); return isFinite(r) ? r : E(CO.NUM); }
    }
    return E(CO.VALUE);
  }
  function callFn(node, ctx) {
    const name = node.name;
    // 지연 평가가 필요한 논리 함수
    if (name === 'IF') {
      if (node.args.length < 2) return E(CO.VALUE, 'IF(조건, 참값, [거짓값]) 형식입니다.');
      const c = evaluate(node.args[0], ctx); if (isErr(c)) return c;
      const b = V.toBool(c); if (isErr(b)) return b;
      if (b) return evaluate(node.args[1], ctx);
      return node.args[2] ? evaluate(node.args[2], ctx) : false;
    }
    if (name === 'IFS') {
      for (let i = 0; i + 1 < node.args.length; i += 2) {
        const c = evaluate(node.args[i], ctx); if (isErr(c)) return c;
        const b = V.toBool(c); if (isErr(b)) return b;
        if (b) return evaluate(node.args[i + 1], ctx);
      }
      return E(CO.NA, 'IFS: 참인 조건이 없습니다.');
    }
    if (name === 'IFERROR' || name === 'IFNA') {
      const v = evaluate(node.args[0], ctx);
      const hit = name === 'IFERROR' ? isErr(v) : (isErr(v) && v.code === CO.NA);
      if (!hit) return v;
      return node.args[1] ? evaluate(node.args[1], ctx) : null;
    }
    if (name === 'SWITCH') {
      const v = evaluate(node.args[0], ctx);
      if (isErr(v)) return v;
      let i = 1;
      for (; i + 1 < node.args.length; i += 2) {
        const c = evaluate(node.args[i], ctx); if (isErr(c)) return c;
        if (V.compare(v, c) === 0) return evaluate(node.args[i + 1], ctx);
      }
      return i < node.args.length ? evaluate(node.args[i], ctx) : E(CO.NA);
    }
    if (name === 'AND' || name === 'OR') {
      let saw = false;
      for (const a of node.args) {
        const v = evaluate(a, ctx);
        if (isErr(v)) return v;
        const vals = Array.isArray(v) ? V.flatten([v]) : [v];
        for (const x of vals) {
          if (x === null) continue;
          const b = V.toBool(x); if (isErr(b)) return b;
          saw = true;
          if (name === 'AND' && !b) return false;
          if (name === 'OR' && b) return true;
        }
      }
      if (!saw) return E(CO.VALUE, `${name}: 계산할 값이 없습니다.`);
      return name === 'AND';
    }
    const fn = FN.FUNCS[name];
    if (!fn) {
      const sug = FN.suggest(name);
      return Object.assign(E(CO.NAME, `알 수 없는 함수 "${name}"입니다.` + (sug ? ` 혹시 ${sug}?` : '')), { hint: sug ? `혹시 ${sug}?` : 'sheet schema 로 함수 목록을 확인하세요.' });
    }
    const args = node.args.map(a => evaluate(a, ctx));
    return fn.fn(args, ctx, node.args);
  }

  function evaluateFormula(source, ctx) {
    let ast;
    try { ast = P.parse(source).ast; }
    catch (e) {
      return { value: E(CO.VALUE, e.message), ast: null, parseError: e.message };
    }
    return { value: evaluate(ast, ctx), ast };
  }

  return { evaluate, evaluateFormula, binary, callFn };
});
