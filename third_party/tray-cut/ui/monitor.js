'use strict';
/* 커스텀 프로그램 모니터: 자체 컨트롤(재생·스크럽·썸네일 프리뷰·볼륨·배속·루프·전체화면·A/B) */
(() => {
  const TC = window.TC;
  let v, v2, player, screen, scrub, fill, buf, knob, hover, thumbImg, hoverTime;
  let playing = false, reverseTimer = null, rate = 1, idleTimer = null, muting = false, lastVol = 1, fitMode = 0;
  let scrubbing = false, hoverReq = 0, lastHoverAt = 0, loop = false;
  const thumbCache = new Map();

  const M = TC.monitor = {};

  const setState = txt => { const el = document.getElementById('play-state'); if (el) el.textContent = txt; };
  const icon = (id) => `<svg class="ic"><use href="#i-${id}"/></svg>`;

  M.load = () => {
    const S = TC.S;
    const empty = document.getElementById('empty-video');
    const has = S.data && S.data.proxy;
    if (!has) {
      empty.hidden = false; v.hidden = true; v2.hidden = true;
      document.getElementById('btn-ab').disabled = true;
      document.getElementById('big-play').classList.remove('show');
      M.updateTime(); return;
    }
    empty.hidden = true; v.hidden = false;
    const url = `/media/${encodeURIComponent(S.name)}/proxy.mp4?t=${TC.H['X-Tray-Token']}&v=${encodeURIComponent(S.data.proxy.at)}`;
    if (v.dataset.src !== url) {
      v.dataset.src = url; v.src = url;
      document.getElementById('spinner').hidden = false;
      v.addEventListener('loadedmetadata', () => { S.vDur = v.duration; M.updateTime(); M.seek(S.playhead); document.getElementById('spinner').hidden = true; }, { once: true });
    }
    document.getElementById('btn-ab').disabled = !(S.data.proxy && S.data.proxy.hasPrev);
    if (S.data.proxy && S.data.proxy.width) document.getElementById('monitor-size').textContent = `${S.data.proxy.width}×${S.data.proxy.height} · ${S.data.proxy.duration ? S.data.proxy.duration.toFixed(1) : '?'}초`;
    M.updateBigPlay();
  };

  M.seek = (t, { fromVideo = false } = {}) => {
    const S = TC.S;
    const max = TC.duration() || S.vDur || 0;
    S.playhead = Math.max(0, Math.min(max || 1e9, t));
    if (!fromVideo && v && v.readyState >= 1 && Math.abs(v.currentTime - S.playhead) > 0.02) { try { v.currentTime = S.playhead; } catch (_) { /* */ } }
    if (!fromVideo && v2 && !v2.hidden && v2.readyState >= 1) { try { v2.currentTime = S.playhead; } catch (_) { /* */ } }
    TC.timeline.placePlayhead(S.playhead);
    M.updateTime();
    if (playing) TC.timeline.follow(S.playhead);
  };

  M.updateTime = () => {
    const S = TC.S, fps = TC.fps(), d = TC.duration() || S.vDur || 0;
    document.getElementById('timecode').textContent = TC.tc(S.playhead, fps);
    document.getElementById('tc-dur').textContent = '/ ' + TC.tc(d, fps);
    const p = d > 0 ? Math.min(1, S.playhead / d) : 0;
    const sh = document.getElementById('scrub');
    const r = sh.clientWidth;
    fill.style.width = (p * 100) + '%'; knob.style.left = (p * 100) + '%';
    if (v && v.buffered.length) {
      let end = 0;
      for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= S.playhead) end = v.buffered.end(i);
      buf.style.width = (d ? Math.min(1, end / d) * 100 : 0) + '%';
    }
    void r;
  };

  M.play = () => {
    if (!v.src) { TC.toast('먼저 미리보기를 렌더하세요'); return; }
    stopReverse();
    v.playbackRate = rate; v.loop = loop;
    v.play().then(() => { playing = true; setState('재생'); M.updateBigPlay(); }).catch(e => { M.error('재생할 수 없습니다: ' + e.message); });
    if (v2 && !v2.hidden) { v2.currentTime = v.currentTime; v2.playbackRate = rate; v2.play().catch(() => { }); }
  };
  M.pause = () => {
    stopReverse(); playing = false; v.pause(); if (v2) v2.pause(); setState('정지'); M.updateBigPlay();
  };
  M.toggle = () => { playing ? M.pause() : M.play(); };
  M.step = (n) => { M.pause(); M.seek(TC.S.playhead + n / TC.fps()); };
  M.setRate = r => { rate = Number(r) || 1; v.playbackRate = rate; if (v2) v2.playbackRate = rate; };
  M.error = msg => {
    const el = document.getElementById('player-error');
    el.textContent = msg; el.hidden = false; setTimeout(() => { el.hidden = true; }, 5000);
  };
  M.updateBigPlay = () => {
    const b = document.getElementById('big-play');
    const on = !playing && !!v.src;
    b.classList.toggle('show', on);
    b.querySelector('use').setAttribute('href', '#i-play');
  };

  M.ab = (on) => {
    v2.hidden = !on;
    document.getElementById('screen').classList.toggle('dual', on);
    document.getElementById('btn-ab').classList.toggle('on', on);
    if (on && TC.S.data && TC.S.data.proxy) {
      v2.src = `/media/${encodeURIComponent(TC.S.name)}/prev.mp4?t=${TC.H['X-Tray-Token']}&v=${encodeURIComponent(TC.S.data.proxy.at)}`;
      v2.currentTime = v.currentTime;
      if (playing) v2.play().catch(() => { });
    }
    if (!on) { v2.pause(); v2.removeAttribute('src'); v2.load(); }
  };

  /* ── 스크럽 바 ── */
  function scrubTimeFromX(clientX) {
    const r = scrub.getBoundingClientRect();
    const p = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    return p * (TC.duration() || TC.S.vDur || 0);
  }
  function showHover(clientX, t) {
    const r = scrub.getBoundingClientRect();
    const p = (t / (TC.duration() || 1));
    hover.style.left = (p * r.width) + 'px';
    hoverTime.textContent = TC.tc(t, TC.fps());
    hover.classList.add('show');
    const now = Date.now();
    if (now - lastHoverAt < 100) return;
    lastHoverAt = now;
    // 타임라인 시점 → 원본 클립/시점 매핑 후 /api/frames (기존 썸네일 API 재사용)
    const map = TC.timelineSourceAt(t);
    if (!map) { thumbImg.removeAttribute('src'); return; }
    const at = Math.max(0, map.srcIn + (t - map.start) * (map.speed || 1));
    const key = `${map.src}|${at.toFixed(1)}`;
    if (thumbCache.has(key)) { thumbImg.src = thumbCache.get(key); return; }
    const url = TC.thumbUrl(map.src, at, 192);
    thumbCache.set(key, url); thumbImg.src = url;
  }
  function hideHover() { hover.classList.remove('show'); }

  function bindScrub() {
    scrub.addEventListener('pointerdown', e => {
      scrubbing = true; player.classList.add('scrubbing'); scrub.setPointerCapture?.(e.pointerId);
      const t = scrubTimeFromX(e.clientX); M.seek(t); M.pause();
      showHover(e.clientX, t); e.preventDefault();
    });
    scrub.addEventListener('pointermove', e => {
      const t = scrubTimeFromX(e.clientX);
      showHover(e.clientX, t);
      if (scrubbing) M.seek(t);
    });
    const end = e => { if (!scrubbing) return; scrubbing = false; player.classList.remove('scrubbing'); try { M.seek(scrubTimeFromX(e.clientX)); } catch (_) { } };
    scrub.addEventListener('pointerup', end);
    scrub.addEventListener('pointercancel', end);
    scrub.addEventListener('pointerleave', () => { if (!scrubbing) hideHover(); });
  }

  function stopReverse() { if (reverseTimer) { clearInterval(reverseTimer); reverseTimer = null; } }
  function startReverse() {
    stopReverse(); playing = false; v.pause(); setState('역재생');
    reverseTimer = setInterval(() => {
      const t = TC.S.playhead - 1 / TC.fps();
      if (t <= 0) { stopReverse(); setState('정지'); return; }
      M.seek(t);
    }, 1000 / Math.max(8, Math.min(60, TC.fps())));
  }

  function wake() {
    player.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!scrubbing) player.classList.add('idle'); }, 2400);
  }

  M.init = () => {
    v = document.getElementById('v'); v2 = document.getElementById('v2');
    player = document.getElementById('player'); screen = document.getElementById('screen');
    scrub = document.getElementById('scrub'); fill = document.getElementById('scrub-fill');
    buf = document.getElementById('scrub-buf'); knob = document.getElementById('scrub-knob');
    hover = document.getElementById('scrub-hover'); thumbImg = document.getElementById('scrub-thumb'); hoverTime = document.getElementById('scrub-time');
    TC.seek = (t, silent) => M.seek(t, { fromVideo: !!silent });
    bindScrub();

    v.addEventListener('timeupdate', () => { if (!v.seeking) M.seek(v.currentTime, { fromVideo: true }); });
    v.addEventListener('progress', () => M.updateTime());
    v.addEventListener('waiting', () => { document.getElementById('spinner').hidden = false; });
    v.addEventListener('playing', () => { document.getElementById('spinner').hidden = true; });
    v.addEventListener('canplay', () => { document.getElementById('spinner').hidden = true; });
    v.addEventListener('play', () => { playing = true; setState('재생'); M.updateBigPlay(); });
    v.addEventListener('pause', () => { if (!reverseTimer) { playing = false; setState('정지'); M.updateBigPlay(); } });
    v.addEventListener('ended', () => { playing = false; setState('끝'); M.updateBigPlay(); });
    v.addEventListener('error', () => M.error('미리보기를 재생할 수 없습니다. 다시 렌더하거나 파일 형식을 확인하세요.'));
    v.addEventListener('click', () => M.toggle());
    v2.addEventListener('click', () => M.toggle());

    document.getElementById('btn-play').onclick = () => M.toggle();
    document.getElementById('big-play').onclick = () => M.play();
    document.getElementById('btn-prev').onclick = () => M.step(-1);
    document.getElementById('btn-next').onclick = () => M.step(1);
    document.getElementById('btn-home').onclick = () => { M.pause(); M.seek(0); };
    document.getElementById('btn-end').onclick = () => { M.pause(); M.seek(TC.duration()); };
    document.getElementById('rate').onchange = e => M.setRate(e.target.value);
    document.getElementById('btn-ab').onclick = e => M.ab(!e.currentTarget.classList.contains('on'));
    document.getElementById('btn-loop').onclick = e => { loop = !loop; v.loop = loop; e.currentTarget.classList.toggle('on', loop); };
    document.getElementById('btn-fit').onclick = e => { fitMode = (fitMode + 1) % 2; screen.classList.toggle('cover', fitMode === 1); e.currentTarget.classList.toggle('on', fitMode === 1); };
    document.getElementById('btn-fs').onclick = () => {
      const el = document.getElementById('player');
      if (!document.fullscreenElement) el.requestFullscreen?.().catch(() => TC.toast('전체화면을 쓸 수 없습니다', true));
      else document.exitFullscreen?.();
    };
    document.getElementById('btn-mute').onclick = () => M.toggleMute();
    document.getElementById('vol-range').oninput = e => { const x = Number(e.target.value); v.volume = x; v.muted = x === 0; muting = x === 0; M.syncVolIcon(); };
    player.addEventListener('pointermove', wake);
    player.addEventListener('pointerenter', wake);
    player.addEventListener('pointerleave', () => { if (!scrubbing) player.classList.add('idle'); });

    M.syncVolIcon();
    document.addEventListener('keydown', e => {
      if (/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) return;
      if (e.key === 'm' || e.key === 'M') { e.preventDefault(); M.toggleMute(); }
      else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); document.getElementById('btn-fs').click(); }
      else if (e.key === 'j' || e.key === 'J') { e.preventDefault(); startReverse(); }
      else if (e.key === 'k' || e.key === 'K') { e.preventDefault(); M.pause(); }
      else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        if (!playing) M.play();
        else { rate = rate >= 4 ? 1 : rate * 2; M.setRate(rate); const sel = document.getElementById('rate'); sel.value = String([0.25, 0.5, 1, 1.5, 2].includes(rate) ? rate : 2); }
      }
    });
    wake();
  };

  M.toggleMute = () => {
    if (muting || v.volume === 0) { muting = false; v.volume = lastVol || 1; v.muted = false; document.getElementById('vol-range').value = String(v.volume); }
    else { lastVol = v.volume || 1; muting = true; v.volume = 0; v.muted = true; document.getElementById('vol-range').value = '0'; }
    M.syncVolIcon();
  };
  M.syncVolIcon = () => {
    const b = document.getElementById('btn-mute');
    b.querySelector('use').setAttribute('href', (muting || v.volume === 0) ? '#i-mute' : '#i-volume');
  };

  M.onJobDone = () => { playing = false; M.load(); M.updateTime(); };
})();
