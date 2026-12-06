'use strict';
/* 출력 워크스페이스: 형식(코덱·컨테이너) 카드 · 해상도/프레임 프리셋 · 품질 · 렌더 큐 */
(() => {
  const TC = window.TC;
  const D = TC.deliver = { cur: 0, codecFilter: 'video' };
  const PRESETS = [
    ['youtube-1080p', 'YouTube 1080p', '1920×1080 · 30fps · H.264', 'video'],
    ['youtube-1080p60', 'YouTube 1080p60', '1920×1080 · 60fps', 'video'],
    ['youtube-4k', 'YouTube 4K', '3840×2160 · 30fps · 긴 렌더', 'video'],
    ['shorts-9x16', 'Shorts / Reels', '1080×1920 · 세로', 'video'],
    ['tiktok-9x16', 'TikTok 9:16', '1080×1920 · 6Mbps', 'video'],
    ['lecture-1080p', '강의 1080p', '1920×1080 · 작은 용량', 'video'],
    ['archive-1080p', '아카이브 H.264', 'CRF16 · 원본 품질', 'video'],
    ['archive-prores', '아카이브 ProRes', '422 · MOV 중간 코덱', 'video'],
    ['archive-ffv1', '아카이브 FFV1', '무손실 MKV', 'video'],
    ['web-vp9-1080p', '웹 VP9', '1080p · WebM', 'video'],
    ['web-av1-1080p', '웹 AV1', '1080p · WebM · 느림', 'video'],
    ['gif-small', 'GIF', '640×360 · 12fps', 'image'],
    ['webp-anim', '애니 WebP', '960×540 · 15fps', 'image'],
    ['png-seq', 'PNG 시퀀스', '1920×1080 · %04d', 'image'],
    ['audio-mp3', 'MP3', '192k · 오디오만', 'audio'],
    ['audio-wav', 'WAV', 'PCM · 오디오만', 'audio'],
    ['audio-flac', 'FLAC', '무손실 · 오디오만', 'audio'],
    ['audio-opus', 'Opus', '128k · 오디오만', 'audio'],
    ['draft', '초안(프록시)', '빠른 확인용', 'video']
  ];
  const CODEC_ORDER = ['h264', 'h265', 'av1', 'vp9', 'vp8', 'prores', 'dnxhd', 'ffv1', 'gif', 'webp', 'png-seq', 'mp3', 'wav', 'flac', 'opus'];
  const EXT = { h264: 'mp4', h265: 'mp4', av1: 'webm', vp9: 'webm', vp8: 'webm', prores: 'mov', dnxhd: 'mov', ffv1: 'mkv', gif: 'gif', webp: 'webp', 'png-seq': 'png', mp3: 'mp3', wav: 'wav', flac: 'flac', opus: 'ogg' };

  D.open = async () => {
    await TC.app.loadCaps();
    D.renderPresets(); D.renderCodecs(); D.renderOutputs(); D.renderQuality(); D.renderQueue();
  };
  const cur = () => ((TC.S.model && TC.S.model.outputs) || [])[D.cur] || ((TC.S.model && TC.S.model.outputs) || [])[0];

  function patchOutput(o, attrs) {
    let src = TC.S.source;
    for (const [k, v] of Object.entries(attrs)) src = TC.patch.setAttr(src, { attrSpans: o.attrSpans, openSpan: o.openSpan }, k, v === '' ? null : v);
    return TC.patch.commit(src, { label: '출력 설정' });
  }
  function codecOfOutput(o) {
    const caps = (TC.S.caps && TC.S.caps.codecs) || {};
    const presetCodec = (PRESET_CODEC[o.preset] || 'h264');
    return o.codec || presetCodec;
  }

  D.renderPresets = () => {
    const box = document.getElementById('presets'); box.innerHTML = '';
    const o = cur(); if (!o) return;
    const curCodec = codecOfOutput(o);
    for (const [id, name, desc, kind] of PRESETS) {
      if (D.codecFilter !== 'all' && kind !== D.codecFilter && !(D.codecFilter === 'video' && kind === 'image')) continue;
      const b = document.createElement('button'); b.className = (o.preset === id ? 'on' : '');
      b.innerHTML = `<b>${name}</b><span>${desc}</span>`;
      b.onclick = async () => {
        const attrs = { preset: id };
        // 프리셋의 코덱과 현재 코덱이 다르면 확장자도 바꾼다(사용자가 코드를 직접 고치지 않게)
        const pc = PRESET_CODEC[id];
        if (pc && pc !== curCodec) {
          attrs.codec = pc;
          if (o.file) attrs.file = o.file.replace(/\.[^.]+$/, '.' + EXT[pc]).replace('%04d.png', '%04d.png');
        }
        await patchOutput(o, attrs);
        D.renderPresets(); D.renderOutputs();
      };
      box.appendChild(b);
    }
  };

  D.renderCodecs = () => {
    const box = document.getElementById('codecs'); if (!box) return;
    const caps = (TC.S.caps && TC.S.caps.codecs) || {};
    const o = cur(); if (!o) return;
    const sel = codecOfOutput(o);
    box.innerHTML = '';
    for (const k of CODEC_ORDER) {
      const c = caps[k]; if (!c) continue;
      const b = document.createElement('button');
      b.className = 'codec-card' + (sel === k ? ' on' : '') + (c.available ? '' : ' off');
      b.disabled = !c.available;
      b.title = c.available ? (c.note || '') : (c.reason || '이 ffmpeg 에서 지원하지 않음');
      b.innerHTML = `<b>${TC.esc(c.label.split(' / ')[0])}</b><span>${TC.esc(c.container.toUpperCase())} · .${TC.esc(c.ext)}</span>${c.available ? '' : `<em>${TC.esc((c.reason || '미지원').slice(0, 46))}</em>`}`;
      b.onclick = async () => {
        const attrs = { codec: k };
        if (o.file) attrs.file = o.file.replace(/\.[^.]+$/, '.' + (c.ext || EXT[k]));
        if (k === 'png-seq' && !/%\d*d/.test(attrs.file || o.file)) attrs.file = (o.file || 'out/frames.png').replace(/\.[^.]+$/, '') + '-%04d.png';
        await patchOutput(o, attrs);
        D.renderCodecs(); D.renderOutputs(); D.renderPresets(); D.renderQuality();
      };
      box.appendChild(b);
    }
    const note = document.getElementById('codec-note');
    if (note) {
      const c = caps[sel];
      note.textContent = c ? `${c.label} — ${c.note || ''}${c.available ? '' : ' (사용 불가: ' + (c.reason || '') + ')'}` : '';
    }
  };

  D.renderOutputs = () => {
    const box = document.getElementById('outputs'); box.innerHTML = '';
    const outs = (TC.S.model && TC.S.model.outputs) || [];
    outs.forEach((o, i) => {
      const card = document.createElement('div'); card.className = 'out-card' + (i === D.cur ? ' on' : '');
      const head = document.createElement('div'); head.className = 'row';
      const codec = codecOfOutput(o);
      head.innerHTML = `<b>${TC.esc(o.id || 'output' + (i + 1))}</b><span class="muted small">${TC.esc(o.preset || '')} · ${TC.esc(codec)}</span>`;
      const file = document.createElement('input'); file.type = 'text'; file.value = o.file || ''; file.title = '작업폴더 기준 상대 경로';
      file.addEventListener('change', async () => {
        if (!file.value.trim()) return;
        await patchOutput(o, { file: file.value.trim() });
      });
      const reframe = document.createElement('select');
      for (const v of ['', 'fit', 'center', 'blur-bg']) { const op = document.createElement('option'); op.value = v; op.textContent = v || '리프레임 자동'; reframe.appendChild(op); }
      reframe.value = o.reframe || '';
      reframe.onchange = () => patchOutput(o, { reframe: reframe.value });
      const row = document.createElement('div'); row.className = 'row';
      const btn = document.createElement('button'); btn.className = 'primary small'; btn.textContent = '렌더';
      btn.onclick = () => { D.cur = i; D.start(i); };
      const btn2 = document.createElement('button'); btn2.className = 'ghost small'; btn2.textContent = '프록시';
      btn2.onclick = async () => { try { await TC.app.renderJob('preview', { project: TC.S.name }); } catch (e) { TC.toast(e.message, true); } };
      const pick = document.createElement('button'); pick.className = 'ghost small'; pick.textContent = i === D.cur ? '선택됨' : '선택';
      pick.onclick = () => { D.cur = i; D.renderOutputs(); D.renderCodecs(); D.renderPresets(); };
      row.append(btn, btn2, pick);
      card.append(head, file, reframe, row);
      if (o.range) { const r = document.createElement('span'); r.className = 'muted small'; r.textContent = '구간: ' + o.range; card.appendChild(r); }
      card.onclick = e => { if (e.target === card) { D.cur = i; D.renderOutputs(); D.renderCodecs(); D.renderPresets(); } };
      box.appendChild(card);
    });
  };

  D.renderQuality = () => {
    const box = document.getElementById('quality'); if (!box) return;
    const o = cur(); if (!o) return;
    const caps = (TC.S.caps && TC.S.caps.codecs) || {};
    const codec = codecOfOutput(o);
    const c = caps[codec] || { quality: { mode: 'crf', def: 20, min: 14, max: 32 } };
    box.innerHTML = '';
    const q = c.quality || { mode: 'crf', def: 20 };
    if (q.mode === 'crf' && q.min !== undefined) {
      const label = document.createElement('label'); label.textContent = '화질';
      const r = document.createElement('input'); r.type = 'range'; r.min = 0; r.max = 100; r.value = String(o.quality !== undefined ? o.quality : 70);
      const val = document.createElement('span'); val.className = 'muted small'; val.textContent = `${r.value}점`;
      const crfFromQ = v => Math.round(q.max - (v / 100) * (q.max - q.min));
      const show = () => { val.textContent = `${r.value}점 · crf ${crfFromQ(Number(r.value))}`; };
      show();
      r.oninput = show;
      r.onchange = () => patchOutput(o, { quality: r.value, crf: String(crfFromQ(Number(r.value))) });
      box.append(label, r, val);
    } else if (q.mode === 'bitrate') {
      const label = document.createElement('label'); label.textContent = '비트레이트';
      const inp = document.createElement('input'); inp.type = 'text'; inp.value = o.bitrate || '';
      inp.placeholder = `${q.def}M`;
      inp.onchange = () => patchOutput(o, { bitrate: inp.value.trim() });
      box.append(label, inp);
    } else if (q.mode === 'profile' && q.values) {
      const label = document.createElement('label'); label.textContent = '프로파일';
      const s = document.createElement('select');
      for (const v of q.values) { const op = document.createElement('option'); op.value = v; op.textContent = String(v); s.appendChild(op); }
      s.value = o.profile !== undefined ? o.profile : q.def;
      s.onchange = () => patchOutput(o, { profile: String(s.value) });
      box.append(label, s);
    } else {
      box.innerHTML = '<span class="muted small">이 형식은 별도 품질 설정이 없습니다.</span>';
    }
    // 예상 용량
    const total = (TC.S.model && TC.S.model.duration) || 0;
    let mbps = 8;
    if (codec === 'prores') mbps = 110; else if (codec === 'ffv1') mbps = 200; else if (codec === 'dnxhd') mbps = 36;
    else if (codec === 'vp9' || codec === 'av1') mbps = 4; else if (codec === 'gif') mbps = 1.2; else if (codec === 'webp') mbps = 2;
    else if (['mp3', 'opus'].includes(codec)) mbps = 0.192; else if (['wav', 'flac'].includes(codec)) mbps = 1.5;
    const est = document.createElement('p'); est.className = 'muted small';
    est.textContent = `예상 용량 ≈ ${((mbps * total) / 8).toFixed(1)}MB (${total.toFixed(1)}초, 대략값)`;
    box.appendChild(est);
  };

  D.start = async (i) => {
    const o = (TC.S.model.outputs || [])[i];
    if (!o) return;
    try { await TC.app.renderJob('render', { project: TC.S.name, output: o.id || i + 1, force: true }); TC.toast('렌더를 시작했습니다'); }
    catch (e) { TC.toast(e.message, true); }
  };

  D.renderQueue = () => {
    const box = document.getElementById('queue'); if (!box) return;
    const jobs = [...TC.S.jobs.values()].filter(j => ['render', 'preview', 'review', 'auto'].includes(j.command));
    box.innerHTML = '';
    if (!jobs.length) { box.innerHTML = '<p class="muted small">아직 렌더한 작업이 없습니다. “렌더”를 누르면 큐에 쌓입니다.</p>'; return; }
    for (const j of jobs.slice().reverse()) {
      const d = document.createElement('div'); d.className = 'qitem';
      const st = j.status === 'done' ? '완료' : j.status === 'error' ? '실패' : j.status === 'cancelled' ? '취소' : '진행 중';
      const pct = j.progress ? (j.progress.percent || 0) : 0;
      d.innerHTML = `<div class="qhead"><b>${j.command === 'preview' ? '미리보기' : '최종 렌더'}</b><span class="muted small">${j.args && j.args.project ? TC.esc(j.args.project) : ''}</span><span class="spacer"></span><span class="pill ${j.status === 'done' ? 'ok' : j.status === 'error' ? 'bad' : ''}">${st} ${pct}%</span></div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="muted small">${TC.esc((j.progress && j.progress.message) || '')}</div>`;
      if (j.status === 'running') { const b = document.createElement('button'); b.className = 'ghost small'; b.textContent = '취소'; b.onclick = () => TC.app.cancelJob(j.id); d.appendChild(b); }
      if (j.status === 'done' && j.result && j.result.relFile) {
        const row = document.createElement('div'); row.className = 'row';
        const a = document.createElement('a'); a.className = 'chip'; a.href = `/media/${encodeURIComponent(TC.S.name)}/final.mp4?t=${TC.H['X-Tray-Token']}`; a.target = '_blank'; a.textContent = '결과 재생';
        const b = document.createElement('button'); b.className = 'ghost small'; b.textContent = '폴더 열기';
        b.onclick = () => TC.api('POST', '/api/reveal', { project: TC.S.name, file: j.result.relFile }).catch(e => TC.toast(e.message, true));
        row.append(a, b); d.appendChild(row);
        const lg = document.createElement('div'); lg.className = 'muted small';
        lg.textContent = `${j.result.width || '?'}×${j.result.height || '?'} · ${Number(j.result.durationSec || 0).toFixed(2)}s · ${(Number(j.result.bytes || 0) / 1e6).toFixed(1)}MB → ${j.result.relFile}`;
        d.appendChild(lg);
      }
      if (j.status === 'error' && j.error) { const e = document.createElement('div'); e.className = 'small'; e.style.color = '#fca5a5'; e.textContent = j.error.error; d.appendChild(e); }
      box.appendChild(d);
    }
  };

  D.appendLog = (line) => {
    const el = document.getElementById('render-log'); if (!el) return;
    el.textContent = (el.textContent ? el.textContent + '\n' : '') + line;
    el.scrollTop = el.scrollHeight;
  };

  D.init = () => {
    document.getElementById('btn-add-output').onclick = async () => {
      const n = (TC.S.model.outputs || []).length + 1;
      try { await TC.cmd('output add', { project: TC.S.name, file: `out/export${n}.mp4`, preset: 'youtube-1080p', id: 'out' + n }); await TC.reload(true); D.renderOutputs(); }
      catch (e) { TC.toast(e.message, true); }
    };
    document.getElementById('btn-reveal').onclick = () => {
      const f = TC.S.data && TC.S.data.final && TC.S.data.final.file;
      TC.api('POST', '/api/reveal', { project: TC.S.name, ...(f ? { file: f } : {}) }).then(r => TC.toast('폴더를 열었습니다: ' + r.dir)).catch(e => TC.toast(e.message, true));
    };
    document.querySelectorAll('#format-filter button').forEach(b => b.onclick = () => {
      document.querySelectorAll('#format-filter button').forEach(x => x.classList.remove('on'));
      b.classList.add('on'); D.codecFilter = b.dataset.k; D.renderPresets();
    });
  };

  const PRESET_CODEC = { 'youtube-1080p': 'h264', 'youtube-1080p60': 'h264', 'youtube-4k': 'h264', 'shorts-9x16': 'h264', 'tiktok-9x16': 'h264', 'lecture-1080p': 'h264', 'archive-1080p': 'h264', 'archive-prores': 'prores', 'archive-ffv1': 'ffv1', 'web-vp9-1080p': 'vp9', 'web-av1-1080p': 'av1', 'gif-small': 'gif', 'webp-anim': 'webp', 'png-seq': 'png-seq', 'audio-mp3': 'mp3', 'audio-wav': 'wav', 'audio-flac': 'flac', 'audio-opus': 'opus', draft: 'h264' };
  D.PRESET_CODEC = PRESET_CODEC;
})();
