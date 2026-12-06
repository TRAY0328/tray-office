/*
 * TRAY Point · 플레이어 (발표 엔진)
 *   전환 효과 · 클릭 단계 · 개요 보기 · 레이저/펜 · 블랙아웃 · 창 간 동기화 · 단축키
 */
(function (root) {
  'use strict';
  const R = root.TrayRender, V = root.TrayViz, FX = root.TrayFX, S = root.TraySchema;
  const { h } = V;

  const UI_ICONS = {
    left: 'm15 18-6-6 6-6', right: 'm9 18 6-6-6-6', grid: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
    pen: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
    laser: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
    monitor: 'M2 4h20v13H2zM8 21h8M12 17v4',
    max: 'M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3',
    help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01',
    replay: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5', theme: 'M12 22a10 10 0 1 1 0-20c5.5 0 10 3.6 10 8 0 3-2.7 4-5 4h-1.5a2 2 0 0 0-1.4 3.4A2 2 0 0 1 12 22z',
    close: 'M18 6 6 18M6 6l12 12',
  };
  const ico = n => { const svg = V.s('svg', { viewBox: '0 0 24 24' }); svg.append(V.s('path', { d: UI_ICONS[n] || V.ICON_PATHS[n] || '' })); return svg; };

  // ───────── 전환 효과 ─────────
  //  주의: 떠나는 슬라이드의 opacity 를 낮추지 않습니다.
  //       두 슬라이드가 동시에 반투명해지면 그 사이로 스테이지 배경이 비쳐
  //       발표 중 화면이 검게 깜빡입니다. 떠나는 쪽은 불투명하게 깔린 채로 두고
  //       들어오는 쪽만 위에서 나타나게 합니다.
  function frames(name, dir) {
    switch (name) {
      case 'slide': return { enter: [{ transform: `translateX(${dir * 100}%)` }, { transform: 'translateX(0)' }], leave: [{ transform: 'translateX(0)' }, { transform: `translateX(${-dir * 28}%)` }] };
      case 'zoom': return { enter: [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'scale(1)' }], leave: [{ transform: 'scale(1)' }, { transform: 'scale(1.08)' }] };
      case 'rise': return { enter: [{ opacity: 0, transform: 'translateY(80px)' }, { opacity: 1, transform: 'none' }], leave: [{ transform: 'none' }, { transform: 'translateY(-40px)' }] };
      case 'flip': return { enter: [{ opacity: 0, transform: `rotateY(${-dir * 90}deg)` }, { opacity: 1, transform: 'rotateY(0)' }], leave: [{ transform: 'rotateY(0)' }, { transform: `rotateY(${dir * 90}deg)` }] };
      case 'cube': return {
        enter: [{ transform: `translateX(${dir * 100}%) rotateY(${dir * 90}deg)`, transformOrigin: dir > 0 ? 'left center' : 'right center' }, { transform: 'translateX(0) rotateY(0)', transformOrigin: dir > 0 ? 'left center' : 'right center' }],
        leave: [{ transform: 'translateX(0) rotateY(0)', transformOrigin: dir > 0 ? 'right center' : 'left center' }, { transform: `translateX(${-dir * 100}%) rotateY(${-dir * 90}deg)`, transformOrigin: dir > 0 ? 'right center' : 'left center' }],
      };
      default: return { enter: [{ opacity: 0 }, { opacity: 1 }], leave: [{ opacity: 1 }, { opacity: 1 }] };
    }
  }

  const HELP = [
    ['→ ↓ Space PageDown', '다음 (클릭 단계가 있으면 한 단계씩)'], ['← ↑ PageUp', '이전'], ['Home / End', '처음 / 마지막 슬라이드'],
    ['숫자 + Enter', '해당 번호 슬라이드로 이동'], ['F', '전체화면'], ['O  /  Esc', '슬라이드 개요 보기'],
    ['P', '발표자 뷰 열기 (노트·다음 슬라이드·타이머)'], ['L', '레이저 포인터'], ['D', '화면에 펜으로 그리기 (E 지우개, C 전체 지우기, Ctrl+Z 되돌리기)'],
    ['B / W', '화면 검게 / 하얗게'], ['T', '테마 바꾸기'], ['Q', '저사양 모드 켜기/끄기'], ['? / H', '이 도움말'],
  ];

  class Player {
    constructor(container, opts) {
      this.o = Object.assign({ mode: 'preview', ui: false, keyboard: 'focus', base: '', assets: null, editable: false, showAll: false, capture: false, scaleLock: 0, onChange: null, onCommit: null, onPresenter: null, onExit: null, channel: null, hash: false, click: false }, opts);
      this.id = Math.random().toString(36).slice(2);
      this.container = container;
      this.idx = -1; this.step = 0; this.slides = []; this.max = []; this.cur = null;
      this.strokes = {}; this.penOn = false; this.eraser = false; this.penColor = '#ff3b5c'; this._themeKeys = [];
      this.themeOverride = ''; this._anims = []; this._remote = false; this._num = '';

      this.stage = h('div', { class: 'tp-stage', tabindex: '0' });
      this.canvas = h('div', { class: 'tp-canvas' });
      this.overlay = h('div', { class: 'tp-overlay' });
      this.penCv = h('canvas', { class: 'tp-pen', width: 1920, height: 1080 });
      this.overlay.append(this.penCv);
      this.laser = h('div', { class: 'tp-laser' });
      this.progress = h('div', { class: 'tp-progress' });
      this.blackout = h('div', { class: 'tp-blackout' });
      this.toast = h('div', { class: 'tp-toast' });
      this.canvas.append(this.progress);
      this.stage.append(this.canvas, this.overlay, this.laser, this.blackout, this.toast);
      container.append(this.stage);
      if (this.o.ui) this._buildUI();
      this._buildOverview();
      this._buildHelp();
      this._bind();
      this.ro = new ResizeObserver(() => this.fit());
      this.ro.observe(container);
      if (this.o.channel && typeof BroadcastChannel !== 'undefined') {
        this.bc = new BroadcastChannel(this.o.channel);
        this.bc.onmessage = e => this._onRemote(e.data);
      }
    }

    // ───────── 모델 ─────────
    setModel(model, o) {
      o = o || {};
      this.model = model;
      const ratio = model.meta.ratio;
      this.cw = ratio === '4:3' ? 1440 : ratio === '16:10' ? 1728 : 1920;
      this.canvas.style.width = this.cw + 'px'; this.overlay.style.width = this.cw + 'px';
      this.progress.style.display = model.meta.progress && !this.o.capture ? '' : 'none';
      this._applyTheme(this.themeOverride || model.meta.theme);
      this._build();
      const n = model.slides.length;
      let i = o.index != null ? o.index : this.idx < 0 ? 0 : this.idx;
      i = Math.max(0, Math.min(n - 1, i));
      // 이전 화면(this.cur)은 새 화면이 그려질 때까지 DOM 에 남겨 둡니다(더블 버퍼링).
      //  여기서 cur/idx 를 비우고 _build 가 전부 지우면, 발표 도중 화면이 한두 프레임 검게 껌뻑입니다.
      this.cur = null;
      if (n) this.goto(i, o.step != null ? o.step : this.o.showAll ? 9999 : 0, { noAnim: true, instant: true, silent: !!o.silent });
      this.fit();
      this._refreshOverview();
    }
    _applyTheme(name) {
      this._themeKeys.forEach(k => this.stage.style.removeProperty(k)); this._themeKeys = [];
      const ti = R.themeInfo(this.model, name);
      this.stage.dataset.theme = ti.base;
      for (const k in ti.vars) { this.stage.style.setProperty(k, ti.vars[k]); this._themeKeys.push(k); }
      this.themeName = name;
    }
    themeList() { return S.THEMES.concat(Object.keys(this.model.themes)); }
    setTheme(name, silent) {
      this.themeOverride = name; this._applyTheme(name);
      if (!silent) { this._toast('테마: ' + name); if (this.bc && !this._remote) this.bc.postMessage({ t: 'theme', name, src: this.id }); }
      this._themeChanged && this._themeChanged(name);
    }
    cycleTheme() { const l = this.themeList(), k = l.indexOf(this.themeName); this.setTheme(l[(k + 1) % l.length]); }

    _build() {
      // 더블 버퍼링: 새 슬라이드를 먼저 다 만들어 캔버스 위에 올린 뒤,
      //  새 화면이 실제로 그려진 다음 프레임에 예전 화면을 치웁니다.
      const olds = this.slides.map(s => s.el).filter(el => el && el.parentNode);
      olds.forEach(el => { if (el.classList.contains('active')) { el.classList.remove('active'); el.classList.add('tp-hold'); } });
      this.slides = []; this.max = []; FX.stopAll();
      const m = this.model;
      const frag = document.createDocumentFragment();
      m.slides.forEach((_, i) => {
        const r = R.renderSlide(m, i, { base: this.o.base, assets: this.o.assets, editable: this.o.editable, static: this.o.capture });
        if (this.o.editable && this.o.onCommit) R.enableEditing(r.el, this.o.onCommit);
        frag.append(r.el);
        this.slides.push(r); this.max.push(r.maxStep);
      });
      this.canvas.append(frag);
      if (olds.length) { this._stale = (this._stale || []).concat(olds); this._sweepStale(); }
    }
    _sweepStale() {
      if (this._sweepT) return;
      const go = () => {
        this._sweepT = 0;
        const list = this._stale || []; this._stale = [];
        list.forEach(el => { if (el !== this.cur) { el.classList.remove('active', 'tp-hold'); el.style.zIndex = ''; } el.remove(); });
      };
      this._sweepT = requestAnimationFrame(() => requestAnimationFrame(go));
    }

    // ───────── 크기 ─────────
    fit() {
      const cw = this.stage.clientWidth, ch = this.stage.clientHeight;
      if (!cw || !ch || !this.cw) return;
      const sc = this.o.scaleLock || Math.min(cw / this.cw, ch / 1080);
      const tx = (cw - this.cw * sc) / 2, ty = (ch - 1080 * sc) / 2;
      const t = `translate(${tx}px,${ty}px) scale(${sc})`;
      this.canvas.style.transform = t; this.overlay.style.transform = t;
      this.scale = sc; this.tx = tx; this.ty = ty;
      if (this._ov && this._ov.classList.contains('show')) this._fitOverview();
    }

    // ───────── 이동 ─────────
    get count() { return this.slides.length; }
    goto(i, step, o) {
      o = o || {};
      const n = this.slides.length; if (!n) return;
      i = Math.max(0, Math.min(n - 1, i));
      step = Math.max(0, Math.min(this.max[i], step || 0));
      if (i === this.idx && this.cur) { this.setStep(step, o); return; }
      this._finishAnims();
      const prev = this.cur, pi = this.idx;
      const dir = o.dir || (i >= pi ? 1 : -1);
      const el = this.slides[i].el;
      this.idx = i; this.cur = el; this.step = step;
      const tname = o.noAnim || !prev ? 'none' : ((dir > 0 ? this.model.slides[i].transition : this.model.slides[pi].transition) || this.model.meta.transition);
      const anim = tname !== 'none' && !document.hidden && !(this.o.showAll);
      this._enter(el, step, !anim || !!o.instant || dir < 0);
      if (prev && prev !== el) {
        if (anim) {
          const f = frames(tname, dir), dur = tname === 'cube' || tname === 'flip' ? 800 : 650;
          prev.style.zIndex = 1; el.style.zIndex = 2;
          const opt = { duration: dur, easing: 'cubic-bezier(.22,.8,.2,1)', fill: 'both' };
          const a1 = el.animate(f.enter, opt), a2 = prev.animate(f.leave, opt);
          this._anims = [a1, a2]; this._prev = prev;
          a2.onfinish = () => { this._cleanupPrev(prev); a1.cancel(); a2.cancel(); el.style.zIndex = ''; };
        } else this._cleanupPrev(prev);
      }
      this._drawPen();
      if (!o.silent) this._emit();
      else this._uiUpdate();
    }
    _cleanupPrev(prev) {
      prev.classList.remove('active'); prev.style.zIndex = '';
      prev.querySelectorAll('canvas.slide-fx').forEach(cv => FX.stop(cv));
      prev.querySelectorAll('video,audio').forEach(m => { try { m.pause(); } catch (e) {} });
    }
    _finishAnims() {
      const a = this._anims; this._anims = [];
      a.forEach(x => { try { x.finish(); } catch (e) {} });
      // finish가 onfinish를 부르지 못한 경우 대비
      if (this._prev && this._prev !== this.cur) this._cleanupPrev(this._prev);
      this._prev = null;
    }
    _enter(el, step, instant) {
      el.classList.add('active');
      if (instant) el.classList.add('instant');
      R.layoutDynamic(el);
      el.querySelectorAll('[data-anim].on').forEach(x => x.classList.remove('on'));
      el.querySelectorAll('.n[data-to]').forEach(n => { n.__ran = false; });
      void el.offsetWidth;
      const reveal = () => {
        el.querySelectorAll('[data-anim]').forEach(x => {
          const st = x.dataset.step;
          if (st == null || +st <= step) { x.classList.add('on'); R.runCounters(x, instant); }
        });
        el.querySelectorAll('.n[data-to]').forEach(n => { if (!n.closest('[data-anim]')) R.runCounters(n.parentNode, instant); });
        el.querySelectorAll('canvas.slide-fx').forEach(cv => { if (this.o.capture || this.o.showAll && this.o.mode === 'thumb') FX.drawFrozen(cv); else FX.start(cv); });
        if (!this.o.showAll) el.querySelectorAll('video[data-autoplay],audio[data-autoplay]').forEach(m => { m.currentTime = 0; m.play().catch(() => {}); });
      };
      if (this.o.capture) { reveal(); } else requestAnimationFrame(() => { reveal(); if (instant) requestAnimationFrame(() => el.classList.remove('instant')); });
    }
    setStep(n, o) {
      o = o || {};
      n = Math.max(0, Math.min(this.max[this.idx], n));
      const el = this.cur; this.step = n;
      el.querySelectorAll('[data-step]').forEach(x => {
        const on = +x.dataset.step <= n;
        if (on && !x.classList.contains('on')) { x.classList.add('on'); R.runCounters(x); }
        else if (!on) x.classList.remove('on');
      });
      if (!o.silent) this._emit(); else this._uiUpdate();
    }
    next() { if (this.step < this.max[this.idx]) this.setStep(this.step + 1); else if (this.idx < this.count - 1) this.goto(this.idx + 1, 0, { dir: 1 }); }
    prev() { if (this.step > 0) this.setStep(this.step - 1); else if (this.idx > 0) this.goto(this.idx - 1, this.max[this.idx - 1], { dir: -1 }); }
    replaySlide() { // 현재 슬라이드의 등장 애니메이션을 처음부터 다시 재생
      const i = this.idx; this.cur.classList.remove('instant');
      this.step = 0; this._enter(this.cur, 0, false); this._emit();
      this.o.showAll && setTimeout(() => this.slides[i] && this.setStep(this.max[i]), 50);
    }

    _emit() {
      this._uiUpdate();
      const st = { index: this.idx, step: this.step, max: this.max[this.idx], count: this.count };
      if (this.o.onChange) this.o.onChange(st);
      if (this.o.hash && !this.o.capture) { try { history.replaceState(null, '', '#' + (this.idx + 1)); } catch (e) {} }
      if (this.bc && !this._remote) this.bc.postMessage({ t: 'state', i: this.idx, s: this.step, src: this.id });
    }
    _uiUpdate() {
      const n = this.count;
      this.progress.style.transform = `scaleX(${n > 1 ? (this.idx + 1) / n : 1})`;
      if (this._pos) this._pos.textContent = `${this.idx + 1} / ${n}`;
    }
    _onRemote(m) {
      if (!m || m.src === this.id) return;
      this._remote = true;
      try {
        if (m.t === 'state') this.goto(m.i, m.s, { silent: false });
        else if (m.t === 'theme') this.setTheme(m.name, true);
        else if (m.t === 'pen') { this.strokes = m.strokes || {}; this._drawPen(); }
        else if (m.t === 'black') this.setBlack(m.mode || null);
      } finally { this._remote = false; }
      if (this.o.onRemote) this.o.onRemote(m);
    }
    post(m) { if (this.bc) this.bc.postMessage(Object.assign({ src: this.id }, m)); }

    _toast(msg) {
      this.toast.textContent = msg; this.toast.classList.add('show');
      clearTimeout(this._tt); this._tt = setTimeout(() => this.toast.classList.remove('show'), 1500);
    }

    // ───────── UI 툴바 ─────────
    _buildUI() {
      const b = (icon, title, fn, cls) => { const x = h('button', { title, type: 'button' + '' }); x.append(ico(icon)); x.addEventListener('click', e => { e.stopPropagation(); fn(); }); if (cls) x.className = cls; return x; };
      this._pos = h('span', { class: 'pos' }, '1 / 1');
      this._penBtn = b('pen', '펜 (D)', () => this.togglePen());
      this._laserBtn = b('laser', '레이저 포인터 (L)', () => this.toggleLaser());
      this.colorBox = h('div', { class: 'tp-pencolors' });
      ['#ff3b5c', '#ffd23f', '#3ddc84', '#38bdf8', '#ffffff'].forEach(c => { const i = h('i'); i.style.background = c; i.addEventListener('click', e => { e.stopPropagation(); this.penColor = c; this.eraser = false; this._paintColors(); }); this.colorBox.append(i); });
      const ui = h('div', { class: 'tp-ui' },
        b('left', '이전 (←)', () => this.prev()), this._pos, b('right', '다음 (→)', () => this.next()),
        h('span', { class: 'sep' }),
        b('grid', '개요 (O)', () => this.toggleOverview()), this._penBtn, this.colorBox, this._laserBtn,
        h('span', { class: 'sep' }),
        b('theme', '테마 (T)', () => this.cycleTheme()));
      if (this.o.onPresenter) ui.append(b('monitor', '발표자 뷰 (P)', () => this.o.onPresenter()));
      ui.append(b('max', '전체화면 (F)', () => this.toggleFullscreen()), b('help', '도움말 (?)', () => this.toggleHelp()));
      if (this.o.onExit) ui.append(h('span', { class: 'sep' }), b('close', '발표 종료 (Esc)', () => this.o.onExit()));
      this.ui = ui; this.stage.append(ui);
      this._paintColors();
    }
    _paintColors() { if (!this.colorBox) return; [...this.colorBox.children].forEach(i => i.classList.toggle('on', !this.eraser && i.style.background.replace(/\s/g, '') === this._hexToRgb(this.penColor))); }
    _hexToRgb(hx) { const m = /^#(..)(..)(..)$/.exec(hx); return m ? `rgb(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)})` : hx; }

    // ───────── 개요 / 도움말 ─────────
    _buildOverview() {
      this._ov = h('div', { class: 'tp-overview' });
      this.stage.append(this._ov);
      this._ov.addEventListener('click', e => { if (e.target === this._ov || e.target.classList.contains('ov-grid')) this.toggleOverview(false); e.stopPropagation(); });
    }
    _refreshOverview() { if (this._ov && this._ov.classList.contains('show')) this._fillOverview(); }
    toggleOverview(force) {
      const on = force != null ? force : !this._ov.classList.contains('show');
      if (on) { this._fillOverview(); this._ov.classList.add('show'); this._fitOverview(); }
      else this._ov.classList.remove('show');
    }
    _fillOverview() {
      this._ov.textContent = '';
      this._ov.append(h('div', { class: 'ov-head' }, `${this.model.meta.title || '슬라이드 개요'} · ${this.count}장 — 클릭해서 이동, Esc로 닫기`));
      const grid = h('div', { class: 'ov-grid' });
      this.model.slides.forEach((sm, i) => {
        const r = R.renderSlide(this.model, i, { base: this.o.base, assets: this.o.assets, static: true });
        const box = h('div', { class: 'ov-box' }, r.el);
        const item = h('div', { class: 'ov-item' + (i === this.idx ? ' cur' : '') }, h('span', { class: 'ov-n' }, i + 1), box);
        item.title = sm.title;
        item.addEventListener('click', e => { e.stopPropagation(); this.toggleOverview(false); this.goto(i, 0, { dir: i >= this.idx ? 1 : -1 }); });
        grid.append(item);
      });
      this._ov.append(grid);
      this._ovTheme();
    }
    _ovTheme() { this._ov.dataset.theme = this.stage.dataset.theme; this._themeKeys.forEach(k => this._ov.style.setProperty(k, this.stage.style.getPropertyValue(k))); }
    _fitOverview() {
      this._ov.querySelectorAll('.ov-box').forEach(box => {
        const sc = box.clientWidth / this.cw, sl = box.firstChild;
        sl.style.width = this.cw + 'px'; sl.style.transform = `scale(${sc})`;
        R.layoutDynamic(sl);
        sl.querySelectorAll('[data-anim]').forEach(x => x.classList.add('on'));
        sl.querySelectorAll('canvas.slide-fx').forEach(cv => FX.drawFrozen(cv));
        R.runCounters(sl, true);
      });
    }
    _buildHelp() {
      this._hp = h('div', { class: 'tp-help' });
      const dl = h('dl');
      HELP.forEach(([k, v]) => { const dt = h('dt'); k.split(/\s+/).forEach(x => { if (x === '/' || x === '+') dt.append(' ' + x + ' '); else dt.append(h('kbd', null, x)); }); dl.append(dt, h('dd', null, v)); });
      this._hp.append(h('div', { class: 'hp' }, h('h4', null, '단축키'), dl));
      this._hp.addEventListener('click', e => { e.stopPropagation(); this.toggleHelp(false); });
      this.stage.append(this._hp);
    }
    toggleHelp(force) { this._hp.classList.toggle('show', force != null ? force : !this._hp.classList.contains('show')); }

    // ───────── 펜 / 레이저 / 블랙아웃 / 전체화면 ─────────
    togglePen(force) {
      this.penOn = force != null ? force : !this.penOn;
      this.overlay.classList.toggle('pen-on', this.penOn);
      if (this._penBtn) this._penBtn.classList.toggle('on', this.penOn);
      if (this.colorBox) this.colorBox.classList.toggle('show', this.penOn);
      if (this.penOn && this.laserOn) this.toggleLaser(false);
      this._toast(this.penOn ? '펜 켜짐 (E 지우개 · C 전체 지우기)' : '펜 꺼짐');
    }
    toggleLaser(force) {
      this.laserOn = force != null ? force : !this.laserOn;
      this.stage.classList.toggle('laser', this.laserOn);
      this.laser.style.display = this.laserOn ? 'block' : 'none';
      if (this._laserBtn) this._laserBtn.classList.toggle('on', this.laserOn);
      if (this.laserOn && this.penOn) this.togglePen(false);
      this._toast(this.laserOn ? '레이저 포인터' : '레이저 꺼짐');
    }
    setBlack(mode) {
      const on = mode && this._bk !== mode;
      this._bk = on ? mode : null;
      this.blackout.style.display = on ? 'block' : 'none';
      this.blackout.classList.toggle('white', mode === 'white');
      this.stage.classList.toggle('blackout-on', !!on);
      if (on) this._toast(mode === 'white' ? '화면 하얗게 (W 다시 누르면 복귀)' : '화면 검게 (B 다시 누르면 복귀)');
      // 발표자 뷰에서 누른 블랙/화이트가 청중 화면에도 적용되도록 창 사이로 알립니다.
      if (this.bc && !this._remote) this.bc.postMessage({ t: 'black', mode: this._bk, src: this.id });
    }
    get blackoutMode() { return this._bk || null; }
    toggleFullscreen() {
      const el = this.container;
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (el.requestFullscreen) el.requestFullscreen().catch(() => this._toast('전체화면을 허용하지 않는 환경입니다'));
    }
    _strokeList() { return this.strokes[this.idx] || (this.strokes[this.idx] = []); }
    _drawPen() {
      const g = this.penCv.getContext('2d');
      g.clearRect(0, 0, 1920, 1080);
      (this.strokes[this.idx] || []).forEach(s => this._drawStroke(g, s));
    }
    _drawStroke(g, s) {
      if (!s.pts.length) return;
      g.save();
      g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = s.w; g.strokeStyle = s.c;
      g.globalCompositeOperation = s.e ? 'destination-out' : 'source-over';
      g.beginPath(); g.moveTo(s.pts[0][0], s.pts[0][1]);
      if (s.pts.length === 1) g.lineTo(s.pts[0][0] + 0.1, s.pts[0][1]);
      for (let i = 1; i < s.pts.length; i++) g.lineTo(s.pts[i][0], s.pts[i][1]);
      g.stroke(); g.restore();
    }
    _penPoint(e) { const r = this.penCv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 1920, (e.clientY - r.top) / r.height * 1080]; }
    _stagePoint(e) { const r = this.stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

    // ───────── 입력 ─────────
    _bind() {
      const st = this.stage;
      st.addEventListener('pointermove', e => {
        const [x, y] = this._stagePoint(e);
        if (this.laserOn) this.laser.style.transform = `translate(${x}px,${y}px)`;
        if (this.cur) { const cv = this.cur.querySelector('canvas.slide-fx'); if (cv) FX.pointer(cv, (x - this.tx) / (this.cw * this.scale), (y - this.ty) / (1080 * this.scale)); }
        this._wake();
      });
      st.addEventListener('pointerdown', () => { if (this.o.keyboard === 'focus') st.focus({ preventScroll: true }); });
      // 펜
      let cur = null;
      this.penCv.addEventListener('pointerdown', e => {
        if (!this.penOn) return;
        e.preventDefault(); this.penCv.setPointerCapture(e.pointerId);
        cur = { c: this.penColor, w: this.eraser ? 46 : 7, e: this.eraser, pts: [this._penPoint(e)] };
        this._strokeList().push(cur); this._drawPen();
      });
      this.penCv.addEventListener('pointermove', e => { if (cur) { cur.pts.push(this._penPoint(e)); this._drawPen(); } });
      const end = () => { if (cur) { cur = null; if (this.bc) this.bc.postMessage({ t: 'pen', strokes: this.strokes, src: this.id }); } };
      this.penCv.addEventListener('pointerup', end); this.penCv.addEventListener('pointercancel', end);
      // 클릭으로 넘기기 (발표 모드)
      st.addEventListener('click', e => {
        if (!this.o.click || this.penOn) return;
        if (e.target.closest('.tp-opts,.tp-reveal,.tp-tabs,.tp-audio,a,video,.tp-ui,.tp-overview,.tp-help,.tp-editable,.tp-box.tilt')) return;
        if (this._ov.classList.contains('show')) return;
        this.next();
      });
      st.addEventListener('contextmenu', e => { if (this.o.click) { e.preventDefault(); this.prev(); } });
      // 터치 스와이프
      let sx = 0, sy = 0;
      st.addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
      st.addEventListener('touchend', e => {
        if (!this.o.click) return;
        const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { dx < 0 ? this.next() : this.prev(); }
      }, { passive: true });
      // 키보드
      this._kd = e => this._key(e);
      (this.o.keyboard === 'global' ? document : st).addEventListener('keydown', this._kd);
      document.addEventListener('fullscreenchange', this._fs = () => { this.fit(); setTimeout(() => this.fit(), 120); });
    }
    _wake() {
      if (!this.o.ui && !this.o.click) return;
      this.stage.classList.add('ui-on'); this.stage.classList.remove('ui-off');
      clearTimeout(this._idle);
      if (this.o.mode === 'present' || this.o.mode === 'viewer') this._idle = setTimeout(() => { this.stage.classList.remove('ui-on'); if (!this.laserOn) this.stage.classList.add('ui-off'); }, 2400);
    }
    _key(e) {
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.altKey || (e.metaKey && e.key !== 'z')) return;
      const k = e.key;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (/^[0-9]$/.test(k) && !e.ctrlKey) { this._num += k; this._toast('이동: ' + this._num); clearTimeout(this._nt); this._nt = setTimeout(() => { this._num = ''; }, 2500); stop(); return; }
      if (k === 'Enter' && this._num) { this.goto(parseInt(this._num) - 1, 0); this._num = ''; stop(); return; }
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { if (this.penOn) { this._strokeList().pop(); this._drawPen(); stop(); } return; }
      if (e.ctrlKey) return;
      switch (k) {
        case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ': case 'Enter': stop(); this.next(); break;
        case 'ArrowLeft': case 'ArrowUp': case 'PageUp': case 'Backspace': stop(); this.prev(); break;
        case 'Home': stop(); this.goto(0, 0, { dir: -1 }); break;
        case 'End': stop(); this.goto(this.count - 1, 0, { dir: 1 }); break;
        case 'Escape':
          if (this._hp.classList.contains('show')) { this.toggleHelp(false); stop(); }
          else if (this._ov.classList.contains('show')) { this.toggleOverview(false); stop(); }
          else if (this.penOn) { this.togglePen(false); stop(); }
          else if (this.laserOn) { this.toggleLaser(false); stop(); }
          else if (this.o.onExit) { stop(); this.o.onExit(); }
          break;
        default: {
          const c = k.toLowerCase();
          if (c === 'f') { stop(); this.toggleFullscreen(); }
          else if (c === 'o') { stop(); this.toggleOverview(); }
          else if (c === 'p' && this.o.onPresenter) { stop(); this.o.onPresenter(); }
          else if (c === 'l') { stop(); this.toggleLaser(); }
          else if (c === 'd') { stop(); this.togglePen(); }
          else if (c === 'e' && this.penOn) { stop(); this.eraser = !this.eraser; this._paintColors(); this._toast(this.eraser ? '지우개' : '펜'); }
          else if (c === 'c' && this.penOn) { stop(); this.strokes[this.idx] = []; this._drawPen(); if (this.bc) this.bc.postMessage({ t: 'pen', strokes: this.strokes, src: this.id }); }
          else if (c === 'b') { stop(); this.setBlack('black'); }
          else if (c === 'w') { stop(); this.setBlack('white'); }
          else if (c === 't') { stop(); this.cycleTheme(); }
          else if (c === 'q') { stop(); FX.setLevel(FX.level === 0 ? 2 : 0); this._toast(FX.level === 0 ? '저사양 모드 켜짐' : '효과 켜짐'); }
          else if (k === '?' || c === 'h') { stop(); this.toggleHelp(); }
        }
      }
    }

    destroy() {
      this.ro.disconnect();
      if (this.bc) this.bc.close();
      (this.o.keyboard === 'global' ? document : this.stage).removeEventListener('keydown', this._kd);
      document.removeEventListener('fullscreenchange', this._fs);
      FX.stopAll();
      this.stage.remove();
    }
  }

  root.TrayPlayer = Player;
})(typeof self !== 'undefined' ? self : this);
