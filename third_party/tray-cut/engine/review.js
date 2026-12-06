'use strict';
const T = require('./time');
const { normalizeText } = require('./resolve');

/** 임계값(전부 한곳에). 규칙 기반 검수의 한계: 연출·재미·구도 같은 주관 품질은 판단하지 못한다. */
const TH = {
  loud: { warn: 1.5, error: 4 },          // 목표 대비 통합음량 편차(LU)
  truePeak: { warn: -1.0, error: 0.0 },   // dBTP: 초과 시 경고 / 클리핑 오류
  maxSilence: 3,                          // 초
  black: { min: 0.5 },                    // 초. 처음/끝 0.1초 이내면 경고로 낮춤
  freezeMin: 2,
  avLen: { warn: 0.05, error: 0.1 },      // 오디오/비디오 길이 차(초)
  loudJump: 12,                           // LU, 1초 평균 순간음량 급변
  caption: { minDur: 0.8, maxDur: 7, maxCps: 18, maxLines: 2 }
};

const iss = (type, severity, message, time, hint) => ({ type, severity, time: time ?? null, message, hint });
const ts = s => T.fmtSec(s, 2);

function ruleLoudness(loud, target) {
  if (!loud || loud.integrated == null || !Number.isFinite(loud.integrated) || target == null) return [];
  const dev = Math.abs(loud.integrated - target);
  if (dev > TH.loud.error) return [iss('loudness', 'error', `통합 음량 ${loud.integrated.toFixed(1)} LUFS 가 목표 ${target} LUFS 에서 ${dev.toFixed(1)} LU 벗어났습니다.`, null, '<fx><loudnorm target="-14 LUFS" peak="-1.5"/></fx> 를 추가하세요.')];
  if (dev > TH.loud.warn) return [iss('loudness', 'warning', `통합 음량 ${loud.integrated.toFixed(1)} LUFS 가 목표 ${target} LUFS 와 ${dev.toFixed(1)} LU 차이납니다.`, null, 'loudnorm 효과를 쓰면 맞출 수 있습니다.')];
  return [];
}
function ruleClipping(loud, maxVol) {
  const out = [];
  const tp = loud && loud.truePeak;
  if (tp != null && Number.isFinite(tp)) {
    if (tp > TH.truePeak.error) out.push(iss('clipping', 'error', `트루피크 ${tp.toFixed(1)} dBTP — 0 dBTP 를 넘어 클리핑 가능성이 큽니다.`, null, '볼륨을 낮추거나 loudnorm peak="-1.5" 를 쓰세요.'));
    else if (tp > TH.truePeak.warn) out.push(iss('clipping', 'warning', `트루피크 ${tp.toFixed(1)} dBTP — 권장(-1 dBTP) 이상입니다.`, null, 'loudnorm peak="-1.5" 를 권장합니다.'));
  } else if (maxVol != null && maxVol >= -0.1) out.push(iss('clipping', 'warning', `최대 볼륨 ${maxVol} dB — 클리핑 의심.`, null));
  return out;
}
function ruleSilence(silences, maxSilence = TH.maxSilence) {
  return (silences || []).filter(s => (s.duration ?? (s.end - s.start)) > maxSilence)
    .map(s => iss('silence', 'warning', `${(s.duration ?? s.end - s.start).toFixed(1)}초 무음 구간 (${ts(s.start)}~)`, s.start, 'auto="silence:0.6" 로 줄이거나 해당 구간을 자르세요.'));
}
function ruleBlack(black, dur) {
  return (black || []).filter(b => b.duration >= TH.black.min).map(b => {
    const edge = b.start < 0.1 || (dur != null && b.end >= dur - 0.1);
    return iss('black', edge ? 'warning' : 'error', `검은 화면 ${b.duration.toFixed(1)}초 (${ts(b.start)}~)${edge ? ' — 처음/끝' : ''}`, b.start, '의도한 암전이 아니면 클립 범위를 확인하세요.');
  });
}
function ruleFreeze(freeze) {
  return (freeze || []).filter(f => (f.duration ?? Infinity) >= TH.freezeMin).map(f => iss('freeze', 'warning', `정지 화면 ${f.duration ? f.duration.toFixed(1) + '초' : '끝까지'} (${ts(f.start)}~)`, f.start, '슬라이드처럼 의도한 정지가 아니면 확인하세요.'));
}
function ruleAVLength(probe) {
  if (!probe || probe.vduration == null || probe.aduration == null) return [];
  const d = Math.round(Math.abs(probe.vduration - probe.aduration) * 1000) / 1000; // 부동소수점 오차로 경계가 흔들리지 않게 ms 로 반올림
  if (d > TH.avLen.error) return [iss('av-length', 'error', `비디오(${probe.vduration.toFixed(2)}s)와 오디오(${probe.aduration.toFixed(2)}s) 길이가 ${d.toFixed(2)}초 다릅니다. 싱크 문제 의심.`, null)];
  if (d > TH.avLen.warn) return [iss('av-length', 'warning', `비디오/오디오 길이 차 ${d.toFixed(2)}초.`, null)];
  return [];
}
function ruleSpec(probe, exp) {
  const out = [];
  if (!probe || !exp) return out;
  if (exp.width && (probe.width !== exp.width || probe.height !== exp.height)) out.push(iss('spec', 'error', `해상도 ${probe.width}x${probe.height} 가 프리셋 ${exp.width}x${exp.height} 와 다릅니다.`, null));
  if (exp.fps && Math.abs(probe.fps - exp.fps) > 0.01) out.push(iss('spec', 'error', `fps ${probe.fps} 가 프리셋 ${exp.fps} 와 다릅니다.`, null));
  return out;
}
function ruleDuration(actual, expected, fps, target) {
  const out = [];
  if (expected != null && Math.abs(actual - expected) > 1.5 / fps) out.push(iss('duration', 'error', `길이 ${actual.toFixed(2)}초 — 계획(${expected.toFixed(2)}초)과 ${(actual - expected).toFixed(2)}초 차이(허용 ±1프레임).`, null));
  if (target != null && Math.abs(actual - target) / target > 0.1) out.push(iss('duration', 'warning', `목표 길이 ${target.toFixed(0)}초 대비 ${((actual - target) / target * 100).toFixed(0)}% 차이 (${actual.toFixed(1)}초).`, null));
  return out;
}
function ruleShorts(actual, maxSeconds) {
  return maxSeconds && actual > maxSeconds ? [iss('shorts-length', 'warning', `${actual.toFixed(1)}초 — 숏폼 제한(${maxSeconds}초)을 넘습니다.`, maxSeconds, '구간을 줄이거나 output range 를 지정하세요.')] : [];
}
/** 1초 평균 순간 음량의 급변 */
function ruleLoudJumps(series) {
  const buckets = new Map();
  for (const r of series || []) { const k = Math.floor(r.t); const b = buckets.get(k) || { s: 0, n: 0 }; b.s += r.m; b.n++; buckets.set(k, b); }
  const keys = [...buckets.keys()].sort((a, b) => a - b); const out = [];
  for (let i = 1; i < keys.length; i++) {
    const a = buckets.get(keys[i - 1]), b = buckets.get(keys[i]);
    const ma = a.s / a.n, mb = b.s / b.n;
    if (ma < -60 || mb < -60) continue; // 무음 경계는 제외
    if (Math.abs(mb - ma) > TH.loudJump) out.push(iss('loud-jump', 'warning', `${ts(keys[i])} 근처 음량이 ${Math.abs(mb - ma).toFixed(0)} LU 급변 (${ma.toFixed(0)} → ${mb.toFixed(0)} LUFS)`, keys[i], '클립 volume 으로 맞추거나 loudnorm 을 쓰세요.'));
  }
  return out;
}
function ruleCaptions(cues, o = {}) {
  const th = { ...TH.caption, ...o }; const out = [];
  for (const c of cues || []) {
    const dur = c.end - c.start; const chars = c.lines.join('').replace(/\s/g, '').length;
    if (dur < th.minDur && chars > 4) out.push(iss('caption', 'warning', `자막이 ${dur.toFixed(2)}초만 표시됩니다(최소 ${th.minDur}초): "${c.lines.join(' ')}"`, c.start));
    if (dur > th.maxDur) out.push(iss('caption', 'warning', `자막이 ${dur.toFixed(1)}초나 표시됩니다: "${c.lines.join(' ').slice(0, 20)}"`, c.start));
    if (dur > 0 && chars / dur > th.maxCps) out.push(iss('caption', 'warning', `자막 읽기 속도 ${(chars / dur).toFixed(0)}자/초 (권장 ≤ ${th.maxCps})`, c.start, '자막을 나누거나 max-chars 를 줄이세요.'));
    if (c.lines.length > th.maxLines) out.push(iss('caption', 'warning', `자막이 ${c.lines.length}줄입니다(최대 ${th.maxLines}줄).`, c.start));
    if (o.maxChars && c.lines.some(l => l.length > o.maxChars * 1.5)) out.push(iss('caption', 'warning', `자막 한 줄이 너무 깁니다: "${c.lines.find(l => l.length > o.maxChars * 1.5)}"`, c.start));
  }
  return out;
}
/** 자막/제목이 화면 가장자리 안전영역을 침범하는지: ASS 기본 배치 기준 근사(마진 5%) */
function ruleSafeArea(titles, W, H) {
  return (titles || []).filter(t => t.size && Number(t.size) > H * 0.2).map(t => iss('safe-area', 'warning', `제목 글자 크기 ${t.size}px 가 너무 커서 안전영역을 침범할 수 있습니다.`, t.start));
}
/** 남은 군더더기(필러) */
function ruleFillers(segments, transcript, fillers, fps) {
  if (!transcript || !fillers || !fillers.length) return [];
  const set = new Set(fillers.map(normalizeText)); const out = [];
  for (const w of transcript.words || []) {
    if (!set.has(normalizeText(w.w))) continue;
    for (const s of segments) {
      if (s.kind !== 'clip') continue;
      if (w.s >= s.inF / fps - 1e-6 && w.e <= s.outF / fps + 1e-6) { out.push(iss('filler', 'warning', `군더더기 "${w.w}" 가 남아 있습니다 (${ts(s.startF / fps + (w.s - s.inF / fps) / s.speed)})`, s.startF / fps + (w.s - s.inF / fps) / s.speed, 'auto="filler:ko" 를 쓰거나 해당 구간을 자르세요.')); break; }
    }
  }
  return out;
}
/** 단어 중간에서 시작/끝나는 컷 */
function ruleMidWordCuts(segments, transcript, fps) {
  if (!transcript) return [];
  const out = [];
  const words = transcript.words || [];
  for (const s of segments) {
    if (s.kind !== 'clip') continue;
    for (const [edge, t, label] of [['start', s.inF / fps, '시작'], ['end', s.outF / fps, '끝']]) {
      const w = words.find(x => x.s < t - 0.06 && x.e > t + 0.06);
      if (w) out.push(iss('mid-word-cut', 'warning', `클립 ${label}(${ts(s.startF / fps + (edge === 'end' ? s.durF / fps : 0))})이 "${w.w}" 단어 중간입니다.`, s.startF / fps + (edge === 'end' ? s.durF / fps : 0), 'say/to-say 와 pad 를 쓰거나 경계를 단어 사이로 옮기세요.'));
    }
  }
  return out;
}

function runAll(input, o = {}) {
  const exp = input.expected || {};
  let issues = [
    ...ruleSpec(input.probe, exp), ...ruleDuration(input.probe.duration, exp.durationSec, exp.fps || 30, exp.targetDurationSec), ...ruleAVLength(input.probe), ...ruleShorts(input.probe.duration, exp.maxSeconds),
    ...ruleLoudness(input.loudness, exp.targetLufs), ...ruleClipping(input.loudness, input.maxVolume), ...ruleSilence(input.silences, o.maxSilence), ...ruleBlack(input.black, input.probe.duration), ...ruleFreeze(input.freeze), ...ruleLoudJumps(input.series),
    ...ruleCaptions(input.cues, { maxChars: exp.captionMaxChars }), ...ruleSafeArea(input.titles, exp.width, exp.height),
    ...ruleFillers(input.segments, input.transcript, input.fillers, input.editFps), ...ruleMidWordCuts(input.segments, input.transcript, input.editFps)
  ];
  const rank = { error: 0, warning: 1, info: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.time ?? 1e9) - (b.time ?? 1e9));
  return issues;
}

function summarizeKo(issues) {
  const e = issues.filter(i => i.severity === 'error').length, w = issues.filter(i => i.severity === 'warning').length;
  if (!issues.length) return '검수 통과: 규칙상 문제가 없습니다. (연출·구도 같은 주관 품질은 사람/AI가 프레임을 보고 판단하세요.)';
  return `검수 결과: 오류 ${e}개, 경고 ${w}개\n` + issues.map(i => ` [${i.severity === 'error' ? '오류' : '경고'}] ${i.time != null ? ts(i.time) + ' ' : ''}${i.message}${i.hint ? '  → ' + i.hint : ''}`).join('\n');
}

module.exports = { TH, runAll, summarizeKo, ruleLoudness, ruleClipping, ruleSilence, ruleBlack, ruleFreeze, ruleAVLength, ruleSpec, ruleDuration, ruleShorts, ruleLoudJumps, ruleCaptions, ruleFillers, ruleMidWordCuts, ruleSafeArea };
