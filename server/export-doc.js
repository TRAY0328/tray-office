/*
 * TRAY Office · 코글 내보내기 — Markdown / 텍스트 / 단일 HTML / PDF
 *  - Markdown·텍스트는 순수 함수(단위 테스트 가능)
 *  - 단일 HTML 은 엔진+문서+이미지+include 를 한 파일에 인라인
 *  - PDF 는 headless Chrome/Edge 로 (?doc=…&print=1) 인쇄
 */
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../engine/parser.js');
const DR = require('../engine/doc-render.js');
const ops = require('./ops.js');
const docOps = require('./doc-ops.js');

const ENGINE = path.resolve(__dirname, '..', 'engine');
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif' };
const MAX_TOTAL = 80 * 1024 * 1024;

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

// ───── 인라인 → Markdown ─────
function inlineMd(node, ctx) {
  if (node == null) return '';
  if (node.type === 'text') return String(node.text).replace(/\s+/g, ' ');
  if (node.type !== 'el') return '';
  const a = node.attrs || {};
  const kids = () => (node.children || []).map(c => inlineMd(c, ctx)).join('');
  switch (node.tag) {
    case 'b': case 'strong': return `**${kids()}**`;
    case 'i': case 'em': return `*${kids()}*`;
    case 'u': return `<u>${kids()}</u>`;
    case 's': return `~~${kids()}~~`;
    case 'mark': return `==${kids()}==`;
    case 'sup': return `^${kids()}^`;
    case 'sub': return `~${kids()}~`;
    case 'a': return `[${kids()}](${a.href || ''})`;
    case 'br': return '  \n';
    case 'code': return '`' + P.textOf(node).replace(/`/g, '\\`') + '`';
    case 'math': return `$${P.textOf(node).trim()}$`;
    case 'fn': {
      const n = node._fn || (++ctx.fnSeq);
      ctx.footnotes.push({ n, text: clean(P.textOf(node)) });
      return `[^${n}]`;
    }
    case 'cite': {
      const info = ctx.analysis.byId.get(a.ref);
      return info && info.entry ? `[${info.entry.num}]` : `[?]`;
    }
    case 'xref': {
      const info = ctx.analysis.byId.get(a.to);
      return info ? (info.num || info.label || a.to) : a.to;
    }
    case 'field': return a.value || (a.type === 'sign' ? '______' : a.type === 'check' ? '☐' : '______');
    case 'ins': return `<ins>${kids()}</ins>`;
    case 'del': return `<del>${kids()}</del>`;
    case 'span': return kids();
    case 'img': return `![${a.alt || ''}](${a.src})`;
    default: return kids();
  }
}
function inlineText(node, ctx) {
  if (node == null) return '';
  if (node.type === 'text') return String(node.text).replace(/\s+/g, ' ');
  if (node.type !== 'el') return '';
  const kids = () => (node.children || []).map(c => inlineText(c, ctx)).join('');
  if (node.tag === 'fn') { const n = node._fn || (++ctx.fnSeq); ctx.footnotes.push({ n, text: clean(P.textOf(node)) }); return `[${n}]`; }
  if (node.tag === 'cite') { const i = ctx.analysis.byId.get(node.attrs.ref); return i && i.entry ? `[${i.entry.num}]` : '[?]'; }
  if (node.tag === 'xref') { const i = ctx.analysis.byId.get(node.attrs.to); return i ? (i.num || i.label || node.attrs.to) : node.attrs.to; }
  if (node.tag === 'br') return '\n';
  if (node.tag === 'math') return ` ${P.textOf(node).trim()} `;
  if (node.tag === 'code') return P.textOf(node);
  if (node.tag === 'field') return node.attrs.value || (node.attrs.type === 'sign' ? '______' : '______');
  if (node.tag === 'img') return `[그림: ${node.attrs.alt || node.attrs.src}]`;
  return kids();
}

function blocksOf(model) {
  return DR.collectBlocks(model).filter(b => b.kind !== 'pagebreak');
}

// ───── Markdown ─────
function toMarkdown(model) {
  const ctx = { analysis: model.analysis, footnotes: [], fnSeq: 0 };
  const out = [];
  const blocks = blocksOf(model);
  let listStack = [];
  const push = s => out.push(s);

  blocks.forEach((b, bi) => {
    const n = b.node, a = (n && n.attrs) || {};
    switch (b.kind) {
      case 'cover': {
        push(`# ${a.title || model.settings.title || ''}\n`);
        if (a.subtitle || model.settings.subtitle) push(`*${a.subtitle || model.settings.subtitle}*\n`);
        if (a.org) push(`${a.org}\n`);
        const meta = [];
        if (a.author || model.settings.author) meta.push(`작성자: ${a.author || model.settings.author}`);
        if (a.date || model.settings.date) meta.push(`날짜: ${a.date || model.settings.date}`);
        if (meta.length) push(meta.join(' · ') + '\n');
        break;
      }
      case 'toc-title': break;
      case 'toc-entry': break;
      case 'h': {
        const lv = +(/^h([1-6])$/.exec(n.tag) || [0, 1])[1];
        const num = n._num ? n._num + ' ' : '';
        push(`${'#'.repeat(lv)} ${num}${clean(P.textOf(n))}\n`);
        break;
      }
      case 'appendix-head': {
        const e = model.analysis.headings.find(x => x.node === n);
        push(`# ${e ? e.num + ' ' + e.title : (a.title || '부록')}\n`);
        break;
      }
      case 'p': {
        const t = n.type === 'text' ? clean(n.text) : (n.children || []).map(c => inlineMd(c, ctx)).join('').trim();
        if (t) push(t + '\n');
        break;
      }
      case 'list': {
        const ordered = n.tag === 'ol';
        let i = parseInt(a.start) || 1;
        const walk = (listNode, depth) => {
          P.els(listNode, 'li').forEach(li => {
            const text = (li.children || []).filter(c => !(c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol'))).map(c => inlineMd(c, ctx)).join('').trim();
            push('  '.repeat(depth) + (ordered ? `${i++}. ` : '- ') + text);
            (li.children || []).forEach(c => { if (c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol')) walk(c, depth + 1); });
          });
        };
        walk(n, 0);
        push('');
        break;
      }
      case 'quote': {
        const t = (n.children || []).map(c => inlineMd(c, ctx)).join('').trim().replace(/\n/g, '\n> ');
        push(`> ${t}` + (a.by ? `\n>\n> — ${a.by}` : '') + '\n');
        break;
      }
      case 'img': push(`![${a.alt || ''}](${a.src})\n` + (a.caption ? `*${n._num ? n._num + '. ' : ''}${a.caption}*\n` : ''));
        break;
      case 'figure': {
        const img = P.els(n, 'img')[0];
        if (img) push(`![${img.attrs.alt || ''}](${img.attrs.src})\n`);
        const cap = a.caption || clean(P.textOf(P.els(n, 'figcaption')[0] || {}));
        if (cap) push(`*${n._num ? n._num + '. ' : ''}${cap}*\n`);
        break;
      }
      case 'table': {
        const rows = [];
        P.descendants(n, 'tr').forEach(tr => {
          const cells = P.els(tr, 'th').concat(P.els(tr, 'td')).map(c => {
            const txt = (c.children || []).map(x => inlineMd(x, ctx)).join('').trim().replace(/\|/g, '\\|').replace(/\n/g, ' ');
            return txt || ' ';
          });
          rows.push(cells);
        });
        const cap = a.caption || clean(P.textOf(P.els(n, 'caption')[0] || {}));
        if (cap) push(`**${n._num ? n._num + '. ' : ''}${cap}**\n`);
        if (rows.length) {
          const cols = Math.max(...rows.map(r => r.length));
          const norm = r => { const c = r.slice(); while (c.length < cols) c.push(' '); return c; };
          push('| ' + norm(rows[0]).join(' | ') + ' |');
          push('|' + Array(cols).fill(' --- ').join('|') + '|');
          rows.slice(1).forEach(r => push('| ' + norm(r).join(' | ') + ' |'));
          push('');
        }
        break;
      }
      case 'chart': {
        const labels = (a.labels || '').split(',').map(s => s.trim()).filter(Boolean);
        const series = [];
        if (a.values) series.push({ name: a.name || '값', values: a.values.split(',').map(s => s.trim()) });
        P.els(n, 'series').forEach(sr => series.push({ name: sr.attrs.name || '값', values: (sr.attrs.values || '').split(',').map(s => s.trim()) }));
        if (P.els(n, 'd').length) series.push({ name: a.name || '값', values: P.els(n, 'd').map(d => d.attrs.v) });
        if (a.caption) push(`**${n._num ? n._num + '. ' : ''}${a.caption}**\n`);
        if (a.title) push(`*${a.title}*\n`);
        if (labels.length && series.length) {
          push('| 구분 | ' + labels.join(' | ') + ' |');
          push('|' + Array(labels.length + 1).fill(' --- ').join('|') + '|');
          series.forEach(sr => push(`| ${sr.name} | ${sr.values.join(' | ')} |`));
          push('');
        }
        push(`<!-- 차트(${a.type || 'bar'})는 문서에서 그림으로 보입니다. 위 표가 같은 데이터입니다. -->\n`);
        break;
      }
      case 'diagram': {
        if (a.caption) push(`**${n._num ? n._num + '. ' : ''}${a.caption}**\n`);
        if (a.flow) push('```\n' + String(a.flow).replace(/;/g, '\n') + '\n```\n');
        else {
          const nodes = P.els(n, 'node').map(x => x.attrs.label || P.textOf(x).trim());
          const edges = P.els(n, 'edge').map(x => `${x.attrs.from} -> ${x.attrs.to}`);
          const events = P.els(n, 'event').map(x => `${x.attrs.date || ''} ${x.attrs.title || ''}`.trim());
          const people = P.els(n, 'person').map(x => `${x.attrs.name || ''}${x.attrs.role ? ' (' + x.attrs.role + ')' : ''}`);
          const lines = [].concat(nodes, edges, events, people).filter(Boolean);
          if (lines.length) push('```\n' + lines.join('\n') + '\n```\n');
        }
        break;
      }
      case 'math': push('$$\n' + P.textOf(n).trim() + '\n$$\n'); break;
      case 'code': {
        if (a.caption) push(`**${n._num ? n._num + '. ' : ''}${a.caption}**\n`);
        push('```' + (a.lang && a.lang !== 'text' ? a.lang : '') + '\n' + String(P.textOf(n)).replace(/^\n+|\s+$/g, '') + '\n```\n');
        break;
      }
      case 'callout': {
        const t = { info: '안내', warn: '주의', tip: '팁', danger: '위험', success: '확인' }[a.type || 'info'];
        push(`> **${a.title || t}**`);
        push('> ' + (n.children || []).map(c => inlineMd(c, ctx)).join('').trim().replace(/\n/g, '\n> '));
        push('');
        break;
      }
      case 'stat': push(`**${a.prefix || ''}${a.value}${a.unit || ''}** ${a.label || ''}\n`); break;
      case 'keywords': push(`**주제어:** ${(n.children || []).map(c => inlineMd(c, ctx)).join('').trim()}\n`); break;
      case 'bibliography': {
        push(`## ${a.title || '참고문헌'}\n`);
        model.analysis.refs.forEach(r => push(`[${r.num}] ${r.text}\n`));
        push('');
        break;
      }
      case 'sheet': push('> (코셀 미구현: 표로 직접 작성하세요.)\n'); break;
      case 'field': push(a.value || (a.type === 'sign' ? '______' : '______') + '\n'); break;
      case 'hr': push('---\n'); break;
      case 'spacer': push(''); break;
      case 'columns': {
        P.els(n, 'col').forEach(c => { push((c.children || []).map(x => inlineMd(x, ctx)).join('').trim() + '\n'); });
        break;
      }
      default: {
        const t = (n.children || []).map(c => inlineMd(c, ctx)).join('').trim();
        if (t) push(t + '\n');
      }
    }
  });
  let md = out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  if (ctx.footnotes.length) {
    md += '\n' + ctx.footnotes.map(f => `[^${f.n}]: ${f.text}`).join('\n') + '\n';
  }
  return md;
}

// ───── 텍스트 ─────
function toText(model) {
  const ctx = { analysis: model.analysis, footnotes: [], fnSeq: 0 };
  const out = [];
  const blocks = blocksOf(model);
  const line = s => out.push(s);
  blocks.forEach(b => {
    const n = b.node, a = (n && n.attrs) || {};
    switch (b.kind) {
      case 'cover':
        line((a.title || model.settings.title || '').toUpperCase());
        if (a.subtitle || model.settings.subtitle) line(a.subtitle || model.settings.subtitle);
        if (a.org) line(a.org);
        if (a.author || model.settings.author) line('작성자: ' + (a.author || model.settings.author));
        if (a.date || model.settings.date) line('날짜: ' + (a.date || model.settings.date));
        line(''); break;
      case 'toc-title': case 'toc-entry': break;
      case 'h': {
        const t = (n._num ? n._num + ' ' : '') + clean(P.textOf(n));
        line(t); line('');
        break;
      }
      case 'appendix-head': {
        const e = model.analysis.headings.find(x => x.node === n);
        line((e ? e.num + ' ' + e.title : a.title || '부록')); line('');
        break;
      }
      case 'p': {
        const t = n.type === 'text' ? clean(n.text) : (n.children || []).map(c => inlineText(c, ctx)).join('').replace(/[ \t]+/g, ' ').trim();
        if (t) { line(t); line(''); }
        break;
      }
      case 'list': {
        let i = parseInt(a.start) || 1;
        const walk = (ln, depth) => P.els(ln, 'li').forEach(li => {
          const text = (li.children || []).filter(c => !(c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol'))).map(c => inlineText(c, ctx)).join('').trim();
          line('    '.repeat(depth) + (ln.tag === 'ol' ? `${i++}. ` : '- ') + text);
          (li.children || []).forEach(c => { if (c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol')) walk(c, depth + 1); });
        });
        walk(n, 0); line(''); break;
      }
      case 'quote': line('  ' + (n.children || []).map(c => inlineText(c, ctx)).join('').trim().replace(/\n/g, '\n  ') + (a.by ? `\n  — ${a.by}` : '')); line(''); break;
      case 'img': line(`[그림] ${a.alt || a.src}` + (a.caption ? ` — ${a.caption}` : '')); line(''); break;
      case 'figure': {
        const img = P.els(n, 'img')[0];
        const cap = a.caption || clean(P.textOf(P.els(n, 'figcaption')[0] || {}));
        line(`[그림] ${img ? img.attrs.src : ''}${cap ? ' — ' + cap : ''}`); line(''); break;
      }
      case 'table': {
        if (a.caption) line(a.caption);
        P.descendants(n, 'tr').forEach(tr => {
          const cells = P.els(tr, 'th').concat(P.els(tr, 'td')).map(c => (c.children || []).map(x => inlineText(x, ctx)).join('').replace(/\s+/g, ' ').trim());
          line(cells.join('\t'));
        });
        line(''); break;
      }
      case 'chart': {
        if (a.caption) line(a.caption);
        if (a.labels) line(a.labels);
        if (a.values) line(a.values);
        line(''); break;
      }
      case 'diagram': {
        if (a.caption) line(a.caption);
        if (a.flow) line(String(a.flow));
        else P.descendants(n).forEach(x => { if (['node', 'event', 'person'].includes(x.tag)) line(x.attrs.title || x.attrs.name || x.attrs.label || clean(P.textOf(x))); });
        line(''); break;
      }
      case 'math': line('  ' + P.textOf(n).trim()); line(''); break;
      case 'code': line(String(P.textOf(n)).replace(/^\n+|\s+$/g, '')); line(''); break;
      case 'callout': line(`[${a.title || a.type || '안내'}]`); line((n.children || []).map(c => inlineText(c, ctx)).join('').trim()); line(''); break;
      case 'bibliography': line('[' + (a.title || '참고문헌') + ']'); model.analysis.refs.forEach(r => line(`[${r.num}] ${r.text}`)); line(''); break;
      case 'sheet': line('(코셀 미구현)'); line(''); break;
      case 'hr': line('─'.repeat(40)); line(''); break;
      default: {
        const t = (n.children || []).map(c => inlineText(c, ctx)).join('').trim();
        if (t) { line(t); line(''); }
      }
    }
  });
  let txt = out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  if (ctx.footnotes.length) txt += '\n' + ctx.footnotes.map(f => `[${f.n}] ${f.text}`).join('\n') + '\n';
  return txt;
}

// ───── 단일 HTML ─────
const SCRIPTS = ['parser.js', 'doc-schema.js', 'viz.js', 'doc-include.js', 'doc-toc.js', 'doc-render.js', 'doc-paginate.js', 'doc-app.js'];

function collectAssets(ws, source, includes) {
  const wanted = new Set();
  const scan = src => P.walk(P.parse(src).root, n => { if (n.type === 'el' && n.tag === 'img' && n.attrs.src) wanted.add(n.attrs.src); });
  scan(source);
  Object.values(includes || {}).forEach(scan);
  const assets = {}, missing = [];
  let total = 0;
  for (const rel of wanted) {
    if (/^(https?:|data:|blob:)/.test(rel)) continue;
    const p = ws.resolveInside(rel);
    if (!p || !fs.existsSync(p) || !fs.statSync(p).isFile()) { missing.push(rel); continue; }
    const buf = fs.readFileSync(p);
    total += buf.length;
    if (total > MAX_TOTAL) throw new ops.OpError(`그림 파일이 너무 큽니다 (합계 ${(total / 1048576).toFixed(0)}MB > 80MB).`);
    assets[rel] = `data:${MIME[path.extname(p).slice(1).toLowerCase()] || 'application/octet-stream'};base64,${buf.toString('base64')}`;
  }
  return { assets, missing };
}

function exportSingleHtml(ws, name) {
  const d = docOps.readDoc(ws, name);
  const a = docOps.assets(ws, name);
  const { assets, missing } = collectAssets(ws, d.source, a.includes);
  const read = f => fs.readFileSync(path.join(ENGINE, f), 'utf8');
  const css = read('theme.css') + '\n' + read('doc.css');
  const safeJs = s => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  const embed = JSON.stringify({ name: d.name, source: d.source, assets, includes: a.includes })
    .replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, c => (c === '\u2028' ? '\\u2028' : '\\u2029'));
  const title = (P.findDoc(P.parse(d.source)) || { attrs: {} }).attrs.title || d.name;
  const scripts = SCRIPTS.map(f => (f === 'doc-app.js' ? `<script>window.__KG_EMBED__=${embed};</script>\n` : '') + `<script>/* ${f} */\n${safeJs(read(f))}\n</script>`).join('\n');
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${P.escapeText(title)}</title>
<style>${css}
html,body{margin:0;padding:0;background:#e9ebf2}
.kg-view-body{padding:10mm 0 16mm}
.kg-pages.kg-doc{margin:0 auto}
@media print{ html,body{background:#fff} .kg-view-body{padding:0} }
</style>
</head>
<body>
${scripts}
</body>
</html>
`;
  return { html, missing, name: d.name, bytes: Buffer.byteLength(html), assets: Object.keys(assets).length };
}

// ───── 파일 저장 ─────
function outDir(ws) {
  const dir = path.join(ws.root, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function safeOut(ws, out, fallbackName) {
  const dir = outDir(ws);
  const target = out ? path.resolve(String(out)) : path.join(dir, fallbackName);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  return target;
}

function exportMarkdown(ws, name, out) {
  const d = docOps.readDoc(ws, name);
  const model = docOps.buildModel(ws, d.source);
  const md = toMarkdown(model);
  const file = safeOut(ws, out, d.name + '.md');
  fs.writeFileSync(file, md, 'utf8');
  return { ok: true, format: 'md', file, bytes: Buffer.byteLength(md), warnings: model.diagnostics.filter(x => x.level !== 'info').map(x => `줄 ${x.line}: ${x.message}`) };
}
function exportTxt(ws, name, out) {
  const d = docOps.readDoc(ws, name);
  const model = docOps.buildModel(ws, d.source);
  const txt = toText(model);
  const file = safeOut(ws, out, d.name + '.txt');
  fs.writeFileSync(file, txt, 'utf8');
  return { ok: true, format: 'txt', file, bytes: Buffer.byteLength(txt), warnings: [] };
}
function exportHtml(ws, name, out) {
  const r = exportSingleHtml(ws, name);
  const file = safeOut(ws, out, r.name + '.html');
  fs.writeFileSync(file, r.html, 'utf8');
  return { ok: true, format: 'html', file, bytes: r.bytes, missing: r.missing, warnings: r.missing.length ? [`그림 파일을 찾지 못했습니다: ${r.missing.join(', ')}`] : [] };
}

// ───── PDF (headless 브라우저) ─────
async function exportPdf(ws, name, opts) {
  opts = opts || {};
  const browser = require('./browser.js');
  const d = docOps.readDoc(ws, name);
  let baseUrl = opts.baseUrl;
  let own = null;
  if (!baseUrl) {
    const { createServer } = require('./server.js');
    own = createServer({ workspace: ws });
    const r = await own.listenAuto(0);
    baseUrl = r.url;
  }
  const url = baseUrl + '/?doc=' + encodeURIComponent(d.name) + '&print=1&check=1';
  const file = safeOut(ws, opts.out, d.name + '.pdf');
  try {
    // 쪽 수·경고를 먼저 읽습니다
    let report = null;
    try { report = await browser.dumpReport(url, 'kg-report'); } catch (e) {}
    await browser.printPdf(url, file);
    const buf = fs.readFileSync(file);
    const pdfPages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    const warnings = [];
    const expected = report ? (report.sheetCount || report.pages) : null;
    if (report && typeof expected === 'number' && pdfPages !== expected) {
      warnings.push(`화면 쪽 수(${expected}, 표지 포함)와 PDF 쪽 수(${pdfPages})가 다릅니다. 폰트·여백 차이일 수 있습니다.`);
    }
    if (report && report.warnings) warnings.push(...report.warnings);
    return { ok: true, format: 'pdf', file, bytes: buf.length, pages: pdfPages, screenPages: report ? (report.sheetCount || report.pages) : null, warnings };
  } finally {
    if (own) await own.close();
  }
}

module.exports = { toMarkdown, toText, exportSingleHtml, exportMarkdown, exportTxt, exportHtml, exportPdf, collectAssets, outDir };
