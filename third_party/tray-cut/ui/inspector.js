'use strict';
/* 인스펙터: 선택 항목 속성 · 트랙 · 프로젝트 설정 · 자막 · 프로젝트 효과 */
(() => {
  const TC = window.TC;
  const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
  const I = TC.inspector = {};

  function field(label, input, unit) {
    const row = document.createElement('div'); row.className = 'field';
    const l = document.createElement('label'); l.textContent = label;
    const wrap = document.createElement('div'); wrap.style.display = 'flex'; wrap.style.alignItems = 'center'; wrap.style.gap = '4px';
    wrap.appendChild(input);
    if (unit) { const u = document.createElement('span'); u.className = 'unit'; u.textContent = unit; wrap.appendChild(u); }
    row.append(l, wrap); return row;
  }
  function inputNum(value, step, onCommit, { min, max } = {}) {
    const i = document.createElement('input'); i.type = 'number'; i.step = step || 'any'; i.value = value === undefined || value === null ? '' : String(Number(value).toFixed(3)).replace(/\.?0+$/, '') || '0';
    if (min !== undefined) i.min = min; if (max !== undefined) i.max = max;
    i.addEventListener('change', () => { const v = i.value === '' ? '' : Number(i.value); if (Number.isNaN(v)) return; onCommit(v); });
    i.addEventListener('keydown', e => { if (e.key === 'Enter') i.blur(); });
    return i;
  }
  function inputText(value, onCommit, placeholder) {
    const i = document.createElement('input'); i.type = 'text'; i.value = value == null ? '' : value; if (placeholder) i.placeholder = placeholder;
    const go = () => onCommit(i.value);
    i.addEventListener('change', go);
    i.addEventListener('keydown', e => { if (e.key === 'Enter') { go(); i.blur(); } });
    return i;
  }
  function select(value, options, onCommit) {
    const s = document.createElement('select');
    for (const o of options) { const op = document.createElement('option'); op.value = o; op.textContent = o; s.appendChild(op); }
    if (value !== undefined && !options.includes(value)) { const op = document.createElement('option'); op.value = value; op.textContent = value + ' (지원 안 됨)'; s.appendChild(op); }
    s.value = value || options[0];
    s.addEventListener('change', () => onCommit(s.value));
    return s;
  }
  function check(value, onCommit, label) {
    const b = document.createElement('button'); b.className = 'chip' + (value ? ' on' : ''); b.textContent = label;
    b.onclick = () => onCommit(!value);
    return b;
  }
  function sect(title, ...kids) { const d = document.createElement('div'); d.className = 'sect'; d.innerHTML = `<h4>${TC.esc(title)}</h4>`; kids.forEach(k => k && d.appendChild(k)); return d; }

  async function commitAttr(item, name, value) {
    const src = TC.patch.setAttr(TC.S.source, item, name, value === '' || value === undefined ? null : value);
    await TC.patch.commit(src, { label: '속성 변경' });
  }
  async function commitText(item, text) { await TC.patch.commit(TC.patch.setText(TC.S.source, item, text), { label: '텍스트 변경' }); }
  async function commitProject(name, value) { await TC.patch.commit(TC.patch.setProjectAttr(TC.S.source, name, value), { label: '프로젝트 설정' }); }
  async function commitCaptions(name, value) {
    const cap = TC.S.model.captions;
    if (!cap) { try { await TC.cmd('captions set', { project: TC.S.name, kv: { [name]: value } }); await TC.reload(true); } catch (e) { TC.toast(e.message, true); } return; }
    const src = TC.patch.setAttr(TC.S.source, { attrSpans: TC.S.model.project.captions.attrSpans, openSpan: TC.S.model.project.captions.span }, name, value);
    await TC.patch.commit(src, { label: '자막 설정' });
  }
  async function fx(kv) {
    try { await TC.cmd('fx set', { project: TC.S.name, tag: Object.keys(kv)[0], kv: kv[Object.keys(kv)[0]] }); await TC.reload(true); }
    catch (e) { TC.toast(e.message, true); }
  }

  I.render = () => {
    const box = document.getElementById('inspector'); if (!box) return;
    const m = TC.S.model; box.innerHTML = '';
    if (!m) { box.innerHTML = '<div class="insp-empty">프로젝트를 불러오는 중…</div>'; return; }
    const picked = TC.selectedItem();

    /* 프로젝트 */
    const p = document.createElement('div'); p.className = 'sect';
    p.innerHTML = `<h4>프로젝트</h4>`;
    p.append(
      field('제목', inputText(m.title, v => commitProject('title', v))),
      field('크기', (() => { const i = document.createElement('input'); i.type = 'text'; i.value = `${m.size.w}x${m.size.h}`; i.style.width = '100%'; i.addEventListener('change', () => { if (/^\d{2,5}x\d{2,5}$/.test(i.value)) commitProject('size', i.value); else TC.toast('예: 1920x1080', true); }); return i; })()),
      field('FPS', select(String(m.fps), ['24', '25', '30', '50', '60'], v => commitProject('fps', v))),
      field('프리셋', select(m.preset, ['youtube-1080p', 'youtube-1080p60', 'youtube-4k', 'shorts-9x16', 'lecture-1080p', 'archive-1080p', 'draft'], v => commitProject('preset', v)))
    );
    box.appendChild(p);

    if (!picked) {
      const e = document.createElement('div'); e.className = 'insp-empty';
      e.innerHTML = '타임라인에서 클립·제목·오디오를 선택하면<br>속성을 여기서 바로 고칠 수 있습니다.';
      box.appendChild(e);
    } else if (picked.item) {
      const it = picked.item, track = picked.track;
      const head = document.createElement('div');
      head.innerHTML = `<div class="insp-title"><span class="kind">${TC.esc(it.kind)}</span>${TC.esc(it.label || it.kind)}</div><div class="insp-sub">${TC.esc(track.id)} · ${TC.tcShort(it.start)} +${it.dur.toFixed(2)}s · 줄 ${it.line}</div>`;
      box.appendChild(head);
      const s = document.createElement('div'); s.className = 'sect'; s.innerHTML = '<h4>기본</h4>';
      if (['title', 'scene', 'chart', 'slides', 'watermark', 'audio', 'sfx'].includes(it.kind)) s.append(
        field('시작', inputNum(it.start, 0.05, v => commitAttr(it, 'at', String(v.toFixed(3)))), '초'),
        field('길이', inputNum(it.dur, 0.05, v => commitAttr(it, it.attrs.dur !== undefined ? 'dur' : 'dur', String(Math.max(0.05, v).toFixed(3)))), '초')
      );
      if (it.kind === 'clip') s.append(
        field('원본 시작', inputNum(it.srcIn, 0.05, v => commitAttr(it, 'in', String(Math.max(0, v).toFixed(3)))), '초'),
        field('원본 끝', inputNum((it.srcIn || 0) + it.dur * num(it.attrs.speed, 1), 0.05, v => commitAttr(it, 'out', String(Math.max(0.05, v).toFixed(3)))), '초'),
        field('속도', inputNum(num(it.attrs.speed, 1), 0.05, v => commitAttr(it, 'speed', v === 1 ? null : String(v))), '×')
      );
      if (it.kind === 'gap') s.append(field('길이', inputNum(it.dur, 0.05, v => commitAttr(it, 'dur', String(v))), '초'));
      if (it.kind === 'title') s.append(field('문구', inputText(it.text, v => commitText(it, v))));
      box.appendChild(s);

      if (it.kind === 'title') {
        const st = sect('스타일',
          field('스타일', select(it.attrs.style || 'plain', ['title', 'lower-third', 'plain'], v => commitAttr(it, 'style', v))),
          field('애니', select(it.attrs.anim || 'fade', ['none', 'fade', 'up', 'pop'], v => commitAttr(it, 'anim', v))),
          field('크기', inputNum(it.attrs.size, 1, v => commitAttr(it, 'size', v ? String(v) : null)), 'px'),
          field('색', inputText(it.attrs.color || '#ffffff', v => commitAttr(it, 'color', v), '#ffffff'))
        ); box.appendChild(st);
      }
      if (it.kind === 'clip' || it.kind === 'audio' || it.kind === 'sfx') {
        const a = sect('오디오',
          field('음량', inputNum(num(it.attrs.volume, 1), 0.05, v => commitAttr(it, 'volume', v === 1 ? null : String(v))), '×'),
          field('페이드 인', inputNum(num(it.attrs['fade-in'], 0), 0.1, v => commitAttr(it, 'fade-in', v ? String(v) : null)), '초'),
          field('페이드 아웃', inputNum(num(it.attrs['fade-out'], 0), 0.1, v => commitAttr(it, 'fade-out', v ? String(v) : null)), '초')
        );
        if (it.kind === 'clip') {
          const fxRow = document.createElement('div'); fxRow.className = 'chips';
          fxRow.append(
            check(it.attrs.mute, v => commitAttr(it, 'mute', v ? 'true' : null), '음소거'),
            check(it.attrs.reverse, v => commitAttr(it, 'reverse', v ? 'true' : null), '역재생')
          );
          a.appendChild(fxRow);
          a.append(field('효과', inputText(it.attrs.fx || '', v => commitAttr(it, 'fx', v || null), 'zoom:1.0>1.15 blur-bg')));
          a.append(field('자동 컷', inputText(it.attrs.auto || '', v => commitAttr(it, 'auto', v || null), 'silence:0.6')));
        }
        if (it.kind === 'audio') a.append(field('덕킹', inputText(it.attrs.duck || '', v => commitAttr(it, 'duck', v || null), 'main:-12dB')));
        box.appendChild(a);
      }
      if (it.kind === 'chart') {
        const c = sect('차트',
          field('종류', select(it.attrs.type || 'bar', ['bar', 'line', 'pie', 'donut', 'progress'], v => commitAttr(it, 'type', v))),
          field('제목', inputText(it.attrs.title || '', v => commitAttr(it, 'title', v || null))),
          field('단위', inputText(it.attrs.unit || '', v => commitAttr(it, 'unit', v || null), '만원')),
          field('데이터', inputText(it.attrs.data || '', v => commitAttr(it, 'data', v || null), 'A,10; B,20'), ''),
          field('파일', inputText(it.attrs.src || '', v => commitAttr(it, 'src', v || null), 'raw/data.csv'))
        );
        box.appendChild(c);
      }
      if (it.kind === 'slides') {
        const c = sect('슬라이드 묶음',
          field('목록', inputText(it.attrs.src || '', v => commitAttr(it, 'src', v || null), 'raw/slides.json')),
          field('인라인', inputText(it.attrs.data || '', v => commitAttr(it, 'data', v || null), '[{"title":"1장"}]'))
        );
        box.appendChild(c);
      }
      if (it.kind === 'transition') {
        box.appendChild(sect('전환',
          field('종류', select(it.attrs.type || 'dissolve', ['dissolve', 'fade', 'fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'slideleft', 'slideup', 'circleopen', 'pixelize', 'zoomin'], v => commitAttr(it, 'type', v))),
          field('길이', inputNum(it.dur, 0.05, v => commitAttr(it, 'dur', String(v))), '초')));
      }
      if (it.kind === 'watermark') {
        box.appendChild(sect('워터마크',
          field('파일', inputText(it.attrs.src || '', v => commitAttr(it, 'src', v || null), 'raw/logo.png')),
          field('위치', select(it.attrs.pos || 'bottom-right', ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'], v => commitAttr(it, 'pos', v))),
          field('투명도', inputNum(num(it.attrs.opacity, 0.7), 0.05, v => commitAttr(it, 'opacity', String(v)))),
          field('크기', inputNum(num(it.attrs.scale, 0.15), 0.01, v => commitAttr(it, 'scale', String(v))))));
      }
      const acts = document.createElement('div'); acts.className = 'row';
      const bSplit = document.createElement('button'); bSplit.className = 'ghost small'; bSplit.textContent = '재생헤드에서 분할'; bSplit.onclick = () => TC.timeline.splitAtPlayhead();
      const bDel = document.createElement('button'); bDel.className = 'ghost small'; bDel.textContent = '삭제'; bDel.onclick = () => TC.timeline.deleteSelected();
      acts.append(bSplit, bDel); box.appendChild(acts);
    } else if (picked.track) {
      const tr = picked.track;
      box.appendChild(sect('트랙 ' + tr.id,
        field('이름', inputText(tr.label || tr.id, v => {
          const line = TC.S.source.split('\n')[tr.line - 1] || '';
          const openEnd = line.indexOf('>');
          const pseudo = { openSpan: { line: tr.line, start: openEnd, end: openEnd }, attrSpans: attrSpansOnLine(tr.line, line, openEnd) };
          TC.patch.commit(TC.patch.setAttr(TC.S.source, pseudo, 'label', v || null), { label: '트랙 이름' });
        }))));
    }

    /* 자막 */
    const cap = m.captions;
    const cs = sect('자막');
    if (cap) {
      cs.append(
        field('스타일', inputText(cap.style || '', v => commitCaptions('style', v || null), 'youtube-bold')),
        field('언어', inputText('', v => commitCaptions('lang', v || null), 'ko'))
      );
      const b = document.createElement('button'); b.className = 'ghost small'; b.textContent = '자막 제거';
      b.onclick = async () => { if (confirm('자막 설정을 지울까요?')) await commitCaptions('from', null); };
      cs.appendChild(b);
    } else {
      const b = document.createElement('button'); b.className = 'ghost small'; b.textContent = '첫 미디어 받아쓰기로 자막 켜기';
      b.onclick = async () => {
        const first = m.media.find(x => x.hasVideo !== false) || m.media[0]; if (!first) return TC.toast('미디어가 없습니다', true);
        try { await TC.cmd('captions set', { project: TC.S.name, kv: { from: first.id, style: 'youtube-bold' } }); await TC.reload(true); }
        catch (e) { TC.toast(e.message, true); }
      };
      cs.appendChild(b);
    }
    box.appendChild(cs);

    /* 프로젝트 효과 */
    const fxs = sect('프로젝트 효과');
    const fxLine = document.createElement('div'); fxLine.className = 'chips';
    const has = k => !!(m.fx && m.fx[k]);
    const mkFx = (key, label, kv) => {
      const b = document.createElement('button'); b.className = 'chip' + (has(key) ? ' on' : ''); b.textContent = label;
      b.onclick = async () => {
        if (has(key)) { try { await TC.cmd('clip set', { project: TC.S.name, selector: 'cut', kv: {} }); } catch (_) { } }
        try { await TC.cmd('fx set', { project: TC.S.name, tag: key, kv }); await TC.reload(true); } catch (e) { TC.toast(e.message, true); }
      };
      return b;
    };
    fxLine.append(mkFx('color', '색 보정', { brightness: '0.02' }), mkFx('loudnorm', '음량 -14', { target: '-14 LUFS', peak: '-1.5' }), mkFx('stabilize', '손떨림 보정', { strength: '0.6' }), mkFx('denoise', '노이즈 제거', { video: 'light', audio: 'true' }));
    fxs.appendChild(fxLine);
    const info = document.createElement('p'); info.className = 'muted small'; info.textContent = '비활성 효과를 누르면 추가됩니다. 세부 조정은 색보정·오디오 탭에서.';
    fxs.appendChild(info);
    box.appendChild(fxs);

    function attrSpansOnLine(lineNo, lineText, openEnd) {
      const spans = {}; const re = /([\w-]+)\s*=\s*"([^"]*)"/g; let mm;
      const base = TC.patch.lineStarts(TC.S.source)[lineNo - 1];
      while ((mm = re.exec(lineText.slice(0, openEnd)))) {
        const a = base + mm.index + mm[0].indexOf('"') + 1 - base;
        spans[mm[1]] = { line: lineNo, start: a, end: a + mm[2].length };
      }
      return spans;
    }
  };
})();
