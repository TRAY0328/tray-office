/*
 * TRAY Office · 공용 마크업 파서 (브라우저 + Node 겸용, 외부 의존성 없음)
 *
 * HTML과 비슷한 선언형 문서(.tp.html / .cs.html / .cg.html)를 트리로 바꿉니다.
 *  - 모든 노드에 원본 문자열 위치(start/end)를 기록 → 화면에서 글자를 고치면
 *    코드의 그 부분만 정확히 바꿔치기할 수 있습니다 (AI가 쓴 구조·주석 보존).
 *  - 오류가 있어도 멈추지 않고 최대한 복구해서 진단(diagnostics) 목록을 돌려줍니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrayParser = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 닫는 태그나 '/>' 없이도 자식이 없는 태그
  const VOID = new Set(['img', 'br', 'hr', 'source', 'track', 'input', 'meta', 'link', 'embed',
    'spacer', 'divider', 'edge', 'icon', 'particles', 'series', 'd']);
  // 내용을 있는 그대로(태그 해석 없이) 읽는 태그
  const RAW = new Set(['code', 'style', 'script', 'math-src']);

  const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', copy: '©', middot: '·', times: '×', rarr: '→', larr: '←' };
  function decode(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, g) => {
      if (g[0] === '#') {
        const code = g[1].toLowerCase() === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
        try { return String.fromCodePoint(code); } catch (e) { return m; }
      }
      const v = ENT[g.toLowerCase()];
      return v === undefined ? m : v;
    });
  }
  function escapeText(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function escapeAttr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

  const OPEN_RE = /<([A-Za-z][\w:.-]*)/y;
  const CLOSE_RE = /<\/([A-Za-z][\w:.-]*)\s*>/y;
  const ATTR_RE = /\s*([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
  const TAIL_RE = /\s*(\/?)>/y;

  function parse(src) {
    src = String(src == null ? '' : src);
    const diagnostics = [];
    const n = src.length;
    const lineStarts = [0];
    for (let i = 0; i < n; i++) if (src.charCodeAt(i) === 10) lineStarts.push(i + 1);
    function lineOf(off) {
      let lo = 0, hi = lineStarts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= off) lo = mid; else hi = mid - 1; }
      return { line: lo + 1, col: off - lineStarts[lo] + 1 };
    }
    function diag(level, off, message) {
      const p = lineOf(Math.min(off, n));
      diagnostics.push({ level, line: p.line, col: p.col, message });
    }

    const rootNode = { type: 'el', tag: '#root', attrs: {}, children: [], start: 0, end: n, openEnd: 0, closeStart: n, line: 1 };
    const stack = [rootNode];
    const top = () => stack[stack.length - 1];
    function pushText(from, to) {
      if (to > from) {
        const raw = src.slice(from, to);
        top().children.push({ type: 'text', raw, text: decode(raw), start: from, end: to });
      }
    }

    let i = 0;
    while (i < n) {
      const lt = src.indexOf('<', i);
      if (lt < 0) { pushText(i, n); break; }
      if (lt > i) pushText(i, lt);

      // 주석
      if (src.startsWith('<!--', lt)) {
        const e = src.indexOf('-->', lt + 4);
        const end = e < 0 ? n : e + 3;
        if (e < 0) diag('error', lt, '주석이 닫히지 않았습니다 (-->가 필요합니다).');
        top().children.push({ type: 'comment', text: src.slice(lt + 4, e < 0 ? n : e), start: lt, end });
        i = end; continue;
      }
      // <!DOCTYPE ...> 등은 건너뜀
      if (src[lt + 1] === '!' || src[lt + 1] === '?') {
        const e = src.indexOf('>', lt);
        i = e < 0 ? n : e + 1; continue;
      }
      // 닫는 태그
      CLOSE_RE.lastIndex = lt;
      let m = CLOSE_RE.exec(src);
      if (m) {
        const tag = m[1].toLowerCase();
        const closeEnd = lt + m[0].length;
        let k = stack.length - 1;
        while (k > 0 && stack[k].tag !== tag) k--;
        if (k > 0) {
          while (stack.length - 1 > k) {
            const un = stack.pop();
            un.end = lt; un.closeStart = lt; un.unclosed = true;
            diag('error', un.start, `<${un.tag}> 태그가 닫히지 않았습니다. </${tag}> 앞에서 자동으로 닫았습니다.`);
          }
          const el = stack.pop();
          el.closeStart = lt; el.end = closeEnd;
        } else if (!VOID.has(tag)) {
          diag('warn', lt, `짝이 없는 닫는 태그 </${tag}> 입니다. 무시했습니다.`);
        }
        i = closeEnd; continue;
      }
      // 여는 태그
      OPEN_RE.lastIndex = lt;
      m = OPEN_RE.exec(src);
      if (!m) { pushText(lt, lt + 1); i = lt + 1; continue; } // 그냥 '<' 문자
      const tag = m[1].toLowerCase();
      let p = lt + m[0].length;
      const attrs = {};
      let ok = false, selfClose = false;
      for (;;) {
        TAIL_RE.lastIndex = p;
        const t = TAIL_RE.exec(src);
        if (t) { selfClose = t[1] === '/'; p += t[0].length; ok = true; break; }
        ATTR_RE.lastIndex = p;
        const a = ATTR_RE.exec(src);
        if (!a || a[0].length === 0) break;
        const name = a[1].toLowerCase();
        const val = a[2] !== undefined ? a[2] : a[3] !== undefined ? a[3] : a[4] !== undefined ? a[4] : '';
        if (Object.prototype.hasOwnProperty.call(attrs, name)) diag('warn', p, `속성 "${name}"이(가) 중복되었습니다.`);
        attrs[name] = decode(val);
        p += a[0].length;
      }
      if (!ok) {
        diag('error', lt, `<${tag}> 태그가 '>'로 끝나지 않았습니다.`);
        pushText(lt, lt + 1); i = lt + 1; continue;
      }
      const el = { type: 'el', tag, attrs, children: [], start: lt, openEnd: p, end: p, closeStart: p, line: lineOf(lt).line };
      top().children.push(el);
      if (selfClose || VOID.has(tag)) { el.selfClosing = true; i = p; continue; }
      if (RAW.has(tag)) {
        const re = new RegExp('</' + tag + '\\s*>', 'ig');
        re.lastIndex = p;
        const cm = re.exec(src);
        const cs = cm ? cm.index : n;
        if (cs > p) { const raw = src.slice(p, cs); el.children.push({ type: 'text', raw, text: raw, start: p, end: cs, rawBlock: true }); }
        el.closeStart = cs;
        el.end = cm ? cs + cm[0].length : n;
        if (!cm) diag('error', lt, `<${tag}> 태그가 닫히지 않았습니다.`);
        i = el.end; continue;
      }
      stack.push(el);
      i = p;
    }
    while (stack.length > 1) {
      const un = stack.pop();
      un.end = n; un.closeStart = n; un.unclosed = true;
      diag('error', un.start, `<${un.tag}> 태그가 닫히지 않았습니다. (파일 끝까지 </${un.tag}>를 찾지 못했습니다.)`);
    }
    // 부모 참조 연결 (검증기·렌더러가 node.parent 로 문맥을 봅니다)
    (function link(node) { if (!node.children) return; for (const c of node.children) { c.parent = node; link(c); } })(rootNode);
    return { root: rootNode, diagnostics, source: src, lineOf };
  }

  // ───── 보조 함수 ─────
  function walk(node, fn, depth) {
    depth = depth || 0;
    if (fn(node, depth) === false) return;
    if (node.children) for (const c of node.children) walk(c, fn, depth + 1);
  }
  function els(node, tag) { return (node.children || []).filter(c => c.type === 'el' && (!tag || c.tag === tag)); }
  function textOf(node) {
    if (node.type === 'text') return node.text;
    if (node.type !== 'el') return '';
    return node.children.map(textOf).join('');
  }
  function findDeck(parsed) { return els(parsed.root, 'deck')[0] || null; }
  function findDoc(parsed) { return els(parsed.root, 'doc')[0] || null; }
  // 하위 전체에서 태그를 찾습니다 (직계 자식만 보는 els 와 다름)
  function descendants(node, tag) {
    const out = [];
    walk(node, n => { if (n !== node && n.type === 'el' && (!tag || n.tag === tag)) out.push(n); });
    return out;
  }

  // 코드로 노드를 만들어 문자열로 되돌릴 때 사용 (생성용)
  function serialize(node, indent) {
    indent = indent || '';
    if (node.type === 'text') return escapeText(node.text);
    if (node.type === 'comment') return indent + '<!--' + node.text + '-->';
    const at = Object.keys(node.attrs || {}).map(k => ` ${k}="${escapeAttr(node.attrs[k])}"`).join('');
    const kids = node.children || [];
    if (!kids.length) return VOID.has(node.tag) ? `${indent}<${node.tag}${at}/>` : `${indent}<${node.tag}${at}></${node.tag}>`;
    if (kids.every(k => k.type === 'text')) return `${indent}<${node.tag}${at}>${kids.map(k => escapeText(k.text)).join('')}</${node.tag}>`;
    return `${indent}<${node.tag}${at}>\n${kids.map(k => serialize(k, indent + '  ')).join('\n')}\n${indent}</${node.tag}>`;
  }

  // 원본 문자열의 [start,end) 구간을 바꿔서 새 문자열 반환
  function splice(src, start, end, replacement) { return src.slice(0, start) + replacement + src.slice(end); }


  // 여는 태그의 속성을 바꾸거나(없으면 추가) 반환: 원본 서식은 그대로 유지
  function setAttr(src, el, name, value) {
    const open = src.slice(el.start, el.openEnd);
    const re = new RegExp('(\\s' + name.replace(/[-]/g, '\\-') + '\\s*=\\s*)("[^"]*"|\'[^\']*\'|[^\\s>/]+)', 'i');
    let nu;
    if (value == null) nu = open.replace(new RegExp('\\s' + name + '(\\s*=\\s*("[^"]*"|\'[^\']*\'|[^\\s>/]+))?', 'i'), '');
    else if (re.test(open)) nu = open.replace(re, (m, a) => a + '"' + escapeAttr(value) + '"');
    else nu = open.replace(/\s*(\/?)>$/, (m, sl) => ' ' + name + '="' + escapeAttr(value) + '"' + (sl ? '/' : '') + '>');
    return src.slice(0, el.start) + nu + src.slice(el.openEnd);
  }

  // 단순한 문자열 해시 (변경 감지용)
  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  return { parse, walk, els, descendants, textOf, findDeck, findDoc, serialize, splice, setAttr, hash, decode, escapeText, escapeAttr, VOID, RAW };
});
