'use strict';
/* 소스 패치 — model.span/attrSpans(1-based 줄 + 0-based 줄 내 오프셋)로 .cut.html 을 정확히 고친다. */
(() => {
  const TC = window.TC;

  function lineStarts(src) {
    const s = [0];
    for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) s.push(i + 1);
    return s;
  }
  function abs(src, span, which = 'start') {
    if (!span) return NaN;
    const starts = lineStarts(src);
    if (which === 'end') {
      if (span.end !== undefined) return starts[span.line - 1] + span.end;
      const l = span.endLine || span.line, c = span.endCol || 0;
      return starts[l - 1] + c;
    }
    return starts[span.line - 1] + span.start;
  }
  function apply(src, edits) {
    const list = edits.filter(e => e && Number.isFinite(e.start) && Number.isFinite(e.end)).sort((a, b) => b.start - a.start);
    let out = src;
    for (const e of list) out = out.slice(0, e.start) + (e.text || '') + out.slice(e.end);
    return out;
  }
  const enc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/\r?\n/g, ' ');
  const encText = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function setAttr(src, item, name, value, cell) {
    const sp = cell || (item && item.attrSpans && item.attrSpans[name]);
    if (value === null || value === undefined || value === '') return removeAttr(src, item, name, cell);
    if (!sp) {
      // 없는 속성: 여는 태그의 '>' 앞에 삽입 (openSpan). self-closing('<x/>')이면 '/' 앞에 넣는다.
      let at = abs(src, item.openSpan);
      if (!Number.isFinite(at)) return src;
      if (src[at] !== '>') { let k = at; while (k > 0 && /\s/.test(src[k])) k--; at = k; }
      if (src[at] === '>') { let k = at - 1; while (k > 0 && /\s/.test(src[k])) k--; if (src[k] === '/') at = k; }
      const pre = at > 0 && /\s/.test(src[at - 1]) ? '' : ' ';
      return apply(src, [{ start: at, end: at, text: `${pre}${name}="${enc(value)}" ` }]);
    }
    return apply(src, [{ start: abs(src, sp), end: abs(src, sp, 'end'), text: enc(value) }]);
  }
  function removeAttr(src, item, name, cell) {
    const sp = cell || (item && item.attrSpans && item.attrSpans[name]);
    if (!sp) return src;
    let s = abs(src, sp);
    if (src[s - 1] === '"' || src[s - 1] === "'") s--;
    let e = abs(src, sp, 'end');
    if (src[e] === '"' || src[e] === "'") e++;
    while (s > 0 && (src[s - 1] === ' ' || src[s - 1] === '\t')) s--;
    return apply(src, [{ start: s, end: e, text: '' }]);
  }
  function setProjectAttr(src, name, value) {
    const p = TC.S.model.project;
    return setAttr(src, { openSpan: p.span, attrSpans: p.attrSpans }, name, value);
  }
  function setText(src, item, value) {
    if (!item.textSpan) return src;
    return apply(src, [{ start: abs(src, item.textSpan), end: abs(src, item.textSpan, 'end'), text: encText(value) }]);
  }
  function removeItem(src, item) {
    let s = abs(src, item.span), e = abs(src, item.span, 'end');
    let ls = s; while (ls > 0 && (src[ls - 1] === ' ' || src[ls - 1] === '\t')) ls--;
    let le = e; while (le < src.length && (src[le] === ' ' || src[le] === '\t')) le++;
    const lineStart = ls === 0 || src[ls - 1] === '\n';
    const lineEnd = le >= src.length || src[le] === '\n' || src[le] === '\r';
    if (lineStart && lineEnd) {
      if (src[le] === '\r') le++;
      if (src[le] === '\n') le++;
      return apply(src, [{ start: ls, end: le, text: '' }]);
    }
    return apply(src, [{ start: s, end: e, text: '' }]);
  }
  function replaceItem(src, item, xml) {
    return apply(src, [{ start: abs(src, item.span), end: abs(src, item.span, 'end'), text: xml }]);
  }
  function insertItem(src, track, xml, index) {
    const indent = track.indent || '      ';
    let at, ins;
    const item = (index !== undefined && index >= 0 && index < track.items.length) ? track.items[index] : null;
    if (item) {
      const p = abs(src, item.span);
      let ls = p; while (ls > 0 && src[ls - 1] !== '\n') ls--;
      const onLine = /^[ \t]*$/.test(src.slice(ls, p));
      if (onLine) { at = ls; ins = indent + xml + '\n'; }
      else { at = p; ins = xml; }
    } else {
      at = abs(src, track.bodySpan);
      const before = src.slice(Math.max(0, at - 2), at);
      ins = (before.endsWith('\n') ? '' : '\n') + indent + xml + '\n';
    }
    return apply(src, [{ start: at, end: at, text: ins }]);
  }
  function tag(name, attrs, text) {
    const a = Object.entries(attrs || {}).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}="${enc(v)}"`).join(' ');
    if (text !== undefined && text !== null && text !== '') return `<${name}${a ? ' ' + a : ''}>${encText(text)}</${name}>`;
    return `<${name}${a ? ' ' + a : ''}/>`;
  }

  /* ── 커밋: 저장 → 성공하면 모델 갱신, 실패(409)면 아무것도 바꾸지 않음 ── */
  let seq = 0;
  async function commit(nextSource, { label = '편집', silent = false } = {}) {
    const S = TC.S;
    if (!S.name || nextSource === S.source) return false;
    if (S.saving) { TC.toast('저장 중입니다. 잠시 후 다시 시도하세요.', true); return false; }
    S.saving = true; seq++;
    const mySeq = seq;
    setSaveState('saving');
    try {
      const r = await TC.api('POST', `/api/cut/${encodeURIComponent(S.name)}/save`, { source: nextSource });
      if (mySeq !== seq) return false;
      S.undo.push(S.source); if (S.undo.length > 100) S.undo.shift();
      S.redo.length = 0;
      S.source = nextSource;
      S.model = r.model || S.model;
      S.validation = r.validation || S.validation;
      S.lastSavedAt = new Date();
      S.stale = true;
      hydrate(r);
      setSaveState('ok');
      if (!silent && label) TC.toast(label + ' · 저장됨');
      TC.hideErrors();
      TC.refreshAll({ keepPlayhead: true, skipSource: true });
      return true;
    } catch (e) {
      if (mySeq !== seq) return false;
      const j = e.json || {};
      const errs = j.errors || [];
      setSaveState('err');
      TC.showErrors(j.code === 'WOULD_ADD_ERRORS' ? '저장 거부 — 오류가 늘어납니다' : (j.error || e.message), errs.length ? errs : [{ message: e.message }]);
      TC.toast(j.code === 'WOULD_ADD_ERRORS' ? '오류가 늘어나 저장하지 않았습니다' : ('저장 실패: ' + (j.error || e.message)), true);
      return false;
    } finally {
      if (mySeq === seq) { S.saving = false; }
    }
  }
  function hydrate(r) {
    if (!r) return;
    if (r.model) TC.S.model = r.model;
    if (r.validation) TC.S.validation = r.validation;
  }
  function setSaveState(kind, text) {
    const el = document.getElementById('save-state'); if (!el) return;
    el.className = 'save ' + (kind === 'err' ? 'err' : 'ok');
    el.textContent = text || (kind === 'saving' ? '저장 중..' : kind === 'err' ? '저장 안 됨' : '저장됨 ' + (TC.S.lastSavedAt ? TC.S.lastSavedAt.toTimeString().slice(0, 5) : ''));
  }
  async function undo() {
    const S = TC.S;
    if (!S.undo.length) { TC.toast('되돌릴 편집이 없습니다'); return; }
    const prev = S.undo.pop();
    const cur = S.source;
    let r;
    try { r = await TC.api('POST', `/api/cut/${encodeURIComponent(S.name)}/save`, { source: prev }); }
    catch (e) { S.undo.push(prev); TC.toast('되돌리기 실패: ' + e.message, true); return; }
    S.redo.push(cur); S.source = prev; S.model = r.model || S.model; S.validation = r.validation;
    S.stale = true; setSaveState('ok'); TC.refreshAll({ keepPlayhead: true }); TC.toast('되돌렸습니다');
  }
  async function redo() {
    const S = TC.S;
    if (!S.redo.length) { TC.toast('다시 실행할 편집이 없습니다'); return; }
    const next = S.redo.pop(); const cur = S.source;
    let r;
    try { r = await TC.api('POST', `/api/cut/${encodeURIComponent(S.name)}/save`, { source: next }); }
    catch (e) { S.redo.push(next); TC.toast('다시 실행 실패: ' + e.message, true); return; }
    S.undo.push(cur); S.source = next; S.model = r.model || S.model; S.validation = r.validation;
    S.stale = true; setSaveState('ok'); TC.refreshAll({ keepPlayhead: true }); TC.toast('다시 실행');
  }

  TC.patch = { abs, apply, lineStarts, setAttr, removeAttr, setProjectAttr, setText, removeItem, replaceItem, insertItem, tag, commit, undo, redo, setSaveState };
})();
