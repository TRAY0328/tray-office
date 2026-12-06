'use strict';
const { CutError } = require('./errors');

/**
 * 시간 표기: "12.5"(초) | "01:12.5" | "1:02:03.250" | "f120"(프레임)
 * 내부 표현은 정수 프레임(fps 기준으로 반올림). 누적 오차를 막기 위해 계산은 프레임으로 한다.
 */
const RE_SEC = /^\d+(?:\.\d+)?$/;
const RE_MS = /^(\d+):([0-5]?\d)(\.\d+)?$/;
const RE_HMS = /^(\d+):([0-5]?\d):([0-5]?\d)(\.\d+)?$/;
const RE_FRAME = /^f(\d+)$/i;

function parseSeconds(str, fps) {
  const s = String(str).trim();
  let m;
  if ((m = RE_FRAME.exec(s))) {
    if (!fps) throw new CutError(`프레임 표기 "${s}" 는 fps가 필요합니다.`, { code: 'TIME_NEEDS_FPS' });
    return Number(m[1]) / fps;
  }
  if (RE_SEC.test(s)) return Number(s);
  if ((m = RE_MS.exec(s))) return Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) : 0);
  if ((m = RE_HMS.exec(s))) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number(m[4]) : 0);
  throw new CutError(`시간 표기를 해석할 수 없습니다: "${s}"`, {
    code: 'TIME_FORMAT',
    hint: '허용 형식: 12.5 | 01:12.5 | 1:02:03.250 | f120'
  });
}

function secToFrames(sec, fps) { return Math.round(sec * fps); }
function framesToSec(fr, fps) { return fr / fps; }
function parseFrames(str, fps) { return secToFrames(parseSeconds(str, fps), fps); }

/** 초 → "m:ss.mmm" / "h:mm:ss.mmm" (시간이 1시간 이상일 때) */
function fmtSec(sec, digits = 2) {
  const neg = sec < 0; sec = Math.abs(sec);
  const total = Math.round(sec * 10 ** digits) / 10 ** digits;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total - h * 3600 - m * 60;
  const sStr = s.toFixed(digits).padStart(digits ? 3 + digits : 2, '0');
  const out = h ? `${h}:${String(m).padStart(2, '0')}:${sStr}` : `${m}:${sStr}`;
  return (neg ? '-' : '') + out;
}
function fmtFrames(fr, fps, digits = 2) { return fmtSec(fr / fps, digits); }

/** 범위 "a-b" (예: 1:00-1:30) 파싱. 구분자는 공백 없는 '-' 또는 '~'. 시간 표기 안에 '-' 가 없으므로 안전. */
function parseRange(str, fps) {
  const parts = String(str).split(/[-~]/).map(x => x.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new CutError(`구간 표기가 올바르지 않습니다: "${str}"`, { code: 'RANGE_FORMAT', hint: '예: 1:00-1:30' });
  }
  const a = parseSeconds(parts[0], fps), b = parseSeconds(parts[1], fps);
  if (b <= a) throw new CutError(`구간의 끝이 시작보다 같거나 앞입니다: "${str}"`, { code: 'RANGE_ORDER' });
  return [a, b];
}

module.exports = { parseSeconds, parseFrames, secToFrames, framesToSec, fmtSec, fmtFrames, parseRange };
