'use strict';
/* 색보정 워크스페이스: 리프트/감마/게인 휠 · 슬라이더 · 스코프(웨이브폼/퍼레이드/벡터) · 원본/보정 비교 */
(() => {
  const TC = window.TC;
  const C = TC.color = { frame: null, frameAt: 0, frameSrc: null, dragging: null, busy: false };
  const DEFAULT = { brightness: 0, contrast: 1, saturation: 1, gamma: 1, temperature: 6500 };

  function gradeFromModel() {
    const c = (TC.S.model && TC.S.model.fx && TC.S.model.fx.color) || {};
    return {
      brightness: Number(c.brightness ?? 0), contrast: Number(c.contrast ?? 1), saturation: Number(c.saturation ?? 1),
      gamma: Number(c.gamma ?? 1), temperature: Number(c.temperature ?? 6500)
    };
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  C.init = () => {
    // 슬라이더
    const box = document.getElementById('color-sliders');
    const defs = [
      ['brightness', '밝기', -1, 1, 0.01, v => v.toFixed(2)],
      ['contrast', '대비', 0, 2, 0.01, v => v.toFixed(2)],
      ['saturation', '채도', 0, 3, 0.01, v => v.toFixed(2)],
      ['gamma', '감마', 0.1, 3, 0.01, v => v.toFixed(2)],
      ['temperature', '색온도', 1000, 12000, 50, v => Math.round(v) + 'K']
    ];
    box.innerHTML = '';
    for (const [key, label, min, max, step, fmtv] of defs) {
      const row = document.createElement('div'); row.className = 'field';
      row.innerHTML = `<label>${label}</label>`;
      const wrap = document.createElement('div'); wrap.style.display = 'flex'; wrap.style.alignItems = 'center'; wrap.style.gap = '6px'; wrap.style.width = '100%';
      const r = document.createElement('input'); r.type = 'range'; r.min = min; r.max = max; r.step = step; r.style.flex = '1';
      const v = document.createElement('span'); v.className = 'muted small'; v.style.minWidth = '46px'; v.style.textAlign = 'right';
      r.addEventListener('input', () => { TC.S.grade[key] = Number(r.value); v.textContent = fmtv(Number(r.value)); schedulePreview(); });
      r.addEventListener('change', () => commitGrade());
      r.dataset.key = key;
      wrap.append(r, v); row.appendChild(wrap); box.appendChild(row);
    }
    drawWheels();
    document.querySelectorAll('.wheel canvas').forEach(cv => {
      cv.addEventListener('pointerdown', e => {
        const w = cv.closest('.wheel').dataset.w; C.dragging = w; cv.setPointerCapture(e.pointerId); moveWheel(e, cv, w);
      });
      cv.addEventListener('pointermove', e => { if (C.dragging) moveWheel(e, cv, cv.closest('.wheel').dataset.w); });
      cv.addEventListener('pointerup', () => { if (C.dragging) { C.dragging = null; commitGrade(); } });
      cv.addEventListener('pointercancel', () => { C.dragging = null; });
    });
    document.getElementById('btn-grade-reset').onclick = () => { TC.S.grade = { ...DEFAULT }; syncSliders(); schedulePreview(); commitGrade(true); };
    document.getElementById('btn-grade-preview').onclick = () => C.loadFrame(true);
    document.getElementById('btn-lut').onclick = async () => {
      const v = document.getElementById('lut').value.trim();
      try { await TC.cmd('fx set', { project: TC.S.name, tag: 'color', kv: { lut: v } }); await TC.reload(true); TC.toast('LUT 적용: ' + v); }
      catch (e) { TC.toast(e.message, true); }
    };
  };

  function syncSliders() {
    document.querySelectorAll('#color-sliders input[type=range]').forEach(r => {
      const k = r.dataset.key; r.value = String(TC.S.grade[k]);
      const span = r.parentElement.querySelector('span'); if (span) span.textContent = (k === 'temperature' ? Math.round(TC.S.grade[k]) + 'K' : Number(TC.S.grade[k]).toFixed(2));
    });
    drawWheels();
  }
  function drawWheels() {
    const g = TC.S.grade;
    const vals = { lift: [clamp(g.temperature - 6500, -3000, 3000) / 3000, clamp(g.brightness, -0.5, 0.5) / 0.5], gamma: [clamp(g.saturation - 1, -1, 1), clamp(g.gamma - 1, -0.9, 1)], gain: [clamp(g.saturation - 1, -1, 1), clamp(g.contrast - 1, -1, 1)] };
    document.querySelectorAll('.wheel').forEach(w => {
      const cv = w.querySelector('canvas'), ctx = cv.getContext('2d'), W = cv.width, H = cv.height, R = W / 2 - 6, cx = W / 2, cy = H / 2;
      ctx.clearRect(0, 0, W, H);
      const grd = ctx.createRadialGradient(cx, cy, 4, cx, cy, R);
      grd.addColorStop(0, '#2a3140'); grd.addColorStop(1, '#0c0f15');
      ctx.fillStyle = grd; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#3a4354'; ctx.lineWidth = 1; ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.07)';
      ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, Math.PI * 2); ctx.stroke();
      const [nx, ny] = vals[w.dataset.w] || [0, 0];
      const px = cx + nx * R * 0.86, py = cy - ny * R * 0.86;
      ctx.fillStyle = w.dataset.w === 'lift' ? '#22d3ee' : w.dataset.w === 'gamma' ? '#a78bfa' : '#f5a524';
      ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.stroke();
    });
  }
  function moveWheel(e, cv, which) {
    const r = cv.getBoundingClientRect();
    const x = clamp((e.clientX - r.left) / r.width * 2 - 1, -1, 1), y = clamp(1 - (e.clientY - r.top) / r.height * 2, -1, 1);
    const g = TC.S.grade;
    if (which === 'lift') { g.temperature = Math.round(6500 + x * 3000); g.brightness = +(y * 0.4).toFixed(3); }
    else if (which === 'gamma') { g.saturation = +(1 + x * 0.9).toFixed(3); g.gamma = +(1 + y * 0.9).toFixed(3); }
    else { g.saturation = +(1 + x * 0.9).toFixed(3); g.contrast = +(1 + y * 0.8).toFixed(3); }
    syncSliders(); schedulePreview();
  }

  let tmr = null;
  function schedulePreview() { drawWheels(); clearTimeout(tmr); tmr = setTimeout(() => C.draw(), 90); }
  async function commitGrade(silent) {
    const g = TC.S.grade;
    const kv = {};
    for (const k of Object.keys(DEFAULT)) kv[k] = String(g[k]);
    try { await TC.cmd('fx set', { project: TC.S.name, tag: 'color', kv }); if (!silent) TC.toast('색 보정 저장됨'); await TC.reload(true); }
    catch (e) { TC.toast(e.message, true); }
  }

  C.open = () => {
    const m = TC.S.model; if (!m) return;
    TC.S.grade = gradeFromModel();
    syncSliders();
    // 클립 목록
    const list = document.getElementById('color-clips'); list.innerHTML = '';
    const clips = [];
    for (const t of m.tracks) for (const it of t.items) if (it.kind === 'clip' || it.kind === 'scene' || it.kind === 'chart' || it.kind === 'slides') clips.push({ t, it });
    const sel = TC.selectedItem();
    let chosen = clips.find(c => sel && sel.item && c.it.uid === sel.item.uid) || clips[0];
    if (chosen) { C.frameSrc = chosen.it.src || null; C.frameAt = (chosen.it.srcIn || 0) + Math.min(chosen.it.dur / 2, 2); }
    for (const c of clips) {
      const b = document.createElement('button'); b.className = 'ci' + (chosen && c.it.uid === chosen.it.uid ? ' on' : '');
      b.innerHTML = `<span>${TC.esc(c.it.label || c.it.kind)}</span><span class="muted">${TC.tcShort(c.it.start)}</span>`;
      b.onclick = () => { list.querySelectorAll('.ci').forEach(x => x.classList.remove('on')); b.classList.add('on'); C.frameSrc = c.it.src; C.frameAt = (c.it.srcIn || 0) + Math.min(c.it.dur / 2, 2); C.loadFrame(true); };
      list.appendChild(b);
    }
    C.loadFrame(true);
  };

  C.loadFrame = async (force) => {
    const m = TC.S.model; if (!m) return;
    let src = C.frameSrc;
    if (!src) { const v = m.tracks.find(t => t.type === 'video'); const c = v && v.items.find(i => i.kind === 'clip'); src = c && c.src; }
    if (!src) { document.getElementById('grade-orig').removeAttribute('src'); return; }
    let at = C.frameAt;
    // 재생헤드가 이 클립 안이면 그 지점
    const sel = TC.selectedItem();
    if (sel && sel.item && sel.item.src === src && TC.S.playhead >= sel.item.start && TC.S.playhead < sel.item.start + sel.item.dur) {
      at = (sel.item.srcIn || 0) + (TC.S.playhead - sel.item.start) * (sel.item.attrs.speed ? Number(sel.item.attrs.speed) : 1);
    }
    const url = `/api/frames/${encodeURIComponent(TC.S.name)}?src=${encodeURIComponent(src)}&at=${at.toFixed(2)}&w=640&t=${encodeURIComponent(TC.H['X-Tray-Token'])}`;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url + (force ? '&_=' + Date.now() : ''); }).catch(() => { });
    if (!img.naturalWidth) { TC.toast('프레임을 불러오지 못했습니다', true); return; }
    const oc = document.createElement('canvas'); oc.width = img.naturalWidth; oc.height = img.naturalHeight;
    oc.getContext('2d').drawImage(img, 0, 0);
    C.orig = oc.getContext('2d').getImageData(0, 0, oc.width, oc.height);
    TC.S.colorAt = at; TC.S.colorSrc = src;
    document.getElementById('grade-orig').src = url;
    C.draw();
  };

  function graded(data, g) {
    const out = new Uint8ClampedArray(data.length);
    const b = g.brightness * 255, c = g.contrast, s = g.saturation, gm = 1 / Math.max(0.05, g.gamma);
    const temp = (g.temperature - 6500) / 3000;
    const rk = 1 + temp * 0.12, bk = 1 - temp * 0.12;
    for (let i = 0; i < data.length; i += 4) {
      let r = data[i] / 255, gg = data[i + 1] / 255, bb = data[i + 2] / 255;
      r = r * rk; bb = bb * bk;
      r = (r - 0.5) * c + 0.5; gg = (gg - 0.5) * c + 0.5; bb = (bb - 0.5) * c + 0.5;
      r = Math.pow(Math.max(0, Math.min(1, r)), gm); gg = Math.pow(Math.max(0, Math.min(1, gg)), gm); bb = Math.pow(Math.max(0, Math.min(1, bb)), gm);
      const y = 0.2126 * r + 0.7152 * gg + 0.0722 * bb;
      r = y + (r - y) * s; gg = y + (gg - y) * s; bb = y + (bb - y) * s;
      out[i] = Math.max(0, Math.min(255, r * 255 + b)); out[i + 1] = Math.max(0, Math.min(255, gg * 255 + b)); out[i + 2] = Math.max(0, Math.min(255, bb * 255 + b)); out[i + 3] = data[i + 3];
    }
    return out;
  }

  C.draw = () => {
    if (!C.orig) return;
    const src = C.orig, g = TC.S.grade;
    const px = graded(src.data, g);
    // 보정 이미지
    let cv = C.cv; if (!cv) { cv = C.cv = document.createElement('canvas'); }
    cv.width = src.width; cv.height = src.height;
    cv.getContext('2d').putImageData(new ImageData(px, src.width, src.height), 0, 0);
    document.getElementById('grade-new').src = cv.toDataURL('image/jpeg', 0.86);
    drawScopes(src.data, px, src.width, src.height);
    drawHist(px, src.width, src.height);
  };

  function fitCanvas(cv, w, h) {
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#05070a'; ctx.fillRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function drawScopes(orig, gradedPx, W, H) {
    // 샘플링(가로 220열)
    const cols = Math.min(220, W), step = Math.max(1, Math.floor(W / cols));
    const yOf = v => (1 - v) * 100;
    // 웨이브폼(휘도)
    {
      const cv = document.getElementById('scope-wave'); const { ctx, w, h } = fitCanvas(cv, 320, 200);
      ctx.strokeStyle = 'rgba(120,140,170,.18)';
      for (let i = 0; i <= 4; i++) { const y = (h - 8) * i / 4 + 4; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
      for (let x = 0; x < w; x++) {
        const sx = Math.min(W - 1, Math.floor(x / w * W));
        let mn = 1, mx = 0;
        for (let y = 0; y < H; y += 2) {
          const i = (y * W + sx) * 4;
          const l = (0.2126 * gradedPx[i] + 0.7152 * gradedPx[i + 1] + 0.0722 * gradedPx[i + 2]) / 255;
          if (l < mn) mn = l; if (l > mx) mx = l;
        }
        const y0 = 4 + (h - 8) * (1 - mx), y1 = 4 + (h - 8) * (1 - mn);
        ctx.fillStyle = 'rgba(120,230,200,.55)'; ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
      }
      ctx.fillStyle = '#8b93a7'; ctx.font = '9px monospace'; ctx.fillText('100', 2, 12); ctx.fillText('0', 2, h - 3);
    }
    // RGB 퍼레이드
    {
      const cv = document.getElementById('scope-parade'); const { ctx, w, h } = fitCanvas(cv, 320, 200);
      const ch = [0, 1, 2], colors = ['rgba(239,68,68,.5)', 'rgba(52,211,153,.5)', 'rgba(96,165,250,.5)'];
      for (let k = 0; k < 3; k++) {
        const x0 = k * w / 3, ww = w / 3;
        for (let x = 0; x < ww; x++) {
          const sx = Math.min(W - 1, Math.floor(x / ww * W));
          let mn = 255, mx = 0;
          for (let y = 0; y < H; y += 2) { const v = gradedPx[(y * W + sx) * 4 + ch[k]]; if (v < mn) mn = v; if (v > mx) mx = v; }
          const y0 = 4 + (h - 8) * (1 - mx / 255), y1 = 4 + (h - 8) * (1 - mn / 255);
          ctx.fillStyle = colors[k]; ctx.fillRect(x0 + x, y0, 1, Math.max(1, y1 - y0));
        }
        ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.beginPath(); ctx.moveTo(x0, 0); ctx.lineTo(x0, h); ctx.stroke();
      }
    }
    // 벡터스코프
    {
      const cv = document.getElementById('scope-vector'); const { ctx, w, h } = fitCanvas(cv, 320, 200);
      const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 8;
      ctx.strokeStyle = 'rgba(120,140,170,.25)'; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, Math.PI * 2); ctx.stroke();
      for (const ang of [0, 90, 180, 270]) { const a = ang * Math.PI / 180; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.stroke(); }
      ctx.fillStyle = 'rgba(255,255,255,.75)';
      for (let i = 0; i < gradedPx.length; i += 4 * 7) {
        const r = gradedPx[i] / 255, g2 = gradedPx[i + 1] / 255, b = gradedPx[i + 2] / 255;
        const u = -0.147 * r - 0.289 * g2 + 0.436 * b, v = 0.615 * r - 0.515 * g2 - 0.100 * b;
        const x = cx + u * R * 1.7, y = cy - v * R * 1.7;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  function drawHist(px, W, H) {
    const cv = document.getElementById('hist'); const dpr = window.devicePixelRatio || 1;
    const w = 900, h = 120; cv.width = Math.min(1800, Math.round(w * dpr)); cv.height = Math.round(h * dpr);
    cv.style.width = '100%'; cv.style.height = h + 'px';
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const bins = new Array(64).fill(0); let max = 1;
    for (let i = 0; i < px.length; i += 4 * 5) {
      const l = Math.floor((0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 256 * 64);
      bins[Math.max(0, Math.min(63, l))]++; max = Math.max(max, bins[Math.min(63, l)]);
    }
    ctx.fillStyle = 'rgba(34,211,238,.35)';
    for (let i = 0; i < 64; i++) { const bh = bins[i] / max * (h - 10); ctx.fillRect(i * w / 64, h - bh, w / 64 - 1, bh); }
    ctx.strokeStyle = 'rgba(255,255,255,.08)'; for (let i = 0; i <= 4; i++) { const x = w * i / 4; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  }
})();
