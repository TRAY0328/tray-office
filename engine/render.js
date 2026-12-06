/*
 * TRAY Point · 렌더러
 *   마크업 모델(buildModel) → 슬라이드 DOM(renderSlide)
 */
(function (root) {
  'use strict';
  const P = root.TrayParser, S = root.TraySchema, V = root.TrayViz;
  const { h, s: svgEl } = V;

  const INLINE_CTX = new Set(['p', 'li', 'span', 'b', 'i', 'em', 'strong', 'u', 's', 'mark', 'small', 'a', 'h1', 'h2', 'h3', 'td', 'th', 'sup', 'sub', 'badge', 'opt', 'card', 'quote', 'code']);
  const EDITABLE = new Set(['h1', 'h2', 'h3', 'p', 'li', 'th', 'td', 'badge']);
  const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'p', 'ul', 'ol', 'li', 'b', 'i', 'em', 'strong', 'u', 's', 'mark', 'small', 'sup', 'sub', 'span', 'a', 'div', 'thead', 'tbody', 'tr', 'th', 'td']);
  const pollStore = {};
  let UID = 0;

  const isTrue = v => v != null && v !== 'false';
  const px = v => { v = String(v).trim(); return /^-?\d+(\.\d+)?$/.test(v) ? v + 'px' : v; };
  const flexMap = { start: 'flex-start', end: 'flex-end', center: 'center', between: 'space-between', around: 'space-around', stretch: 'stretch' };

  // ───────────────────── 모델 ─────────────────────
  function dedentText(t) {
    const ls = t.replace(/^\s*\n/, '').replace(/\s+$/, '').split('\n');
    let min = Infinity;
    ls.forEach(l => { if (l.trim()) min = Math.min(min, l.match(/^[ \t]*/)[0].length); });
    if (!isFinite(min)) min = 0;
    return ls.map(l => l.slice(min).replace(/\s+$/, '')).join('\n').trim();
  }
  function buildModel(src) {
    const parsed = P.parse(src);
    const diagnostics = S.validate(parsed);
    const deck = P.findDeck(parsed);
    const meta = { theme: 'tray-white', title: '', author: '', ratio: '16:9', transition: 'fade', footer: '', numbers: true, progress: true, duration: 0 };
    const themes = {}; let master = null; const slides = [];
    if (deck) {
      const a = deck.attrs;
      meta.theme = a.theme || meta.theme; meta.title = a.title || ''; meta.author = a.author || '';
      meta.ratio = a.ratio || meta.ratio; meta.transition = a.transition || meta.transition; meta.footer = a.footer || '';
      meta.numbers = a.numbers == null ? true : isTrue(a.numbers); meta.progress = a.progress == null ? true : isTrue(a.progress);
      meta.duration = parseFloat(a.duration) || 0;
      P.els(deck, 'theme').forEach(t => { if (t.attrs.name) themes[t.attrs.name] = t.attrs; });
      master = P.els(deck, 'master')[0] || null;
      P.els(deck, 'slide').forEach((sn, i) => {
        let title = '';
        P.walk(sn, nd => { if (!title && nd.type === 'el' && (nd.tag === 'h1' || nd.tag === 'h2' || nd.tag === 'h3')) { title = P.textOf(nd).trim(); return false; } });
        title = title || sn.attrs.title || '';
        const notes = P.els(sn, 'notes').map(n => dedentText(P.textOf(n))).join('\n');
        slides.push({ node: sn, index: i, layout: sn.attrs.layout || 'content', title: title || `슬라이드 ${i + 1}`, notes, transition: sn.attrs.transition || '', theme: sn.attrs.theme || '', line: sn.line, start: sn.start, end: sn.end });
      });
    }
    return { source: src, parsed, diagnostics, meta, themes, master, slides, hasDeck: !!deck };
  }

  function themeInfo(model, name) {
    const t = model.themes[name];
    if (!t) return { base: S.THEMES.includes(name) ? name : 'tray-white', vars: {} };
    const vars = {};
    if (t.accent) vars['--accent'] = t.accent;
    if (t.accent2) vars['--accent2'] = t.accent2;
    if (t.bg) { vars['--bgfill'] = t.bg; if (!/gradient|url\(/.test(t.bg)) vars['--bg'] = t.bg; }
    if (t.fg) vars['--fg'] = t.fg;
    if (t.font) vars['--font'] = t.font;
    if (t['font-display']) vars['--font-display'] = t['font-display'];
    if (t.radius) vars['--radius'] = px(t.radius);
    for (let i = 1; i <= 6; i++) if (t['c' + i]) vars['--c' + i] = t['c' + i];
    return { base: t.base && S.THEMES.includes(t.base) ? t.base : 'tray-white', vars };
  }
  function applyTheme(el, model, name) {
    const ti = themeInfo(model, name);
    el.dataset.theme = ti.base;
    for (const k in ti.vars) el.style.setProperty(k, ti.vars[k]);
  }

  // ───────────────────── 공통 속성 ─────────────────────
  function resolveSrc(src, ctx) {
    if (!src) return '';
    const as = ctx.opts.assets;
    if (as && as[src]) return as[src];
    if (/^(https?:|data:|blob:|\/\/|\/)/.test(src)) return src;
    return (ctx.opts.base || '') + encodeURI(src.replace(/^\.\//, ''));
  }

  function common(el, node, ctx, inh) {
    const a = node.attrs, st = el.style;
    if (a.class) el.className = (el.className ? el.className + ' ' : '') + a.class;
    if (a.id) el.id = a.id;
    if (a.x != null || a.y != null) { el.classList.add('abs'); if (a.x != null) st.left = px(a.x); if (a.y != null) st.top = px(a.y); }
    if (a.w != null) st.width = px(a.w);
    if (a.h != null) st.height = px(a.h);
    if (a.align) st.textAlign = a.align;
    if (a.color) { st.color = a.color; st.webkitTextFillColor = a.color; st.background = 'none'; }
    if (a.size) st.fontSize = px(a.size);
    if (a.weight) st.fontWeight = a.weight;
    if (a.bg) st.background = a.bg;
    if (a.gap) st.gap = px(a.gap);
    if (a.pad) st.padding = px(a.pad);
    if (a.radius) st.borderRadius = px(a.radius);
    if (isTrue(a.shadow)) st.boxShadow = 'var(--shadow)';
    if (a.rotate) st.rotate = a.rotate + 'deg';
    if (a.style) st.cssText += ';' + a.style;
    let anim = a.anim, step = a.step, delay = a.delay != null ? +a.delay : 0;
    if (inh) {
      if (inh.mode === 'stagger') { anim = anim || 'up'; if (a.delay == null) delay = (inh.k + 1) * 110; }
      else if (inh.mode === 'steps') { anim = anim || 'up'; if (step == null) step = ++ctx.stepSeq; }
    }
    if (step != null && step !== '' && !isNaN(+step)) {
      step = +step; el.dataset.step = step;
      ctx.maxStep = Math.max(ctx.maxStep, step); ctx.stepSeq = Math.max(ctx.stepSeq, step);
      anim = anim || 'up';
    }
    if (anim && anim !== 'none') {
      el.dataset.anim = anim;
      if (delay) el.style.setProperty('--d', delay + 'ms');
      if (a.dur) el.style.setProperty('--dur', a.dur + 'ms');
    }
  }
  function markEditable(el, node, ctx) {
    if (!ctx.editable || !EDITABLE.has(node.tag)) return;
    if (node.children.length !== 1 || node.children[0].type !== 'text' || node.children[0].rawBlock) return;
    const t = node.children[0];
    if (!t.text.trim()) return;
    const lead = t.raw.length - t.raw.trimStart().length, trail = t.raw.length - t.raw.trimEnd().length;
    el.dataset.s = t.start + lead; el.dataset.e = t.end - trail;
    el.classList.add('tp-editable');
  }

  function renderChildren(node, parent, ctx) {
    const mode = node.attrs && node.attrs.animate;
    const keepWs = INLINE_CTX.has(node.tag);
    let k = 0;
    for (const c of node.children) {
      if (c.type === 'text') {
        if (c.text.trim() || (keepWs && c.text)) parent.append(document.createTextNode(keepWs ? c.text.replace(/\s+/g, ' ') : c.text.trim()));
      } else if (c.type === 'el') {
        ctx.inherit = mode === 'stagger' || mode === 'steps' ? { mode, k } : null;
        const e = renderNode(c, ctx);
        ctx.inherit = null;
        if (e) { parent.append(e); k++; }
      }
    }
  }

  function textOnly(node) { return P.textOf(node).replace(/\s+/g, ' ').trim(); }

  // ───────────────────── 노드 렌더링 ─────────────────────
  function renderNode(node, ctx) {
    const inh = ctx.inherit; ctx.inherit = null;
    const tag = node.tag, a = node.attrs;
    let el = null;
    const fin = (e, skipCommon) => { if (!skipCommon) common(e, node, ctx, inh); return e; };

    if (TEXT_TAGS.has(tag)) {
      el = document.createElement(tag);
      common(el, node, ctx, inh);
      renderChildren(node, el, ctx);
      markEditable(el, node, ctx);
      if (tag === 'li' && a.icon) el.prepend(V.icon(a.icon));
      return el;
    }
    switch (tag) {
      case 'br': return document.createElement('br');
      case 'hr': return fin(h('div', { class: 'tp-divider' }));
      case 'divider': return fin(h('div', { class: 'tp-divider' }));
      case 'spacer': return fin(h('div', { class: 'tp-spacer' }));
      case 'notes': case 'theme': case 'master': return null;
      case 'badge': { el = h('span', { class: 'tp-badge' }); common(el, node, ctx, inh); renderChildren(node, el, ctx); markEditable(el, node, ctx); return el; }
      case 'particles': { if (!ctx.fx) ctx.fx = { type: a.type || 'network', count: parseInt(a.count) || 0, color: a.color || '' }; return null; }
      case 'img': {
        el = h('img', { class: 'tp-img' + (a.fit === 'contain' ? ' contain' : ''), src: resolveSrc(a.src, ctx), alt: a.alt || '' });
        el.draggable = false; return fin(el);
      }
      case 'video': {
        el = h('video', { class: 'tp-video', src: resolveSrc(a.src, ctx), playsinline: '', preload: 'metadata' });
        if (a.poster) el.poster = resolveSrc(a.poster, ctx);
        if (isTrue(a.loop)) el.loop = true;
        if (isTrue(a.muted) || isTrue(a.autoplay)) el.muted = true;
        if (isTrue(a.controls) || a.controls == null) el.controls = !ctx.static;
        if (isTrue(a.autoplay)) el.dataset.autoplay = '1';
        return fin(el);
      }
      case 'audio': {
        const au = h('audio', { src: resolveSrc(a.src, ctx), preload: 'metadata' });
        if (isTrue(a.loop)) au.loop = true;
        if (isTrue(a.autoplay)) au.dataset.autoplay = '1';
        const pb = h('span', { class: 'pb' }); pb.append(V.iconSvg('play'));
        el = h('div', { class: 'tp-audio' }, pb, h('span', null, a.title || '오디오'), au);
        if (!ctx.static) el.addEventListener('click', e => {
          e.stopPropagation();
          if (au.paused) { au.play().catch(() => {}); pb.replaceChildren(V.iconSvg('pause')); } else { au.pause(); pb.replaceChildren(V.iconSvg('play')); }
        });
        return fin(el);
      }
      case 'shape': { el = shape(node, ctx); common(el, node, ctx, inh); return el; }
      case 'box': {
        el = h('div', { class: 'tp-box v-' + (a.variant || 'card') + (isTrue(a.tilt) ? ' tilt' : '') });
        common(el, node, ctx, inh);
        if (a.title) el.append(h('div', { class: 'box-title' }, a.title));
        renderChildren(node, el, ctx);
        if (isTrue(a.tilt) && !ctx.static) tilt(el);
        return el;
      }
      case 'grid': { el = h('div', { class: 'tp-grid' }); el.style.setProperty('--cols', parseInt(a.cols) || 2); common(el, node, ctx, inh); renderChildren(node, el, ctx); return el; }
      case 'row': case 'col': {
        el = h('div', { class: 'tp-' + tag });
        common(el, node, ctx, inh);
        if (a.justify) el.style.justifyContent = flexMap[a.justify] || a.justify;
        if (a.valign) el.style.alignItems = flexMap[a.valign] || a.valign;
        if (isTrue(a.wrap)) el.style.flexWrap = 'wrap';
        if (a.flex) el.style.flex = a.flex + ' 1 0';
        renderChildren(node, el, ctx); return el;
      }
      case 'stat': {
        const val = parseFloat(a.value), dec = parseInt(a.decimals) || (String(a.value).split('.')[1] || '').length;
        const v = h('div', { class: 'val' });
        if (a.prefix) v.append(a.prefix);
        const nspan = h('span', { class: 'n' }, isNaN(val) ? String(a.value) : fmtNum(val, dec));
        if (isTrue(a.count) && !isNaN(val)) { nspan.dataset.to = val; nspan.dataset.dec = dec; }
        v.append(nspan);
        if (a.unit) v.append(h('small', null, a.unit));
        el = h('div', { class: 'tp-stat' }, v);
        if (a.label) el.append(h('div', { class: 'lbl' }, a.label));
        return fin(el);
      }
      case 'quote': {
        const qt = h('span', { class: 'qt' });
        el = h('blockquote', { class: 'tp-quote' }, qt);
        common(el, node, ctx, inh);
        renderChildren(node, qt, ctx);
        if (a.by) el.append(h('span', { class: 'by' }, a.by));
        return el;
      }
      case 'callout': {
        const t = a.type || 'info';
        const ic = V.icon({ info: 'info', warn: 'warn', success: 'check', tip: 'lightbulb' }[t] || 'info');
        ic.className = 'tp-icon ico';
        const body = h('div', null);
        if (a.title) body.append(h('div', { class: 'ct' }, a.title));
        const inner = h('div'); renderChildren(node, inner, ctx); body.append(inner);
        el = h('div', { class: 'tp-callout ' + t }, ic, body);
        return fin(el);
      }
      case 'bar': {
        const max = parseFloat(a.max) || 100, v = parseFloat(a.value) || 0;
        el = h('div', { class: 'tp-meter' });
        el.style.setProperty('--p', Math.max(0, Math.min(1, v / max)));
        el.append(h('div', { class: 'lab' }, h('span', null, a.label || ''), h('span', null, Math.round(v / max * 100) + '%')), h('div', { class: 'track' }, h('div', { class: 'fill' })));
        common(el, node, ctx, inh);
        if (!el.dataset.anim) { el.dataset.anim = 'fade'; }
        return el;
      }
      case 'icon': { el = V.icon(a.name, a.size ? +a.size : 0, a.color); common(el, node, ctx, inh); return el; }
      case 'math': {
        el = V.mathElement(dedentText(P.textOf(node)));
        if (a.size) el.style.fontSize = px(a.size);
        return fin(el);
      }
      case 'code': return fin(codeBlock(node, ctx));
      case 'table': return fin(table(node, ctx));
      case 'chart': { el = V.chart(node, ctx, P); common(el, node, ctx, inh); if (!el.dataset.anim) el.dataset.anim = 'fade'; if (a.h == null && !a.style) el.style.height = a.type === 'pie' || a.type === 'donut' ? '600px' : '560px'; return el; }
      case 'diagram': { el = V.diagram(node, ctx, P); common(el, node, ctx, inh); if (!el.dataset.anim) el.dataset.anim = 'fade'; return el; }
      case 'reveal': { el = h('div', { class: 'tp-reveal' }); common(el, node, ctx, inh); renderChildren(node, el, ctx); return el; }
      case 'card': {
        const hd = h('div', { class: 'hd' }, h('span', null, a.title || ''), (() => { const c = V.icon('chevron'); c.className = 'tp-icon chev'; return c; })());
        const inner = h('div', { class: 'in' }); renderChildren(node, inner, ctx);
        el = h('div', { class: 'tp-card' + (isTrue(a.open) ? ' open' : '') }, hd, h('div', { class: 'bd' }, h('div', null, inner)));
        if (!ctx.static) hd.addEventListener('click', e => { e.stopPropagation(); el.classList.toggle('open'); });
        return fin(el);
      }
      case 'quiz': return fin(quiz(node, ctx));
      case 'poll': return fin(poll(node, ctx));
      case 'tabs': return fin(tabs(node, ctx));
      case 'tab': case 'opt': case 'series': case 'd': case 'node': case 'edge': case 'event': case 'person': case 'tr': return null;
      default: {
        el = h('div', { class: 'tp-unknown' });
        common(el, node, ctx, inh); renderChildren(node, el, ctx); return el;
      }
    }
  }

  function fmtNum(v, dec) { return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }

  function shape(node, ctx) {
    const a = node.attrs, t = a.type || 'rect';
    const el = h('div', { class: 'tp-shape ' + t });
    if (t === 'line' || t === 'arrow') {
      const uid = ++UID, col = a.fill || a.stroke || 'var(--accent)', sw = a['stroke-width'] || 6;
      const svg = svgEl('svg', { preserveAspectRatio: 'none' });
      if (t === 'arrow') svg.append(svgEl('defs', null, svgEl('marker', { id: 'sa' + uid, viewBox: '0 0 10 10', refX: 6, refY: 5, markerWidth: 4, markerHeight: 4, orient: 'auto' }, svgEl('path', { d: 'M0 0L10 5L0 10z', fill: col }))));
      svg.append(svgEl('line', { x1: 0, y1: '50%', x2: t === 'arrow' ? '97%' : '100%', y2: '50%', stroke: col, 'stroke-width': sw, 'stroke-linecap': 'round', 'marker-end': t === 'arrow' ? `url(#sa${uid})` : null }));
      el.append(svg);
      if (a.h == null) el.style.height = '24px';
      return el;
    }
    if (a.fill) el.style.background = a.fill;
    if (a.stroke) { el.style.border = `${a['stroke-width'] || 4}px solid ${a.stroke}`; if (!a.fill) el.style.background = 'transparent'; }
    if (t === 'circle' && a.w != null && a.h == null) el.style.height = px(a.w);
    renderChildren(node, el, ctx);
    return el;
  }

  // 마우스를 따라 3D로 기울어지는 카드
  function tilt(el) {
    el.addEventListener('pointermove', e => {
      const r = el.getBoundingClientRect();
      const nx = (e.clientX - r.left) / r.width - 0.5, ny = (e.clientY - r.top) / r.height - 0.5;
      el.style.transform = `perspective(1200px) rotateX(${(-ny * 9).toFixed(2)}deg) rotateY(${(nx * 11).toFixed(2)}deg) translateZ(8px)`;
    });
    el.addEventListener('pointerleave', () => { el.style.transform = ''; });
  }

  function codeBlock(node, ctx) {
    const a = node.attrs;
    const raw = node.children.map(c => c.type === 'text' ? c.text : '').join('');
    const src = V.dedent(raw);
    const lines = V.highlight(src, a.lang);
    const hl = V.parseLineSet(a.lines);
    const pre = h('pre');
    lines.forEach((ln, i) => {
      const row = h('span', { class: 'ln' + (hl.has(i + 1) ? ' hl' : '') });
      ln.forEach(tk => row.append(tk.c ? h('span', { class: tk.c }, tk.t) : document.createTextNode(tk.t)));
      pre.append(row);
    });
    const el = h('div', { class: 'tp-code' });
    if (a.title || a.lang) { const bar = h('div', { class: 'bar' }, h('i'), h('i'), h('i'), h('span', null, a.title || a.lang)); el.append(bar); }
    el.append(pre);
    return el;
  }

  function table(node, ctx) {
    const a = node.attrs;
    const t = document.createElement('table');
    if (a.data) {
      const rows = a.data.split('|').map(r => r.split(',').map(x => x.trim()));
      const head = a.head == null || isTrue(a.head);
      rows.forEach((r, i) => { const tr = document.createElement('tr'); r.forEach(c => tr.append(h(head && i === 0 ? 'th' : 'td', null, c))); t.append(tr); });
    } else renderChildren(node, t, ctx);
    return h('div', { class: 'tp-table' }, t);
  }

  function quiz(node, ctx) {
    const a = node.attrs, ans = parseInt(a.answer) || 0;
    const box = h('div', { class: 'tp-opts' }, h('div', { class: 'q' }, a.question || ''));
    const rows = P.els(node, 'opt').map((o, i) => {
      const r = h('div', { class: 'tp-opt' }, h('span', { class: 'k' }, String.fromCharCode(65 + i)), h('span', { class: 't' }, textOnly(o)));
      box.append(r); return r;
    });
    if (!ctx.static) rows.forEach((r, i) => r.addEventListener('click', e => {
      e.stopPropagation();
      if (box.classList.contains('done')) return;
      box.classList.add('done');
      const ok = i + 1 === ans; r.classList.add(ok ? 'ok' : 'no');
      if (!ok && rows[ans - 1]) rows[ans - 1].classList.add('ok');
    }));
    return box;
  }
  function poll(node, ctx) {
    const a = node.attrs, key = `${ctx.slideIndex}:${a.question}`;
    const opts = P.els(node, 'opt');
    const votes = pollStore[key] || (pollStore[key] = opts.map(() => 0));
    while (votes.length < opts.length) votes.push(0);
    const box = h('div', { class: 'tp-opts' }, h('div', { class: 'q' }, a.question || ''));
    const rows = opts.map((o, i) => {
      const pf = h('div', { class: 'pf' }), pc = h('span', { class: 'pc' });
      const r = h('div', { class: 'tp-opt' }, pf, h('span', { class: 'k' }, String.fromCharCode(65 + i)), h('span', { class: 't' }, textOnly(o)), pc);
      box.append(r); return { r, pf, pc };
    });
    const paint = () => {
      const tot = votes.reduce((x, y) => x + y, 0);
      rows.forEach((o, i) => { const p = tot ? votes[i] / tot : 0; o.pf.style.width = (p * 100) + '%'; o.pc.textContent = tot ? `${votes[i]}표 · ${Math.round(p * 100)}%` : ''; });
    };
    paint();
    if (!ctx.static) rows.forEach((o, i) => o.r.addEventListener('click', e => { e.stopPropagation(); votes[i]++; paint(); }));
    return box;
  }
  function tabs(node, ctx) {
    const list = P.els(node, 'tab');
    const head = h('div', { class: 'th' }), panes = h('div');
    const btns = [], ps = [];
    list.forEach((t, i) => {
      const b = h('div', { class: 'tb' + (i === 0 ? ' on' : '') }, t.attrs.title || `탭 ${i + 1}`);
      const p = h('div', { class: 'tp-pane' + (i === 0 ? ' on' : '') });
      renderChildren(t, p, ctx);
      btns.push(b); ps.push(p); head.append(b); panes.append(p);
      if (!ctx.static) b.addEventListener('click', e => { e.stopPropagation(); btns.forEach((x, k) => x.classList.toggle('on', k === i)); ps.forEach((x, k) => x.classList.toggle('on', k === i)); });
    });
    return h('div', { class: 'tp-tabs' }, head, panes);
  }

  // ───────────────────── 슬라이드 ─────────────────────
  function renderSlide(model, i, opts) {
    opts = opts || {};
    const sm = model.slides[i];
    const node = sm.node;
    const ctx = { opts, editable: !!opts.editable, static: !!opts.static, maxStep: 0, stepSeq: 0, inherit: null, slideIndex: i, fx: null };
    const layout = S.LAYOUTS.includes(sm.layout) ? sm.layout : 'content';
    const el = h('div', { class: `slide l-${layout}` + (node.attrs.valign ? ' v-' + node.attrs.valign : '') + (node.attrs.class ? ' ' + node.attrs.class : '') });
    el.dataset.index = i;
    if (opts.static) el.classList.add('static');
    if (sm.theme) applyTheme(el, model, sm.theme);
    const bg = h('div', { class: 'slide-bg' });
    if (node.attrs.bg) bg.style.background = node.attrs.bg;
    if (node.attrs['bg-image']) bg.style.background = `url("${resolveSrc(node.attrs['bg-image'], ctx)}") center/cover no-repeat`;
    el.append(bg);
    if (node.attrs.style) el.style.cssText += ';' + node.attrs.style;

    const inner = h('div', { class: 'slide-inner' });
    renderChildren(node, inner, ctx);

    if (layout === 'image-left' || layout === 'image-right') {
      const hero = [...inner.children].find(c => c.classList.contains('tp-img') || c.classList.contains('tp-video'));
      if (hero) {
        inner.removeChild(hero); hero.classList.add('hero');
        const rest = h('div', { class: 'rest' });
        while (inner.firstChild) rest.append(inner.firstChild);
        inner.append(hero, rest);
      }
    }
    // 파티클 캔버스
    if (ctx.fx) {
      const cv = h('canvas', { class: 'slide-fx' });
      cv.dataset.fx = ctx.fx.type; if (ctx.fx.count) cv.dataset.count = ctx.fx.count; if (ctx.fx.color) cv.dataset.color = ctx.fx.color;
      el.append(cv);
    }
    el.append(inner);
    // 마스터 슬라이드
    if (model.master && node.attrs.master !== 'none') {
      const mctx = Object.assign({}, ctx, { editable: false, static: true, maxStep: 0, stepSeq: 0, inherit: null });
      const m = h('div', { class: 'slide-master' });
      renderChildren(model.master, m, mctx);
      el.append(m);
    }
    // 푸터·번호
    const chromeOn = node.attrs.chrome !== 'off' && layout !== 'title' && layout !== 'blank';
    if (chromeOn && (model.meta.footer || model.meta.numbers)) {
      const ch = h('div', { class: 'slide-chrome' }, h('span', { class: 'foot' }, model.meta.footer || ''), h('span', { class: 'num' }, model.meta.numbers ? `${i + 1} / ${model.slides.length}` : ''));
      el.append(ch);
    }
    return { el, maxStep: ctx.maxStep, index: i };
  }

  // ───────────────────── 도움 기능 ─────────────────────
  // 화면에서 글자를 직접 고치기: contenteditable 연결
  function enableEditing(rootEl, onCommit) {
    rootEl.classList.add('tp-editing');
    rootEl.querySelectorAll('.tp-editable[data-s]').forEach(el => {
      let orig = '';
      el.setAttribute('contenteditable', 'plaintext-only');
      if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
      el.spellcheck = false;
      el.addEventListener('focus', () => { orig = el.textContent; });
      el.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.blur(); }
        else if (e.key === 'Escape') { e.preventDefault(); el.textContent = orig; el.blur(); }
      });
      el.addEventListener('keyup', e => e.stopPropagation());
      el.addEventListener('blur', () => {
        const t = el.textContent.replace(/\s*\n\s*/g, ' ').trim();
        if (t !== orig.trim() && t !== '') onCommit({ start: +el.dataset.s, end: +el.dataset.e, text: t });
      });
    });
  }

  // 차트·다이어그램을 실제 표시 크기에 맞게 다시 그림
  function layoutDynamic(scope) {
    scope.querySelectorAll('[data-dyn]').forEach(e => {
      const w = e.clientWidth, hh = e.clientHeight;
      if (w > 40 && hh > 40 && (Math.abs(w - (e.__w || 0)) > 2 || Math.abs(hh - (e.__h || 0)) > 2)) { e.__w = w; e.__h = hh; e.__dyn(w, hh); }
    });
  }

  // 숫자 카운트업
  function runCounters(scope, instant) {
    scope.querySelectorAll('.n[data-to]').forEach(n => {
      if (n.__ran && !instant) return;
      n.__ran = true;
      const to = parseFloat(n.dataset.to), dec = parseInt(n.dataset.dec) || 0;
      if (instant) { n.textContent = fmtNum(to, dec); return; }
      const t0 = performance.now(), dur = 1300;
      n.textContent = fmtNum(0, dec);
      const tick = now => {
        const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 4);
        n.textContent = fmtNum(to * e, dec);
        if (k < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  root.TrayRender = { buildModel, renderSlide, themeInfo, applyTheme, enableEditing, layoutDynamic, runCounters, resolveSrc };
})(typeof self !== 'undefined' ? self : this);
