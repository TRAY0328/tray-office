/*
 * 코셀 · 문서 파싱 → 모델 (브라우저 + Node)
 *   <book><sheet><grid>... 텍스트 표를 셀 모델로 바꿉니다.
 *   각 셀은 원본 코드 안의 위치(span)를 기억합니다 → 직접 편집 시 그 칸만 고칩니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'), require('./format.js'));
  else root.TraySheetModel = factory(root.TrayParser, root.TrayFormat);
})(typeof self !== 'undefined' ? self : this, function (P, F) {
  'use strict';

  const NUM_RE = /^[+-]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?%?$/;
  const DATE_RE = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/;
  const BOOL_RE = /^(TRUE|FALSE)$/;

  function parseCellValue(text, locale) {
    const raw = String(text == null ? '' : text);
    const s = raw.trim();
    if (s === '') return { value: null, type: 'empty' };
    if (s[0] === "'") return { value: s.slice(1), type: 'string' };
    if (s[0] === '=') return { value: s, type: 'formula' };
    if (BOOL_RE.test(s)) return { value: s.toUpperCase() === 'TRUE', type: 'boolean' };
    if (NUM_RE.test(s)) {
      const pct = s.endsWith('%');
      const n = Number(s.replace(/[,%]/g, ''));
      if (!isNaN(n)) return { value: pct ? n / 100 : n, type: 'number', percent: pct, ambiguous: false };
    }
    const dm = DATE_RE.exec(s);
    if (dm) {
      const d = new Date(Date.UTC(+dm[1], +dm[2] - 1, +dm[3]));
      if (d.getUTCFullYear() === +dm[1] && d.getUTCMonth() + 1 === +dm[2] && d.getUTCDate() === +dm[3]) return { value: F.toSerial(d), type: 'date' };
    }
    // 모호한 값(예: 1,23 / 010-1234)은 문자열로 두고 check 에서 경고
    return { value: s, type: 'string', ambiguous: /^[\d,.%+-]+$/.test(s) };
  }

  function splitGridLines(text, sep) {
    // sep: '|' | '\t' | ','
    const lines = [];
    let line = { text: '', start: 0, cells: [] };
    let cellStart = 0;
    let i = 0;
    const pushLine = (endOffsetExclusive) => { lines.push(line); };
    while (i <= text.length) {
      if (i === text.length || text[i] === '\n') {
        // 마지막 칸
        line.cells.push({ start: line.start + cellStart, end: i });
        pushLine();
        if (i === text.length) break;
        line = { text: '', start: i + 1, cells: [] };
        cellStart = 0; i++;
        continue;
      }
      if (text.startsWith(sep, i) && !(sep === '|' && i > 0 && text[i - 1] === '\\')) {
        line.cells.push({ start: line.start + cellStart, end: i });
        i += sep.length;
        cellStart = i - line.start;
        continue;
      }
      i++;
    }
    // 앞뒤 빈 줄 제거
    while (lines.length && !lines[0].cells.some(c => text.slice(c.start, c.end).trim())) lines.shift();
    while (lines.length && !lines[lines.length - 1].cells.some(c => text.slice(c.start, c.end).trim())) lines.pop();
    return lines;
  }

  function cellText(text, cell, sep) {
    let raw = text.slice(cell.start, cell.end);
    if (sep === '|') raw = raw.replace(/\\\|/g, '|');
    return raw;
  }
  function cellTrimSpan(text, cell, sep) {
    let raw = text.slice(cell.start, cell.end);
    if (sep === '|') raw = raw.replace(/\\\|/g, '\u0000');
    const lead = raw.length - raw.replace(/^\s+/, '').length;
    const trimmed = raw.trim();
    return {
      textStart: cell.start + (sep === '|' ? text.slice(cell.start, cell.end).indexOf(trimmed[0] || '') : lead),
      textEnd: cell.start + (sep === '|' ? text.slice(cell.start, cell.end).indexOf(trimmed[0] || '') + trimmed.length : cell.start - cell.start + lead + trimmed.length),
    };
  }

  function atToRC(at) {
    const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(String(at || 'A1').trim());
    if (!m) return { row: 1, col: 1 };
    let col = 0; for (const ch of m[1].toUpperCase()) col = col * 26 + ch.charCodeAt(0) - 64;
    return { row: parseInt(m[2], 10), col };
  }

  function parseCols(text, model) {
    // A:90 B:80  /  A:C:90
    const re = /\$?([A-Za-z]{1,3})(?::\$?([A-Za-z]{1,3}))?\s*[:=]\s*(\d+(?:\.\d+)?)/g;
    let m;
    while ((m = re.exec(String(text)))) {
      const a = colNum(m[1]), b = m[2] ? colNum(m[2]) : a, w = parseFloat(m[3]);
      for (let c = a; c <= b; c++) model.colWidths[c] = w;
    }
    // 항목 사이 공백만 있는 "A:90 B:80" 은 위 정규식이 모두 잡습니다.
  }
  function parseRows(text, model) {
    const re = /(\d+)(?::(\d+))?\s*[:=]\s*(\d+(?:\.\d+)?)/g;
    let m;
    while ((m = re.exec(String(text)))) {
      const a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a, h = parseFloat(m[3]);
      for (let r = a; r <= b; r++) model.rowHeights[r] = h;
    }
  }
  function colNum(s) { let n = 0; for (const ch of String(s).toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n; }

  function boolAttr(v) { return v === true || v === 'true' || v === '1' || v === 'yes'; }

  function buildSheet(node, source, book) {
    const a = node.attrs || {};
    const sh = {
      name: a.name || 'Sheet1',
      attrs: a,
      node,
      freeze: parseFreeze(a.freeze),
      zoom: parseInt(a.zoom, 10) || 100,
      colWidths: {}, rowHeights: {},
      grids: [], cells: new Map(), styles: [], formats: [], conds: [], validates: [], merges: [],
      charts: [], notes: [], filters: [], pivots: [],
      rowCount: 30, colCount: 12,
      maxRow: 1, maxCol: 1,
    };
    const kids = P.els(node);
    for (const el of kids) {
      const at = el.attrs || {};
      switch (el.tag) {
        case 'cols': parseCols(source.slice(el.openEnd, el.closeStart), sh); break;
        case 'rows': parseRows(source.slice(el.openEnd, el.closeStart), sh); break;
        case 'grid': {
          const sep = at.sep === 'tab' ? '\t' : at.sep === ',' ? ',' : '|';
          const inner = source.slice(el.openEnd, el.closeStart);
          const origin = atToRC(at.at && at.at !== true ? at.at : 'A1');
          const lines = splitGridLines(inner, sep);
          const g = { node: el, sep, origin, lines, rowCount: lines.length, colCount: Math.max(0, ...lines.map(l => l.cells.length)), start: el.openEnd };
          sh.grids.push(g);
          lines.forEach((ln, li) => {
            ln.cells.forEach((cellSpan, ci) => {
              const text = cellText(inner, cellSpan, sep);
              const trimmed = text.trim();
              const tStartRel = text.indexOf(trimmed);
              const span = {
                grid: g, line: li, col: ci,
                start: cellSpan.start, end: cellSpan.end,
                textStart: cellSpan.start + (tStartRel < 0 ? 0 : tStartRel),
                textEnd: cellSpan.start + (tStartRel < 0 ? 0 : tStartRel) + trimmed.length,
              };
              const r = origin.row + li, c = origin.col + ci;
              const parsed = parseCellValue(text, book.locale);
              const prev = sh.cells.get(key(r, c));
              if (prev) sh.duplicate = (sh.duplicate || 0) + 1;
              sh.cells.set(key(r, c), { r, c, raw: trimmed, value: parsed.value, kind: parsed.type, span, ambiguous: parsed.ambiguous });
              sh.maxRow = Math.max(sh.maxRow, r); sh.maxCol = Math.max(sh.maxCol, c);
            });
          });
          break;
        }
        case 'merge': {
          const rg = rangeOf(at.range);
          if (rg) { sh.merges.push(Object.assign({ range: at.range, node: el }, rg)); sh.maxRow = Math.max(sh.maxRow, rg.r2); sh.maxCol = Math.max(sh.maxCol, rg.c2); }
          break;
        }
        case 'style': {
          const rg = rangeOf(at.range);
          if (rg) sh.styles.push(Object.assign({ range: at.range, props: styleProps(at), node: el }, rg));
          break;
        }
        case 'format': {
          const rg = rangeOf(at.range);
          if (rg) sh.formats.push(Object.assign({ range: at.range, fmt: fmtProps(at), node: el }, rg));
          break;
        }
        case 'cond': {
          const rg = rangeOf(at.range);
          if (rg) sh.conds.push(Object.assign({ range: at.range, rule: at.rule, value: at.value, value2: at.value2, props: { bg: at.bg, color: at.color, bold: boolAttr(at.bold), icon: at.icon }, node: el }, rg));
          break;
        }
        case 'validate': {
          const rg = rangeOf(at.range);
          if (rg) sh.validates.push(Object.assign({ range: at.range, type: at.type, min: at.min, max: at.max, list: at.list, message: at.message, formula: at.formula, node: el }, rg));
          break;
        }
        case 'chart': {
          const o = atToRC(at.at && at.at !== true ? at.at : 'H2');
          const size = String(at.size || '480 300').split(/[ ,x]+/).map(Number);
          sh.charts.push({ type: at.type || 'bar', title: at.title || '', data: at.data || '', at: o, width: size[0] || 480, height: size[1] || 300, node: el });
          break;
        }
        case 'note': {
          const ref = at.ref || at.at;
          const rg = rangeOf(ref);
          sh.notes.push({ ref, text: P.textOf(el).trim(), range: rg, node: el });
          break;
        }
        case 'filter': {
          const rg = rangeOf(at.range);
          if (rg) sh.filters.push(Object.assign({ range: at.range, by: at.by, node: el }, rg));
          break;
        }
        case 'freeze': sh.freeze = parseFreeze(at.rows != null ? `${at.rows},${at.cols || 0}` : at.value); break;
        case 'pivot': sh.pivots.push({ node: el, attrs: at }); break;
        case 'sort': sh.sort = { range: at.range, by: at.by, order: at.order || 'asc', node: el }; break;
        case 'import': sh.imports = (sh.imports || []).concat([{ src: at.src, at: at.at, node: el }]); break;
        case 'name': break;
      }
    }
    sh.rowCount = Math.max(sh.rowCount, Math.min(sh.maxRow + 1, 1000));
    sh.colCount = Math.max(sh.colCount, Math.min(sh.maxCol + 1, 60));
    return sh;
  }

  function parseFreeze(v) {
    if (!v) return { rows: 0, cols: 0 };
    const m = String(v).split(/[, ]+/).map(x => parseInt(x, 10) || 0);
    return { rows: Math.max(0, m[0] || 0), cols: Math.max(0, m[1] || 0) };
  }
  function rangeOf(text) {
    const m = /^\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/.exec(String(text || '').trim());
    if (!m) return null;
    const c1 = colNum(m[1]), r1 = parseInt(m[2], 10);
    const c2 = m[3] ? colNum(m[3]) : c1, r2 = m[4] ? parseInt(m[4], 10) : r1;
    return { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
  }
  function styleProps(at) {
    const p = {};
    ['bold', 'italic', 'underline', 'wrap', 'strike', 'align', 'valign', 'bg', 'color', 'border', 'font', 'size', 'numAlign'].forEach(k => {
      if (at[k] != null && at[k] !== '') p[k] = ['bold', 'italic', 'underline', 'wrap', 'strike'].includes(k) ? boolAttr(at[k]) : at[k];
    });
    return p;
  }
  function fmtProps(at) {
    const f = {};
    ['type', 'decimals', 'thousands', 'pattern', 'currency', 'format'].forEach(k => { if (at[k] != null && at[k] !== '') f[k] = k === 'decimals' ? parseInt(at[k], 10) : (k === 'thousands' ? boolAttr(at[k]) : at[k]); });
    return f;
  }

  function key(r, c) { return r + ',' + c; }

  function buildModel(source, opts) {
    opts = opts || {};
    const parsed = P.parse(source);
    const diagnostics = parsed.diagnostics.slice();
    const bookEl = P.findDoc(parsed) || P.els(parsed.root, 'book')[0] || parsed.root;
    const book = {
      title: (bookEl.attrs && bookEl.attrs.title) || opts.name || '',
      theme: (bookEl.attrs && bookEl.attrs.theme) || 'tray-white',
      locale: (bookEl.attrs && bookEl.attrs.locale) || 'ko-KR',
      currency: (bookEl.attrs && bookEl.attrs.currency) || 'KRW',
      seed: (bookEl.attrs && bookEl.attrs.seed) || '',
      bookEl, source,
      sheets: [], names: {},
    };
    const sheetEls = P.descendants(bookEl, 'sheet');
    if (!sheetEls.length) diagnostics.push({ level: 'error', line: 1, col: 1, message: '<sheet> 태그가 없습니다. 코셀 문서는 <book><sheet>…</sheet></book> 구조입니다.' });
    for (const se of sheetEls) book.sheets.push(buildSheet(se, source, book));
    // <names><name id="합격선" ref="성적!$F$1">60</name></names>
    for (const nm of P.descendants(bookEl, 'name')) {
      const id = nm.attrs.id || nm.attrs.name;
      if (!id) continue;
      const ref = nm.attrs.ref;
      const text = P.textOf(nm).trim();
      const def = { name: id, ref: ref || null, sheet: null, range: null, value: undefined, line: nm.line };
      if (ref) {
        const parts = String(ref).split('!');
        def.sheet = parts.length > 1 ? parts[0].replace(/^'|'$/g, '') : null;
        const rg = rangeOf(parts.length > 1 ? parts[1] : ref);
        if (rg) def.range = rg;
      }
      if (text !== '') { const v = parseCellValue(text, book.locale); if (v.type !== 'formula') def.value = v.value; else def.formula = text; }
      book.names[id] = def;
      book.names[id.toUpperCase()] = def;
    }
    book.sheetByName = {};
    book.sheets.forEach(s => { if (book.sheetByName[s.name]) diagnostics.push({ level: 'error', line: s.node.line, message: `시트 이름 "${s.name}"이(가) 중복되었습니다.` }); book.sheetByName[s.name] = s; });
    return { book, parsed, diagnostics };
  }

  // 셀의 유효 서식 찾기 (뒤에 선언된 것이 우선)
  function formatFor(sheet, r, c) {
    let fmt = null;
    for (const f of sheet.formats) if (r >= f.r1 && r <= f.r2 && c >= f.c1 && c <= f.c2) fmt = f.fmt;
    return fmt;
  }
  function styleFor(sheet, r, c) {
    let st = null;
    for (const s of sheet.styles) if (r >= s.r1 && r <= s.r2 && c >= s.c1 && c <= s.c2) st = Object.assign(st || {}, s.props);
    return st || {};
  }
  function condsFor(sheet, r, c, value) {
    const out = [];
    for (const cd of sheet.conds) {
      if (r < cd.r1 || r > cd.r2 || c < cd.c1 || c > cd.c2) continue;
      if (condMatch(cd, value, sheet)) out.push(cd);
    }
    return out;
  }
  function condMatch(cd, value, sheet) {
    const rule = cd.rule;
    if (oneOf(rule, 'data-bar', 'color-scale')) return true;
    const v = typeof value === 'number' ? value : Number(value);
    const a = Number(cd.value);
    if (rule === 'top-n') return typeof value === 'number';
    if (rule === 'above-avg') return true;
    if (isNaN(v) || isNaN(a)) {
      if (rule === 'contains') return String(value == null ? '' : value).includes(String(cd.value));
      if (rule === 'eq') return String(value) === String(cd.value);
      if (rule === 'ne') return String(value) !== String(cd.value);
      return false;
    }
    switch (rule) {
      case 'lt': return v < a;
      case 'gt': return v > a;
      case 'le': return v <= a;
      case 'ge': return v >= a;
      case 'eq': return v === a;
      case 'ne': return v !== a;
      case 'between': { const b = Number(cd.value2); return v >= Math.min(a, b) && v <= Math.max(a, b); }
      case 'contains': return String(value == null ? '' : value).includes(String(cd.value));
    }
    return false;
  }
  function oneOf(v) { return Array.prototype.slice.call(arguments, 1).includes(v); }

  // 병합 정보
  function mergeAt(sheet, r, c) {
    for (const m of sheet.merges) if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) return m;
    return null;
  }

  return { buildModel, parseCellValue, parseRange: rangeOf, rangeOf, formatFor, styleFor, condsFor, condMatch, mergeAt, key, atToRC, colNum, parseFreeze };
});
