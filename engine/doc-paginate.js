/*
 * TRAY Office · 코글 쪽 나누기 (측정 기반)
 *   - 오프스크린 측정 상자(쪽 본문 폭)에 블록을 넣어 실제 높이를 재고, 쪽 본문 높이를 넘으면 다음 쪽으로.
 *   - 문단: 줄 단위 분할 (고아/과부 최소 2줄)
 *   - 표: 행 단위 분할 + thead 반복, 목록: 항목 단위, 코드: 줄 단위
 *   - 각주: 그 쪽 아래에 모으고, 각주 높이만큼 본문 높이를 줄여 다시 계산 (최대 5회 수렴)
 *   - 목차·xref·{pages}: 2패스 (1패스에서 쪽 번호 수집 → 2패스에서 채움)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'), require('./doc-render.js'));
  else root.TrayDocPaginate = factory(root.TrayParser, root.TrayDocRender);
})(typeof self !== 'undefined' ? self : this, function (P, R) {
  'use strict';

  const isTrue = v => v != null && v !== 'false';
  const EPS = 0.6;

  // 블록 해시 캐시: 바뀌지 않은 블록은 다시 그리지도, 다시 재지도 않습니다.
  const RENDER_CACHE = new Map();
  let cacheHits = 0, cacheMiss = 0;
  function blockHash(model, b) {
    if (!b.node) return 'brk';
    const n = b.node;
    if (n.generated) return 'g:' + P.hash(P.serialize(n));
    if (typeof n.start === 'number' && model.source && n.start >= 0 && n.end <= model.source.length && n.end > n.start) {
      return 's:' + P.hash(model.source.slice(n.start, n.end));
    }
    return 'g:' + P.hash(P.serialize(n));
  }
  function cacheKey(model, b, opts, settings) {
    const theme = settings.theme + '|' + (model.themes && Object.keys(model.themes).join(','));
    return [theme, settings.orient, settings.size, settings.margin.top, settings.margin.left, settings.font,
      model.analysis.counts.footnotes, opts.base || '', opts.assets ? 'a' : '', b.kind, blockHash(model, b)].join('#');
  }

  function paperCss(settings, orient) {
    const w = Number(settings.paper.w), h = Number(settings.paper.h);
    const land = (orient || settings.orient) === 'landscape';
    return { w: land ? h : w, h: land ? w : h };
  }

  function measureBox(model, settings) {
    // 실제 쪽과 "똑같은" 구조(쪽 → 본문 영역)에서 재야 높이가 정확합니다.
    const paper = paperCss(settings);
    const m = settings.margin;
    const wrap = document.createElement('div');
    wrap.className = 'kg-page kg-doc static kg-measure-page';
    wrap.style.cssText = `position:absolute;left:-200000px;top:0;width:${paper.w}mm;height:${paper.h}mm;visibility:hidden;pointer-events:none;z-index:-1;overflow:visible;`;
    const body = document.createElement('div');
    body.className = 'kg-page-body';
    body.style.left = m.left + 'mm';
    body.style.top = m.top + 'mm';
    body.style.width = (paper.w - m.left - m.right) + 'mm';
    body.style.height = (paper.h - m.top - m.bottom) + 'mm';
    body.style.overflow = 'visible';
    wrap.append(body);
    document.body.append(wrap);
    // 마지막 자식은 :last-child 규칙으로 margin-bottom:0 이 되어 높이가 달라집니다.
    // 가짜 꼬리 요소를 두어 측정 대상이 항상 :last-child 가 아니게 합니다.
    const sentinel = document.createElement('div');
    sentinel.className = 'kg-block kg-sentinel';
    sentinel.style.height = '0';
    sentinel.style.margin = '0';
    sentinel.style.padding = '0';
    sentinel.style.border = '0';
    body.append(sentinel);
    body.__wrap = wrap;
    body.__sentinel = sentinel;
    return body;
  }

  function hOf(el) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const mb = parseFloat(cs.marginBottom) || 0;
    const mt = parseFloat(cs.marginTop) || 0;
    return r.height + mb + mt;
  }
  function measureIn(box, el) {
    if (box.__sentinel) box.insertBefore(el, box.__sentinel); else box.append(el);
    const h = hOf(el);
    el.remove();
    return h;
  }

  const clone = el => el.cloneNode(true);

  // ───────── 문단 줄 단위 분할 ─────────
  // 생성된 요소(각주 번호·xref 등)는 글자 수에서 제외하고, head/tail 어느 쪽에도 복제하지 않습니다.
  const isGen = node => {
    const p = node.nodeType === 1 ? node : node.parentNode;
    return !!(p && p.closest && p.closest('[data-gen="1"]'));
  };

  function collectTextNodes(el) {
    const out = [];
    (function walk(n) {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) { if (!isGen(c)) out.push(c); }
        else if (c.nodeType === 1) {
          if (c.getAttribute && c.getAttribute('data-gen') === '1') continue;
          walk(c);
        }
      }
    })(el);
    return out;
  }

  function charLen(el) {
    return collectTextNodes(el).reduce((s, t) => s + t.textContent.length, 0);
  }

  // el 을 복제해서 [start, end) 글자만 남긴 사본을 만듭니다.
  function sliceEl(el, start, end) {
    let pos = 0;
    const srcTotal = charLen(el);
    function walk(src, dst) {
      for (const c of src.childNodes) {
        if (c.nodeType === 3) {
          const s = pos, e = pos + c.textContent.length;
          pos = e;
          const from = Math.max(0, start - s), to = Math.min(c.textContent.length, end - s);
          if (to > from) dst.append(document.createTextNode(c.textContent.slice(from, to)));
        } else if (c.nodeType === 1) {
          if (c.getAttribute && c.getAttribute('data-gen') === '1') {
            // 각주 번호는 글자 수가 0인 표시이므로, 현재 위치가 범위 안이면 살립니다
            if (c.classList && c.classList.contains('kg-fnref') && pos >= start && (pos < end || (pos === srcTotal && end === srcTotal))) dst.append(c.cloneNode(true));
            continue;
          }
          const sub = c.cloneNode(false);
          walk(c, sub);
          // 내용이 비어도 br 은 유지
          if (sub.childNodes.length || c.tagName === 'BR') dst.append(sub);
        }
      }
    }
    const out = el.cloneNode(false);
    walk(el, out);
    return out;
  }

  // k 글자에서 자를 때의 높이
  function heightAt(box, el, k) {
    const part = sliceEl(el, 0, k);
    return measureIn(box, part);
  }

  function splitParagraph(box, el, avail) {
    const total = charLen(el);
    if (total < 2) return null;
    const cs = getComputedStyle(el);
    const mb = parseFloat(cs.marginBottom) || 0;
    const fullH = el.getBoundingClientRect().height;
    let lineH = parseFloat(cs.lineHeight);
    if (!lineH || isNaN(lineH)) lineH = parseFloat(cs.fontSize) * 1.6;
    const totalLines = Math.max(1, Math.round(fullH / lineH));
    if (totalLines <= 2) return null;                     // 2줄 이하면 쪼개지 않고 다음 쪽으로
    avail = avail - mb;
    if (avail < lineH * 2.2) return null;                  // 남은 공간이 2줄도 안 되면 넘김
    // 이진 탐색: avail 안에 들어오는 가장 큰 k
    let lo = 1, hi = total - 1, best = 0, bestH = 0;
    for (let iter = 0; iter < 14 && lo <= hi; iter++) {
      const mid = (lo + hi) >> 1;
      const hh = heightAt(box, el, mid);
      if (hh <= avail + EPS) { best = mid; bestH = hh; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (!best) return null;
    let headLines = Math.max(1, Math.round(bestH / lineH));
    // 고아/과부: 앞 2줄, 뒤 2줄 이상 남깁니다
    if (headLines < 2) return null;
    if (totalLines - headLines < 2) {
      // 한 줄을 뒤로 넘겨 뒤쪽에 2줄을 만듭니다
      const target = (totalLines - 2) * lineH;
      lo = 1; hi = best; let b2 = 0;
      for (let iter = 0; iter < 12 && lo <= hi; iter++) {
        const mid = (lo + hi) >> 1;
        const hh = heightAt(box, el, mid);
        if (hh <= target + EPS) { b2 = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (!b2) return null;
      best = b2; headLines = Math.max(2, Math.round(hOf(sliceEl(el, 0, best)) / lineH));
      if (headLines < 2) return null;
    }
    // 단어 중간에서 자르지 않기 (가능하면 공백 뒤로)
    const text = collectTextNodes(el).map(t => t.textContent).join('');
    let k = best;
    if (k < text.length) {
      const sp = text.lastIndexOf(' ', k);
      if (sp > k * 0.7 && k - sp < 40) k = sp + 1;
    }
    const head = sliceEl(el, 0, k);
    const tail = sliceEl(el, k, total);
    if (!head.textContent.trim() || !tail.textContent.trim()) return null;
    return { head, tail, headHeight: hOf(head) };
  }
  // ───────── 표 행 분할 ─────────
  function splitTable(box, el, avail) {
    const table = el.querySelector('table');
    if (!table) return null;
    const wrapHead = () => {
      const w = el.cloneNode(false);
      const capt = el.querySelector('.kg-cap');
      if (capt) w.append(capt.cloneNode(true));
      return w;
    };
    const thead = table.querySelector('thead');
    const tbody = table.querySelector('tbody') || table;
    const rows = [...tbody.children].filter(r => r.tagName === 'TR');
    if (rows.length < 2) return null;
    const tableTop = table.getBoundingClientRect().top;
    const theadH = thead ? thead.getBoundingClientRect().height : 0;
    const capH = (el.querySelector('.kg-cap') || { getBoundingClientRect: () => ({ height: 0 }) }).getBoundingClientRect().height + 2;
    // thead 를 붙인 표 사본을 만들어 행 수별 높이를 잽니다
    const makePart = (from, to, withThead) => {
      const w = wrapHead();
      const t = table.cloneNode(false);
      const cg = table.querySelector('colgroup');
      if (cg) t.append(cg.cloneNode(true));
      if (withThead && thead) t.append(thead.cloneNode(true));
      const body = document.createElement('tbody');
      for (let i = from; i < to; i++) body.append(rows[i].cloneNode(true));
      t.append(body);
      w.append(t);
      return w;
    };
    // 캡션은 첫 조각에만
    let best = 0;
    for (let n = 1; n <= rows.length - 1; n++) {
      const h = measureIn(box, makePart(0, n, true));
      if (h <= avail + EPS) best = n; else break;
    }
    if (!best) return null;
    const head = makePart(0, best, true);
    if (capH > 0 && el.querySelector('.kg-cap')) { /* wrapHead 가 이미 캡션 복사 */ }
    const tail = makePart(best, rows.length, true);
    // 첫 조각에만 캡션 유지, 뒷 조각은 캡션 제거
    const tcap = tail.querySelector('.kg-cap'); if (tcap) tcap.remove();
    return { head, tail, headHeight: hOf(head) };
  }

  // ───────── 목록 항목 분할 ─────────
  function splitList(box, el, avail) {
    const items = [...el.children].filter(c => c.classList && c.classList.contains('kg-li'));
    if (items.length < 2) return null;
    const makePart = (from, to) => {
      const n = el.cloneNode(false);
      for (let i = from; i < to; i++) n.append(items[i].cloneNode(true));
      return n;
    };
    let best = 0;
    for (let n = 1; n <= items.length - 1; n++) {
      if (measureIn(box, makePart(0, n)) <= avail + EPS) best = n; else break;
    }
    if (!best) return null;
    const head = makePart(0, best), tail = makePart(best, items.length);
    return { head, tail, headHeight: hOf(head) };
  }

  // ───────── 코드 줄 분할 ─────────
  function splitCode(box, el, avail) {
    const lines = [...el.querySelectorAll('.kg-code-line')];
    if (lines.length < 2) return null;
    const head0 = el.querySelector('.kg-code-head');
    const makePart = (from, to, withHead) => {
      const part = el.cloneNode(false);
      if (withHead && head0) part.append(head0.cloneNode(true));
      const pre = document.createElement('pre');
      pre.className = 'kg-code-body';
      if (!withHead) pre.style.paddingTop = '0';
      for (let i = from; i < to; i++) pre.append(lines[i].cloneNode(true));
      part.append(pre);
      return part;
    };
    const fits = n => measureIn(box, makePart(0, n, true)) <= avail + EPS;
    if (!fits(1)) return null;
    let lo = 1, hi = lines.length - 1, best = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (fits(mid)) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (best >= lines.length) return null;
    const head = makePart(0, best, true);
    const tail = makePart(best, lines.length, false);
    return { head, tail, headHeight: hOf(head) };
  }

  function splitBlock(box, b, avail) {
    // 쪼개기는 실제 레이아웃(줄 높이·줄 수)을 재야 하므로, 화면 밖 측정 상자에 붙여 놓고 합니다.
    const el = b.el;
    if (!el) return null;
    const attached = el.isConnected;
    if (!attached) box.append(el);
    try {
      const margin = parseFloat(getComputedStyle(el).marginBottom) || 0;
      const a = avail - margin;
      if (b.kind === 'p' && !b.unsplittable) return splitParagraph(box, el, a);
      if (b.kind === 'table') return splitTable(box, el, a);
      if (b.kind === 'list') return splitList(box, el, a);
      if (b.kind === 'code') return splitCode(box, el, a);
      return null;
    } finally {
      if (!attached) el.remove();
    }
  }

  // ───────── 각주 ─────────
  function footnoteEls(fns) {
    return fns.map(f => {
      const row = document.createElement('div');
      row.className = 'kg-fn';
      const n = document.createElement('span'); n.className = 'kg-fn-n'; n.textContent = f.n + ')';
      const t = document.createElement('span'); t.className = 'kg-fn-t';
      t.textContent = f.text;
      row.append(n, t);
      return row;
    });
  }
  function footnotesHeight(box, fns) {
    if (!fns.length) return 0;
    const wrap = document.createElement('div');
    wrap.className = 'kg-footnotes';
    wrap.style.position = 'static';
    wrap.style.paddingTop = '1.4mm';
    wrap.style.fontSize = '8.4pt';
    footnoteEls(fns).forEach(e => wrap.append(e));
    return measureIn(box, wrap);
  }

  // ───────── 쪽 만들기 ─────────
  function pageSkeleton(model, settings, no, total, opts) {
    const paper = paperCss(settings, opts.orient);
    const pg = document.createElement('div');
    pg.className = 'kg-page';
    pg.style.width = paper.w + 'mm';
    pg.style.height = paper.h + 'mm';
    pg.dataset.page = String(no == null ? '' : no);
    const m = settings.margin;
    const body = document.createElement('div');
    body.className = 'kg-page-body';
    body.style.left = m.left + 'mm';
    body.style.top = m.top + 'mm';
    body.style.width = (paper.w - m.left - m.right) + 'mm';
    body.style.height = (paper.h - m.top - m.bottom) + 'mm';
    pg.append(body);
    // 머리말
    const hd = R.hfText(model, 'header', no, total);
    if (hd) {
      const top = document.createElement('div');
      top.className = 'kg-hf kg-hf-top kg-doc';
      top.style.left = m.left + 'mm'; top.style.right = m.right + 'mm';
      top.style.top = Math.max(6, m.top * 0.42) + 'mm';
      top.append(hd);
      pg.append(top);
    }
    // 꼬리말 (+ 쪽 번호)
    const ft = R.hfText(model, 'footer', no, total);
    if (ft) {
      const bot = document.createElement('div');
      bot.className = 'kg-hf kg-hf-bottom kg-doc';
      bot.style.left = m.left + 'mm'; bot.style.right = m.right + 'mm';
      bot.style.bottom = Math.max(6, m.bottom * 0.34) + 'mm';
      bot.append(ft);
      pg.append(bot);
    } else if (no != null) {
      const pn = document.createElement('div');
      pn.className = 'kg-page-num kg-doc';
      pn.style.left = m.left + 'mm'; pn.style.right = m.right + 'mm';
      pn.style.bottom = Math.max(6, m.bottom * 0.34) + 'mm';
      pn.style.textAlign = 'center';
      pn.textContent = String(no);
      pg.append(pn);
    }
    return { pg, body };
  }

  /**
   * 쪽 나누기를 수행합니다.
   * @returns {pages, blocks, warnings, stats, total}
   */
  function waitImages(scope) {
    const imgs = [...scope.querySelectorAll('img')];
    if (!imgs.length) return Promise.resolve();
    return Promise.all(imgs.map(im => {
      if (im.complete && im.naturalWidth) return null;
      return new Promise(resolve => {
        let done = false;
        const fin = () => { if (!done) { done = true; resolve(); } };
        im.addEventListener('load', fin, { once: true });
        im.addEventListener('error', fin, { once: true });
        setTimeout(fin, 4000);
      });
    }));
  }

  async function paginateOnce(model, opts) {
    opts = opts || {};
    const settings = model.settings;
    const paper = paperCss(settings, opts.orient);
    const contentH = R.mm2px(paper.h - settings.margin.top - settings.margin.bottom);
    const contentW = paper.w - settings.margin.left - settings.margin.right;
    const box = measureBox(model, settings);
    const mwrap = box.__wrap;
    mwrap.dataset.theme = (R.themeVars(model, settings.theme).base);
    const vt = R.themeVars(model, settings.theme);
    for (const k in vt.vars) mwrap.style.setProperty(k, vt.vars[k]);
    if (settings.font === 'serif') mwrap.classList.add('kg-serif');

    const ctx = R.makeCtx(model, { base: opts.base, assets: opts.assets });
    const blocks = R.collectBlocks(model);
    const warnings = [];
    let msRender = 0;
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());

    // 1) 블록 렌더 + 측정 (블록 해시 캐시로 바뀐 부분만)
    const fresh = [];
    for (const b of blocks) {
      if (b.kind === 'cover') { b.el = null; b.height = contentH; b.unsplittable = true; continue; }
      if (b.kind === 'pagebreak') { b.height = 0; continue; }
      const key = cacheKey(model, b, opts, settings);
      b._ck = key;
      const hit = RENDER_CACHE.get(key);
      if (hit) {
        b.el = hit.el.cloneNode(true);
        b.height = hit.height;
        b.footnotes = hit.footnotes.map(f => ({ n: f.n, node: f.node, text: f.text }));
        b.measured = true; b.fromCache = true;
        cacheHits++;
        continue;
      }
      cacheMiss++;
      ctx.footnotes = [];
      let el;
      try { el = R.renderBlock(b, ctx); }
      catch (e) { el = document.createElement('div'); el.className = 'kg-block kg-warnbox'; el.textContent = '이 블록을 그리지 못했습니다: ' + e.message; }
      b.el = el;
      b.footnotes = ctx.footnotes.slice();
      if (box.__sentinel) box.insertBefore(el, box.__sentinel); else box.append(el);
      fresh.push(b);
    }
    for (const b of fresh) { b.height = Math.ceil(hOf(b.el)); b.measured = true; }
    // 이미지가 모두 로드된 뒤에 높이를 재야 쪽 넘침이 생기지 않습니다
    await waitImages(box);
    R.layoutDynamic(box);
    // 차트는 컨테이너 폭을 알아야 다시 그려지므로 한 번 더
    R.layoutDynamic(box);
    const all = [...box.children];
    all.forEach(el => { if (el.__needLayout) { R.layoutDynamic(el.parentElement || box); } });
    // 다시 높이 (차트 레이아웃 후) — 이번에 새로 그린 블록만
    fresh.forEach(b => { if (b.el && b.kind !== 'pagebreak') b.height = Math.ceil(hOf(b.el)); });
    // 캐시에 저장
    if (RENDER_CACHE.size > 600) RENDER_CACHE.clear();
    fresh.forEach(b => {
      if (!b._ck) return;
      RENDER_CACHE.set(b._ck, { el: b.el.cloneNode(true), height: b.height, footnotes: b.footnotes.map(f => ({ n: f.n, node: f.node, text: f.text })) });
    });

    // 2) 배치
    const pages = [];
    const total = opts.totalHint || 0;
    let queue = blocks.slice();
    let i = 0;
    let no = settings.startpage - 1;
    let guard = 0;
    while (i < queue.length) {
      if (guard++ > 2000) { warnings.push({ type: 'runaway', message: '쪽 나누기가 끝나지 않아 중단했습니다.' }); break; }
      // 표지
      if (queue[i].kind === 'cover') {
        const cover = R.renderCover(model, ctx);
        pages.push({ el: cover, body: cover.querySelector('.kg-page-body'), no: null, cover: true, blocks: [queue[i]] });
        i++;
        continue;
      }
      // 강제/빈 쪽 건너뛰기
      while (i < queue.length && queue[i].kind === 'pagebreak') i++;
      if (i >= queue.length) break;
      no++;
      // 각주 수렴 + 실제 렌더 넘침 보정
      const state = { queue: queue.slice() };
      let fnH = 0, placed = null, adjust = 0, sk = null, over = 0;
      for (let attempt = 0; attempt < 6; attempt++) {
        state.queue = queue.slice();                     // 실패한 시도의 분할을 되돌립니다
        placed = placeFrom(state, i, contentH - fnH - adjust, box);
        const need = footnotesHeight(box, placed.footnotes);
        sk = pageSkeleton(model, settings, no, total, opts);
        sk.body.style.height = R.px2mm(contentH - fnH) + 'mm';
        placed.list.forEach(item => sk.body.append(item.el));
        over = sk.body.scrollHeight - sk.body.clientHeight;
        const fnOk = Math.abs(need - fnH) <= 0.8;
        const needMore = over > 2 && placed.list.some(x => x.partial);
        if (!needMore && (fnOk || attempt >= 4)) { fnH = need; break; }
        if (needMore) adjust += over + 2;
        if (!fnOk) fnH = need;
      }
      queue = state.queue;
      if (!placed || !placed.list.length) {
        // 안전장치: 블록 하나는 무조건 진행
        placed = { list: [{ block: queue[i], el: clone(queue[i].el), partial: false }], next: i + 1, footnotes: queue[i].footnotes || [], used: queue[i].height };
        warnings.push({ type: 'overflow', message: `쪽 ${no}: "${firstText(queue[i])}" 블록이 한 쪽보다 커서 넘치게 배치했습니다.` });
        sk = pageSkeleton(model, settings, no, total, opts);
        sk.body.append(placed.list[0].el);
      }
      if (over > 2) warnings.push({ type: 'overflow-block', message: `쪽 ${no}: 내용이 본문 높이를 ${Math.round(over)}px 넘칩니다 (쪼갤 수 없는 블록).` });
      placed.list.forEach(item => { item.block.placed = true; });
      // 각주
      if (placed.footnotes.length) {
        const fw = document.createElement('div');
        fw.className = 'kg-footnotes kg-doc';
        const m = settings.margin;
        fw.style.left = m.left + 'mm'; fw.style.right = m.right + 'mm';
        const hasFooter = !!model.hf.footer;
        fw.style.bottom = (m.bottom * (hasFooter ? 0.34 : 0) + Math.max(6, m.bottom * 0.34)) + 'mm';
        fw.style.position = 'absolute';
        footnoteEls(placed.footnotes).forEach(e => fw.append(e));
        sk.pg.append(fw);
      }
      const pageObj = { el: sk.pg, body: sk.body, no, blocks: placed.list.map(x => x.block), footnotes: placed.footnotes, used: placed.used, over: Math.max(0, over) };
      pages.push(pageObj);
      // 쪽 번호 기록
      placed.list.forEach(item => recordPage(model, item.block, no));
      i = placed.next;
    }
    // 목차 쪽 번호 채우기
    fillToc(pages, model);
    // xref 쪽 번호
    fillXrefPages(pages, model);
    if (box.__wrap && box.__wrap.parentNode) box.__wrap.remove();
    const t1 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    return { pages, blocks, warnings, stats: { ms: t1 - t0, blocks: blocks.length, cacheHits, cacheMiss, rendered: fresh.length }, total: pages.filter(p => !p.cover).length, settings, paper };
  }

  function firstText(b) {
    if (!b.el) return b.kind;
    return (b.el.textContent || '').trim().slice(0, 24) || b.kind;
  }

  function placeFrom(state, start, avail, box) {
    const q = state.queue;
    const out = [];
    let used = 0, i = start, fns = [];
    avail = avail - 3;                     // 서브픽셀 반올림 여유
    while (i < q.length) {
      const b = q[i];
      if (b.kind === 'pagebreak') { if (out.length) { i++; break; } i++; continue; }
      if (b.breakBefore && out.length) break;
      // 제목은 다음 내용과 붙여 둡니다 (최소 2줄)
      if (b.keepWithNext && i + 1 < q.length && out.length) {
        const nxt = q[i + 1];
        const nextMin = Math.min(nxt.height || 0, 26);
        if (used + b.height + nextMin > avail + EPS) break;
      }
      if (used + b.height <= avail + EPS) {
        out.push({ block: b, el: clone(b.el), partial: false });
        used += b.height;
        fns.push(...(b.footnotes || []));
        i++;
        continue;
      }
      // 안 들어감 → 쪼개기 시도
      const remain = avail - used;
      const sp = (b.unsplittable) ? null : splitBlock(box, b, remain);
      if (sp) {
        // head 에 남은 각주만 이 쪽으로
        const nums = new Set([...sp.head.querySelectorAll('[data-fn]')].map(e => +e.getAttribute('data-fn')));
        const headFns = (b.footnotes || []).filter(f => nums.has(f.n));
        const tailBlock = Object.assign({}, b, {
          el: sp.tail, height: Math.ceil(measureIn(box, sp.tail.cloneNode(true))), cont: true,
          footnotes: (b.footnotes || []).filter(f => !nums.has(f.n)),
        });
        q[i] = tailBlock;                       // 이 쪽이 끝나면 같은 자리에서 tail 부터
        out.push({ block: b, el: sp.head, partial: true });
        fns.push(...headFns);
        used = avail + 1;
        break;
      }
      if (!out.length) {
        // 새 쪽에서도 안 들어감 → 넘침 허용
        out.push({ block: b, el: clone(b.el), partial: false });
        used += b.height;
        fns.push(...(b.footnotes || []));
        i++;
        break;
      }
      break;
    }
    return { list: out, next: i, footnotes: fns, used };
  }

  function recordPage(model, block, no) {
    const n = block.node;
    if (!n) return;
    if (block.kind === 'toc-entry') return;      // 목차 항목은 제목의 "위치"가 아닙니다
    if (n._level) { const e = model.analysis.headings.find(x => x.node === n); if (e && e.page == null) e.page = no; }
    if (n._num) {
      const e = model.analysis.figures.find(x => x.node === n) || model.analysis.tables.find(x => x.node === n);
      if (e && e.page == null) e.page = no;
    }
    if (block.kind === 'appendix-head') {
      const e = model.analysis.headings.find(x => x.node === n);
      if (e && e.page == null) e.page = no;
    }
  }

  function fillToc(pages, model) {
    const byId = model.analysis.byId;
    pages.forEach(p => {
      p.el.querySelectorAll('.kg-toc-page').forEach(sp => {
        const id = sp.getAttribute('data-to');
        const info = id ? byId.get(id) : null;
        const e = info && info.entry;
        sp.textContent = e && e.page != null ? String(e.page) : '';
      });
    });
  }
  function fillXrefPages(pages, model) {
    pages.forEach(p => {
      p.el.querySelectorAll('.kg-xref[data-page="1"]').forEach(el => {
        const info = model.analysis.byId.get(el.getAttribute('data-to'));
        if (info && info.entry && info.entry.page != null) el.textContent += `, ${info.entry.page}쪽`;
      });
    });
  }

  /**
   * 2패스 쪽 나누기: 쪽 수({pages})가 바뀌면 다시 계산합니다.
   */
  async function paginate(model, opts) {
    opts = opts || {};
    let prev = null, result = null;
    for (let pass = 0; pass < 3; pass++) {
      result = await paginateOnce(model, Object.assign({}, opts, { totalHint: prev ? prev.total : 0 }));
      if (prev && Math.abs(result.total - prev.total) <= 0) break;
      if (!prev && result.total === result.pages.filter(p => !p.cover).length) {
        // 첫 패스에서 쪽 수가 확정되었으면 한 번 더 채워 넣고 끝냅니다
        prev = result;
        continue;
      }
      prev = result;
    }
    return result;
  }

  /** 쪽들을 화면에 붙입니다 */
  function mount(result, host, opts) {
    opts = opts || {};
    host.replaceChildren();
    const wrap = document.createElement('div');
    wrap.className = 'kg-pages kg-doc static';
    if (opts.flow) wrap.classList.add('kg-flow-wrap');
    const themeName = (opts.theme) || result.settings.theme;
    result.pages.forEach(p => {
      const clonePage = p.el.cloneNode(true);
      R.applyTheme(clonePage, { settings: result.settings, themes: opts.themes || {} }, themeName);
      if (p.cover) clonePage.classList.add('kg-cover-page');
      wrap.append(clonePage);
    });
    host.append(wrap);
    // 붙인 뒤 차트 다시 그리기
    wrap.querySelectorAll('.kg-chart').forEach(c => R.layoutDynamic(c));
    return wrap;
  }

  return { paginate, paginateOnce, mount, splitParagraph, splitTable, splitList, splitCode, paperCss, measureBox };
});
