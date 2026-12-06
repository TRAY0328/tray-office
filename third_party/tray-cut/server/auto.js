'use strict';
const path = require('path');
const PL = require('./pipeline');
const { review } = require('./reviewer');
const N = require('./nodeops');
const { CutError } = require('../engine/errors');
const { validate } = require('../engine/schema');

/**
 * cut auto: 검증 → 해석 → 프록시 렌더 → 검수 → (결정적으로 고칠 수 있는 것만) 수정 → 반복.
 * 외부 AI 를 호출하지 않는다. 판단이 필요한 문제(연출, 모호한 say 등)는 "남은 문제"로 보고하고 AI/사람이 고친다.
 * 오류(severity=error)가 하나라도 남으면 status 는 절대 'ok' 가 아니다.
 */
async function auto(ws, name, { maxRounds = 3, signal, progress = () => {}, log = () => {}, range } = {}) {
  const rounds = []; const applied = [];
  for (let round = 1; round <= maxRounds; round++) {
    const r = { round, fixes: [] };
    const base = (round - 1) / maxRounds * 100, span = 100 / maxRounds;
    const sub = lo => p => progress({ percent: Math.floor(base + span * (lo + (p.percent || 0) / 100 * 0.45)), message: `${round}회차: ${p.message || ''}` });
    const src = ws.read(name);
    const v = validate(src, { fileCheck: p => ws.fileCheck(p) });
    if (v.errors.length) { r.stage = 'validate'; r.errors = v.errors; rounds.push(r); return finish('failed', rounds, `문법 오류 ${v.errors.length}개: 먼저 고치세요.\n` + v.errors.slice(0, 5).map(e => ` - 줄 ${e.line}: ${e.message}`).join('\n')); }
    try { await PL.resolveProject(ws, name, { save: true, signal }); } catch (e) {
      if (e instanceof CutError) { r.stage = 'resolve'; r.error = e.toJSON(); rounds.push(r); return finish('failed', rounds, `해석 실패: ${e.message}`, e); }
      throw e;
    }
    log(`[${round}/${maxRounds}] 프록시 렌더`);
    try { await PL.render(ws, name, { mode: 'proxy', range, signal, progress: sub(0) }); } catch (e) {
      if (e instanceof CutError) { r.stage = 'render'; r.error = e.toJSON(); rounds.push(r); return finish('failed', rounds, `렌더 실패: ${e.message}`, e); }
      throw e;
    }
    log(`[${round}/${maxRounds}] 검수`);
    const rev = await review(ws, name, { which: 'proxy', signal, progress: p => progress({ percent: Math.floor(base + span * (0.5 + (p.percent || 0) / 200)), message: `${round}회차: ${p.message || ''}` }) });
    r.review = { errors: rev.errors, warnings: rev.warnings, issues: rev.issues };
    // 결정적 자동 수정: 음량 문제 + loudnorm 없음 → loudnorm 추가
    const cur = ws.read(name); let next = cur;
    const loudIssue = rev.issues.find(i => i.type === 'loudness');
    if (loudIssue && !/<loudnorm[\s/>]/.test(cur)) { next = N.fxSet(next, 'loudnorm', { target: '-14 LUFS', peak: '-1.5' }); r.fixes.push('음량 정규화(loudnorm -14 LUFS) 추가'); }
    rounds.push(r);
    if (next !== cur) { ws.write(name, next, { reason: 'auto-fix' }); applied.push(...r.fixes); log('  자동 수정: ' + r.fixes.join(', ')); continue; }
    return finish(rev.errors ? 'needs-attention' : 'ok', rounds, rev.summary, null, rev);
  }
  const last = rounds[rounds.length - 1];
  return finish(last.review && last.review.errors ? 'needs-attention' : 'ok', rounds, `최대 ${maxRounds}회까지 반복했습니다.`, null, last.review);

  function finish(status, rounds_, message, err, rev) {
    const openNotes = PL.readJson(path.join(ws.sub(name), 'review.json'));
    const result = { status, message, rounds: rounds_, appliedFixes: applied, remaining: (rev ? rev.issues : (err ? [] : [])).filter(i => i.severity === 'error' || i.severity === 'warning'), openNotes: (openNotes && openNotes.openNotes) || [], done: status === 'ok' };
    PL.writeJson(path.join(ws.sub(name), 'auto-report.json'), result);
    return result;
  }
}
module.exports = { auto };
