'use strict';
/**
 * 화자 분리 "휴리스틱"(ML 아님): 무음으로 발화 구간을 나누고, 구간별 음높이(대역 제로크로싱)와
 * 음량(RMS)을 재서 2개 무리로 나눈 뒤 A/B 라벨을 붙인다. 정확도 한계가 크다(같은 사람이 오가거나
 * 목소리가 비슷하면 틀린다) — 결과에 heuristic:true 와 한계 문구를 항상 포함한다.
 */
const fs = require('fs');
const path = require('path');
const F = require('./ffmpeg');
const T = require('../engine/time');
const { CutError } = require('../engine/errors');

function voiceSegments(duration, silences, { minPause = 0.35, maxLen = 8, minLen = 0.25, pad = 0.05 } = {}) {
  const cuts = (silences || []).filter(s => s.duration >= minPause).map(s => [s.start + pad, s.end - pad]).filter(x => x[1] > x[0]).sort((a, b) => a[0] - b[0]);
  const out = []; let cur = 0;
  for (const c of cuts) { if (c[0] > cur) out.push([cur, c[0]]); cur = Math.max(cur, c[1]); }
  if (cur < duration) out.push([cur, duration]);
  const segs = [];
  for (const [a, b] of out) {
    if (b - a < minLen) continue;
    // 너무 긴 발화는 maxLen 으로 나눈다
    for (let t = a; t < b - 1e-6; t += maxLen) segs.push([t, Math.min(b, t + maxLen)]);
  }
  return segs;
}

async function stats(file, a, b, signal) {
  const r = await F.run(F.requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-ss', String(a), '-t', String(Math.max(0.05, b - a)), '-i', file, '-vn',
    '-af', 'highpass=f=90,lowpass=f=500,astats=metadata=1:measure_perchannel=0:measure_overall=RMS_level+Zero_crossings_rate+Peak_level', '-f', 'null', '-'], { signal, maxBuffer: 2 * 1024 * 1024 });
  const tail = r.stderr.slice(Math.max(0, r.stderr.lastIndexOf('Overall')));
  const num = re => { const m = re.exec(tail); return m ? Number(m[1]) : null; };
  return { rms: num(/RMS level dB:\s*(-?[\d.]+|-inf)/i), zcr: num(/Zero crossings rate:\s*([\d.]+)/i), peak: num(/Peak level dB:\s*(-?[\d.]+|-inf)/i) };
}

function kmeans2(points) {
  const xs = points.map(p => p.x);
  let c0 = Math.min(...xs), c1 = Math.max(...xs);
  if (c0 === c1) return points.map(() => 0);
  let lab = points.map(p => (p.x < (c0 + c1) / 2 ? 0 : 1));
  for (let it = 0; it < 12; it++) {
    const m0 = xs.filter((_, i) => lab[i] === 0), m1 = xs.filter((_, i) => lab[i] === 1);
    c0 = m0.length ? m0.reduce((a, b) => a + b, 0) / m0.length : c0;
    c1 = m1.length ? m1.reduce((a, b) => a + b, 0) / m1.length : c1;
    const nl = points.map(p => (Math.abs(p.x - c0) <= Math.abs(p.x - c1) ? 0 : 1));
    if (nl.every((v, i) => v === lab[i])) break;
    lab = nl;
  }
  return lab;
}

async function speakers(ws, name, model, { media, minPause = 0.35, maxSegments = 80, signal } = {}) {
  const id = media || Object.keys(model.media)[0];
  const m = model.media[id];
  if (!m) throw new CutError(`media "${id}" 가 없습니다. (있는 것: ${Object.keys(model.media).join(', ')})`, { code: 'MEDIA_REF' });
  const abs = ws.safePath(m.src, { mustExist: true });
  const dir = path.join(ws.stateRoot, name, 'analysis', id);
  let sil = null;
  try { sil = JSON.parse(fs.readFileSync(path.join(dir, 'silences.json'), 'utf8')); } catch (_) { /* */ }
  if (!sil) throw new CutError('화자 후보 분석에는 무음 분석 결과가 필요합니다. 먼저 `cut analyze` 를 실행하세요.', { code: 'NEED_ANALYSIS' });
  const probe = F.version('ffprobe') ? await require('./analyze').probe(abs) : null;
  const duration = probe ? probe.duration : Math.max(...sil.silences.map(s => s.end), 0);
  let tr = null;
  try { tr = JSON.parse(fs.readFileSync(path.join(dir, 'transcript.json'), 'utf8')); } catch (_) { /* */ }
  const segs = voiceSegments(duration, sil.silences, { minPause }).slice(0, maxSegments);
  const rows = [];
  for (const [a, b] of segs) {
    const s = await stats(abs, a, b, signal);
    if (s.rms === null || !Number.isFinite(s.rms)) continue;
    const f0 = s.zcr !== null ? s.zcr / 2 : null; // 대역(90~500Hz) 제로크로싱/2 ≈ 기본주파수 근사
    rows.push({ start: a, end: b, rms: s.rms, f0 });
  }
  if (!rows.length) return { media: id, heuristic: true, speakers: 0, segments: [], limit: '발화 구간을 찾지 못했습니다(무음만 있거나 분석 임계값이 안 맞음).' };
  // 음높이를 주 특징으로, 음량을 약하게 보조
  const f0s = rows.map(r => r.f0 || 0);
  const meanF = f0s.reduce((a, b) => a + b, 0) / f0s.length || 1;
  const meanR = rows.reduce((a, b) => a + (b.rms || 0), 0) / rows.length;
  const sdF = Math.sqrt(f0s.reduce((a, b) => a + (b - meanF) ** 2, 0) / f0s.length) || 1;
  const sdR = Math.sqrt(rows.reduce((a, b) => a + ((b.rms - meanR) ** 2), 0) / rows.length) || 1;
  const pts = rows.map(r => ({ x: ((r.f0 || meanF) - meanF) / sdF * 1.0 + ((r.rms - meanR) / sdR) * 0.15 }));
  const lab = kmeans2(pts);
  const groups = [0, 1].map(k => rows.filter((_, i) => lab[i] === k));
  const gmean = [0, 1].map(k => groups[k].length ? groups[k].reduce((a, r) => a + (r.f0 || 0), 0) / groups[k].length : null);
  const high = (gmean[0] ?? 0) >= (gmean[1] ?? 0) ? 0 : 1; // 높은 음높이 = A
  const textAt = (a, b) => {
    if (!tr) return null;
    const w = (tr.words || []).filter(x => x.e >= a - 0.05 && x.s <= b + 0.05).map(x => x.w).join(' ');
    return w || null;
  };
  const out = rows.map((r, i) => {
    const k = lab[i];
    const conf = Math.min(1, Math.abs((r.f0 || meanF) - (gmean[k] || meanF)) / (sdF * 2 + 1e-9) + 0.35);
    return { index: i + 1, start: +r.start.toFixed(2), end: +r.end.toFixed(2), at: T.fmtSec(r.start), dur: +(r.end - r.start).toFixed(2), speaker: k === high ? 'A' : 'B', confidence: Math.round(conf * 100) / 100, f0HzEstimate: r.f0 ? Math.round(r.f0) : null, rmsDb: r.rms, text: textAt(r.start, r.end) };
  });
  const counts = { A: out.filter(x => x.speaker === 'A').length, B: out.filter(x => x.speaker === 'B').length };
  return {
    media: id, heuristic: true, speakers: 2, counts,
    params: { minPause, bandHz: [90, 500], method: 'pause-split + band ZCR/RMS k-means' },
    segments: out,
    limit: 'ML 화자분리가 아닙니다: 2명 가정·음높이/음량 휴리스틱이라 목소리가 비슷하거나 3명 이상이면 틀립니다. 자막/편집 판단의 참고용으로만 쓰세요.'
  };
}

module.exports = { speakers, voiceSegments, kmeans2 };
