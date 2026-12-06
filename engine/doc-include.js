/*
 * TRAY Office · 코글 전개기 (include · 변수 · 반복) — 순수 함수
 *   렌더링 전에 문서 트리를 "펼쳐서" 완전한 하나의 트리로 만듭니다. 부수효과 없음 → 단위 테스트 가능.
 *   · include src="…" part="id"   : 작업 폴더 안의 다른 .kg.html 조각을 가져옴 (순환·탈출 차단)
 *   · 변수                        : <vars><v name="학교명">값</v></vars> → 본문 {{학교명}} 또는 <v name="학교명"/>
 *   · repeat for="rows" as="r"    : <data>{JSON}</data> 의 배열만큼 반복, {{r.name}} 으로 항목 필드 사용
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'));
  else root.TrayDocInclude = factory(root.TrayParser);
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';

  const MAX_DEPTH = 8;
  const MAX_INCLUDE_BYTES = 2 * 1024 * 1024;   // include 합계 2MB
  const MAX_REPEAT = 2000;                     // 반복 상한

  const cloneAttrs = a => Object.assign({}, a || {});
  function cloneShallow(n) {
    if (n.type === 'text') return { type: 'text', text: n.text, raw: n.raw, start: n.start, end: n.end, parent: null };
    if (n.type === 'comment') return { type: 'comment', text: n.text, start: n.start, end: n.end, parent: null };
    return { type: 'el', tag: n.tag, attrs: cloneAttrs(n.attrs), children: [], start: n.start, end: n.end, openEnd: n.openEnd, closeStart: n.closeStart, line: n.line, selfClosing: n.selfClosing, parent: null };
  }

  // 값 → 표시 문자열
  function str(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map(str).join(', ');
    return '';
  }

  function makeCtx(opts) {
    return {
      vars: Object.assign({}, opts.vars || {}),
      scope: [],                       // repeat 항목 스택
      stack: [],                       // include 경로 스택 (순환 감지)
      depth: 0,
      bytes: 0,
      origin: opts.origin || '',
      readFile: opts.readFile || null,
      diagnostics: [],
      stats: { includes: 0, repeats: 0, varsUsed: 0, files: [] },
      maxDepth: opts.maxDepth || MAX_DEPTH,
      maxRepeat: opts.maxRepeat || MAX_REPEAT,
    };
  }
  function warn(ctx, node, message) {
    ctx.diagnostics.push({ level: 'warn', line: (node && node.line) || 1, message, origin: ctx.origin });
  }
  function error(ctx, node, message) {
    ctx.diagnostics.push({ level: 'error', line: (node && node.line) || 1, message, origin: ctx.origin });
  }

  function lookup(name, ctx) {
    name = String(name || '').trim();
    if (!name) return undefined;
    if (name.indexOf('.') >= 0) {
      const [head, ...rest] = name.split('.');
      // 가장 안쪽 scope 부터
      for (let i = ctx.scope.length - 1; i >= 0; i--) {
        const sc = ctx.scope[i];
        if (!(head in sc)) continue;
        let v = sc[head];
        for (const k of rest) { if (v == null) { v = undefined; break; } v = v[k]; }
        return str(v);
      }
      if (head in ctx.vars) {
        let v = ctx.vars[head];
        for (const k of rest) { if (v == null) { v = undefined; break; } v = v[k]; }
        return str(v);
      }
      return undefined;
    }
    for (let i = ctx.scope.length - 1; i >= 0; i--) if (name in ctx.scope[i]) return str(ctx.scope[i][name]);
    if (name in ctx.vars) return str(ctx.vars[name]);
    return undefined;
  }

  const VAR_RE = /\{\{\s*([^{}@]+?)\s*\}\}/g;
  function subst(text, ctx, node) {
    if (text == null) return text;
    return String(text).replace(VAR_RE, (m, name) => {
      const v = lookup(name, ctx);
      if (v === undefined) {
        if (!ctx._missing) ctx._missing = new Set();
        if (!ctx._missing.has(name)) { ctx._missing.add(name); warn(ctx, node, `변수 "${name}" 값을 찾지 못했습니다. (빈 값으로 처리) <vars> 에 추가하세요.`); }
        return '';
      }
      ctx.stats.varsUsed++;
      return v;
    });
  }

  function parseFile(source, origin) {
    const parsed = P.parse(source);
    parsed.diagnostics.forEach(d => { d.origin = origin; });
    return parsed;
  }

  /** <data> JSON 읽기 */
  function readData(node, ctx) {
    const dataEl = P.els(node, 'data')[0];
    let raw = null;
    if (dataEl) raw = P.textOf(dataEl);
    else if (node.attrs && node.attrs.src) {
      const got = ctx.readFile ? ctx.readFile(node.attrs.src) : null;
      if (got && typeof got === 'object') raw = got.source;
      else if (typeof got === 'string') raw = got;
    }
    if (raw == null) return null;
    try { return JSON.parse(raw); }
    catch (e) { error(ctx, dataEl || node, `<repeat> 의 <data> 가 올바른 JSON 이 아닙니다: ${e.message}`); return null; }
  }

  /** 노드 배열을 전개해서 새 배열로 */
  function expandChildren(nodes, ctx) {
    const out = [];
    for (const n of nodes || []) {
      const r = expandNode(n, ctx);
      if (Array.isArray(r)) out.push(...r); else if (r) out.push(r);
    }
    return out;
  }

  function expandNode(n, ctx) {
    if (n.type === 'text') {
      const t = cloneShallow(n);
      t.text = subst(n.text, ctx, n);
      t.raw = t.text;
      return t;
    }
    if (n.type === 'comment') return cloneShallow(n);
    const tag = n.tag;

    // ── include ──
    if (tag === 'include') {
      const src = n.attrs.src;
      if (!src) { error(ctx, n, '<include> 에 src="파일경로" 가 없습니다.'); return null; }
      if (!ctx.readFile) { error(ctx, n, '<include> 는 파일을 읽을 수 있는 환경(서버)에서만 동작합니다.'); return null; }
      const got = ctx.readFile(src);
      if (!got) { error(ctx, n, `<include src="${src}"> 파일을 찾을 수 없거나 작업 폴더 밖입니다.`); return null; }
      const source = typeof got === 'string' ? got : got.source;
      const key = (typeof got === 'object' && got.path) ? got.path : String(src);
      if (ctx.stack.indexOf(key) >= 0 || ctx.stack.indexOf(src) >= 0) {
        error(ctx, n, `<include src="${src}"> 순환 참조입니다. (${ctx.stack.concat(key).join(' → ')})`);
        return null;
      }
      if (ctx.depth >= ctx.maxDepth) { error(ctx, n, `<include> 중첩이 너무 깊습니다 (최대 ${ctx.maxDepth}단계).`); return null; }
      ctx.bytes += String(source).length;
      if (ctx.bytes > MAX_INCLUDE_BYTES) { error(ctx, n, `include 로 불러온 내용이 너무 큽니다 (최대 ${Math.round(MAX_INCLUDE_BYTES / 1048576)}MB).`); return null; }

      const parsed = parseFile(source, key);
      parsed.diagnostics.forEach(d => ctx.diagnostics.push(d));
      const docEl = P.findDoc(parsed);
      let host = docEl || parsed.root;
      let kids;
      const part = n.attrs.part;
      if (part) {
        let found = null;
        P.walk(host, x => { if (!found && x.type === 'el' && (x.attrs && x.attrs.id === part)) found = x; });
        if (!found) { error(ctx, n, `<include src="${src}" part="${part}"> 에 해당하는 id="${part}" 요소가 없습니다.`); return null; }
        kids = (found.tag === 'section' || found.tag === 'appendix' || found.tag === 'abstract') ? found.children : [found];
      } else {
        kids = (host.children || []).filter(k => !(k.type === 'el' && ['vars', 'theme', 'meta'].includes(k.tag)));
      }
      ctx.stats.includes++; ctx.stats.files.push(key);
      const sub = Object.assign({}, ctx, { stack: ctx.stack.concat(key), depth: ctx.depth + 1, origin: key });
      sub.diagnostics = ctx.diagnostics; sub.stats = ctx.stats; sub.bytes = ctx.bytes;
      const expanded = expandChildren(kids, sub);
      ctx.bytes = sub.bytes;
      // include 로 들어온 내용은 직접 편집 대상이 아님
      expanded.forEach(el => mark(el, 'included'));
      return expanded;
    }

    // ── repeat ──
    if (tag === 'repeat') {
      const forName = n.attrs.for;
      if (!forName) { error(ctx, n, '<repeat> 에 for="배열이름" 이 없습니다.'); return null; }
      const json = readData(n, ctx);
      const arr = json ? json[forName] : null;
      if (!Array.isArray(arr)) {
        if (json) error(ctx, n, `<repeat for="${forName}"> : data 안에 "${forName}" 배열이 없습니다.`);
        return null;
      }
      const as = n.attrs.as || 'item', idxName = n.attrs.index || 'i';
      const body = (n.children || []).filter(k => !(k.type === 'el' && k.tag === 'data'));
      const out = [];
      const limit = Math.min(arr.length, ctx.maxRepeat);
      if (arr.length > ctx.maxRepeat) warn(ctx, n, `<repeat> 항목이 ${arr.length}개라 앞의 ${ctx.maxRepeat}개만 만들었습니다.`);
      for (let i = 0; i < limit; i++) {
        const scope = {}; scope[as] = arr[i]; scope[idxName] = i; scope.first = i === 0; scope.last = i === limit - 1;
        const sub = Object.assign({}, ctx, { scope: ctx.scope.concat([scope]) });
        sub.diagnostics = ctx.diagnostics; sub.stats = ctx.stats;
        const kids = expandChildren(body, sub);
        kids.forEach(el => mark(el, 'repeat'));
        out.push(...kids);
      }
      ctx.stats.repeats += limit;
      return out;
    }

    // ── 변수 값 자리 (<v name="…"/>) ──
    if (tag === 'v') {
      if (n.parent && n.parent.tag === 'vars') return null;         // 정의는 본문에서 제거
      const name = n.attrs.name;
      let v = lookup(name, ctx);
      if (v === undefined || v === '') {
        if (n.attrs['default'] != null) v = subst(n.attrs['default'], ctx, n);
        else {
          if (!ctx._missing) ctx._missing = new Set();
          if (!ctx._missing.has(name)) {
            ctx._missing.add(name);
            warn(ctx, n, `변수 "${name}" 값을 찾지 못했습니다. (빈 값으로 처리) <vars> 에 추가하세요.`);
          }
          v = '';
        }
      }
      ctx.stats.varsUsed++;
      return { type: 'text', text: v, raw: v, start: n.start, end: n.end, generated: 'var', parent: null };
    }

    // ── 일반 요소 ──
    const el = cloneShallow(n);
    for (const k in el.attrs) el.attrs[k] = subst(el.attrs[k], ctx, n);
    el.children = expandChildren(n.children, ctx);
    return el;
  }

  // 표시(생성 경로)를 자손에게 남깁니다 → 직접 편집 가능 여부 판단
  function mark(node, kind) {
    if (!node || node.type !== 'el') return;
    node.generated = node.generated || kind;
    (node.children || []).forEach(c => mark(c, kind));
  }
  function linkParents(node, parent) {
    node.parent = parent || null;
    (node.children || []).forEach(c => linkParents(c, node));
  }

  /**
   * 문서 소스를 전개합니다.
   * @param source  원본 문자열
   * @param opts    { readFile(rel) -> {path,source}|string|null, vars, origin }
   * @returns { doc, root, diagnostics, stats, vars, parsed }
   */
  function expand(source, opts) {
    opts = opts || {};
    const ctx = makeCtx(opts);
    const parsed = parseFile(P.normalize ? P.normalize(source) : String(source || ''), opts.origin || '');
    // 문서 자체의 변수 정의를 먼저 모읍니다 (include 보다 우선)
    const docEl = P.findDoc(parsed);
    if (docEl) {
      const varsEl = P.els(docEl, 'vars')[0];
      if (varsEl) P.els(varsEl, 'v').forEach(v => { if (v.attrs.name) ctx.vars[v.attrs.name] = P.textOf(v).trim(); });
    }
    // 원인 진단(문법 오류)은 그대로 전달
    parsed.diagnostics.forEach(d => ctx.diagnostics.push(d));
    const base = docEl || { type: 'el', tag: 'doc', attrs: {}, children: parsed.root.children, line: 1, start: 0, end: 0 };
    const outDoc = cloneShallow(base);
    outDoc.attrs = cloneAttrs(base.attrs);
    for (const k in outDoc.attrs) outDoc.attrs[k] = subst(outDoc.attrs[k], ctx, base);
    outDoc.children = expandChildren(base.children, ctx);
    // <vars> 는 트리에 남겨 두되(값 참조용) 렌더에서는 건너뜁니다.
    linkParents(outDoc, null);
    return {
      doc: outDoc,
      root: outDoc,
      diagnostics: ctx.diagnostics,
      stats: ctx.stats,
      vars: ctx.vars,
      parsed,
      source: String(source || ''),
      origin: opts.origin || '',
    };
  }

  /** include 로 참조되는 파일들을 재귀적으로 모읍니다 (단일 HTML 내보내기·브라우저 편집용) */
  function collectIncludeFiles(source, readFile, seen, origin, depth) {
    seen = seen || {};
    depth = depth || 0;
    if (depth > MAX_DEPTH) return seen;
    const parsed = P.parse(String(source || ''));
    const wanted = [];
    P.walk(parsed.root, n => { if (n.type === 'el' && n.tag === 'include' && n.attrs.src) wanted.push(n.attrs.src); });
    for (const rel of wanted) {
      if (seen[rel]) continue;
      const got = readFile ? readFile(rel) : null;
      if (!got) continue;
      const src = typeof got === 'string' ? got : got.source;
      seen[rel] = src;
      collectIncludeFiles(src, readFile, seen, rel, depth + 1);
    }
    return seen;
  }

  return { expand, collectIncludeFiles, lookup, subst, MAX_DEPTH, MAX_INCLUDE_BYTES, MAX_REPEAT };
});
