/*
 * TRAY Office · 코글 렌더러 (브라우저 + Node 겸용, DOM 필요)
 *   소스 → 모델(buildDocModel) → 블록 DOM(renderBlocks)
 *   쪽 나누기는 doc-paginate.js 가 이 블록들을 실제 높이로 측정해서 합니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'), require('./doc-schema.js'), require('./doc-toc.js'), require('./doc-include.js'), require('./viz.js'));
  else root.TrayDocRender = factory(root.TrayParser, root.TrayDocSchema, root.TrayDocToc, root.TrayDocInclude, root.TrayViz);
})(typeof self !== 'undefined' ? self : this, function (P, S, T, I, V) {
  'use strict';

  const h = V.h;
  const MM = 96 / 25.4;
  const mm2px = mm => Number(mm) * MM;
  const px2mm = px => Number(px) / MM;
  const isTrue = v => v != null && v !== 'false';
  const clean = s => String(s || '').replace(/[ \t]*\n[ \t]*/g, ' ').replace(/\s+/g, ' ').trim();
  const L = (settings, ko, en) => (settings && settings.lang === 'en' ? en : ko);
  let UID = 0;

  // ───────── 모델 ─────────
  function buildDocModel(source, opts) {
    opts = opts || {};
    const ex = I.expand(source, { readFile: opts.readFile, vars: opts.vars, origin: opts.origin });
    const doc = ex.doc;
    const settings = S.docSettings(doc);
    const themes = {};
    P.els(doc, 'theme').forEach(t => { if (t.attrs.name) themes[t.attrs.name] = t.attrs; });
    const analysis = T.analyze(doc, settings);
    const parsedForSchema = P.parse(String(source || ''));
    parsedForSchema.diagnostics.length = 0;                     // 구문 오류는 ex.diagnostics 에 이미 있음
    const schema = S.validate(parsedForSchema, { checkFile: opts.checkFile, vars: opts.vars });
    const seen = new Set(schema.map(d => d.line + '|' + d.message));
    const diagnostics = schema.concat(ex.diagnostics.filter(d => !seen.has(d.line + '|' + d.message)));
    const hf = {
      header: P.els(doc, 'header')[0] || (settings.header ? { type: 'el', tag: 'header', attrs: {}, children: [{ type: 'text', text: settings.header }] } : null),
      footer: P.els(doc, 'footer')[0] || (settings.footer ? { type: 'el', tag: 'footer', attrs: {}, children: [{ type: 'text', text: settings.footer }] } : null),
    };
    return {
      source: String(source || ''), parsed: ex.parsed, doc, settings, themes, analysis, diagnostics, hf,
      vars: ex.vars, stats: ex.stats, hasDoc: !!(ex.parsed && P.findDoc(ex.parsed)),
    };
  }

  // inline 요소인지 (블록 안에서 인라인으로 그려야 하는 태그)
  const INLINE = new Set(['b', 'i', 'u', 's', 'mark', 'sup', 'sub', 'a', 'br', 'span', 'small', 'fn', 'cite', 'xref', 'v', 'ins', 'del', 'field', 'badge', 'strong', 'em', 'code', 'math', 'img']);

  function themeVars(model, name) {
    const t = model.themes && model.themes[name];
    const base = (t && t.base) || (S.THEMES.includes(name) ? name : 'tray-white');
    const vars = {};
    if (t) {
      if (t.accent) vars['--accent'] = t.accent;
      if (t.accent2) vars['--accent2'] = t.accent2;
      if (t.bg) vars['--bg'] = t.bg;
      if (t.fg) vars['--fg'] = t.fg;
      if (t.font) vars['--font'] = t.font;
      if (t['font-heading']) vars['--font-heading'] = t['font-heading'];
      for (let i = 1; i <= 6; i++) if (t['c' + i]) vars['--c' + i] = t['c' + i];
    }
    return { base, vars };
  }
  function applyTheme(el, model, name) {
    const ti = themeVars(model, name || model.settings.theme);
    el.dataset.theme = ti.base;
    for (const k in ti.vars) el.style.setProperty(k, ti.vars[k]);
    if (model.settings.font === 'serif') el.classList.add('kg-serif');
    return el;
  }

  // ───────── 인라인 ─────────
  function textNode(s) { return document.createTextNode(String(s == null ? '' : s)); }

  function renderInlineInto(parent, node, ctx) {
    if (node == null) return;
    if (node.type === 'text') { parent.append(textNode(String(node.text).replace(/[ \t\r\n]+/g, ' '))); return; }
    if (node.type === 'comment') return;
    const tag = node.tag, a = node.attrs || {};
    switch (tag) {
      case 'b': case 'i': case 'u': case 's': case 'mark': case 'sup': case 'sub': case 'small': case 'ins': case 'del': {
        const el = document.createElement(tag);
        el.className = 'kg-' + tag;
        if (tag === 'ins' || tag === 'del') { if (a.by) el.dataset.by = a.by; if (a.date) el.dataset.date = a.date; if (a.by || a.date) el.title = `${tag === 'ins' ? '추가' : '삭제'}${a.by ? ': ' + a.by : ''}${a.date ? ' (' + a.date + ')' : ''}`; }
        node.children.forEach(c => renderInlineInto(el, c, ctx));
        parent.append(el); return;
      }
      case 'a': {
        const el = document.createElement('a');
        el.href = a.href || '#';
        if (/^https?:/.test(a.href || '')) { el.target = '_blank'; el.rel = 'noreferrer noopener'; }
        node.children.forEach(c => renderInlineInto(el, c, ctx));
        parent.append(el); return;
      }
      case 'br': parent.append(document.createElement('br')); return;
      case 'span': {
        const el = document.createElement('span');
        if (a.color) el.style.color = a.color;
        if (a.size) el.style.fontSize = Number(a.size) + 'pt';
        if (a.weight) el.style.fontWeight = a.weight;
        if (a.bg) el.style.background = a.bg;
        if (a.class) el.className = a.class;
        if (isTrue(a.small)) el.className += ' kg-small';
        node.children.forEach(c => renderInlineInto(el, c, ctx));
        parent.append(el); return;
      }
      case 'fn': {
        const n = node._fn || (ctx.nextFn = (ctx.nextFn || 0) + 1);
        const sup = document.createElement('sup');
        sup.className = 'kg-fnref'; sup.dataset.gen = '1'; sup.dataset.fn = n;
        sup.textContent = n + ')';
        parent.append(sup);
        if (ctx.footnotes) ctx.footnotes.push({ n, node, text: clean(P.textOf(node)) });
        return;
      }
      case 'cite': {
        const info = ctx.analysis.byId.get(a.ref);
        const el = document.createElement('span');
        el.className = 'kg-cite'; el.dataset.gen = '1'; el.dataset.ref = a.ref;
        el.textContent = info && info.entry ? `[${info.entry.num}]` : '[?]';
        if (!info) el.title = `참고문헌 id "${a.ref}" 를 찾지 못했습니다`;
        parent.append(el); return;
      }
      case 'xref': {
        const info = ctx.analysis.byId.get(a.to);
        const el = document.createElement('span');
        el.className = 'kg-xref' + (info ? '' : ' missing');
        el.dataset.gen = '1'; el.dataset.to = a.to;
        if (isTrue(a.page)) el.dataset.page = '1';
        el.textContent = info ? (info.num || info.label || info.title || a.to) : `(찾을 수 없음: ${a.to})`;
        parent.append(el); return;
      }
      case 'v': {
        // 전개 단계에서 이미 처리되지만 남아 있으면 빈 값
        parent.append(textNode(a.default || '')); return;
      }
      case 'field': {
        parent.append(renderField(node, ctx)); return;
      }
      case 'badge': {
        const el = document.createElement('span'); el.className = 'kg-badge';
        node.children.forEach(c => renderInlineInto(el, c, ctx));
        parent.append(el); return;
      }
      case 'code': {
        const el = document.createElement('code'); el.className = 'kg-ic';
        el.textContent = P.textOf(node);
        parent.append(el); return;
      }
      case 'math': {
        const el = document.createElement('span'); el.className = 'kg-math-inline';
        const tex = P.textOf(node).trim();
        try { el.append(V.mathElement(tex)); } catch (e) { el.textContent = tex; }
        parent.append(el); return;
      }
      case 'img': {
        const el = document.createElement('img');
        el.className = 'kg-img-inline';
        el.src = ctx.resolveSrc(a.src);
        el.alt = P.textOf(node) || a.alt || '';
        if (a.w) el.style.width = /%$/.test(a.w) ? a.w : a.w + 'mm';
        parent.append(el); return;
      }
      default: {
        // 알 수 없는 인라인 태그는 내용만 살립니다
        node.children.forEach(c => renderInlineInto(parent, c, ctx));
      }
    }
  }
  function renderInline(node, ctx) {
    const frag = document.createDocumentFragment();
    (node.children || []).forEach(c => renderInlineInto(frag, c, ctx));
    return frag;
  }

  function renderField(node, ctx) {
    const a = node.attrs || {};
    const type = a.type || 'text';
    const el = document.createElement('span');
    el.className = 'kg-field kg-field-' + type;
    el.dataset.gen = '1';
    if (a.name) el.dataset.name = a.name;
    if (a.width) el.style.minWidth = (String(a.width).replace(/[^\d.]/g, '') || '30') + 'mm';
    if (type === 'check') {
      const box = document.createElement('i'); box.className = 'kg-box';
      if (isTrue(a.value)) box.classList.add('on');
      el.append(box);
    } else if (type === 'sign') {
      el.append(textNode(''));
      el.classList.add('kg-field-line');
    } else {
      if (a.value) el.textContent = a.value;
      else el.classList.add('kg-field-line');
    }
    if (a.label) {
      const lb = document.createElement('span'); lb.className = 'kg-field-label'; lb.textContent = a.label;
      el.prepend(lb);
    }
    return el;
  }

  // ───────── 블록 수집 ─────────
  const SKIP = new Set(['vars', 'theme', 'meta', 'header', 'footer']);
  function collectBlocks(model) {
    const out = [];
    const push = (node, kind, extra) => out.push(Object.assign({ node, kind, index: out.length }, extra || {}));
    function walk(nodes) {
      for (const n of nodes || []) {
        if (n.type === 'text') { if (String(n.text || '').trim()) push(n, 'p'); continue; }
        if (n.type === 'comment') continue;
        const t = n.tag, a = n.attrs || {};
        if (SKIP.has(t)) continue;
        if (t === 'cover') { push(n, 'cover'); push(null, 'pagebreak', { forced: true }); continue; }
        if (t === 'toc') {
          push(n, 'toc-title');
          const depth = parseInt(a.depth) || 3;
          T.tocEntries(model.analysis, depth).forEach(e => push(e.node, 'toc-entry', { entry: e, level: e.level }));
          if (isTrue(a.pagebreak) || a.pagebreak == null) push(null, 'pagebreak', { forced: true });
          continue;
        }
        if (t === 'section') {
          if (a.break === 'page' && out.length && out[out.length - 1].kind !== 'pagebreak') push(null, 'pagebreak', { forced: true });
          walk(n.children); continue;
        }
        if (t === 'appendix') {
          if (out.length && out[out.length - 1].kind !== 'pagebreak') push(null, 'pagebreak', { forced: true });
          push(n, 'appendix-head'); walk(n.children); continue;
        }
        if (t === 'abstract') { push(n, 'abstract-head'); walk(n.children); continue; }
        if (/^h[1-6]$/.test(t)) { push(n, 'h'); continue; }
        if (t === 'ul' || t === 'ol') { push(n, 'list'); continue; }
        if (t === 'table') { push(n, 'table'); continue; }
        if (t === 'figure') { push(n, 'figure'); continue; }
        if (t === 'img') { push(n, 'img'); continue; }
        if (t === 'chart') { push(n, 'chart'); continue; }
        if (t === 'diagram') { push(n, 'diagram'); continue; }
        if (t === 'math') { push(n, 'math'); continue; }
        if (t === 'code') { push(n, 'code'); continue; }
        if (t === 'callout') { push(n, 'callout'); continue; }
        if (t === 'quote') { push(n, 'quote'); continue; }
        if (t === 'pagebreak') { push(n, 'pagebreak', { forced: true }); continue; }
        if (t === 'hr') { push(n, 'hr'); continue; }
        if (t === 'spacer') { push(n, 'spacer'); continue; }
        if (t === 'columns') { push(n, 'columns'); continue; }
        if (t === 'bibliography') { push(n, 'bibliography'); continue; }
        if (t === 'keywords') { push(n, 'keywords'); continue; }
        if (t === 'sheet') { push(n, 'sheet'); continue; }
        if (t === 'field') { push(n, 'field'); continue; }
        if (t === 'stat') { push(n, 'stat'); continue; }
        if (t === 'p') { push(n, 'p'); continue; }
        // div 같은 묶음은 문단처럼
        push(n, 'p');
      }
    }
    walk(model.doc.children);
    // 앞쪽 pagebreak 정리
    while (out.length && out[0].kind === 'pagebreak') {
      out.shift();
      if (out.length && out[0].kind === 'pagebreak') continue;

    }
    out.forEach((b, i) => { b.index = i; });
    return out;
  }

  // ───────── 블록 렌더 ─────────
  function makeCtx(model, opts) {
    opts = opts || {};
    const base = opts.base || '';
    const ctx = {
      model, analysis: model.analysis, settings: model.settings, base, assets: opts.assets || null,
      resolveSrc(src) {
        if (!src) return '';
        if (ctx.assets && ctx.assets[src]) return ctx.assets[src];
        if (/^(https?:|data:|blob:|\/\/|\/)/.test(src)) return src;
        return base + encodeURI(String(src).replace(/^\.\//, ''));
      },
      footnotes: [], nextFn: 0, blockIndex: 0,
    };
    return ctx;
  }

  function blockEl(cls) { const el = document.createElement('div'); el.className = 'kg-block ' + cls; return el; }
  function captionEl(text, extraCls) {
    const d = document.createElement('div');
    d.className = 'kg-cap ' + (extraCls || '');
    d.textContent = text;
    return d;
  }

  function renderBlock(block, ctx) {
    const n = block.node;
    const a = (n && n.attrs) || {};
    const cls = block.kind;
    let el;
    switch (block.kind) {
      case 'h': {
        const level = +(/^h([1-6])$/.exec(n.tag) || [0, 1])[1];
        el = document.createElement('h' + level);
        el.className = `kg-block kg-h kg-h${level}`;
        if (a.id) el.id = a.id;
        if (n._num) { const s = document.createElement('span'); s.className = 'kg-hnum'; s.textContent = n._num; el.append(s); }
        el.append(renderInline(n, ctx));
        block.keepWithNext = level <= 3;
        break;
      }
      case 'appendix-head': {
        el = document.createElement('h1');
        el.className = 'kg-block kg-h kg-h1 kg-appendix-head';
        if (a.id) el.id = a.id;
        const num = block.index;
        const entry = ctx.analysis.headings.find(x => x.node === n);
        const s = document.createElement('span'); s.className = 'kg-hnum'; s.textContent = entry ? entry.num : L(ctx.settings, '부록', 'Appendix');
        el.append(s);
        const t = document.createElement('span');
        t.textContent = entry ? entry.title : (a.title || '');
        el.append(t);
        block.keepWithNext = true;
        break;
      }
      case 'toc-title': {
        el = document.createElement('h1');
        el.className = 'kg-block kg-h kg-h1 kg-toc-title';
        el.textContent = a.title || L(ctx.settings, '목차', 'Contents');
        block.keepWithNext = true;
        break;
      }
      case 'toc-entry': {
        const e = block.entry;
        el = blockEl('kg-toc-entry kg-lv' + e.level);
        el.dataset.level = e.level;
        const name = document.createElement('span'); name.className = 'kg-toc-name';
        if (e.num) { const num = document.createElement('span'); num.className = 'kg-toc-num'; num.textContent = e.num; name.append(num); }
        name.append(document.createTextNode(e.title));
        const dots = document.createElement('span'); dots.className = 'kg-toc-dots';
        const pg = document.createElement('span'); pg.className = 'kg-toc-page'; pg.dataset.to = e.tid || e.id || '';
        pg.textContent = '·';
        el.append(name, dots, pg);
        block.entryRef = e;
        break;
      }
      case 'p': {
        el = document.createElement('p');
        el.className = 'kg-block kg-p';
        if (a.id) el.id = a.id;
        if (n.type === 'text') el.append(textNode(n.text));
        else el.append(renderInline(n, ctx));
        break;
      }
      case 'list': {
        el = document.createElement(n.tag === 'ol' ? 'ol' : 'ul');
        el.className = 'kg-block kg-list kg-' + n.tag;
        renderListItems(el, n, ctx, 1);
        break;
      }
      case 'quote': {
        el = document.createElement('blockquote');
        el.className = 'kg-block kg-quote';
        const body = document.createElement('div'); body.className = 'kg-quote-body';
        body.append(renderInline(n, ctx));
        el.append(body);
        if (a.by) { const c = document.createElement('div'); c.className = 'kg-quote-by'; c.textContent = '— ' + a.by; el.append(c); }
        break;
      }
      case 'img': {
        el = document.createElement('div');
        el.className = 'kg-block kg-figure';
        const img = document.createElement('img');
        img.src = ctx.resolveSrc(a.src); img.alt = P.textOf(n) || a.alt || '';
        if (a.w) img.style.width = /%$/.test(a.w) ? a.w : a.w + 'mm';
        if (a.align) el.style.textAlign = a.align;
        el.append(img);
        const cap = a.caption || '';
        if (cap) el.append(captionEl((n._num ? n._num + '. ' : '') + cap, 'kg-figcap'));
        block.unsplittable = true;
        break;
      }
      case 'figure': {
        el = document.createElement('figure');
        el.className = 'kg-block kg-figure';
        if (a.id) el.id = a.id;
        if (a.align) el.style.textAlign = a.align;
        for (const c of n.children) {
          if (c.type === 'el' && c.tag === 'img') {
            const img = document.createElement('img');
            img.src = ctx.resolveSrc(c.attrs.src); img.alt = P.textOf(c) || c.attrs.alt || '';
            if (c.attrs.w) img.style.width = /%$/.test(c.attrs.w) ? c.attrs.w : c.attrs.w + 'mm';
            el.append(img);
          } else if (c.type === 'el' && c.tag === 'figcaption') {
            const cap = document.createElement('figcaption');
            cap.className = 'kg-cap kg-figcap';
            cap.textContent = (n._num ? n._num + '. ' : '') + clean(P.textOf(c));
            el.append(cap);
          } else if (c.type === 'el' && ['chart', 'diagram', 'code', 'math'].includes(c.tag)) {
            el.append(renderBlock(Object.assign(Object.create(Object.getPrototypeOf(block)), { node: c, kind: c.tag, index: block.index }), ctx));
          } else if (c.type === 'text') {
            if (String(c.text).trim()) el.append(textNode(clean(c.text)));
          }
        }
        if (!P.els(n, 'figcaption').length && a.caption) el.append(captionEl((n._num ? n._num + '. ' : '') + a.caption, 'kg-figcap'));
        block.unsplittable = true;
        break;
      }
      case 'chart': {
        el = document.createElement('div');
        el.className = 'kg-block kg-chart';
        if (a.id) el.id = a.id;
        try {
          const c = V.chart(n, ctx, P);
          el.append(c);
          requestLayout(c);
        } catch (e) { el.append(unknownBox('차트를 그리지 못했습니다: ' + e.message)); }
        if (a.caption) el.append(captionEl((n._num ? n._num + '. ' : '') + a.caption, 'kg-figcap'));
        block.unsplittable = true;
        break;
      }
      case 'diagram': {
        el = document.createElement('div');
        el.className = 'kg-block kg-diagram';
        if (a.id) el.id = a.id;
        try {
          const d = V.diagram(n, ctx, P);
          el.append(d);
          requestLayout(d);
        } catch (e) { el.append(unknownBox('다이어그램을 그리지 못했습니다: ' + e.message)); }
        if (a.caption) el.append(captionEl((n._num ? n._num + '. ' : '') + a.caption, 'kg-figcap'));
        block.unsplittable = true;
        break;
      }
      case 'math': {
        el = document.createElement('div');
        el.className = 'kg-block kg-math';
        if (a.id) el.id = a.id;
        const tex = V.dedent(P.textOf(n)).trim();
        const m = document.createElement('div'); m.className = 'kg-math-body';
        try { m.append(V.mathElement(tex)); } catch (e) { m.textContent = tex; }
        if (a.size) m.style.fontSize = Number(a.size) + 'pt';
        el.append(m);
        if (a.caption) el.append(captionEl((n._num ? n._num + '. ' : '') + a.caption, 'kg-figcap'));
        block.unsplittable = true;
        break;
      }
      case 'code': {
        el = document.createElement('div');
        el.className = 'kg-block kg-code';
        if (a.id) el.id = a.id;
        const head = document.createElement('div'); head.className = 'kg-code-head';
        head.append(h('i'), h('i'), h('i'));
        if (a.title) { const t = document.createElement('span'); t.className = 'kg-code-title'; t.textContent = a.title; head.append(t); }
        else head.append(h('span', { class: 'kg-code-title' }, a.lang || 'code'));
        el.append(head);
        const pre = document.createElement('pre'); pre.className = 'kg-code-body';
        const src = V.dedent(P.textOf(n));
        const hl = V.parseLineSet(a.lines);
        let lines;
        try { lines = V.highlight(src, a.lang || 'text'); } catch (e) { lines = src.split('\n').map(t => [{ c: '', t }]); }
        lines.forEach((tokens, i) => {
          const ln = document.createElement('span');
          ln.className = 'kg-code-line' + (hl.has(i + 1) ? ' hl' : '');
          ln.dataset.line = i + 1;
          tokens.forEach(tk => { const s = document.createElement('span'); if (tk.c) s.className = tk.c; s.textContent = tk.t; ln.append(s); });
          if (!tokens.length) ln.append(textNode(' '));
          pre.append(ln);
        });
        el.append(pre);
        if (a.caption) el.append(captionEl((n._num ? n._num + '. ' : '') + a.caption, 'kg-figcap'));
        block.splittable = 'lines';
        break;
      }
      case 'table': {
        el = renderTable(n, ctx, block);
        break;
      }
      case 'callout': {
        el = document.createElement('div');
        el.className = 'kg-block kg-callout kg-' + (a.type || 'info');
        const head = document.createElement('div'); head.className = 'kg-callout-head';
        head.append(V.icon({ info: 'info', warn: 'warn', success: 'check', tip: 'lightbulb', danger: 'warn' }[a.type || 'info'] || 'info', 14));
        head.append(h('span', null, a.title || { info: '안내', warn: '주의', tip: '팁', danger: '위험', success: '확인' }[a.type || 'info']));
        const body = document.createElement('div'); body.className = 'kg-callout-body';
        body.append(renderInline(n, ctx));
        el.append(head, body);
        block.unsplittable = true;
        break;
      }
      case 'stat': {
        el = document.createElement('div');
        el.className = 'kg-block kg-stat';
        const v = document.createElement('div'); v.className = 'kg-stat-v';
        v.textContent = (a.prefix || '') + a.value + (a.unit || '');
        const l = document.createElement('div'); l.className = 'kg-stat-l'; l.textContent = a.label || '';
        el.append(v, l);
        block.unsplittable = true;
        break;
      }
      case 'keywords': {
        el = document.createElement('div');
        el.className = 'kg-block kg-keywords';
        const lab = document.createElement('b'); lab.textContent = L(ctx.settings, '주제어: ', 'Keywords: ');
        el.append(lab, renderInline(n, ctx));
        break;
      }
      case 'bibliography': {
        el = document.createElement('div');
        el.className = 'kg-block kg-bib';
        if (a.id) el.id = a.id;
        const t = document.createElement('h2'); t.className = 'kg-h kg-h2 kg-bib-title'; t.textContent = a.title || L(ctx.settings, '참고문헌', 'References');
        el.append(t);
        const list = ctx.analysis.refs;
        if (!list.length) el.append(unknownBox('참고문헌(<ref>)이 없습니다.'));
        list.forEach(r => {
          const d = document.createElement('div');
          d.className = 'kg-bib-item';
          d.textContent = `[${r.num}] ${r.text}`;
          if (r.id) d.id = r.id;
          el.append(d);
        });
        block.unsplittable = true;
        break;
      }
      case 'sheet': {
        const SE = (typeof self !== 'undefined') ? self.TraySheetEmbed : null;
        const markup = SE ? SE.tableMarkup(a.src, a.range, a.caption) : '';
        const wrap = document.createElement('div');
        wrap.className = 'kg-block kg-sheet';
        const tmp = document.createElement('div');
        tmp.innerHTML = markup;
        const t = tmp.querySelector('table');
        if (t) { t.classList.add('kg-table', 'kg-sheet-table'); wrap.append(t); block.unsplittable = false; }
        else { wrap.className = 'kg-block kg-sheet-missing'; wrap.append(unknownBox('코셀 파일을 불러오지 못했습니다: ' + (a.src || ''))); }
        el = wrap;
        break;
      }
      case 'field': {
        el = document.createElement('div');
        el.className = 'kg-block kg-field-block';
        el.append(renderField(n, ctx));
        break;
      }
      case 'hr': {
        el = document.createElement('hr');
        el.className = 'kg-block kg-hr';
        break;
      }
      case 'spacer': {
        el = document.createElement('div');
        el.className = 'kg-block kg-spacer';
        el.style.height = (parseFloat(a.h) || 6) + 'mm';
        block.unsplittable = true;
        break;
      }
      case 'pagebreak': {
        el = document.createElement('div');
        el.className = 'kg-block kg-pagebreak';
        block.forced = true;
        break;
      }
      case 'columns': {
        el = document.createElement('div');
        el.className = 'kg-block kg-columns';
        el.style.columnCount = String(Math.max(2, Math.min(3, parseInt(a.count) || 2)));
        if (a.gap) el.style.columnGap = (parseFloat(a.gap) || 6) + 'mm';
        P.els(n, 'col').forEach(col => {
          const c = document.createElement('div'); c.className = 'kg-col';
          col.children.forEach(k => {
            if (k.type === 'text') { if (String(k.text).trim()) { const p = document.createElement('p'); p.className = 'kg-p'; p.textContent = clean(k.text); c.append(p); } }
            else if (k.type === 'el') c.append(renderBlock({ node: k, kind: k.tag === 'p' ? 'p' : (['chart', 'diagram', 'code', 'math', 'table', 'img', 'figure', 'list'].includes(k.tag) ? k.tag : 'p'), index: block.index }, ctx));
          });
          el.append(c);
        });
        block.unsplittable = true;
        break;
      }
      default: {
        el = document.createElement('div');
        el.className = 'kg-block kg-p';
        el.append(renderInline(n, ctx));
      }
    }
    if (n && n.attrs && n.attrs.id && !el.id) el.id = n.attrs.id;
    if (n && n.attrs) {
      const at = n.attrs;
      if (at.class) at.class.split(/\s+/).forEach(c => { if (c) el.classList.add(c); });
      if (at.indent) el.style.paddingLeft = (parseFloat(at.indent) || 0) + 'mm';
      if (at.align && block.kind !== 'table') el.style.textAlign = at.align;
      if (at.color) el.style.color = at.color;
      if (at.size && block.kind !== 'table' && block.kind !== 'h') el.style.fontSize = Number(at.size) + 'pt';
      if (at.bg) el.style.background = at.bg;
      if (at.pad) el.style.padding = (parseFloat(at.pad) || 0) + 'mm';
      if (at.w) el.style.width = /%$/.test(at.w) ? at.w : at.w + 'mm';
      if (at.break === 'page') block.breakBefore = true;
    }
    el.dataset.bi = block.index;
    el.dataset.kind = block.kind;
    return el;
  }

  function renderListItems(listEl, node, ctx, depth) {
    const numbering = ctx.settings.numbering;
    const ordered = node.tag === 'ol';
    let counter = ordered ? (parseInt(node.attrs.start) || 1) : 1;
    for (const li of P.els(node, 'li')) {
      const el = document.createElement('li');
      el.className = 'kg-li';
      const marker = document.createElement('span');
      marker.className = 'kg-li-marker'; marker.dataset.gen = '1';
      if (ordered) {
        marker.textContent = li.attrs.value || T.listNumber(depth, counter, numbering);
        counter++;
      } else {
        marker.textContent = depth === 1 ? '•' : '◦';
        if (li.attrs.value) { marker.textContent = li.attrs.value; }
      }
      el.append(marker);
      const body = document.createElement('span'); body.className = 'kg-li-body';
      const nested = [];
      li.children.forEach(c => {
        if (c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol')) { nested.push(c); return; }
        if (c.type === 'el' && c.tag === 'p') { renderInlineInto(body, c, ctx); return; }
        renderInlineInto(body, c, ctx);
      });
      el.append(body);
      nested.forEach(n => {
        const sub = document.createElement(n.tag === 'ol' ? 'ol' : 'ul');
        sub.className = 'kg-list kg-' + n.tag + ' kg-nested';
        renderListItems(sub, n, ctx, depth + 1);
        el.append(sub);
      });
      listEl.append(el);
    }
  }

  function renderTable(n, ctx, block) {
    const a = n.attrs || {};
    const wrap = document.createElement('div');
    wrap.className = 'kg-block kg-table-wrap';
    if (a.id) wrap.id = a.id;
    if (a.align) wrap.style.textAlign = a.align;
    const cap = a.caption || clean(P.textOf(P.els(n, 'caption')[0] || { children: [] }));
    if (cap) wrap.append(captionEl((n._num ? n._num + '. ' : '') + cap, 'kg-tabcap'));
    const table = document.createElement('table');
    table.className = 'kg-table';
    if (a.border === 'false' || a.border === 'no') table.classList.add('nb');
    if (a.size) table.style.fontSize = Number(a.size) + 'pt';
    const widths = a.widths ? String(a.widths).split(',').map(x => x.trim()).filter(Boolean) : null;
    if (widths) {
      const cg = document.createElement('colgroup');
      widths.forEach(w => { const c = document.createElement('col'); c.style.width = /%$/.test(w) ? w : w + '%'; cg.append(c); });
      table.append(cg);
    }
    if (a.data) {
      const rows = String(a.data).split('|').map(r => r.split(',').map(s => s.trim()));
      const head = a.head !== 'false';
      rows.forEach((r, ri) => {
        const tr = document.createElement('tr');
        r.forEach(cell => { const c = document.createElement(ri === 0 && head ? 'th' : 'td'); c.textContent = cell; tr.append(c); });
        table.append(tr);
      });
    } else {
      // thead / tbody / tfoot 구조 유지
      const groups = [];
      const direct = [];
      n.children.forEach(c => {
        if (c.type === 'text') { if (String(c.text).trim()) direct.push({ tag: 'tr', children: [{ type: 'text', text: c.text }] }); return; }
        if (c.type !== 'el') return;
        if (['thead', 'tbody', 'tfoot'].includes(c.tag)) groups.push(c);
        else if (c.tag === 'tr') direct.push(c);
        else if (c.tag === 'caption') { /* 위에서 처리 */ }
      });
      if (direct.length) groups.unshift({ tag: 'tbody', children: direct });
      groups.forEach(g => {
        const gEl = document.createElement(g.tag === 'tbody' ? 'tbody' : g.tag);
        g.children.forEach(tr => {
          if (tr.type !== 'el' || tr.tag !== 'tr') return;
          const trEl = document.createElement('tr');
          tr.children.forEach(cell => {
            if (cell.type === 'text') { if (String(cell.text).trim()) { const td = document.createElement('td'); td.textContent = clean(cell.text); trEl.append(td); } return; }
            if (cell.type !== 'el') return;
            const c = document.createElement(cell.tag === 'th' ? 'th' : 'td');
            if (cell.attrs.colspan) c.colSpan = parseInt(cell.attrs.colspan) || 1;
            if (cell.attrs.rowspan) c.rowSpan = parseInt(cell.attrs.rowspan) || 1;
            if (cell.attrs.align) c.style.textAlign = cell.attrs.align;
            if (cell.attrs.w) c.style.width = cell.attrs.w;
            renderInlineInto(c, cell, ctx);
            trEl.append(c);
          });
          gEl.append(trEl);
        });
        table.append(gEl);
      });
    }
    wrap.append(table);
    block.splittable = 'rows';
    return wrap;
  }

  function unknownBox(msg) { const d = document.createElement('div'); d.className = 'kg-warnbox'; d.textContent = msg; return d; }
  // 차트 SVG 는 컨테이너 크기를 알아야 그려지므로, 붙은 뒤 한 번 더 그립니다.
  function requestLayout(el) {
    el.__needLayout = true;
  }
  function layoutDynamic(scope) {
    scope.querySelectorAll('.kg-chart .tp-chart svg[data-dyn], .kg-diagram svg[data-dyn]').forEach(svg => {
      const host = svg.parentElement;
      const w = host.clientWidth || 0, hh = host.clientHeight || 0;
      if (w > 40 && hh > 40) { try { svg.__dyn(w, hh); } catch (e) {} }
    });
  }

  // ───────── 표지 ─────────
  function renderCover(model, ctx) {
    const n = P.els(model.doc, 'cover')[0];
    const a = (n && n.attrs) || {};
    const s = model.settings;
    const page = document.createElement('div');
    page.className = 'kg-page kg-cover-page';
    page.style.width = s.paper.w + 'mm';
    page.style.height = s.paper.h + 'mm';
    const body = document.createElement('div');
    body.className = 'kg-page-body kg-cover';
    const top = document.createElement('div'); top.className = 'kg-cover-top';
    const org = a.org || s.author || '';
    if (org) { const o = document.createElement('div'); o.className = 'kg-cover-org'; o.textContent = org; top.append(o); }
    const title = document.createElement('div'); title.className = 'kg-cover-title';
    title.textContent = a.title || s.title || L(s, '(제목 없음)', '(Untitled)');
    if (a.subtitle || s.subtitle) { const st = document.createElement('div'); st.className = 'kg-cover-subtitle'; st.textContent = a.subtitle || s.subtitle; top.append(title, st); }
    else top.append(title);
    const meta = document.createElement('div'); meta.className = 'kg-cover-meta';
    const rows = [];
    if (a.author) rows.push({ k: L(s, '작성자', 'Author'), v: a.author });
    if (s.date || a.date) rows.push({ k: L(s, '날짜', 'Date'), v: a.date || s.date });
    rows.forEach(r => { const d = document.createElement('div'); d.className = 'kg-cover-row'; d.innerHTML = ''; const k = document.createElement('span'); k.className = 'k'; k.textContent = r.k; const v = document.createElement('span'); v.textContent = r.v; d.append(k, v); meta.append(d); });
    // cover 안에 든 임의 요소(로고 그림 등)
    if (n) {
      n.children.forEach(c => {
        if (c.type === 'el' && c.tag === 'img') {
          const img = document.createElement('img'); img.className = 'kg-cover-logo';
          img.src = ctx.resolveSrc(c.attrs.src); img.alt = c.attrs.alt || '';
          if (c.attrs.w) img.style.width = (/[%]/.test(c.attrs.w) ? c.attrs.w : c.attrs.w + 'mm');
          body.append(img);
        } else if (c.type === 'el' && c.tag === 'p') {
          const p = document.createElement('p'); p.className = 'kg-cover-note'; p.textContent = clean(P.textOf(c)); meta.append(p);
        }
      });
    }
    const rule = document.createElement('div'); rule.className = 'kg-cover-rule';
    body.append(top, rule, meta);
    body.style.position = 'absolute';
    body.style.left = (s.margin.left) + 'mm';
    body.style.top = (s.margin.top) + 'mm';
    body.style.width = (s.paper.w - s.margin.left - s.margin.right) + 'mm';
    body.style.height = (s.paper.h - s.margin.top - s.margin.bottom) + 'mm';
    page.append(body);
    return page;
  }

  // ───────── 머리말/꼬리말 ─────────
  function hfText(model, which, pageNo, total) {
    const node = model.hf[which];
    if (!node) return null;
    const raw = clean(P.textOf(node));
    if (!raw) {
      // 안에 <img>만 있는 경우 등을 위해 요소로 그립니다
      const ctx = makeCtx(model, {});
      const el = document.createElement('div');
      el.append(renderInline(node, ctx));
      return el;
    }
    const txt = raw
      .replace(/\{page\}/g, String(pageNo))
      .replace(/\{pages\}/g, String(total))
      .replace(/\{title\}/g, model.settings.title || '')
      .replace(/\{author\}/g, model.settings.author || '')
      .replace(/\{date\}/g, model.settings.date || '');
    const el = document.createElement('div');
    el.textContent = txt;
    const align = (node.attrs && node.attrs.align) || (which === 'footer' ? 'center' : 'right');
    el.style.textAlign = align;
    if (isTrue(node.attrs && node.attrs.rule)) el.classList.add('kg-hf-rule');
    return el;
  }

  return {
    buildDocModel, collectBlocks, renderBlock, renderInlineInto, renderInline, renderCover, hfText,
    makeCtx, applyTheme, themeVars, layoutDynamic, mm2px, px2mm, INLINE, clean,
  };
});
