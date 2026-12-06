/*
 * TRAY Point · 헤드리스 브라우저 기반 도구 (스크린샷 · 레이아웃 검사 · PDF)
 *   임시 서버를 띄우고 → 브라우저로 렌더링 → 결과를 파일/JSON으로 돌려줍니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ops = require('./ops.js');
const browser = require('./browser.js');
const { createServer } = require('./server.js');
const { exportHtml } = require('./exporter.js');

async function withServer(ws, fn) {
  const srv = createServer({ workspace: ws });
  const { url } = await srv.listen(0);
  try { return await fn(url); } finally { await srv.close(); }
}
const enc = encodeURIComponent;

async function shot(ws, deck, opts) {
  opts = opts || {};
  const info = ops.outline(ws, deck);
  const slides = opts.all ? info.slides.map(s => s.n) : [Math.max(1, Math.min(info.count, parseInt(opts.slide) || 1))];
  const dir = path.join(ws.root, '.tray-shots');
  const files = [];
  await withServer(ws, async url => {
    for (const n of slides) {
      const out = opts.out && slides.length === 1 ? path.resolve(opts.out) : path.join(dir, `${info.name}-${String(n).padStart(2, '0')}.png`);
      await browser.screenshot(`${url}/?capture=1&deck=${enc(info.name)}&slide=${n}${opts.theme ? '&theme=' + enc(opts.theme) : ''}`, out);
      files.push(out);
    }
  });
  return { files, slides, note: '이미지를 직접 열어 디자인(여백·정렬·가독성·넘침)을 눈으로 확인하세요.' };
}

async function check(ws, deck) {
  const info = ops.outline(ws, deck);
  const rep = await withServer(ws, url => browser.dumpReport(`${url}/?capture=1&deck=${enc(info.name)}&slide=1`));
  const problems = rep.slides.filter(s => s.issues.length);
  const errs = rep.diagnostics.filter(d => d.level === 'error').length;
  return { name: info.name, ok: !problems.length && !errs, syntaxErrors: errs, slidesChecked: rep.slides.length, problemSlides: problems, diagnostics: rep.diagnostics.filter(d => d.level !== 'info') };
}

async function exportDeck(ws, deck, format, out) {
  format = (format || 'html').toLowerCase();
  const name = ws.safeName(deck);
  const outDir = path.join(ws.root, 'exports');
  if (format === 'html') {
    const r = exportHtml(ws, name);
    const file = path.resolve(out || path.join(outDir, name + '.html'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, r.html, 'utf8');
    return { file, bytes: r.bytes, missingAssets: r.missing, note: '이 파일 하나만 있으면 인터넷·서버 없이 더블클릭으로 발표할 수 있습니다.' };
  }
  if (format === 'pdf') {
    const file = path.resolve(out || path.join(outDir, name + '.pdf'));
    await withServer(ws, url => browser.printPdf(`${url}/?print=1&deck=${enc(name)}`, file));
    const buf = fs.readFileSync(file);
    const pages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    return { file, bytes: buf.length, pages };
  }
  if (format === 'png') return shot(ws, name, { all: true });
  throw new ops.OpError(`지원하지 않는 형식 "${format}". html | pdf | png 중에서 고르세요.`);
}

module.exports = { shot, check, exportDeck, withServer };
