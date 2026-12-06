'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { run, requireBinary, runFfmpeg } = require('./ffmpeg');
const { CutError } = require('../engine/errors');

/* ---------- 해시 ---------- */
function sha256File(file) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('sha256'); const s = fs.createReadStream(file);
    s.on('data', d => h.update(d)); s.on('error', rej); s.on('end', () => res(h.digest('hex')));
  });
}
/** 캐시 키용 빠른 해시: 64MB 이하는 전체 sha256, 그 이상은 크기 + 앞/중간/뒤 4MB 표본 */
async function mediaKey(file) {
  const st = fs.statSync(file);
  if (st.size <= 64 * 1024 * 1024) return 'full:' + (await sha256File(file)).slice(0, 32);
  const fd = fs.openSync(file, 'r'); const h = crypto.createHash('sha256'); h.update(String(st.size));
  const CH = 4 * 1024 * 1024; const b = Buffer.alloc(CH);
  for (const pos of [0, Math.floor(st.size / 2) - CH / 2, st.size - CH]) { const n = fs.readSync(fd, b, 0, CH, Math.max(0, pos)); h.update(b.subarray(0, n)); }
  fs.closeSync(fd); return 'sample:' + h.digest('hex').slice(0, 32);
}

/* ---------- ffprobe ---------- */
async function probe(file) {
  const r = await run(requireBinary('ffprobe'), ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]);
  if (r.code !== 0) throw new CutError(`ffprobe 실패: ${path.basename(file)} — 손상되었거나 미디어 파일이 아닙니다.`, { code: 'PROBE', detail: r.stderr.slice(-300) });
  const j = JSON.parse(r.stdout);
  const v = (j.streams || []).find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = (j.streams || []).find(s => s.codec_type === 'audio');
  const ev = s => { if (!s) return 0; const [n, d] = String(s).split('/').map(Number); return d ? n / d : n; };
  return {
    file, duration: Number(j.format.duration) || (v && Number(v.duration)) || (a && Number(a.duration)) || 0, size: Number(j.format.size) || 0, formatName: j.format.format_name,
    hasVideo: !!v, hasAudio: !!a,
    width: v && v.width, height: v && v.height, fps: v ? ev(v.avg_frame_rate) || ev(v.r_frame_rate) : 0, vcodec: v && v.codec_name, pixFmt: v && v.pix_fmt,
    vduration: v && Number(v.duration) || undefined, aduration: a && Number(a.duration) || undefined,
    acodec: a && a.codec_name, sampleRate: a && Number(a.sample_rate), channels: a && a.channels
  };
}

/* ---------- 필터 기반 측정 ---------- */
async function ff(args, opts = {}) {
  const r = await run(requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', ...args], opts);
  if (r.code !== 0 && !r.cancelled) throw new CutError(`ffmpeg 분석 실패: ${r.stderr.trim().split('\n').slice(-2).join(' ')}`, { code: 'FFMPEG' });
  return r.stderr;
}
async function detectSilence(file, { noiseDb = -35, minDur = 0.3, signal } = {}) {
  const err = await ff(['-i', file, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minDur}`, '-f', 'null', '-'], { signal });
  const out = []; let cur = null;
  for (const line of err.split('\n')) {
    let m;
    if ((m = /silence_start:\s*(-?[\d.]+)/.exec(line))) cur = { start: Math.max(0, Number(m[1])) };
    else if ((m = /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/.exec(line)) && cur) { cur.end = Number(m[1]); cur.duration = Number(m[2]); out.push(cur); cur = null; }
  }
  if (cur) { cur.end = null; } // 끝까지 무음이면 호출자가 duration 으로 닫음
  return { silences: out, openEnded: cur };
}
async function detectScenes(file, { threshold = 0.3, signal } = {}) {
  const err = await ff(['-i', file, '-an', '-vf', `select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-'], { signal });
  const times = []; for (const m of err.matchAll(/pts_time:([\d.]+)/g)) times.push(Number(m[1]));
  return times;
}
async function measureLoudness(file, { signal } = {}) {
  const err = await ff(['-i', file, '-vn', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], { signal });
  const g = re => { const m = re.exec(err.slice(err.lastIndexOf('Summary:'))); return m ? Number(m[1]) : null; };
  return { integrated: g(/I:\s+(-?[\d.]+|-inf)\s+LUFS/), lra: g(/LRA:\s+(-?[\d.]+)\s+LU/), truePeak: g(/Peak:\s+(-?[\d.]+)\s+dBFS/) };
}
async function maxVolume(file, { signal } = {}) {
  const err = await ff(['-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], { signal });
  const m = /max_volume:\s*(-?[\d.]+)\s*dB/.exec(err), a = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(err);
  return { max: m ? Number(m[1]) : null, mean: a ? Number(a[1]) : null };
}
/** 1초 단위 순간(M) 음량 시계열 → [{t, m}] */
async function loudnessSeries(file, { signal } = {}) {
  const err = await ff(['-i', file, '-vn', '-af', 'ebur128=framelog=verbose', '-f', 'null', '-'], { signal });
  const rows = [];
  for (const m of err.matchAll(/t:\s*([\d.]+)\s+TARGET:\S+\s+LUFS\s+M:\s*(-?[\d.]+|-inf)\s+S:/g)) rows.push({ t: Number(m[1]), m: m[2] === '-inf' ? -120 : Number(m[2]) });
  return rows;
}
async function detectBlackFreeze(file, { blackMin = 0.5, freezeMin = 2, signal } = {}) {
  const err = await ff(['-i', file, '-an', '-vf', `blackdetect=d=${blackMin}:pix_th=0.10,freezedetect=n=-60dB:d=${freezeMin}`, '-f', 'null', '-'], { signal });
  const black = [], freeze = [];
  for (const m of err.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g)) black.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) });
  const fs_ = [...err.matchAll(/lavfi\.freezedetect\.freeze_start:\s*([\d.]+)/g)].map(m => Number(m[1]));
  const fe = [...err.matchAll(/lavfi\.freezedetect\.freeze_end:\s*([\d.]+)/g)].map(m => Number(m[1]));
  fs_.forEach((s, i) => freeze.push({ start: s, end: fe[i] ?? null, duration: fe[i] !== undefined ? fe[i] - s : null }));
  return { black, freeze };
}

/* ---------- 프레임 · 컨택트 시트 ---------- */
const FONT_CANDS = ['C:/Windows/Fonts/malgun.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/freefont/FreeSans.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf'];
function pickFont() { return FONT_CANDS.find(f => fs.existsSync(f)) || null; }

async function extractFrames(file, outDir, { everySec = 5, sceneThr = 0.3, maxFrames = 120, signal } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(outDir)) if (/^f\d+\.jpg$/.test(f)) fs.unlinkSync(path.join(outDir, f));
  const sel = `select='gt(scene,${sceneThr})+isnan(prev_selected_t)+gte(t-prev_selected_t,${everySec})',showinfo,scale=640:-2`;
  const r = await run(requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-i', file, '-an', '-vf', sel, '-fps_mode', 'vfr', '-frames:v', String(maxFrames), '-q:v', '4', path.join(outDir, 'f%04d.jpg')], { signal });
  if (r.code !== 0 && !r.cancelled) throw new CutError('프레임 추출 실패: ' + r.stderr.trim().split('\n').slice(-1)[0], { code: 'FRAMES' });
  const times = [...r.stderr.matchAll(/pts_time:([\d.]+)/g)].map(m => Number(m[1]));
  const files = fs.readdirSync(outDir).filter(f => /^f\d+\.jpg$/.test(f)).sort();
  return files.map((f, i) => ({ file: f, time: times[i] ?? null }));
}

async function contactSheet(framesDir, frames, outFile, { cols = 4, thumb = 320, font = pickFont(), signal } = {}) {
  if (!frames.length) return null;
  const caps = await require('./caps').ffmpegCaps();
  if (!caps.filters.drawtext) font = null; // drawtext 가 없는 빌드(일부 static)면 시각 표시를 빼고 그린다
  const th = Math.round(thumb * 9 / 16 / 2) * 2;
  const list = frames.slice(0, 48);
  // 각 프레임에 시각 표시(drawtext). 폰트가 없으면 생략. 파일명은 고정 안전 이름이므로 필터 이스케이프 문제 없음.
  const tmp = path.join(framesDir, '_sheet'); fs.mkdirSync(tmp, { recursive: true });
  const args = ['-hide_banner', '-nostdin', '-y'];
  for (const f of list) args.push('-i', path.join(framesDir, f.file));
  const parts = list.map((f, i) => {
    const label = font ? `,drawtext=fontfile=${font.replace(/\\/g, '/').replace(':', '\\:')}:text='${(f.time ?? 0).toFixed(1)}s':x=6:y=h-th-6:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=3` : '';
    return `[${i}:v]scale=${thumb}:${th}:force_original_aspect_ratio=decrease,pad=${thumb}:${th}:(ow-iw)/2:(oh-ih)/2:color=black${label}[t${i}]`;
  });
  const g = parts.join(';') + ';' + list.map((_, i) => `[t${i}]`).join('') + `xstack=inputs=${list.length}:layout=${list.map((_, i) => `${(i % cols) * thumb}_${Math.floor(i / cols) * th}`).join('|')}:fill=black[o]`;
  fs.writeFileSync(path.join(tmp, 'sheet.txt'), g);
  const inline = caps.filterScript === false;
  if (inline) args.push('-filter_complex', g);
  else args.push('-filter_complex_script', path.join(tmp, 'sheet.txt'));
  args.push('-map', '[o]', '-frames:v', '1', '-q:v', '3', outFile);
  const r = await run(requireBinary('ffmpeg'), args, { signal });
  fs.rmSync(tmp, { recursive: true, force: true });
  if (r.code !== 0) return null; // 컨택트 시트는 보조 산출물: 실패해도 분석은 계속
  return outFile;
}

/** 음성(무음 제거) 구간만의 RMS/통합음량 — 덕킹 레벨 계산에 쓴다. */
async function measureVoiceLevel(file, { noiseDb = -35, minDur = 0.3, signal } = {}) {
  const filt = `silenceremove=start_periods=1:start_duration=0:start_threshold=${noiseDb}dB:stop_periods=-1:stop_duration=${minDur}:stop_threshold=${noiseDb}dB`;
  const e1 = await ff(['-i', file, '-vn', '-af', `${filt},astats=metadata=1:measure_overall=RMS_level+Peak_level`, '-f', 'null', '-'], { signal });
  const tail = e1.slice(Math.max(0, e1.lastIndexOf('Overall')));
  const rm = /RMS level dB:\s*(-?[\d.]+|-inf)/i.exec(tail);
  const pm = /Peak level dB:\s*(-?[\d.]+|-inf)/i.exec(tail);
  const e2 = await ff(['-i', file, '-vn', '-af', `${filt},ebur128=peak=true:framelog=quiet`, '-f', 'null', '-'], { signal });
  const sum = e2.slice(Math.max(0, e2.lastIndexOf('Summary:')));
  const g = re => { const m = re.exec(sum); return m ? Number(m[1]) : null; };
  return { voiceRms: rm ? Number(rm[1]) : null, voicePeak: pm ? Number(pm[1]) : null, voiceLufs: g(/I:\s+(-?[\d.]+|-inf)\s+LUFS/) };
}

module.exports = { sha256File, mediaKey, probe, detectSilence, detectScenes, measureLoudness, maxVolume, loudnessSeries, detectBlackFreeze, extractFrames, contactSheet, pickFont, measureVoiceLevel };
