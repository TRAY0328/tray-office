/*
 * TRAY Office · 코글 검사·스크린샷·내보내기 (헤드리스 브라우저 사용)
 *   check : 실제로 렌더링해서 쪽 넘침·고아 제목·깨진 그림·참조 오류를 모읍니다
 *   shot  : 한 쪽을 PNG 로
 *   export: pdf / html / md / txt / docx / hwpx
 */
'use strict';
const fs = require('fs');
const path = require('path');
const docOps = require('./doc-ops.js');
const browser = require('./browser.js');

async function withServer(ws, fn) {
  const { createServer } = require('./server.js');
  const srv = createServer({ workspace: ws });
  const r = await srv.listenAuto(0);
  try { return await fn(r.url); } finally { await srv.close(); }
}

async function check(ws, name, opts) {
  opts = opts || {};
  const v = docOps.validate(ws, name);
  return withServer(ws, async baseUrl => {
    let report = null, browseErr = '';
    try { report = await browser.dumpReport(baseUrl + '/?doc=' + encodeURIComponent(name) + '&print=1&check=1', 'kg-report'); }
    catch (e) { report = null; browseErr = e.message || String(e); }
    const issues = report ? report.issues : [];
    const ok = v.ok && !issues.some(i => ['overflow', 'orphan-heading', 'broken-image', 'overflow-block'].includes(i.type));
    return {
      ok, name, pages: report ? report.pages : null,
      issues, warnings: issues.map(i => i.message),
      syntaxErrors: v.errors, syntaxWarnings: v.warnings,
      diagnostics: v.diagnostics.filter(d => d.level !== 'info'),
      browserFound: !!browser.findBrowser(),
      note: report ? '' : '레이아웃 검사를 건너뛰었습니다 — ' + (browseErr || 'Chrome/Edge 설치 필요'),
    };
  });
}

async function shot(ws, name, opts) {
  opts = opts || {};
  const page = Math.max(1, parseInt(opts.page) || 1);
  const dir = path.join(ws.root, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  const out = opts.out ? path.resolve(String(opts.out)) : path.join(dir, `${docOps.readDoc(ws, name).name}-p${page}.png`);
  const d = docOps.readDoc(ws, name);
  const model = docOps.buildModel(ws, d.source);
  const paper = model.settings.orient === 'landscape' ? { w: model.settings.paper.h, h: model.settings.paper.w } : model.settings.paper;
  const width = Math.ceil(paper.w * 96 / 25.4), height = Math.ceil(paper.h * 96 / 25.4);
  return withServer(ws, async baseUrl => {
    const url = baseUrl + '/?doc=' + encodeURIComponent(name) + '&print=1&only=' + page;
    await browser.screenshot(url, out, { width, height });
    return { ok: true, file: out, page, files: [out], pages: [page], size: { width, height } };
  });
}

/** 차트·다이어그램을 PNG 로 캡처 (docx/hwpx 그림 삽입용). 브라우저가 없으면 {} */
async function captureImages(ws, name) {
  if (!browser.findBrowser()) return { images: {}, note: '브라우저가 없어 차트를 그림으로 넣지 못했습니다.' };
  try {
    return await withServer(ws, async baseUrl => {
      const list = await browser.dumpReport(baseUrl + '/?doc=' + encodeURIComponent(name) + '&print=1&capture-blocks=1', 'kg-images');
      const images = {};
      (list || []).forEach(it => {
        const m = /^data:image\/png;base64,(.*)$/.exec(it.data || '');
        if (m) images[it.bi] = { buffer: Buffer.from(m[1], 'base64'), ext: 'png' };
      });
      return { images, count: Object.keys(images).length };
    });
  } catch (e) { return { images: {}, note: '차트 캡처 실패: ' + e.message }; }
}

async function exportDoc(ws, name, format, out, opts) {
  const E = require('./export-doc.js');
  switch (String(format)) {
    case 'md': return E.exportMarkdown(ws, name, out);
    case 'txt': return E.exportTxt(ws, name, out);
    case 'html': return E.exportHtml(ws, name, out);
    case 'pdf': return E.exportPdf(ws, name, Object.assign({}, opts, { out }));
    case 'docx': { const cap = opts && opts.noImages ? { images: {} } : await captureImages(ws, name); return Object.assign(require('./export-docx.js').exportDocx(ws, name, out, { images: cap.images }), { captured: cap.count || 0 }); }
    case 'hwpx': { const cap = opts && opts.noImages ? { images: {} } : await captureImages(ws, name); return Object.assign(require('./export-hwpx.js').exportHwpx(ws, name, out, { images: cap.images }), { captured: cap.count || 0 }); }
    default: throw new docOps.OpError ? new Error(`지원하지 않는 형식 "${format}". pdf|html|docx|hwpx|md|txt`) : new Error('format');
  }
}

module.exports = { check, shot, exportDoc, withServer, captureImages };
