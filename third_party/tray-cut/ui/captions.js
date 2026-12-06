'use strict';
/* 자막(받아쓰기) 패널: whisper.cpp 받아쓰기 → 자막 목록 → 클릭 위치 이동 → 수정 → 저장(.cut.html 에 반영) */
(() => {
  const TC = window.TC;
  const S = TC.S;
  const $ = id => document.getElementById(id);
  const C = TC.captions = {};
  const st = C.state = { media: null, lang: 'ko', model: 'base', cues: [], file: null, busy: false, jobId: null, shown: 0, dirty: false, available: false };
  const PAGE = 120;

  const fmt = (t, digits = 1) => {
    t = Math.max(0, Number(t) || 0);
    const m = Math.floor(t / 60), s = t - m * 60;
    return `${m}:${s.toFixed(digits).padStart(digits + 3, '0')}`;
  };

  function setStatus(text, bad) {
    const el = $('cap-status'); if (!el) return;
    el.textContent = text;
    el.style.color = bad ? 'var(--danger)' : '';
  }
  function updateCount() {
    const n = st.cues.filter(c => String(c.text || '').trim()).length;
    const el = $('cap-count');
    if (el) el.textContent = n ? `자막 ${n}개` : '자막 없음';
    const b = $('btn-cap-save'); if (b) b.disabled = !st.available || !n;
    const a = $('btn-cap-apply'); if (a) a.disabled = !st.file;
  }

  function mediaList() {
    const m = S.model; if (!m) return [];
    return m.media.filter(x => x.hasAudio !== false || /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i.test(x.src));
  }
  C.syncMediaSelect = () => {
    const sel = $('cap-media'); if (!sel) return;
    const list = mediaList();
    const prev = st.media;
    sel.innerHTML = list.map(m => `<option value="${TC.esc(m.id)}">${TC.esc(m.id)} · ${TC.esc(m.src.split('/').pop())}</option>`).join('');
    st.media = list.some(m => m.id === prev) ? prev : (list[0] ? list[0].id : null);
    if (st.media) sel.value = st.media;
    sel.disabled = !list.length;
    $('btn-transcribe').disabled = !list.length;
  };

  /* ───── 진행률(SSE) ───── */
  function showProgress(on, pct, label) {
    const box = $('cap-progress'); if (!box) return;
    box.hidden = !on;
    if (!on) return;
    $('cap-bar').style.width = Math.max(0, Math.min(100, Number(pct) || 0)) + '%';
    $('cap-pct').textContent = Math.round(Number(pct) || 0) + '%';
    if (label) setStatus(label);
  }

  async function streamTranscribe(body, onEvent) {
    const r = await fetch('/api/transcribe', { method: 'POST', headers: TC.H, body: JSON.stringify({ ...body, stream: true }) });
    if (!r.ok) {
      let j = null; try { j = await r.json(); } catch (_) { /* */ }
      throw Object.assign(new Error((j && j.error) || ('HTTP ' + r.status)), { status: r.status, json: j });
    }
    const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i); buf = buf.slice(i + 2);
        let ev = 'message', data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (!data) continue;
        let d = null; try { d = JSON.parse(data); } catch (_) { continue; }
        onEvent(ev, d);
      }
    }
  }

  /* ───── 표시 ───── */
  function renderList(reset = true) {
    const box = $('cap-list'); if (!box) return;
    if (reset) { box.innerHTML = ''; st.shown = 0; }
    if (!st.cues.length) {
      if (reset) box.innerHTML = `<div class="cap-empty"><b>자막이 아직 없어요</b><br>“받아쓰기”를 누르면 이 미디어의 말을 로컬 whisper.cpp 로 받아써 자막을 만듭니다.<br><span class="muted small">처음 실행은 모델 로딩 때문에 조금 걸릴 수 있어요.</span></div>`;
      updateCount(); return;
    }
    const end = Math.min(st.cues.length, st.shown + PAGE);
    for (let i = st.shown; i < end; i++) box.appendChild(row(st.cues[i], i));
    st.shown = end;
    if (end < st.cues.length) {
      const more = TC.el('button', { class: 'ghost small', text: `더 보기 (${end}/${st.cues.length})`, onclick: () => { more.remove(); renderList(false); } });
      more.dataset.more = '1';
      box.appendChild(more);
    }
    updateCount();
  }

  function row(cue, index) {
    const el = TC.el('div', { class: 'cap-row', dataset: { i: String(index) } });
    const t = TC.el('button', { class: 'cap-time', title: '이 위치로 이동', onclick: () => { TC.monitor.pause(); TC.monitor.seek(cue.start); mark(index); } });
    t.textContent = fmt(cue.start);
    const ta = TC.el('textarea', { rows: '1', spellcheck: 'false', 'aria-label': `자막 ${index + 1}` });
    ta.value = cue.text || '';
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.max(26, ta.scrollHeight) + 'px'; };
    ta.addEventListener('input', () => { st.cues[index].text = ta.value; st.dirty = true; el.classList.add('dirty'); grow(); updateCount(); });
    ta.addEventListener('focus', () => mark(index));
    ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ta.blur(); }
      if (e.key === 'Escape') ta.blur();
    });
    const del = TC.el('button', { class: 'cap-del', title: '이 자막 삭제', text: '✕', onclick: () => { st.cues.splice(index, 1); st.dirty = true; renderList(); } });
    el.append(t, ta, del);
    requestAnimationFrame(grow);
    return el;
  }

  function mark(index) {
    document.querySelectorAll('#cap-list .cap-row').forEach(e => e.classList.toggle('on', e.dataset.i === String(index)));
  }

  /* ───── 불러오기 ───── */
  C.load = async () => {
    C.syncMediaSelect();
    if (!S.name || !st.media) { setStatus('미디어 없음', true); return; }
    setStatus('불러오는 중…');
    try {
      const r = await TC.api('GET', `/api/transcribe?project=${encodeURIComponent(S.name)}&media=${encodeURIComponent(st.media)}`);
      st.available = !!r.available;
      st.cues = (r.cues || []).map(c => ({ start: +c.start || 0, end: +c.end || 0, text: String(c.text || '') }));
      st.file = r.srtFile || null;
      st.dirty = false;
      if (r.available) {
        st.lang = String(r.language || st.lang).slice(0, 2) === 'au' ? 'auto' : String(r.language || st.lang);
        if ([...$('cap-lang').options].some(o => o.value === st.lang)) $('cap-lang').value = st.lang;
        setStatus(`${r.language || '?'} · ${r.model || '?'}${r.edited ? ' · 편집본' : ''} · 자막 ${st.cues.length}개`);
        const note = document.querySelector('#cap-list .cap-note'); if (note) note.remove();
      } else {
        setStatus(r.status && r.status.ready ? '받아쓰기 준비됨' : 'whisper 준비 안 됨', !(r.status && r.status.ready));
        st.cues = [];
        const box = $('cap-list');
        box.innerHTML = '';
        const info = document.createElement('div');
        info.className = 'cap-note';
        const s0 = r.status || {};
        info.textContent = s0.ready ? `받아쓰기 준비됨: ${s0.binary ? 'whisper-cli 있음' : 'whisper-cli 없음'} · 모델 ${s0.model ? '있음' : '없음'}` : `받아쓰기를 실행할 수 없습니다. 없는 것: ${(s0.missing || []).join(', ') || 'whisper-cli/모델'}`;
        box.appendChild(info);
      }
      renderList();
    } catch (e) { setStatus('불러오기 실패: ' + e.message, true); }
  };

  C.open = () => { C.load(); };

  /* ───── 받아쓰기 ───── */
  C.transcribe = async () => {
    if (st.busy) return;
    C.syncMediaSelect();
    if (!st.media) return TC.toast('받아쓸 미디어가 없습니다', true);
    const lang = $('cap-lang').value || 'ko', model = $('cap-model').value || 'base', media = st.media;
    st.busy = true; st.jobId = null;
    const btn = $('btn-transcribe'); btn.disabled = true; btn.textContent = '받아쓰는 중…';
    showProgress(true, 0, '시작');
    let finished = null;
    try {
      await streamTranscribe({ project: S.name, media, lang, model }, (ev, d) => {
        if (ev === 'start') { st.jobId = d.id; showProgress(true, 0, '준비'); }
        else if (ev === 'progress') {
          const p = (d && d.progress) || {};
          showProgress(true, p.percent || 0, p.message || '받아쓰는 중');
          if (d.status && d.status !== 'running') showProgress(true, 100, d.status === 'done' ? '완료' : d.status);
        } else if (ev === 'done') {
          finished = d;
        }
      });
      if (!finished) throw new Error('받아쓰기 응답이 끝났지만 결과가 없습니다(서버 로그 확인).');
      if (finished.status !== 'done') throw new Error((finished.error && finished.error.error) || '받아쓰기 실패');
      const r = finished.result || {};
      st.available = true; st.file = r.srtFile || null; st.dirty = false;
      st.cues = (r.cueList || []).map(c => ({ start: +c.start || 0, end: +c.end || 0, text: String(c.text || '') }));
      st.lang = r.language || lang;
      $('cap-lang').value = [...$('cap-lang').options].some(o => o.value === st.lang) ? st.lang : 'auto';
      renderList();
      showProgress(false);
      setStatus(`${r.language || lang} · ${r.model || model} · 자막 ${st.cues.length}개 · ${((r.timing && r.timing.totalMs) / 1000 || 0).toFixed(1)}초`);
      TC.toast(`받아쓰기 완료 — 자막 ${st.cues.length}개`);
      await C.load();
    } catch (e) {
      showProgress(false);
      setStatus('실패: ' + e.message, true);
      TC.toast('받아쓰기 실패: ' + e.message, true);
    } finally {
      st.busy = false; btn.disabled = false; btn.textContent = '받아쓰기';
      updateCount();
    }
  };

  C.cancel = async () => {
    if (!st.jobId) return;
    try { await TC.api('POST', `/api/jobs/${st.jobId}/cancel`, {}); setStatus('취소 요청…'); }
    catch (e) { TC.toast(e.message, true); }
  };

  /* ───── 저장 · 적용 ───── */
  C.save = async ({ apply = true } = {}) => {
    if (!st.cues.length) return TC.toast('저장할 자막이 없습니다', true);
    const cues = st.cues.map(c => ({ start: Math.max(0, c.start), end: Math.max(c.start, c.end || c.start + 0.5), text: String(c.text || '').trim() })).filter(c => c.text);
    if (!cues.length) return TC.toast('빈 자막뿐입니다 — 저장할 내용이 없습니다', true);
    const btn = $('btn-cap-save'); btn.disabled = true;
    try {
      const r = await TC.api('POST', '/api/transcribe/save', { project: S.name, media: st.media, lang: st.lang, cues, apply });
      st.file = r.srtFile; st.dirty = false;
      document.querySelectorAll('#cap-list .cap-row.dirty').forEach(e => e.classList.remove('dirty'));
      st.cues = cues;
      updateCount();
      TC.toast(`자막 ${r.cues}개 저장${r.applied ? ' · 프로젝트에 적용' : ''}`);
      setStatus(`저장됨 · ${r.srtFile}${r.applied ? ' · <captions srt>' : ''}`);
      if (apply) await TC.reload(true);
    } catch (e) { TC.toast('저장 실패: ' + e.message, true); }
    finally { btn.disabled = false; }
  };

  C.apply = async () => {
    if (!st.file) return TC.toast('먼저 받아쓰기나 저장을 하세요', true);
    if (st.dirty) return C.save({ apply: true });
    try {
      const r = await TC.api('POST', '/api/transcribe/save', { project: S.name, media: st.media, lang: st.lang, srt: await currentSrt(), apply: true });
      setStatus(`적용됨 · ${r.srtFile}`);
      TC.toast('프로젝트에 자막을 적용했습니다');
      await TC.reload(true);
    } catch (e) { TC.toast('적용 실패: ' + e.message, true); }
  };

  async function currentSrt() {
    const r = await TC.api('GET', `/api/transcribe?project=${encodeURIComponent(S.name)}&media=${encodeURIComponent(st.media)}`);
    return r.srt || '';
  }

  C.addCue = () => {
    const t = S.playhead || 0;
    st.cues.push({ start: t, end: t + 2, text: '' });
    st.dirty = true;
    renderList();
    const rows = document.querySelectorAll('#cap-list .cap-row');
    const last = rows[rows.length - 1];
    if (last) { last.classList.add('on'); const ta = last.querySelector('textarea'); if (ta) ta.focus(); last.scrollIntoView({ block: 'nearest' }); }
  };

  C.init = () => {
    $('btn-transcribe').onclick = () => C.transcribe();
    $('btn-cap-save').onclick = () => C.save({ apply: true });
    $('btn-cap-apply').onclick = () => C.apply();
    $('btn-cap-add').onclick = () => C.addCue();
    $('cap-cancel').onclick = () => C.cancel();
    $('cap-media').onchange = () => { st.media = $('cap-media').value; C.load(); };
    $('cap-lang').onchange = () => { st.lang = $('cap-lang').value; };
    $('cap-model').onchange = () => { st.model = $('cap-model').value; };
    window.addEventListener('beforeunload', e => { if (st.dirty) { e.preventDefault(); e.returnValue = ''; } });
  };
})();
