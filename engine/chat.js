/*
 * TRAY Office · 앱 안 AI 대화창
 *
 *  - 코드포인트·코글·코셀·영상 어느 화면에서나 오른쪽 슬라이드 패널로 열립니다.
 *  - 위쪽에 연결 상태 배지 + AI 선택. 누르면 「AI 연결 가이드」가 열립니다.
 *  - 대화는 /api/ai/chat 으로 갑니다. 공식 CLI(Claude Code·Codex·Gemini)가 있으면
 *    그 CLI 가, 없으면 연결해 둔 무료 로컬 AI(Ollama·LM Studio)나 API 키 AI 가 답합니다.
 *  - AI 가 작업 폴더의 파일을 고치면 실시간 연결(SSE)로 지금 화면이 곧바로 갱신됩니다.
 *  - 아무것도 연결되지 않았어도 깨지지 않고, 무엇을 하면 되는지 안내합니다.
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
    if (q.get('doc') != null || q.get('view') === 'doc') return { kind: 'doc', name: q.get('doc') || '' };
    if (q.get('sheet') != null) return { kind: 'sheet', name: q.get('sheet') || '' };
    if (q.get('cut') != null) return { kind: 'cut', name: q.get('cut') || '' };
    if (q.get('deck') != null) return { kind: 'deck', name: q.get('deck') || '' };
    return { kind: '', name: '' };
  }
  const KIND_LABEL = { deck: '코드포인트', doc: '코글', sheet: '코셀', cut: 'TRAY Cut' };

  const state = {
    open: false, busy: false, msgs: [],
    cli: null,                       // /api/ai/diagnose 의 cli 상태
    providers: [],                   // [{id,label,ready,...}]
    pick: localStorage.getItem('tray.chat.provider') || '',
    lastChat: '',
  };
  let els = null;

  async function api(path, opts) {
    const r = await fetch(path, opts);
    let body = null;
    try { body = await r.json(); } catch (e) { /* 본문 없음 */ }
    if (!r.ok) {
      const err = new Error((body && (body.error || body.message)) || ('HTTP ' + r.status));
      err.body = body;
      throw err;
    }
    return body || {};
  }
  const post = (p, b) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });

  // ───────── 화면 만들기 ─────────
  function build() {
    const badge = h('button', { class: 'tc-badge', type: 'button', title: 'AI 연결 상태 — 눌러서 연결 가이드 열기' }, h('i', { class: 'dot' }), h('span', null, '확인 중…'));
    badge.addEventListener('click', () => openGuide());
    const sel = h('select', { class: 'tc-sel', title: '대화할 AI' });
    sel.addEventListener('change', () => { state.pick = sel.value; localStorage.setItem('tray.chat.provider', state.pick); renderHint(); });
    const connectBtn = h('button', { class: 'tc-btn small', type: 'button', title: 'AI 연결 가이드에서 무료 AI·API 키를 설정합니다' }, 'AI 연결');
    connectBtn.addEventListener('click', () => openGuide());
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

  function openGuide() {
    if (window.TrayAIGuide) window.TrayAIGuide.open();
    else toggle(false);
  }

  function setBadge(kind, text) {
    els.badge.className = 'tc-badge ' + (kind || '');
    els.badge.querySelector('span').textContent = text;
  }

  // ───────── 상태 ─────────
  async function refresh() {
    let d = null;
    try { d = await api('/api/ai/diagnose'); } catch (e) { d = null; }
    state.cli = d && d.cli;
    const list = (d && d.providers) || [];
    // 대화할 수 있는 것: 공식 CLI(연결됨) + 연결 확인된 로컬/API AI
    const options = [];
    const cliDet = (state.cli && state.cli.detected) || [];
    const cliCon = (state.cli && state.cli.connected) || [];
    if (cliDet.length) {
      const id = cliCon[0] || cliDet[0].id;
      const okCl = cliCon.length > 0;
      // CLI 는 MCP 등록 전에도 대화는 됩니다(파일 자동 반영만 연결이 필요).
      options.push({ id: 'cli:' + id, label: 'CLI · ' + (cliDet.find(x => x.id === id) || {}).label, ready: true, kind: 'cli', mcp: okCl });
    }
    list.forEach(p => options.push({ id: 'ai:' + p.id, label: p.label, ready: !!p.ready, kind: 'ai', state: p.state, error: p.error, hint: p.hint, needsKey: p.needsKey, custom: p.custom, group: p.group }));
    state.providers = options;

    const ready = options.filter(o => o.ready);
    const ctxEl = els.ctx;
    const c = context();
    ctxEl.textContent = '';
    if (!c.kind) ctxEl.append('시작 화면');
    else {
      ctxEl.append(KIND_LABEL[c.kind]);
      if (c.name) {
        ctxEl.append(' · ');
        const nm = h('span', { 'data-i18n-skip': '' }, c.name);
        ctxEl.append(nm);
      }
    }

    if (!d) { setBadge('bad', '서버 연결 없음'); els.sel.disabled = true; els.send.disabled = true; return renderHint(); }
    if (!ready.length) setBadge('bad', 'AI 연결 필요');
    else setBadge('ok', ready.length === 1 ? ready[0].label + ' 준비됨' : 'AI ' + ready.length + '개 준비됨');

    els.sel.textContent = '';
    const T = s => (window.TRAY_I18N ? window.TRAY_I18N.t(s) : s);
    const readyOpts = options.filter(o => o.ready);
    const otherOpts = options.filter(o => !o.ready);
    if (readyOpts.length) {
      const g = h('optgroup', { label: '바로 대화할 수 있는 AI' });
      readyOpts.forEach(o => g.append(h('option', { value: o.id }, T(o.label))));
      els.sel.append(g);
    }
    if (otherOpts.length) {
      const g = h('optgroup', { label: '연결이 필요한 AI (설정에서 연결)' });
      otherOpts.forEach(o => g.append(h('option', { value: o.id }, T(o.label) + ' · ' + (o.state === 'needs-key' ? T('키 필요') : o.group === 'local' ? T('실행 안 됨') : T('미연결')))));
      els.sel.append(g);
    }
    if (!options.length) els.sel.append(h('option', { value: '' }, 'AI 없음'));

    const pickable = readyOpts.length ? readyOpts : options;
    const keep = pickable.find(o => o.id === state.pick);
    state.pick = (keep || pickable[0] || {}).id || '';
    try { els.sel.value = state.pick; } catch (e) { /* ignore */ }
    els.sel.disabled = !options.length;
    els.send.disabled = state.busy;   // 연결이 없어도 눌러서 안내를 받을 수 있게
    els.input.placeholder = ready.length ? '무엇을 하면 될지 말해 주세요 (예: 3번 슬라이드를 더 임팩트 있게)' : '먼저 AI를 연결하세요 — 입력하면 연결 방법을 안내합니다';
    renderHint();
  }

  function renderHint() {
    const el = els.hint;
    el.textContent = '';
    const ready = state.providers.filter(o => o.ready);
    if (!ready.length) {
      el.append(h('b', null, 'AI가 아직 연결되지 않았습니다. '));
      const b = h('button', { class: 'tc-btn tiny', type: 'button' }, 'AI 연결 가이드 열기');
      b.addEventListener('click', openGuide);
      el.append(b, ' 무료 로컬 AI(Ollama)나 API 키 하나면 바로 대화할 수 있습니다.');
      return;
    }
    const cur = state.providers.find(o => o.id === state.pick);
    if (!cur) { el.append('대화할 AI를 고르세요.'); return; }
    if (!cur.ready) {
      el.append(h('b', null, cur.label + ' · 아직 연결되지 않았습니다. '), cur.error || '');
      const b = h('button', { class: 'tc-btn tiny', type: 'button' }, '설정 열기');
      b.addEventListener('click', openGuide);
      el.append(b);
      return;
    }
    const c = context();
    el.append(h('b', null, '연결됨 · ' + cur.label), c.kind ? ' — 고친 내용은 화면에 바로 반영됩니다.' : '');
    if (cur.kind === 'cli' && !cur.mcp) {
      el.append(' ');
      const b = h('button', { class: 'tc-btn tiny', type: 'button' }, 'MCP 등록');
      b.addEventListener('click', openGuide);
      el.append(b);
    }
  }

  // ───────── 대화 ─────────
  function bubble(role, text) {
    const b = h('div', { class: 'tc-msg ' + role });
    if (role === 'system') { b.textContent = text; return b; }
    b.append(h('div', { class: 'tc-who' }, role === 'user' ? '나' : (labelOf(state.pick) || 'AI')));
    const body = h('div', { class: 'tc-text' });
    body.textContent = text;
    b.append(body);
    return b;
  }
  function labelOf(pick) {
    const p = state.providers.find(o => o.id === pick);
    return p ? p.label : '';
  }
  function push(role, text) {
    state.msgs.push({ role, text, at: Date.now() });
    els.list.append(bubble(role, text));
    els.list.scrollTop = els.list.scrollHeight;
    return els.list.lastChild;
  }

  /** 연결이 없을 때: 친절한 안내 카드 + 연결 가이드 버튼 */
  function guideCard(title, lines) {
    const box = h('div', { class: 'tc-msg assistant' },
      h('div', { class: 'tc-who' }, title),
      h('div', { class: 'tc-text' }, ...lines.map(l => h('div', null, l))));
    const b = h('button', { class: 'tc-btn primary', type: 'button' }, 'AI 연결 가이드 열기');
    b.addEventListener('click', openGuide);
    box.append(h('div', { class: 'tc-footbar' }, b));
    els.list.append(box);
    els.list.scrollTop = els.list.scrollHeight;
    return box;
  }

  async function submit() {
    if (state.busy) return;
    const text = els.input.value.trim();
    if (!text) return;
    const ready = state.providers.filter(o => o.ready);
    if (!ready.length) {
      els.input.value = '';
      push('user', text);
      guideCard('AI 를 먼저 연결해 주세요', [
        '지금은 이 컴퓨터에 연결된 AI가 없습니다. 둘 중 하나만 하면 됩니다.',
        '· 무료 — Ollama 또는 LM Studio 를 설치하고 「연결 테스트」만 누르면 끝',
        '· API 키 — OpenAI · Anthropic · Gemini 키를 붙여넣고 저장',
      ]);
      return;
    }
    const cur = ready.find(o => o.id === state.pick) || ready[0];
    state.pick = cur.id;
    try { els.sel.value = cur.id; } catch (e) { /* ignore */ }
    els.input.value = '';
    push('user', text);
    const c = context();
    state.busy = true; els.send.disabled = true; els.input.disabled = true;
    const wait = push('assistant', '');
    wait.classList.add('thinking');
    wait.querySelector('.tc-who').textContent = cur.label + ' · 생각 중…';
    wait.querySelector('.tc-text').textContent = '⏳ 작업 중입니다. 파일을 고치면 화면이 곧바로 갱신됩니다.';
    try {
      const body = { message: text, kind: c.kind, name: c.name };
      if (cur.kind === 'cli') body.cli = 'cli'; else body.provider = cur.id.replace(/^ai:/, '');
      const r = await post('/api/ai/chat', body);
      wait.classList.remove('thinking');
      if (r.ok) {
        const who = r.label || (r.provider ? labelOf('ai:' + r.provider) : labelOf(cur.id)) || 'AI';
        wait.querySelector('.tc-who').textContent = who + (r.ms ? ` · ${(r.ms / 1000).toFixed(1)}초` : '');
        wait.querySelector('.tc-text').textContent = r.text || '(응답 본문이 없습니다)';
        wait.classList.add('done');
        if (r.note) push('system', r.note);
        nudgeRefresh();
      } else {
        wait.querySelector('.tc-who').textContent = '연결 안내';
        wait.querySelector('.tc-text').textContent = (r.message || '응답을 받지 못했습니다.') + (r.hint ? '\n\n' + r.hint : '');
        if (Array.isArray(r.details) && r.details.length) {
          wait.querySelector('.tc-text').textContent += '\n\n' + r.details.map(d => '· ' + d.id + ': ' + d.error).join('\n');
        }
        if (r.needsSetup || r.error === 'no-cli' || r.error === 'all-failed' || r.needsKey) {
          const b = h('button', { class: 'tc-btn primary', type: 'button' }, 'AI 연결 가이드 열기');
          b.addEventListener('click', openGuide);
          wait.append(h('div', { class: 'tc-footbar' }, b));
        }
        await refresh();
      }
    } catch (e) {
      wait.classList.remove('thinking');
      wait.querySelector('.tc-who').textContent = '오류';
      wait.querySelector('.tc-text').textContent = '⚠ ' + e.message + (e.body && e.body.hint ? '\n\n' + e.body.hint : '');
    } finally {
      state.busy = false; els.send.disabled = false; els.input.disabled = false; els.input.focus();
      els.list.scrollTop = els.list.scrollHeight;
    }
  }

  // AI 가 파일을 고친 뒤: 실시간 연결이 없어도 지금 화면을 새로 읽습니다.
  function nudgeRefresh() {
    try { window.dispatchEvent(new CustomEvent('tray:refresh', { detail: context() })); } catch (e) { /* ignore */ }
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
