/*
 * TRAY Point · 단일 HTML 내보내기
 *   엔진(JS/CSS) + 덱 코드 + 이미지·영상·오디오(data URI)를 파일 하나로 묶습니다.
 *   → 인터넷도 서버도 없이 더블클릭만으로 발표할 수 있습니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../engine/parser.js');
const ops = require('./ops.js');

const ENGINE = path.resolve(__dirname, '..', 'engine');
const SCRIPTS = ['parser.js', 'schema.js', 'viz.js', 'render.js', 'fx.js', 'present.js', 'app.js'];
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4' };
const MAX_TOTAL = 80 * 1024 * 1024;

function collectAssets(ws, source) {
  const parsed = P.parse(source);
  const wanted = new Set();
  P.walk(parsed.root, n => {
    if (n.type !== 'el') return;
    ['src', 'poster', 'bg-image'].forEach(k => { if (n.attrs[k] && ['img', 'video', 'audio', 'slide'].includes(n.tag)) wanted.add(n.attrs[k]); });
  });
  const assets = {}, missing = [];
  let total = 0;
  for (const rel of wanted) {
    if (/^(https?:|data:|blob:|\/\/)/.test(rel)) continue;
    const p = ws.resolveInside(rel);
    if (!p || !fs.existsSync(p) || !fs.statSync(p).isFile()) { missing.push(rel); continue; }
    const buf = fs.readFileSync(p);
    total += buf.length;
    if (total > MAX_TOTAL) throw new ops.OpError(`첨부 파일이 너무 큽니다 (합계 ${(total / 1048576).toFixed(0)}MB > 80MB). 이미지를 줄여 주세요.`);
    const ext = path.extname(p).slice(1).toLowerCase();
    assets[rel] = `data:${MIME[ext] || 'application/octet-stream'};base64,${buf.toString('base64')}`;
  }
  return { assets, missing, bytes: total };
}

function exportHtml(ws, name) {
  const d = ops.readDeck(ws, name);
  const { assets, missing } = collectAssets(ws, d.source);
  const read = f => fs.readFileSync(path.join(ENGINE, f), 'utf8');
  const css = read('theme.css') + '\n' + read('app.css');
  const safeJs = s => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  const embed = JSON.stringify({ name: d.name, source: d.source, assets }).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, c => (c === '\u2028' ? '\\u2028' : '\\u2029'));
  const title = (P.findDeck(P.parse(d.source)) || { attrs: {} }).attrs.title || d.name;
  const scripts = SCRIPTS.map(f => (f === 'app.js' ? `<script>window.__TRAY_EMBED__=${embed};</script>\n` : '') + `<script>/* ${f} */\n${safeJs(read(f))}\n</script>`).join('\n');
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${P.escapeText(title)}</title>
<style>${css}</style>
</head>
<body>
<div id="app"></div>
${scripts}
</body>
</html>
`;
  return { html, missing, name: d.name, bytes: Buffer.byteLength(html) };
}

module.exports = { exportHtml, collectAssets };
