/*
 * 코셀 수식 · 토크나이저 (순수 함수)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrayFormulaTokenizer = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const OPS = ['<=', '>=', '<>', '=', '<', '>', '+', '-', '*', '/', '^', '%', '&', ':', ',', ';', '(', ')', '{', '}'];
  const ERR = /^#(DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!|CIRC!)/i;
  const NAME_CH = /[A-Za-z0-9_$.\uAC00-\uD7A3\u3131-\u318E]/;

  function tokenize(src) {
    src = String(src == null ? '' : src);
    if (src[0] === '=') src = src.slice(1);
    const out = [];
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) { i++; continue; }
      // 문자열
      if (ch === '"') {
        let j = i + 1, s = '';
        while (j < src.length) {
          if (src[j] === '"' && src[j + 1] === '"') { s += '"'; j += 2; continue; }
          if (src[j] === '"') { j++; break; }
          s += src[j++];
        }
        out.push({ t: 'str', v: s, pos: i });
        i = j; continue;
      }
      // 오류 리터럴
      if (ch === '#') {
        const m = ERR.exec(src.slice(i));
        if (m) { out.push({ t: 'err', v: m[1].toUpperCase(), pos: i }); i += m[0].length; continue; }
        out.push({ t: 'bad', v: ch, pos: i }); i++; continue;
      }
      // 숫자
      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
        const m = /^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
        out.push({ t: 'num', v: Number(m[0]), text: m[0], pos: i });
        i += m[0].length; continue;
      }
      // 따옴표 시트 이름 '1학기 성적'!B2
      if (ch === "'") {
        let j = i + 1, name = '';
        while (j < src.length) {
          if (src[j] === "'" && src[j + 1] === "'") { name += "'"; j += 2; continue; }
          if (src[j] === "'") { j++; break; }
          name += src[j++];
        }
        if (src[j] === '!') {
          j++;
          let k = j;
          while (k < src.length && NAME_CH.test(src[k])) k++;
          out.push({ t: 'ref', v: src.slice(j, k), sheet: name, pos: i });
          i = k; continue;
        }
        out.push({ t: 'bad', v: ch, pos: i }); i++; continue;
      }
      // 이름 / 참조 / 시트!참조
      if (NAME_CH.test(ch)) {
        let j = i;
        while (j < src.length && NAME_CH.test(src[j])) j++;
        const chunk = src.slice(i, j);
        if (src[j] === '!') {
          j++;
          let k = j;
          while (k < src.length && NAME_CH.test(src[k])) k++;
          out.push({ t: 'ref', v: src.slice(j, k), sheet: chunk, pos: i });
          i = k; continue;
        }
        if (/^TRUE$/i.test(chunk) && src[j] !== '(') { out.push({ t: 'bool', v: true, pos: i }); i = j; continue; }
        if (/^FALSE$/i.test(chunk) && src[j] !== '(') { out.push({ t: 'bool', v: false, pos: i }); i = j; continue; }
        out.push({ t: 'name', v: chunk, pos: i });
        i = j; continue;
      }
      let op = null;
      for (const o of OPS) if (src.startsWith(o, i)) { op = o; break; }
      if (op) { out.push({ t: 'op', v: op, pos: i }); i += op.length; continue; }
      out.push({ t: 'bad', v: ch, pos: i }); i++;
    }
    return out;
  }

  return { tokenize, OPS };
});
