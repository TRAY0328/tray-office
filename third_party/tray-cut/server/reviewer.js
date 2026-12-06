'use strict';
const fs = require('fs');
const path = require('path');
const A = require('./analyze');
const PL = require('./pipeline');
const R = require('../engine/review');
const { buildCues, parseSrt } = require('../engine/captions');
const { presets } = require('../engine/schema');
const { CutError } = require('../engine/errors');

/** 렌더 결과를 다시 분석(Q13-④)하고 규칙으로 검수한다. which: 'proxy'|'final'|'latest' | file 경로 */
async function review(ws, name, { which = 'latest', signal, progress = () => {} } = {}) {
  const sd = ws.sub(name);
  const metas = ['proxy', 'final'].map(m => PL.readJson(path.join(sd, `last-${m}.json`))).filter(Boolean);
  let meta;
  if (which === 'latest') meta = metas.sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
  else meta = metas.find(m => m.mode === which);
  if (!meta || !fs.existsSync(meta.file)) throw new CutError(`검수할 렌더 결과가 없습니다. 먼저 \`cut preview ${name}\` 또는 \`cut render ${name}\` 을 실행하세요.`, { code: 'NO_RENDER' });
  const { model, ctx, resolved } = await PL.resolveProject(ws, name, { save: false, signal });
  const out = meta.output; const preset = presets[out.preset] || {};
  progress({ percent: 5, message: '결과 분석' });
  const file = meta.file;
  const probe = await A.probe(file);
  progress({ percent: 15, message: '무음·음량' });
  const hasA = probe.hasAudio;
  const [silRes, loudness, mv, series] = hasA ? [await A.detectSilence(file, { signal }), await A.measureLoudness(file, { signal }), await A.maxVolume(file, { signal }), await A.loudnessSeries(file, { signal })] : [{ silences: [] }, null, { max: null }, []];
  progress({ percent: 60, message: '검은/정지 화면' });
  const bf = await A.detectBlackFreeze(file, { signal });
  const silences = silRes.silences.slice(); if (silRes.openEnded) silences.push({ start: silRes.openEnded.start, end: probe.duration, duration: probe.duration - silRes.openEnded.start });
  // 자막 cue (타임라인 시간)
  let cues = [];
  if (model.captions) {
    try {
      if (model.captions.srt) cues = parseSrt(fs.readFileSync(ws.safePath(model.captions.srt), 'utf8'));
      else if (ctx.transcripts[model.captions.from]) cues = buildCues(ctx.transcripts[model.captions.from], resolved.segments, model.captions.from, model.fps, { maxChars: Number(model.captions['max-chars'] || 18), maxLines: Number(model.captions['max-lines'] || 2) });
    } catch (_) { /* 자막 검수는 보조 */ }
  }
  const primary = Object.keys(ctx.transcripts).find(k => ctx.transcripts[k]);
  const ln = model.fx.loudnorm; const target = ln ? parseFloat(String(ln.target ?? '-14')) : -14;
  const expectedDur = meta.range ? (Math.min(resolved.durationF, meta.range[1]) - Math.max(0, meta.range[0])) / model.fps : resolved.durationF / model.fps;
  const width = meta.mode === 'proxy' ? undefined : (preset.width || model.width), height = meta.mode === 'proxy' ? undefined : (preset.height || model.height);
  progress({ percent: 80, message: '규칙 점검' });
  const issues = R.runAll({
    probe, loudness, maxVolume: mv.max, silences, black: bf.black, freeze: bf.freeze, series, cues, titles: [],
    segments: resolved.segments, transcript: primary ? ctx.transcripts[primary] : null, fillers: ctx.fillers, editFps: model.fps,
    expected: { durationSec: expectedDur, fps: preset.fps || (meta.mode === 'proxy' ? undefined : model.fps), width, height, targetLufs: hasA ? target : null, maxSeconds: preset.maxSeconds, targetDurationSec: model.targetDurationF ? model.targetDurationF / model.fps : undefined, captionMaxChars: model.captions && Number(model.captions['max-chars'] || 18) }
  });
  const result = {
    at: new Date().toISOString(), project: name, file: path.relative(ws.root, file), mode: meta.mode,
    stats: { duration: probe.duration, width: probe.width, height: probe.height, fps: probe.fps, loudness, maxVolume: mv.max, silences: silences.length, black: bf.black.length, freeze: bf.freeze.length, cues: cues.length },
    issues, errors: issues.filter(i => i.severity === 'error').length, warnings: issues.filter(i => i.severity === 'warning').length,
    openNotes: model.notes.filter(n => n.status === 'open').map(n => ({ id: n.id, at: n.at, text: n.text })),
    summary: R.summarizeKo(issues), limits: '규칙 기반 검수입니다. 연출·재미·구도 같은 주관 품질은 판단하지 못합니다(컨택트 시트·프레임을 보고 AI/사람이 판단).'
  };
  PL.writeJson(path.join(sd, 'review.json'), result);
  progress({ percent: 100, message: '검수 완료' });
  return result;
}

module.exports = { review };
