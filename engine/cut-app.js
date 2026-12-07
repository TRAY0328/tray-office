/*
 * TRAY Office · 영상(TRAY Cut) 화면
 *
 *   ?cut=<이름>   영상 프로젝트 편집 화면 (Office 안 iframe → /cut/)
 *   ?cut=         프로젝트가 없거나 고르지 않음 → 빈 화면에서 새로 만들기
 *
 *   실제 편집 화면은 TRAY Cut 의 확인 화면입니다. Office 서버가 /cut/ 으로 중계합니다.
 *   Cut 화면은 읽기 전용이고, 수정은 AI 가 코드(.cut.html)로 하고 사람은 채팅·메모로 요청합니다.
 */
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  const $ = (s, r) => (r || document).querySelector(s);
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      if (k === 'class') el.className = attrs[k];
      else if (k === 'html') el.innerHTML = attrs[k];
      else if (k.startsWith('on') && typeof attrs[k] === 'function') el.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] != null) el.setAttribute(k, attrs[k]);
    }
    kids.flat().forEach(c => { if (c == null || c === false) return; el.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return el;
  };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  async function api(path, opts) {
    const r = await fetch(path, opts);
    if (!r.ok) { let m = r.statusText; try { m = (await r.json()).error || m; } catch (e) {} throw new Error(m); }
    return r.json();
  }
  const post = (path, body, method) => api(path, { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  class CutEditor {
    constructor(root) {
      this.root = root;
      this.name = q.get('cut') || '';
      this.videos = [];
      this.info = null;
      this.loaded = false;
    }

    async start() {
      this.root.className = 'cut-editor';
      document.body.classList.add('on-cut');
      this.buildUI();
      await this.refresh({ first: true });
      this.connect();
    }

    // ───── UI ─────
    buildUI() {
      const r = this.root;
      const btn = (label, fn, cls, title) => { const b = h('button', { class: 'btn ' + (cls || ''), type: 'button', title: title || '' }, label); b.addEventListener('click', fn); return b; };
      this.sel = h('select', { class: 'sel', title: '영상 프로젝트 선택' });
      this.sel.addEventListener('change', () => { if (this.sel.value) this.open(this.sel.value); });

      this.status = h('span', { class: 'pill' }, '연결 중…');
      this.ffPill = h('span', { class: 'pill', title: 'ffmpeg 준비 상태' }, 'ffmpeg 확인 중');

      this.frame = h('iframe', { class: 'cut-frame', title: 'TRAY Cut 편집 화면', allow: 'fullscreen', referrerpolicy: 'same-origin' });
      this.frame.addEventListener('load', () => {
        this.loaded = true; this.frame.classList.add('on'); if (this.loading) this.loading.hidden = true;
        this.localizeFrame();
      });
      this.loading = h('div', { class: 'cut-loading' }, '편집 화면을 준비하는 중…');

      this.empty = h('div', { class: 'cut-empty', hidden: true },
        h('div', { class: 'ce-ico' }, '🎬'),
        h('h2', null, '영상 프로젝트가 없습니다'),
        h('p', null, 'TRAY Cut 은 영상을 코드(.cut.html)로 표현하고, AI 가 그 코드를 고쳐서 편집합니다.'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => this.newProject() }, '새 영상 프로젝트 만들기'),
        h('p', { class: 'ce-note' }, '렌더·미리보기에는 ffmpeg 가 필요합니다 · 원본 영상은 절대 수정되지 않습니다'));

      this.hint = h('div', { class: 'cut-hint' },
        h('span', null, h('b', null, '읽기 전용 확인 화면'), ' — 수정은 AI 가 코드로, 요청은 오른쪽 ', h('b', null, '채팅'), ' 탭에서.'),
        h('span', { class: 'grow' }),
        this.meta = h('span', { class: 'cut-meta' }, ''));

      const top = h('header', { class: 'topbar' },
        h('div', { class: 'logo' }, h('i', { class: 'cut' }), h('span', null, '영상')),
        this.sel,
        btn('＋', () => this.newProject(), 'icon', '새 영상 프로젝트'),
        btn('새 창', () => this.openWindow(), '', '편집 화면을 새 창으로'),
        btn('↻', () => this.reload(), 'icon', '화면 새로고침'),
        h('span', { class: 'grow' }),
        this.ffPill,
        this.status,
        btn('작업 폴더', () => this.folder(), '', '작업 폴더 경로 보기'),
        (window.TrayOfficeUI ? window.TrayOfficeUI.helpButton('cut') : null),
        (window.TRAY_I18N ? window.TRAY_I18N.settingsButton() : h('span')));

      r.append(top, this.hint, h('main', { class: 'cut-stage' }, this.loading, this.frame, this.empty), this.toastEl = h('div', { class: 'toast' }));
      document.title = '영상 · TRAY Cut';
    }

    // The embedded TRAY Cut editor is a separately vendored app; the same dictionary
    // localizes its chrome from the Office side (same origin, nothing in Cut is modified).
    localizeFrame() {
      if (!window.TRAY_I18N || window.TRAY_I18N.lang === 'ko') return;
      let doc;
      try { doc = this.frame.contentDocument; } catch (e) { return; }
      if (!doc || !doc.body || doc.querySelector('script[data-office-i18n]')) return;
      const s = doc.createElement('script');
      s.src = '/engine/i18n.js';
      s.setAttribute('data-office-i18n', '');
      doc.head.append(s);
    }

    toast(msg, bad) {
      this.toastEl.textContent = msg;
      this.toastEl.classList.toggle('bad', !!bad);
      this.toastEl.classList.add('show');
      clearTimeout(this._tt);
      this._tt = setTimeout(() => this.toastEl.classList.remove('show'), 3200);
    }

    // ───── 목록/상태 ─────
    async refresh(opts) {
      opts = opts || {};
      try { this.info = await api('/api/cut/info'); } catch (e) { this.info = null; }
      this.videos = (this.info && this.info.projects) || [];
      const f = (this.info && this.info.ffmpeg) || {};
      this.ffPill.className = 'pill ' + (f.ffmpeg ? 'ok' : 'bad');
      this.ffPill.textContent = f.ffmpeg ? `ffmpeg ${f.version || ''}`.trim() : 'ffmpeg 없음';
      this.ffPill.title = f.ffmpeg ? `렌더·미리보기 가능 (${f.path})` : 'ffmpeg 를 찾지 못했습니다 — 미리보기·렌더가 되지 않습니다. PATH 또는 TRAY_CUT_FFMPEG 환경변수로 지정하세요.';

      const prev = this.name;
      this.sel.textContent = '';
      if (!this.videos.length) this.sel.append(h('option', { value: '' }, '(영상 없음)'));
      // 제목과 이름이 같으면(대부분) 그대로 — "이름 · 이름" 으로 겹쳐 보이지 않게
      this.videos.forEach(v => this.sel.append(h('option', { value: v.name, 'data-i18n-skip': '' }, v.title && v.title !== v.name ? `${v.title} · ${v.name}` : v.name)));
      if (this.name && !this.videos.some(v => v.name === this.name)) this.name = '';
      if (!this.name && this.videos.length) this.name = this.videos[0].name;
      this.sel.value = this.name || '';

      const empty = !this.videos.length;
      this.empty.hidden = !empty;
      this.frame.hidden = empty;
      if (empty) { this.status.className = 'pill'; this.status.textContent = '프로젝트 없음'; this.meta.textContent = ''; this.frame.removeAttribute('src'); this.frame.hidden = true; if (this.loading) this.loading.hidden = true; return; }

      this.updateStatus();
      if (opts.first || prev !== this.name || !this.frame.getAttribute('src')) this.open(this.name, true);
    }

    updateStatus() {
      const v = this.videos.find(x => x.name === this.name);
      if (!v) { this.status.className = 'pill'; this.status.textContent = '-'; return; }
      const errs = v.errors || 0;
      this.status.className = 'pill ' + (errs ? 'bad' : 'ok');
      this.status.textContent = errs ? `오류 ${errs}` : '정상';
      this.meta.textContent = window.TRAY_I18N && window.TRAY_I18N.lang !== 'ko' ? `${v.clips === 1 ? '1 clip' : (v.clips || 0) + ' clips'} · modified ${window.TRAY_I18N.date(v.mtime)}` : `클립 ${v.clips || 0} · ${new Date(v.mtime).toLocaleString('ko-KR')} 수정`;
    }

    // ───── 화면 열기 ─────
    open(name, silent) {
      if (!name) return;
      this.name = name;
      this.sel.value = name;
      const url = '/cut/?p=' + encodeURIComponent(name);
      if (this.frame.getAttribute('src') !== url) { this.frame.classList.remove('on'); if (this.loading) this.loading.hidden = false; }
      this.frame.setAttribute('src', url);
      if (!silent) history.replaceState(null, '', '?cut=' + encodeURIComponent(name));
      this.updateStatus();
    }
    reload() {
      if (!this.name) return;
      const src = this.frame.getAttribute('src') || '/cut/';
      this.frame.setAttribute('src', 'about:blank');
      setTimeout(() => { this.frame.setAttribute('src', src); }, 30);
      this.toast('편집 화면을 새로 열었습니다');
    }
    openWindow() {
      if (!this.name) return this.toast('먼저 영상 프로젝트를 만드세요', true);
      window.open('/cut/?p=' + encodeURIComponent(this.name), '_blank', 'width=1400,height=900');
    }
    async folder() {
      const root = (this.info && this.info.projectRoot) || '';
      const dir = (this.info && this.info.dir) || '';
      try { await navigator.clipboard.writeText(root); } catch (e) {}
      this.toast(root ? `작업 폴더: ${root}` : (dir ? 'TRAY Cut 프로그램: ' + dir : '정보 없음'));
    }

    // ───── 새 프로젝트 ─────
    newProject() {
      if (this.modal) { this.modal.querySelector('input').focus(); return; }
      const input = h('input', { class: 'ce-input', placeholder: '예: 가을 브이로그', maxlength: '64', autocomplete: 'off' });
      const err = h('p', { class: 'ce-err' }, '');
      const close = () => { this.modal.remove(); this.modal = null; document.removeEventListener('keydown', onKey); };
      const submit = async () => {
        const name = input.value.trim();
        if (!name) { err.textContent = '이름을 입력하세요.'; return; }
        try {
          const r = await post('/api/cut/new', { name });
          close();
          await this.refresh();
          this.open(r.name);
          this.toast(`"${r.name}" 을(를) 만들었습니다`);
        } catch (e) { err.textContent = e.message; }
      };
      const onKey = e => { if (e.key === 'Escape') close(); if (e.key === 'Enter' && document.activeElement === input) { e.preventDefault(); submit(); } };
      document.addEventListener('keydown', onKey);
      this.modal = h('div', { class: 'modal' },
        h('div', { class: 'dialog cut-dialog' },
          h('h3', null, '새 영상 프로젝트'),
          h('p', null, '작업 폴더에 ', h('code', null, '이름.cut.html'), ' 파일을 만들고 편집 화면을 엽니다.'),
          input,
          err,
          h('div', { class: 'ce-actions' },
            h('button', { class: 'btn primary', type: 'button', onclick: submit }, '만들기'),
            h('button', { class: 'btn', type: 'button', onclick: close }, '취소'))));
      document.body.append(this.modal);
      setTimeout(() => input.focus(), 30);
    }

    // ───── 실시간: 다른 곳에서 프로젝트가 생기면 목록 갱신 ─────
    connect() {
      try {
        const es = new EventSource('/events');
        es.addEventListener('cut', () => { this.refresh(); });
        this.es = es;
      } catch (e) { /* 폴링 없이도 동작 */ }
    }
  }

  function main() {
    if (q.get('cut') == null) return;
    const ed = new CutEditor($('#app'));
    window.__cutEditor = ed;
    ed.start().then(() => { document.body.dataset.ready = '1'; }).catch(e => {
      $('#app').innerHTML = `<div class="cut-empty"><h2>영상 화면을 열지 못했습니다</h2><p>${esc(e && e.message)}</p></div>`;
      document.body.dataset.ready = '1';
    });
  }
  window.TrayCutApp = { main, CutEditor };
  if (window.TRAY_I18N) window.TRAY_I18N.ready(main); else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main); else main();
})();
