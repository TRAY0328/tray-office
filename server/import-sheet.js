/*
 * 코셀 · 가져오기 (CSV/TSV/XLSX → .cs.html)
 *   - csv/tsv: RFC 4180 (따옴표·줄바꿈·BOM). UTF-8/UTF-8-BOM 보장, --encoding 으로 CP949 시도.
 *   - xlsx: zip 해제(zlib) → sharedStrings/styles/sheet XML → 값·수식·기본 서식.
 *     지원하지 않는 요소(차트·피벗·매크로·외부 링크)는 warnings 로 알리고 조용히 버리지 않습니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ops = require('./ops.js');
const sheetOps = require('./sheet-ops.js');
const M = require('../engine/sheet-model.js');
const R = require('../engine/formula/refs.js');
const V = require('../engine/formula/values.js');
const { readZip } = require('./zip.js');
const X = require('./xml-lite.js');

const MAX_FILE = 50 * 1024 * 1024;
const MAX_CELLS = 1000000;
function decodeXml(t) {
  return String(t == null ? '' : t).replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, g) => {
    if (g[0] === '#') { const code = g[1].toLowerCase() === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10); try { return String.fromCodePoint(code); } catch (e) { return m; } }
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[g.toLowerCase()];
  });
}

// ───────── CSV/TSV ─────────
function parseDelimited(text, sep) {
  const rows = [];
  let row = [], field = '', i = 0, quoted = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (ch === '"') { quoted = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { quoted = true; i++; continue; }
    if (ch === sep) { row.push(field); field = ''; i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += ch; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  // 끝의 빈 줄 제거
  while (rows.length && rows[rows.length - 1].every(x => x === '')) rows.pop();
  return rows;
}
function escapeCell(text, sep) {
  let t = String(text == null ? '' : text).replace(/\r?\n/g, ' ');
  if (sep === '|') t = t.replace(/\|/g, '\\|');
  return t;
}
function needsQuote(text, sep) {
  const t = String(text);
  if (/^[=+\-@]/.test(t)) return true; // 수식/CSV 인젝션으로 해석되지 않게 문자열 고정
  if (/^0\d/.test(t)) return true;      // 007
  if (/^(TRUE|FALSE)$/i.test(t)) return true;
  if (/^\d{4}[-./]\d{1,2}[-./]\d{1,2}$/.test(t)) return true; // 날짜는 자동 변환되므로 문자열 유지? 아니오 — 날짜로 두는 편이 계산에 좋음
  return false;
}
function matrixToSource(matrix, opts) {
  opts = opts || {};
  const title = opts.title || opts.sheetName || '가져온 시트';
  const sheetName = (opts.sheetName || title).replace(/[\[\]:*?/\\]/g, '').slice(0, 31) || 'Sheet1';
  const maxC = Math.max(0, ...matrix.map(r => r.length));
  const lines = matrix.map(row => {
    const cells = [];
    for (let c = 0; c < maxC; c++) cells.push(escapeCell(row[c] == null ? '' : row[c], '|'));
    return '      ' + cells.join(' | ');
  });
  const warnings = [];
  const cellCount = matrix.reduce((a, r) => a + Math.max(r.length, maxC), 0);
  if (cellCount > MAX_CELLS) warnings.push(`셀 ${cellCount}개 — 1,000,000셀을 넘어 편집이 느릴 수 있습니다.`);
  const widths = {};
  for (let c = 1; c <= Math.min(maxC, 20); c++) {
    let w = 8;
    for (let r = 0; r < Math.min(matrix.length, 60); r++) w = Math.max(w, String((matrix[r] || [])[c - 1] || '').length);
    widths[c] = Math.min(320, Math.max(60, w * 9));
  }
  const src = `<book title="${X.escape ? '' : ''}${String(title).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" theme="tray-white" locale="ko-KR">
  <sheet name="${sheetName.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" freeze="1,0">
    <cols>${Object.entries(widths).map(([c, w]) => `${R.numToCol(+c)}:${Math.round(w)}`).join(' ')}</cols>
    <grid at="A1" sep="|">
${lines.join('\n')}
    </grid>
  </sheet>
</book>
`;
  return { source: src, sheetName, warnings };
}

// ───────── XLSX 읽기 ─────────
function partText(entries, name) {
  const e = entries.find(x => x.name === name || x.name.toLowerCase() === name.toLowerCase());
  return e ? e.data.toString('utf8') : null;
}
function findPart(entries, name) {
  const n = String(name).replace(/^\/+/, '');
  return entries.find(x => x.name === n || x.name === 'xl/' + n || x.name.toLowerCase() === n.toLowerCase());
}
function parseXlsx(buf, fileName) {
  const entries = readZip(buf);
  const warnings = [];
  if (!partText(entries, 'xl/workbook.xml')) throw new ops.OpError('xlsx 안에 xl/workbook.xml 이 없습니다. 올바른 엑셀 파일인지 확인하세요.');
  if (entries.some(e => /vbaProject\.bin$/i.test(e.name))) warnings.push('매크로(VBA)는 지원하지 않습니다 — 값·수식만 가져옵니다.');
  if (entries.some(e => /externalLink/i.test(e.name))) warnings.push('외부 링크는 가져오지 않습니다.');
  if (entries.some(e => /pivotCache|pivotTable/i.test(e.name))) warnings.push('피벗 테이블은 가져오지 않습니다 (원본 셀 값만).');
  const wb = X.parse(partText(entries, 'xl/workbook.xml'));
  const rels = X.parse(partText(entries, 'xl/_rels/workbook.xml.rels') || '<Relationships/>');
  const relMap = {};
  X.findAll(rels, 'Relationship').forEach(r => { relMap[r.attrs.Id] = r.attrs.Target; });
  const sheetEls = X.findAll(wb, 'sheet');
  // sharedStrings
  const sst = [];
  const sstText = partText(entries, 'xl/sharedStrings.xml');
  if (sstText) X.findAll(X.parse(sstText), 'si').forEach(si => sst.push(X.findAll(si, 't').map(t => decodeXml(X.textOf(t))).join('')));
  // styles
  const stylesText = partText(entries, 'xl/styles.xml');
  const numFmt = {}; const xfList = []; const fonts = []; const fills = [];
  if (stylesText) {
    const st = X.parse(stylesText);
    X.findAll(st, 'numFmt').forEach(n => { numFmt[+n.attrs.numFmtId] = n.attrs.formatCode; });
    X.findAll(st, 'font').forEach(f => fonts.push({ bold: X.findAll(f, 'b').length > 0, italic: X.findAll(f, 'i').length > 0, color: (X.findAll(f, 'color')[0] || { attrs: {} }).attrs.rgb }));
    X.findAll(st, 'fill').forEach(f => { const pf = X.findAll(f, 'patternFill')[0]; fills.push(pf ? { type: pf.attrs.patternType, fg: (X.findAll(pf, 'fgColor')[0] || { attrs: {} }).attrs.rgb } : null); });
    const cellXfs = X.findAll(st, 'cellXfs')[0];
    if (cellXfs) X.findAll(cellXfs, 'xf').forEach(x => xfList.push({ numFmtId: +(x.attrs.numFmtId || 0), fontId: +(x.attrs.fontId || 0), fillId: +(x.attrs.fillId || 0), align: (X.findAll(x, 'alignment')[0] || { attrs: {} }).attrs.horizontal, wrap: (X.findAll(x, 'alignment')[0] || { attrs: {} }).attrs.wrapText }));
  }
  const BUILTIN = { 0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 14: 'yyyy-mm-dd', 22: 'yyyy-mm-dd hh:mm', 49: '@' };
  const fmtCode = id => numFmt[id] != null ? numFmt[id] : (BUILTIN[id] || null);
  const isDateCode = code => code && /[ymdhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) && !/[#0]/.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, ''));

  const sheets = [];
  for (let si = 0; si < sheetEls.length; si++) {
    const el = sheetEls[si];
    const target = relMap[el.attrs['r:id']] || ('worksheets/sheet' + (si + 1) + '.xml');
    const xml = findPart(entries, target);
    if (!xml) { warnings.push(`시트 "${el.attrs.name}" XML 을 찾지 못했습니다.`); continue; }
    const root = X.parse(xml.data.toString('utf8'));
    if (X.findAll(root, 'drawing').length) warnings.push(`시트 "${el.attrs.name}": 차트·도형은 가져오지 않습니다.`);
    if (X.findAll(root, 'tableParts').length) warnings.push(`시트 "${el.attrs.name}": 표(Table) 개체는 일반 셀로 가져옵니다.`);
    const cells = new Map();
    let maxRow = 0, maxCol = 0;
    const shared = {};
    for (const c of X.findAll(root, 'c')) {
      const ref = c.attrs.r; if (!ref) continue;
      const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(ref); if (!m) continue;
      const col = R.colToNum(m[1]), row = +m[2];
      maxRow = Math.max(maxRow, row); maxCol = Math.max(maxCol, col);
      const t = c.attrs.t || 'n';
      const fEl = X.findAll(c, 'f')[0];
      const vEl = X.findAll(c, 'v')[0];
      const isEl = X.findAll(c, 'is')[0];
      let formula = null;
      if (fEl) {
        let f = decodeXml(X.textOf(fEl));
        if (fEl.attrs.t === 'shared') {
          if (f) { shared[fEl.attrs.si] = { f, row, col }; }
          else if (shared[fEl.attrs.si]) { const base = shared[fEl.attrs.si]; f = R.offsetFormula('=' + base.f, row - base.row, col - base.col).slice(1); }
          else warnings.push(`${ref}: 공유 수식을 해석하지 못했습니다.`);
        }
        if (f) formula = f;
      }
      let value = '';
      if (isEl) value = X.findAll(isEl, 't').map(x => decodeXml(X.textOf(x))).join('');
      else if (vEl) {
        const raw = decodeXml(X.textOf(vEl));
        if (t === 's') value = sst[+raw] != null ? sst[+raw] : '';
        else if (t === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else if (t === 'e') { value = raw; warnings.push(`${ref}: 오류값 ${raw} 은 문자열로 가져옵니다.`); }
        else value = raw;
      }
      const xf = xfList[+(c.attrs.s || 0)] || { numFmtId: 0 };
      cells.set(row + ',' + col, { row, col, value, formula, t, xf: +(c.attrs.s || 0), numFmtId: xf.numFmtId });
    }
    const merges = X.findAll(root, 'mergeCell').map(m => R.parseRange(m.attrs.ref)).filter(Boolean);
    const cols = X.findAll(root, 'col').map(c => ({ min: +c.attrs.min, max: +c.attrs.max, width: +(c.attrs.width || 0) }));
    const pane = (X.findAll(root, 'pane')[0] || { attrs: {} }).attrs;
    const freeze = { rows: +(pane.ySplit || 0), cols: +(pane.xSplit || 0) };
    const validates = [];
    for (const dv of X.findAll(root, 'dataValidation')) {
      const rg = R.parseRange(dv.attrs.sqref);
      if (!rg) continue;
      const f1 = decodeXml(X.textOf((X.findAll(dv, 'formula1')[0] || { text: '' })));
      const f2 = decodeXml(X.textOf((X.findAll(dv, 'formula2')[0] || { text: '' })));
      const typeMap = { whole: 'integer', decimal: 'number', list: 'list', date: 'date', textLength: 'text-length' };
      const type = typeMap[dv.attrs.type];
      if (!type) continue;
      validates.push({ range: `${R.a1(rg.r1, rg.c1)}:${R.a1(rg.r2, rg.c2)}`, type, min: f1 || undefined, max: f2 || undefined, list: type === 'list' ? String(f1).replace(/^"|"$/g, '') : undefined, message: dv.attrs.error });
    }
    const conds = [];
    for (const cf of X.findAll(root, 'conditionalFormatting')) {
      const rg = R.parseRange(cf.attrs.sqref);
      for (const rule of X.findAll(cf, 'cfRule')) {
        const map = { lessThan: 'lt', greaterThan: 'gt', lessThanOrEqual: 'le', greaterThanOrEqual: 'ge', equal: 'eq', notEqual: 'ne', between: 'between' };
        const r = map[rule.attrs.operator];
        if (!r) { warnings.push(`조건부 서식 "${rule.attrs.type}" 은 가져오지 않습니다.`); continue; }
        const fs = X.findAll(rule, 'formula').map(f => decodeXml(X.textOf(f)));
        if (rg) conds.push({ range: `${R.a1(rg.r1, rg.c1)}:${R.a1(rg.r2, rg.c2)}`, rule: r, value: fs[0], value2: fs[1] });
      }
    }
    if (X.findAll(root, 'legacyDrawing').length) warnings.push(`시트 "${el.attrs.name}": 메모는 가져오지 않습니다.`);
    sheets.push({ name: el.attrs.name || ('Sheet' + (si + 1)), cells, maxRow, maxCol, merges, cols, freeze, validates, conds });
  }
  // 이름 정의
  const names = [];
  X.findAll(wb, 'definedName').forEach(n => { if (n.attrs.name && !/^_xlnm/.test(n.attrs.name)) names.push({ id: n.attrs.name, ref: decodeXml(n.text || '').replace(/^=/, '') }); });
  return { sheets, names, warnings, sst, styles: { numFmt, xfList, fonts, fills, fmtCode, isDateCode } };
}

// 스타일/서식 태그를 행 구간 단위로 묶습니다.
function styleTagsFor(sheet, styles) {
  const runs = new Map();
  const keyOf = (st) => JSON.stringify(st);
  const all = [];
  for (const cell of sheet.cells.values()) {
    const xf = styles.xfList[cell.xf] || {};
    const code = styles.fmtCode(cell.numFmtId || 0);
    const st = {};
    const font = styles.fonts[xf.fontId] || {};
    if (font.bold) st.bold = true;
    if (font.italic) st.italic = true;
    if (xf.align) st.align = xf.align;
    if (xf.wrap === '1' || xf.wrap === true) st.wrap = true;
    const fill = styles.fills[xf.fillId];
    if (fill && fill.fg && fill.type === 'solid' && /^[0-9A-Fa-f]{6,8}$/.test(fill.fg)) st.bg = '#' + fill.fg.slice(-6);
    if (font.color && /^[0-9A-Fa-f]{6,8}$/.test(font.color)) st.color = '#' + font.color.slice(-6);
    if (!Object.keys(st).length && !code) continue;
    all.push({ r: cell.row, c: cell.col, st, code });
  }
  const tags = [];
  const group = (items, kind) => {
    items.sort((a, b) => a.r - b.r || a.c - b.c);
    for (const it of items) {
      const last = tags[tags.length - 1];
      if (last && last.kind === kind && last.r2 === it.r && last.c2 === it.c - 1 && JSON.stringify(last.payload) === JSON.stringify(it.payload)) last.c2 = it.c;
      else tags.push({ kind, r1: it.r, c1: it.c, r2: it.r, c2: it.c, payload: it.payload });
    }
  };
  group(all.filter(x => Object.keys(x.st).length).map(x => ({ r: x.r, c: x.c, payload: x.st })), 'style');
  const fmtItems = [];
  for (const x of all) {
    if (!x.code || x.code === 'General' || x.code === '@') continue;
    const code = x.code;
    let f;
    if (/[ymdhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) && !/[#0]/.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, ''))) f = { type: 'date', pattern: code };
    else if (code.includes('%')) f = { type: 'percent', decimals: (code.split('.')[1] || '').replace(/[^0#]/g, '').length };
    else if (/₩|\\₩|\$|"원"/.test(code)) f = { type: 'currency', decimals: (code.split('.')[1] || '').replace(/[^0#]/g, '').length };
    else f = { type: 'number', decimals: (code.split('.')[1] || '').replace(/[^0#]/g, '').length, thousands: /#,##/.test(code) };
    fmtItems.push({ r: x.r, c: x.c, payload: f });
  }
  group(fmtItems, 'format');
  return tags.map(t => {
    const range = `${R.a1(t.r1, t.c1)}:${R.a1(t.r2, t.c2)}`;
    if (t.kind === 'style') return `<style range="${range}" ${Object.entries(t.payload).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`;
    const f = t.payload;
    return `<format range="${range}" ${Object.entries(f).filter(([k, v]) => v !== '' && v != null && v !== false).map(([k, v]) => `${k}="${String(v).replace(/"/g, '&quot;')}"`).join(' ')}/>`;
  });
}

function xlsxToSource(parsed, opts) {
  opts = opts || {};
  const warnings = parsed.warnings.slice();
  const notes = [];
  const sheetBlocks = parsed.sheets.map((sheet, si) => {
    const maxR = Math.max(sheet.maxRow, 1), maxC = Math.max(sheet.maxCol, 1);
    if (!sheet.cells.size) return '';
    const lines = [];
    for (let r = 1; r <= maxR; r++) {
      const cells = [];
      for (let c = 1; c <= maxC; c++) {
        const cell = sheet.cells.get(r + ',' + c);
        if (!cell) { cells.push(''); continue; }
        if (cell.formula) cells.push(escapeCell('=' + cell.formula, '|'));
        else {
          let t = cell.value == null ? '' : String(cell.value);
          if (t.includes('\n')) { t = t.replace(/\r?\n/g, ' '); notes.push(`${sheet.name}!${R.a1(r, c)}: 줄바꿈이 있는 셀은 한 줄로 합쳤습니다.`); }
          if (!cell.formula && needsQuote(t, '|') && !/^\d{4}[-./]\d{1,2}[-./]\d{1,2}$/.test(t)) t = "'" + t;
          cells.push(escapeCell(t, '|'));
        }
      }
      lines.push('      ' + cells.join(' | '));
    }
    const cols = sheet.cols.map(c => {
      const out = [];
      for (let i = c.min; i <= Math.min(c.max, c.min + 3); i++) out.push(`${R.numToCol(i)}:${Math.max(40, Math.round((c.width || 8.43) * 7))}`);
      return out.join(' ');
    }).filter(Boolean).join(' ');
    const tags = [];
    const st = styleTagsFor(sheet, parsed.styles);
    tags.push(...st);
    for (const m of sheet.merges) tags.push(`<merge range="${R.a1(m.r1, m.c1)}:${R.a1(m.r2, m.c2)}"/>`);
    for (const v of sheet.validates) tags.push(`<validate range="${v.range}" type="${v.type}"${v.min != null ? ` min="${v.min}"` : ''}${v.max != null ? ` max="${v.max}"` : ''}${v.list ? ` list="${String(v.list).replace(/"/g, '')}"` : ''}${v.message ? ` message="${String(v.message).replace(/"/g, '&quot;')}"` : ''}/>`);
    for (const c of sheet.conds) tags.push(`<cond range="${c.range}" rule="${c.rule}" value="${String(c.value == null ? '' : c.value).replace(/"/g, '&quot;')}"${c.value2 != null ? ` value2="${String(c.value2).replace(/"/g, '&quot;')}"` : ''}/>`);
    return `  <sheet name="${String(sheet.name).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"${sheet.freeze.rows || sheet.freeze.cols ? ` freeze="${sheet.freeze.rows},${sheet.freeze.cols}"` : ''}>
    ${cols ? `<cols>${cols}</cols>` : ''}
    <grid at="A1" sep="|">
${lines.join('\n')}
    </grid>
${tags.map(t => '    ' + t).join('\n')}
  </sheet>`;
  }).filter(Boolean);
  if (!sheetBlocks.length) throw new ops.OpError('가져올 시트에 값이 없습니다.');
  const names = parsed.names.length ? `  <names>\n${parsed.names.map(n => `    <name id="${String(n.id).replace(/"/g, '')}" ref="${String(n.ref).replace(/"/g, '&quot;')}"/>`).join('\n')}\n  </names>` : '';
  const title = opts.title || (opts.sheetName ? opts.sheetName : path.basename(opts.file || '엑셀', path.extname(opts.file || ''))) || '가져온 시트';
  const src = `<book title="${String(title).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" theme="tray-white" locale="ko-KR">
${sheetBlocks.join('\n')}
${names}
</book>
`;
  warnings.push(...notes);
  return { source: src, sheets: parsed.sheets.map(s => s.name), warnings: warnings.filter((w, i, a) => a.indexOf(w) === i) };
}

function decodeBuffer(buf, encoding) {
  if (buf.charCodeAt && buf.charCodeAt(0) === 0xfeff) buf = buf.slice(1);
  if (!encoding || /^utf-?8$/i.test(encoding)) return buf.toString('utf8');
  try { return new TextDecoder(encoding).decode(buf); }
  catch (e) { throw new ops.OpError(`인코딩 "${encoding}" 을 지원하지 않습니다. (UTF-8 또는 cp949/euc-kr)`); }
}

function importFile(ws, name, file, opts) {
  opts = opts || {};
  if (!file || file === true) throw new ops.OpError('가져올 파일 경로가 필요합니다. (--file 경로)');
  const abs = path.resolve(String(file));
  if (!fs.existsSync(abs)) throw new ops.OpError(`파일이 없습니다: ${abs}`);
  const st = fs.statSync(abs);
  if (st.size > MAX_FILE) throw new ops.OpError(`파일이 너무 큽니다 (${(st.size / 1048576).toFixed(1)}MB, 상한 50MB).`);
  const ext = path.extname(abs).toLowerCase();
  let src, warnings = [], format, sheets = 1, rows = 0, cells = 0;
  if (ext === '.xlsx' || ext === '.xlsm') {
    const parsed = parseXlsx(fs.readFileSync(abs), path.basename(abs));
    const r = xlsxToSource(parsed, { sheetName: opts.sheetName, file: abs });
    src = r.source; warnings = r.warnings; format = 'xlsx'; sheets = r.sheets.length;
    cells = parsed.sheets.reduce((a, s) => a + s.cells.size, 0);
    rows = Math.max(...parsed.sheets.map(s => s.maxRow), 0);
    if (ext === '.xlsm') warnings.push('xlsm 매크로 통합문서 — 매크로는 가져오지 않습니다.');
  } else if (ext === '.csv' || ext === '.tsv' || ext === '.txt' || opts.delimiter) {
    const buf = fs.readFileSync(abs);
    const text = decodeBuffer(buf, opts.encoding || 'utf-8');
    const sep = opts.delimiter ? String(opts.delimiter) : ext === '.tsv' ? '\t' : ',';
    const matrix = parseDelimited(text, sep);
    if (!matrix.length) throw new ops.OpError('파일에 값이 없습니다.');
    const r = matrixToSource(matrix, { title: opts.title || path.basename(abs, ext), sheetName: opts.sheetName });
    src = r.source; warnings = r.warnings; format = ext === '.tsv' ? 'tsv' : 'csv';
    rows = matrix.length; cells = matrix.reduce((a, x) => a + x.length, 0);
    if (cells > MAX_CELLS) throw new ops.OpError(`셀 ${cells}개 — 1,000,000셀 상한을 넘었습니다.`);
  } else {
    throw new ops.OpError(`지원하지 않는 파일 형식 "${ext}". csv|tsv|xlsx`);
  }
  const res = sheetOps.writeSheet(ws, name, src, { force: false });
  const v = sheetOps.validate(ws, name);
  return { ok: true, name: res.name, format, sheets, rows, cells, warnings, errors: v.errors, diagnostics: v.diagnostics.filter(d => d.level === 'error').slice(0, 8), note: '가져온 뒤 validate 로 0오류를 확인하고, 서식은 필요한 부분만 다시 지정하세요.' };
}

module.exports = { importFile, parseDelimited, parseXlsx, xlsxToSource, matrixToSource, decodeBuffer };
