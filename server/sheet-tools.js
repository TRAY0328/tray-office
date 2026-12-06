/*
 * 코셀 · 스크린샷·PDF (헤드리스 Chrome/Edge) — 서버를 잠깐 띄워 인쇄 화면을 찍습니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const browser = require('./browser.js');
const sheetOps = require('./sheet-ops.js');

async function withServer(ws, fn) {
  const { createServer } = require('./server.js');
  const srv = createServer({ workspace: ws });
  const r = await srv.listenAuto(0);
  try { return await fn(r.url); } finally { await srv.close(); }
}
function urlFor(base, name, opts) {
  const qs = new URLSearchParams({ sheet: name, print: '1' });
  if (opts && opts.sheetName) qs.set('sheetName', opts.sheetName);
  if (opts && opts.range) qs.set('range', opts.range);
  return base + '/?' + qs.toString();
}
async function shot(ws, name, opts) {
  opts = opts || {};
  const d = sheetOps.load(ws, name);
  const dir = path.join(ws.root, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  const out = opts.out ? path.resolve(String(opts.out)) : path.join(dir, `${d.name}-sheet.png`);
  return withServer(ws, async baseUrl => {
    await browser.screenshot(urlFor(baseUrl, name, opts), out, { width: opts.width || 1400, height: opts.height || 900 });
    return { ok: true, name: d.name, file: out, files: [out], url: urlFor(baseUrl, name, opts) };
  });
}
// 인쇄용 정적 HTML (자바스크립트 없이 표만) — PDF 가 비지 않도록 서버에서 값을 계산해 넣습니다.
function printHtml(ws, name, opts) {
  opts = opts || {};
  const SM = require('../engine/sheet-model.js'), DG = require('../engine/formula/depgraph.js'), V = require('../engine/formula/values.js'), F = require('../engine/format.js'), R = require('../engine/formula/refs.js');
  const d = sheetOps.load(ws, name);
  const b = sheetOps.build(d.source, name);
  const book = b.book, wb = b.wb;
  const sheet = book.sheetByName[opts.sheetName] || book.sheets[0];
  let r1 = 1, c1 = 1, r2 = Math.max(sheet.maxRow, 1), c2 = Math.max(sheet.maxCol, 1);
  if (opts.range) { const parts = R.splitSheet(String(opts.range)); const rg = R.parseRange(parts.ref); if (rg) { r1 = rg.r1; c1 = rg.c1; r2 = rg.r2; c2 = rg.c2; } }
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const color = v => !v ? '' : (v[0] === '#' ? v : ({ accent: '#4f46e5', danger: '#ef4444', 'danger-soft': '#fee2e2', ok: '#059669', 'ok-soft': '#d1fae5', warn: '#b45309', 'warn-soft': '#fef3c7', soft: '#eef0f8', muted: '#62677a', fg: '#0f1020' }[v] || ''));
  const cols = []; for (let c = c1; c <= c2; c++) cols.push(`<col style="width:${sheet.colWidths[c] || 96}px">`);
  const skip = new Set(); const merged = new Map();
  for (const m of sheet.merges) merged.set(m.r1 + ',' + m.c1, m);
  const rows = [];
  for (let r = r1; r <= r2; r++) {
    const tds = [];
    for (let c = c1; c <= c2; c++) {
      if (skip.has(r + ',' + c)) continue;
      const m = merged.get(r + ',' + c);
      let span = '';
      if (m) { const cs = Math.min(m.c2, c2) - c + 1, rs = Math.min(m.r2, r2) - r + 1; if (cs > 1) span += ` colspan="${cs}"`; if (rs > 1) span += ` rowspan="${rs}"`; for (let x = r; x <= Math.min(m.r2, r2); x++) for (let y = c; y <= Math.min(m.c2, c2); y++) if (x !== r || y !== c) skip.add(x + ',' + y); }
      const v = wb.cellValue(sheet.name, r, c);
      const fmt = SM.formatFor(sheet, r, c);
      const text = (fmt && v != null && !V.isErr(v)) ? F.format(fmt, V.scalar(v)) : V.display(v);
      const st = SM.styleFor(sheet, r, c);
      const css = [];
      if (st.bold) css.push('font-weight:700');
      if (st.align) css.push('text-align:' + st.align);
      else if (typeof v === 'number') css.push('text-align:right');
      if (st.bg && color(st.bg)) css.push('background:' + color(st.bg));
      if (st.color && color(st.color)) css.push('color:' + color(st.color));
      for (const cd of SM.condsFor(sheet, r, c, V.scalar(v))) {
        if (cd.props.bg && color(cd.props.bg)) css.push('background:' + color(cd.props.bg));
        if (cd.props.color && color(cd.props.color)) css.push('color:' + color(cd.props.color));
        if (cd.props.bold) css.push('font-weight:700');
      }
      if (V.isErr(v)) css.push('color:#b91c1c;font-weight:600');
      const tag = r === r1 ? 'th' : 'td';
      tds.push(`<${tag}${span} style="${css.join(';')}">${esc(text)}</${tag}>`);
    }
    rows.push(`<tr>${tds.join('')}</tr>`);
  }
  const orient = opts.orient === 'portrait' ? 'portrait' : 'landscape';
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(book.title || name)} — 코셀</title>
<style>
@page { size: A4 ${orient}; margin: 10mm; }
html,body{margin:0;padding:0;background:#fff;color:#0f1020;font-family:system-ui,"Malgun Gothic","Apple SD Gothic Neo",sans-serif}
.cs-print{padding:0}
.cs-print-head{display:flex;align-items:baseline;justify-content:space-between;margin:0 0 8px}
.cs-print-head h1{font-size:16pt;margin:0}
.cs-print-head span{font-size:8.5pt;color:#62677a}
table{border-collapse:collapse;width:auto;font-size:8.6pt}
th,td{border:1px solid #d7dbe8;padding:3px 6px;vertical-align:middle;white-space:pre-wrap}
th{background:#4f46e5;color:#fff;font-weight:700;text-align:center}
tr{page-break-inside:avoid}
.cs-print-foot{margin-top:8px;font-size:8pt;color:#62677a}
</style></head><body><div class="cs-print"><div class="cs-print-head"><h1>${esc(book.title || name)}</h1><span>${esc(sheet.name)}</span></div>
<table><colgroup>${cols.join('')}</colgroup><tbody>${rows.join('')}</tbody></table>
<div class="cs-print-foot">${esc(name)} · ${esc(sheet.name)} · ${R.a1(r1, c1)}:${R.a1(r2, c2)}</div></div></body></html>`;
  const dir = path.join(ws.root, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${d.name}-print.html`);
  fs.writeFileSync(file, html, 'utf8');
  return { file, html, rows: r2 - r1 + 1, cols: c2 - c1 + 1 };
}

async function printPdf(ws, name, opts) {
  opts = opts || {};
  const d = sheetOps.load(ws, name);
  const dir = path.join(ws.root, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  const out = opts.out ? path.resolve(String(opts.out)) : path.join(dir, `${d.name}.pdf`);
  const ph = printHtml(ws, name, opts);
  return withServer(ws, async baseUrl => {
    await browser.printPdf('file://' + ph.file, out);
    const buf = fs.readFileSync(out);
    const pages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    return { ok: true, name: d.name, file: out, pages, bytes: buf.length, html: ph.file };
  });
}
async function report(ws, name, opts) {
  opts = opts || {};
  return withServer(ws, async baseUrl => {
    return browser.dumpReport(urlFor(baseUrl, name, opts), 'cs-report');
  });
}
async function exportSheet(ws, name, format, out, opts) {
  return require('./export-sheet.js').exportSheet(ws, name, format, out, opts);
}
module.exports = { shot, printPdf, printHtml, report, exportSheet, withServer, urlFor };
