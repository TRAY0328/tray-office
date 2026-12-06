'use strict';
/**
 * 실행 환경 능력 감지(캐시). ffmpeg 빌드마다 필터·인코더·CLI 옵션이 달라서
 * 렌더 경로를 그에 맞춰 고르기 위해 쓴다.
 *   - filter_complex_script 옵션이 없는 빌드(예: 일부 v9 imageio 번들) → -filter_complex 인라인
 *   - nvenc/qsv/videotoolbox 가용성 → 자동 인코더 선택(없으면 libx264)
 */
const { run, findBinary } = require('./ffmpeg');

const cache = new Map();
const TTL = 60 * 1000;

function parseFilterList(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const m = /^\s*[TSC.]{3}\s+(\S+)\s+/.exec(line);
    if (m) out[m[1]] = true;
  }
  return out;
}
function parseEncoderList(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const m = /^\s*[VAS][A-Z.]{5}\s+(\S+)\s+/.exec(line);
    if (m) out[m[1]] = true;
  }
  return out;
}

async function ffmpegCaps({ force = false } = {}) {
  const bin = findBinary('ffmpeg');
  const key = 'ff:' + (bin || 'none');
  const hit = cache.get(key);
  if (hit && !force && Date.now() - hit.at < TTL) return hit.value;
  if (!bin) {
    const value = { path: null, version: null, filters: {}, encoders: {}, options: {}, filterScript: false, hw: { nvenc: false, qsv: false, videotoolbox: false, vaapi: false } };
    cache.set(key, { at: Date.now(), value }); return value;
  }
  const [v, fl, en, help] = await Promise.all([
    run(bin, ['-hide_banner', '-version']),
    run(bin, ['-hide_banner', '-filters']),
    run(bin, ['-hide_banner', '-encoders']),
    run(bin, ['-hide_banner', '-h', 'full'], { maxBuffer: 8 * 1024 * 1024 })
  ]);
  const ver = /version\s+(\S+)/.exec(v.stdout);
  const filters = parseFilterList(fl.stdout);
  const listed = parseEncoderList(en.stdout);
  // 인코더가 빌드에 들어있는 것과 이 기기에서 실제로 동작하는 것은 다르다(GPU·드라이버).
  // 0.2초 검은 화면을 실제로 인코딩해 보고 가용성만 남긴다.
  const encoders = { ...listed };
  for (const name of ['h264_nvenc', 'h264_qsv', 'h264_videotoolbox', 'h264_vaapi']) {
    if (!listed[name]) { delete encoders[name]; continue; }
    const ok = await testEncoder(bin, name);
    if (!ok) delete encoders[name];
  }
  const options = { filter_complex_script: /filter_complex_script/.test(help.stdout) };
  const value = {
    path: bin, version: ver ? ver[1] : 'unknown', banner: (v.stdout || '').split('\n')[0] || '',
    filters, encoders, listedEncoders: listed, options,
    filterScript: !!options.filter_complex_script,
    hw: {
      nvenc: !!encoders.h264_nvenc,
      qsv: !!encoders.h264_qsv,
      videotoolbox: !!encoders.h264_videotoolbox,
      vaapi: !!encoders.h264_vaapi
    }
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}

const encTest = new Map();
async function testEncoder(bin, name) {
  if (encTest.has(name + '|' + bin)) return encTest.get(name + '|' + bin);
  let ok = false;
  try {
    const r = await run(bin, ['-hide_banner', '-nostdin', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=30:d=0.2', '-c:v', name, '-f', 'null', '-'], { maxBuffer: 64 * 1024 });
    ok = r.code === 0;
  } catch (_) { ok = false; }
  encTest.set(name + '|' + bin, ok);
  return ok;
}

/** 필터 이름 배열이 모두 있는지 */
function hasFilters(caps, names) { return names.every(n => !!(caps && caps.filters && caps.filters[n])); }

/**
 * 사용할 H.264 인코더 결정.
 *  want: 'auto' | 'libx264' | 'h264_nvenc' | 'h264_qsv' | 'h264_videotoolbox'
 *  반환: { name, hw:boolean, reason? } — want 가 없으면 libx264 로 조용히 내려간다.
 */
function pickEncoder(caps, want = 'auto') {
  const enc = (caps && caps.encoders) || {};
  const order = ['h264_nvenc', 'h264_qsv', 'h264_videotoolbox'];
  if (want && want !== 'auto') {
    if (enc[want]) return { name: want, hw: want !== 'libx264' };
    return { name: 'libx264', hw: false, reason: `${want} 인코더가 이 ffmpeg 빌드에 없어 libx264 로 대체했습니다.` };
  }
  if (process.env.TRAY_CUT_ENCODER) {
    const w = process.env.TRAY_CUT_ENCODER;
    if (enc[w]) return { name: w, hw: w !== 'libx264' };
  }
  for (const n of order) if (enc[n]) return { name: n, hw: true };
  return { name: 'libx264', hw: false };
}

/** 인코더별 인자 */
function encoderArgs(name, spec = {}) {
  switch (name) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', spec.nvencPreset || 'p5', '-rc', 'vbr', '-cq', String(spec.cq ?? 21), '-b:v', spec.videoBitrate || '10M', '-maxrate', spec.maxrate || '12M', '-bufsize', spec.bufsize || '20M', '-pix_fmt', 'yuv420p'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', spec.qsvPreset || 'medium', '-global_quality', String(spec.cq ?? 21), '-look_ahead', '1', '-pix_fmt', 'nv12'];
    case 'h264_videotoolbox': return ['-c:v', 'h264_videotoolbox', '-q:v', String(spec.cq ?? 55), '-pix_fmt', 'yuv420p'];
    case 'libx265': return ['-c:v', 'libx265', '-preset', spec.x264preset || 'medium', '-crf', String(spec.crf ?? 22), '-pix_fmt', 'yuv420p'];
    default: return null; // libx264 는 기존 경로(비트레이트/CRF) 사용
  }
}

module.exports = { ffmpegCaps, hasFilters, pickEncoder, encoderArgs, parseFilterList, parseEncoderList, testEncoder };
