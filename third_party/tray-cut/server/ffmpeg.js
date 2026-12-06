'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { CutError } = require('../engine/errors');

const ROOT = path.resolve(__dirname, '..');
const EXE = process.platform === 'win32' ? '.exe' : '';

/** vendor/ → 환경변수 → PATH 순으로 실행 파일을 찾는다. 없으면 null */
function findBinary(name) {
  const env = process.env[`TRAY_CUT_${name.toUpperCase().replace(/-/g, '_')}`];
  if (env && fs.existsSync(env)) return env;
  // TRAY_CUT_FFMPEG 만 지정하면 같은 폴더의 ffprobe 를 함께 쓴다(다른 빷드가 섞이지 않게)
  if (name === 'ffprobe' && process.env.TRAY_CUT_FFMPEG) {
    const sib = path.join(path.dirname(process.env.TRAY_CUT_FFMPEG), 'ffprobe' + EXE);
    if (fs.existsSync(sib)) return sib;
  }
  if (name === 'ffmpeg' && process.env.TRAY_CUT_FFPROBE) {
    const sib = path.join(path.dirname(process.env.TRAY_CUT_FFPROBE), 'ffmpeg' + EXE);
    if (fs.existsSync(sib)) return sib;
  }
  const cands = [path.join(ROOT, 'vendor', name + EXE), path.join(ROOT, 'vendor', process.platform, name + EXE),
    path.join(process.resourcesPath || '', 'vendor', name + EXE)];
  for (const c of cands) if (c && fs.existsSync(c)) return c;
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const d of (process.env.PATH || '').split(sep)) {
    if (!d) continue;
    const p = path.join(d, name + EXE);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
function requireBinary(name) {
  const b = findBinary(name);
  if (!b) throw new CutError(`${name} 를 찾을 수 없습니다.`, { code: 'NO_BINARY', hint: `vendor/ 폴더에 ${name}${EXE} 를 넣거나 PATH 에 설치하세요. (\`cut doctor\` 로 점검)` });
  return b;
}

/** 일반 실행. 셸을 쓰지 않고 인자 배열로만 호출한다(명령 주입 차단). */
function run(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: opts.env || process.env });
    let out = '', err = '';
    const cap = opts.maxBuffer || 32 * 1024 * 1024;
    child.stdout.on('data', d => { if (out.length < cap) out += d; if (opts.onStdout) opts.onStdout(String(d)); });
    child.stderr.on('data', d => { if (err.length < cap) err += d; if (opts.onStderr) opts.onStderr(String(d)); });
    let killed = false;
    const onAbort = () => { killed = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 2000).unref(); };
    if (opts.signal) { if (opts.signal.aborted) onAbort(); else opts.signal.addEventListener('abort', onAbort, { once: true }); }
    child.on('error', e => reject(new CutError(`${path.basename(bin)} 실행 실패: ${e.message}`, { code: 'SPAWN' })));
    child.on('close', (code, sig) => resolve({ code, signal: sig, stdout: out, stderr: err, cancelled: killed }));
  });
}

/** ffmpeg 실행 + 진행률. totalSec 기준 퍼센트. */
async function runFfmpeg(args, { cwd, totalSec, onProgress, signal, logFile } = {}) {
  const bin = requireBinary('ffmpeg');
  const full = ['-progress', 'pipe:1', '-nostats', ...args];
  let buf = '', lastPct = -1; const t0 = Date.now();
  const res = await run(bin, full, {
    cwd, signal,
    onStdout: s => {
      buf += s; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && totalSec && onProgress) {
          const cur = Number(m[1]) / 1e6; const pct = Math.min(99, Math.floor((cur / totalSec) * 100));
          if (pct !== lastPct) { lastPct = pct; const el = (Date.now() - t0) / 1000; onProgress({ percent: pct, etaSec: pct > 2 ? Math.round(el * (100 - pct) / pct) : null, elapsedSec: Math.round(el) }); }
        }
      }
    }
  });
  if (logFile) { try { fs.writeFileSync(logFile, `ffmpeg ${full.join(' ')}\n\n${res.stderr}`); } catch (_) { /* */ } }
  return res;
}

/** ffmpeg stderr → 한국어 요약 */
function summarizeFfmpegError(stderr) {
  const s = String(stderr);
  const rules = [
    [/No space left on device/i, '디스크 공간이 부족합니다. 불필요한 파일을 지우고 다시 시도하세요.'],
    [/No such file or directory/i, '입력 파일을 찾을 수 없습니다. media src 경로를 확인하세요.'],
    [/Invalid data found when processing input/i, '입력 파일이 손상되었거나 지원하지 않는 형식입니다.'],
    [/Permission denied/i, '파일 접근 권한이 없습니다.'],
    [/Unknown encoder 'libx264'/i, 'libx264 인코더가 없는 ffmpeg 입니다. GPL 빌드의 ffmpeg 가 필요합니다. (`cut doctor`)'],
    [/No such filter: '?(\w+)'?/i, '이 ffmpeg 빌드에 필요한 필터가 없습니다 (`cut doctor` 로 점검).'],
    [/Error initializing filter/i, '필터 그래프 구성에 실패했습니다 (`cut plan` 으로 그래프를 확인하세요).'],
    [/Invalid argument/i, '잘못된 인자 값이 있습니다 (시간 범위·필터 값을 확인하세요).'],
    [/Output file is empty|nothing was encoded/i, '출력이 비어 있습니다. 구간이 영상 길이 밖일 수 있습니다.'],
    [/Conversion failed/i, '변환에 실패했습니다.']
  ];
  const hit = rules.filter(([re]) => re.test(s)).map(([, m]) => m);
  const tail = s.trim().split('\n').slice(-4).join(' | ').slice(0, 400);
  return { summary: hit[0] || 'ffmpeg 실행 중 오류가 발생했습니다.', tail };
}

async function version(name) {
  const b = findBinary(name); if (!b) return null;
  const r = await run(b, ['-version']);
  const m = /version\s+(\S+)/.exec(r.stdout); return { path: b, version: m ? m[1] : 'unknown', banner: r.stdout.split('\n')[0] };
}

/**
 * 필터그래프를 ffmpeg 인자로 바꾼다. 빌드가 -filter_complex_script 를 지원하면 파일(sidecar)로,
 * 아니면 인라인 문자열로 넘긴다. (ffmpeg 9 일부 번들: filter_complex_script 옵션 없음)
 * 반환: { args, sidecar }
 */
function filterGraphArgs(caps, graphText, fileName = 'graph.txt') {
  if (caps && caps.filterScript === false) {
    if (graphText.length > 1500000) throw new CutError('필터 그래프가 너무 커서 이 ffmpeg 의 인라인 방식으로는 실행할 수 없습니다. ffmpeg 를 -filter_complex_script 지원 빷드로 바꾸거나 프로젝트를 나누세요.', { code: 'GRAPH_TOO_LARGE' });
    return { args: ['-filter_complex', graphText], sidecar: null };
  }
  return { args: ['-filter_complex_script', fileName], sidecar: { name: fileName, content: graphText } };
}

module.exports = { findBinary, requireBinary, run, runFfmpeg, summarizeFfmpegError, version, filterGraphArgs, ROOT };
