/*
 * TRAY Point · 덱 조작 로직 (CLI · HTTP API · MCP가 모두 이 파일을 공유합니다)
 *  - 모든 쓰기는: 검증 → 자동 백업 → 원자적 저장
 *  - 슬라이드 번호는 항상 1부터 시작합니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../engine/parser.js');
const S = require('../engine/schema.js');
const K = require('./kinds.js');

class OpError extends Error {
  constructor(message, extra) { super(message); this.extra = extra || {}; this.code = 'TRAY_OP'; }
}
const normalize = s => String(s).replace(/^﻿/, '').replace(/\r\n?/g, '\n');

class Workspace {
  constructor(root) {
    this.root = path.resolve(root);
    fs.mkdirSync(this.root, { recursive: true });
  }
  safeName(name, kind) {
    name = K.stripExt(String(name == null ? '' : name).trim());
    const label = kind === 'cs' ? '시트' : kind === 'kg' ? '문서' : kind === 'cut' ? '영상' : '덱';
    if (!name || name.length > 80 || /[\\/:*?"<>|\u0000-\u001f]/.test(name) || name.startsWith('.') || name === '..') throw new OpError(`${label} 이름 "${name}"을(를) 쓸 수 없습니다. (/ \\ : * ? " < > | 및 맨 앞의 점은 금지)`);
    // TRAY Cut 은 자기 프로젝트 이름 규칙이 더 엄격합니다(글자·숫자로 시작, 64자, '.'로 끝나지 않음).
    //  같은 폴더를 쓰므로, Cut 이 열 수 없는 이름은 여기서 미리 막습니다.
    if (kind === 'cut' && (!/^[\p{L}\p{N}][\p{L}\p{N}_.\- ]{0,63}$/u.test(name) || name.endsWith('.'))) {
      throw new OpError(`영상 이름 "${name}"을(를) 쓸 수 없습니다. TRAY Cut 은 글자·숫자로 시작하는 64자 이하 이름만 엽니다.`);
    }
    return name;
  }
  // kind: 'tp'(코드포인트) · 'kg'(코글) · 'cs'(코셀) · 'cut'(영상). 확장자만 다르고 작업 폴더는 같습니다.
  ext(kind) { return K.extOf(kind || 'tp'); }
  file(name, kind) { kind = kind || 'tp'; return path.join(this.root, this.safeName(name, kind) + this.ext(kind)); }
  historyDir(name, kind) { kind = kind || 'tp'; return path.join(this.root, '.tray-history', this.safeName(name, kind) + (kind === 'tp' ? '' : '.' + kind)); }
  exists(name, kind) { return fs.existsSync(this.file(name, kind)); }
  // 작업 폴더에 있는 해당 종류 파일들의 이름(확장자 제외) 목록
  listNames(kind) {
    kind = kind || 'tp';
    let files = [];
    try { files = fs.readdirSync(this.root); } catch (e) { return []; }
    return files.filter(f => K.kindOfFile(f) === kind).sort().map(f => K.stripExt(f));
  }
  // 작업 폴더 밖으로 나가는 경로 차단
  resolveInside(rel) {
    const p = path.resolve(this.root, '.' + path.sep + decodeURIComponent(String(rel)).replace(/^[/\\]+/, ''));
    if (p !== this.root && !p.startsWith(this.root + path.sep)) return null;
    if (p.split(path.sep).includes('.tray-history')) return null;
    return p;
  }
}

function listDecks(ws) {
  return fs.readdirSync(ws.root).filter(f => K.kindOfFile(f) === 'tp').sort().map(f => {
    const name = K.stripExt(f);
    const st = fs.statSync(path.join(ws.root, f));
    let title = '', slides = 0, theme = '';
    try {
      const parsed = P.parse(normalize(fs.readFileSync(path.join(ws.root, f), 'utf8')));
      const d = P.findDeck(parsed);
      if (d) { title = d.attrs.title || ''; theme = d.attrs.theme || ''; slides = P.els(d, 'slide').length; }
    } catch (e) {}
    return { name, title, slides, theme, mtime: st.mtimeMs, size: st.size };
  });
}

function readDeck(ws, name) {
  const f = ws.file(name);
  if (!fs.existsSync(f)) throw new OpError(`덱 "${name}"이(가) 없습니다. (list 명령으로 확인)`);
  const source = normalize(fs.readFileSync(f, 'utf8'));
  return { name: ws.safeName(name), source, hash: P.hash(source), path: f };
}

function diagnose(ws, source) {
  const parsed = P.parse(source);
  const diagnostics = S.validate(parsed, { checkFile: rel => { const p = ws.resolveInside(rel); return !!p && fs.existsSync(p); } });
  return { parsed, diagnostics };
}
const errorsOf = ds => ds.filter(d => d.level === 'error');

function backup(ws, name, kind) {
  kind = kind || 'tp';
  const f = ws.file(name, kind);
  if (!fs.existsSync(f)) return;
  const dir = ws.historyDir(name, kind);
  fs.mkdirSync(dir, { recursive: true });
  const ext = ws.ext(kind);
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 17);
  let dest = path.join(dir, stamp + ext), k = 1;
  while (fs.existsSync(dest)) dest = path.join(dir, `${stamp}-${k++}${ext}`);
  fs.copyFileSync(f, dest);
  const all = fs.readdirSync(dir).sort();
  while (all.length > 60) fs.unlinkSync(path.join(dir, all.shift()));
}

/**
 * 덱 전체를 저장합니다.
 * @param opts.force  오류가 있어도 저장 (편집기에서 입력 중일 때)
 * @param opts.baseErrors  이 값보다 오류가 늘어나면 거부 (슬라이드 단위 작업용)
 */
function writeDeck(ws, name, source, opts) {
  opts = opts || {};
  source = normalize(source);
  const { diagnostics } = diagnose(ws, source);
  const errs = errorsOf(diagnostics);
  const allowed = opts.baseErrors != null ? opts.baseErrors : 0;
  if (!opts.force && errs.length > allowed) {
    throw new OpError(`저장하지 않았습니다: 코드에 오류 ${errs.length}개가 있습니다. 먼저 고쳐 주세요.\n` + errs.slice(0, 8).map(d => `  줄 ${d.line}: ${d.message}`).join('\n'), { diagnostics });
  }
  const f = ws.file(name);
  backup(ws, name, 'tp');
  const tmp = f + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, source, 'utf8');
  fs.renameSync(tmp, f);
  const parsed = P.parse(source), deck = P.findDeck(parsed);
  return { ok: true, name: ws.safeName(name), hash: P.hash(source), slides: deck ? P.els(deck, 'slide').length : 0, diagnostics };
}

const STARTER = (title, theme) => `<deck theme="${theme || 'tray-white'}" title="${P.escapeAttr(title)}" transition="fade" numbers="true" progress="true">

  <slide layout="title">
    <h1 anim="up">${P.escapeText(title)}</h1>
    <p class="sub" anim="up" delay="150">여기에 부제를 쓰세요</p>
    <notes>첫 슬라이드 발표자 노트</notes>
  </slide>

</deck>
`;
function newDeck(ws, name, opts) {
  opts = opts || {};
  name = ws.safeName(name);
  if (ws.exists(name)) throw new OpError(`덱 "${name}"이(가) 이미 있습니다.`);
  const theme = opts.theme || 'tray-white';
  if (!S.THEMES.includes(theme)) throw new OpError(`알 수 없는 테마 "${theme}". 사용 가능: ${S.THEMES.join(', ')}`);
  const src = opts.source ? normalize(opts.source) : STARTER(opts.title || name, theme);
  return writeDeck(ws, name, src, { force: !!opts.force });
}

// ───── 슬라이드 단위 ─────
function slidesOf(parsed) {
  const deck = P.findDeck(parsed);
  if (!deck) throw new OpError('<deck> 요소가 없어 슬라이드를 찾을 수 없습니다. write 명령으로 덱을 먼저 고치세요.');
  return { deck, slides: P.els(deck, 'slide') };
}
function titleOf(sl) {
  let t = '';
  P.walk(sl, n => { if (!t && n.type === 'el' && /^h[123]$/.test(n.tag)) { t = P.textOf(n).trim(); return false; } });
  return t || sl.attrs.title || '';
}
function outline(ws, name) {
  const d = readDeck(ws, name);
  const parsed = P.parse(d.source);
  const { deck, slides } = slidesOf(parsed);
  return {
    name: d.name, title: deck.attrs.title || '', theme: deck.attrs.theme || 'tray-white', count: slides.length, hash: d.hash,
    slides: slides.map((sl, i) => {
      const tags = {}; let steps = 0, notes = '';
      P.walk(sl, n => {
        if (n.type !== 'el' || n === sl) return;
        if (n.tag === 'notes') { notes = P.textOf(n).trim().replace(/\s+/g, ' ').slice(0, 80); return false; }
        tags[n.tag] = (tags[n.tag] || 0) + 1;
        if (n.attrs.step && !isNaN(+n.attrs.step)) steps = Math.max(steps, +n.attrs.step);
        if (n.attrs.animate === 'steps') steps += P.els(n).length;
      });
      return { n: i + 1, layout: sl.attrs.layout || 'content', title: titleOf(sl), line: sl.line, lines: d.source.slice(sl.start, sl.end).split('\n').length, elements: tags, clickSteps: steps, notes: notes || undefined };
    }),
  };
}
function getSlide(ws, name, n) {
  const d = readDeck(ws, name);
  const { slides } = slidesOf(P.parse(d.source));
  const sl = slides[n - 1];
  if (!sl) throw new OpError(`슬라이드 ${n}번이 없습니다. (전체 ${slides.length}장)`);
  return { n, source: d.source.slice(sl.start, sl.end), line: sl.line };
}

// spec(JSON) → <slide> 마크업
function slideFromSpec(spec, indent) {
  const ind = indent == null ? '    ' : indent;
  const esc = P.escapeText, ea = P.escapeAttr;
  const a = [];
  const layout = spec.layout || (spec.image ? 'image-right' : 'content');
  a.push(`layout="${ea(layout)}"`);
  ['transition', 'bg', 'theme', 'id', 'chrome', 'valign', 'animate'].forEach(k => { if (spec[k]) a.push(`${k}="${ea(spec[k])}"`); });
  if (spec.bgImage) a.push(`bg-image="${ea(spec.bgImage)}"`);
  const L = [];
  if (spec.particles) L.push(`<particles type="${ea(typeof spec.particles === 'string' ? spec.particles : 'network')}"/>`);
  if (spec.image) L.push(`<img src="${ea(spec.image)}"${spec.imageAlt ? ` alt="${ea(spec.imageAlt)}"` : ''}/>`);
  if (spec.title) L.push(layout === 'title' || layout === 'section' ? `<h1 anim="up">${esc(spec.title)}</h1>` : `<h2>${esc(spec.title)}</h2>`);
  if (spec.subtitle) L.push(`<p class="sub"${layout === 'title' ? ' anim="up" delay="150"' : ''}>${esc(spec.subtitle)}</p>`);
  if (spec.text) L.push(`<p class="lead">${esc(spec.text)}</p>`);
  if (Array.isArray(spec.bullets) && spec.bullets.length) L.push(`<ul${spec.steps ? ' animate="steps"' : ' animate="stagger"'}>\n${spec.bullets.map(b => ind + '    <li>' + esc(b) + '</li>').join('\n')}\n${ind}  </ul>`);
  if (spec.body) L.push(String(spec.body).trim());
  if (spec.notes) L.push(`<notes>${esc(spec.notes)}</notes>`);
  if (!L.length) L.push('<h2>제목</h2>');
  return `<slide ${a.join(' ')}>\n${L.map(x => ind + '  ' + x).join('\n')}\n${ind}</slide>`;
}
function resolveSlideSource(input, indent) {
  if (input.source && String(input.source).trim()) {
    const s = String(input.source).trim();
    if (!/^<slide[\s>]/.test(s)) throw new OpError('source는 <slide …> … </slide> 형태여야 합니다.');
    const parsed = P.parse(s);
    const els = P.els(parsed.root);
    if (els.length !== 1 || els[0].tag !== 'slide') throw new OpError('source에는 <slide> 요소가 정확히 하나만 있어야 합니다.');
    if (errorsOf(parsed.diagnostics).length) throw new OpError('slide 코드 문법 오류:\n' + errorsOf(parsed.diagnostics).map(d => `  줄 ${d.line}: ${d.message}`).join('\n'));
    return s;
  }
  if (input.spec && typeof input.spec === 'object') return slideFromSpec(input.spec, indent);
  throw new OpError('source(<slide> 코드) 또는 spec(JSON) 중 하나가 필요합니다.');
}
function indentOf(src, node) { const ls = src.lastIndexOf('\n', node.start - 1) + 1; const pre = src.slice(ls, node.start); return /^[ \t]*$/.test(pre) ? pre : '  '; }
function reindent(text, ind) { return text.split('\n').map((l, i) => (i === 0 || !l.trim() ? l : ind + l.replace(/^\s{0,0}/, ''))).join('\n'); }

function slideOp(ws, name, fn, opts) {
  const d = readDeck(ws, name);
  const before = diagnose(ws, d.source);
  const base = errorsOf(before.diagnostics).length;
  const { deck, slides } = slidesOf(before.parsed);
  const out = fn({ src: d.source, deck, slides, parsed: before.parsed });
  const res = writeDeck(ws, name, out.source, { baseErrors: base, force: opts && opts.force });
  return Object.assign(res, out.info || {});
}
function addSlide(ws, name, input) {
  return slideOp(ws, name, ({ src, deck, slides }) => {
    const count = slides.length;
    let at = input.at == null ? count + 1 : parseInt(input.at);
    if (isNaN(at) || at < 1 || at > count + 1) throw new OpError(`at=${input.at} 은(는) 범위(1~${count + 1})를 벗어났습니다.`);
    const ind = slides[0] ? indentOf(src, slides[0]) : '  ';
    const text = resolveSlideSource(input, ind);
    const body = reindent(text, ind);
    let out;
    if (at <= count) { const t = slides[at - 1]; out = P.splice(src, t.start, t.start, body + '\n\n' + ind); }
    else if (count) { const last = slides[count - 1]; out = P.splice(src, last.end, last.end, '\n\n' + ind + body); }
    else { out = P.splice(src, deck.closeStart, deck.closeStart, ind + body + '\n'); }
    return { source: out, info: { added: at, slides: count + 1 } };
  }, input);
}
function updateSlide(ws, name, n, input) {
  return slideOp(ws, name, ({ src, slides }) => {
    const sl = slides[n - 1];
    if (!sl) throw new OpError(`슬라이드 ${n}번이 없습니다. (전체 ${slides.length}장)`);
    const ind = indentOf(src, sl);
    const body = reindent(resolveSlideSource(input, ind), ind);
    return { source: P.splice(src, sl.start, sl.end, body), info: { updated: n } };
  }, input);
}
function removeSlide(ws, name, n, opts) {
  return slideOp(ws, name, ({ src, slides }) => {
    const sl = slides[n - 1];
    if (!sl) throw new OpError(`슬라이드 ${n}번이 없습니다. (전체 ${slides.length}장)`);
    let s = sl.start, e = sl.end;
    // 앞쪽 들여쓰기와 뒤쪽 빈 줄을 같이 정리
    while (s > 0 && /[ \t]/.test(src[s - 1])) s--;
    while (e < src.length && src[e] === '\n' && src[e + 1] === '\n') e++;
    if (src[e] === '\n') e++;
    return { source: P.splice(src, s, e, ''), info: { removed: n, slides: slides.length - 1 } };
  }, opts);
}
function moveSlide(ws, name, from, to) {
  return slideOp(ws, name, ({ src, deck, slides }) => {
    const c = slides.length;
    if (!slides[from - 1]) throw new OpError(`슬라이드 ${from}번이 없습니다. (전체 ${c}장)`);
    if (to < 1 || to > c) throw new OpError(`이동할 위치 ${to}는 1~${c} 범위여야 합니다.`);
    if (from === to) return { source: src, info: { moved: [from, to] } };
    const texts = slides.map(sl => src.slice(sl.start, sl.end));
    const [m] = texts.splice(from - 1, 1); texts.splice(to - 1, 0, m);
    const ind = indentOf(src, slides[0]);
    const first = slides[0].start, last = slides[c - 1].end;
    const out = P.splice(src, first, last, texts.join('\n\n' + ind));
    return { source: out, info: { moved: [from, to] } };
  });
}
function duplicateSlide(ws, name, n) {
  return slideOp(ws, name, ({ src, slides }) => {
    const sl = slides[n - 1];
    if (!sl) throw new OpError(`슬라이드 ${n}번이 없습니다. (전체 ${slides.length}장)`);
    const ind = indentOf(src, sl);
    let text = src.slice(sl.start, sl.end).replace(/(<slide\b[^>]*?)\sid="[^"]*"/, '$1');
    return { source: P.splice(src, sl.end, sl.end, '\n\n' + ind + text), info: { duplicated: n, added: n + 1 } };
  });
}
function setDeckAttr(ws, name, attr, value) {
  return slideOp(ws, name, ({ src, deck }) => ({ source: P.setAttr(src, deck, attr, value), info: { [attr]: value } }));
}
function setTheme(ws, name, theme) {
  const d = readDeck(ws, name);
  const parsed = P.parse(d.source), deck = P.findDeck(parsed);
  if (!deck) throw new OpError('<deck>가 없습니다.');
  const customs = P.els(deck, 'theme').map(t => t.attrs.name);
  if (!S.THEMES.includes(theme) && !customs.includes(theme)) throw new OpError(`알 수 없는 테마 "${theme}". 사용 가능: ${S.THEMES.concat(customs).join(', ')}`);
  return setDeckAttr(ws, name, 'theme', theme);
}

function history(ws, name, kind) {
  kind = kind || 'tp';
  const dir = ws.historyDir(name, kind);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort().reverse().map(f => ({ id: K.stripExt(f), size: fs.statSync(path.join(dir, f)).size }));
}
function undo(ws, name, id, kind) {
  kind = kind || 'tp';
  const dir = ws.historyDir(name, kind);
  const list = history(ws, name, kind);
  if (!list.length) throw new OpError('되돌릴 이전 버전이 없습니다.');
  const pick = id ? list.find(x => x.id === id) : list[0];
  if (!pick) throw new OpError(`버전 "${id}"을(를) 찾을 수 없습니다.`);
  const src = normalize(fs.readFileSync(path.join(dir, pick.id + ws.ext(kind)), 'utf8'));
  const res = writeDeck(ws, name, src, { force: true });
  return Object.assign(res, { restored: pick.id });
}

function validate(ws, name) {
  const d = readDeck(ws, name);
  const { diagnostics } = diagnose(ws, d.source);
  const err = errorsOf(diagnostics).length, warn = diagnostics.filter(x => x.level === 'warn').length;
  return { name: d.name, ok: err === 0, errors: err, warnings: warn, diagnostics };
}

function info(ws, o) {
  o = o || {};
  const cli = o.cli || `node "${path.resolve(__dirname, '..', 'bin', 'tray-point.js')}"`;
  const script = path.resolve(__dirname, '..', 'bin', 'tray-point.js');
  return {
    name: 'TRAY Point', version: require('../package.json').version, root: ws.root, cli, port: o.port || null,
    mcp: { mcpServers: { 'tray-point': { command: 'node', args: [script, 'mcp', '--root', ws.root] } } },
    // TRAY Cut(영상) — Office 가 필요할 때 백그라운드로 띄우는 편집 서버. CLI로 직접 쓸 수도 있습니다.
    cut: {
      dir: path.resolve(__dirname, '..', 'third_party', 'tray-cut'),
      cli: `node "${path.resolve(__dirname, '..', 'third_party', 'tray-cut', 'bin', 'tray-cut.js')}" --dir "${ws.root}"`,
      editor: '/?cut=',
    },
  };
}

module.exports = { Workspace, OpError, K, listDecks, readDeck, writeDeck, newDeck, outline, getSlide, addSlide, updateSlide, removeSlide, moveSlide, duplicateSlide, setDeckAttr, setTheme, history, undo, validate, diagnose, info, slideFromSpec, normalize };
