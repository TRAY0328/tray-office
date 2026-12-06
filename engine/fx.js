/*
 * TRAY Point · 배경 파티클 효과 + 성능 감시(저사양 자동 전환)
 *   level 2 = 정상, 1 = 개수 절반 + 30fps 제한, 0 = 끔(저사양 모드)
 */
(function (root) {
  'use strict';
  const W = 1280, H = 720;
  const FX = { level: 2, forced: false, active: new Set(), raf: 0, last: 0, frames: 0, acc: 0, strikes: 0, listeners: [] };

  const rnd = (a, b) => a + Math.random() * (b - a);
  function cssVar(el, name, fallback) { const v = getComputedStyle(el).getPropertyValue(name).trim(); return v || fallback; }
  const defaults = { stars: 130, network: 70, snow: 90, bubbles: 28, glow: 4 };

  function init(cv) {
    if (cv.__fx) return cv.__fx;
    cv.width = W; cv.height = H;
    const type = cv.dataset.fx || 'network';
    const c1 = cv.dataset.color || cssVar(cv, '--accent', '#6366f1'), c2 = cssVar(cv, '--accent2', '#22d3ee'), c3 = cssVar(cv, '--c3', '#f59e0b');
    const st = { cv, type, ctx: cv.getContext('2d'), c1, c2, c3, base: parseInt(cv.dataset.count) || defaults[type] || 60, pts: [], mx: -9999, my: -9999, t: 0 };
    spawn(st);
    cv.__fx = st; return st;
  }
  function spawn(st) {
    const n = Math.max(1, Math.round(st.base * (FX.level === 1 ? 0.5 : 1)));
    st.pts = [];
    for (let i = 0; i < n; i++) {
      switch (st.type) {
        case 'stars': st.pts.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(0.6, 2.2), p: rnd(0, 6.28), sp: rnd(0.6, 2.2), vy: rnd(2, 9), c: Math.random() < 0.3 ? 2 : 1 }); break;
        case 'snow': st.pts.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(1.5, 5), vy: rnd(24, 70), sw: rnd(10, 40), p: rnd(0, 6.28) }); break;
        case 'bubbles': st.pts.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(6, 42), vy: rnd(14, 46), sw: rnd(8, 24), p: rnd(0, 6.28), c: i % 3 }); break;
        case 'glow': st.pts.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(260, 480), vx: rnd(-22, 22), vy: rnd(-16, 16), c: i % 3 }); break;
        default: st.pts.push({ x: rnd(0, W), y: rnd(0, H), vx: rnd(-26, 26), vy: rnd(-26, 26), r: rnd(1.6, 3.2) });
      }
    }
  }
  function step(st, dt) {
    st.t += dt;
    const pts = st.pts;
    for (const p of pts) {
      switch (st.type) {
        case 'stars': p.y -= p.vy * dt; if (p.y < -4) { p.y = H + 4; p.x = rnd(0, W); } break;
        case 'snow': p.y += p.vy * dt; p.x += Math.sin(st.t * 0.8 + p.p) * p.sw * dt; if (p.y > H + 6) { p.y = -6; p.x = rnd(0, W); } break;
        case 'bubbles': p.y -= p.vy * dt; p.x += Math.sin(st.t * 0.9 + p.p) * p.sw * dt; if (p.y < -p.r * 2) { p.y = H + p.r * 2; p.x = rnd(0, W); } break;
        case 'glow': p.x += p.vx * dt; p.y += p.vy * dt; if (p.x < -100 || p.x > W + 100) p.vx *= -1; if (p.y < -100 || p.y > H + 100) p.vy *= -1; break;
        default: {
          p.x += p.vx * dt; p.y += p.vy * dt;
          if (p.x < 0 || p.x > W) p.vx *= -1; if (p.y < 0 || p.y > H) p.vy *= -1;
          const dx = p.x - st.mx, dy = p.y - st.my, d2 = dx * dx + dy * dy;
          if (d2 < 150 * 150 && d2 > 1) { const d = Math.sqrt(d2), f = (1 - d / 150) * 90 * dt; p.x += dx / d * f; p.y += dy / d * f; }
        }
      }
    }
  }
  function draw(st) {
    const g = st.ctx, pts = st.pts;
    g.clearRect(0, 0, W, H);
    switch (st.type) {
      case 'stars':
        for (const p of pts) { g.globalAlpha = 0.25 + 0.75 * Math.abs(Math.sin(st.t * p.sp + p.p)); g.fillStyle = p.c === 2 ? st.c2 : st.c1; g.beginPath(); g.arc(p.x, p.y, p.r, 0, 6.2832); g.fill(); }
        break;
      case 'snow':
        g.fillStyle = st.c2;
        for (const p of pts) { g.globalAlpha = 0.25 + p.r / 9; g.beginPath(); g.arc(p.x, p.y, p.r, 0, 6.2832); g.fill(); }
        break;
      case 'bubbles':
        g.lineWidth = 2;
        for (const p of pts) { g.globalAlpha = 0.5; g.strokeStyle = p.c === 0 ? st.c1 : p.c === 1 ? st.c2 : st.c3; g.beginPath(); g.arc(p.x, p.y, p.r, 0, 6.2832); g.stroke(); g.globalAlpha = 0.09; g.fillStyle = g.strokeStyle; g.fill(); }
        break;
      case 'glow':
        for (const p of pts) {
          const col = p.c === 0 ? st.c1 : p.c === 1 ? st.c2 : st.c3;
          const gr = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
          gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(0,0,0,0)');
          g.globalAlpha = 0.22; g.fillStyle = gr; g.fillRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
        }
        break;
      default: {
        const D = 175;
        g.lineWidth = 1.4; g.strokeStyle = st.c1;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          for (let j = i + 1; j < pts.length; j++) {
            const b = pts[j], dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
            if (d2 < D * D) { g.globalAlpha = (1 - Math.sqrt(d2) / D) * 0.55; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
          }
          const mx = a.x - st.mx, my = a.y - st.my, md = mx * mx + my * my;
          if (md < 230 * 230) { g.globalAlpha = (1 - Math.sqrt(md) / 230) * 0.8; g.strokeStyle = st.c2; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(st.mx, st.my); g.stroke(); g.strokeStyle = st.c1; }
        }
        g.fillStyle = st.c1; g.globalAlpha = 0.9;
        for (const p of pts) { g.beginPath(); g.arc(p.x, p.y, p.r, 0, 6.2832); g.fill(); }
      }
    }
    g.globalAlpha = 1;
  }

  function loop(now) {
    FX.raf = 0;
    if (!FX.active.size || FX.level === 0) return;
    if (document.hidden) { FX.raf = requestAnimationFrame(loop); FX.last = now; return; }
    const raw = (now - FX.last) / 1000; FX.last = now;
    // 30fps 제한(level 1)
    if (FX.level === 1 && raw < 0.028) { FX.raf = requestAnimationFrame(loop); return; }
    const dt = Math.min(0.05, raw || 0.016);
    for (const cv of FX.active) { const st = init(cv); step(st, dt); draw(st); }
    // 성능 감시
    if (!FX.forced && raw > 0) {
      FX.frames++; FX.acc += raw;
      if (FX.frames >= 100) {
        const fps = FX.frames / FX.acc; FX.frames = 0; FX.acc = 0;
        if (fps < 34 && FX.level > 0) { if (++FX.strikes >= 2) { FX.strikes = 0; setLevel(FX.level - 1, `성능 부족(${fps.toFixed(0)}fps) → 자동 ${FX.level - 1 === 0 ? '저사양 모드' : '절전 효과'}`); } }
        else FX.strikes = 0;
      }
    }
    FX.raf = requestAnimationFrame(loop);
  }
  function kick() { if (!FX.raf && FX.active.size && FX.level > 0) { FX.last = performance.now(); FX.raf = requestAnimationFrame(loop); } }

  function setLevel(n, why) {
    FX.level = n;
    document.documentElement.classList.toggle('low-spec', n === 0);
    document.body && document.body.classList.toggle('low-spec', n === 0);
    FX.active.forEach(cv => { const st = cv.__fx; if (n === 0) cv.getContext('2d').clearRect(0, 0, W, H); else if (st) spawn(st); });
    FX.listeners.forEach(fn => fn(n, why));
    kick();
  }

  FX.start = cv => { if (FX.level === 0) return; FX.active.add(cv); init(cv); kick(); };
  FX.stop = cv => { FX.active.delete(cv); };
  FX.stopAll = () => FX.active.clear();
  FX.pointer = (cv, nx, ny) => { const st = cv.__fx; if (st) { st.mx = nx * W; st.my = ny * H; } };
  FX.setLevel = setLevel;
  FX.onLevel = fn => FX.listeners.push(fn);
  // 정지 화면용: 충분히 진행시킨 뒤 한 프레임만 그림 (스크린샷/인쇄/썸네일)
  FX.drawFrozen = cv => { const st = init(cv); for (let i = 0; i < 90; i++) step(st, 0.05); draw(st); };

  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) FX.level = 0;
  if (/[?&]fx=on\b/.test(location.search)) { FX.forced = true; FX.level = 2; }
  if (/[?&]fx=off\b/.test(location.search)) { FX.forced = true; FX.level = 0; }
  root.TrayFX = FX;
})(typeof self !== 'undefined' ? self : this);
