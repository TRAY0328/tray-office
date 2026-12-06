'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { run, runFfmpeg, findBinary, ROOT } = require('./ffmpeg');
const { CutError } = require('../engine/errors');
const { normalizeWhisper } = require('../engine/transcript');
const { toSrt } = require('../engine/captions');

const MODELS = ['tiny', 'base', 'small', 'medium', 'large-v3-turbo'];
const MODEL_URL = n => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${n}.bin`;

function modelDirs() {
  return [process.env.TRAY_CUT_MODEL_DIR, path.join(ROOT, 'vendor', 'models'), path.join(os.homedir(), '.tray-cut', 'models')].filter(Boolean);
}
function findModel(name) {
  for (const d of modelDirs()) { const p = path.join(d, `ggml-${name}.bin`); if (fs.existsSync(p)) return p; }
  return null;
}
function findWhisper() { return findBinary('whisper-cli') || findBinary('whisper-cpp') || findBinary('whisper'); }

function asrStatus(model = 'small') {
  const bin = findWhisper(), m = findModel(model);
  return { binary: bin, model: m, ready: !!(bin && m), missing: [!bin && 'whisper-cli', !m && `모델 ggml-${model}.bin`].filter(Boolean) };
}

/** 오디오를 16kHz mono wav 로 추출 */
async function extractWav(media, outWav, { signal } = {}) {
  const r = await runFfmpeg(['-nostdin', '-y', '-i', media, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outWav], { signal });
  if (r.code !== 0) throw new CutError('오디오 추출에 실패했습니다: ' + r.stderr.trim().split('\n').slice(-1)[0], { code: 'WAV' });
  return outWav;
}

async function transcribe(mediaPath, outDir, { lang = 'ko', model = 'small', signal, onProgress } = {}) {
  const st = asrStatus(model);
  if (!st.ready) {
    throw new CutError(`음성 인식을 실행할 수 없습니다. 없는 것: ${st.missing.join(', ')}`, {
      code: 'ASR_UNAVAILABLE', hint: 'whisper.cpp 의 whisper-cli 를 vendor/ 에 넣고 `tray-cut models pull ' + model + '` 로 모델을 받으세요. (오프라인 PC는 docs/ASR.md 의 수동 설치 참고). 받아쓰기 없이도 컷·자막 외 기능은 동작합니다.'
    });
  }
  fs.mkdirSync(outDir, { recursive: true });
  const wav = path.join(outDir, 'audio16k.wav');
  await extractWav(mediaPath, wav, { signal });
  const prefix = path.join(outDir, 'whisper');
  const r = await run(st.binary, ['-m', st.model, '-f', wav, '-l', lang, '-ojf', '-ml', '1', '-sow', '-of', prefix], { signal });
  fs.rmSync(wav, { force: true });
  if (r.cancelled) throw new CutError('받아쓰기가 취소되었습니다.', { code: 'CANCELLED' });
  if (r.code !== 0 || !fs.existsSync(prefix + '.json')) throw new CutError('whisper-cli 실행 실패: ' + r.stderr.trim().split('\n').slice(-2).join(' '), { code: 'ASR_FAIL' });
  const json = JSON.parse(fs.readFileSync(prefix + '.json', 'utf8'));
  fs.rmSync(prefix + '.json', { force: true });
  const tr = normalizeWhisper(json, { language: lang });
  tr.model = model;
  void onProgress;
  return tr;
}

function transcriptToSrt(tr) {
  const cues = (tr.segments || []).map(s => ({ start: s.s, end: s.e, lines: [s.text] }));
  return toSrt(cues);
}

/** 모델 다운로드. 해시는 공식 값을 모르므로 계산해서 보여 주고 사용자가 대조하도록 한다. */
function pullModel(name, { onProgress } = {}) {
  if (!MODELS.includes(name)) throw new CutError(`알 수 없는 모델 "${name}". 사용 가능: ${MODELS.join(', ')}`, { code: 'MODEL' });
  const dir = modelDirs().find(d => d.includes('.tray-cut')) || modelDirs()[0];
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
        res.on('data', d => { got += d.length; h.update(d); if (onProgress && total) onProgress({ percent: Math.floor(got / total * 100), bytes: got, total }); });
        res.pipe(out);
        out.on('finish', () => { fs.renameSync(tmp, dest); resolve({ path: dest, bytes: got, sha256: h.digest('hex') }); });
        out.on('error', e => { fs.rmSync(tmp, { force: true }); reject(e); });
      }).on('error', e => reject(new CutError('모델 다운로드 실패: ' + e.message, { code: 'MODEL_DL' })));
    };
    get(MODEL_URL(name));
  });
}

module.exports = { MODELS, findModel, findWhisper, asrStatus, transcribe, transcriptToSrt, pullModel, modelDirs };
