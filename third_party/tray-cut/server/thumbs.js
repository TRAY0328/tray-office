'use strict';
/**
 * 미리보기용 파생물: 파형(peaks)과 프레임 PNG(캐시).
 * 타임라인 파형·썸네일, Color 스코프의 픽셀 입력에 쓴다.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const F = require('./ffmpeg');
const A = require('./analyze');
const { CutError } = require('../engine/errors');

function resolveSrc(ws, name, model, src) {
  if (!src) throw new CutError('src 가 필요합니다.', { code: 'ARGS' });
  const media = model.media[src];
  const rel = media ? media.src : src;
  return { rel, abs: ws.safePath(rel, { mustExist: true }), media };
}

const cacheDir = (ws, name) => ws.sub(name, 'cache');

async function waveform(ws, name, model, { src, buckets = 800, from, to } = {}) {
  const { abs, media } = resolveSrc(ws, name, model, src);
  const info = await A.probe(abs);
  if (!info.hasAudio) return { peaks: new Array(Math.max(1, buckets)).fill(0), duration: info.duration, from: from ?? 0, to: to ?? info.duration, hasAudio: false };
  const a = Math.max(0, from !== undefined && from !== '' ? Number(from) : 0);
  const b = Math.min(info.duration, to !== undefined && to !== '' ? Number(to) : info.duration);
  const n = Math.max(16, Math.min(4000, Number(buckets) || 800));
  const st = fs.statSync(abs);
  const key = crypto.createHash('sha1').update(`${abs}|${st.size}|${st.mtimeMs}|${a}|${b}|${n}`).digest('hex').slice(0, 20);
  const dir = cacheDir(ws, name);
  const hit = path.join(dir, `wave-${key}.json`);
  if (fs.existsSync(hit)) { try { return JSON.parse(fs.readFileSync(hit, 'utf8')); } catch (_) { /* 다시 계산 */ } }
  fs.mkdirSync(dir, { recursive: true });
  const raw = path.join(dir, `wave-${key}.raw`);
  const dur = Math.max(0.01, b - a);
  const rate = 8000;
  const r = await F.run(F.requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-ss', String(a), '-t', String(dur), '-i', abs, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-acodec', 'pcm_s16le', '-y', raw], { maxBuffer: 1024 });
  if (r.code !== 0) { try { fs.unlinkSync(raw); } catch (_) { } throw new CutError('파형 계산 실패: ' + r.stderr.trim().split('\n').slice(-1)[0], { code: 'WAVE' }); }
  const buf = fs.readFileSync(raw);
  fs.unlinkSync(raw);
  const samples = Math.floor(buf.length / 2);
  const peaks = new Array(n).fill(0);
  if (samples) {
    const per = samples / n;
    for (let i = 0; i < n; i++) {
      const s0 = Math.floor(i * per), s1 = Math.min(samples, Math.max(s0 + 1, Math.floor((i + 1) * per)));
      let m = 0;
      for (let k = s0; k < s1; k++) { const v = Math.abs(buf.readInt16LE(k * 2)); if (v > m) m = v; }
      peaks[i] = Math.round((m / 32768) * 1000) / 1000;
    }
  }
  const out = { peaks, duration: info.duration, from: a, to: b, hasAudio: true, bucketSec: (b - a) / n, media: media ? media.id : null };
  fs.writeFileSync(hit, JSON.stringify(out));
  return out;
}

/** 해당 시점 프레임 PNG(캐시). 파일 경로를 돌려준다. */
async function frameFile(ws, name, model, { src, at = 0, w = 320, h } = {}) {
  const { abs, media } = resolveSrc(ws, name, model, src);
  const info = await A.probe(abs);
  if (!info.hasVideo) throw new CutError('영상 스트림이 없는 미디어입니다: ' + src, { code: 'NO_VIDEO' });
  const t = Math.max(0, Math.min(info.duration - 0.02, Number(at) || 0));
  const W = Math.max(32, Math.min(1920, Math.round(Number(w) || 320)));
  const H = h ? Math.max(18, Math.min(1080, Math.round(Number(h)))) : Math.max(18, Math.round(W * (info.height || 9) / (info.width || 16)));
  const st = fs.statSync(abs);
  const key = crypto.createHash('sha1').update(`${abs}|${st.size}|${st.mtimeMs}|${t.toFixed(3)}|${W}x${H}`).digest('hex').slice(0, 20);
  const dir = ws.sub(name, 'cache');
  const png = path.join(dir, `frame-${key}.png`);
  if (fs.existsSync(png)) return { file: png, at: t, width: W, height: H, duration: info.duration };
  const r = await F.run(F.requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-ss', String(t), '-i', abs, '-frames:v', '1', '-vf', `scale=${W}:${H}:force_original_aspect_ratio=decrease`, '-y', png], { maxBuffer: 1024 });
  if (r.code !== 0 || !fs.existsSync(png)) throw new CutError('프레임 추출 실패: ' + r.stderr.trim().split('\n').slice(-1)[0], { code: 'FRAME' });
  return { file: png, at: t, width: W, height: H, duration: info.duration };
}

module.exports = { waveform, frameFile, resolveSrc };
