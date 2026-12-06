/*
 * 코셀 · 시트/행/열/셀 조작 (CLI · HTTP API · MCP 공유)
 *   모든 쓰기: 검증 → 자동 백업 → 원자적 저장.  행·열 삽입/삭제 시 수식 참조 자동 갱신.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../engine/parser.js');
const M = require('../engine/sheet-model.js');
const S = require('../engine/sheet-schema.js');
const R = require('../engine/formula/refs.js');
const D = require('../engine/formula/depgraph.js');
const V = require('../engine/formula/values.js');
const F = require('../engine/format.js');
const ops = require('./ops.js');
const K = require('./kinds.js');

const OpError = ops.OpError;
const normalize = ops.normalize;

function load(ws, name) {
  const f = ws.file(name, 'cs');
  if (!fs.existsSync(f)) throw new OpError(`시트 "${name}"이(가) 없습니다. (tray-point sheet list 로 확인)`);
  const source = normalize(fs.readFileSync(f, 'utf8'));
  return { name: ws.safeName(name, 'cs'), source, hash: P.hash(source), path: f };
}
function build(source, name) {
  const m = M.buildModel(source, { name });
  const wb = new D.SheetBook(m);
  return { model: m, book: m.book, wb, parseDiagnostics: m.diagnostics };
}
function backup(ws, name) {
  const f = ws.file(name, 'cs');
  if (!fs.existsSync(f)) return;
  const dir = ws.historyDir(name, 'cs');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 17);
  let dest = path.join(dir, stamp + '.cs.html'), k = 1;
  while (fs.existsSync(dest)) dest = path.join(dir, `${stamp}-${k++}.cs.html`);
  fs.copyFileSync(f, dest);
  const all = fs.readdirSync(dir).sort();
  while (all.length > 60) fs.unlinkSync(path.join(dir, all.shift()));
}
function diagnose(ws, source) {
  const b = build(source);
  const schema = S.validate(b.model, b.model.parsed, { checkFile: rel => { const p = ws.resolveInside(rel); return !!p && fs.existsSync(p); } });
  const diagnostics = b.parseDiagnostics.concat(schema).concat(b.wb.diagnostics.map(d => ({ level: d.level, line: lineOfCell(b.model, d.sheet, d.row, d.col), message: d.message, cell: d.cell, kind: d.kind })));
  return { b, diagnostics };
}
function lineOfCell(model, sheet, row, col) {
  const book = model.book || model;
  const source = book.source || '';
  const sh = book.sheetByName[sheet];
  const cell = sh && sh.cells.get(row + ',' + col);
  if (!cell || !cell.span) return 1;
  const grid = cell.span.grid;
  const before = source.slice(0, grid.start + cell.span.start);
  return (before.match(/\n/g) || []).length + 1;
}
function materializeImports(ws, source) {
  if (!/<import\b/i.test(source)) return source;
  const parsed = P.parse(source);
  const nodes = P.descendants(parsed.root, 'import').filter(n => n.attrs && n.attrs.src);
  if (!nodes.length) return source;
  const IMS = require('./import-sheet.js');
  const IMS_ESC = t => String(t == null ? '' : t).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const edits = [];
  for (const n of nodes) {
    const src = String(n.attrs.src);
    const file = ws.resolveInside(src);
    if (!file) throw new OpError(`<import src="${P.escapeAttr(src)}"> — 작업 폴더 밖 경로는 읽을 수 없습니다.`);
    if (!fs.existsSync(file)) throw new OpError(`<import src="${P.escapeAttr(src)}"> — 파일이 없습니다.`);
    if (fs.statSync(file).size > 50 * 1024 * 1024) throw new OpError('가져올 파일이 너무 큽니다 (상한 50MB).');
    const ext = path.extname(file).toLowerCase();
    if (!['.csv', '.tsv', '.txt'].includes(ext)) throw new OpError(`<import> 는 csv/tsv 만 지원합니다. (${ext})`);
    const text = IMS.decodeBuffer(fs.readFileSync(file), n.attrs.encoding || 'utf-8');
    const rows = IMS.parseDelimited(text, ext === '.tsv' ? '\t' : ',');
    if (!rows.length) throw new OpError(`<import src="${P.escapeAttr(src)}"> — 값이 없습니다.`);
    const width = Math.max(...rows.map(r => r.length));
    const body = rows.map(row => '      ' + Array.from({ length: width }, (_, i) => IMS_ESC(row[i] == null ? '' : row[i])).join(' | ')).join('\n');
    const at = n.attrs.at ? ` at="${P.escapeAttr(n.attrs.at)}"` : ' at="A1"';
    edits.push({ start: n.start, end: n.end, text: `<grid${at} sep="|">\n${body}\n    </grid>` });
  }
  edits.sort((a, b) => b.start - a.start);
  let out = source;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

function writeSheet(ws, name, source, opts) {
  opts = opts || {};
  source = normalize(source);
  source = materializeImports(ws, source);
  const d = diagnose(ws, source);
  const errs = d.diagnostics.filter(x => x.level === 'error');
  const allowed = opts.baseErrors != null ? opts.baseErrors : 0;
  if (!opts.force && errs.length > allowed) {
    throw new OpError(`저장하지 않았습니다: 오류 ${errs.length}개가 있습니다.\n` + errs.slice(0, 8).map(x => `  줄 ${x.line}: ${x.message}`).join('\n'), { diagnostics: d.diagnostics });
  }
  const nameSafe = ws.safeName(name, 'cs');
  backup(ws, nameSafe);
  const f = ws.file(nameSafe, 'cs');
  const tmp = f + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, source, 'utf8');
  fs.renameSync(tmp, f);
  return { ok: true, name: nameSafe, hash: P.hash(source), sheets: d.b.book.sheets.length, formulas: countFormulas(d.b.book), errors: errs.length, diagnostics: d.diagnostics.filter(x => x.level !== 'info') };
}
function countFormulas(book) { let n = 0; book.sheets.forEach(s => s.cells.forEach(c => { if (c.kind === 'formula') n++; })); return n; }

function listSheets(ws) {
  return ws.listNames('cs').map(name => {
    try {
      const d = load(ws, name);
      const b = build(d.source, name);
      return {
        name, title: b.book.title, sheets: b.book.sheets.map(s => s.name), cells: b.book.sheets.reduce((a, s) => a + s.cells.size, 0),
        formulas: countFormulas(b.book), errors: b.wb.errorCount(), size: d.source.length,
        mtime: fs.statSync(d.path).mtimeMs,
      };
    } catch (e) { return { name, error: e.message }; }
  });
}

function sheetOf(book, name) {
  if (!name) return book.sheets[0];
  const sh = book.sheetByName[name];
  if (!sh) throw new OpError(`시트 "${name}"이(가) 없습니다. (시트 목록: ${book.sheets.map(s => s.name).join(', ')})`);
  return sh;
}
function parseRef(book, ref) {
  if (!ref || ref === true) { const sh = book.sheets[0]; return { sheet: sh, r1: 1, c1: 1, r2: Math.min(sh.maxRow, 20), c2: Math.min(sh.maxCol, 10) }; }
  const s = String(ref).trim();
  const parts = R.splitSheet(s);
  const sh = sheetOf(book, parts.sheet);
  let rg = R.parseRange(parts.ref);
  if (!rg && R.isCellRef(parts.ref)) { const c = R.parseCell(parts.ref); rg = { r1: c.row, c1: c.col, r2: c.row, c2: c.col }; }
  if (!rg) throw new OpError(`범위 "${ref}" 형식이 올바르지 않습니다. 예: 성적!A1:E10`);
  return { sheet: sh, r1: rg.r1, c1: rg.c1, r2: Math.min(rg.r2, Math.max(sh.maxRow, rg.r1)), c2: Math.min(rg.c2, Math.max(sh.maxCol, rg.c1)) };
}

function outline(ws, name) {
  const d = load(ws, name);
  const b = build(d.source, name);
  return {
    name: d.name, title: b.book.title, theme: b.book.theme, hash: d.hash,
    sheets: b.book.sheets.map(sh => {
      let minR = 1e9, minC = 1e9, maxR = 0, maxC = 0, formulas = 0, charts = sh.charts.length;
      for (const c of sh.cells.values()) { if (c.kind === 'formula') formulas++; if (c.raw !== '' || c.kind === 'formula') { minR = Math.min(minR, c.r); minC = Math.min(minC, c.c); maxR = Math.max(maxR, c.r); maxC = Math.max(maxC, c.c); } }
      const used = maxR ? `${R.a1(minR, minC)}:${R.a1(maxR, maxC)}` : null;
      const errs = b.wb.diagnostics.filter(x => x.sheet === sh.name).length;
      return { name: sh.name, used, cells: sh.cells.size, formulas, errors: errs, charts, merges: sh.merges.length, freeze: sh.freeze, line: sh.node.line };
    }),
    names: Object.values(b.book.names).filter((v, i, arr) => arr.indexOf(v) === i).map(n => ({ id: n.name, ref: n.ref, value: n.value })),
    cells: b.book.sheets.reduce((a, s) => a + s.cells.size, 0), formulas: countFormulas(b.book), errors: b.wb.errorCount(),
  };
}

function get(ws, name, ref, opts) {
  opts = opts || {};
  const d = load(ws, name);
  const b = build(d.source, name);
  const r = parseRef(b.book, ref);
  const rows = [];
  for (let i = r.r1; i <= r.r2; i++) {
    const row = [];
    for (let j = r.c1; j <= r.c2; j++) {
      const cell = r.sheet.cells.get(i + ',' + j);
      if (opts.formulas) row.push(cell ? cell.raw : '');
      else if (opts.json) row.push({ v: plain(b.wb.cellValue(r.sheet.name, i, j)), raw: cell ? cell.raw : '', display: displayCell(b, r.sheet, i, j) });
      else row.push(displayCell(b, r.sheet, i, j));
    }
    rows.push(row);
  }
  return { name: d.name, sheet: r.sheet.name, range: `${R.a1(r.r1, r.c1)}:${R.a1(r.r2, r.c2)}`, rows, hash: d.hash };
}
function displayCell(b, sheet, i, j) {
  const v = b.wb.cellValue(sheet.name, i, j);
  const fmt = M.formatFor(sheet, i, j);
  if (fmt && v != null && !V.isErr(v)) { try { return F.format(fmt, V.scalar(v)); } catch (e) { /* fall through */ } }
  return b.wb.display(sheet.name, i, j);
}
function plain(v) { if (V.isErr(v)) return v.code; if (Array.isArray(v)) return v.map(row => row.map(plain)); return v; }

// ── 셀 텍스트 → 소스 교체 ──
function escapeCell(text, sep) {
  let t = String(text == null ? '' : text).replace(/\r?\n/g, ' ');
  if (sep === '|') t = t.replace(/\|/g, '\\|');
  if (sep === '\t') t = t.replace(/\t/g, ' ');
  return t;
}
function cellSpanOf(sheet, r, c) {
  const cell = sheet.cells.get(r + ',' + c);
  return cell && cell.span ? cell.span : null;
}
function applyEdits(source, edits) {
  edits.sort((a, b) => b.start - a.start);
  let out = source;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}
// 셀 여러 개를 한 번에 (스팬이 있는 셀만). 반환 {source, missing:[{r,c}]}
function patchCells(source, sheet, edits) {
  const list = [], missing = [];
  for (const e of edits) {
    const span = cellSpanOf(sheet, e.r, e.c);
    if (!span) { missing.push(e); continue; }
    const abs0 = span.grid.start + span.textStart, abs1 = span.grid.start + span.textEnd;
    list.push({ start: abs0, end: abs1, text: escapeCell(e.text, span.grid.sep) });
  }
  return { source: applyEdits(source, list), missing };
}

function setCells(ws, name, ref, values, opts) {
  opts = opts || {};
  const d = load(ws, name);
  const b = build(d.source, name);
  const r = parseRef(b.book, ref);
  const grid = Array.isArray(values) ? values : [[values]];
  const edits = [];
  for (let i = 0; i < grid.length; i++) for (let j = 0; j < (grid[i] || []).length; j++) {
    if (r.r1 + i > r.r2 || r.c1 + j > r.c2) continue;
    const v = grid[i][j];
    edits.push({ r: r.r1 + i, c: r.c1 + j, text: v == null ? '' : String(v) });
  }
  let source = d.source;
  let sheet = r.sheet;
  // 스팬이 없는 셀은 그리드를 확장해서 채웁니다 (1개씩).
  for (const e of edits.slice()) {
    if (cellSpanOf(sheet, e.r, e.c)) continue;
    source = setCellSingle(source, r.sheet.name, e.r, e.c, e.text);
    const bb = build(source, name);
    sheet = bb.book.sheetByName[r.sheet.name];
  }
  const patched = patchCells(source, sheet, edits.filter(e => cellSpanOf(sheet, e.r, e.c)));
  if (patched.missing.length) {
    let src2 = patched.source;
    for (const e of patched.missing) src2 = setCellSingle(src2, r.sheet.name, e.r, e.c, e.text);
    source = src2;
  } else source = patched.source;
  return writeSheet(ws, name, source, opts);
}

function setCellSingle(source, sheetName, r, c, text) {
  const m = M.buildModel(source, {});
  const sheet = m.book.sheetByName[sheetName];
  if (!sheet) throw new OpError(`시트 "${sheetName}"이(가) 없습니다.`);
  const span = cellSpanOf(sheet, r, c);
  if (span) return applyEdits(source, [{ start: span.grid.start + span.textStart, end: span.grid.start + span.textEnd, text: escapeCell(text, span.grid.sep) }]);
  // 그리드 확장: 시트의 첫 그리드(또는 가장 가까운)에 행/열을 늘려 씁니다.
  let g = sheet.grids[0];
  if (!g) {
    const markup = `\n  <grid at="${R.a1(r, c)}" sep="|">\n${escapeCell(text, '|')}\n  </grid>`;
    return P.splice(source, sheet.node.closeStart, sheet.node.closeStart, markup);
  }
  // 그리드 값 행렬 만들기
  const inner = source.slice(g.start, g.node.closeStart);
  const lines = [];
  let maxC = g.colCount;
  for (const ln of g.lines) {
    const row = [];
    for (let ci = 0; ci < g.colCount; ci++) {
      const cell = ln.cells[ci];
      row.push(cell ? inner.slice(cell.start, cell.end).trim() : '');
    }
    lines.push(row);
  }
  while (lines.length < r - g.origin.row + 1) lines.push([]);
  for (const row of lines) while (row.length < c - g.origin.col + 1) row.push('');
  lines[r - g.origin.row][c - g.origin.col] = escapeCell(text, g.sep);
  maxC = Math.max(maxC, c - g.origin.col + 1);
  const body = '\n' + lines.map(row => '  ' + row.map(v => v == null ? '' : v).join(' ' + (g.sep === '\t' ? '\t' : g.sep) + ' ') + '  ').join('\n') + '\n  ';
  return P.splice(source, g.start, g.node.closeStart, body);
}

function addTag(ws, name, sheetName, markup) {
  const d = load(ws, name);
  const b = build(d.source, name);
  const sh = sheetOf(b.book, sheetName);
  const before = b.wb.errorCount();
  const src = P.splice(d.source, sh.node.closeStart, sh.node.closeStart, '\n    ' + String(markup).trim());
  return writeSheet(ws, name, src, { baseErrors: before });
}

// ── 행/열 이동 ──
function shiftAttrRanges(source, op) {
  const shift = (txt) => String(txt).split(',').map(part => {
    const pieces = R.splitSheet(part.trim());
    if (pieces.sheet && pieces.sheet !== op.sheet) return part;
    const rg = R.parseRange(pieces.ref);
    if (!rg) return part;
    const shifted = R.shiftRange(rg, op);
    if (!shifted) return '#REF!';
    return (pieces.sheet ? R.quoteSheet(pieces.sheet) + '!' : '') + R.a1(shifted.r1, shifted.c1) + ':' + R.a1(shifted.r2, shifted.c2);
  }).join(',');
  const m = M.buildModel(source, {});
  const sh = m.book.sheetByName[op.sheet];
  if (!sh) return source;
  let seg = source.slice(sh.node.start, sh.node.end);
  seg = seg.replace(/(<(?:style|format|cond|validate|merge|filter|sort)\b[^>]*?\brange=")([^"]*)(")/g, (mm, a, v, z) => {
    const pieces = R.splitSheet(v);
    const rg = R.parseRange(pieces.ref);
    if (!rg) return mm;
    const sg = R.shiftRange(rg, op);
    return a + (sg ? (pieces.sheet ? R.quoteSheet(pieces.sheet) + '!' : '') + R.a1(sg.r1, sg.c1) + ':' + R.a1(sg.r2, sg.c2) : '#REF!') + z;
  });
  seg = seg.replace(/(<chart\b[^>]*?\bdata=")([^"]*)(")/g, (mm, a, v, z) => a + shift(v) + z);
  seg = seg.replace(/(<note\b[^>]*?\bref=")([^"]*)(")/g, (mm, a, v, z) => {
    const pieces = R.splitSheet(v); const rg = R.parseRange(pieces.ref);
    if (!rg) return mm;
    const sg = R.shiftRange(rg, op);
    return a + (sg ? (pieces.sheet ? R.quoteSheet(pieces.sheet) + '!' : '') + R.a1(sg.r1, sg.c1) + (sg.r1 === sg.r2 && sg.c1 === sg.c2 ? '' : ':' + R.a1(sg.r2, sg.c2)) : '#REF!') + z;
  });
  let out = source.slice(0, sh.node.start) + seg + source.slice(sh.node.end);
  // 다른 시트의 차트·이름 정의가 이 시트를 가리키면 그 참조도 갱신
  out = out.replace(/(<chart\b[^>]*?\bdata=")([^"]*)(")/g, (mm, a, v, z) => a + shift(v) + z);
  out = out.replace(/(<name\b[^>]*?\bref=")([^"]*)(")/g, (mm, a, v, z) => {
    const pieces = R.splitSheet(v); const rg = R.parseRange(pieces.ref);
    if (!rg) return mm;
    if (pieces.sheet && pieces.sheet !== op.sheet) return mm;
    const sg = R.shiftRange(rg, op);
    return a + (sg ? (pieces.sheet ? R.quoteSheet(pieces.sheet) + '!' : '') + R.a1(sg.r1, sg.c1) + ':' + R.a1(sg.r2, sg.c2) : '#REF!') + z;
  });
  return out;
}
function shiftGridAnchors(source, op) {
  if (op.action === 'move') return source; // 이동은 표 위치를 바꾸지 않습니다
  const m = M.buildModel(source, {});
  const sh = m.book.sheetByName[op.sheet];
  if (!sh) return source;
  let seg = source.slice(sh.node.start, sh.node.end);
  seg = seg.replace(/(<grid\b[^>]*?\bat=")([^"]*)(")/g, (mm, a, v, z) => {
    const c = R.parseCell(v); if (!c) return mm;
    const idx = op.type === 'row' ? c.row : c.col;
    const mv = R.moveIndex(idx, op);
    if (mv.state === 'ref') return mm;
    return a + R.a1(op.type === 'row' ? mv.index : c.row, op.type === 'col' ? mv.index : c.col) + z;
  }).replace(/(<chart\b[^>]*?\bat=")([^"]*)(")/g, (mm, a, v, z) => {
    const c = R.parseCell(v); if (!c) return mm;
    const idx = op.type === 'row' ? c.row : c.col;
    const mv = R.moveIndex(idx, op);
    if (mv.state === 'ref') return mm;
    return a + R.a1(op.type === 'row' ? mv.index : c.row, op.type === 'col' ? mv.index : c.col) + z;
  });
  return source.slice(0, sh.node.start) + seg + source.slice(sh.node.end);
}
function shiftFormulasInSource(source, sheetFilter, op) {
  const m = M.buildModel(source, {});
  const edits = [];
  for (const sh of m.book.sheets) {
    if (sheetFilter && sh.name !== sheetFilter) { /* 다른 시트의 참조도 함께 바뀌어야 합니다 */ }
    for (const cell of sh.cells.values()) {
      if (cell.kind !== 'formula' || !cell.span) continue;
      const shifted = R.shiftFormula(cell.raw, op, op.sheet, sh.name);
      if (shifted !== cell.raw) edits.push({ start: cell.span.grid.start + cell.span.textStart, end: cell.span.grid.start + cell.span.textEnd, text: shifted });
    }
  }
  return applyEdits(source, edits);
}
function gridLineEdit(source, sheetName, op) {
  const m = M.buildModel(source, {});
  const sh = m.book.sheetByName[sheetName];
  if (!sh) return source;
  const g = sh.grids.find(g => {
    const axis = op.type === 'row' ? 'row' : 'col';
    const origin = axis === 'row' ? g.origin.row : g.origin.col;
    const count = axis === 'row' ? g.rowCount : g.colCount;
    if (op.action === 'move') return op.at >= origin && op.at <= origin + count - 1 && op.to >= origin && op.to <= origin + count - 1;
    return op.at > origin && op.at <= origin + count; // 그리드 내부
  });
  if (!g) return source;
  const innerStart = g.start, innerEnd = g.node.closeStart;
  if (op.type === 'row') {
    const inner = source.slice(innerStart, innerEnd);
    const rawLines = inner.split('\n');
    const leading = (/^\n*/.exec(inner) || [''])[0].length; // 그리드 앞 빈 줄 수
    const at = op.at - g.origin.row + leading;
    if (op.action === 'insert') {
      const blank = '  ' + Array.from({ length: g.colCount }, () => '  ').join(' | ') + '  ';
      rawLines.splice(at, 0, blank);
      return P.splice(source, innerStart, innerEnd, rawLines.join('\n'));
    }
    if (op.action === 'delete') {
      rawLines.splice(at, op.count || 1);
      return P.splice(source, innerStart, innerEnd, rawLines.join('\n'));
    }
    if (op.action === 'move') {
      const to = op.to - g.origin.row + leading;
      const [ln] = rawLines.splice(at, 1); rawLines.splice(to, 0, ln);
      return P.splice(source, innerStart, innerEnd, rawLines.join('\n'));
    }
  } else {
    // 열: 각 줄을 셀로 나눠 삽입/삭제/이동 후 다시 정렬
    const inner = source.slice(innerStart, innerEnd);
    const rawLines = splitRawLines(inner);
    const atRel = op.at - g.origin.col;
    const out = rawLines.map(line => {
      if (!line.trim()) return line;
      let cells = splitLineCells(line, g.sep);
      if (op.action === 'insert') cells.splice(atRel, 0, '');
      else if (op.action === 'delete') cells.splice(atRel, op.count || 1);
      else if (op.action === 'move') { const [x] = cells.splice(atRel, 1); cells.splice(op.to - g.origin.col, 0, x); }
      return '  ' + cells.map(x => x.trim()).join(' ' + (g.sep === '\t' ? '\t' : g.sep) + ' ') + '  ';
    });
    return P.splice(source, innerStart, innerEnd, out.join('\n'));
  }
  return source;
}
function splitRawLines(inner) {
  const lines = inner.split('\n');
  // 앞/뒤 빈 줄은 그대로 두되 마지막 빈 줄 처리
  return lines;
}
function splitLineCells(line, sep) {
  if (sep === '\t') return line.split('\t');
  const out = []; let cur = '', i = 0;
  while (i < line.length) {
    if (line.startsWith(sep, i) && !(sep === '|' && i > 0 && line[i - 1] === '\\')) { out.push(cur); cur = ''; i += sep.length; continue; }
    cur += line[i++];
  }
  out.push(cur);
  return out;
}

function rowColOp(ws, name, op) {
  const d = load(ws, name);
  let src = d.source;
  src = shiftFormulasInSource(src, null, op);
  src = gridLineEdit(src, op.sheet, op);
  src = shiftGridAnchors(src, op);
  src = shiftAttrRanges(src, op);
  const before = build(d.source).wb.errorCount();
  const res = writeSheet(ws, name, src, { baseErrors: before + 1 });
  return Object.assign(res, { op: `${op.type === 'row' ? '행' : '열'} ${op.action === 'insert' ? '삽입' : op.action === 'delete' ? '삭제' : '이동'} ${op.at}${op.count ? ' ×' + op.count : ''}` });
}

function rowAdd(ws, name, sheet, at, count) { return rowColOp(ws, name, { type: 'row', action: 'insert', sheet, at: +at, count: +(count || 1) }); }
function rowRm(ws, name, sheet, at, count) { return rowColOp(ws, name, { type: 'row', action: 'delete', sheet, at: +at, count: +(count || 1) }); }
function rowMv(ws, name, sheet, from, to) { return rowColOp(ws, name, { type: 'row', action: 'move', sheet, at: +from, to: +to, count: 1 }); }
function colAdd(ws, name, sheet, at, count) { return rowColOp(ws, name, { type: 'col', action: 'insert', sheet, at: typeof at === 'string' ? R.colToNum(at) : +at, count: +(count || 1) }); }
function colRm(ws, name, sheet, at, count) { return rowColOp(ws, name, { type: 'col', action: 'delete', sheet, at: typeof at === 'string' ? R.colToNum(at) : +at, count: +(count || 1) }); }
function colMv(ws, name, sheet, from, to) { return rowColOp(ws, name, { type: 'col', action: 'move', sheet, at: typeof from === 'string' ? R.colToNum(from) : +from, to: typeof to === 'string' ? R.colToNum(to) : +to, count: 1 }); }

// ── 시트 관리 ──
function addSheet(ws, name, sheetName, opts) {
  opts = opts || {};
  const d = load(ws, name);
  const b = build(d.source, name);
  if (b.book.sheetByName[sheetName]) throw new OpError(`시트 "${sheetName}"이(가) 이미 있습니다.`);
  if (!/^[\uAC00-\uD7A3A-Za-z0-9 _.-]{1,31}$/.test(sheetName)) throw new OpError('시트 이름이 올바르지 않습니다. (한글·영문·숫자·공백·밑줄, 31자 이하)');
  const markup = `\n  <sheet name="${P.escapeAttr(sheetName)}">\n    <cols>A:120 B:90 C:90</cols>\n    <grid at="A1" sep="|">\n      ${(opts.body || '항목|값').split('|').join(' | ')}\n    </grid>\n  </sheet>`;
  return writeSheet(ws, name, P.splice(d.source, b.book.bookEl.closeStart, b.book.bookEl.closeStart, markup), { baseErrors: b.wb.errorCount() });
}
function removeSheet(ws, name, sheetName) {
  const d = load(ws, name);
  const b = build(d.source, name);
  const sh = sheetOf(b.book, sheetName);
  if (b.book.sheets.length <= 1) throw new OpError('마지막 시트는 삭제할 수 없습니다.');
  let s = sh.node.start, e = sh.node.end;
  while (s > 0 && /[ \t]/.test(d.source[s - 1])) s--;
  if (d.source[e] === '\n') e++;
  return writeSheet(ws, name, P.splice(d.source, s, e, ''), { baseErrors: b.wb.errorCount() });
}
function renameSheet(ws, name, from, to) {
  const d = load(ws, name);
  const b = build(d.source, name);
  const sh = sheetOf(b.book, from);
  if (!/^[\uAC00-\uD7A3A-Za-z0-9 _.-]{1,31}$/.test(to)) throw new OpError('시트 이름이 올바르지 않습니다.');
  if (b.book.sheetByName[to]) throw new OpError(`시트 "${to}"이(가) 이미 있습니다.`);
  let src = P.setAttr(d.source, sh.node, 'name', to);
  // 수식·이름 정의의 시트 참조 바꾸기
  const m2 = M.buildModel(src, {});
  const edits = [];
  const re = new RegExp('(^|[^A-Za-z0-9_\uAC00-\uD7A3])' + from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '!', 'g');
  for (const s2 of m2.book.sheets) for (const cell of s2.cells.values()) {
    if (cell.kind !== 'formula' || !cell.span) continue;
    const raw2 = cell.raw.replace(re, (mm, p) => p + R.quoteSheet(to) + '!');
    if (raw2 !== cell.raw) edits.push({ start: cell.span.grid.start + cell.span.textStart, end: cell.span.grid.start + cell.span.textEnd, text: raw2 });
  }
  src = applyEdits(src, edits);
  src = src.replace(/(<(?:name|chart)\b[^>]*?\bref=")([^"]*)(")/g, (mm, a, v, z) => a + v.replace(re, (x, p) => p + R.quoteSheet(to) + '!') + z);
  return writeSheet(ws, name, src, { baseErrors: b.wb.errorCount() });
}
function moveSheet(ws, name, from, to) {
  const d = load(ws, name);
  const b = build(d.source, name);
  const arr = b.book.sheets;
  const f = arr.findIndex(s => s.name === from), t = arr.findIndex(s => s.name === to);
  if (f < 0) throw new OpError(`시트 "${from}"이(가) 없습니다.`);
  if (t < 0) throw new OpError(`시트 "${to}"이(가) 없습니다.`);
  if (f === t) return { ok: true, name, sheets: arr.length };
  const texts = arr.map(s => d.source.slice(s.node.start, s.node.end));
  const [mv] = texts.splice(f, 1); texts.splice(t, 0, mv);
  const src = P.splice(d.source, arr[0].node.start, arr[arr.length - 1].node.end, texts.join('\n\n  '));
  return writeSheet(ws, name, src, { baseErrors: b.wb.errorCount() });
}

// ── 계산·검사 ──
function calc(ws, name, expr, sheetName) {
  const d = load(ws, name);
  const b = build(d.source, name);
  if (!expr) {
    return { name: d.name, values: b.book.sheets.map(sh => ({ sheet: sh.name, cells: sh.cells.size, errors: b.wb.diagnostics.filter(x => x.sheet === sh.name).length })), errors: b.wb.diagnostics };
  }
  const sh = sheetOf(b.book, sheetName);
  const r = b.wb.evalExpr(expr, sh.name, { row: 1, col: 1 });
  return { name: d.name, expr, result: plain(r.value), display: V.display(r.value), error: r.parseError || (V.isErr(r.value) ? r.value.code : undefined) };
}
function validate(ws, name) {
  const d = load(ws, name);
  const { b, diagnostics } = diagnose(ws, d.source);
  const err = diagnostics.filter(x => x.level === 'error').length, warn = diagnostics.filter(x => x.level === 'warn').length;
  return { name: d.name, ok: err === 0, errors: err, warnings: warn, diagnostics };
}
function check(ws, name) {
  const d = load(ws, name);
  const b = build(d.source, name);
  const issues = [];
  const add = (type, message, where) => issues.push({ type, message, where });
  let cells = 0;
  for (const sh of b.book.sheets) {
    cells += sh.cells.size;
    // 숫자가 문자열로 저장됨
    for (const c of sh.cells.values()) {
      if (c.kind === 'string' && /^[+-]?\d[\d,]*\.?\d*$/.test(String(c.raw).replace(/^'/, ''))) add('number-as-text', `${sh.name}!${R.a1(c.r, c.c)} "${c.raw}" 이(가) 문자열입니다. 숫자로 쓰면 합계에 들어갑니다.`, `${sh.name}!${R.a1(c.r, c.c)}`);
      if (c.kind === 'string' && /^=/.test(c.raw.trim()) && c.raw.trim()[0] === "'") add('formula-as-text', `${sh.name}!${R.a1(c.r, c.c)} 수식이 문자열로 저장되어 계산되지 않습니다.`, `${sh.name}!${R.a1(c.r, c.c)}`);
    }
    // 빈 헤더
    for (const g of sh.grids) {
      if (!g.lines.length) continue;
      const head = g.lines[0];
      const firstRow = head.cells.map(cs => d.source.slice(g.start + cs.start, g.start + cs.end).trim());
      if (firstRow.some(x => x === '') && firstRow.some(x => x !== '')) add('empty-header', `${sh.name}: 표 첫 줄에 빈 머리글이 있습니다. (${R.a1(g.origin.row, g.origin.col)} 행)`, `${sh.name}!${R.a1(g.origin.row, g.origin.col)}`);
      // 중복 키: 첫 열이 같은 행이 2개 이상
      const seen = new Map();
      for (let li = 1; li < g.lines.length; li++) {
        const cs = g.lines[li].cells[0];
        if (!cs) continue;
        const v = d.source.slice(g.start + cs.start, g.start + cs.end).trim();
        if (!v) continue;
        if (seen.has(v)) add('duplicate-key', `${sh.name}: 첫 열 값 "${v}" 이(가) ${seen.get(v) + 1}행과 ${g.origin.row + li}행에 중복됩니다.`, `${sh.name}!${R.a1(g.origin.row + li, g.origin.col)}`);
        else seen.set(v, g.origin.row + li - 1);
      }
    }
    // 범위 불일치: 서식/차트가 데이터 밖
    for (const f of sh.formats) {
      let has = false;
      for (const c of sh.cells.values()) if (c.raw !== '' && c.r >= f.r1 && c.r <= f.r2 && c.c >= f.c1 && c.c <= f.c2) { has = true; break; }
      if (!has) add('range-mismatch', `${sh.name}: <format range="${f.range}"> 안에 값이 없습니다.`, `${sh.name}!${R.a1(f.r1, f.c1)}`);
    }
    for (const ch of sh.charts) {
      for (const part of String(ch.data).split(',')) {
        const pieces = R.splitSheet(part);
        const rg = R.parseRange(pieces.ref);
        if (!rg) { add('broken-ref', `${sh.name}: 차트 데이터 "${part}" 범위가 잘못되었습니다.`); continue; }
        const target = b.book.sheetByName[pieces.sheet || sh.name];
        if (!target) { add('broken-ref', `${sh.name}: 차트 데이터 시트 "${pieces.sheet}"이(가) 없습니다.`); continue; }
        const blank = ![...target.cells.values()].some(c => c.raw !== '' && c.r >= rg.r1 && c.r <= rg.r2 && c.c >= rg.c1 && c.c <= rg.c2);
        if (blank) add('range-mismatch', `${sh.name}: 차트 "${ch.title || ch.type}" 의 데이터 범위 ${part} 가 비어 있습니다.`);
      }
    }
    // 깨진 참조
    for (const dg of b.wb.diagnostics) if (dg.sheet === sh.name && V.isErr(b.wb.values.get(D.keyOf(sh.name, dg.row, dg.col))) && b.wb.values.get(D.keyOf(sh.name, dg.row, dg.col)).code === '#REF!') add('broken-ref', `${dg.cell}: #REF!`, `${sh.name}!${dg.cell}`);
    if (sh.cells.size > 100000) add('too-large', `${sh.name}: 셀 ${sh.cells.size}개 — 권장 상한(100,000)을 넘었습니다.`, sh.name);
  }
  if (cells > 1000000) add('too-large', `전체 셀 ${cells}개 — 1,000,000셀을 넘어 성능이 크게 떨어집니다.`);
  return { name: d.name, ok: issues.filter(i => i.type !== 'too-large').length === 0, issues, cells, sheets: b.book.sheets.length, formulas: countFormulas(b.book), errors: b.wb.errorCount() };
}

function undo(ws, name, id) {
  const dir = ws.historyDir(name, 'cs');
  if (!fs.existsSync(dir)) throw new OpError('되돌릴 이전 버전이 없습니다.');
  const list = fs.readdirSync(dir).filter(f => f.endsWith('.cs.html')).sort().reverse();
  if (!list.length) throw new OpError('되돌릴 이전 버전이 없습니다.');
  const pick = id ? list.find(f => f.startsWith(id)) : list[0];
  if (!pick) throw new OpError(`버전 "${id}"을(를) 찾을 수 없습니다.`);
  const src = normalize(fs.readFileSync(path.join(dir, pick), 'utf8'));
  const res = writeSheet(ws, name, src, { force: true });
  return Object.assign(res, { restored: K.stripExt(pick) });
}
function history(ws, name) {
  const dir = ws.historyDir(name, 'cs');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.cs.html')).sort().reverse().map(f => ({ id: K.stripExt(f), size: fs.statSync(path.join(dir, f)).size }));
}

function templateNames() { return ['budget', 'grades', 'inventory', 'survey', 'schedule', 'blank']; }
function templateSource(name) {
  const f = path.join(__dirname, '..', 'engine', 'templates', name + '.cs.html');
  if (!fs.existsSync(f)) throw new OpError(`템플릿 "${name}"이(가) 없습니다. (가능: ${templateNames().join(', ')})`);
  const src = fs.readFileSync(f, 'utf8');
  // The blank sheet carries nothing but a title; in English mode that title should be English.
  // The other templates are Korean sample content (like the sample documents), left as written.
  if (name === 'blank') return src.replace(/<book title="[^"]*"/, `<book title="${require('../engine/i18n-messages.js').t('새 시트')}"`);
  return src;
}
function newSheet(ws, name, opts) {
  opts = opts || {};
  name = ws.safeName(name, 'cs');
  if (ws.exists(name, 'cs')) throw new OpError(`시트 "${name}"이(가) 이미 있습니다.`);
  const tpl = opts.template || 'blank';
  const src = opts.source ? normalize(opts.source) : templateSource(tpl);
  return writeSheet(ws, name, src, { force: !!opts.force });
}

function info(ws, o) {
  o = o || {};
  const script = path.resolve(__dirname, '..', 'bin', 'tray-point.js');
  return {
    name: 'TRAY Sheet (코셀)', version: require('../package.json').version, root: ws.root, cli: `node "${script}" sheet`,
    mcp: { mcpServers: { 'tray-point': { command: 'node', args: [script, 'mcp', '--root', ws.root] } } },
  };
}

module.exports = {
  load, build, diagnose, writeSheet, listSheets, outline, get, setCells, setCellSingle, addTag,
  rowAdd, rowRm, rowMv, colAdd, colRm, colMv, addSheet, removeSheet, renameSheet, moveSheet,
  shiftFormulasInSource, gridLineEdit, shiftAttrRanges, shiftGridAnchors, materializeImports,
  calc, validate, check, undo, history, newSheet, templateNames, templateSource, info, countFormulas, parseRef, plain,
};
