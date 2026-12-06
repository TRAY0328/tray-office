'use strict';
/**
 * 받아쓰기(ASR) — 로컬 whisper.cpp(whisper-cli) 전용. 외부 API 를 쓰지 않는다.
 *
 * 파이프라인: 입력 미디어 → ffmpeg 16kHz mono WAV → 구간 분할(무음 경계 정렬)
 *            → whisper-cli (-ot/-d, -ojf -osrt -ovtt) → JSON/SRT/VTT 파싱 → 자막 큐
 *
 * 실제 검증 환경: whisper.cpp b5907 (v1.9.6) 리눅스 x64 프리빌드 + ggml-base/ggml-small.
 * 자세한 설치·한계는 docs/transcribe.md.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { run, runFfmpeg, findBinary, ROOT } = require('./ffmpeg');
const { CutError } = require('../engine/errors');
const { normalizeWhisper } = require('../engine/transcript');
const { toSrt, toVtt, parseSrt, parseVtt, reflowCues } = require('../engine/captions');
const A = require('./analyze');

const MODELS = ['tiny', 'base', 'small', 'medium', 'large-v3-turbo'];
const DEFAULT_MODEL = 'base';
const DEFAULT_LANG = 'ko';
const DEFAULT_CHUNK_SEC = 60;
const EXE = process.platform === 'win32' ? '.exe' : '';
const MODEL_URL = n => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${n}.bin`;
/** 알려진 공식 파일의 SHA-256 (받은 파일 검증용). 모르는 모델은 null. */
const MODEL_SHA256 = {
  'ggml-base.bin': '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'
};

function modelDirs() {
  return [process.env.TRAY_CUT_MODEL_DIR, path.join(ROOT, 'models'), path.join(ROOT, 'vendor', 'models'), path.join(os.homedir(), '.tray-cut', 'models')].filter(Boolean);
}
function findModel(name) {
  for (const d of modelDirs()) { const p = path.join(d, `ggml-${name}.bin`); if (fs.existsSync(p)) return p; }
  return null;
}

/** whisper-cli 찾기: 전용 환경변수 → ROOT/bin → vendor(직접·하위 폴더) → PATH */
function findWhisper() {
  const env = process.env.TRAY_CUT_WHISPER_CLI;
  if (env && fs.existsSync(env)) return env;
  const direct = [path.join(ROOT, 'bin', 'whisper-cli' + EXE), path.join(ROOT, 'vendor', 'whisper-cli' + EXE)];
  for (const p of direct) if (fs.existsSync(p)) return p;
  const b = findBinary('whisper-cli'); if (b) return b;
  const vdir = path.join(ROOT, 'vendor');
  try {
    for (const d of fs.readdirSync(vdir)) {
      for (const p of [path.join(vdir, d, 'whisper-cli' + EXE), path.join(vdir, d, 'whisper-cli')]) if (fs.existsSync(p)) return p;
    }
  } catch (_) { /* vendor 없음 */ }
  return null;
}

/** 배포 바이너리는 옆 폴더의 공유 라이브러리(.so/.dylib)를 쓴다 → 실행 시 라이브러리 경로를 넣어 준다. */
function binEnv(bin) {
  const env = { ...process.env };
  if (process.platform !== 'win32') {
    const dir = path.dirname(bin);
    env.LD_LIBRARY_PATH = [dir, env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    env.DYLD_LIBRARY_PATH = [dir, env.DYLD_LIBRARY_PATH].filter(Boolean).join(':');
  }
  return env;
}

async function whisperVersion(bin) {
  if (!bin) return null;
  try {
    const r = await run(bin, ['--version'], { env: binEnv(bin) });
    const m = /version:?\s*(\S+)/i.exec(r.stdout + '\n' + r.stderr) || /(\d+\.\d+\.\d+)/.exec(r.stdout);
    return m ? m[1] : (r.stdout || r.stderr).trim().split('\n')[0] || null;
  } catch (_) { return null; }
}

function asrStatus(model = DEFAULT_MODEL) {
  const bin = findWhisper(), m = findModel(model);
  return {
    binary: bin, model: m, ready: !!(bin && m), modelsDir: findModel(model) ? path.dirname(m) : modelDirs()[0],
    missing: [!bin && 'whisper-cli', !m && `모델 ggml-${model}.bin`].filter(Boolean)
  };
}

/** 오디오를 16kHz mono wav 로 추출 */
async function extractWav(media, outWav, { signal, totalSec, onProgress } = {}) {
  const r = await runFfmpeg(['-nostdin', '-y', '-i', media, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outWav], {
    signal, totalSec, onProgress: onProgress ? p => onProgress({ percent: Math.max(0, Math.min(100, p.percent)), message: '오디오 추출(16kHz mono)' }) : undefined
  });
  if (r.cancelled) throw new CutError('받아쓰기가 취소되었습니다.', { code: 'CANCELLED' });
  if (r.code !== 0) throw new CutError('오디오 추출에 실패했습니다: ' + r.stderr.trim().split('\n').slice(-1)[0], { code: 'WAV' });
  return outWav;
}

/**
 * 구간 경계 계산. 짧으면 한 구간. 길면 chunkSec 마다 후보를 잡고,
 * 그 앞뒤 windowSec 안의 무음(문장 사이) 가운데로 옮겨 말이 잘리지 않게 한다.
 */
function planChunks(duration, silences, { chunkSec = DEFAULT_CHUNK_SEC, windowSec = 8, minGapSec = 5 } = {}) {
  if (!(duration > 0)) return [{ start: 0, end: 0 }];
  if (duration <= chunkSec * 1.15) return [{ start: 0, end: duration }];
  const cuts = [];
  for (let target = chunkSec; target < duration - minGapSec; target += chunkSec) {
    let best = null, bestDist = Infinity;
    for (const s of silences || []) {
      if (s.end == null || s.duration == null || s.duration < 0.15) continue;
      const mid = (s.start + s.end) / 2;
      const d = Math.abs(mid - target);
      if (d <= windowSec && d < bestDist) { best = mid; bestDist = d; }
    }
    const at = best !== null ? best : target;
    if (!cuts.length || at - cuts[cuts.length - 1] >= minGapSec) cuts.push(at);
  }
  const bounds = [0, ...cuts, duration];
  const out = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i], end = Math.min(duration, bounds[i + 1]);
    if (end - start < 0.2) continue;
    out.push({ start, end });
  }
  return out.length ? out : [{ start: 0, end: duration }];
}

/** whisper-cli stderr/stdout 의 `progress = N%` 를 퍼센트로 */
function parseWhisperProgress(line) {
  const m = /progress\s*=\s*(\d+)\s*%/.exec(line);
  return m ? Number(m[1]) : null;
}

function mergeVtt(texts) {
  const body = texts.map(t => String(t || '').replace(/^\uFEFF?WEBVTT[^\n]*\n/, '').trim()).filter(Boolean).join('\n\n');
  return 'WEBVTT\n\n' + body + '\n';
}

/** 큐 텍스트 정리: 줄바꿈/중복 공백 제거, 머리 공백 제거 */
function cleanCueText(s) {
  return String(s || '').replace(/\r/g, '').split('\n').map(x => x.trim()).filter(Boolean).join(' ')
    .replace(/\s+/g, ' ').trim();
}
const NOISE_CUE = /^[\s♪♫()[\]{}<>·….,!?~\-–—'"“”‘’]*$/;
/** 소리 없는 구간에서 whisper 가 만들어 내는 표식("[두 번째]", "(음악)" 등) */
const BRACKET_ONLY = /^[\[(（].*[\])）]$/;

/** 구간 안에서 (무음으로 잡히지 않은) 말소리가 차지하는 초 */
function speechSeconds(a, b, silences) {
  let silent = 0;
  for (const s of silences || []) {
    if (s.start >= a && (s.end ?? b) <= b) silent += (s.end ?? b) - s.start;
    else if (s.start < b && (s.end ?? b) > a) silent += Math.min(b, s.end ?? b) - Math.max(a, s.start);
  }
  return Math.max(0, (b - a) - silent);
}

/**
 * 실제 받아쓰기.
 * @param {string} mediaPath 원본 미디어(절대경로, 작업폴더 안)
 * @param {string} outDir 분석 산출물 폴더 (.tray-cut/<프로젝트>/analysis/<미디어>)
 * @param {{lang?:string, model?:string, chunkSec?:number, signal?:AbortSignal, onProgress?:Function, keepWav?:boolean, threads?:number}} opts
 * @returns {Promise<{engine,engineVersion,model,language,words,segments,cues,srt,vtt,duration,chunks,timing,media}>}
 */
async function transcribe(mediaPath, outDir, opts = {}) {
  const { lang = DEFAULT_LANG, model = DEFAULT_MODEL, signal, keepWav = false } = opts;
  const chunkSec = Number(opts.chunkSec || process.env.TRAY_CUT_ASR_CHUNK || DEFAULT_CHUNK_SEC);
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const t0 = Date.now();
  const st = asrStatus(model);
  if (!st.ready) {
    throw new CutError(`음성 인식을 실행할 수 없습니다. 없는 것: ${st.missing.join(', ')}`, {
      code: 'ASR_UNAVAILABLE',
      hint: 'whisper.cpp 의 whisper-cli 를 vendor/ 에 넣고 `tray-cut models pull ' + model + '` 로 모델을 받으세요. (오프라인 설치는 docs/transcribe.md 참고). 받아쓰기 없이도 컷·자막 외 기능은 동작합니다.'
    });
  }
  const probe = await A.probe(mediaPath);
  if (!probe.hasAudio) throw new CutError(`"${path.basename(mediaPath)}" 에 오디오 스트림이 없습니다.`, { code: 'NO_AUDIO' });
  fs.mkdirSync(outDir, { recursive: true });

  onProgress({ percent: 0, message: '오디오 추출(16kHz mono)', stage: 'wav' });
  const wav = path.join(outDir, 'audio16k.wav');
  await extractWav(mediaPath, wav, { signal, totalSec: probe.duration, onProgress: p => onProgress({ percent: Math.round(p.percent * 0.08), message: '오디오 추출(16kHz mono)', stage: 'wav' }) });
  if (signal && signal.aborted) { if (!keepWav) fs.rmSync(wav, { force: true }); throw new CutError('받아쓰기가 취소되었습니다.', { code: 'CANCELLED' }); }

  /* 구간 나누기: 무음 경계로 정렬. 무음 분석이 실패해도 고정 구간으로 계속 */
  let silences = [];
  try {
    const s = await A.detectSilence(wav, { noiseDb: -35, minDur: 0.25, signal });
    silences = s.silences.filter(x => x.end != null).concat(s.openEnded ? [{ start: s.openEnded.start, end: probe.duration, duration: probe.duration - s.openEnded.start }] : []);
  } catch (_) { silences = []; }
  const chunks = planChunks(probe.duration, silences, { chunkSec });

  const version = await whisperVersion(st.binary);
  const threads = Math.max(1, Math.min(Number(opts.threads) || os.cpus().length, 8));
  const allItems = []; const srtParts = []; const vttParts = []; const chunkOut = [];
  let language = null;
  const timing = { totalMs: 0, chunks: [] };

  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (signal && signal.aborted) throw new CutError('받아쓰기가 취소되었습니다.', { code: 'CANCELLED' });
    /* 말소리가 없는 구간은 whisper 에 넣지 않는다(환각 방지). 전체가 무음이면 큐 0개. */
    if (speechSeconds(c.start, c.end, silences) < Math.min(0.2, Math.max(0.05, (c.end - c.start) * 0.05))) {
      chunkOut.push({ index: i + 1, start: c.start, end: c.end, ms: 0, words: 0, skipped: '무음' });
      onProgress({ percent: Math.round(8 + ((i + 1) / chunks.length) * 90), message: `받아쓰기 ${i + 1}/${chunks.length} (무음 — 건너뜀)`, stage: 'asr' });
      continue;
    }
    const prefix = path.join(outDir, `whisper-${String(i).padStart(3, '0')}`);
    const startMs = Math.round(c.start * 1000), durMs = Math.round((c.end - c.start) * 1000);
    const args = ['-m', st.model, '-f', wav, '-l', String(lang || 'auto'),
      '-ot', String(startMs), '-d', String(durMs), '-t', String(threads),
      '-ojf', '-osrt', '-ovtt', '-pp', '-of', prefix];
    const label = `받아쓰기 ${i + 1}/${chunks.length} (${fmt(c.start)}~${fmt(c.end)})`;
    onProgress({ percent: Math.round(8 + (i / chunks.length) * 90), message: label, stage: 'asr', chunk: i + 1, chunks: chunks.length, start: c.start, end: c.end });
    const ct0 = Date.now();
    let lastPct = -1;
    const onLine = line => {
      const p = parseWhisperProgress(line);
      if (p !== null && p !== lastPct) {
        lastPct = p;
        const overall = Math.round(8 + ((i + Math.min(0.99, p / 100)) / chunks.length) * 90);
        onProgress({ percent: overall, message: `${label} · ${p}%`, stage: 'asr', chunk: i + 1, chunks: chunks.length, chunkPercent: p });
      }
    };
    const r = await run(st.binary, args, { signal, env: binEnv(st.binary), onStdout: onLine, onStderr: onLine });
    const ms = Date.now() - ct0;
    timing.chunks.push({ index: i + 1, start: c.start, end: c.end, ms });
    if (r.cancelled) throw new CutError('받아쓰기가 취소되었습니다.', { code: 'CANCELLED' });
    if (r.code !== 0) {
      const tail = (r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ');
      throw new CutError(`whisper-cli 실행 실패 (구간 ${i + 1}/${chunks.length}): ${tail}`, { code: 'ASR_FAIL', detail: tail });
    }
    const jf = prefix + '.json';
    if (fs.existsSync(jf)) {
      const json = JSON.parse(fs.readFileSync(jf, 'utf8'));
      if (Array.isArray(json.transcription)) allItems.push(...json.transcription);
      if (!language && json.result && json.result.language) language = json.result.language;
      fs.rmSync(jf, { force: true });
    }
    for (const [ext, bucket] of [['.srt', srtParts], ['.vtt', vttParts]]) {
      const f = prefix + ext;
      if (fs.existsSync(f)) { bucket.push(fs.readFileSync(f, 'utf8')); fs.rmSync(f, { force: true }); }
    }
    chunkOut.push({ index: i + 1, start: c.start, end: c.end, ms, words: 0 });
  }
  timing.totalMs = Date.now() - t0;

  /* 큐: whisper 가 만든 SRT(구간별) 를 파싱해 합치고, 읽기 좋게 줄바꿈/분할 */
  const rawCues = [];
  for (const s of srtParts) for (const c of parseSrt(s)) {
    const text = cleanCueText((c.lines || []).join(' '));
    if (!text || NOISE_CUE.test(text) || BRACKET_ONLY.test(text)) continue;
    /* 거의 전부가 무음인 구간의 큐는 환각으로 보고 버린다 */
    if (speechSeconds(c.start, c.end, silences) < Math.min(0.15, (c.end - c.start) * 0.15)) continue;
    rawCues.push({ start: c.start, end: c.end, text });
  }
  rawCues.sort((a, b) => a.start - b.start);
  for (let i = 0; i < rawCues.length; i++) {
    if (i && rawCues[i].start < rawCues[i - 1].end - 0.05) rawCues[i - 1].end = Math.max(rawCues[i - 1].start + 0.05, rawCues[i].start);
    if (rawCues[i].end <= rawCues[i].start) rawCues[i].end = rawCues[i].start + 0.3;
  }
  const maxChars = Number(opts.maxChars || 18), maxLines = Number(opts.maxLines || 2);
  const cues = reflowCues(rawCues, { maxChars, maxLines });

  const tr = normalizeWhisper({ transcription: allItems, result: { language } }, { language: lang === 'auto' ? (language || null) : lang });
  const words = dedupeBoundaryWords(tr.words, chunks);
  for (const ch of chunkOut) ch.words = words.filter(w => w.s >= ch.start - 0.01 && w.e <= ch.end + 0.01).length;

  const transcript = {
    version: 2, engine: 'whisper.cpp', engineVersion: version, model, language: lang === 'auto' ? (language || 'auto') : (language || lang),
    media: path.basename(mediaPath), duration: probe.duration, chunkSec, chunks: chunkOut,
    words, segments: tr.segments, cues, srt: toSrt(cues), vtt: toVtt(cues),
    whisperVtt: mergeVtt(vttParts), timing, createdAt: new Date().toISOString()
  };
  if (!keepWav) fs.rmSync(wav, { force: true });
  onProgress({ percent: 100, message: `받아쓰기 완료 · 자막 ${cues.length}개`, stage: 'done' });
  return transcript;
}

/** 구간 경계에서 같은 말이 겹쳐 들어온 경우(±0.25초, 같은 단어) 하나만 남긴다 */
function dedupeBoundaryWords(words, chunks) {
  if (chunks.length < 2) return words;
  const cuts = chunks.slice(1).map(c => c.start);
  const out = [];
  for (const w of words) {
    const prev = out[out.length - 1];
    const nearCut = cuts.some(c => Math.abs(w.s - c) < 0.6);
    if (prev && nearCut && prev.w === w.w && Math.abs(w.s - prev.s) < 0.3) continue;
    out.push(w);
  }
  return out;
}

function fmt(sec) {
  const m = Math.floor(sec / 60), s = sec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function transcriptToSrt(tr) {
  if (tr && Array.isArray(tr.cues) && tr.cues.length) return toSrt(tr.cues);
  const cues = (tr.segments || []).map(s => ({ start: s.s, end: s.e, lines: [s.text] }));
  return toSrt(cues);
}

/** 모델 다운로드. 알려진 파일은 SHA-256 을 대조하고, 모르면 계산값을 보여 준다. */
function pullModel(name, { onProgress } = {}) {
  if (!MODELS.includes(name)) throw new CutError(`알 수 없는 모델 "${name}". 사용 가능: ${MODELS.join(', ')}`, { code: 'MODEL' });
  const dir = process.env.TRAY_CUT_MODEL_DIR || path.join(ROOT, 'models');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `ggml-${name}.bin`);
  return new Promise((resolve, reject) => {
    const get = (url, hops = 0) => {
      if (hops > 5) return reject(new CutError('리디렉션이 너무 많습니다.', { code: 'MODEL_DL' }));
      https.get(url, { headers: { 'User-Agent': 'tray-cut' } }, res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) { res.resume(); return get(new URL(res.headers.location, url).toString(), hops + 1); }
        if (res.statusCode !== 200) { res.resume(); return reject(new CutError(`모델 다운로드 실패 (HTTP ${res.statusCode}). 네트워크 제한이면 파일을 직접 받아 ${dir} 에 넣으세요.`, { code: 'MODEL_DL' })); }
        const total = Number(res.headers['content-length']) || 0; let got = 0; const h = crypto.createHash('sha256');
        const tmp = dest + '.part'; const out = fs.createWriteStream(tmp);
        res.on('data', d => { got += d.length; h.update(d); if (onProgress && total) onProgress({ percent: Math.floor(got / total * 100), message: `모델 ${name} ${(got / 1e6).toFixed(0)}/${(total / 1e6).toFixed(0)}MB` }); });
        res.pipe(out);
        out.on('finish', () => {
          const sha256 = h.digest('hex'); const want = MODEL_SHA256[`ggml-${name}.bin`];
          if (want && want !== sha256) { fs.rmSync(tmp, { force: true }); return reject(new CutError(`모델 해시가 공식 값과 다릅니다(손상/변조 의심). 받은 값 ${sha256}`, { code: 'MODEL_HASH' })); }
          fs.renameSync(tmp, dest); resolve({ path: dest, bytes: got, sha256, verified: !!want });
        });
        out.on('error', e => { fs.rmSync(tmp, { force: true }); reject(e); });
      }).on('error', e => reject(new CutError('모델 다운로드 실패: ' + e.message, { code: 'MODEL_DL' })));
    };
    get(MODEL_URL(name));
  });
}

module.exports = {
  MODELS, DEFAULT_MODEL, DEFAULT_LANG, DEFAULT_CHUNK_SEC, findModel, findWhisper, whisperVersion, asrStatus,
  transcribe, transcriptToSrt, pullModel, modelDirs, extractWav, planChunks, binEnv
};
