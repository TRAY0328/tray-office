/*
 * 코셀 연동 (브라우저) — 코글 <sheet src range> · 코드포인트 <chart src data>
 *   .cs.html 을 /files/ 로 읽어 계산한 뒤, 코글에서는 <table> 로 전개하고 차트에는 계열을 넘깁니다.
 */
(function (root) {
  'use strict';
  const REG = root.__CS_SHEETS = root.__CS_SHEETS || {};
  const P = root.TrayParser, M = root.TraySheetModel, D = root.TrayDepGraph, R = root.TrayRefs, V = root.TrayValues, F = root.TrayFormat;

  function collect(src, out) {
    out = out || new Set();
    if (!src) return out;
    let parsed; try { parsed = P.parse(src); } catch (e) { return out; }
    P.descendants(parsed.root, 'sheet').forEach(n => { if (n.attrs && n.attrs.src) out.add(n.attrs.src); });
    P.descendants(parsed.root, 'chart').forEach(n => { if (n.attrs && n.attrs.src) out.add(n.attrs.src); });
    return out;
  }
  async function prefetch(sources) {
    const list = new Set();
    [].concat(sources || []).forEach(s => collect(s, list));
    for (const src of list) {
      if (REG[src]) continue;
      try {
        const url = '/files/' + String(src).split('/').map(encodeURIComponent).join('/');
        const r = await fetch(url);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const text = await r.text();
        const m = M.buildModel(text, { name: String(src).replace(/\.cs\.html$/i, '') });
        REG[src] = { book: m.book, wb: new D.SheetBook(m), source: text, error: null };
      } catch (e) {
        REG[src] = { error: e.message || String(e) };
      }
    }
    return REG;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function parseRange(text) {
    const parts = R.splitSheet(String(text || '').trim());
    let rg = R.parseRange(parts.ref);
    if (rg) { rg.sheet = parts.sheet; return rg; }
    const c = R.parseCell(parts.ref);
    if (c) return { sheet: parts.sheet, r1: c.row, c1: c.col, r2: c.row, c2: c.col };
    return null;
  }
  function tableMarkup(src, rangeText, caption, opts) {
    const e = REG[src];
    if (!e || e.error) return `<callout type="warn">코셀 파일을 불러오지 못했습니다: ${esc(src)}${e && e.error ? ' (' + esc(e.error) + ')' : ''}</callout>`;
    const book = e.book, wb = e.wb;
    const rg = parseRange(rangeText) || null;
    const sheetName = rg && rg.sheet ? rg.sheet : book.sheets[0].name;
    const sh = book.sheetByName[sheetName];
    if (!sh) return `<callout type="warn">시트 "${esc(sheetName)}"이(가) ${esc(src)} 에 없습니다.</callout>`;
    const r1 = rg ? Math.max(1, rg.r1) : 1, c1 = rg ? Math.max(1, rg.c1) : 1;
    const r2 = rg ? Math.min(rg.r2, Math.max(sh.maxRow, 1)) : Math.max(sh.maxRow, 1);
    const c2 = rg ? Math.min(rg.c2, Math.max(sh.maxCol, 1)) : Math.max(sh.maxCol, 1);
    const cell = (r, c) => {
      const v = wb.cellValue(sh.name, r, c);
      const fmt = M.formatFor(sh, r, c);
      if (V.isErr(v)) return v.code;
      return fmt && v != null ? F.format(fmt, V.scalar(v)) : V.display(v);
    };
    const head = [];
    for (let c = c1; c <= c2; c++) head.push(`<th>${esc(cell(r1, c))}</th>`);
    const rows = [];
    for (let r = r1 + 1; r <= r2; r++) {
      const tds = [];
      for (let c = c1; c <= c2; c++) { const v = wb.cellValue(sh.name, r, c); const cls = typeof v === 'number' ? ' class="num"' : ''; tds.push(`<td${cls}>${esc(cell(r, c))}</td>`); }
      rows.push(`<tr>${tds.join('')}</tr>`);
    }
    const cap = caption != null && caption !== '' ? ` caption="${esc(caption)}"` : '';
    const widths = [];
    for (let c = c1; c <= c2; c++) widths.push(Math.round(Math.min(40, Math.max(8, (sh.colWidths[c] || 96) / 6))));
    // 폭 합이 100 이 되도록 맞춤
    const total = widths.reduce((a, b) => a + b, 0) || 1;
    const w = widths.map(x => Math.round(x / total * 100));
    return `<table${cap} widths="${w.join(',')}"><thead><tr>${head.join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
  }
  async function prefetchAndExpand(source, extraSources) {
    await prefetch([source].concat(extraSources || []));
    let parsed; try { parsed = P.parse(source); } catch (e) { return source; }
    const nodes = P.descendants(parsed.root, 'sheet').filter(n => n.attrs && n.attrs.src);
    const edits = [];
    for (const n of nodes) {
      const markup = tableMarkup(n.attrs.src, n.attrs.range, n.attrs.caption);
      edits.push({ start: n.start, end: n.end, text: markup });
    }
    edits.sort((a, b) => b.start - a.start);
    let out = source;
    for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
    return out;
  }
  /** 코드포인트 차트: data="성적!B1:D1,성적!B4:D4" → {labels, series} */
  function chartSeries(src, data) {
    const e = REG[src];
    if (!e || e.error) return null;
    const book = e.book, wb = e.wb;
    const parts = String(data || '').split(',').map(x => x.trim()).filter(Boolean);
    if (!parts.length) return null;
    const read = (part) => {
      const rg = parseRange(part);
      if (!rg) return null;
      const sh = book.sheetByName[rg.sheet || book.sheets[0].name];
      if (!sh) return null;
      const grid = [];
      for (let r = rg.r1; r <= Math.min(rg.r2, Math.max(sh.maxRow, 1)); r++) {
        const row = [];
        for (let c = rg.c1; c <= Math.min(rg.c2, Math.max(sh.maxCol, 1)); c++) {
          const v = wb.cellValue(sh.name, r, c);
          row.push(V.isErr(v) ? null : V.scalar(v));
        }
        grid.push(row);
      }
      return { sh, grid };
    };
    const first = read(parts[0]);
    if (!first) return null;
    const labels = first.grid[0] ? first.grid[0].map(v => V.display(v == null ? '' : v)) : [];
    const series = [];
    for (let i = 1; i < parts.length; i++) {
      const g = read(parts[i]);
      if (!g) continue;
      g.grid.forEach((row, ri) => {
        // 첫 칸이 이름이고 나머지가 값인 경우와, 전부 값인 경우를 모두 지원
        const allNum = row.every(v => typeof v === 'number' || v == null);
        const name = allNum ? (parts[i].split('!').pop() + (g.grid.length > 1 ? ' ' + (ri + 1) : '')) : String(row[0]);
        const values = (allNum ? row : row.slice(1)).map(v => typeof v === 'number' ? v : (Number(v) || 0));
        series.push({ name, values });
      });
    }
    return { labels, series, n: Math.max(labels.length, ...series.map(s => s.values.length)) };
  }

  root.TraySheetEmbed = { prefetch, prefetchAndExpand, tableMarkup, chartSeries, REG };
})(typeof self !== 'undefined' ? self : this);
