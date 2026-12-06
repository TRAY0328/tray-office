'use strict';
const crypto = require('crypto');
const T = require('./time');
const { CutError } = require('./errors');

/** 정규화: 소문자 + 글자/숫자만 남김(공백·구두점 제거) */
function normalizeText(s) { return String(s).toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, ''); }

function buildWordIndex(transcript) {
  const words = (transcript.words || []).filter(w => normalizeText(w.w));
  let text = ''; const map = [];
  words.forEach((w, i) => { const nw = normalizeText(w.w); for (let k = 0; k < nw.length; k++) map.push(i); text += nw; });
  return { text, map, words };
}

function dice(a, b) {
  if (!a.length || !b.length) return 0;
  if (a === b) return 1;
  const bg = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const A = bg(a), B = bg(b); let inter = 0;
  for (const [g, c] of A) inter += Math.min(c, B.get(g) || 0);
  const total = Math.max(1, a.length - 1) + Math.max(1, b.length - 1);
  return (2 * inter) / total;
}

/** 부분 일치 후보(겹치지 않음). 각 후보: {wi0, wi1, start, end, text} */
function findOccurrences(index, phrase, from = 0) {
  const np = normalizeText(phrase);
  if (!np) throw new CutError('say 문장이 비어 있습니다(구두점만 있는 문장 포함).', { code: 'SAY_EMPTY' });
  const out = []; let pos = 0;
  while (true) {
    const k = index.text.indexOf(np, pos);
    if (k === -1) break;
    const wi0 = index.map[k], wi1 = index.map[k + np.length - 1];
    const w0 = index.words[wi0], w1 = index.words[wi1];
    if (w0.s >= from - 1e-6) out.push({ wi0, wi1, start: w0.s, end: w1.e, text: index.words.slice(wi0, wi1 + 1).map(w => w.w).join(' ') });
    pos = k + np.length;
  }
  return out;
}

function suggest(index, phrase, n = 3) {
  const np = normalizeText(phrase); const res = [];
  for (let i = 0; i < index.words.length; i++) {
    let acc = '';
    for (let j = i; j < index.words.length; j++) {
      acc += normalizeText(index.words[j].w);
      if (acc.length >= np.length * 0.8) {
        res.push({ score: dice(np, acc), wi0: i, wi1: j, start: index.words[i].s, end: index.words[j].e, text: index.words.slice(i, j + 1).map(w => w.w).join(' ') });
        if (acc.length >= np.length * 1.2) break;
      }
    }
  }
  res.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const r of res) { if (picked.every(p => r.wi0 > p.wi1 || r.wi1 < p.wi0)) picked.push(r); if (picked.length >= n) break; }
  return picked.map(r => ({ time: r.start, end: r.end, text: r.text, similarity: Math.round(r.score * 100) / 100 }));
}

const cand = (c, fps) => ({ time: c.start, at: T.fmtSec(c.start), end: c.end, text: c.text });

/** 한 개의 say 해석. 모호하면 오류(후보 목록 포함). 임의로 첫 번째를 고르지 않는다. */
function pickOccurrence(index, phrase, { nth, near, from = 0, label = 'say' }) {
  const occ = findOccurrences(index, phrase, from);
  if (occ.length === 0) {
    const sg = suggest(index, phrase);
    throw new CutError(`${label}="${phrase}" 와 일치하는 말을 받아쓰기에서 찾지 못했습니다.${sg.length ? ' 비슷한 후보: ' + sg.map(s => `[${T.fmtSec(s.time)}] "${s.text}"`).join(' / ') : ''}`,
      { code: 'SAY_NOT_FOUND', candidates: sg, hint: '`cut transcript --grep` 로 실제 받아쓰기 문장을 확인하거나 `cut transcript --replace` 로 오인식을 고치세요.' });
  }
  if (nth !== undefined) {
    if (!(nth >= 1) || nth > occ.length) throw new CutError(`${label}="${phrase}" 의 nth=${nth} 가 범위를 벗어났습니다 (일치 ${occ.length}개).`, { code: 'SAY_NTH', candidates: occ.map(c => cand(c)) });
    return occ[nth - 1];
  }
  if (near !== undefined) return occ.slice().sort((a, b) => Math.abs(a.start - near) - Math.abs(b.start - near))[0];
  if (occ.length > 1) {
    throw new CutError(`${label}="${phrase}" 가 ${occ.length}곳과 일치해 모호합니다: ${occ.map((c, i) => `#${i + 1} [${T.fmtSec(c.start)}] "${c.text}"`).join(' / ')}`,
      { code: 'SAY_AMBIGUOUS', candidates: occ.map(c => cand(c)), hint: 'nth="2" 처럼 번째를 지정하거나 near="03:00" 으로 가까운 곳을 고르세요.' });
  }
  return occ[0];
}

function parseAuto(s) {
  const o = {};
  for (const tok of String(s || '').trim().split(/\s+/).filter(Boolean)) {
    const [k, v] = tok.split(':');
    if (k === 'silence') o.silence = v === undefined ? 0.6 : Number(v);
    else if (k === 'filler') o.filler = v || 'ko';
    else throw new CutError(`auto 토큰을 알 수 없습니다: "${tok}"`, { code: 'AUTO_TOKEN', hint: 'silence:0.6 filler:ko 형식' });
    if (k === 'silence' && !(o.silence > 0)) throw new CutError(`auto silence 값이 올바르지 않습니다: "${tok}"`, { code: 'AUTO_TOKEN' });
  }
  return o;
}

/** [a,b] 구간에서 cuts(겹쳐도 됨)를 뺀 구간 목록 */
function subtractIntervals(a, b, cuts, minLen = 0.1) {
  const cs = cuts.map(c => [Math.max(a, c[0]), Math.min(b, c[1])]).filter(c => c[1] > c[0]).sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const c of cs) { const l = merged[merged.length - 1]; if (l && c[0] <= l[1]) l[1] = Math.max(l[1], c[1]); else merged.push([...c]); }
  const out = []; let cur = a;
  for (const c of merged) { if (c[0] - cur >= minLen) out.push([cur, c[0]]); cur = c[1]; }
  if (b - cur >= minLen) out.push([cur, b]);
  return out;
}

const SILENCE_KEEP = 0.12; // 무음 앞뒤로 남기는 자연스러운 여유(초)

function autoCuts(auto, a, b, ctxMedia) {
  const cuts = [];
  if (auto.silence !== undefined) {
    if (!ctxMedia.silences) throw new CutError('auto="silence:…" 는 무음 분석 결과가 필요합니다. 먼저 `cut analyze` 를 실행하세요.', { code: 'NEED_ANALYSIS' });
    for (const s of ctxMedia.silences) {
      if (s.end - s.start >= auto.silence && (s.end - s.start) > 2 * SILENCE_KEEP + 0.05) cuts.push([s.start + SILENCE_KEEP, s.end - SILENCE_KEEP]);
    }
  }
  if (auto.filler) {
    if (!ctxMedia.transcript) throw new CutError('auto="filler:…" 는 받아쓰기가 필요합니다. 먼저 `cut analyze --asr` 를 실행하세요.', { code: 'NEED_TRANSCRIPT' });
    const set = new Set((ctxMedia.fillers || []).map(normalizeText));
    for (const w of ctxMedia.transcript.words || []) if (set.has(normalizeText(w.w))) cuts.push([w.s, w.e]);
  }
  return cuts.filter(c => c[1] > a && c[0] < b);
}

function hashOf(obj) { return crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex').slice(0, 16); }

/**
 * 본편 비디오 트랙의 clip/gap/transition 을 "세그먼트" 목록으로 푼다.
 * 세그먼트(프레임 단위): {kind:'clip', src, inF, outF, speed, durF, volume, fx, ...} | {kind:'gap', durF}
 * transitions[i] = 세그먼트 i 와 i+1 사이 전환 {type, durF} (없으면 null)
 */
function resolveTimeline(model, ctx) {
  const fps = model.fps;
  const lock = { version: 1, entries: {} };
  const changes = []; const warnings = [];
  const track = model.tracks.find(t => t.type === 'video');
  const segments = []; const transitions = [];
  if (!track) return { segments, transitions, lock, changes, warnings, durationF: 0 };

  for (const it of track.items) {
    if (it.kind === 'clip') {
      const media = ctx.mediaInfo[it.src];
      if (!media) throw new CutError(`media "${it.src}" 의 분석(길이) 정보가 없습니다. 파일이 없거나 ffprobe 실패.`, { code: 'NO_MEDIA_INFO', line: it.line });
      const dur = media.duration;
      let a, b; let say = null;
      if (it.say !== undefined) {
        if (it.inF !== undefined || it.outF !== undefined) throw new CutError(`줄 ${it.line}: say 와 in/out(from/to) 는 함께 쓸 수 없습니다.`, { code: 'SAY_AND_RANGE', line: it.line });
        const tr = ctx.transcripts[it.src];
        if (!tr) throw new CutError(`줄 ${it.line}: say="${it.say}" 는 받아쓰기가 필요합니다. 먼저 \`cut analyze\` 로 media "${it.src}" 의 받아쓰기를 만드세요.`, { code: 'NEED_TRANSCRIPT', line: it.line });
        const key = `${track.id}:${it.clipIndex}`;
        const inputHash = hashOf({ say: it.say, toSay: it.toSay, nth: it.nth, near: it.near, pad: it.pad, tr: hashOf(tr.words || []) });
        const prev = ctx.lock && ctx.lock.entries && ctx.lock.entries[key];
        let res;
        if (prev && prev.inputHash === inputHash) res = prev.result;
        else {
          try {
            const idx = buildWordIndex(tr);
            const o1 = pickOccurrence(idx, it.say, { nth: it.nth, near: it.near });
            let s = o1.start, e = o1.end, matched = o1.text;
            if (it.toSay !== undefined) {
              const o2 = pickOccurrence(idx, it.toSay, { from: o1.end, near: it.near, label: 'to-say' });
              e = o2.end; matched += ' … ' + o2.text;
            }
            res = { start: Math.max(0, s - it.pad), end: Math.min(dur, e + it.pad), matched };
          } catch (e) { if (e instanceof CutError) e.line = it.line; throw e; }
          if (prev && (Math.abs(prev.result.start - res.start) > 1e-3 || Math.abs(prev.result.end - res.end) > 1e-3))
            changes.push({ key, say: it.say, before: [prev.result.start, prev.result.end], after: [res.start, res.end] });
        }
        lock.entries[key] = { inputHash, say: it.say, result: res };
        a = res.start; b = res.end; say = res.matched;
      } else {
        a = it.inF !== undefined ? it.inF / fps : 0;
        b = it.outF !== undefined ? it.outF / fps : dur;
      }
      if (b > dur + 1 / fps) throw new CutError(`줄 ${it.line}: 클립 끝 ${T.fmtSec(b)} 가 원본 길이 ${T.fmtSec(dur)} 를 넘습니다.`, { code: 'OUT_OF_RANGE', line: it.line });
      b = Math.min(b, dur);
      let ranges = [[a, b]];
      if (it.auto) {
        const auto = parseAuto(it.auto);
        const cuts = autoCuts(auto, a, b, { silences: ctx.silences[it.src], transcript: ctx.transcripts[it.src], fillers: ctx.fillers });
        ranges = subtractIntervals(a, b, cuts);
        if (!ranges.length) throw new CutError(`줄 ${it.line}: auto 컷 후 남는 구간이 없습니다.`, { code: 'AUTO_EMPTY', line: it.line });
      }
      ranges.forEach((r, ri) => {
        const inF = Math.round(r[0] * fps), outF = Math.round(r[1] * fps);
        if (outF <= inF) return;
        const durF = Math.max(1, Math.round((outF - inF) / it.speed));
        segments.push({ kind: 'clip', src: it.src, inF, outF, speed: it.speed, durF, volume: it.volume, mute: it.mute, reverse: it.reverse, fx: it.fx, fadeIn: ri === 0 ? it.fadeIn : 0, fadeOut: ri === ranges.length - 1 ? it.fadeOut : 0,
          autoCut: !!it.auto && ranges.length > 1, line: it.line, clipId: it.id, clipIndex: it.clipIndex, say });
        transitions.push(null);
      });
    } else if (it.kind === 'gap') {
      segments.push({ kind: 'gap', durF: it.durF, line: it.line }); transitions.push(null);
    } else if (it.kind === 'transition') {
      if (!segments.length) { warnings.push(`줄 ${it.line}: 맨 앞 transition 은 무시됩니다.`); continue; }
      transitions[segments.length - 1] = { type: it.ttype, durF: it.durF, line: it.line };
    }
  }
  // 마지막 세그먼트 뒤의 전환은 의미 없음
  if (transitions.length) transitions[transitions.length - 1] = null;
  // 전환 길이가 앞뒤 클립보다 길면 오류
  for (let i = 0; i < transitions.length - 1; i++) {
    const t = transitions[i]; if (!t) continue;
    const lim = Math.min(segments[i].durF, segments[i + 1].durF);
    if (t.durF >= lim) throw new CutError(`줄 ${t.line}: 전환 길이(${T.fmtFrames(t.durF, fps)})가 앞뒤 클립 중 짧은 쪽(${T.fmtFrames(lim, fps)}) 이상입니다.`, { code: 'TRANSITION_TOO_LONG', line: t.line });
  }
  // 타임라인 시작 프레임 계산 (전환은 겹치므로 durF 만큼 앞당김)
  let cursor = 0;
  segments.forEach((s, i) => { s.startF = cursor; cursor += s.durF; const t = transitions[i]; if (t) cursor -= t.durF; });
  const durationF = segments.length ? segments[segments.length - 1].startF + segments[segments.length - 1].durF : 0;
  return { segments, transitions, lock, changes, warnings, durationF };
}

/** 원본 시간(초) → 타임라인 프레임. 잘려나간 구간이면 null */
function srcToTimeline(segments, mediaId, tSec, fps) {
  for (const s of segments) {
    if (s.kind !== 'clip' || s.src !== mediaId) continue;
    const a = s.inF / fps, b = s.outF / fps;
    if (tSec >= a - 1e-9 && tSec < b - 1e-9) return s.startF + Math.round(((tSec - a) * fps) / s.speed);
  }
  return null;
}

/** output range: "say:문장" | "1:00-1:30" (타임라인 기준) → [startF, endF] */
function resolveRange(rangeStr, model, resolved, ctx) {
  const fps = model.fps;
  if (!rangeStr) return null;
  if (rangeStr.startsWith('say:')) {
    const phrase = rangeStr.slice(4);
    const mediaIds = [...new Set(resolved.segments.filter(s => s.kind === 'clip').map(s => s.src))];
    const hits = [];
    for (const id of mediaIds) {
      const tr = ctx.transcripts[id]; if (!tr) continue;
      const idx = buildWordIndex(tr);
      for (const o of findOccurrences(idx, phrase)) {
        const a = srcToTimeline(resolved.segments, id, o.start, fps), b = srcToTimeline(resolved.segments, id, Math.max(o.start, o.end - 1e-3), fps);
        if (a !== null && b !== null) hits.push({ a, b, text: o.text });
      }
    }
    if (!hits.length) throw new CutError(`output range="${rangeStr}" 와 일치하는 말이 편집된 영상 안에 없습니다.`, { code: 'RANGE_SAY_NOT_FOUND' });
    if (hits.length > 1) throw new CutError(`output range="${rangeStr}" 가 ${hits.length}곳과 일치해 모호합니다: ${hits.map(h => `[${T.fmtFrames(h.a, fps)}]`).join(', ')}`, { code: 'SAY_AMBIGUOUS', candidates: hits.map(h => ({ time: h.a / fps, text: h.text })) });
    return [hits[0].a, hits[0].b + 1];
  }
  const [a, b] = T.parseRange(rangeStr, fps);
  return [Math.round(a * fps), Math.round(b * fps)];
}

module.exports = { normalizeText, buildWordIndex, findOccurrences, suggest, pickOccurrence, parseAuto, subtractIntervals, resolveTimeline, srcToTimeline, resolveRange, hashOf, SILENCE_KEEP, dice };
