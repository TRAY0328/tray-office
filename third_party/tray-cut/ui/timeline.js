'use strict';
/* 멀티트랙 타임라인: 가상화 렌더 · 드래그 이동 · 양끝 트림 · 분할 · 스냅 · 파형 · 썸네일 */
(() => {
  const TC = window.TC;
  const H = { video: 64, overlay: 44, audio: 50 };
  const waveCache = new Map();
  const thumbCache = new Set();

  const T = TC.timeline = {
    lanes: [], scroll: null, inner: null, lanesEl: null, headsEl: null, ruler: null,
    drag: null, hover: null, lastRender: 0, raf: 0, rendered: 0
  };

  const pps = () => TC.S.zoom;
  const laneOf = id => T.lanes.find(l => l.id === id);

  function buildLanes() {
    const m = TC.S.model; if (!m) return [];
    const out = [];
    const vids = m.tracks.filter(t => t.type === 'video');
    const ovs = m.tracks.filter(t => t.type === 'overlay');
    const auds = m.tracks.filter(t => t.type === 'audio');
    for (const t of vids) out.push({ id: t.id, type: 'video', model: t, h: H.video });
    if (!ovs.length) out.push({ id: 'V2', type: 'overlay', model: null, h: H.overlay, virtual: true });
    for (const t of ovs) out.push({ id: t.id, type: 'overlay', model: t, h: H.overlay });
    if (!auds.length) out.push({ id: 'A1', type: 'audio', model: null, h: H.audio, virtual: true });
    for (const t of auds) out.push({ id: t.id, type: 'audio', model: t, h: H.audio });
    if (auds.length < 2) out.push({ id: 'A2', type: 'audio', model: null, h: H.audio, virtual: true });
    return out;
  }

  function laneTop(lane) { let y = 0; for (const l of T.lanes) { if (l === lane) return y; y += l.h + 1; } return y; }
  function totalH() { return T.lanes.reduce((a, l) => a + l.h + 1, 0); }

  T.init = () => {
    T.scroll = document.getElementById('tl-scroll');
    T.inner = document.getElementById('tl-inner');
    T.lanesEl = document.getElementById('lanes');
    T.headsEl = document.getElementById('tl-heads');
    T.ruler = document.getElementById('ruler');
    T.scroll.addEventListener('scroll', () => { TC.S.scrollLeft = T.scroll.scrollLeft; schedule(); }, { passive: true });
    document.getElementById('zoom').addEventListener('input', e => { T.zoomTo(Number(e.target.value)); });
    document.getElementById('btn-zoom-in').onclick = () => T.zoomTo(pps() * 1.35);
    document.getElementById('btn-zoom-out').onclick = () => T.zoomTo(pps() / 1.35);
    document.getElementById('btn-zoom-fit').onclick = () => T.zoomFit();
    document.getElementById('tool-select').onclick = () => setTool('select');
    document.getElementById('tool-blade').onclick = () => setTool('blade');
    document.getElementById('btn-split').onclick = () => T.splitAtPlayhead();
    document.getElementById('btn-del').onclick = () => T.deleteSelected();
    document.getElementById('btn-mark-in').onclick = () => setMark('in');
    document.getElementById('btn-mark-out').onclick = () => setMark('out');
    document.getElementById('btn-clear-range').onclick = () => { TC.S.inPoint = null; TC.S.outPoint = null; drawRange(); };
    new ResizeObserver(() => schedule(true)).observe(T.scroll);
    T.ruler.addEventListener('pointerdown', e => {
      const r = T.ruler.getBoundingClientRect();
      TC.seek((e.clientX - r.left + T.scroll.scrollLeft) / pps());
    });
    T.lanesEl.addEventListener('pointerdown', e => onPointerDown(e));
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  };

  function setTool(t) {
    TC.S.tool = t;
    document.getElementById('tool-select').classList.toggle('on', t === 'select');
    document.getElementById('tool-blade').classList.toggle('on', t === 'blade');
  }

  function setMark(which) {
    const t = TC.S.playhead;
    if (which === 'out' && TC.S.inPoint !== null && t <= TC.S.inPoint) TC.S.inPoint = null;
    TC.S[which === 'in' ? 'inPoint' : 'outPoint'] = t;
    if (TC.S.inPoint !== null && TC.S.outPoint !== null && TC.S.outPoint < TC.S.inPoint) TC.S.outPoint = null;
    drawRange(); TC.toast((which === 'in' ? '인' : '아웃') + ' ' + TC.tc(t, TC.fps()));
  }
  function drawRange() {
    const box = document.getElementById('range-box'); const S = TC.S;
    if (S.inPoint === null && S.outPoint === null) { box.hidden = true; return; }
    const a = S.inPoint ?? 0, b = S.outPoint ?? TC.duration();
    box.hidden = false;
    box.style.left = (a * pps()) + 'px';
    box.style.width = Math.max(2, (b - a) * pps()) + 'px';
  }

  T.render = (force) => {
    const S = TC.S, m = S.model;
    if (!m) { T.lanesEl.innerHTML = ''; T.headsEl.innerHTML = ''; return; }
    const laneList = buildLanes();
    const sameLanes = T.lanes.length === laneList.length && T.lanes.every((l, i) => l.id === laneList[i].id && l.h === laneList[i].h);
    T.lanes = laneList;
    const dur = Math.max(S.duration || 0, 1);
    const width = Math.max(T.scroll.clientWidth, dur * pps() + 60);
    T.inner.style.width = width + 'px';
    T.inner.style.height = (26 + totalH() + 6) + 'px';
    if (!sameLanes || force) {
      T.headsEl.innerHTML = '';
      T.headsEl.style.paddingTop = '26px';
      for (const l of T.lanes) {
        const head = document.createElement('div');
        head.className = 'head' + (l.model && l.model.muted ? ' muted-track' : '') + (l.model && l.model.locked ? ' locked-track' : '');
        head.style.height = l.h + 'px';
        const label = l.model ? (l.model.label || l.id) : l.id;
        head.innerHTML = `<b>${TC.esc(label)}</b><small>${l.type === 'video' ? '본편' : l.type === 'overlay' ? '오버레이' : '오디오'}</small>`;
        if (l.model) {
          const btns = document.createElement('div'); btns.className = 'hbtns';
          const bm = document.createElement('button'); bm.innerHTML = '<svg class="ic" style="width:10px;height:10px"><use href="#i-' + (l.model.muted ? 'mute' : 'volume') + '"/></svg>'; bm.title = '음소거'; bm.className = l.model.muted ? 'on' : '';
          bm.onclick = () => patchTrack(l, { muted: l.model.muted ? null : 'true' });
          const bl = document.createElement('button'); bl.innerHTML = '<svg class="ic" style="width:10px;height:10px"><use href="#i-' + (l.model.locked ? 'lock' : 'unlock') + '"/></svg>'; bl.title = '잠금'; bl.className = l.model.locked ? 'on' : '';
          bl.onclick = () => patchTrack(l, { locked: l.model.locked ? null : 'true' });
          btns.append(bm, bl); head.appendChild(btns);
        } else {
          const add = document.createElement('button'); add.textContent = '+'; add.title = '이 트랙 만들기'; add.style.fontSize = '10px'; add.style.padding = '0 5px';
          add.onclick = async () => { try { await TC.cmd('track add', { project: TC.S.name, id: l.id, type: l.type }); await TC.reload(true); TC.toast(l.id + ' 트랙을 만들었습니다'); } catch (e) { TC.toast(e.message, true); } };
          head.appendChild(add);
        }
        T.headsEl.appendChild(head);
      }
    }
    // 레인 배경
    T.lanesEl.innerHTML = '';
    for (const l of T.lanes) {
      const d = document.createElement('div');
      d.className = 'lane ' + l.type + (l.model && l.model.locked ? ' locked' : '') + (l.virtual ? ' empty-lane' : '');
      d.style.top = laneTop(l) + 'px'; d.style.height = l.h + 'px';
      d.dataset.track = l.id;
      T.lanesEl.appendChild(d);
    }
    drawRuler();
    paintItems();
    drawRange();
    T.placePlayhead(S.playhead);
    document.getElementById('tl-stats').textContent = `${T.lanes.length}트랙 · ${(m ? m.tracks.reduce((a, t) => a + t.items.length, 0) : 0)}항목 · ${TC.tcShort(dur)}`;
  };

  function patchTrack(l, attrs) {
    let src = TC.S.source;
    for (const [k, v] of Object.entries(attrs)) src = TC.patch.setAttr(src, trackPseudo(l), k, v);
    TC.patch.commit(src, { label: '트랙 설정' });
  }
  function trackPseudo(l) {
    const sp = { line: l.model.line, start: 0, end: 0 };
    // 트랙 노드의 openSpan/attrSpans 는 모델에 없으므로 소스에서 태그를 찾아 위치를 계산
    const lines = TC.S.source.split('\n');
    const lineText = lines[sp.line - 1] || '';
    const tagStart = lineText.indexOf('<track');
    const openEnd = lineText.indexOf('>', tagStart);
    const absOpen = TC.patch.lineStarts(TC.S.source)[sp.line - 1] + openEnd;
    const attrSpans = {};
    const re = /([\w-]+)\s*=\s*"([^"]*)"/g; let mm;
    while ((mm = re.exec(lineText.slice(0, openEnd)))) {
      const vStart = TC.patch.lineStarts(TC.S.source)[sp.line - 1] + mm.index + mm[0].indexOf('"') + 1;
      const a = vStart - TC.patch.lineStarts(TC.S.source)[sp.line - 1];
      attrSpans[mm[1]] = { line: sp.line, start: a, end: a + mm[2].length };
    }
    return { openSpan: { line: sp.line, start: openEnd, end: openEnd }, attrSpans, _absOpen: absOpen };
  }

  function drawRuler() {
    const S = TC.S; const c = T.ruler; const dpr = window.devicePixelRatio || 1;
    const w = Math.max(T.scroll.clientWidth, T.inner.clientWidth);
    c.width = Math.round(w * dpr); c.height = Math.round(26 * dpr);
    c.style.width = w + 'px'; c.style.height = '26px';
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, 26);
    g.fillStyle = '#12151c'; g.fillRect(0, 0, w, 26);
    const steps = [1 / 30, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
    const step = steps.find(s => s * pps() >= 64) || 3600;
    const t0 = 0, t1 = w / pps();
    g.strokeStyle = '#242a37'; g.fillStyle = '#7c869b'; g.font = '10px ui-monospace,monospace'; g.textBaseline = 'middle';
    for (let t = Math.floor(t0 / step) * step; t <= t1; t += step) {
      const x = Math.round(t * pps()) + 0.5;
      g.beginPath(); g.moveTo(x, 18); g.lineTo(x, 26); g.stroke();
      g.fillText(TC.tcShort(t, step < 1 ? 2 : 0), x + 4, 11);
      const sub = step / 5;
      g.strokeStyle = '#1b202b';
      for (let k = 1; k < 5; k++) { const xs = Math.round((t + sub * k) * pps()) + 0.5; g.beginPath(); g.moveTo(xs, 22); g.lineTo(xs, 26); g.stroke(); }
      g.strokeStyle = '#242a37';
    }
    // 마커
    for (const mk of (S.model.markers || [])) {
      const x = mk.at * pps();
      if (x < -10 || x > w + 10) continue;
      g.fillStyle = mk.status === 'done' ? '#3b6b55' : '#f5a524';
      g.beginPath(); g.moveTo(x, 2); g.lineTo(x + 7, 2); g.lineTo(x + 3.5, 8); g.closePath(); g.fill();
    }
    // 인/아웃
    const drawMark = (t, color) => { if (t === null || t === undefined) return; const x = Math.round(t * pps()) + 0.5; g.strokeStyle = color; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 26); g.stroke(); };
    drawMark(S.inPoint, '#22d3ee'); drawMark(S.outPoint, '#22d3ee');
  }

  function schedule(force) { if (T.raf) return; T.raf = requestAnimationFrame(() => { T.raf = 0; if (force) T.render(true); else paintItems(); }); }

  function visibleRange() {
    const x0 = T.scroll.scrollLeft - 400, x1 = T.scroll.scrollLeft + T.scroll.clientWidth + 400;
    return [Math.max(0, x0 / pps()), x1 / pps()];
  }

  function paintItems() {
    const S = TC.S, m = S.model; if (!m) return;
    const [t0, t1] = visibleRange();
    let html = ''; let n = 0;
    for (const l of T.lanes) {
      const top = laneTop(l);
      if (l.virtual) continue;
      for (const it of l.model.items) {
        const a = it.start, b = it.start + Math.max(it.dur, 0.0001);
        if (b < t0 || a > t1) continue;
        n++;
        const sel = S.sel && S.sel.trackId === l.id && S.sel.index === it.index;
        const left = a * pps(), w = Math.max(2, it.dur * pps());
        const strip = it.kind === 'watermark' || it.kind === 'transition';
        const hh = it.kind === 'transition' ? Math.max(10, Math.round(l.h * 0.32)) : strip ? 12 : l.h - 10;
        const tt = it.kind === 'transition' ? Math.round((l.h - hh) / 2) : strip ? l.h - 16 : 5;
        const kindCls = 'kind-' + it.kind;
        const title = labelOf(it);
        let inner = `<div class="ctitle">${TC.esc(title)}</div>`;
        if (!strip) {
          if (l.type === 'audio' || it.kind === 'audio' || it.kind === 'sfx') inner += `<canvas class="wave"></canvas>`;
          else if ((it.kind === 'clip' || it.kind === 'scene') && w > 60) inner += `<div class="cthumb"></div>`;
          if (l.type === 'video' || it.kind !== 'gap') inner += `<div class="handle l"></div><div class="handle r"></div>`;
        }
        html += `<div class="clip ${kindCls}${sel ? ' sel' : ''}" data-track="${TC.esc(l.id)}" data-index="${it.index}" style="left:${left}px;width:${w}px;top:${top + tt}px;height:${hh}px;z-index:${strip ? 1 : 2}" title="${TC.esc(title + ' · ' + TC.tcShort(it.start) + ' +' + it.dur.toFixed(2) + 's')}">${inner}</div>`;
      }
    }
    // 마커 DOM
    for (const mk of (m.markers || [])) {
      if (mk.at < t0 || mk.at > t1) continue;
      html += `<div class="marker" style="left:${mk.at * pps()}px" title="${TC.esc(mk.text)}"></div>`;
    }
    T.lanesEl.innerHTML = html;
    T.lanesEl.dataset.rendered = n; T.rendered = n;
    // 파형/썸네일(보이는 것만)
    for (const el of T.lanesEl.querySelectorAll('.clip')) {
      const lane = laneOf(el.dataset.track); if (!lane || !lane.model) continue;
      const it = lane.model.items.find(i => i.index === Number(el.dataset.index)); if (!it) continue;
      const cv = el.querySelector('canvas.wave');
      if (cv) drawWave(cv, it, el.clientWidth);
			const th = el.querySelector('.cthumb');
      if (th) fillThumbs(th, it, el.clientWidth);
    }
  }

  function labelOf(it) {
    if (it.kind === 'transition') return it.attrs.type || '전환';
    if (it.kind === 'gap') return '빈 구간';
    if (it.kind === 'title') return '“' + (it.text || it.label || '').slice(0, 40) + '”';
    if (it.kind === 'chart') return (it.attrs.title || '차트') + (it.attrs.type ? ' · ' + it.attrs.type : '');
    if (it.kind === 'slides') return '슬라이드';
    return it.label || it.kind;
  }

  async function drawWave(cv, it, width) {
    if (!it.src || width < 8) return;
    const key = `${it.src}|${(it.srcIn || 0).toFixed(2)}|${(it.dur || 0).toFixed(2)}`;
    let peaks = waveCache.get(key);
    if (!peaks) {
      try {
        const from = it.srcIn || 0, to = from + (it.dur || 0);
        const r = await TC.api('GET', `/api/waveform/${encodeURIComponent(TC.S.name)}?src=${encodeURIComponent(it.src)}&buckets=600&from=${from}&to=${to}`);
        peaks = r.peaks || []; waveCache.set(key, peaks);
      } catch (_) { peaks = []; }
    }
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(10, Math.min(3000, Math.round(width))), h = Math.max(8, Math.round(cv.clientHeight || 18));
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(52,211,153,.55)';
    const n = peaks.length || 0;
    if (!n) return;
    for (let x = 0; x < w; x++) {
      const v = peaks[Math.min(n - 1, Math.floor(x / w * n))] || 0;
      const bh = Math.max(1, v * h * 0.92);
      g.fillRect(x, (h - bh) / 2, 1, bh);
    }
  }
  function fillThumbs(box, it, width) {
    if (box.childElementCount) return;
    const count = width > 220 ? 3 : width > 90 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const at = (it.srcIn || 0) + (it.dur || 0) * (count === 1 ? 0.5 : i / (count - 1));
      const img = document.createElement('img');
      img.loading = 'lazy'; img.src = TC.thumbUrl(it.src, at, 120);
      img.onerror = () => { img.remove(); };
      box.appendChild(img);
    }
  }

  /* ── 상호작용 ── */
  function timeAtEvent(e) {
    const r = T.scroll.getBoundingClientRect();
    return Math.max(0, (e.clientX - r.left + T.scroll.scrollLeft) / pps());
  }
  function snapTime(t, ignore) {
    const cands = [0, TC.S.playhead];
    if (TC.S.inPoint !== null) cands.push(TC.S.inPoint);
    if (TC.S.outPoint !== null) cands.push(TC.S.outPoint);
    for (const { item } of TC.allItems()) {
      if (ignore && ignore.includes(item.uid)) continue;
      cands.push(item.start, item.start + item.dur);
    }
    for (const mk of (TC.S.model.markers || [])) cands.push(mk.at);
    const tol = 8 / pps();
    let best = t, dist = tol;
    for (const c of cands) { const d = Math.abs(c - t); if (d < dist) { dist = d; best = c; } }
    return best;
  }
  function onPointerDown(e) {
    if (e.button !== 0) return;
    const clipEl = e.target.closest('.clip');
    const t = timeAtEvent(e);
    if (!clipEl) {
      // 빈 곳: 선택 해제 + 재생헤드 이동
      if (TC.S.sel) { TC.S.sel = null; paintItems(); TC.inspector.render(); }
      TC.seek(snapTime(t));
      return;
    }
    const lane = laneOf(clipEl.dataset.track);
    const it = lane.model.items.find(i => i.index === Number(clipEl.dataset.index));
    if (!it) return;
    TC.select({ trackId: lane.id, index: it.index });
    TC.seek(t);
    if (TC.S.tool === 'blade') { T.splitAtPlayhead(it); return; }
    if (lane.model.locked) { TC.toast('잠긴 트랙입니다', true); return; }
    // 선택하면 타임라인이 다시 그려져 원래 요소가 사라진다 → 새 요소를 잡는다
    const el = T.lanesEl.querySelector(`.clip[data-track="${lane.id}"][data-index="${it.index}"]`) || clipEl;
    const rect = el.getBoundingClientRect();
    const edge = e.clientX - rect.left < 7 ? 'l' : rect.right - e.clientX < 7 ? 'r' : 'm';
    T.drag = { lane, item: it, mode: edge, startX: e.clientX, origStart: it.start, origDur: it.dur, origIn: it.srcIn || 0, moved: false, el, ghostStart: it.start, ghostDur: it.dur };
    e.preventDefault();
  }
  function onPointerMove(e) {
    const d = T.drag; if (!d) return;
    const dt = (e.clientX - d.startX) / pps();
    if (Math.abs(e.clientX - d.startX) > 2) d.moved = true;
    const fps = TC.fps();
    let ns = d.origStart, nd = d.origDur;
    if (d.mode === 'm') {
      ns = Math.max(0, snapTime(d.origStart + dt, [d.item.uid]));
      if (d.lane.type === 'video') {
        // V1 은 순차 배치: 위치 대신 순서 변경 힌트만 (드롭에서 처리)
        d.ghostStart = d.origStart;
      } else d.ghostStart = Math.round(ns * fps) / fps;
    } else if (d.mode === 'r') {
      if (d.lane.type === 'video' || d.item.kind === 'audio' || d.item.kind === 'sfx') {
        nd = Math.max(0.05, d.origDur + dt);
        if (d.item.kind === 'audio' && d.item.attrs.out === undefined) nd = Math.min(nd, Math.max(0.05, (TC.mediaById(d.item.src)?.duration || 1e9) - d.origIn));
      } else nd = Math.max(0.05, d.origDur + dt);
      d.ghostDur = Math.round(nd * fps) / fps;
    } else if (d.mode === 'l') {
      if (d.lane.type === 'video') {
        const dIn = Math.max(-d.origIn, Math.min(d.origDur - 0.05, dt));
        d.ghostStart = Math.round((d.origStart + dIn) * fps) / fps;
        d.ghostDur = Math.round((d.origDur - dIn) * fps) / fps;
        d.dIn = dIn;
      } else {
        const ns2 = Math.max(0, snapTime(d.origStart + dt, [d.item.uid]));
        d.ghostStart = Math.round(ns2 * fps) / fps;
        d.ghostDur = Math.max(0.05, Math.round((d.origDur - (ns2 - d.origStart)) * fps) / fps);
      }
    }
    d.el.style.left = (d.ghostStart * pps()) + 'px';
    d.el.style.width = Math.max(2, d.ghostDur * pps()) + 'px';
    d.el.style.opacity = '0.85';
    // 재생헤드/스냅 가이드
    TC.seek(TC.S.playhead, true);
  }
  async function onPointerUp() {
    const d = T.drag; if (!d) return;
    T.drag = null;
    const it = d.item;
    if (!d.moved) { T.render(); return; }
    let src = TC.S.source;
    const fps = TC.fps();
    const fmt = x => String(Number(x.toFixed(3)));
    if (d.mode === 'r') {
      const newOut = d.origIn + d.ghostDur * (it.attrs.speed ? Number(it.attrs.speed) : 1);
      if (d.lane.type === 'video' || it.kind === 'audio' || it.kind === 'sfx') src = TC.patch.setAttr(src, it, 'out', fmt(newOut));
      else src = TC.patch.setAttr(src, it, 'dur', fmt(d.ghostDur));
    } else if (d.mode === 'l') {
      if (d.lane.type === 'video') src = TC.patch.setAttr(src, it, 'in', fmt(Math.max(0, d.origIn + d.dIn)));
      else { src = TC.patch.setAttr(src, it, 'at', fmt(Math.max(0, d.ghostStart))); if (it.attrs.dur !== undefined) src = TC.patch.setAttr(src, it, 'dur', fmt(d.ghostDur)); }
    } else {
      if (d.lane.type === 'video') {
        // V1 순서 변경: 마우스 x 로 대상 인덱스 계산
        const items = d.lane.model.items.filter(i => i.kind !== 'transition');
        const target = timeAtEvent({ clientX: d.startX + (d.ghostStart - d.origStart) * pps() });
        let idx = items.length;
        for (let i = 0; i < items.length; i++) { const c = items[i].start + items[i].dur / 2; if (target < c) { idx = i; break; } }
        const from = items.indexOf(it);
        if (idx !== from && idx !== from + 1) {
          const xml = src.slice(TC.patch.abs(src, it.span), TC.patch.abs(src, it.span, 'end'));
          src = TC.patch.removeItem(src, it);
          const lane = d.lane;
          const idx2 = idx > from ? idx - 1 : idx;
          src = TC.patch.insertItem(src, { ...lane.model, items: lane.model.items.filter(x => x.index !== it.index) }, xml, Math.min(idx2, lane.model.items.length - 1));
        }
      } else {
        const at = Math.round(d.ghostStart * fps) / fps;
        src = TC.patch.setAttr(src, it, 'at', fmt(at));
      }
    }
    T.render();
    if (src !== TC.S.source) await TC.patch.commit(src, { label: d.mode === 'm' ? '이동' : '트림' });
    TC.setStale(true);
  }

  T.splitAtPlayhead = async (item) => {
    let sel = item;
    if (!sel && TC.S.sel) {
      const tr = TC.S.model.tracks.find(x => x.id === TC.S.sel.trackId);
      sel = tr && tr.items.find(i => i.index === TC.S.sel.index);
    }
    if (!sel) sel = TC.selectedItem()?.item;
    if (!sel) { TC.toast('분할할 클립을 선택하세요', true); return; }
    const lane = T.lanes.find(l => l.id === sel.trackId);
    const t = TC.S.playhead;
    if (t <= sel.start + 1 / TC.fps() || t >= sel.start + sel.dur - 1 / TC.fps()) { TC.toast('재생헤드가 클립 안에 있어야 합니다', true); return; }
    const fps = TC.fps();
    let src = TC.S.source;
    const fmt = x => String(Number(x.toFixed(3)));
    const sep = '\n' + (lane.model.indent || '      ');
    const id = sel.attrs && sel.attrs.id;           // 있으면 반쪽마다 <id>a / <id>b (엔진 clip split 과 같은 규칙)
    const idA = id ? { id: id + 'a' } : {}, idB = id ? { id: id + 'b' } : {};
    if (lane.type === 'video' || sel.kind === 'clip') {
      if (sel.attrs.say || sel.attrs['to-say']) { TC.toast('say 로 지정된 클립은 먼저 resolve 한 뒤 나눌 수 있습니다', true); return; }
      const speed = sel.attrs.speed ? Number(sel.attrs.speed) : 1;
      const inS = sel.srcIn || 0;
      const cutAt = inS + (t - sel.start) * speed;
      const outS = inS + sel.dur * speed;
      const a = { ...sel.attrs };
      for (const k of ['id', 'in', 'out', 'from', 'to', 'say', 'to-say', 'nth', 'near', 'auto', 'at', 'dur']) delete a[k];
      const left = { ...idA, ...a, in: fmt(inS), out: fmt(cutAt) }; // 겹치기 클립(at)은 왼쪽이 그대로 이어받는다
      const right = { ...idB, ...a, in: fmt(cutAt), out: fmt(outS) };
      if (sel.attrs.at !== undefined) right.at = fmt(t);               // 오버레이 클립: 오른쪽은 재생헤드에서 시작
      if (sel.attrs.dur !== undefined) { left.dur = fmt(t - sel.start); right.dur = fmt(sel.start + sel.dur - t); }
      src = TC.patch.replaceItem(src, sel, TC.patch.tag('clip', left, null) + sep + TC.patch.tag('clip', right, null));
    } else if (sel.kind === 'title' || sel.kind === 'scene' || sel.kind === 'chart' || sel.kind === 'slides' || sel.kind === 'watermark' || sel.kind === 'card') {
      const cut = t - sel.start;
      const a = { ...sel.attrs }; delete a.id; delete a.at; delete a.dur;
      const left = TC.patch.tag(sel.kind, { ...idA, ...a, at: sel.attrs.at, dur: fmt(cut) }, sel.text);
      const right = TC.patch.tag(sel.kind, { ...idB, ...a, at: fmt(t), dur: fmt(sel.dur - cut) }, sel.text);
      src = TC.patch.replaceItem(src, sel, left + sep + right);
    } else if (sel.kind === 'audio' || sel.kind === 'sfx') {
      const a = { ...sel.attrs }; delete a.id; delete a.at; delete a.in; delete a.out; const inS = sel.srcIn || 0;
      const at = sel.attrs.at !== undefined ? sel.attrs.at : '0';
      const left = TC.patch.tag(sel.kind, { ...idA, ...a, at, in: fmt(inS), out: fmt(inS + (t - sel.start)) }, null);
      const right = TC.patch.tag(sel.kind, { ...idB, ...a, at: fmt(t), in: fmt(inS + (t - sel.start)), out: fmt(inS + sel.dur) }, null);
      src = TC.patch.replaceItem(src, sel, left + sep + right);
    }
    await TC.patch.commit(src, { label: '분할' });
  };

  T.deleteSelected = async () => {
    const picked = TC.selectedItem();
    if (!picked || !picked.item) { TC.toast('삭제할 항목을 선택하세요', true); return; }
    const src = TC.patch.removeItem(TC.S.source, picked.item);
    TC.S.sel = null;
    await TC.patch.commit(src, { label: '삭제' });
    TC.inspector.render();
  };

  /* ── 줌/스크롤/재생헤드 ── */
  T.zoomTo = (v, anchorTime) => {
    const S = TC.S;
    const nv = Math.max(2, Math.min(2000, Number(v) || 60));
    const anchor = anchorTime !== undefined ? anchorTime : (T.scroll.scrollLeft + T.scroll.clientWidth / 2) / S.zoom;
    S.zoom = nv;
    document.getElementById('zoom').value = String(Math.round(Math.min(360, nv)));
    T.render(true);
    T.scroll.scrollLeft = Math.max(0, anchor * nv - T.scroll.clientWidth / 2);
    TC.S.scrollLeft = T.scroll.scrollLeft;
  };
  T.zoomFit = () => {
    const d = Math.max(1, TC.duration());
    const w = Math.max(120, T.scroll.clientWidth - 20);
    T.zoomTo(w / d);
    T.scroll.scrollLeft = 0;
  };
  T.placePlayhead = t => {
    const ph = document.getElementById('playhead');
    if (!ph) return;
    ph.style.left = (Math.max(0, t) * pps()) + 'px';
    drawRangeMirror();
  };
  function drawRangeMirror() { /* range box follows zoom */ drawRange(); }
  T.follow = t => {
    const x = t * pps(); const sc = T.scroll;
    if (x < sc.scrollLeft + 20 || x > sc.scrollLeft + sc.clientWidth - 40) sc.scrollLeft = Math.max(0, x - 80);
  };
  T.scrollToItem = item => {
    const x = item.start * pps();
    const sc = T.scroll;
    if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 80) sc.scrollLeft = Math.max(0, x - 60);
  };

  T.itemAtTime = (laneId, t) => {
    const l = laneOf(laneId); if (!l || !l.model) return null;
    return l.model.items.find(i => t >= i.start && t < i.start + i.dur) || null;
  };
})();
