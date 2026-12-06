/*
 * TRAY Point · 시각화 엔진 (순수 JS, 외부 라이브러리 없음)
 *  - 아이콘 / 코드 문법 강조 / TeX → MathML / 차트(SVG) / 다이어그램(자동 배치 SVG)
 */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  let GID = 0;

  // ───────── DOM 도우미 ─────────
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) { if (attrs[k] != null) el.setAttribute(k, attrs[k]); }
    for (const k of kids) if (k != null) el.append(k.nodeType ? k : document.createTextNode(String(k)));
    return el;
  }
  function s(tag, attrs, ...kids) {
    const el = document.createElementNS(NS, tag);
    if (attrs) for (const k in attrs) { if (attrs[k] != null) el.setAttribute(k, attrs[k]); }
    for (const k of kids) if (k != null) el.append(k.nodeType ? k : document.createTextNode(String(k)));
    return el;
  }
  const num = (v, d) => { const n = parseFloat(v); return isNaN(n) ? d : n; };
  const colorOf = (c, i) => {
    if (c == null || c === '') return `var(--c${(i % 6) + 1})`;
    if (/^[1-6]$/.test(String(c))) return `var(--c${c})`;
    return c;
  };
  function fmt(v) {
    if (!isFinite(v)) return '';
    const r = Math.round(v * 100) / 100;
    const [i, d] = String(r).split('.');
    return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : '');
  }
  // 글자 폭 추정 (한글/전각=1em, 영문 대략 .56em)
  function tw(str, size) {
    let w = 0;
    for (const ch of String(str)) {
      const c = ch.codePointAt(0);
      w += (c >= 0x2e80 ? 1.0 : ch === ' ' ? 0.32 : /[A-Z0-9MW]/.test(ch) ? 0.66 : /[il.,:;|!']/.test(ch) ? 0.3 : 0.56) * size;
    }
    return w;
  }
  function wrap(text, maxW, size) {
    const lines = []; let cur = '', lastSpace = -1;
    for (const ch of String(text)) {
      if (ch === '\n') { lines.push(cur); cur = ''; lastSpace = -1; continue; }
      cur += ch; if (ch === ' ') lastSpace = cur.length - 1;
      if (tw(cur, size) > maxW && cur.length > 1) {
        if (lastSpace > 0) { lines.push(cur.slice(0, lastSpace)); cur = cur.slice(lastSpace + 1); }
        else { lines.push(cur.slice(0, -1)); cur = ch; }
        lastSpace = -1;
      }
    }
    if (cur !== '') lines.push(cur);
    return lines.length ? lines : [''];
  }
  function textLines(x, y, lines, lh, attrs) {
    const t = s('text', Object.assign({ x, y, 'text-anchor': 'middle' }, attrs || {}));
    lines.forEach((ln, i) => t.append(s('tspan', { x, dy: i === 0 ? 0 : lh }, ln)));
    return t;
  }

  // ───────── 아이콘 ─────────
  const ICON_PATHS = {
    check: 'M20 6 9 17l-5-5', x: 'M18 6 6 18M6 6l12 12',
    star: 'm12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.9L12 17.8 5.8 21.1 7 14.2 2 9.3l6.9-1z',
    heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z',
    bolt: 'M13 2 3 14h9l-1 8 10-12h-9z', code: 'm16 18 6-6-6-6M8 6l-6 6 6 6',
    rocket: 'M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1zM12 15l-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22 22 0 0 1-4 2zM9 12H4s.6-3 2-4c1.6-1.1 5 0 5 0M12 15v5s3-.6 4-2c1.1-1.6 0-5 0-5',
    chart: 'M3 3v18h18M7 14l4-4 4 4 5-6',
    user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
    users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
    lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
    globe: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z',
    mail: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6',
    clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
    info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
    warn: 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01',
    play: 'M6 3l14 9-14 9z', pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
    'arrow-right': 'M5 12h14M12 5l7 7-7 7', 'arrow-up': 'M12 19V5M5 12l7-7 7 7',
    lightbulb: 'M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2V17h6v-.3c0-.8.4-1.5 1-2A7 7 0 0 0 12 2z',
    gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
    cloud: 'M18 10h-1.3A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z',
    database: 'M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3zM4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
    cpu: 'M6 6h12v12H6zM9 9h6v6H9zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4',
    search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
    book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5zM20 17v5H6.5a2.5 2.5 0 0 1 0-5',
    flag: 'M4 22V4M4 4h13l-2 4 2 4H4',
    sparkles: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z',
    plus: 'M12 5v14M5 12h14', chevron: 'm6 9 6 6 6-6',
  };
  function icon(name, size, color) {
    const d = ICON_PATHS[name];
    const wrap = h('span', { class: 'tp-icon' });
    if (size) wrap.style.fontSize = size + 'px';
    if (color) wrap.style.color = color;
    if (!d) { wrap.title = '알 수 없는 아이콘: ' + name; wrap.textContent = '?'; return wrap; }
    const svg = s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    svg.append(s('path', { d }));
    wrap.append(svg);
    return wrap;
  }
  function iconSvg(name) {
    const svg = s('svg', { viewBox: '0 0 24 24' });
    svg.append(s('path', { d: ICON_PATHS[name] || '' }));
    return svg;
  }

  // ───────── 코드 문법 강조 ─────────
  const KW = {
    js: 'async await break case catch class const continue default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while yield null true false undefined',
    py: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield None True False self',
    bash: 'if then else elif fi for do done while case esac function in echo cd export sudo npm node git python pip exit return',
    c: 'auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while class public private protected new delete this true false null namespace using template typename include boolean String final import package interface implements extends throws try catch finally',
    json: 'true false null', css: '',
  };
  const ALIAS = { javascript: 'js', ts: 'js', typescript: 'js', jsx: 'js', tsx: 'js', python: 'py', sh: 'bash', shell: 'bash', cpp: 'c', java: 'c', cs: 'c', go: 'c', rust: 'c', html: 'html', xml: 'html', text: 'text', txt: 'text' };
  function highlight(code, lang) {
    lang = (lang || 'text').toLowerCase(); lang = ALIAS[lang] || lang;
    const lines = [[]];
    const emit = (cls, text) => {
      const parts = text.split('\n');
      parts.forEach((p, i) => { if (i > 0) lines.push([]); if (p !== '') lines[lines.length - 1].push({ c: cls, t: p }); });
    };
    if (lang === 'text' || !(lang in KW) && lang !== 'html') { emit('', code); return lines; }
    let re;
    if (lang === 'html') {
      re = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][\w:-]*|\/?>)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([A-Za-z_:@][\w:.@-]*)(?=\s*=)/g;
      let last = 0, m;
      while ((m = re.exec(code))) {
        if (m.index > last) emit('', code.slice(last, m.index));
        emit(m[1] ? 'tk-com' : m[2] ? 'tk-tag' : m[3] ? 'tk-str' : 'tk-attr', m[0]);
        last = re.lastIndex;
      }
      if (last < code.length) emit('', code.slice(last));
      return lines;
    }
    const com = lang === 'py' || lang === 'bash' ? '#[^\\n]*' : lang === 'json' ? '(?!)' : lang === 'css' ? '\\/\\*[\\s\\S]*?\\*\\/' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
    const strs = '"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\[\\s\\S]|[^`\\\\])*`';
    re = new RegExp(`(${com})|(${strs})|(\\b\\d[\\d_]*(?:\\.\\d+)?(?:px|em|rem|%|s|ms)?\\b|#[0-9a-fA-F]{3,8}\\b)|([A-Za-z_$][\\w$-]*)`, 'g');
    const kws = new Set(KW[lang].split(' '));
    let last = 0, m;
    while ((m = re.exec(code))) {
      if (m.index > last) emit('', code.slice(last, m.index));
      const after = code.slice(re.lastIndex).match(/^\s*(.)/);
      const nx = after ? after[1] : '';
      if (m[1]) emit('tk-com', m[0]);
      else if (m[2]) emit((lang === 'json' || lang === 'css') && nx === ':' ? 'tk-attr' : 'tk-str', m[0]);
      else if (m[3]) emit('tk-num', m[0]);
      else {
        const w = m[4];
        if (kws.has(w)) emit('tk-kw', w);
        else if (lang === 'css' && nx === ':') emit('tk-attr', w);
        else if (nx === '(') emit('tk-fn', w);
        else if (/^[A-Z][A-Za-z0-9]*$/.test(w) && w.length > 1 && lang !== 'css') emit('tk-ty', w);
        else emit('', w);
      }
      last = re.lastIndex;
    }
    if (last < code.length) emit('', code.slice(last));
    return lines;
  }
  function dedent(src) {
    let t = src.replace(/^\s*\n/, '').replace(/\s+$/, '');
    const ls = t.split('\n');
    let min = Infinity;
    for (const l of ls) { if (!l.trim()) continue; const m = l.match(/^[ \t]*/)[0].length; if (m < min) min = m; }
    if (!isFinite(min)) min = 0;
    return ls.map(l => l.slice(min)).join('\n');
  }
  function parseLineSet(spec) {
    const set = new Set();
    if (!spec) return set;
    String(spec).split(',').forEach(p => {
      const m = p.trim().match(/^(\d+)(?:-(\d+))?$/);
      if (m) { const a = +m[1], b = m[2] ? +m[2] : a; for (let i = a; i <= b; i++) set.add(i); }
    });
    return set;
  }

  // ───────── TeX 일부 → MathML ─────────
  const GREEK = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω' };
  const MOPS = { times: '×', cdot: '·', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', equiv: '≡', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', infty: '∞', partial: '∂', nabla: '∇', in: '∈', subset: '⊂', cup: '∪', cap: '∩', ldots: '…', cdots: '⋯', div: '÷', sim: '∼', propto: '∝', forall: '∀', exists: '∃', therefore: '∴', hbar: 'ℏ' };
  const BIGOP = { sum: '∑', prod: '∏', int: '∫', oint: '∮', lim: 'lim', max: 'max', min: 'min' };
  const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  function tex2mathml(src) {
    let i = 0;
    const peek = () => src[i];
    function skipWs() { while (i < src.length && /\s/.test(src[i])) i++; }
    function parseSeq(stopAt) {
      const out = [];
      while (i < src.length) {
        skipWs();
        if (i >= src.length) break;
        if (stopAt && src[i] === stopAt) break;
        out.push(parseScripts());
      }
      return out.join('');
    }
    function parseGroup() { // { ... } 또는 단일 원자
      skipWs();
      if (src[i] === '{') { i++; const inner = parseSeq('}'); if (src[i] === '}') i++; return `<mrow>${inner}</mrow>`; }
      return parseAtom();
    }
    function parseScripts() {
      let base = parseAtom();
      const isBig = base.__big; const b = base.s || base;
      let sub = null, sup = null;
      for (;;) {
        skipWs();
        if (src[i] === '^') { i++; sup = parseGroup(); }
        else if (src[i] === '_') { i++; sub = parseGroup(); }
        else break;
      }
      if (sub && sup) return isBig ? `<munderover>${b}${sub}${sup}</munderover>` : `<msubsup>${b}${sub}${sup}</msubsup>`;
      if (sub) return isBig ? `<munder>${b}${sub}</munder>` : `<msub>${b}${sub}</msub>`;
      if (sup) return `<msup>${b}${sup}</msup>`;
      return b;
    }
    function parseAtom() {
      skipWs();
      const c = src[i];
      if (c === undefined) return '<mrow/>';
      if (c === '{') { i++; const inner = parseSeq('}'); if (src[i] === '}') i++; return `<mrow>${inner}</mrow>`; }
      if (c === '\\') {
        i++;
        let name = '';
        if (/[A-Za-z]/.test(src[i] || '')) { while (/[A-Za-z]/.test(src[i] || '')) name += src[i++]; }
        else { name = src[i++] || ''; }
        if (name === 'frac' || name === 'dfrac') { const a = parseGroup(), b2 = parseGroup(); return `<mfrac>${a}${b2}</mfrac>`; }
        if (name === 'sqrt') {
          skipWs();
          if (src[i] === '[') { i++; let idx = ''; while (i < src.length && src[i] !== ']') idx += src[i++]; i++; const body = parseGroup(); return `<mroot>${body}<mrow><mn>${esc(idx)}</mn></mrow></mroot>`; }
          return `<msqrt>${parseGroup()}</msqrt>`;
        }
        if (name === 'text' || name === 'mathrm') { skipWs(); if (src[i] === '{') { i++; let t = ''; while (i < src.length && src[i] !== '}') t += src[i++]; i++; return `<mtext>${esc(t)}</mtext>`; } }
        if (name === 'left' || name === 'right') return '';
        if (name === ',' || name === ' ' || name === ';' || name === ':') return '<mspace width="0.3em"/>';
        if (name === 'quad') return '<mspace width="1em"/>';
        if (name === 'hat' || name === 'bar' || name === 'vec' || name === 'dot') { const b2 = parseGroup(); const ch = { hat: '^', bar: '¯', vec: '→', dot: '˙' }[name]; return `<mover>${b2}<mo>${ch}</mo></mover>`; }
        if (GREEK[name]) return `<mi>${GREEK[name]}</mi>`;
        if (BIGOP[name]) return { __big: true, s: `<mo largeop="true" movablelimits="true">${BIGOP[name]}</mo>`, toString() { return this.s; } };
        if (MOPS[name]) return `<mo>${MOPS[name]}</mo>`;
        if (/^[{}_^%$&#]$/.test(name)) return `<mo>${name}</mo>`;
        return `<mi>${esc(name)}</mi>`;
      }
      if (/[0-9.]/.test(c)) { let n = ''; while (/[0-9.]/.test(src[i] || '')) n += src[i++]; return `<mn>${n}</mn>`; }
      if (/[A-Za-z]/.test(c)) { i++; return `<mi>${c}</mi>`; }
      if (/[가-힣]/.test(c)) { let t = ''; while (/[가-힣]/.test(src[i] || '')) t += src[i++]; return `<mtext>${t}</mtext>`; }
      i++;
      return `<mo>${esc(c)}</mo>`;
    }
    // __big 객체를 문자열처럼 합치기 위해 parseSeq/parseScripts에서 처리
    const oldParseAtom = parseAtom;
    const body = parseSeq(null);
    return `<math display="block"><mrow>${body}</mrow></math>`;
  }
  function mathElement(tex) {
    const wrap = h('div', { class: 'tp-math' });
    try { wrap.innerHTML = tex2mathml(tex); } catch (e) { wrap.textContent = tex; }
    return wrap;
  }

  // ───────── 차트 ─────────
  function niceScale(maxV, minV) {
    if (!(maxV > 0)) maxV = 1;
    const rough = maxV / 5;
    const pow = Math.pow(10, Math.floor(Math.log10(rough)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * pow).find(x => x >= rough) || pow * 10;
    const top = Math.ceil(maxV / step) * step;
    const ticks = []; for (let v = 0; v <= top + step * 0.001; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
    return { top, step, ticks };
  }
  function chartData(node, P) {
    const a = node.attrs;
    const embedded = (typeof self !== 'undefined' && self.TraySheetEmbed && a.src && a.data) ? self.TraySheetEmbed.chartSeries(a.src, a.data) : null;
    if (embedded && embedded.series.length) {
      const labels = embedded.labels;
      const series = embedded.series.map((sr, i) => ({ name: sr.name || ('계열' + (i + 1)), values: sr.values, color: a['color' + (i + 1)] }));
      return { labels, series, n: Math.max(labels.length, ...series.map(sr => sr.values.length)) };
    }
    const kids = P.els(node);
    let labels = a.labels ? a.labels.split(',').map(x => x.trim()) : null;
    let series = [];
    kids.filter(k => k.tag === 'series').forEach((k, i) => series.push({ name: k.attrs.name || '계열' + (i + 1), values: (k.attrs.values || '').split(',').map(x => parseFloat(x)), color: k.attrs.color }));
    const ds = kids.filter(k => k.tag === 'd');
    if (ds.length) {
      labels = ds.map(d => d.attrs.label || '');
      series = [{ name: a.name || '', values: ds.map(d => parseFloat(d.attrs.v)), colors: ds.map(d => d.attrs.color) }];
    } else if (!series.length && a.values) {
      series = [{ name: a.name || '', values: a.values.split(',').map(x => parseFloat(x)) }];
    }
    series.forEach(sr => { sr.values = sr.values.map(v => (isNaN(v) ? 0 : v)); });
    const n = Math.max(0, ...series.map(sr => sr.values.length));
    if (!labels) labels = Array.from({ length: n }, (_, i) => String(i + 1));
    return { labels, series, n };
  }
  function smoothPath(pts) {
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
    return d;
  }
  function gradDef(id, color, top, bottom) {
    const g = s('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
    g.append(s('stop', { offset: '0', 'stop-color': color, 'stop-opacity': top }), s('stop', { offset: '1', 'stop-color': color, 'stop-opacity': bottom }));
    return g;
  }
  function drawXY(svg, W, H, type, data, a) {
    W = Math.max(300, Math.round(W)); H = Math.max(200, Math.round(H));
    svg.textContent = '';
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const unit = a.unit || '';
    const allV = data.series.flatMap(sr => sr.values);
    const sc = niceScale(Math.max(...allV, 0));
    const tickW = Math.max(...sc.ticks.map(t => tw(fmt(t), 22))) + 14;
    const L = Math.max(54, tickW + 10), R = 24, T = 22, B = 56;
    const pw = W - L - R, ph = H - T - B;
    const y = v => T + ph - (v / sc.top) * ph;
    const defs = s('defs'); svg.append(defs);
    const gid = 'g' + (++GID);
    sc.ticks.forEach(t => {
      svg.append(s('line', { class: 'grid', x1: L, x2: W - R, y1: y(t), y2: y(t) }));
      svg.append(s('text', { x: L - 14, y: y(t) + 7, 'text-anchor': 'end' }, fmt(t)));
    });
    svg.append(s('line', { class: 'axis', x1: L, x2: W - R, y1: y(0), y2: y(0) }));
    const n = data.n, gw = pw / n;
    // x 라벨 (겹치면 간격을 띄워 표시)
    const maxLabW = Math.max(...data.labels.map(l => tw(l, 22)));
    const every = Math.max(1, Math.ceil((maxLabW + 14) / gw));
    data.labels.forEach((lb, i) => { if (i % every === 0) svg.append(s('text', { x: L + gw * (i + 0.5), y: H - B + 36, 'text-anchor': 'middle' }, lb)); });
    const ns = data.series.length;
    if (type === 'bar') {
      const bw = Math.min(110, (gw * 0.72) / ns);
      data.series.forEach((sr, si) => {
        const col = colorOf(sr.color, si); const id = `${gid}b${si}`;
        defs.append(gradDef(id, col, 1, 0.62));
        sr.values.forEach((v, i) => {
          const x0 = L + gw * i + (gw - bw * ns) / 2 + bw * si;
          const top = y(v);
          const r = s('rect', { class: 'bar-r', x: x0 + 2, y: top, width: Math.max(2, bw - 4), height: Math.max(0, y(0) - top), rx: Math.min(10, bw / 3), fill: `url(#${id})`, style: `--i:${i}` });
          svg.append(r);
          if (ns === 1 && n <= 16) svg.append(s('text', { class: 'val', x: x0 + bw / 2, y: top - 12, 'text-anchor': 'middle' }, fmt(v) + (unit ? '' : '')));
        });
      });
    } else {
      data.series.forEach((sr, si) => {
        const col = colorOf(sr.color, si);
        const pts = sr.values.map((v, i) => [L + gw * (i + 0.5), Math.max(T, Math.min(y(0), y(v)))]);
        if (!pts.length) return;
        if (type === 'area') {
          const id = `${gid}a${si}`; defs.append(gradDef(id, col, 0.4, 0.02));
          const d = smoothPath(pts) + ` L${pts[pts.length - 1][0]},${y(0)} L${pts[0][0]},${y(0)} Z`;
          svg.append(s('path', { class: 'area-f', d, fill: `url(#${id})` }));
        }
        svg.append(s('path', { class: 'ln-path', d: smoothPath(pts), pathLength: 1, stroke: col }));
        pts.forEach((p, i) => {
          svg.append(s('circle', { class: 'dot', cx: p[0], cy: p[1], r: 8, fill: 'var(--bg)', stroke: col, 'stroke-width': 4, style: `--i:${i}` }));
          if (ns === 1 && n <= 12) svg.append(s('text', { class: 'val', x: p[0], y: p[1] - 22, 'text-anchor': 'middle' }, fmt(sr.values[i])));
        });
      });
    }
    if (unit) svg.append(s('text', { x: L, y: 14, 'text-anchor': 'start', style: 'font-size:20px' }, unit));
  }
  function buildPie(data, a, donut) {
    const vals = data.series[0] ? data.series[0].values : [];
    const total = vals.reduce((x, y) => x + Math.max(0, y), 0) || 1;
    const R = 190, r0 = donut ? R * 0.6 : 0, rr = (R + r0) / 2, sw = R - r0;
    const svg = s('svg', { viewBox: '0 0 400 400' });
    let acc = 0;
    vals.forEach((v, i) => {
      const pct = Math.max(0, v) / total * 100;
      const col = colorOf(data.series[0].colors && data.series[0].colors[i], i);
      const gap = donut && vals.length > 1 ? 0.7 : 0;
      svg.append(s('circle', { class: 'seg', cx: 200, cy: 200, r: rr, pathLength: 100, stroke: col, 'stroke-width': sw, 'stroke-dashoffset': -acc, transform: 'rotate(-90 200 200)', style: `--da:${Math.max(0, pct - gap)} ${100 - Math.max(0, pct - gap)};--i:${i}` }));
      acc += pct;
    });
    if (donut) {
      const ct = a.center != null ? a.center : fmt(total);
      svg.append(s('text', { x: 200, y: 212, 'text-anchor': 'middle', style: 'font-size:46px;font-weight:800;fill:var(--fg)' }, ct));
    }
    const legend = h('div', { class: 'pie-legend' });
    vals.forEach((v, i) => {
      const col = colorOf(data.series[0].colors && data.series[0].colors[i], i);
      const sw2 = h('i'); sw2.style.background = col;
      legend.append(h('div', null, sw2, data.labels[i] || '', h('b', null, Math.round(Math.max(0, v) / total * 1000) / 10 + '%' + (a.unit ? ` · ${fmt(v)}${a.unit}` : ''))));
    });
    return h('div', { class: 'pie-wrap' }, svg, legend);
  }
  function chart(node, ctx, P) {
    const a = node.attrs;
    const type = a.type || 'bar';
    const data = chartData(node, P);
    const wrap = h('div', { class: 'tp-chart' });
    const head = h('div', { class: 'chart-head' });
    if (a.title) head.append(h('div', { class: 'chart-title' }, a.title));
    const pie = type === 'pie' || type === 'donut';
    const showLegend = a.legend != null ? a.legend !== 'false' : data.series.length > 1;
    if (showLegend && !pie) {
      const lg = h('div', { class: 'legend' });
      data.series.forEach((sr, i) => { const sw = h('i'); sw.style.background = colorOf(sr.color, i); lg.append(h('span', null, sw, sr.name)); });
      head.append(lg);
    }
    if (head.childNodes.length) wrap.append(head);
    if (!data.series.length || !data.n) { wrap.append(h('div', { class: 'small' }, '(차트 데이터가 없습니다)')); return wrap; }
    if (pie) wrap.append(buildPie(data, a, type === 'donut'));
    else {
      const svg = s('svg', { preserveAspectRatio: 'xMidYMid meet' });
      svg.dataset.dyn = '1';
      svg.__dyn = (W, H) => drawXY(svg, W, H, type, data, a);
      drawXY(svg, 1000, 440, type, data, a);
      wrap.append(svg);
    }
    return wrap;
  }

  // ───────── 다이어그램 ─────────
  function parseFlowString(str) {
    const nodes = [], ids = new Map(), edges = [];
    const get = label => { label = label.trim(); if (!ids.has(label)) { ids.set(label, label); nodes.push({ id: label, label }); } return label; };
    str.split(/[;\n]/).forEach(chain => {
      const parts = chain.split(/->|→/).map(x => x.trim()).filter(Boolean);
      for (let i = 0; i < parts.length; i++) { get(parts[i]); if (i > 0) edges.push({ from: parts[i - 1], to: parts[i] }); }
    });
    return { nodes, edges };
  }
  function layoutFlow(nodes, edges, dir) {
    const N = nodes.length;
    const idx = new Map(nodes.map((n, i) => [n.id, i]));
    const out = nodes.map(() => []), hasIn = new Array(N).fill(false);
    const es = edges.map(e => Object.assign({}, e, { a: idx.get(e.from), b: idx.get(e.to) })).filter(e => e.a != null && e.b != null);
    es.forEach(e => { out[e.a].push(e.b); hasIn[e.b] = true; });
    const state = new Array(N).fill(0), back = new Set();
    function dfs(u) { state[u] = 1; for (const v of out[u]) { if (state[v] === 1) back.add(u + '>' + v); else if (state[v] === 0) dfs(v); } state[u] = 2; }
    for (let i = 0; i < N; i++) if (!hasIn[i] && state[i] === 0) dfs(i);
    for (let i = 0; i < N; i++) if (state[i] === 0) dfs(i);
    const dag = es.filter(e => !back.has(e.a + '>' + e.b));
    const rank = new Array(N).fill(0), indeg = new Array(N).fill(0);
    dag.forEach(e => indeg[e.b]++);
    const q = []; for (let i = 0; i < N; i++) if (!indeg[i]) q.push(i);
    while (q.length) { const u = q.shift(); dag.filter(e => e.a === u).forEach(e => { rank[e.b] = Math.max(rank[e.b], rank[u] + 1); if (--indeg[e.b] === 0) q.push(e.b); }); }
    const R = Math.max(0, ...rank);
    const layers = Array.from({ length: R + 1 }, () => []);
    for (let i = 0; i < N; i++) layers[rank[i]].push(i);
    const pos = new Array(N).fill(0);
    layers.forEach(l => l.forEach((v, k) => { pos[v] = k; }));
    for (let it = 0; it < 4; it++) {
      for (let r = 1; r <= R; r++) {
        const bc = v => { const ps = dag.filter(e => e.b === v).map(e => pos[e.a]); return ps.length ? ps.reduce((x, y) => x + y, 0) / ps.length : pos[v]; };
        layers[r].sort((p, q2) => bc(p) - bc(q2)); layers[r].forEach((v, k) => { pos[v] = k; });
      }
      for (let r = R - 1; r >= 0; r--) {
        const bc = v => { const ps = dag.filter(e => e.a === v).map(e => pos[e.b]); return ps.length ? ps.reduce((x, y) => x + y, 0) / ps.length : pos[v]; };
        layers[r].sort((p, q2) => bc(p) - bc(q2)); layers[r].forEach((v, k) => { pos[v] = k; });
      }
    }
    // 크기
    const FS = 26;
    nodes.forEach((n, i) => {
      const lines = wrap(n.label, 250, FS);
      const lw = Math.max(...lines.map(l => tw(l, FS)));
      let w = Math.max(150, Math.min(330, lw + 60)), hh = Math.max(76, lines.length * 34 + 38);
      if (n.shape === 'diamond') { w = w * 1.35; hh = hh * 1.35; }
      if (n.shape === 'circle') { w = hh = Math.max(w, hh) * 1.05; }
      Object.assign(n, { lines, w, h: hh, rank: rank[i] });
    });
    const LR = dir !== 'TB';
    const GX = 130, GY = 56;
    const layerSize = layers.map(l => LR ? Math.max(...l.map(v => nodes[v].w), 0) : Math.max(...l.map(v => nodes[v].h), 0));
    const layerSpan = layers.map(l => l.reduce((s2, v) => s2 + (LR ? nodes[v].h : nodes[v].w), 0) + GY * Math.max(0, l.length - 1));
    const maxSpan = Math.max(...layerSpan, 0);
    let off = 0;
    layers.forEach((l, r) => {
      let cur = (maxSpan - layerSpan[r]) / 2;
      l.forEach(v => {
        const n = nodes[v];
        if (LR) { n.x = off + (layerSize[r] - n.w) / 2; n.y = cur; cur += n.h + GY; }
        else { n.y = off + (layerSize[r] - n.h) / 2; n.x = cur; cur += n.w + GY; }
        n.cx = n.x + n.w / 2; n.cy = n.y + n.h / 2;
      });
      off += layerSize[r] + GX;
    });
    return { es, back, W: LR ? off - GX : maxSpan, H: LR ? maxSpan : off - GX, LR };
  }
  function flowDiagram(node, ctx, P) {
    const a = node.attrs;
    let nodes = [], edges = [];
    if (a.flow) ({ nodes, edges } = parseFlowString(a.flow));
    P.els(node, 'node').forEach((n, i) => {
      const label = n.attrs.label || P.textOf(n).trim();
      const id = n.attrs.id || label || 'n' + i;
      nodes.push({ id, label: label || id, shape: n.attrs.shape, color: n.attrs.color });
    });
    P.els(node, 'edge').forEach(e => edges.push({ from: e.attrs.from, to: e.attrs.to, label: e.attrs.label, dashed: e.attrs.dashed != null && e.attrs.dashed !== 'false' }));
    const wrapEl = h('div', { class: 'tp-diagram' });
    if (!nodes.length) { wrapEl.append(h('div', { class: 'small' }, '(노드가 없습니다)')); return wrapEl; }
    const lay = layoutFlow(nodes, edges, a.dir);
    const pad = 40, uid = ++GID;
    const W = lay.W + pad * 2, H = lay.H + pad * 2;
    const svg = s('svg', { viewBox: `${-pad} ${-pad} ${W} ${H}`, preserveAspectRatio: 'xMidYMid meet' });
    const defs = s('defs');
    defs.append(s('marker', { id: 'ah' + uid, viewBox: '0 0 10 10', refX: 8.5, refY: 5, markerWidth: 6.5, markerHeight: 6.5, orient: 'auto' }, s('path', { d: 'M0 0L10 5L0 10z', fill: 'var(--muted)' })));
    svg.append(defs);
    const gE = s('g'), gN = s('g');
    svg.append(gE, gN);
    const byId = new Map(nodes.map(n => [n.id, n]));
    lay.es.forEach((e, k) => {
      const A = nodes[e.a], B = nodes[e.b];
      const isBack = lay.back.has(e.a + '>' + e.b);
      let d, mx, my;
      if (lay.LR) {
        if (!isBack) { const sx = A.x + A.w, sy = A.cy, tx = B.x - 4, ty = B.cy, dx = Math.max(40, (tx - sx) / 2); d = `M${sx},${sy} C${sx + dx},${sy} ${tx - dx},${ty} ${tx},${ty}`; mx = (sx + tx) / 2; my = (sy + ty) / 2; }
        else { const sx = A.cx, sy = A.y + A.h, tx = B.cx, ty = B.y + B.h + 4; d = `M${sx},${sy} C${sx},${sy + 100} ${tx},${ty + 100} ${tx},${ty}`; mx = (sx + tx) / 2; my = Math.max(sy, ty) + 75; }
      } else {
        if (!isBack) { const sx = A.cx, sy = A.y + A.h, tx = B.cx, ty = B.y - 4, dy = Math.max(40, (ty - sy) / 2); d = `M${sx},${sy} C${sx},${sy + dy} ${tx},${ty - dy} ${tx},${ty}`; mx = (sx + tx) / 2; my = (sy + ty) / 2; }
        else { const sx = A.x + A.w, sy = A.cy, tx = B.x + B.w + 4, ty = B.cy; d = `M${sx},${sy} C${sx + 100},${sy} ${tx + 100},${ty} ${tx},${ty}`; mx = Math.max(sx, tx) + 75; my = (sy + ty) / 2; }
      }
      const pth = s('path', { class: 'ed' + (e.dashed ? ' dashed' : ''), d, 'marker-end': `url(#ah${uid})`, style: `--i:${k}` });
      if (!e.dashed) pth.setAttribute('pathLength', 1);
      gE.append(pth);
      if (e.label) {
        const lw = tw(e.label, 20) + 20;
        const g = s('g', { class: 'nd', style: `--i:${k + 1}` });
        g.append(s('rect', { class: 'elab-bg', x: mx - lw / 2, y: my - 18, width: lw, height: 32, rx: 16 }), s('text', { class: 'elab', x: mx, y: my + 5, 'text-anchor': 'middle' }, e.label));
        gE.append(g);
      }
    });
    nodes.forEach((n, i) => {
      const col = colorOf(n.color, n.rank);
      const g = s('g', { class: 'nd', style: `--i:${n.rank}` });
      const st = `fill:color-mix(in srgb, ${col} 13%, var(--bg));stroke:${col};stroke-width:3`;
      let shape;
      switch (n.shape) {
        case 'diamond': shape = s('polygon', { points: `${n.cx},${n.y} ${n.x + n.w},${n.cy} ${n.cx},${n.y + n.h} ${n.x},${n.cy}`, style: st, 'stroke-linejoin': 'round' }); break;
        case 'circle': shape = s('ellipse', { cx: n.cx, cy: n.cy, rx: n.w / 2, ry: n.h / 2, style: st }); break;
        case 'pill': shape = s('rect', { x: n.x, y: n.y, width: n.w, height: n.h, rx: n.h / 2, style: st }); break;
        case 'round': shape = s('rect', { x: n.x, y: n.y, width: n.w, height: n.h, rx: 30, style: st }); break;
        default: shape = s('rect', { x: n.x, y: n.y, width: n.w, height: n.h, rx: 16, style: st });
      }
      g.append(shape);
      const lh = 34, y0 = n.cy - ((n.lines.length - 1) * lh) / 2 + 9;
      g.append(textLines(n.cx, y0, n.lines, lh));
      gN.append(g);
    });
    wrapEl.append(svg);
    if (a.h == null) wrapEl.style.height = Math.min(700, Math.max(380, H * 0.9)) + 'px';
    return wrapEl;
  }
  function timelineDiagram(node, ctx, P) {
    const evs = P.els(node, 'event');
    const wrapEl = h('div', { class: 'tp-diagram' });
    if (!evs.length) return wrapEl;
    const W = 1640, H = 600, cy = H / 2, n = evs.length, padX = 60, step = (W - padX * 2) / n;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'xMidYMid meet' });
    svg.append(s('line', { x1: 20, x2: W - 20, y1: cy, y2: cy, stroke: 'var(--border)', 'stroke-width': 6, 'stroke-linecap': 'round' }));
    evs.forEach((ev, i) => {
      const x = padX + step * (i + 0.5), up = i % 2 === 0;
      const col = colorOf(null, i);
      const cw = Math.min(400, step * 1.8 - 24);
      const title = wrap(ev.attrs.title || '', cw, 38), descT = wrap(P.textOf(ev).trim(), cw, 26);
      const g = s('g', { class: 'nd dt', style: `--i:${i}` });
      g.append(s('line', { x1: x, x2: x, y1: cy + (up ? -16 : 16), y2: cy + (up ? -72 : 72), stroke: col, 'stroke-width': 3, 'stroke-dasharray': '2 7', 'stroke-linecap': 'round' }));
      g.append(s('circle', { cx: x, cy, r: 17, fill: 'var(--bg)', stroke: col, 'stroke-width': 7 }));
      const blockH = 34 + title.length * 46 + (descT.length && descT[0] ? descT.length * 34 + 10 : 0);
      let y0 = up ? cy - 92 - blockH : cy + 94;
      if (ev.attrs.date) { g.append(s('text', { class: 'date', x, y: y0 + 26, 'text-anchor': 'middle' }, ev.attrs.date)); }
      y0 += 36;
      g.append(textLines(x, y0 + 32, title, 46, { style: 'font-size:38px;font-weight:800' }));
      if (descT.length && descT[0]) g.append(textLines(x, y0 + 32 + title.length * 46 + 8, descT, 34, { class: 'desc' }));
      svg.append(g);
    });
    wrapEl.append(svg);
    return wrapEl;
  }
  function orgDiagram(node, ctx, P) {
    const roots = P.els(node, 'person');
    const wrapEl = h('div', { class: 'tp-diagram' });
    if (!roots.length) return wrapEl;
    const NW = 320, NH = 118, GX = 40, GY = 90;
    let leaf = 0, maxDepth = 0;
    function lay(n, d) {
      maxDepth = Math.max(maxDepth, d);
      const kids = P.els(n, 'person').map(k => lay(k, d + 1));
      const o = { n, d, kids, y: d * (NH + GY) };
      if (!kids.length) o.x = (leaf++) * (NW + GX);
      else o.x = (kids[0].x + kids[kids.length - 1].x) / 2;
      return o;
    }
    const trees = roots.map(r => lay(r, 0));
    const W = Math.max(leaf, 1) * (NW + GX) - GX, H = (maxDepth + 1) * (NH + GY) - GY, pad = 30;
    const svg = s('svg', { viewBox: `${-pad} ${-pad} ${W + pad * 2} ${H + pad * 2}`, preserveAspectRatio: 'xMidYMid meet' });
    const gE = s('g'), gN = s('g'); svg.append(gE, gN);
    let k = 0;
    function draw(o) {
      const my = ++k;
      o.kids.forEach(c => {
        const px = o.x + NW / 2, py = o.y + NH, cx = c.x + NW / 2, cy2 = c.y, mid = (py + cy2) / 2;
        gE.append(s('path', { class: 'ed', d: `M${px},${py} V${mid} H${cx} V${cy2}`, pathLength: 1, style: `--i:${o.d + 1}`, 'stroke-linejoin': 'round' }));
      });
      const col = colorOf(null, o.d);
      const g = s('g', { class: 'nd', style: `--i:${o.d}` });
      const root = o.d === 0;
      g.append(s('rect', { x: o.x, y: o.y, width: NW, height: NH, rx: 22, style: root ? `fill:${col};stroke:none` : `fill:color-mix(in srgb, ${col} 12%, var(--bg));stroke:${col};stroke-width:3` }));
      const nm = o.n.attrs.name || '', role = o.n.attrs.role || '';
      const t1 = s('text', { x: o.x + NW / 2, y: o.y + (role ? 52 : 70), 'text-anchor': 'middle', style: 'font-size:34px;font-weight:800' + (root ? ';fill:#fff' : '') }, nm);
      g.append(t1);
      if (role) g.append(s('text', { x: o.x + NW / 2, y: o.y + 92, 'text-anchor': 'middle', style: 'font-size:25px;font-weight:500;' + (root ? 'fill:rgba(255,255,255,.85)' : 'fill:var(--muted)') }, role));
      gN.append(g);
      o.kids.forEach(draw);
    }
    trees.forEach(draw);
    wrapEl.append(svg);
    if (node.attrs.h == null) wrapEl.style.height = Math.min(720, Math.max(380, (H + pad * 2) * 0.95)) + 'px';
    return wrapEl;
  }
  function diagram(node, ctx, P) {
    const t = node.attrs.type || 'flow';
    if (t === 'timeline') return timelineDiagram(node, ctx, P);
    if (t === 'org') return orgDiagram(node, ctx, P);
    return flowDiagram(node, ctx, P);
  }

  root.TrayViz = { h, s, num, fmt, tw, wrap, icon, iconSvg, ICON_PATHS, highlight, dedent, parseLineSet, tex2mathml, mathElement, chart, diagram, colorOf };
})(typeof self !== 'undefined' ? self : this);
