'use strict';
/* 공통: API, 상태, 시간 표기, DOM 도우미. (의존성 0) */
(() => {
  const TC = window.TC = window.TC || {};
  const TOKEN = document.querySelector('meta[name="tc-token"]').content;
  const H = { 'X-Tray-Token': TOKEN, 'Content-Type': 'application/json' };

  TC.H = H;
  TC.S = {
    name: null, data: null, model: null, source: '', validation: { errors: [], warnings: [] },
    sel: null,               // {trackId, index} | {markerId} | {trackId}
    playhead: 0, zoom: 60, scrollLeft: 0, mode: 'edit',
    undo: [], redo: [], saving: false, lastSavedAt: null,
    inPoint: null, outPoint: null, tool: 'select',
    proxyAt: null, stale: false, caps: null,
    colorSrc: null, colorAt: 0, grade: { brightness: 0, contrast: 1, saturation: 1, gamma: 1, temperature: 6500 },
    queue: [], jobs: new Map(), ws: 'edit',
    vDur: 0, chatLast: 0, dirtyCode: false
  };

  TC.api = async (method, path, body) => {
    const r = await fetch(path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
    let j = null; try { j = await r.json(); } catch (_) { /* */ }
    if (!r.ok) throw Object.assign(new Error((j && j.error) || r.statusText), { status: r.status, json: j });
    return j;
  };
  TC.cmd = (name, args) => TC.api('POST', '/api/cmd/' + encodeURIComponent(name).replace(/%20/g, '.'), { args });
  TC.esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  TC.el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(e.dataset, v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) { if (kid == null) continue; e.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid); }
    return e;
  };
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  TC.tc = (sec, fps = 30) => {
    sec = Math.max(0, Number(sec) || 0);
    const f = Math.round(sec * fps);
    const ff = f % fps, s = Math.floor(f / fps);
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(ff)}`;
  };
  TC.tcShort = (sec, digits = 1) => {
    sec = Math.max(0, Number(sec) || 0);
    const m = Math.floor(sec / 60), s = sec - m * 60;
    return `${m}:${s.toFixed(digits).padStart(digits + 3, '0')}`;
  };
  TC.parseTC = (str, fps = 30) => {
    const s = String(str || '').trim();
    let m;
    if ((m = /^(\d+):(\d{1,2}):(\d{1,2})[:;](\d{1,3})$/.exec(s))) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / fps;
    if ((m = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(s))) return (+m[1]) * 60 + (+m[2]);
    const n = Number(s); return Number.isFinite(n) ? n : NaN;
  };
  TC.fps = () => (TC.S.model && TC.S.model.fps) || 30;
  TC.duration = () => (TC.S.model && TC.S.model.duration) || 0;

  TC.toast = (msg, bad) => {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
    clearTimeout(TC.toast._t); TC.toast._t = setTimeout(() => { t.hidden = true; }, bad ? 5200 : 2600);
  };
  TC.showErrors = (title, list) => {
    const box = document.getElementById('errors'); if (!box) return;
    if (!list || !list.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = `<b>${TC.esc(title)}</b><ul>${list.slice(0, 20).map(e => `<li>${e.line ? '줄 ' + e.line + ': ' : ''}${TC.esc(e.message || e)}</li>`).join('')}</ul>`;
    box.hidden = false;
  };
  TC.hideErrors = () => {	const b = document.getElementById('errors'); if (b) { b.hidden = true; b.innerHTML = ''; } };

  TC.itemKey = (trackId, index) => trackId + ':' + index;
  TC.selectedItem = () => {
    const s = TC.S; if (!s.model || !s.sel) return null;
    const tr = s.model.tracks.find(t => t.id === s.sel.trackId); if (!tr) return null;
    if (s.sel.index === undefined) return { track: tr };
    const it = tr.items.find(i => i.index === s.sel.index); return it ? { track: tr, item: it } : null;
  };
  TC.findItemBySpanLine = (line) => {
    const m = TC.S.model; if (!m) return null;
    for (const t of m.tracks) for (const i of t.items) if (i.span && (i.span.line === line || (i.span.endLine && line >= i.span.line && line <= i.span.endLine))) return { track: t, item: i };
    return null;
  };
  TC.setStale = on => {
    TC.S.stale = on;
    const b = document.getElementById('stale'); if (b) b.hidden = !on;
  };
  TC.mediaById = id => (TC.S.model && TC.S.model.media || []).find(m => m.id === id);
  TC.thumbUrl = (src, at, w = 96) => `/api/frames/${encodeURIComponent(TC.S.name)}?src=${encodeURIComponent(src)}&at=${(at || 0).toFixed(2)}&w=${w}&t=${encodeURIComponent(TC.H['X-Tray-Token'])}`;
  TC.audioTracks = () => (TC.S.model ? TC.S.model.tracks.filter(t => t.type === 'audio') : []);
  TC.overlayTracks = () => (TC.S.model ? TC.S.model.tracks.filter(t => t.type === 'overlay') : []);
  TC.videoTrack = () => (TC.S.model ? TC.S.model.tracks.find(t => t.type === 'video') : null);
  /** 타임라인 시점 → 그 순간 보이는 원본 클립 {src, srcIn, start, speed} (스크럽 썸네일용) */
  TC.timelineSourceAt = (t) => {
    const v = TC.videoTrack(); if (!v) return null;
    for (const it of v.items) {
      if (it.kind !== 'clip') continue;
      if (t >= it.start - 1e-6 && t < it.start + it.dur - 1e-6) {
        return { src: it.src, srcIn: it.srcIn || 0, start: it.start, speed: Number(it.attrs.speed) || 1, item: it };
      }
    }
    return null;
  };
  TC.allItems = () => { const out = []; const m = TC.S.model; if (!m) return out; for (const t of m.tracks) for (const i of t.items) out.push({ track: t, item: i }); return out; };
})();
