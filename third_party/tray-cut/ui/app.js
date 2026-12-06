'use strict';
/* 앱 부트스트랩: 상태 로드 · 워크스페이스 전환 · 코드 패널 · 단축키 · 재생 작업 · AI */
(() => {
  const TC = window.TC;
  const S = TC.S;
  const $ = id => document.getElementById(id);
  let chatLast = 0, sse = null;

  const App = TC.app = {};

  /* ───────── 프로젝트 ───────── */
  App.loadProjects = async () => {
    const { projects } = await TC.api('GET', '/api/projects');
    const sel = $('project');
    sel.innerHTML = projects.map(p => `<option value="${TC.esc(p.name)}">${TC.esc(p.name)}</option>`).join('');
    if (!projects.length) { setStatus('프로젝트 없음', 'bad'); return false; }
    const want = new URLSearchParams(location.search).get('p') || localStorage.getItem('tc-proj');
    S.name = projects.some(p => p.name === want) ? want : projects[0].name;
    sel.value = S.name;
    localStorage.setItem('tc-proj', S.name);
    return true;
  };

  App.reload = async (keepPlayhead) => {
    if (!S.name) return;
    const t = keepPlayhead ? S.playhead : 0;
    const d = await TC.api('GET', '/api/cut/' + encodeURIComponent(S.name));
    S.data = d; S.source = d.source; S.model = d.model || null; S.validation = d.validation || { errors: [], warnings: [] };
    S.proxyAt = d.proxy ? d.proxy.at : null;
    if (!keepPlayhead) S.playhead = 0;
    if (S.playhead > (S.model ? S.model.duration : 0)) S.playhead = 0;
    S.sel = null;
    const ne = (S.validation.errors || []).length;
    setStatus(ne ? `오류 ${ne}` : (d.planError ? '해석 오류' : '정상'), ne || d.planError ? 'bad' : 'ok');
    if (d.planError) TC.showErrors('해석 오류 — 미리보기/렌더가 막힙니다', [{ message: d.planError.error }]);
    else if (ne) TC.showErrors(`검증 오류 ${ne}개`, S.validation.errors);
    else TC.hideErrors();
    TC.patch.setSaveState('ok');
    TC.refreshAll({ keepPlayhead });
    if (TC.captions) { TC.captions.syncMediaSelect(); if (S.rightTab === 'cap') TC.captions.load(); }
    TC.monitor.load();
    TC.monitor.seek(t);
    void App.loadCaps();
  };

  TC.reload = (keep) => App.reload(keep);

  App.loadCaps = async () => {
    if (S.caps) return S.caps;
    try { S.caps = await TC.api('GET', '/api/capabilities'); } catch (_) { S.caps = null; }
    return S.caps;
  };

  function setStatus(text, cls) { const el = $('status'); el.textContent = text; el.className = 'pill ' + (cls || ''); }

  /* ───────── 전체 다시 그리기 ───────── */
  TC.refreshAll = ({ keepPlayhead = true, skipSource = false } = {}) => {
    if (!S.model) return;
    if (!skipSource) { /* 소스는 이미 S.source */ }
    TC.timeline.render(true);
    TC.inspector.render();
    renderMediaPool();
    renderProjInfo();
    renderCode();
    if (S.ws === 'color') TC.color.open();
    if (S.ws === 'audio') TC.audio.open();
    if (S.ws === 'deliver') TC.deliver.open();
    if (keepPlayhead) TC.monitor.updateTime();
    $('tl-stats').textContent = `${S.model.tracks.length}트랙 · ${S.model.tracks.reduce((a, t) => a + t.items.length, 0)}항목 · ${TC.tcShort(S.model.duration)}`;
  };

  /* ───────── 미디어 풀 ───────── */
  function renderMediaPool() {
    const box = $('media-list'); if (!box || !S.model) return;
    const q = ($('media-search').value || '').toLowerCase();
    const items = S.model.media.filter(m => !q || (m.id + ' ' + m.src).toLowerCase().includes(q));
    box.innerHTML = '';
    if (!items.length) { box.innerHTML = '<p class="muted small" style="padding:8px">미디어가 없습니다. 작업폴더 raw/ 에 파일을 넣고 새로고침하세요.</p>'; return; }
    for (const m of items) {
      const isAudio = m.hasAudio && m.hasVideo === false || /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i.test(m.src);
      const el = document.createElement('div');
      el.className = 'mitem' + (isAudio ? ' audio-asset' : '');
      el.draggable = true;
      el.dataset.src = m.id;
      const thumb = document.createElement('div'); thumb.className = 'thumb';
      if (isAudio) thumb.textContent = '♪';
      else { const img = document.createElement('img'); img.loading = 'lazy'; img.src = TC.thumbUrl(m.id, 1, 120); img.onerror = () => { img.remove(); thumb.textContent = '영상'; }; thumb.appendChild(img); }
      const info = document.createElement('div');
      info.innerHTML = `<b>${TC.esc(m.id)}</b><span>${TC.esc(m.src)}${m.duration ? ' · ' + TC.tcShort(m.duration) : ''}${m.hasVideo === false ? ' · 오디오' : ''}</span>`;
      el.append(thumb, info);
      el.addEventListener('dragstart', e => { e.dataTransfer.setData('text/tray-media', m.id); e.dataTransfer.effectAllowed = 'copy'; });
      el.addEventListener('dblclick', () => App.insertMedia(m.id, TC.S.playhead));
      el.addEventListener('click', () => { S.mediaSel = m.id; });
      box.appendChild(el);
    }
  }

  function renderProjInfo() {
    const box = $('proj-info'); if (!box || !S.model) return;
    const m = S.model;
    box.innerHTML = `<div>길이 <b>${TC.tcShort(m.duration)}</b></div><div>화면 <b>${m.size.w}×${m.size.h}</b> · <b>${m.fps}fps</b></div><div>프리셋 <b>${TC.esc(m.preset)}</b></div><div>미디어 <b>${m.media.length}</b> · 클립 <b>${m.tracks.reduce((a, t) => a + t.items.filter(i => i.kind === 'clip').length, 0)}</b></div>`;
  }

  /* ───────── 코드 패널 ───────── */
  function renderCode() {
    const box = $('code'); if (!box) return;
    const errs = new Set((S.validation.errors || []).map(e => e.line));
    const warns = new Set((S.validation.warnings || []).map(e => e.line));
    const lines = S.source.split('\n');
    box.innerHTML = lines.map((l, i) => `<span class="ln${errs.has(i + 1) ? ' err' : warns.has(i + 1) ? ' warn' : ''}" data-l="${i + 1}"><i>${i + 1}</i>${TC.esc(l) || ' '}</span>`).join('');
    const ce = $('code-err');
    const ne = (S.validation.errors || []).length;
    ce.textContent = ne ? `오류 ${ne}` : '오류 없음'; ce.className = 'pill ' + (ne ? 'bad' : 'ok');
  }
  function hlLine(n) {
    document.querySelectorAll('#code .hl').forEach(e => e.classList.remove('hl'));
    const el = document.querySelector(`#code .ln[data-l="${n}"]`);
    if (el) { el.classList.add('hl'); el.scrollIntoView({ block: 'center' }); }
  }
  $('code')?.addEventListener('click', e => {
    const ln = e.target.closest('.ln'); if (!ln) return;
    const hit = TC.findItemBySpanLine(Number(ln.dataset.l));
    if (hit) { TC.select({ trackId: hit.track.id, index: hit.item.index }); }
    hlLine(Number(ln.dataset.l));
  });

  /* ───────── 선택 ───────── */
  TC.select = (sel) => {
    S.sel = sel;
    TC.timeline.render();
    TC.inspector.render();
    if (S.ws === 'audio') TC.audio.renderClips();
    if (S.ws === 'color') TC.color.open();
    const picked = TC.selectedItem();
    if (picked && picked.item) { hlLine(picked.item.line); $('code-drawer').hidden = true; }
  };

  /* ───────── 미디어 삽입(드래그/더블클릭) ───────── */
  App.insertMedia = async (mediaId, t, laneId) => {
    const m = TC.mediaById(mediaId); if (!m) return;
    const model = S.model;
    const dur = m.duration || (m.hasVideo === false ? 10 : 5);
    const isAudio = m.hasVideo === false || /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i.test(m.src);
    let lane = laneId ? TC.timeline.lanes.find(l => l.id === laneId) : null;
    if (!lane) lane = TC.timeline.lanes.find(l => l.type === (isAudio ? 'audio' : 'video'));
    if (!lane) { TC.toast('삽입할 트랙이 없습니다', true); return; }
    if (!lane.model) {
      try { await TC.cmd('track add', { project: S.name, id: lane.id, type: lane.type }); await App.reload(true); lane = TC.timeline.lanes.find(l => l.id === lane.id); }
      catch (e) { TC.toast(e.message, true); return; }
    }
    let src = S.source;
    const fps = TC.fps();
    const fmt = x => String(Number(x.toFixed(3)));
    if (lane.type === 'video') {
      const out = Math.min(dur, 5);
      const tag = TC.patch.tag('clip', { src: mediaId, in: fmt(0), out: fmt(out) });
      // 드롭 시점 이전 항목 수로 순서 결정
      let idx = lane.model.items.filter(i => i.kind !== 'transition').length;
      for (let i = 0; i < lane.model.items.length; i++) { const it = lane.model.items[i]; if (it.kind !== 'transition' && t < it.start + it.dur / 2) { idx = i; break; } }
      src = TC.patch.insertItem(src, lane.model, tag, idx);
    } else if (lane.type === 'overlay') {
      const tag = isAudio ? TC.patch.tag('audio', { src: mediaId, at: fmt(t), volume: '1' }) : m.hasVideo === false ? TC.patch.tag('audio', { src: mediaId, at: fmt(t), volume: '1' }) : TC.patch.tag('clip', { src: mediaId, at: fmt(t), in: fmt(0), out: fmt(Math.min(dur, 4)), pos: 'center', scale: '0.5' });
      src = TC.patch.insertItem(src, lane.model, tag, lane.model.items.length);
    } else {
      const tag = TC.patch.tag('audio', { src: mediaId, at: fmt(t), volume: '1' });
      src = TC.patch.insertItem(src, lane.model, tag, lane.model.items.length);
    }
    await TC.patch.commit(src, { label: '미디어 삽입' });
  };

  // 타임라인 드롭
  const dropZone = $('tl-scroll');
  dropZone?.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/tray-media')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  dropZone?.addEventListener('drop', e => {
    const id = e.dataTransfer.getData('text/tray-media'); if (!id) return;
    e.preventDefault();
    const rect = dropZone.getBoundingClientRect();
    const t = Math.max(0, (e.clientX - rect.left + dropZone.scrollLeft) / S.zoom);
    const lanesEl = $('lanes');
    const y = e.clientY - lanesEl.getBoundingClientRect().top;
    let acc = 0, lane = null;
    for (const l of TC.timeline.lanes) { if (y >= acc && y < acc + l.h + 1) { lane = l; break; } acc += l.h + 1; }
    App.insertMedia(id, t, lane ? lane.id : undefined);
  });

  /* ───────── 작업(렌더/분석) ───────── */
  App.renderJob = async (cmd, args) => {
    let r;
    try { r = await TC.cmd(cmd, { ...args, project: args.project || S.name }); }
    catch (e) { TC.toast(e.message, true); throw e; }
    if (!r.job) { await App.reload(true); return r; }
    const job = { ...r.job, args: { project: S.name } };
    S.jobs.set(job.id, job);
    const lg = document.getElementById('render-log'); if (lg) lg.textContent = '';
    S.activeJob = job.id;
    showJob(job);
    if (S.ws === 'deliver') TC.deliver.renderQueue();
    pollJob(job.id);
    return job;
  };
  async function pollJob(id) {
    for (let i = 0; i < 4000; i++) {
      await new Promise(r => setTimeout(r, 700));
      let j;
      try { j = await TC.api('GET', '/api/jobs/' + id); } catch (_) { continue; }
      const cur = S.jobs.get(id) || {};
      S.jobs.set(id, { ...cur, ...j });
      showJob(j);
      if (id !== S.activeJob) { S.jobs.set(id, { ...cur, ...j }); return; }
      if (j.progress && j.progress.message) TC.deliver.appendLog(`[${new Date().toLocaleTimeString()}] ${j.command} ${j.progress.percent || 0}% ${j.progress.message}`);
      if (j.status !== 'running') {
        onJobDone(S.jobs.get(id));
        return;
      }
    }
  }
  function showJob(j) {
    const bar = $('jobbar');
    if (!j || j.status !== 'running') { bar.hidden = true; return; }
    bar.hidden = false;
    $('job-label').textContent = `${j.command === 'render' ? '최종 렌더' : j.command === 'preview' ? '미리보기 렌더' : j.command} · ${j.progress && j.progress.message || ''}`;
    $('job-bar').style.width = ((j.progress && j.progress.percent) || 0) + '%';
    $('job-pct').textContent = ((j.progress && j.progress.percent) || 0) + '%';
    $('btn-render').disabled = true;
  }
  async function onJobDone(j) {
    const _lg = document.getElementById('render-log'); if (_lg) _lg.textContent = '';
    $('jobbar').hidden = true; $('btn-render').disabled = false;
    if (S.ws === 'deliver') TC.deliver.renderQueue();
    if (!j) return;
    if (j.status === 'done') {
      TC.toast(`${j.command} 완료`);
      TC.deliver.appendLog(`✔ ${j.command} 완료 ${j.result && j.result.relFile ? '→ ' + j.result.relFile : ''}`);
      await App.reload(true);
      if (j.command === 'preview' || j.command === 'render') { TC.setStale(false); TC.monitor.load(); }
      if (j.command === 'analyze') { await App.reload(true); if (S.ws === 'audio') TC.audio.open(); }
    } else if (j.status === 'error') {
      TC.toast(`${j.command} 실패: ${(j.error && j.error.error) || ''}`, true);
      TC.deliver.appendLog(`✘ ${j.command} 실패: ${(j.error && j.error.error) || ''}`);
      if (j.error && j.error.errors) TC.showErrors('렌더/작업 오류', j.error.errors);
    } else if (j.status === 'cancelled') TC.toast(j.command + ' 취소됨', true);
  }
  App.cancelJob = async (id) => { try { await TC.api('POST', `/api/jobs/${id}/cancel`, {}); TC.toast('취소 요청'); } catch (e) { TC.toast(e.message, true); } };

  /* ───────── 워크스페이스 ───────── */
  function setWs(name) {
    S.ws = name;
    $('app').dataset.ws = name;
    document.querySelectorAll('#workspaces button').forEach(b => b.classList.toggle('on', b.dataset.ws === name));
    $('left').style.display = name === 'edit' ? '' : 'none';
    $('right').style.display = name === 'edit' ? '' : 'none';
    $('timeline').style.display = name === 'edit' ? '' : 'none';
    $('monitor').style.display = name === 'edit' ? '' : 'none';
    if (name === 'color') TC.color.open();
    if (name === 'audio') TC.audio.open();
    if (name === 'deliver') TC.deliver.open();
  }
  document.querySelectorAll('#workspaces button').forEach(b => b.onclick = () => setWs(b.dataset.ws));

  /* ───────── 우측 탭/코드/AI 토글 ───────── */
  function setRightTab(t) {
    S.rightTab = t;
    document.querySelectorAll('#right-tabs button').forEach(b => b.classList.toggle('on', b.dataset.rt === t));
    $('rt-insp').classList.toggle('on', t === 'insp');
    $('rt-cap').classList.toggle('on', t === 'cap');
    $('rt-ai').classList.toggle('on', t === 'ai');
    if (t === 'cap' && TC.captions) TC.captions.open();
  }
  document.querySelectorAll('#right-tabs button').forEach(b => b.onclick = () => setRightTab(b.dataset.rt));
  $('btn-ai').onclick = () => { setWs('edit'); $('right').style.display = ''; setRightTab('ai'); };
  $('btn-code').onclick = () => { $('code-drawer').hidden = !$('code-drawer').hidden; if (!$('code-drawer').hidden) renderCode(); };
  $('code-close').onclick = () => { $('code-drawer').hidden = true; };
  $('btn-reload').onclick = () => App.reload(true);
  $('btn-render').onclick = () => App.renderJob('preview', { project: S.name });
  $('btn-render-2').onclick = () => App.renderJob('preview', { project: S.name });
  $('btn-analyze').onclick = () => App.renderJob('analyze', { project: S.name, frames: 'scene' });
  $('btn-transcribe-quick').onclick = () => { setWs('edit'); $('right').style.display = ''; $('right').classList.add('open'); setRightTab('cap'); };
  $('btn-import').onclick = () => TC.toast('작업폴더의 raw/ 에 영상·음악·이미지를 넣고 ⟳ 새로고침 하세요');
  $('btn-undo').onclick = () => TC.patch.undo();
  $('btn-redo').onclick = () => TC.patch.redo();
  $('job-cancel').onclick = () => { for (const j of S.jobs.values()) if (j.status === 'running') App.cancelJob(j.id); };
  $('project').onchange = async () => { S.name = $('project').value; localStorage.setItem('tc-proj', S.name); history.replaceState(null, '', '?p=' + encodeURIComponent(S.name)); await App.reload(); };

  // 모바일 패널
  $('btn-left').onclick = () => { $('left').classList.toggle('open'); $('right').classList.remove('open'); };
  $('btn-right').onclick = () => { $('right').classList.toggle('open'); $('left').classList.remove('open'); };

  /* ───────── 단축키 ───────── */
  document.addEventListener('keydown', e => {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z')) { e.preventDefault(); TC.patch.undo(); return; }
    if ((e.ctrlKey || e.metaKey) && (k === 'y' || k === 'Y')) { e.preventDefault(); TC.patch.redo(); return; }
    if ((e.ctrlKey || e.metaKey) && (k === 's' || k === 'S')) { e.preventDefault(); TC.toast('편집은 즉시 저장됩니다'); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    switch (k) {
      case ' ': e.preventDefault(); TC.monitor.toggle(); break;
      case 'ArrowLeft': e.preventDefault(); TC.monitor.step(e.shiftKey ? -Math.round(TC.fps()) : -1); break;
      case 'ArrowRight': e.preventDefault(); TC.monitor.step(e.shiftKey ? Math.round(TC.fps()) : 1); break;
      case 'Home': e.preventDefault(); TC.monitor.seek(0); break;
      case 'End': e.preventDefault(); TC.monitor.seek(TC.duration()); break;
      case 'i': case 'I': TC.timeline && document.getElementById('btn-mark-in').click(); break;
      case 'o': case 'O': document.getElementById('btn-mark-out').click(); break;
      case 'c': case 'C': document.getElementById('tool-blade').click(); break;
      case 'v': case 'V': document.getElementById('tool-select').click(); break;
      case 'b': case 'B': TC.timeline.splitAtPlayhead(); break;
      case 'Delete': case 'Backspace': e.preventDefault(); TC.timeline.deleteSelected(); break;
      case '+': case '=': TC.timeline.zoomTo(S.zoom * 1.3); break;
      case '-': case '_': TC.timeline.zoomTo(S.zoom / 1.3); break;
      case '\\': $('btn-code').click(); break;
      case 'a': case 'A': $('btn-ai').click(); break;
      default: break;
    }
  });

  /* ───────── AI 채팅 ───────── */
  function addMsg(m) {
    const log = $('chat-log'); if (!log) return;
    const el = document.createElement('div');
    el.className = `msg ${m.from} ${m.kind || 'chat'}`;
    if (m.from === 'system') el.textContent = m.text;
    else { const s = document.createElement('small'); s.textContent = (m.from === 'ai' ? '🤖 AI' : '👤 나') + (m.project ? ' · ' + m.project : ''); el.appendChild(s); el.appendChild(document.createTextNode(m.text)); }
    const bottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.appendChild(el); if (bottom) log.scrollTop = log.scrollHeight;
  }
  function setAi(on) { const d = $('ai-dot'); d.textContent = on ? 'AI 연결됨' : 'AI 꺼짐'; d.className = 'pill ' + (on ? 'on' : 'off'); }
  $('chat-form').onsubmit = async e => {
    e.preventDefault();
    const text = $('chat-input').value.trim(); if (!text) return;
    $('chat-input').value = '';
    try {
      const r = await TC.api('POST', '/api/chat/send', { from: 'human', text, project: S.name });
      setAi(r.aiConnected);
      if (!r.aiConnected) addMsg({ from: 'system', kind: 'event', text: '⚪ AI가 연결되어 있지 않습니다. 메시지는 저장되어 연결 시 전달됩니다.' });
    } catch (err) { addMsg({ from: 'system', kind: 'event', text: '✘ ' + err.message }); }
  };
  $('ai-examples')?.addEventListener('click', async e => {
    const b = e.target.closest('.chip'); if (!b) return;
    const kind = b.dataset.cmd;
    const m = S.model; if (!m) return;
    try {
      if (kind === 'silence') {
        const any = Object.values(S.data.analysis || {}).some(a => a.silences);
        if (!any) { await App.renderJob('analyze', { project: S.name, frames: 'off' }); }
        let src = S.source; let n = 0;
        const v = m.tracks.find(t => t.type === 'video');
        for (const it of (v ? v.items : [])) if (it.kind === 'clip') {
          if (!it.attrs.in && !it.attrs.out) { TC.toast('in/out 이 지정된 클립에만 자동 컷을 겁니다', true); continue; }
          src = TC.patch.setAttr(src, it, 'auto', 'silence:0.6'); n++;
        }
        if (n) await TC.patch.commit(src, { label: `무음 자동 컷 ${n}개` }); else TC.toast('자동 컷을 걸 클립이 없습니다', true);
      } else if (kind === 'half') {
        const picked = TC.selectedItem();
        if (!picked || !picked.item) return TC.toast('먼저 클립을 선택하세요', true);
        await TC.patch.commit(TC.patch.setAttr(S.source, picked.item, 'speed', '0.5'), { label: '속도 0.5×' });
      } else if (kind === 'caption') {
        const first = m.media.find(x => x.hasVideo !== false) || m.media[0];
        await TC.cmd('captions set', { project: S.name, kv: { from: first.id, style: 'youtube-bold', 'max-chars': '16' } });
        await App.reload(true);
      } else if (kind === 'loudnorm') {
        await TC.cmd('fx set', { project: S.name, tag: 'loudnorm', kv: { target: '-14 LUFS', peak: '-1.5' } });
        await App.reload(true); TC.toast('음량 -14 LUFS 적용');
      } else if (kind === 'chart') {
        const data = window.prompt('차트 데이터 (CSV: 이름,값 줄바꿈)', '1월,120\n2월,180\n3월,90');
        if (!data) return;
        await TC.cmd('chart add', { project: S.name, type: 'bar', data, title: '데이터', at: String(S.playhead.toFixed(1)), dur: '4' });
        await App.reload(true); TC.toast('차트를 추가했습니다 (V2)');
      }
    } catch (err) { TC.toast(err.message, true); }
  });

  /* ───────── SSE ───────── */
  function connectSSE() {
    if (sse) sse.close();
    sse = new EventSource('/api/events?t=' + TC.H['X-Tray-Token']);
    sse.addEventListener('hello', async e => {
      const d = JSON.parse(e.data); setAi(d.aiConnected);
      try { const r = await TC.api('GET', '/api/chat/log?limit=60'); $('chat-log').innerHTML = ''; r.messages.forEach(addMsg); chatLast = r.lastId; } catch (_) { }
    });
    sse.addEventListener('chat', e => { const m = JSON.parse(e.data); if (m.id > chatLast) { chatLast = m.id; addMsg(m); } });
    sse.addEventListener('ai-status', e => setAi(JSON.parse(e.data).connected));
    sse.addEventListener('job', e => {
      const j = JSON.parse(e.data);
      if (S.jobs.has(j.id)) S.jobs.set(j.id, { ...S.jobs.get(j.id), ...j });
      showJob(j);
      if (S.ws === 'deliver') TC.deliver.renderQueue();
    });
    let t = 0;
    sse.addEventListener('file', e => {
      const d = JSON.parse(e.data);
      if (d.by === 'ui' || d.project !== S.name) return;
      clearTimeout(t); t = setTimeout(() => App.reload(true), 180);
    });
  }

  /* ───────── 부트 ───────── */
  (async () => {
    TC.timeline.init(); TC.monitor.init(); TC.inspector; TC.color.init(); TC.audio.init(); TC.deliver.init(); TC.captions.init();
    $('media-search').oninput = renderMediaPool;
    try {
      const ok = await App.loadProjects();
      if (!ok) return;
      await App.reload();
      connectSSE();
      setRightTab('insp');
      localStorage.setItem('tc-seen-v2', '1');
    } catch (e) {
      TC.toast('불러오기 실패: ' + e.message, true);
      setStatus('오류', 'bad');
      console.error(e);
    }
  })();
})();
