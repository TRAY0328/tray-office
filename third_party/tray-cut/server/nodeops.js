'use strict';
const P = require('../engine/parser');
const T = require('../engine/time');
const { CutError, didYouMean } = require('../engine/errors');
const { buildModel } = require('../engine/model');

/**
 * 프로젝트 텍스트를 "소스 최소 수정"으로 고치는 연산들.
 * 선택자: cut | track:V1 | V1 | V1:3 (트랙의 3번째 요소) | clip:<id> | note:<id> | media:<id> | output:<id> | <id>
 */
function ctxOf(src) {
  const root = P.parse(src);
  const cut = P.elements(root).find(e => e.name === 'cut');
  if (!cut) throw new CutError('루트 <cut> 이 없습니다.', { code: 'NO_ROOT' });
  const fps = Number(P.attr(cut, 'fps') || 30);
  return { root, cut, fps };
}

function select(cut, sel) {
  if (sel === 'cut') return cut;
  let m;
  if ((m = /^(?:track:)?([\w-]+):(\d+)$/.exec(sel))) {
    const track = P.find(cut, 'track').find(t => P.attr(t, 'id') === m[1]);
    if (!track) throw noSel(cut, `트랙 "${m[1]}"`, P.find(cut, 'track').map(t => P.attr(t, 'id')));
    const el = P.elements(track)[Number(m[2]) - 1];
    if (!el) throw new CutError(`트랙 ${m[1]} 에는 ${P.elements(track).length}개 요소뿐입니다. (${m[2]}번째 요소 없음)`, { code: 'NO_SELECTOR' });
    return el;
  }
  if ((m = /^(?:track:)([\w-]+)$/.exec(sel)) || (!sel.includes(':') && P.find(cut, 'track').some(t => P.attr(t, 'id') === sel))) {
    const id = m ? m[1] : sel;
    const t = P.find(cut, 'track').find(x => P.attr(x, 'id') === id);
    if (!t) throw noSel(cut, `트랙 "${id}"`, P.find(cut, 'track').map(x => P.attr(x, 'id')));
    return t;
  }
  const tag = sel.includes(':') ? sel.split(':')[0] : null;
  const id = sel.includes(':') ? sel.slice(sel.indexOf(':') + 1) : sel;
  let found = null; const all = [];
  P.walk(cut, n => { const nid = P.attr(n, 'id'); if (nid) { all.push(`${n.name}:${nid}`); if (nid === id && (!tag || n.name === tag)) found = found || n; } });
  if (!found) throw noSel(cut, `"${sel}"`, all);
  return found;
}
function noSel(cut, what, cands) {
  const dm = didYouMean(what.replace(/[":]/g, ''), cands.map(String));
  return new CutError(`${what} 를 찾을 수 없습니다.${cands.length ? ' 선택 가능: ' + cands.slice(0, 10).join(', ') : ''}${dm.length ? ' — 혹시 ' + dm[0] + '?' : ''}`, { code: 'NO_SELECTOR', candidates: cands });
}

/** 속성 일괄 설정. 값이 null/''/undefined 이면 속성 제거 */
function applyAttrs(src, nodeLoc, attrs) {
  // 같은 노드를 여러 번 고쳐야 하므로 매번 다시 파싱해서 노드를 찾는다
  let cur = src; const startOffset = nodeLoc.start;
  for (const [k, v] of Object.entries(attrs)) {
    const { cut } = ctxOf(cur);
    const n = findByStart(cut, startOffset);
    cur = (v === null || v === undefined || v === '') ? P.removeAttr(cur, n, k) : P.setAttr(cur, n, k, String(v));
  }
  return cur;
}
function findByStart(cut, start) {
  let hit = cut.start === start ? cut : null; P.walk(cut, n => { if (n.start === start) hit = n; });
  if (!hit) throw new CutError('내부 오류: 노드 위치를 다시 찾지 못했습니다.', { code: 'INTERNAL' });
  return hit;
}

function nodeSet(src, selector, attrs, text) {
  const { cut } = ctxOf(src);
  const n = select(cut, selector);
  const start = n.start;
  let out = applyAttrs(src, n, attrs || {});
  if (text !== undefined && text !== null) { const { cut: c2 } = ctxOf(out); out = P.setText(out, findByStart(c2, start), text); }
  return out;
}
function nodeRm(src, selector) {
  const { cut } = ctxOf(src); const n = select(cut, selector);
  if (n === cut) throw new CutError('<cut> 루트는 지울 수 없습니다.', { code: 'NO_DELETE_ROOT' });
  return P.removeNode(src, n);
}
function nodeAdd(src, parentSel, tag, attrs, text, index) {
  const { cut } = ctxOf(src); const parent = select(cut, parentSel);
  return P.insertChild(src, parent, P.buildTag(tag, attrs, text), index);
}

/* ---- 도메인별 편의 연산 ---- */
function firstTrack(cut, type, create) { return P.find(cut, 'track').find(t => P.attr(t, 'type') === type) || null; }
function ensureTrack(src, type, defId) {
  let { cut } = ctxOf(src);
  let t = firstTrack(cut, type);
  if (t) return { src, id: P.attr(t, 'id') };
  const tl = P.find(cut, 'timeline')[0];
  if (!tl) throw new CutError('<timeline> 이 없습니다.', { code: 'NO_TIMELINE' });
  const id = defId || { video: 'V1', overlay: 'V2', audio: 'A1' }[type];
  return { src: P.insertChild(src, tl, P.buildTag('track', { id, type }, null).replace('/>', '></track>')), id };
}

function clipAdd(src, a) {
  let s = src;
  let trackId = a.track;
  if (!trackId) { const e = ensureTrack(s, 'video'); s = e.src; trackId = e.id; }
  const attrs = { id: a.id, src: a.src, in: a.in, out: a.out, say: a.say, 'to-say': a['to-say'], nth: a.nth, near: a.near, auto: a.auto, speed: a.speed, fx: a.fx, volume: a.volume, at: a.at };
  if (!a.src) throw new CutError('clip add 에는 --src <mediaId> 가 필요합니다.', { code: 'ARGS' });
  const { cut: c2 } = ctxOf(s);
  const t = select(c2, trackId);
  const idx = a.index !== undefined ? Number(a.index) - 1 : undefined;
  return P.insertChild(s, t, P.buildTag('clip', attrs), idx);
}
function clipMv(src, selector, toIndex) {
  const { cut } = ctxOf(src); const n = select(cut, selector);
  const track = n.parent; const els = P.elements(track);
  const text = src.slice(n.start, n.end);
  let out = P.removeNode(src, n);
  const { cut: c2 } = ctxOf(out);
  const t2 = findByStart(c2, track.start);
  const idx = Math.max(0, Math.min(P.elements(t2).length, Number(toIndex) - 1));
  void els;
  return P.insertChild(out, t2, text, idx >= P.elements(t2).length ? undefined : idx);
}
/** 원본 시간 at 에서 클립을 둘로 나눈다. 클립에 in/out 이 없으면 mediaDuration(id) 로 보충 */
function clipSplit(src, selector, atStr, mediaDuration) {
  const { cut, fps } = ctxOf(src); const n = select(cut, selector);
  if (n.name !== 'clip') throw new CutError(`${selector} 는 clip 이 아닙니다.`, { code: 'ARGS' });
  const a = P.attrObj(n);
  if (a.say) throw new CutError('say 로 지정된 클립은 나눌 수 없습니다. 먼저 `cut resolve` 후 in/out 으로 바꾸거나 say/to-say 를 조정하세요.', { code: 'SPLIT_SAY' });
  const at = T.parseSeconds(atStr, fps);
  const inS = T.parseSeconds(a.in ?? a.from ?? '0', fps);
  const outS = a.out ?? a.to ?? undefined; const outV = outS !== undefined ? T.parseSeconds(outS, fps) : (mediaDuration ? mediaDuration(a.src) : undefined);
  if (outV === undefined) throw new CutError('클립 끝을 알 수 없습니다. out 을 지정하거나 분석 후 다시 시도하세요.', { code: 'SPLIT_NO_OUT' });
  if (!(at > inS && at < outV)) throw new CutError(`분할 시점 ${atStr} 가 클립 범위(${T.fmtSec(inS)}~${T.fmtSec(outV)}) 밖입니다. (원본 시간 기준)`, { code: 'SPLIT_RANGE' });
  const fmt = x => String(Number(x.toFixed(3)));
  const base = { ...a }; delete base.in; delete base.from; delete base.out; delete base.to; delete base.id;
  const one = P.buildTag('clip', { ...base, in: fmt(inS), out: fmt(at), id: a.id ? a.id + 'a' : undefined });
  const two = P.buildTag('clip', { ...base, in: fmt(at), out: fmt(outV), id: a.id ? a.id + 'b' : undefined });
  const ind = (() => { let ls = n.start; while (ls > 0 && src[ls - 1] !== '\n') ls--; return /^[ \t]*/.exec(src.slice(ls, n.start))[0]; })();
  return P.splice(src, n.start, n.end, one + '\n' + ind + two);
}

function nextNoteId(cut) {
  const ids = new Set(); P.walk(cut, n => { const i = P.attr(n, 'id'); if (i) ids.add(i); });
  let k = 1; while (ids.has('n' + k)) k++; return 'n' + k;
}
function noteAdd(src, a) {
  const { cut, fps } = ctxOf(src);
  if (!a.text || !String(a.text).trim()) throw new CutError('메모 내용이 비었습니다.', { code: 'ARGS' });
  if (a.at !== undefined) T.parseSeconds(a.at, fps);
  const id = a.id || nextNoteId(cut);
  return { src: P.insertChild(src, cut, P.buildTag('note', { id, at: a.at, by: a.by || 'human', status: 'open' }, String(a.text).trim())), id };
}
function noteDone(src, id) {
  const { cut } = ctxOf(src);
  const n = P.find(cut, 'note').find(x => P.attr(x, 'id') === id);
  if (!n) throw noSel(cut, `메모 "${id}"`, P.find(cut, 'note').map(x => P.attr(x, 'id')).filter(Boolean));
  return nodeSet(src, `note:${id}`, { status: 'done' });
}
function notesOf(src, onlyOpen) {
  const m = buildModel(src); const fps = m.fps;
  return m.notes.filter(n => !onlyOpen || n.status === 'open').map(n => ({ id: n.id, at: n.at, atSec: n.atF !== undefined ? n.atF / fps : undefined, by: n.by, status: n.status, text: n.text, line: n.line }));
}

function titleAdd(src, a) {
  const e = ensureTrack(src, 'overlay');
  const { cut } = ctxOf(e.src); const t = select(cut, a.track || e.id);
  if (!a.text) throw new CutError('title add 에는 --text 가 필요합니다.', { code: 'ARGS' });
  return P.insertChild(e.src, t, P.buildTag('title', { at: a.at, dur: a.dur, style: a.style, anim: a.anim }, a.text));
}
function audioAdd(src, a) {
  const e = ensureTrack(src, 'audio');
  const { cut } = ctxOf(e.src); const t = select(cut, a.track || e.id);
  if (!a.src) throw new CutError('audio add 에는 --src 가 필요합니다.', { code: 'ARGS' });
  return P.insertChild(e.src, t, P.buildTag(a.sfx ? 'sfx' : 'audio', { src: a.src, at: a.at, volume: a.volume, duck: a.duck, 'fade-in': a['fade-in'], 'fade-out': a['fade-out'], loop: a.loop }));
}
function transitionAdd(src, afterSel, type, dur) {
  const { cut } = ctxOf(src); const n = select(cut, afterSel);
  const ind = (() => { let ls = n.start; while (ls > 0 && src[ls - 1] !== '\n') ls--; return /^[ \t]*/.exec(src.slice(ls, n.start))[0]; })();
  return P.splice(src, n.end, n.end, '\n' + ind + P.buildTag('transition', { type: type || 'dissolve', dur: dur || '0.5' }));
}
/** <fx> 안의 효과 태그를 설정(없으면 생성, 있으면 속성 갱신) */
function fxSet(src, tag, attrs) {
  let { cut } = ctxOf(src);
  let fx = P.find(cut, 'fx')[0]; let s = src;
  if (!fx) { s = P.insertChild(s, cut, '<fx target="V1"></fx>'); ({ cut } = ctxOf(s)); fx = P.find(cut, 'fx')[0]; }
  const ex = P.elements(fx).find(e => e.name === tag);
  if (ex) {
    let out = s; const start = ex.start;
    for (const [k, v] of Object.entries(attrs)) { const { cut: c2 } = ctxOf(out); const n = findByStart(c2, start); out = (v === null || v === '') ? P.removeAttr(out, n, k) : P.setAttr(out, n, k, String(v)); }
    return out;
  }
  return P.insertChild(s, fx, P.buildTag(tag, attrs));
}
function captionsSet(src, attrs) {
  const { cut } = ctxOf(src); const ex = P.find(cut, 'captions')[0];
  if (ex) return applyAttrs(src, ex, attrs);
  const tl = P.find(cut, 'timeline')[0];
  if (!tl) throw new CutError('<timeline> 이 없습니다.', { code: 'NO_TIMELINE' });
  return P.insertChild(src, tl, P.buildTag('captions', attrs));
}
function trackAdd(src, id, type) {
  const { cut } = ctxOf(src); const tl = P.find(cut, 'timeline')[0];
  if (!tl) throw new CutError('<timeline> 이 없습니다.', { code: 'NO_TIMELINE' });
  return P.insertChild(src, tl, '<track id="' + P.encodeAttr(id) + '" type="' + P.encodeAttr(type) + '"></track>');
}
function outputAdd(src, a) {
  const { cut } = ctxOf(src);
  return P.insertChild(src, cut, P.buildTag('output', { id: a.id, file: a.file, preset: a.preset, reframe: a.reframe, range: a.range }));
}
/** 차트 장면 추가: overlay 트랙(없으면 만듦)에 <chart> 삽입 */
function chartAdd(src, a) {
  const e = ensureTrack(src, 'overlay');
  const { cut } = ctxOf(e.src); const t = select(cut, a.track || e.id);
  if (!a.data && !a.src) throw new CutError('chart add 에는 --data "CSV/JSON" 또는 --src 파일 이 필요합니다.', { code: 'ARGS' });
  const tag = P.buildTag('chart', { type: a.type || 'bar', data: a.data, src: a.src, title: a.title, subtitle: a.subtitle, unit: a.unit, color: a.color, at: a.at, dur: a.dur });
  return P.insertChild(e.src, t, tag);
}
/** 슬라이드 묶음 추가: <slides src="slides.json" at dur /> */
function slidesAdd(src, a) {
  const e = ensureTrack(src, 'overlay');
  const { cut } = ctxOf(e.src); const t = select(cut, a.track || e.id);
  if (!a.src && !a.data) throw new CutError('slides add 에는 --src slides.json 또는 --data JSON 이 필요합니다.', { code: 'ARGS' });
  return P.insertChild(e.src, t, P.buildTag('slides', { src: a.src, data: a.data, at: a.at, dur: a.dur, transition: a.transition, captions: a.captions }));
}

module.exports = { ctxOf, select, nodeSet, nodeRm, nodeAdd, clipAdd, clipMv, clipSplit, noteAdd, noteDone, notesOf, titleAdd, audioAdd, transitionAdd, fxSet, captionsSet, trackAdd, outputAdd, chartAdd, slidesAdd, ensureTrack };
