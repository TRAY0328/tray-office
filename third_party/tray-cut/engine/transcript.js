'use strict';
const { normalizeText, buildWordIndex, findOccurrences } = require('./resolve');

function msTimeToSec(s) { const m = /^(\d+):(\d+):(\d+)[,.](\d+)$/.exec(s || ''); return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + Number('0.' + m[4]) : null; }
const SPECIAL = /^\s*\[_[A-Z]+_?\d*\]\s*$|^\s*<\|.*\|>\s*$/;

/**
 * whisper.cpp JSON(-oj / -ojf / -ml 1 -sow) → {language, words:[{w,s,e,p}], segments:[{s,e,text}]}
 * 주의: 실제 whisper-cli 바이너리로는 이 환경에서 검증하지 못했다(형식은 공개 문서·소스 기준 구현, 픽스처로만 테스트).
 */
function normalizeWhisper(json, { language } = {}) {
  const items = json.transcription || json.segments || [];
  const words = [], segments = [];
  const off = it => {
    if (it.offsets) return [it.offsets.from / 1000, it.offsets.to / 1000];
    if (it.timestamps) return [msTimeToSec(it.timestamps.from), msTimeToSec(it.timestamps.to)];
    if (it.start !== undefined) return [it.start, it.end];
    return [null, null];
  };
  for (const it of items) {
    const [s, e] = off(it);
    const text = String(it.text || '').trim();
    if (!text || SPECIAL.test(text)) continue;
    segments.push({ s, e, text });
    if (Array.isArray(it.tokens) && it.tokens.length) {
      let cur = null;
      for (const tk of it.tokens) {
        const t = String(tk.text ?? ''); if (!t || SPECIAL.test(t)) continue;
        const [ts, te] = off(tk);
        if (ts === null) continue;
        if (!cur || /^\s/.test(t)) { if (cur) words.push(cur); cur = { w: t.trim(), s: ts, e: te, p: tk.p ?? null, _n: 1 }; }
        else { cur.w += t; cur.e = te; if (tk.p != null) cur.p = cur.p == null ? tk.p : (cur.p * cur._n + tk.p) / (cur._n + 1); cur._n++; }
      }
      if (cur) words.push(cur);
    } else {
      const parts = text.split(/\s+/).filter(Boolean);
      if (parts.length === 1) words.push({ w: parts[0], s, e, p: null });
      else { // 구간을 글자 수 비례로 배분(근사)
        const total = parts.reduce((a, b) => a + b.length, 0); let t0 = s;
        for (const p of parts) { const d = (e - s) * (p.length / total); words.push({ w: p, s: t0, e: t0 + d, p: null }); t0 += d; }
      }
    }
  }
  for (const w of words) delete w._n;
  return { version: 1, language: language || (json.result && json.result.language) || null, engine: 'whisper.cpp', words: words.filter(w => w.w && w.s !== null), segments };
}

/** 오인식 교정: "원문=>정정" . 단어열에서 정규화 부분일치를 찾아 첫 단어에 정정문을 넣고 나머지 단어 글자는 비운다(시간은 유지) */
function applyReplace(transcript, from, to) {
  const idx = buildWordIndex(transcript);
  const occ = findOccurrences(idx, from);
  const out = JSON.parse(JSON.stringify(transcript));
  // idx.words 는 글자가 있는 단어만 모은 것이므로, 원래 배열의 위치로 되돌려 접근한다
  const pos = []; transcript.words.forEach((w, i) => { if (normalizeText(w.w)) pos.push(i); });
  let n = 0;
  for (const o of occ.slice().reverse()) { // 뒤에서부터 바꿔야 앞쪽 인덱스가 유지된다
    const i0 = pos[o.wi0], i1 = pos[o.wi1];
    out.words[i0].w = to; out.words[i0].e = out.words[i1].e;
    out.words.splice(i0 + 1, i1 - i0);
    n++;
  }
  out.segments = (out.segments || []).map(s => ({ ...s, text: s.text.split(from).join(to) }));
  return { transcript: out, replaced: n };
}

/** 단어만 있는 받아쓰기(segments 없음)에서 구간을 만든다: 0.8초 이상 쉬거나, 문장부호로 끝나거나, 14단어를 넘기면 끊는다. */
function deriveSegments(words, gap = 0.8, maxWords = 14) {
  const out = []; let cur = null;
  for (const w of words || []) {
    if (cur && (w.s - cur.e >= gap || cur.n >= maxWords || /[.!?。…]$/.test(cur.last))) { out.push({ s: cur.s, e: cur.e, text: cur.t.join(' ') }); cur = null; }
    if (!cur) cur = { s: w.s, e: w.e, t: [], n: 0, last: '' };
    cur.t.push(w.w); cur.e = w.e; cur.n++; cur.last = w.w;
  }
  if (cur) out.push({ s: cur.s, e: cur.e, text: cur.t.join(' ') });
  return out;
}
module.exports = { deriveSegments, normalizeWhisper, applyReplace, msTimeToSec };
