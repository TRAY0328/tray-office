/*
 * TRAY Office · AI 연결 가이드
 *
 *   앱 안 대화창이 "왜 안 되는지"를 한 화면에서 해결합니다.
 *   ① 무료 로컬 AI(Ollama · LM Studio)  ② API 키(OpenAI · Anthropic · Gemini)
 *   ③ 공식 CLI(Claude Code · Codex · Gemini CLI)
 *   각 줄에서 바로 「연결 테스트」를 눌러 상태를 확인하고, 키를 저장하면 끝입니다.
 *   저장 위치: 작업 폴더의 .tray/ai.json (이 컴퓨터에만 저장, 화면에는 가린 값만 표시)
 */
(function () {
  'use strict';
  const el = (t, a, ...k) => window.TrayOfficeUI.el(t, a, ...k);
  const I = () => window.TRAY_I18N;

  const state = { open: false, data: null, busy: false, results: {} };

  async function api(path, opts) {
    const r = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
    let j = null;
    try { j = await r.json(); } catch (e) { /* 본문 없음 */ }
    if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j || {};
  }

  async function loadDiagnose() {
    try { state.data = await api('/api/ai/diagnose'); } catch (e) { state.data = null; }
    return state.data;
  }

  const dotClass = p => {
    if (!p) return 'off';
    if (p.state === 'ready' || p.state === 'configured' || p.state === 'connected') return 'on';
    if (p.state === 'needs-key' || p.state === 'needs-config') return 'warn';
    return 'off';
  };

  function statusText(p) {
    const r = state.results[p.id];
    if (r && r.pending) return '확인 중…';
    if (r && r.ok === true) return r.latency ? `연결됨 · ${(r.latency / 1000).toFixed(1)}초` : '연결됨';
    if (r && r.ok === false) return r.error || '연결 실패';
    if (p.state === 'ready') return '연결됨';
    if (p.state === 'configured') return '키 저장됨 · 테스트해 보세요';
    if (p.state === 'needs-key') return 'API 키 필요';
    if (p.state === 'needs-config') return '서버 주소 필요';
    if (p.state === 'offline') return '실행 중이 아님';
    return '확인 전';
  }

  function providerCard(p) {
    const keyInput = el('input', {
      class: 'ag-input', type: 'password', spellcheck: 'false', autocomplete: 'off',
      placeholder: p.hasKey ? '저장된 키: ' + p.keyMask + ' (바꾸려면 새 키 입력)' : 'API 키 붙여넣기',
    });
    const baseInput = el('input', { class: 'ag-input', type: 'text', spellcheck: 'false', placeholder: '예: http://127.0.0.1:8000/v1', value: p.base || '' });
    const modelSel = el('select', { class: 'ag-input ag-model' });
    const stateEl = el('span', { class: 'ag-state ' + dotClass(p) }, el('i'), el('span', { class: 'ag-text' }, statusText(p)));
    const setState = (cls, text) => {
      stateEl.className = 'ag-state ' + cls;
      const box = stateEl.querySelector('.ag-text');
      if (box) box.textContent = text; else stateEl.textContent = text;
    };
    const testBtn = el('button', { class: 'ag-btn', type: 'button' }, '연결 테스트');
    const saveBtn = el('button', { class: 'ag-btn primary', type: 'button' }, '저장');
    const result = el('div', { class: 'ag-result' });

    const fillModels = (models, picked) => {
      modelSel.textContent = '';
      const list = (models && models.length ? models : (p.model ? [p.model] : [])).slice(0, 80);
      if (!list.length) { modelSel.append(el('option', { value: p.model || '' }, p.model || '기본 모델')); return; }
      list.forEach(m => modelSel.append(el('option', { value: m }, m)));
      if (picked && list.includes(picked)) modelSel.value = picked;
    };
    fillModels(p.models, p.model);

    async function test() {
      state.results[p.id] = { pending: true };
      setState('pending', '확인 중…');
      testBtn.disabled = true; result.className = 'ag-result'; result.textContent = '';
      try {
        const r = await api('/api/ai/test', {
          method: 'POST',
          body: JSON.stringify({ id: p.id, key: keyInput.value.trim() || undefined, base: baseInput.value.trim() || undefined, model: modelSel.value || undefined }),
        });
        state.results[p.id] = r;
        if (r.ok) {
          setState('on', statusText(p));
          fillModels(r.models, r.model);
          result.className = 'ag-result ok';
          result.textContent = '';
          result.append(el('span', null, (r.models && r.models.length ? `모델 ${r.models.length}개를 찾았습니다. ` : '연결되었습니다. ') + (r.note || '')));
        } else {
          setState('bad', r.error || '연결 실패');
          result.className = 'ag-result bad';
          result.textContent = '';
          if (r.error) result.append(el('b', null, r.error + ' '));
          if (r.hint) result.append(el('span', null, r.hint));
          if (r.detail) result.append(el('div', { class: 'ag-detail' }, r.detail));
        }
      } catch (e) {
        state.results[p.id] = { ok: false, error: e.message };
        setState('bad', '연결 실패');
        result.className = 'ag-result bad'; result.textContent = e.message;
      } finally {
        testBtn.disabled = false;
      }
    }

    async function saveIt() {
      saveBtn.disabled = true;
      try {
        const body = { id: p.id, key: keyInput.value.trim(), base: baseInput.value.trim(), model: modelSel.value || undefined };
        if (!body.key) delete body.key;
        if (!body.base) delete body.base;
        await api('/api/ai/settings', { method: 'POST', body: JSON.stringify(body) });
        keyInput.value = '';
        p.hasKey = p.hasKey || !!body.key;
        result.className = 'ag-result ok';
        result.textContent = '저장했습니다. 이제 대화창에서 이 AI를 고를 수 있습니다.';
        if (window.TrayChat) window.TrayChat.refresh();
      } catch (e) {
        result.className = 'ag-result bad';
        result.textContent = '저장하지 못했습니다: ' + e.message;
      } finally { saveBtn.disabled = false; }
    }

    testBtn.addEventListener('click', test);
    saveBtn.addEventListener('click', saveIt);

    return el('div', { class: 'ag-card', 'data-provider': p.id },
      el('div', { class: 'ag-card-head' },
        el('div', { class: 'ag-name' }, el('b', null, p.label),
          p.free ? el('span', { class: 'ag-tag free' }, '무료') : el('span', { class: 'ag-tag' }, 'API 키'),
          p.group === 'local' ? el('span', { class: 'ag-tag' }, '내 컴퓨터') : null),
        stateEl),
      p.group === 'api' ? el('label', { class: 'ag-field' }, el('span', null, 'API 키'), keyInput) : null,
      (p.custom || p.group === 'local') ? el('label', { class: 'ag-field' }, el('span', null, '서버 주소'), baseInput) : null,
      el('label', { class: 'ag-field' }, el('span', null, '모델'), modelSel),
      el('div', { class: 'ag-actions' }, testBtn, saveBtn,
        p.install ? el('a', { class: 'ag-link', href: p.install, target: '_blank', rel: 'noreferrer' }, p.group === 'local' ? '설치 페이지 열기' : '키 발급 페이지 열기') : null,
        p.installCmd ? el('code', { class: 'ag-cmd' }, p.installCmd) : null),
      result);
  }

  function cliCard(cli) {
    const det = (cli && cli.detected) || [];
    const con = (cli && cli.connected) || [];
    const rows = det.length
      ? det.map(d => el('div', { class: 'ag-cli' }, el('i', { class: 'ag-dot ' + (con.includes(d.id) ? 'on' : 'warn') }), el('b', null, d.label),
        el('span', { class: 'ag-cli-path' }, d.path || ''),
        con.includes(d.id) ? el('span', { class: 'ag-pill on' }, '연결됨') : el('span', { class: 'ag-pill' }, 'MCP 미연결')))
      : el('p', { class: 'ag-muted' }, '공식 CLI가 설치되어 있지 않습니다. 아래 중 하나를 설치하면 터미널 AI가 이 앱의 파일을 직접 고칩니다. (설치하지 않아도 위의 로컬 AI·API 키로 대화할 수 있습니다.)');
    const known = (cli && cli.known) || [];
    const cmds = known.map(k => el('div', { class: 'ag-cli-install' }, el('b', null, k.label), el('code', null, k.install)));
    const connect = el('button', { class: 'ag-btn', type: 'button' }, '자동 연결 (MCP 등록)');
    connect.addEventListener('click', async () => {
      connect.disabled = true;
      try {
        await api('/api/cli/connect', { method: 'POST', body: JSON.stringify({ cli: 'all', registerPath: true }) });
        await refreshDiagnose();
        if (window.TrayChat) window.TrayChat.refresh();
      } catch (e) { /* 아래 결과로 안내 */ }
      connect.disabled = false;
    });
    return el('div', { class: 'ag-card' },
      el('div', { class: 'ag-card-head' }, el('div', { class: 'ag-name' }, el('b', null, '공식 CLI (선택)'), el('span', { class: 'ag-tag' }, '터미널 도구')), el('span', { class: 'ag-state ' + (con.length ? 'on' : det.length ? 'warn' : 'off') }, el('i'), con.length ? con.length + '개 연결됨' : det.length ? '미연결' : '없음')),
      rows,
      cmds.length ? el('div', { class: 'ag-cmds' }, cmds) : null,
      det.length ? el('div', { class: 'ag-actions' }, connect) : null);
  }

  function localSteps() {
    return el('div', { class: 'ag-steps' },
      el('h4', null, '처음이세요? 무료 로컬 AI로 5분 만에 시작'),
      el('ol', null,
        el('li', null, 'Ollama를 설치합니다 (Windows · macOS · Linux).'),
        el('li', null, '터미널에서 ollama pull llama3.2 를 실행해 모델을 받습니다.'),
        el('li', null, 'Ollama는 설치하면 자동으로 켜집니다. 아래 Ollama 카드에서 「연결 테스트」를 누르세요.'),
        el('li', null, '연결되면 이 창을 닫고 대화창에서 모델을 고른 뒤 바로 물어보면 됩니다.')));
  }

  function render() {
    const d = state.data || {};
    const list = d.providers || [];
    const locals = list.filter(p => p.group === 'local');
    const apis = list.filter(p => p.group === 'api');
    const ready = (d.ready || []).length;
    const body = el('div', { class: 'ag-body' },
      el('div', { class: 'ag-summary' },
        el('div', { class: 'ag-sum' + (ready ? ' on' : '') },
          el('b', null, ready ? `AI ${ready}개 사용 가능` : '아직 연결된 AI가 없습니다'),
          el('span', null, ready ? '대화창에서 바로 사용할 수 있습니다.' : '아래에서 하나만 연결하면 됩니다. 무료 로컬 AI를 권장합니다.')),
        el('button', { class: 'ag-btn', type: 'button', onclick: refreshDiagnose }, '전체 다시 진단')),
      localSteps(),
      el('h4', { class: 'ag-h' }, '무료 · 내 컴퓨터에서 실행'),
      el('div', { class: 'ag-grid' }, locals.map(providerCard)),
      el('h4', { class: 'ag-h' }, 'API 키 (인터넷 필요 · 사용한 만큼 과금)'),
      el('div', { class: 'ag-grid' }, apis.map(providerCard)),
      el('h4', { class: 'ag-h' }, '터미널 AI 연결 (선택)'),
      cliCard(d.cli));
    return body;
  }

  async function refreshDiagnose() {
    if (state.busy) return;
    state.busy = true;
    const host = document.querySelector('.ag-body');
    if (host) host.replaceWith(el('div', { class: 'ag-body ag-loading' }, 'AI 연결 상태를 확인하고 있습니다…'));
    await loadDiagnose();
    state.busy = false;
    paint();
  }

  function paint() {
    const box = document.querySelector('#tray-ai-guide .ag-body');
    if (box) box.replaceWith(render());
  }

  async function open() {
    if (state.open) return;
    if (window.TrayTutorial && window.TrayTutorial.active) window.TrayTutorial.close();
    state.open = true;
    const close = () => {
      state.open = false;
      const m = document.getElementById('tray-ai-guide');
      if (m) m.remove();
      document.removeEventListener('keydown', onKey, true);
      if (window.TrayChat) window.TrayChat.refresh();
    };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    const modal = el('div', { class: 'ag-modal', id: 'tray-ai-guide' },
      el('div', { class: 'ag-dialog', role: 'dialog', 'aria-label': 'AI 연결 가이드' },
        el('header', { class: 'ag-head' },
          el('div', null, el('h3', null, 'AI 연결 가이드'), el('p', null, '무료 로컬 AI부터 API 키까지 — 한 번만 연결하면 앱 안 대화창이 바로 동작합니다.')),
          el('button', { class: 'ag-x', type: 'button', 'aria-label': '닫기', onclick: close }, '✕')),
        el('div', { class: 'ag-body ag-loading' }, 'AI 연결 상태를 확인하고 있습니다…')));
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(modal);
    await loadDiagnose();
    paint();
  }

  /** 대화창에서 "연결 상태" 배지를 그릴 때 쓰는 요약 */
  async function summary() {
    const d = await loadDiagnose();
    return d || { providers: [], ready: [] };
  }

  window.TrayAIGuide = { open, summary, refresh: refreshDiagnose, get state() { return state; } };

  // 앱 메뉴(파일 → AI 연결 가이드)나 링크(?ai=1)로 바로 열기
  const boot = () => {
    const qs = new URLSearchParams(location.search);
    if (qs.get('ai') && !qs.get('print') && qs.get('view') !== 'presenter' && !window.__TRAY_EMBED__) setTimeout(open, 400);
  };
  if (window.TRAY_I18N) window.TRAY_I18N.ready(boot); else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
