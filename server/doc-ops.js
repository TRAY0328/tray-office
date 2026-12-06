/*
 * TRAY Office · 코글(문서) 조작 로직 — CLI · HTTP API · MCP 가 함께 씁니다.
 *  - 저장: 검증 → 백업 → 원자적 쓰기 (코드포인트와 같은 정책)
 *  - 블록 번호는 1부터. 모든 오류는 한국어 + 줄 번호.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../engine/parser.js');
const S = require('../engine/doc-schema.js');
const I = require('../engine/doc-include.js');
const T = require('../engine/doc-toc.js');
const DR = require('../engine/doc-render.js');
const ops = require('./ops.js');
const K = require('./kinds.js');

const OpError = ops.OpError;
const normalize = ops.normalize;
const KIND = 'kg';
const TEMPLATE_DIR = path.resolve(__dirname, '..', 'engine', 'templates');

// ───── 읽기 ─────
function listDocs(ws) {
  return ws.listNames(KIND).map(name => {
    const f = ws.file(name, KIND);
    const st = fs.statSync(f);
    let title = '', mode = 'page', doctype = '', sections = 0;
    try {
      const parsed = P.parse(normalize(fs.readFileSync(f, 'utf8')));
      const d = P.findDoc(parsed);
      if (d) {
        title = d.attrs.title || '';
        mode = d.attrs.mode || 'page';
        doctype = d.attrs.doctype || '';
        sections = P.els(d, 'section').length + P.els(d, 'appendix').length;
      }
    } catch (e) {}
    return { name, title, mode, doctype, sections, mtime: st.mtimeMs, size: st.size };
  });
}

function readDoc(ws, name) {
  const f = ws.file(name, KIND);
  if (!fs.existsSync(f)) throw new OpError(`문서 "${name}"이(가) 없습니다. (doc list 로 확인)`);
  const source = normalize(fs.readFileSync(f, 'utf8'));
  return { name: ws.safeName(name, KIND), source, hash: P.hash(source), path: f };
}

function fileReader(ws) {
  return rel => {
    const p = ws.resolveInside(rel);
    if (!p || !fs.existsSync(p) || !fs.statSync(p).isFile()) return null;
    return { path: rel, source: normalize(fs.readFileSync(p, 'utf8')) };
  };
}

/** 파싱 + 검증 (+ 전개). DOM 없이 동작합니다. */
function diagnose(ws, source, opts) {
  opts = opts || {};
  const readFile = fileReader(ws);
  const parsed = P.parse(source);
  const diagnostics = S.validate(parsed, {
    checkFile: rel => { const p = ws.resolveInside(rel); return !!p && fs.existsSync(p); },
    vars: opts.vars,
  });
  const expanded = I.expand(source, { readFile, vars: opts.vars, origin: '' });
  const seen = new Set(diagnostics.map(d => d.line + '|' + d.message));
  expanded.diagnostics.forEach(d => { if (!seen.has(d.line + '|' + d.message)) { diagnostics.push(d); seen.add(d.line + '|' + d.message); } });
  const doc = P.findDoc(parsed);
  const settings = doc ? S.docSettings(doc) : null;
  return { parsed, doc, settings, diagnostics, expanded };
}

const errorsOf = ds => ds.filter(d => d.level === 'error');

/** 모델(번호·목차·참조까지 계산) — DOM 없이 */
// ── 코셀(<sheet src>) → 계산된 값의 <table> 로 전개 (서버 측: docx·hwpx·md·txt 내보내기까지 적용) ──
function expandSheets(ws, source) {
  let parsed;
  try { parsed = P.parse(source); } catch (e) { return source; }
  const nodes = P.descendants(parsed.root, 'sheet').filter(n => n.attrs && n.attrs.src);
  if (!nodes.length) return source;
  const SM = require('../engine/sheet-model.js'), DG = require('../engine/formula/depgraph.js'), Rf = require('../engine/formula/refs.js'), Vv = require('../engine/formula/values.js'), Fm = require('../engine/format.js');
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const edits = [];
  for (const n of nodes) {
    const src = n.attrs.src;
    const file = ws.resolveInside(src);
    let markup;
    if (!file || !fs.existsSync(file)) markup = `<callout type="warn">코셀 파일을 찾지 못했습니다: ${esc(src)}</callout>`;
    else {
      try {
        const text = ops.normalize(fs.readFileSync(file, 'utf8'));
        const m = SM.buildModel(text, { name: src });
        const wb = new DG.SheetBook(m);
        const parts = Rf.splitSheet(String(n.attrs.range || '').trim());
        let rg = parts.ref ? Rf.parseRange(parts.ref) : null;
        if (!rg && parts.ref) { const c = Rf.parseCell(parts.ref); if (c) rg = { r1: c.row, c1: c.col, r2: c.row, c2: c.col }; }
        const sh = m.book.sheetByName[parts.sheet || m.book.sheets[0].name] || m.book.sheets[0];
        const r1 = rg ? Math.max(1, rg.r1) : 1, c1 = rg ? Math.max(1, rg.c1) : 1;
        const r2 = rg ? Math.min(rg.r2, Math.max(sh.maxRow, 1)) : Math.max(sh.maxRow, 1);
        const c2 = rg ? Math.min(rg.c2, Math.max(sh.maxCol, 1)) : Math.max(sh.maxCol, 1);
        const cell = (r, c) => {
          const v = wb.cellValue(sh.name, r, c);
          const fmt = SM.formatFor(sh, r, c);
          if (Vv.isErr(v)) return v.code;
          return fmt && v != null ? Fm.format(fmt, Vv.scalar(v)) : Vv.display(v);
        };
        const head = []; for (let c = c1; c <= c2; c++) head.push(`<th>${esc(cell(r1, c))}</th>`);
        const rows = [];
        for (let r = r1 + 1; r <= r2; r++) { const tds = []; for (let c = c1; c <= c2; c++) { const v = wb.cellValue(sh.name, r, c); tds.push(`<td${typeof v === 'number' ? ' align="right"' : ''}>${esc(cell(r, c))}</td>`); } rows.push(`<tr>${tds.join('')}</tr>`); }
        const cap = n.attrs.caption ? ` caption="${esc(n.attrs.caption)}"` : '';
        markup = `<table${cap}><thead><tr>${head.join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
      } catch (e) {
        markup = `<callout type="warn">코셀을 읽지 못했습니다: ${esc(src)} (${esc(e.message)})</callout>`;
      }
    }
    edits.push({ start: n.start, end: n.end, text: markup });
  }
  edits.sort((a, b) => b.start - a.start);
  let out = source;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

function buildModel(ws, source) {
  const doc = P.findDoc(P.parse(source));
  const settings = doc ? S.docSettings(doc) : S.docSettings(null);
  const baseRead = fileReader(ws);
  return DR.buildDocModel(expandSheets(ws, source), {
    readFile: rel => { const r = baseRead(rel); if (r && r.source != null) return { path: r.path, source: expandSheets(ws, r.source) }; return r; },
    checkFile: rel => { const p = ws.resolveInside(rel); return !!p && fs.existsSync(p); },
  });
}

// ───── 쓰기 ─────
function backup(ws, name) {
  const f = ws.file(name, KIND);
  if (!fs.existsSync(f)) return;
  const dir = ws.historyDir(name, KIND);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 17);
  let dest = path.join(dir, stamp + '.kg.html'), k = 1;
  while (fs.existsSync(dest)) dest = path.join(dir, `${stamp}-${k++}.kg.html`);
  fs.copyFileSync(f, dest);
  const all = fs.readdirSync(dir).sort();
  while (all.length > 60) fs.unlinkSync(path.join(dir, all.shift()));
}

function writeDoc(ws, name, source, opts) {
  opts = opts || {};
  source = normalize(source);
  const { diagnostics } = diagnose(ws, source);
  const errs = errorsOf(diagnostics);
  const allowed = opts.baseErrors != null ? opts.baseErrors : 0;
  if (!opts.force && errs.length > allowed) {
    throw new OpError(`저장하지 않았습니다: 오류 ${errs.length}개가 있습니다. 먼저 고쳐 주세요.\n` + errs.slice(0, 8).map(d => `  줄 ${d.line}: ${d.message}`).join('\n'), { diagnostics });
  }
  const f = ws.file(name, KIND);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  backup(ws, name);
  const tmp = f + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, source, 'utf8');
  fs.renameSync(tmp, f);
  const model = buildModel(ws, source);
  return {
    ok: true, name: ws.safeName(name, KIND), hash: P.hash(source), kind: KIND,
    headings: model.analysis.counts.headings, blocks: model.analysis.counts.headings + model.analysis.counts.figures,
    diagnostics,
  };
}

// ───── 새 문서·템플릿 ─────
function templateNames() {
  try { return fs.readdirSync(TEMPLATE_DIR).filter(f => f.endsWith('.kg.html')).map(f => f.replace(/\.kg\.html$/, '')).sort(); }
  catch (e) { return []; }
}
function templateSource(name) {
  const f = path.join(TEMPLATE_DIR, String(name).replace(/[^a-z]/gi, '') + '.kg.html');
  if (!fs.existsSync(f)) return null;
  return fs.readFileSync(f, 'utf8');
}
function newDoc(ws, name, opts) {
  opts = opts || {};
  name = ws.safeName(name, KIND);
  if (ws.exists(name, KIND)) throw new OpError(`문서 "${name}"이(가) 이미 있습니다.`);
  let src = opts.source ? normalize(opts.source) : null;
  const tpl = opts.template || 'report';
  if (!src) {
    src = templateSource(tpl);
    if (!src) throw new OpError(`템플릿 "${tpl}"을(를) 찾을 수 없습니다. 사용 가능: ${templateNames().join(', ')}`);
  }
  if (opts.title) src = setDocAttrText(src, 'title', opts.title);
  if (opts.author) src = setDocAttrText(src, 'author', opts.author);
  return writeDoc(ws, name, src, { force: !!opts.force });
}
function setDocAttrText(src, attr, value) {
  const doc = P.findDoc(P.parse(src));
  if (!doc) return src;
  return P.setAttr(src, doc, attr, value);
}

// ───── 구조 ─────
const SKIP = new Set(['vars', 'theme', 'meta', 'header', 'footer']);
function blockList(model) {
  return DR.collectBlocks(model).filter(b => b.kind !== 'pagebreak').map((b, i) => ({
    n: i + 1, kind: b.kind, tag: (b.node && b.node.tag) || b.kind,
    text: b.node ? cleanText(P.textOf(b.node)) : '',
    line: (b.node && b.node.line) || 1,
    level: (b.node && b.node._level) || undefined,
    num: (b.node && b.node._num) || undefined,
  }));
}
const cleanText = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 70);

function outline(ws, name) {
  const d = readDoc(ws, name);
  const model = buildModel(ws, d.source);
  const a = model.analysis;
  return {
    name: d.name, title: model.settings.title, hash: d.hash, mode: model.settings.mode,
    doctype: model.settings.doctype, size: model.settings.size, numbering: model.settings.numbering,
    theme: model.settings.theme,
    sections: P.els(model.doc, 'section').length + P.els(model.doc, 'appendix').length,
    headings: a.headings.map(h => ({ level: h.level, num: h.num, title: h.title, id: h.id, line: h.node.line })),
    figures: a.figures.map(f => ({ n: f.n, num: f.num, caption: f.caption, id: f.id, line: f.node.line })),
    tables: a.tables.map(t => ({ n: t.n, num: t.num, caption: t.caption, id: t.id, line: t.node.line })),
    footnotes: a.footnotes.map(f => ({ n: f.n, text: f.text.slice(0, 60) })),
    refs: a.refs.map(r => ({ n: r.num, id: r.id, text: r.text.slice(0, 60) })),
    counts: a.counts,
    vars: model.vars,
    blocks: blockList(model).length,
    diagnostics: model.diagnostics.filter(x => x.level !== 'info').length,
  };
}

/** 실제 블록(렌더 단위)과 소스 노드의 대응 */
function blockNodes(ws, source) {
  const model = buildModel(ws, source);
  const blocks = DR.collectBlocks(model).filter(b => b.kind !== 'pagebreak');
  return { model, blocks };
}

function insertSource(ws, name, input) {
  const d = readDoc(ws, name);
  const base = errorsOf(diagnose(ws, d.source).diagnostics).length;
  const src = d.source;
  const { blocks } = blockNodes(ws, src);
  const count = blocks.length;
  let at = input.at == null ? count + 1 : parseInt(input.at);
  if (isNaN(at) || at < 1 || at > count + 1) throw new OpError(`at=${input.at} 은(는) 범위(1~${count + 1})를 벗어났습니다.`);
  const text = normalize(String(input.source || '')).trim();
  if (!text) throw new OpError('추가할 코드(<p>…</p> 처럼)가 필요합니다.');
  const probe = P.parse(`<doc>${text}</doc>`);
  const pd = S.validate(probe, {});
  if (errorsOf(pd).length) throw new OpError('추가할 코드에 문법 오류가 있습니다:\n' + pd.filter(x => x.level === 'error').map(x => `  ${x.message}`).join('\n'));
  // 대상 위치: at 번째 블록 앞에 넣고, at = count+1 이면 마지막 블록 뒤
  let insertAt, indent = '  ';
  if (at <= count) {
    const target = blocks[at - 1].node;
    insertAt = target.start;
    const ls = src.lastIndexOf('\n', target.start - 1) + 1;
    const pre = src.slice(ls, target.start);
    if (/^[ \t]*$/.test(pre)) { indent = pre; insertAt = ls; }
  } else if (count) {
    const last = blocks[count - 1].node;
    insertAt = last.end;
    const ls = src.lastIndexOf('\n', last.start - 1) + 1;
    const pre = src.slice(ls, last.start);
    if (/^[ \t]*$/.test(pre)) indent = pre;
  } else {
    const doc = P.findDoc(P.parse(src));
    insertAt = doc ? doc.closeStart : src.length;
  }
  const body = text.split('\n').map((l, i) => i === 0 ? l : (l.trim() ? indent + l : l)).join('\n');
  const out = P.splice(src, insertAt, insertAt, (at <= count ? body + '\n' : '\n' + indent + body) + (at <= count && indent ? '' : ''));
  const res = writeDoc(ws, name, out, { baseErrors: base });
  return Object.assign(res, { added: at, blocks: count + 1 });
}

function updateBlock(ws, name, n, input) {
  const d = readDoc(ws, name);
  const base = errorsOf(diagnose(ws, d.source).diagnostics).length;
  const { blocks } = blockNodes(ws, d.source);
  const b = blocks[n - 1];
  if (!b) throw new OpError(`블록 ${n}번이 없습니다. (전체 ${blocks.length}개)`);
  const text = normalize(String(input.source || '')).trim();
  if (!text) throw new OpError('교체할 코드가 필요합니다.');
  const out = P.splice(d.source, b.node.start, b.node.end, text);
  const res = writeDoc(ws, name, out, { baseErrors: base });
  return Object.assign(res, { updated: n });
}
function removeBlock(ws, name, n) {
  const d = readDoc(ws, name);
  const base = errorsOf(diagnose(ws, d.source).diagnostics).length;
  const { blocks } = blockNodes(ws, d.source);
  const b = blocks[n - 1];
  if (!b) throw new OpError(`블록 ${n}번이 없습니다. (전체 ${blocks.length}개)`);
  let s = b.node.start, e = b.node.end;
  while (s > 0 && /[ \t]/.test(d.source[s - 1])) s--;
  if (d.source[s - 1] === '\n') s--;
  if (d.source[e] === '\n') e++;
  const res = writeDoc(ws, name, P.splice(d.source, s, e, ''), { baseErrors: base });
  return Object.assign(res, { removed: n, blocks: blocks.length - 1 });
}
function moveBlock(ws, name, from, to) {
  const d = readDoc(ws, name);
  const base = errorsOf(diagnose(ws, d.source).diagnostics).length;
  const { blocks } = blockNodes(ws, d.source);
  const c = blocks.length;
  if (!blocks[from - 1]) throw new OpError(`블록 ${from}번이 없습니다. (전체 ${c}개)`);
  if (to < 1 || to > c) throw new OpError(`이동할 위치 ${to}는 1~${c} 범위여야 합니다.`);
  if (from === to) return { ok: true, moved: [from, to] };
  const src = d.source;
  const a = blocks[from - 1].node, b = blocks[to - 1].node;
  if (a.parent !== b.parent) {
    throw new OpError('서로 다른 구역(<section>) 사이의 이동은 지원하지 않습니다. 같은 구역 안에서만 옮길 수 있습니다. (코드창에서 직접 옮겨 주세요)');
  }
  const text = src.slice(a.start, a.end);
  // 1) 원래 자리에서 지우고
  let insertAt = to > from ? b.end : b.start;
  if (a.start < insertAt) insertAt -= (a.end - a.start);
  let out = P.splice(src, a.start, a.end, '');
  // 2) 대상 위치에 넣습니다 (섹션 경계를 건드리지 않는 방식)
  const ls = out.lastIndexOf('\n', insertAt - 1) + 1;
  const pre = out.slice(ls, insertAt);
  const ind = /^[ \t]*$/.test(pre) ? pre : '  ';
  const body = to > from ? '\n' + ind + text : text + '\n' + ind;
  out = P.splice(out, insertAt, insertAt, body);
  const res = writeDoc(ws, name, out, { baseErrors: base });
  return Object.assign(res, { moved: [from, to] });
}

// ───── 변수 ─────
function setVars(ws, name, updates) {
  const d = readDoc(ws, name);
  const doc = P.findDoc(P.parse(d.source));
  if (!doc) throw new OpError('<doc> 요소가 없습니다.');
  let src = d.source;
  let varsEl = P.els(doc, 'vars')[0];
  const esc = P.escapeText;
  for (const [k, v] of Object.entries(updates || {})) {
    if (!/^[\w.\-가-힣]+$/.test(k)) throw new OpError(`변수 이름 "${k}"을(를) 쓸 수 없습니다.`);
    const re = new RegExp('<v\\s+name="' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"[\\s\\S]*?(\\/>|>[\\s\\S]*?<\\/v>)');
    if (re.test(src)) {
      src = src.replace(re, `<v name="${k}">${esc(v)}</v>`);
    } else {
      const parsed = P.parse(src);
      const dd = P.findDoc(parsed);
      const ve = P.els(dd, 'vars')[0];
      if (ve) src = P.splice(src, ve.closeStart, ve.closeStart, `    <v name="${k}">${esc(v)}</v>\n  `);
      else {
        // <doc> 시작 직후에 <vars> 추가
        const openEnd = dd.openEnd;
        src = P.splice(src, openEnd, openEnd, `\n  <vars>\n    <v name="${k}">${esc(v)}</v>\n  </vars>\n`);
      }
    }
    // 이후 반복에서 최신 소스를 기준으로
    const np = P.parse(src); const nd = P.findDoc(np);
    if (nd) { src = src; }
  }
  return writeDoc(ws, name, src, { baseErrors: errorsOf(diagnose(ws, d.source).diagnostics).length });
}

// ───── 검증·이력 ─────
function validate(ws, name) {
  const d = readDoc(ws, name);
  const { diagnostics } = diagnose(ws, d.source);
  const err = errorsOf(diagnostics).length, warn = diagnostics.filter(x => x.level === 'warn').length;
  return { name: d.name, ok: err === 0, errors: err, warnings: warn, diagnostics };
}
function history(ws, name) { return ops.history(ws, name, KIND); }
function undo(ws, name, id) {
  const dir = ws.historyDir(name, KIND);
  const list = history(ws, name);
  if (!list.length) throw new OpError('되돌릴 이전 버전이 없습니다.');
  const pick = id ? list.find(x => x.id === id) : list[0];
  if (!pick) throw new OpError(`버전 "${id}"을(를) 찾을 수 없습니다.`);
  const src = normalize(fs.readFileSync(path.join(dir, pick.id + '.kg.html'), 'utf8'));
  const res = writeDoc(ws, name, src, { force: true });
  return Object.assign(res, { restored: pick.id });
}

/** 문서 관련 파일(include·이미지) 목록 — 편집기·단일 HTML 이 읽어 갈 수 있게 */
function assets(ws, name) {
  const d = readDoc(ws, name);
  const readFile = fileReader(ws);
  const includes = I.collectIncludeFiles(d.source, readFile, {}, name, 0);
  const parsed = P.parse(d.source);
  const images = new Set();
  const sheet = [];
  P.walk(parsed.root, n => {
    if (n.type !== 'el') return;
    if (n.tag === 'img' && n.attrs.src && !/^(https?:|data:)/.test(n.attrs.src)) images.add(n.attrs.src);
    if (n.tag === 'include' && n.attrs.src) images.add(n.attrs.src);
    if (n.tag === 'sheet') sheet.push(n.attrs.src || '');
  });
  // include 안의 이미지도
  for (const rel of Object.keys(includes)) {
    const p = P.parse(includes[rel]);
    P.walk(p.root, n => { if (n.type === 'el' && n.tag === 'img' && n.attrs.src && !/^(https?:|data:)/.test(n.attrs.src)) images.add(n.attrs.src); });
  }
  return { name: d.name, includes, images: [...images], sheets: sheet, diagnostics: validate(ws, name).diagnostics };
}

module.exports = { expandSheets,
  KIND, listDocs, readDoc, diagnose, buildModel, writeDoc, newDoc, outline, blockList,
  insertSource, updateBlock, removeBlock, moveBlock, setVars, validate, history, undo,
  templateNames, templateSource, assets, fileReader, setDocAttrText,
};
