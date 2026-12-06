/*
 * 코셀 · 내보내기 (CSV/TSV/MD/단일 HTML/PDF/XLSX) — 런타임 의존성 0
 *   xlsx 는 OOXML(zip) 을 직접 만듭니다. 수식은 <f> + 계산값 <v> 로 들어갑니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ops = require('./ops.js');
const sheetOps = require('./sheet-ops.js');
const M = require('../engine/sheet-model.js');
const R = require('../engine/formula/refs.js');
const V = require('../engine/formula/values.js');
const F = require('../engine/format.js');
const { zip } = require('./zip.js');

const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const escText = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function prepare(ws, name) {
  const d = sheetOps.load(ws, name);
  const b = sheetOps.build(d.source, name);
  return { d, b, book: b.book, wb: b.wb };
}
function used(sheet) {
  let r2 = 1, c2 = 1;
  for (const c of sheet.cells.values()) if (c.raw !== '' || c.kind === 'formula') { r2 = Math.max(r2, c.r); c2 = Math.max(c2, c.c); }
  return { r1: 1, c1: 1, r2: Math.max(r2, sheet.maxRow), c2: Math.max(c2, sheet.maxCol) };
}
function outPath(ws, name, format, out) {
  const dir = path.join(ws.root, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  return out ? path.resolve(String(out)) : path.join(dir, `${name}.${format}`);
}
function cellOut(sheet, wb, r, c, opts) {
  const v = wb.cellValue(sheet.name, r, c);
  if (V.isErr(v)) return v.code;
  const cell = sheet.cells.get(r + ',' + c);
  if (cell && cell.kind === 'string') return cell.raw;
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') {
    const fmt = M.formatFor(sheet, r, c);
    if (fmt && (fmt.type === 'date' || fmt.type === 'time')) return F.format(fmt, v);
    return v;
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

// ───────── CSV / TSV ─────────
function delimited(ws, name, format, out, opts) {
  opts = opts || {};
  const { d, book, wb } = prepare(ws, name);
  const sheetName = opts.sheetName || book.sheets[0].name;
  const sheet = book.sheetByName[sheetName] || book.sheets[0];
  const { r1, r2, c1, c2 } = Object.assign(used(sheet), opts.range ? M.rangeOf(opts.range) : {});
  const sep = format === 'tsv' ? '\t' : ',';
  const q = s => {
    s = String(s);
    return (s.includes(sep) || s.includes('"') || s.includes('\n') || s.includes('\r')) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [];
  for (let r = r1; r <= r2; r++) {
    const row = [];
    for (let c = c1; c <= c2; c++) {
      let v = cellOut(sheet, wb, r, c, opts);
      const cell = sheet.cells.get(r + ',' + c);
      if (opts.safe && cell && cell.kind === 'string' && /^[=+\-@]/.test(String(v))) v = "'" + v;
      row.push(q(v));
    }
    lines.push(row.join(sep));
  }
  let text = lines.join('\r\n') + '\r\n';
  if (format === 'csv' && opts.bom !== false) text = '\ufeff' + text;
  const file = outPath(ws, name, format, out);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
  const warnings = [];
  if (opts.safe) warnings.push('CSV 인젝션 방지: =+-@ 로 시작하는 문자열에 \' 를 붙였습니다.');
  return { ok: true, name, format, file, bytes: Buffer.byteLength(text), rows: r2 - r1 + 1, cols: c2 - c1 + 1, sheet: sheet.name, warnings, note: '값(계산 결과)으로 내보냅니다. 수식은 xlsx 로 내보내세요.' };
}
function exportCsv(ws, name, out, opts) { return delimited(ws, name, 'csv', out, opts); }
function exportTsv(ws, name, out, opts) { return delimited(ws, name, 'tsv', out, opts); }

// ───────── Markdown (GFM) ─────────
function exportMarkdown(ws, name, out, opts) {
  opts = opts || {};
  const { book, wb } = prepare(ws, name);
  const sheet = book.sheetByName[opts.sheetName] || book.sheets[0];
  const { r1, r2, c1, c2 } = Object.assign(used(sheet), opts.range ? M.rangeOf(opts.range) : {});
  const cellText = (r, c) => String(cellOut(sheet, wb, r, c, opts)).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const numeric = c => { for (let r = r1 + 1; r <= Math.min(r2, r1 + 8); r++) { const v = wb.cellValue(sheet.name, r, c); if (v !== null && v !== '') return typeof v === 'number'; } return false; };
  const L = [`# ${book.title || name}`, '', `_${sheet.name} · ${R.a1(r1, c1)}:${R.a1(r2, c2)}_`, ''];
  const head = []; for (let c = c1; c <= c2; c++) head.push(cellText(r1, c));
  L.push('| ' + head.join(' | ') + ' |');
  L.push('| ' + head.map((_, i) => numeric(c1 + i) ? '---:' : '---').join(' | ') + ' |');
  for (let r = r1 + 1; r <= r2; r++) { const row = []; for (let c = c1; c <= c2; c++) row.push(cellText(r, c)); L.push('| ' + row.join(' | ') + ' |'); }
  const text = L.join('\n') + '\n';
  const file = outPath(ws, name, 'md', out);
  fs.writeFileSync(file, text, 'utf8');
  return { ok: true, name, format: 'md', file, bytes: Buffer.byteLength(text), rows: r2 - r1, cols: c2 - c1 + 1, sheet: sheet.name, warnings: [], note: 'GFM 표 — 셀 안의 | 는 \\| 로 이스케이프했습니다.' };
}

// ───────── 단일 HTML (엔진 + 데이터 인라인) ─────────
const ENGINE_FILES = ['parser.js', 'formula/refs.js', 'formula/values.js', 'formula/tokenizer.js', 'formula/parser.js', 'format.js', 'formula/functions.js', 'formula/evaluator.js', 'formula/depgraph.js', 'sheet-model.js'];
function exportSingleHtml(ws, name, out) {
  const { d, book, wb } = prepare(ws, name);
  const engine = path.resolve(__dirname, '..', 'engine');
  let scripts = '';
  for (const f of ENGINE_FILES) scripts += '\n<script>/* ' + f + ' */\n' + fs.readFileSync(path.join(engine, f), 'utf8').replace(/<\/script>/gi, '<\\/script>') + '\n</script>';
  const css = fs.readFileSync(path.join(engine, 'sheet.css'), 'utf8');
  const payload = JSON.stringify({ name, source: d.source });
  const viewer = `
(function(){
  var D=window.__CS__; var M=window.TraySheetModel, V=window.TrayValues, F=window.TrayFormat, R=window.TrayRefs;
  var m=M.buildModel(D.source,{name:D.name}); var wb=new window.TrayDepGraph.SheetBook(m);
  var sh=m.book.sheetByName[m.book.sheets[0].name];
  var root=document.getElementById('cs');
  root.className='cs-print'; root.dataset.theme=m.book.theme||'tray-white';
  var h=function(t,a){var e=document.createElement(t); if(a) for(var k in a) e.setAttribute(k,a[k]); return e;};
  var head=h('div',{class:'cs-print-head'}); var h1=h('h1'); h1.textContent=m.book.title||D.name; var sp=h('span'); sp.textContent=sh.name; head.append(h1,sp);
  var maxR=Math.max(sh.maxRow,1), maxC=Math.max(sh.maxCol,1);
  var table=h('table',{class:'cs-print-table'}); var cg=h('colgroup');
  for(var c=1;c<=maxC;c++){ var col=h('col'); col.style.width=(sh.colWidths[c]||96)+'px'; cg.append(col);} table.append(cg);
  var tb=h('tbody'); var skip={};
  var merged={}; sh.merges.forEach(function(mg){merged[mg.r1+','+mg.c1]=mg;});
  for(var r=1;r<=maxR;r++){ var tr=h('tr');
    for(var cc=1;cc<=maxC;cc++){ if(skip[r+','+cc]) continue; var td=h('td'); var mg=merged[r+','+cc];
      if(mg){ td.colSpan=mg.c2-cc+1; td.rowSpan=mg.r2-r+1; for(var x=r;x<=mg.r2;x++) for(var y=cc;y<=mg.c2;y++) if(x!==r||y!==cc) skip[x+','+y]=1; }
      var v=wb.cellValue(sh.name,r,cc); var fmt=M.formatFor(sh,r,cc);
      td.textContent=(fmt&&v!=null&&!V.isErr(v))?F.format(fmt,V.scalar(v)):V.display(v);
      var st=M.styleFor(sh,r,cc); if(st.bold) td.style.fontWeight='700'; if(st.align) td.style.textAlign=st.align; else if(typeof v==='number') td.style.textAlign='right';
      if(st.bg) td.style.background=st.bg.charAt(0)==='#'?st.bg:'var(--'+st.bg+')';
      if(st.color) td.style.color=st.color.charAt(0)==='#'?st.color:'var(--'+st.color+')';
      M.condsFor(sh,r,cc,V.scalar(v)).forEach(function(cd){ if(cd.props.bg) td.style.background=cd.props.bg.charAt(0)==='#'?cd.props.bg:'var(--'+cd.props.bg+')'; if(cd.props.color) td.style.color=cd.props.color.charAt(0)==='#'?cd.props.color:'var(--'+cd.props.color+')'; });
      tr.append(td);
    } tb.append(tr);
  }
  table.append(tb); var foot=h('div',{class:'cs-print-foot'}); foot.textContent=D.name+' · '+sh.name;
  root.append(head,table,foot); document.body.dataset.ready='1'; window.__csView={sheets:m.book.sheets.length,cells:sh.cells.size,errors:wb.errorCount()};
})();`;
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${escText(book.title || name)} — 코셀</title>
<style>${css}
body{margin:0;background:#fff;font-family:system-ui,"Malgun Gothic",sans-serif}</style></head>
<body><div id="cs"></div>
<script>window.__CS__=${payload};</script>${scripts}
<script>${viewer}</script></body></html>`;
  const file = outPath(ws, name, 'html', out);
  fs.writeFileSync(file, html, 'utf8');
  return { ok: true, name, format: 'html', file, bytes: Buffer.byteLength(html), missing: [], warnings: [], note: '엔진·데이터·스타일이 인라인된 단일 HTML — 인터넷 없이 열립니다.' };
}

// ───────── PDF (헤드리스 브라우저 인쇄) ─────────
async function exportPdf(ws, name, out, opts) {
  opts = opts || {};
  const tools = require('./sheet-tools.js');
  const file = outPath(ws, name, 'pdf', out);
  const r = await tools.printPdf(ws, name, { out: file, sheetName: opts.sheetName, range: opts.range });
  return Object.assign(r, { format: 'pdf', name, warnings: [], note: '가로 A4 인쇄 — 쪽 나눔은 브라우저 인쇄 규칙을 따릅니다.' });
}

// ───────── XLSX (OOXML) ─────────
function fmtCode(fmt) {
  if (!fmt) return null;
  if (fmt.pattern) return fmt.pattern;
  switch (fmt.type) {
    case 'number': return (fmt.thousands ? '#,##0' : '0') + (fmt.decimals ? '.' + '0'.repeat(fmt.decimals) : '');
    case 'percent': return '0' + (fmt.decimals ? '.' + '0'.repeat(fmt.decimals) : '') + '%';
    case 'currency': return '"₩"#,##0' + (fmt.decimals ? '.' + '0'.repeat(fmt.decimals) : '');
    case 'date': return fmt.format || 'yyyy-mm-dd';
    case 'time': return 'hh:mm';
    case 'text': return '@';
    default: return null;
  }
}
function colWidthChars(px) { return Math.max(4, Math.round((px || 96) / 7)); }

function exportXlsx(ws, name, out) {
  const { d, book, wb } = prepare(ws, name);
  const warnings = [];
  const shared = []; const sharedIndex = new Map();
  const sIdx = s => { if (!sharedIndex.has(s)) { sharedIndex.set(s, shared.length); shared.push(s); } return sharedIndex.get(s); };
  const fonts = [{ key: '', xml: '<font><sz val="11"/><name val="맑은 고딕"/><family val="2"/></font>' }];
  const fills = [{ key: '', xml: '<fill><patternFill patternType="none"/></fill>' }, { key: 'gray125', xml: '<fill><patternFill patternType="gray125"/></fill>' }];
  const borders = [{ key: '', xml: '<border><left/><right/><top/><bottom/><diagonal/></border>' }];
  const numFmts = [];
  const xfs = [{ key: 'default', fontId: 0, fillId: 0, borderId: 0, numFmtId: 0, align: null, wrap: false }];
  const xfIndex = new Map([['default', 0]]);
  const dxfs = [];
  const colorCode = c => {
    if (!c) return null;
    if (/^#/.test(c)) return c.slice(1);
    const map = { accent: '4F46E5', danger: 'EF4444', 'danger-soft': 'FEE2E2', ok: '059669', 'ok-soft': 'D1FAE5', warn: 'B45309', 'warn-soft': 'FEF3C7', soft: 'EEF0F8', muted: '62677A', fg: '0F1020', info: '0284C7', 'info-soft': 'E0F2FE', accent2: '06B6D4' };
    return map[c] || null;
  };
  function styleId(sheet, r, c) {
    const st = M.styleFor(sheet, r, c), fmt = M.formatFor(sheet, r, c) || {};
    const code = fmtCode(fmt);
    let numFmtId = 0;
    if (code) { let i = numFmts.findIndex(n => n.code === code); if (i < 0) { numFmts.push({ id: 164 + numFmts.length, code }); i = numFmts.length - 1; } numFmtId = numFmts[i].id; }
    const bg = colorCode(st.bg), fg = colorCode(st.color);
    const bold = !!st.bold, italic = !!st.italic;
    const fontKey = [bold, italic, fg].join('|');
    let fontId = fonts.findIndex(f => f.key === fontKey);
    if (fontId < 0) {
      const props = '<sz val="11"/><name val="맑은 고딕"/><family val="2"/>' + (bold ? '<b/>' : '') + (italic ? '<i/>' : '') + (fg ? `<color rgb="FF${fg}"/>` : '');
      fonts.push({ key: fontKey, xml: `<font>${props}</font>` }); fontId = fonts.length - 1;
    }
    let fillId = 0;
    if (bg) {
      const fk = 'bg:' + bg;
      fillId = fills.findIndex(f => f.key === fk);
      if (fillId < 0) { fills.push({ key: fk, xml: `<fill><patternFill patternType="solid"><fgColor rgb="FF${bg}"/><bgColor indexed="64"/></patternFill></fill>` }); fillId = fills.length - 1; }
    }
    let borderId = 0;
    if (st.border) { const bk = 'b:' + st.border; borderId = borders.findIndex(b => b.key === bk); if (borderId < 0) { const cc = colorCode(st.border) || 'D7DBE8'; borders.push({ key: bk, xml: `<border><left style="thin"><color rgb="FF${cc}"/></left><right style="thin"><color rgb="FF${cc}"/></right><top style="thin"><color rgb="FF${cc}"/></top><bottom style="thin"><color rgb="FF${cc}"/></bottom><diagonal/></border>` }); borderId = borders.length - 1; } }
    const align = st.align || (st.valign ? null : null);
    const wrap = !!st.wrap;
    const key = [fontId, fillId, borderId, numFmtId, align || '', wrap].join('|');
    if (xfIndex.has(key)) return xfIndex.get(key);
    xfs.push({ key, fontId, fillId, borderId, numFmtId, align, wrap });
    xfIndex.set(key, xfs.length - 1);
    return xfs.length - 1;
  }

  const sheetsXml = book.sheets.map((sheet, si) => {
    const U = used(sheet);
    const rows = [];
    const formulaCount = { n: 0 };
    for (let r = 1; r <= U.r2; r++) {
      const cells = [];
      for (let c = 1; c <= U.c2; c++) {
        const cell = sheet.cells.get(r + ',' + c);
        const v = wb.cellValue(sheet.name, r, c);
        if ((!cell || cell.raw === '') && (v === null || v === undefined)) continue;
        const ref = R.a1(r, c);
        const sid = styleId(sheet, r, c);
        const sattr = sid ? ` s="${sid}"` : '';
        if (cell && cell.kind === 'formula') {
          formulaCount.n++;
          if (V.isErr(v)) cells.push(`<c r="${ref}"${sattr} t="e"><f>${escText(cell.raw.slice(1))}</f><v>${escText(v.code)}</v></c>`);
          else if (typeof v === 'number') cells.push(`<c r="${ref}"${sattr}><f>${escText(cell.raw.slice(1))}</f><v>${v}</v></c>`);
          else if (typeof v === 'boolean') cells.push(`<c r="${ref}"${sattr} t="b"><f>${escText(cell.raw.slice(1))}</f><v>${v ? 1 : 0}</v></c>`);
          else if (V.isArray(v)) { const x = V.scalar(v); if (typeof x === 'number') cells.push(`<c r="${ref}"${sattr}><f>${escText(cell.raw.slice(1))}</f><v>${x}</v></c>`); }
          else if (v === null) cells.push(`<c r="${ref}"${sattr}><f>${escText(cell.raw.slice(1))}</f></c>`);
          else cells.push(`<c r="${ref}"${sattr} t="str"><f>${escText(cell.raw.slice(1))}</f><v>${escText(String(v))}</v></c>`);
        } else if (typeof v === 'number') cells.push(`<c r="${ref}"${sattr}><v>${v}</v></c>`);
        else if (typeof v === 'boolean') cells.push(`<c r="${ref}"${sattr} t="b"><v>${v ? 1 : 0}</v></c>`);
        else if (V.isErr(v)) cells.push(`<c r="${ref}"${sattr} t="e"><v>${escText(v.code)}</v></c>`);
        else if (v !== null && v !== undefined && v !== '') cells.push(`<c r="${ref}"${sattr} t="s"><v>${sIdx(String(v))}</v></c>`);
      }
      if (cells.length) rows.push(`<row r="${r}"${sheet.rowHeights[r] ? ` ht="${sheet.rowHeights[r]}" customHeight="1"` : ''}>${cells.join('')}</row>`);
    }
    const cols = Object.keys(sheet.colWidths).map(c => `<col min="${c}" max="${c}" width="${colWidthChars(sheet.colWidths[c])}" customWidth="1"/>`).join('');
    const pane = (sheet.freeze.rows || sheet.freeze.cols) ? `<pane xSplit="${sheet.freeze.cols}" ySplit="${sheet.freeze.rows}" topLeftCell="${R.a1(sheet.freeze.rows + 1, sheet.freeze.cols + 1)}" activePane="bottomRight" state="frozen"/>` : '';
    const merges = sheet.merges.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map(m => `<mergeCell ref="${R.a1(m.r1, m.c1)}:${R.a1(m.r2, m.c2)}"/>`).join('')}</mergeCells>` : '';
    const af = sheet.filters.length ? `<autoFilter ref="${sheet.filters[0].range}"/>` : '';
    // 조건부 서식
    const conds = [];
    for (const cd of sheet.conds) {
      const sq = `${R.a1(cd.r1, cd.c1)}:${R.a1(cd.r2, cd.c2)}`;
      let type = 'cellIs', op = null, formulas = [];
      if (cd.rule === 'lt') { op = 'lessThan'; formulas = [cd.value]; }
      else if (cd.rule === 'gt') { op = 'greaterThan'; formulas = [cd.value]; }
      else if (cd.rule === 'le') { op = 'lessThanOrEqual'; formulas = [cd.value]; }
      else if (cd.rule === 'ge') { op = 'greaterThanOrEqual'; formulas = [cd.value]; }
      else if (cd.rule === 'eq') { op = 'equal'; formulas = [cd.value]; }
      else if (cd.rule === 'ne') { op = 'notEqual'; formulas = [cd.value]; }
      else if (cd.rule === 'between') { op = 'between'; formulas = [cd.value, cd.value2]; }
      else if (cd.rule === 'contains') { type = 'containsText'; op = 'containsText'; formulas = [`NOT(ISERROR(SEARCH("${cd.value}",${R.a1(cd.r1, cd.c1)})))`]; }
      else { warnings.push(`xlsx: 조건부 서식 "${cd.rule}" 은 기본형만 내보냅니다 (건너뜀).`); continue; }
      const dxf = { font: cd.props.color ? `<font><color rgb="FF${colorCode(cd.props.color) || 'FF000000'}"/></font>` : '', fill: cd.props.bg ? `<fill><patternFill patternType="solid"><fgColor rgb="FF${colorCode(cd.props.bg) || 'FFFFFF'}"/><bgColor indexed="64"/></patternFill></fill>` : '' };
      dxfs.push(dxf);
      conds.push(`<conditionalFormatting sqref="${sq}"><cfRule type="${type}" ${op ? `operator="${op}"` : ''} priority="${conds.length + 1}" dxfId="${dxfs.length - 1}">${formulas.map(f => `<formula>${escText(f)}</formula>`).join('')}</cfRule></conditionalFormatting>`);
    }
    const dvs = sheet.validates.map((v, i) => {
      let type = 'none', f1 = '', f2 = '';
      if (v.type === 'number') { type = 'decimal'; f1 = v.min != null ? v.min : '-1E+300'; f2 = v.max != null ? v.max : '1E+300'; }
      else if (v.type === 'integer') { type = 'whole'; f1 = v.min != null ? v.min : '-1E+300'; f2 = v.max != null ? v.max : '1E+300'; }
      else if (v.type === 'list') { type = 'list'; f1 = '"' + String(v.list).replace(/"/g, '') + '"'; }
      else if (v.type === 'date') { type = 'date'; }
      else if (v.type === 'text-length') { type = 'textLength'; f1 = v.min != null ? v.min : '0'; f2 = v.max != null ? v.max : '1000'; }
      else return '';
      const range = `${R.a1(v.r1, v.c1)}:${R.a1(v.r2, v.c2)}`;
      return `<dataValidation type="${type}" allowBlank="1" sqref="${range}"${v.message ? ` error="${esc(v.message)}" errorTitle="입력 오류" showErrorMessage="1"` : ''}>${f1 !== '' ? `<formula1>${escText(f1)}</formula1>` : ''}${f2 !== '' ? `<formula2>${escText(f2)}</formula2>` : ''}</dataValidation>`;
    }).filter(Boolean);
    const dv = dvs.length ? `<dataValidations count="${dvs.length}">${dvs.join('')}</dataValidations>` : '';
    if (sheet.charts.length) warnings.push(`xlsx: 차트 ${sheet.charts.length}개는 1차에서 이미지/도형으로 내보내지 않습니다 (데이터는 셀로 남습니다).`);
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:${R.a1(U.r2, U.c2)}"/>
<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
${cols ? `<cols>${cols}</cols>` : ''}
<sheetData>${rows.join('')}</sheetData>
${af}${merges}${conds.join('')}${dv}
</worksheet>`;
  });

  const names = Object.values(book.names).filter((n, i, a) => a.indexOf(n) === i).filter(n => n.ref);
  const wbXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${book.sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>
${names.length ? `<definedNames>${names.map(n => `<definedName name="${esc(n.name)}">${escText(n.ref.replace(/^'|'$/g, ''))}</definedName>`).join('')}</definedNames>` : ''}
</workbook>`;
  const stylesXml = (() => {
    let custom = numFmts.map(n => `<numFmt numFmtId="${n.id}" formatCode="${esc(n.code)}"/>`).join('');
    const fontsXml = fonts.map(f => f.xml).join('');
    const fillsXml = fills.map(f => f.xml).join('');
    const bordersXml = borders.map(b => b.xml).join('');
    const xfsXml = xfs.map(x => `<xf numFmtId="${x.numFmtId}" fontId="${x.fontId}" fillId="${x.fillId}" borderId="${x.borderId}" xfId="0"${x.numFmtId ? ' applyNumberFormat="1"' : ''}${x.fillId ? ' applyFill="1"' : ''}${x.fontId ? ' applyFont="1"' : ''}${x.borderId ? ' applyBorder="1"' : ''}${x.align || x.wrap ? ' applyAlignment="1"' : ''}>${x.align || x.wrap ? `<alignment horizontal="${x.align === 'center' ? 'center' : x.align === 'right' ? 'right' : 'left'}" vertical="center"${x.wrap ? ' wrapText="1"' : ''}/>` : ''}</xf>`).join('');
    const dxfsXml = dxfs.map(d => `<dxf>${d.font}${d.fill}</dxf>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
${custom ? `<numFmts count="${numFmts.length}">${custom}</numFmts>` : ''}
<fonts count="${fonts.length}">${fontsXml}</fonts>
<fills count="${fills.length}">${fillsXml}</fills>
<borders count="${borders.length}">${bordersXml}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfsXml}</cellXfs>
${dxfs.length ? `<dxfs count="${dxfs.length}">${dxfsXml}</dxfs>` : '<dxfs count="0"/>'}
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  })();
  const sst = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared.map(s => `<si><t xml:space="preserve">${escText(s)}</t></si>`).join('')}</sst>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${book.sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${book.sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}
<Relationship Id="rId${book.sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId${book.sheets.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${escText(book.title || name)}</dc:title><dc:creator>TRAY Office</dc:creator><cp:lastModifiedBy>TRAY Office</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString()}</dcterms:created>
</cp:coreProperties>`;
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>TRAY Office</Application><AppVersion>1.0</AppVersion></Properties>`;
  const entries = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: wbXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/styles.xml', data: stylesXml },
    { name: 'xl/sharedStrings.xml', data: sst },
    { name: 'docProps/core.xml', data: core },
    { name: 'docProps/app.xml', data: app },
  ].concat(sheetsXml.map((x, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: x })));
  const buf = zip(entries);
  const file = outPath(ws, name, 'xlsx', out);
  fs.writeFileSync(file, buf);
  // 구조 검증 (필수 파트·XML 파싱·관계 ID)
  const X = require('./xml-lite.js');
  const required = ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/sharedStrings.xml'];
  const problems = [];
  const parts = [];
  for (const e of entries) {
    try { X.parse(typeof e.data === 'string' ? e.data : e.data.toString('utf8')); parts.push(e.name); }
    catch (err) { problems.push(`${e.name}: ${err.message}`); }
  }
  for (const r of required) if (!entries.some(e => e.name === r)) problems.push(`필수 파트 없음: ${r}`);
  const relIds = [...wbRels.matchAll(/Id="(rId\d+)"/g)].map(m => m[1]);
  for (const rid of [...wbXml.matchAll(/r:id="(rId\d+)"/g)].map(m => m[1])) if (!relIds.includes(rid)) problems.push(`관계 ID ${rid} 없음`);
  if (wbXml.includes('xmlns:r=') === false) problems.push('workbook.xml 에 r 네임스페이스 없음');
  const warningsAll = warnings.slice();
  const totalCells = book.sheets.reduce((a, s) => a + s.cells.size, 0);
  if (totalCells > 100000) warningsAll.push(`셀 ${totalCells}개 — 100,000 초과 (엑셀에서 느릴 수 있음)`);
  return { ok: true, name, format: 'xlsx', file, bytes: buf.length, sheets: book.sheets.length, parts, validation: { ok: problems.length === 0, problems, parts }, warnings: warningsAll, note: 'OOXML 구조·왕복만 검증했습니다. 엑셀 실제 열림은 확인하지 못했습니다.' };
}

async function exportSheet(ws, name, format, out, opts) {
  switch (String(format)) {
    case 'csv': return exportCsv(ws, name, out, opts);
    case 'tsv': return exportTsv(ws, name, out, opts);
    case 'md': return exportMarkdown(ws, name, out, opts);
    case 'html': return exportSingleHtml(ws, name, out);
    case 'pdf': return exportPdf(ws, name, out, opts);
    case 'xlsx': return exportXlsx(ws, name, out);
    default: throw new ops.OpError(`지원하지 않는 형식 "${format}". csv|tsv|md|html|pdf|xlsx`);
  }
}

module.exports = { exportSheet, exportCsv, exportTsv, exportMarkdown, exportSingleHtml, exportPdf, exportXlsx, prepare, used, cellOut, fmtCode };
