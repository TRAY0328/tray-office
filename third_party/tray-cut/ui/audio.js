'use strict';
/* 오디오 워크스페이스: 음량 정규화 · 클립 게인/페이드 · 덕킹 · 미터 */
(() => {
  const TC = window.TC;
  const A = TC.audio = {};

  const fmtDb = v => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : (v <= 0 ? v.toFixed(1) + ' dB' : '+' + Number(v).toFixed(1) + ' dB'));
  const linToDb = x => (x > 0 ? 20 * Math.log10(x) : -Infinity);

  A.open = () => {
    const m = TC.S.model; if (!m) return;
    const fx = (m.fx && m.fx.loudnorm) || {};
    document.getElementById('lufs').value = String(parseFloat(String(fx.target || '-14').replace(/[^\d.\-]/g, '')) || -14);
    document.getElementById('tp').value = String(parseFloat(String(fx.peak || '-1.5')) || -1.5);
    A.renderClips();
    A.renderMeter();
  };

  A.renderClips = () => {
    const box = document.getElementById('audio-clips'); box.innerHTML = '';
    const m = TC.S.model;
    const items = [];
    for (const t of m.tracks) for (const it of t.items) if (['audio', 'sfx', 'clip'].includes(it.kind)) items.push({ t, it });
    if (!items.length) { box.innerHTML = '<p class="muted small">오디오 클립이 없습니다. 미디어를 A1 트랙으로 끌어다 놓으세요.</p>'; return; }
    const sel = TC.selectedItem();
    for (const { t, it } of items) {
      const b = document.createElement('button'); b.className = 'ci' + (sel && sel.item && sel.item.uid === it.uid ? ' on' : '');
      const vol = it.attrs.volume !== undefined ? Number(it.attrs.volume) : 1;
      b.innerHTML = `<span>${TC.esc(it.label || it.kind)}</span><span class="muted">${fmtDb(linToDb(vol))}${it.attrs.duck ? ' · 덕킹' : ''}</span>`;
      b.onclick = () => { TC.select({ trackId: t.id, index: it.index }); A.renderClips(); A.renderClipInspector(); };
      box.appendChild(b);
    }
    A.renderClipInspector();
  };

  A.renderClipInspector = () => {
    const box = document.getElementById('audio-inspector'); box.innerHTML = '';
    const picked = TC.selectedItem();
    if (!picked || !picked.item || !['audio', 'sfx', 'clip'].includes(picked.item.kind)) {
      box.innerHTML = '<p class="muted small">왼쪽에서 오디오 클립을 고르세요.</p>'; return;
    }
    const it = picked.item;
    const mk = (label, value, onCommit, step = 0.05, unit = '') => {
      const row = document.createElement('div'); row.className = 'row';
      const l = document.createElement('label'); l.textContent = label;
      const i = document.createElement('input'); i.type = 'number'; i.step = step; i.value = String(Number(value).toFixed(3)).replace(/\.?0+$/, '');
      i.addEventListener('change', () => { const v = Number(i.value); if (!Number.isNaN(v)) onCommit(v); });
      row.append(l, i);
      if (unit) { const u = document.createElement('span'); u.className = 'muted small'; u.textContent = unit; row.appendChild(u); }
      return row;
    };
    const commit = (k, v) => TC.patch.commit(TC.patch.setAttr(TC.S.source, it, k, v === null ? null : String(v)), { label: '오디오 ' + k });
    box.append(
      mk('음량', it.attrs.volume !== undefined ? Number(it.attrs.volume) : 1, v => commit('volume', v === 1 ? null : v), 0.05, '×'),
      mk('페이드 인', Number(it.attrs['fade-in'] || 0), v => commit('fade-in', v || null), 0.1, '초'),
      mk('페이드 아웃', Number(it.attrs['fade-out'] || 0), v => commit('fade-out', v || null), 0.1, '초'),
      mk('시작', it.start, v => commit('at', v), 0.1, '초')
    );
    const row = document.createElement('div'); row.className = 'row';
    const l = document.createElement('label'); l.textContent = '덕킹';
    const i = document.createElement('input'); i.type = 'text'; i.placeholder = 'main:-12dB'; i.value = it.attrs.duck || ''; i.style.flex = '1';
    i.addEventListener('change', () => commit('duck', i.value.trim() || null));
    row.append(l, i); box.appendChild(row);
    const mute = document.createElement('button'); mute.className = 'chip' + (it.attrs.mute ? ' on' : ''); mute.textContent = '음소거';
    mute.onclick = () => commit('mute', it.attrs.mute ? null : 'true');
    const loop = document.createElement('button'); loop.className = 'chip' + (it.attrs.loop ? ' on' : ''); loop.textContent = '반복';
    loop.onclick = () => commit('loop', it.attrs.loop ? null : 'true');
    const chips = document.createElement('div'); chips.className = 'chips'; chips.append(mute, loop); box.appendChild(chips);
  };

  A.renderMeter = () => {
    const m = TC.S.model; if (!m) return;
    let integrated = null, peak = null, maxv = null;
    const an = (TC.S.data && TC.S.data.analysis) || {};
    for (const id of Object.keys(an)) {
      const l = an[id] && an[id].loudness;
      if (l && Number.isFinite(Number(l.integrated))) { integrated = Number(l.integrated); peak = Number(l.truePeak ?? l.voicePeak); maxv = Number(l.maxVolume ?? l.voicePeak); break; }
    }
    document.getElementById('audio-loud').textContent = integrated === null
      ? '분석 결과 없음 — “음량 분석”을 누르세요'
      : `통합 ${integrated.toFixed(1)} LUFS · 트루피크 ${Number.isFinite(peak) ? peak.toFixed(1) : '—'} dBTP · 최대 ${Number.isFinite(maxv) ? maxv.toFixed(1) : '—'} dB`;
    const meter = document.getElementById('meter');
    const bars = meter.querySelectorAll('i');
    if (integrated === null) { bars.forEach(b => b.style.width = '0'); return; }
    const toPct = db => Math.max(0, Math.min(1, (db + 60) / 60));
    bars[0].style.width = (toPct(integrated) * 100).toFixed(1) + '%';
    bars[1].style.width = (toPct(peak ?? integrated) * 100).toFixed(1) + '%';
    bars[0].style.background = integrated > -9 ? 'linear-gradient(90deg,#f5a524,#ef4444)' : 'linear-gradient(90deg,#34d399,#f5a524)';
    bars[1].style.background = 'linear-gradient(90deg,#22d3ee,#60a5fa)';
  };

  A.init = () => {
    document.getElementById('btn-loudnorm').onclick = async () => {
      const lufs = Number(document.getElementById('lufs').value), tp = Number(document.getElementById('tp').value);
      try { await TC.cmd('fx set', { project: TC.S.name, tag: 'loudnorm', kv: { target: `${lufs} LUFS`, peak: String(tp) } }); await TC.reload(true); TC.toast(`음량 정규화 ${lufs} LUFS / ${tp} dBTP 설정`); }
      catch (e) { TC.toast(e.message, true); }
    };
    document.getElementById('btn-loudnorm-off').onclick = async () => {
      try { await TC.cmd('fx set', { project: TC.S.name, tag: 'loudnorm', kv: { target: null, peak: null } }); await TC.reload(true); }
      catch (e) { TC.toast(e.message, true); }
    };
    document.getElementById('btn-audio-analyze').onclick = async () => {
      try { TC.toast('음량 분석을 시작합니다…'); await TC.app.renderJob('analyze', { project: TC.S.name, frames: 'off' }); }
      catch (e) { TC.toast(e.message, true); }
    };
    document.getElementById('btn-duck').onclick = async () => {
      const m = TC.S.model; if (!m) return;
      let src = TC.S.source;
      let n = 0;
      const items = [];
      for (const t of m.tracks) for (const it of t.items) if (it.kind === 'audio') items.push(it);
      for (const it of items) { src = TC.patch.setAttr(src, it, 'duck', 'main:-12dB'); n++; }
      if (!n) return TC.toast('오디오 클립이 없습니다', true);
      await TC.patch.commit(src, { label: `덕킹 ${n}개` });
    };
  };
})();
