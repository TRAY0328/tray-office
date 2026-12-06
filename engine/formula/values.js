/*
 * 코셀 수식 · 값 형식과 변환 (순수 함수)
 *   값: number | string | boolean | null(빈 칸) | 오류값 | 2차원 배열(범위)
 *   오류값: { __err: true, code, message }  — 셀에 코드(#DIV/0! 등)로 표시되고 수식으로 전파됩니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrayValues = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CODES = { DIV0: '#DIV/0!', NA: '#N/A', NAME: '#NAME?', NULL: '#NULL!', NUM: '#NUM!', REF: '#REF!', VALUE: '#VALUE!', CIRC: '#CIRC!' };
  const ERR_RE = /^#(DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!|CIRC!)$/i;

  function err(code, message) {
    return { __err: true, code: code || '#VALUE!', message: message || '' };
  }
  function isErr(v) { return !!(v && typeof v === 'object' && v.__err); }
  function isArray(v) { return Array.isArray(v); }
  function errorFrom(v) { return isErr(v) ? v : null; }

  /** 셀 표시 문자열 (오류 코드 포함) */
  function display(v) {
    if (v === null || v === undefined) return '';
    if (isErr(v)) return v.code;
    if (isArray(v)) { const a = v[0] && v[0][0]; return display(a == null ? '' : a); }
    if (typeof v === 'number') return numText(v);
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v);
  }
  /** 15자리 유효숫자 반올림 후 표시 (0.1+0.2 → 0.3) */
  function numText(n) {
    if (!isFinite(n)) return n > 0 ? '#NUM!' : '#NUM!';
    if (Number.isInteger(n) && Math.abs(n) < 1e21) return String(n);
    const r = Number(n.toPrecision(15));
    if (Number.isInteger(r)) return String(r);
    let s = String(r);
    if (/e/i.test(s)) return String(n);
    return s;
  }

  function toNumber(v) {
    if (isErr(v)) return v;
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return isNaN(v) ? err(CODES.NUM) : v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (isArray(v)) return toNumber(v[0] && v[0][0]);
    const s = String(v).trim();
    if (s === '') return 0;
    // 1,234 / 12% / -3 / 1.5e3
    if (/^[+-]?[\d,]+(\.\d+)?%?$/.test(s) || /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) {
      if (s.endsWith('%')) { const n = Number(s.slice(0, -1).replace(/,/g, '')); return isNaN(n) ? err(CODES.VALUE) : n / 100; }
      const n = Number(s.replace(/,/g, ''));
      return isNaN(n) ? err(CODES.VALUE) : n;
    }
    return err(CODES.VALUE);
  }
  function toText(v) { return display(v); }
  function toBool(v) {
    if (isErr(v)) return v;
    if (v === null || v === undefined) return false;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (isArray(v)) return toBool(v[0] && v[0][0]);
    const s = String(v).trim().toUpperCase();
    if (s === 'TRUE') return true;
    if (s === 'FALSE') return false;
    return err(CODES.VALUE);
  }

  /** 엑셀식 비교: 숫자 < 문자열 < 논리값, 문자열은 대소문자 무시 */
  function compare(a, b) {
    if (isErr(a)) return a; if (isErr(b)) return b;
    if (isArray(a)) a = a[0] && a[0][0];
    if (isArray(b)) b = b[0] && b[0][0];
    const ta = typeRank(a), tb = typeRank(b);
    if (ta !== tb) {
      // 빈 칸은 상대 형식으로 변환
      if (a === null) return compare(ta === 0 ? '' : 0, b);
      if (b === null) return compare(a, tb === 0 ? '' : 0);
      return ta < tb ? -1 : 1;
    }
    if (ta === 0) return 0;
    if (ta === 1) return a === b ? 0 : (a < b ? -1 : 1);
    if (ta === 2) { const x = String(a).toLowerCase(), y = String(b).toLowerCase(); return x === y ? 0 : (x < y ? -1 : 1); }
    return a === b ? 0 : (a ? 1 : -1);
  }
  function typeRank(v) {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return 1;
    if (typeof v === 'string') return 2;
    if (typeof v === 'boolean') return 3;
    return 2;
  }

  function flatten(args) {
    const out = [];
    const push = v => {
      if (isArray(v)) { for (const row of v) for (const x of (Array.isArray(row) ? row : [row])) out.push(x); }
      else out.push(v);
    };
    (Array.isArray(args) ? args : [args]).forEach(push);
    return out;
  }
  function numbers(args) {
    const out = [];
    for (const v of flatten(args)) {
      if (isErr(v)) return v;
      if (v === null || v === '') continue;
      if (typeof v === 'number') { out.push(v); continue; }
      if (typeof v === 'boolean') { out.push(v ? 1 : 0); continue; }
      if (typeof v === 'string') { const n = toNumber(v); if (isErr(n)) continue; out.push(n); }
      if (isArray(v)) { /* flatten already handles */ }
    }
    return out;
  }
  function scalar(v) { return isArray(v) ? (v[0] ? v[0][0] : null) : v; }

  /** 조건 문자열('>=60', '<>미출석', '김*') → {op, value, wildcard} */
  function parseCriteria(crit) {
    if (isErr(crit)) return crit;
    if (typeof crit === 'number' || typeof crit === 'boolean' || crit === null) return { op: '=', value: crit, wildcard: false };
    let s = String(crit);
    let op = '=';
    const m = /^(<=|>=|<>|=|<|>)/.exec(s);
    if (m) { op = m[1]; s = s.slice(m[1].length); }
    let value = s;
    if (s !== '' && /^[+-]?[\d,]+(\.\d+)?%?$/.test(s)) value = Number(s.replace(/[,%]/g, '')) / (s.endsWith('%') ? 100 : 1);
    else if (/^TRUE$/i.test(s)) value = true;
    else if (/^FALSE$/i.test(s)) value = false;
    const wildcard = op !== '<>' || true ? /[*?~]/.test(String(value)) : false;
    return { op, value, wildcard };
  }
  function wildcardRe(text) {
    let re = '';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '~' && i + 1 < text.length) { re += text[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
      if (c === '*') re += '[\\s\\S]*';
      else if (c === '?') re += '[\\s\\S]';
      else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp('^' + re + '$', 'i');
  }
  function matches(cell, crit) {
    const c = parseCriteria(crit);
    if (isErr(c)) return c;
    const v = scalar(cell);
    const isBlank = v === null || v === undefined || v === '';
    if (c.op === '=' && c.value === '') return isBlank;
    if (c.op === '<>' && c.value === '') return !isBlank;
    if (isBlank) {
      if (c.op === '=') return false;
      if (c.op === '<>') return true;
    }
    if (c.wildcard && typeof c.value === 'string' && typeof v === 'string') {
      const ok = wildcardRe(c.value).test(v);
      return c.op === '<>' ? !ok : ok;
    }
    // 숫자 조건은 숫자·숫자 문자열 모두
    let a = v, b = c.value;
    if (typeof b === 'number') { const n = toNumber(v); if (!isErr(n)) a = n; }
    const d = compare(a, b);
    if (isErr(d)) return d;
    switch (c.op) {
      case '=': return d === 0;
      case '<>': return d !== 0;
      case '<': return d < 0;
      case '>': return d > 0;
      case '<=': return d <= 0;
      case '>=': return d >= 0;
    }
    return false;
  }
  function criteriaPair(range, crit) {
    // SUMIF(range, criteria, sum_range) — 같은 크기 2차원
    return { range, crit };
  }

  return {
    CODES, ERR_RE, err, isErr, isArray, errorFrom, display, numText, toNumber, toText, toBool,
    compare, typeRank, flatten, numbers, scalar, parseCriteria, matches, criteriaPair,
  };
});
