/*
 * TRAY Office · 앱 안 AI 대화창
 *
 *  - 코드포인트·코글·코셀 어느 화면에서나 오른쪽 슬라이드 패널로 열립니다.
 *  - 위쪽에 공식 CLI 연결 상태 배지 + "자동 연결" 버튼이 있습니다.
 *  - 대화는 /api/ai/chat 으로 연결된 공식 CLI(claude·codex·gemini)에 전달되고,
 *    CLI 가 작업 폴더의 파일을 고치면 실시간 연결(SSE)로 지금 화면이 곧바로 갱신됩니다.
 *  - CLI 가 없는 환경에서도 대화창은 깨지지 않고, 연결 진단·설치 안내를 보여 줍니다.
 */
(function () {
  'use strict';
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
  const q = new URLSearchParams(location.search);

  // 발표 화면·캡처·인쇄·발표자 뷰에서는 대화창을 띄우지 않습니다.
  if (q.get('view') === 'presenter' || q.get('capture') || q.get('print') || window.__TRAY_EMBED__) return;

  function context() {
    if (q.get('doc') || q.get('view') === 'doc') return { kind: 'doc', name: q.get('doc') || '' };
    if (q.get('sheet') != null) return { kind: 'sheet', name: q.get('sheet') || '' };
    if (q.get('cut') != null) return { kind: 'cut', name: q.get('cut') || '' };
    if (q.get('deck')) return { kind: 'deck', name: q.get('deck') || '' };
    return { kind: '', name: '' };
  }
  const KIND_LABEL = { deck: '코드포인트', doc: '코글', sheet: '코셀', cut: 'TRAY Cut' };

  const state = { open: false, status: null, cli: localStorage.getItem('tray.chat.cli') || '', busy: false, msgs: [] };
  let els = null;

  async function api(path, opts) {
    const r = await fetch(path, opts);
    let body = null;
    try { body = await r.json(); } catch (e) {}
    if (!r.ok) throw new Error((body && (body.error || body.message)) || r.statusText);
    return body;
  }
  const post = (p, b) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });

  // ───────── 화면 만들기 ─────────
  function build() {
    const badge = h('button', { class: 'tc-badge', type: 'button', title: '공식 CLI 연결 상태 — 눌러서 자동 연결' }, h('i', { class: 'dot' }), h('span', null, '확인 중…'));
    badge.addEventListener('click', () => autoConnect());
    const sel = h('select', { class: 'tc-sel', title: '대화할 공식 CLI' });
    sel.addEventListener('change', () => { state.cli = sel.value; localStorage.setItem('tray.chat.cli', state.cli); });
    const connectBtn = h('button', { class: 'tc-btn small', type: 'button', title: '감지된 공식 CLI 에 TRAY Office MCP 를 자동 등록합니다' }, '자동 연결');
    connectBtn.addEventListener('click', () => autoConnect());
    const closeBtn = h('button', { class: 'tc-x', type: 'button', title: '닫기 (Esc)' }, '✕');
    closeBtn.addEventListener('click', () => toggle(false));

    const head = h('div', { class: 'tc-head' },
      h('div', { class: 'tc-title' }, h('b', null, 'AI 대화'), h('span', { class: 'tc-ctx' }, '')),
      h('div', { class: 'tc-statusline' }, badge, sel, connectBtn, h('span', { class: 'grow' }), closeBtn));

    const list = h('div', { class: 'tc-list' });
    const hint = h('div', { class: 'tc-hint' });
    const input = h('textarea', { class: 'tc-input', rows: '3', placeholder: '예) 3번 슬라이드를 더 임팩트 있게 고쳐 줘', spellcheck: 'false' });
    const send = h('button', { class: 'tc-btn primary', type: 'button' }, '보내기 ⏎');
    const foot = h('div', { class: 'tc-foot' }, input, h('div', { class: 'tc-footbar' }, hint, h('span', { class: 'grow' }), send));

    const panel = h('section', { class: 'tray-chat', 'aria-label': 'AI 대화' }, head, list, foot);
    const fab = h('button', { class: 'tray-chat-fab', type: 'button', title: 'AI 대화 (Ctrl+J)' }, h('i'), h('span', null, 'AI 대화'));
    fab.addEventListener('click', () => toggle());
    send.addEventListener('click', () => submit());
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
      if (e.key === 'Escape') { toggle(false); }
    });
    document.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') { e.preventDefault(); toggle(); }
      else if (e.key === 'Escape' && state.open && document.activeElement !== input) toggle(false);
    });
    document.body.append(fab, panel);
    els = { panel, fab, badge, sel, connectBtn, list, input, send, hint, ctx: $('.tc-ctx', head), title: $('.tc-title b', head) };
  }

  function setBadge(kind, text) {
    els.badge.className = 'tc-badge ' + (kind || '');
    els.badge.querySelector('span').textContent = text;
  }

  // ───────── 상태 ─────────
  async function refresh() {
    let st = null;
    try { st = await api('/api/cli/status'); } catch (e) { st = null; }
    state.status = st;
    const ctxEl = els.ctx;
    const c = context();
    ctxEl.textContent = c.kind ? `${KIND_LABEL[c.kind]} · ${c.name || '(이름 없음)'}` : '시작 화면';
    if (!st) { setBadge('bad', '서버 연결 없음'); els.sel.disabled = true; return renderHint(); }
    const det = st.detected || [], con = st.connected || [];
    if (!det.length) setBadge('bad', '공식 CLI 없음');
    else if (!con.length) setBadge('warn', `${det.length}개 감지 · 미연결`);
    else setBadge('ok', `${con.length}/${det.length} 연결됨`);

    els.sel.textContent = '';
    det.forEach(d => els.sel.append(h('option', { value: d.id }, `${d.label}${con.includes(d.id) ? ' ✓' : ''}`)));
    if (!det.length) els.sel.append(h('option', { value: '' }, 'CLI 없음'));
    const pick = det.find(d => d.id === state.cli) ? state.cli : (st.ai && st.ai.default) || (det[0] && det[0].id) || '';
    state.cli = pick;
    if (pick) { try { els.sel.value = pick; } catch (e) {} }
    els.sel.disabled = !det.length;
    els.send.disabled = state.busy || !det.length;
    els.input.placeholder = det.length ? '무엇을 하면 될지 말해 주세요 (예: 3번 슬라이드를 더 임팩트 있게)' : '공식 AI CLI 를 설치하면 여기서 바로 대화할 수 있습니다';
    renderHint();
  }

  function renderHint() {
    const st = state.status, el = els.hint;
    el.textContent = '';
    if (!st) { el.append('앱 서버에 연결되지 않았습니다.'); return; }
    const det = st.detected || [], con = st.connected || [];
    if (!det.length) {
      el.append(h('b', null, '설치 안내 '), '터미널에서 아래 명령 중 하나를 실행하세요.');
      const box = h('div', { class: 'tc-install' });
      (st.known || []).forEach(k => {
        const row = h('div', { class: 'tc-inst' }, h('b', null, k.label), h('code', null, k.install),
          (() => { const b = h('button', { class: 'tc-btn tiny', type: 'button' }, '복사'); b.addEventListener('click', () => { navigator.clipboard && navigator.clipboard.writeText(k.install); b.textContent = '복사됨'; }); return b; })());
        box.append(row);
      });
      el.append(box);
      return;
    }
    if (!con.length) { el.append(h('b', null, '아직 연결되지 않았습니다. '), '"자동 연결"을 누르면 MCP 서버와 작업 폴더가 등록됩니다.'); return; }
    const c = context();
    el.append(h('b', null, '연결됨 '), con.join(', '), ' · ', st.path && st.path.registered ? 'PATH 등록됨' : 'PATH 미등록',
      c.kind ? ' — 고친 내용은 화면에 바로 반영됩니다.' : '');
  }

  async function autoConnect() {
    if (state.busy) return;
    state.busy = true;
    setBadge('warn', '자동 연결 중…');
    els.connectBtn.disabled = true;
    try {
      const r = await post('/api/cli/connect', { cli: 'all', registerPath: true });
      await refresh();
      const ok = (r.results || []).filter(x => x.ok).map(x => x.id);
      push('system', ok.length ? `자동 연결 완료: ${ok.join(', ')} — 이제 대화를 시작할 수 있습니다.` : '자동 연결할 공식 CLI 를 찾지 못했습니다. 아래 설치 안내를 확인해 주세요.');
    } catch (e) {
      push('system', '자동 연결에 실패했습니다: ' + e.message);
      await refresh();
    } finally {
      state.busy = false; els.connectBtn.disabled = false;
    }
  }

  // ───────── 대화 ─────────
  function bubble(role, text) {
    const b = h('div', { class: 'tc-msg ' + role });
    if (role === 'system') { b.textContent = text; return b; }
    b.append(h('div', { class: 'tc-who' }, role === 'user' ? '나' : (state.cli || 'AI')));
    const body = h('div', { class: 'tc-text' });
    body.textContent = text;
    b.append(body);
    return b;
  }
  function push(role, text) {
    state.msgs.push({ role, text, at: Date.now() });
    els.list.append(bubble(role, text));
    els.list.scrollTop = els.list.scrollHeight;
    return els.list.lastChild;
  }

  async function submit() {
    if (state.busy) return;
    const text = els.input.value.trim();
    if (!text) return;
    if (!state.status || !(state.status.detected || []).length) { push('system', '공식 AI CLI 가 필요합니다. 위 설치 안내를 확인해 주세요.'); return; }
    els.input.value = '';
    push('user', text);
    const c = context();
    state.busy = true; els.send.disabled = true; els.input.disabled = true;
    const wait = push('assistant', '');
    wait.classList.add('thinking');
    wait.querySelector('.tc-who').textContent = (state.cli || 'AI') + ' · 생각 중…';
    wait.querySelector('.tc-text').textContent = '⏳ 작업 중입니다. 파일을 고치면 화면이 곧바로 갱신됩니다.';
    try {
      const r = await post('/api/ai/chat', { cli: state.cli, message: text, kind: c.kind, name: c.name });
      wait.classList.remove('thinking');
      wait.querySelector('.tc-who').textContent = (r.label || state.cli || 'AI') + (r.ms ? ` · ${(r.ms / 1000).toFixed(1)}초` : '');
      wait.querySelector('.tc-text').textContent = r.ok ? (r.text || '(응답 본문이 없습니다)') : `⚠ ${r.message || r.error || '실행 실패'}${r.stderr ? '\n\n' + r.stderr : ''}`;
      if (!r.ok && r.error === 'no-cli') refresh();
      if (r.ok) { wait.classList.add('done'); nudgeRefresh(); }
    } catch (e) {
      wait.classList.remove('thinking');
      wait.querySelector('.tc-who').textContent = '오류';
      wait.querySelector('.tc-text').textContent = '⚠ ' + e.message;
    } finally {
      state.busy = false; els.send.disabled = false; els.input.disabled = false; els.input.focus();
      els.list.scrollTop = els.list.scrollHeight;
    }
  }

  // AI 가 파일을 고친 뒤: 실시간 연결이 없어도 지금 화면을 새로 읽습니다.
  function nudgeRefresh() {
    try { window.dispatchEvent(new CustomEvent('tray:refresh', { detail: context() })); } catch (e) {}
    const ed = window.__editor;
    if (ed && ed.mode === 'server' && ed.name) {
      fetch('/api/deck?name=' + encodeURIComponent(ed.name)).then(r => r.json()).then(d => {
        if (d && d.hash && d.hash !== ed.lastHash && !(document.activeElement === ed.code && ed.dirty)) {
          ed.lastHash = d.hash; ed.apply(d.source, { external: true });
          const st = ed.code.scrollTop; ed.code.value = ed.model.source; ed.code.scrollTop = st; ed.updateGutter();
        }
      }).catch(() => {});
    }
  }

  function toggle(force) {
    const on = force != null ? force : !state.open;
    state.open = on;
    els.panel.classList.toggle('open', on);
    els.fab.classList.toggle('hidden', on);
    if (on) { refresh(); setTimeout(() => els.input.focus(), 180); }
  }

  function boot() {
    if (document.body.classList.contains('presenter-body') || document.body.classList.contains('viewer-body')) return;
    build();
    refresh();
    // 발표가 시작되면 대화창을 닫습니다(발표 화면을 가리지 않도록).
    const mo = new MutationObserver(() => {
      const presenting = !!document.querySelector('.present-layer');
      document.body.classList.toggle('tray-presenting', presenting);
      if (presenting && state.open) toggle(false);
    });
    mo.observe(document.body, { childList: true });
  }

  if (window.TRAY_I18N) window.TRAY_I18N.ready(boot); else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  window.TrayChat = { toggle, refresh, get state() { return state; } };
})();
