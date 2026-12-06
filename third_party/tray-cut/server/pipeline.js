'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CutError } = require('../engine/errors');
const { buildModel } = require('../engine/model');
const { validate } = require('../engine/schema');
const { resolveTimeline, resolveRange, hashOf } = require('../engine/resolve');
const { compile, summarize } = require('../engine/compile');
const A = require('./analyze');
const F = require('./ffmpeg');
const Tx = require('./transcribe');
const C = require('./caps');
const CH = require('./chart');
const SL = require('./slides');
const { presets } = require('../engine/schema');

const FILLER_FILE = path.join(F.ROOT, 'data', 'filler-ko.txt');

function loadFillers(ws) {
  const cands = [path.join(ws.stateRoot, 'filler-ko.txt'), FILLER_FILE];
  for (const c of cands) if (fs.existsSync(c)) return fs.readFileSync(c, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  return [];
}
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2)); };

function loadProject(ws, name) {
  const src = ws.read(name);
  const v = validate(src, { fileCheck: p => ws.fileCheck(p) });
  return { src, validation: v, get model() { return buildModel(src, { name }); } };
}

function analysisDir(ws, name, mediaId) { return ws.sub(name, 'analysis', mediaId); }

async function probeAll(ws, model) {
  const info = {};
  for (const m of Object.values(model.media)) {
    const abs = ws.safePath(m.src);
    if (!fs.existsSync(abs)) throw new CutError(`media "${m.id}" 파일이 없습니다: ${m.src}`, { code: 'MEDIA_MISSING', line: m.line });
    const p = await A.probe(abs);
    info[m.id] = { ...p, path: abs };
  }
  return info;
}

function loadAnalysis(ws, name, model) {
  const transcripts = {}, silences = {}, scenes = {}, loudness = {};
  for (const m of Object.values(model.media)) {
    const d = path.join(ws.stateRoot, name, 'analysis', m.id);
    transcripts[m.id] = readJson(path.join(d, 'transcript.json')) || undefined;
    const s = readJson(path.join(d, 'silences.json')); if (s) silences[m.id] = s.silences;
    const sc = readJson(path.join(d, 'scenes.json')); if (sc) scenes[m.id] = sc.times;
    const l = readJson(path.join(d, 'loudness.json')); if (l) loudness[m.id] = l;
  }
  return { transcripts, silences, scenes, loudness };
}

/* ---------------- 분석 ---------------- */
async function analyze(ws, name, opts = {}) {
  const { signal, progress = () => {} } = opts;
  const { model } = loadProject(ws, name);
  const ids = opts.media ? [opts.media] : Object.keys(model.media);
  for (const id of ids) if (!model.media[id]) throw new CutError(`media "${id}" 가 프로젝트에 없습니다. (있는 것: ${Object.keys(model.media).join(', ')})`, { code: 'MEDIA_REF' });
  const release = ws.acquireRenderLock('analyze:' + name);
  const report = {};
  try {
    let step = 0; const total = ids.length * 5;
    const tick = (label) => progress({ percent: Math.floor((step++ / total) * 100), message: label });
    for (const id of ids) {
      const decl = model.analyze.find(a => a.media === id) || {};
      const o = { asr: opts.asr ?? decl.asr, model: opts.model ?? decl.model ?? Tx.DEFAULT_MODEL, chunk: opts.chunk ?? decl.chunk, frames: opts.frames ?? decl.frames ?? 'scene', noiseDb: Number(decl['silence-db'] ?? opts.noiseDb ?? -35), minDur: Number(decl['silence-min'] ?? opts.minDur ?? 0.3), everySec: opts.everySec ?? 5 };
      const abs = ws.safePath(model.media[id].src, { mustExist: true });
      const dir = analysisDir(ws, name, id);
      const metaF = path.join(dir, 'meta.json'); const meta = readJson(metaF) || { steps: {} };
      const mk = await A.mediaKey(abs);
      const r = report[id] = { steps: {}, dir };
      const cached = (stepName, key, outFiles) => meta.steps[stepName] === key && outFiles.every(f => fs.existsSync(path.join(dir, f)));
      const done = (stepName, key) => { meta.steps[stepName] = key; writeJson(metaF, meta); };

      tick(`${id}: 정보`);
      let key = hashOf([mk, 'probe']);
      if (cached('probe', key, ['probe.json']) && !opts.force) r.steps.probe = 'cached';
      else { writeJson(path.join(dir, 'probe.json'), await A.probe(abs)); done('probe', key); r.steps.probe = 'done'; }
      const pr = readJson(path.join(dir, 'probe.json'));

      tick(`${id}: 무음/소리 구조`);
      key = hashOf([mk, 'sil', o.noiseDb, o.minDur]);
      if (pr.hasAudio) {
        if (cached('silence', key, ['silences.json', 'loudness.json']) && !opts.force) r.steps.silence = 'cached';
        else {
          const s = await A.detectSilence(abs, { noiseDb: o.noiseDb, minDur: o.minDur, signal });
          const list = s.silences.slice(); if (s.openEnded) list.push({ start: s.openEnded.start, end: pr.duration, duration: pr.duration - s.openEnded.start });
          writeJson(path.join(dir, 'silences.json'), { noiseDb: o.noiseDb, minDur: o.minDur, silences: list });
          const [ld, mv] = [await A.measureLoudness(abs, { signal }), await A.maxVolume(abs, { signal })];
          let voice = null;
          try { voice = await A.measureVoiceLevel(abs, { noiseDb: o.noiseDb, minDur: o.minDur, signal }); } catch (_) { voice = null; }
          writeJson(path.join(dir, 'loudness.json'), { ...ld, maxVolume: mv.max, meanVolume: mv.mean, ...(voice || {}) });
          done('silence', key); r.steps.silence = 'done';
        }
      } else r.steps.silence = 'skipped(오디오 없음)';

      tick(`${id}: 장면 전환`);
      key = hashOf([mk, 'scene', 0.3]);
      if (pr.hasVideo) {
        if (cached('scene', key, ['scenes.json']) && !opts.force) r.steps.scene = 'cached';
        else { writeJson(path.join(dir, 'scenes.json'), { threshold: 0.3, times: await A.detectScenes(abs, { signal }) }); done('scene', key); r.steps.scene = 'done'; }
      } else r.steps.scene = 'skipped(영상 없음)';

      tick(`${id}: 대표 프레임`);
      key = hashOf([mk, 'frames', o.frames, o.everySec]);
      if (pr.hasVideo && o.frames && o.frames !== 'off') {
        if (cached('frames', key, ['frames.json']) && !opts.force) r.steps.frames = 'cached';
        else {
          const fr = await A.extractFrames(abs, path.join(dir, 'frames'), { everySec: o.everySec, signal });
          writeJson(path.join(dir, 'frames.json'), fr);
          const sheet = await A.contactSheet(path.join(dir, 'frames'), fr, path.join(dir, 'contact-sheet.jpg'), { signal });
          r.contactSheet = sheet; done('frames', key); r.steps.frames = 'done';
        }
        if (fs.existsSync(path.join(dir, 'contact-sheet.jpg'))) r.contactSheet = path.join(dir, 'contact-sheet.jpg');
      } else r.steps.frames = 'skipped';

      tick(`${id}: 받아쓰기`);
      if (o.asr && pr.hasAudio) {
        key = hashOf([mk, 'asr', o.asr, o.model, o.chunk || Tx.DEFAULT_CHUNK_SEC]);
        if (cached('asr', key, ['transcript.json']) && !opts.force) r.steps.asr = 'cached';
        else {
          try {
            const tr = await Tx.transcribe(abs, dir, { lang: o.asr, model: o.model, chunkSec: o.chunk, signal, onProgress: p => progress({ percent: Math.min(99, Math.round((step / total) * 100 + (p.percent || 0) / total)), message: `${id}: ${p.message || '받아쓰기'}` }) });
            writeJson(path.join(dir, 'transcript.json'), tr);
            fs.writeFileSync(path.join(dir, 'transcript.srt'), Tx.transcriptToSrt(tr));
            if (tr.vtt) fs.writeFileSync(path.join(dir, 'transcript.vtt'), tr.vtt);
            done('asr', key); r.steps.asr = 'done';
          } catch (e) { if (e instanceof CutError && e.code === 'ASR_UNAVAILABLE') { r.steps.asr = 'unavailable'; r.asrError = e.message; r.asrHint = e.hint; } else throw e; }
        }
      } else r.steps.asr = o.asr ? 'skipped(오디오 없음)' : 'off';
    }
    progress({ percent: 100, message: '분석 완료' });
  } finally { release(); }
  return report;
}

/** 자막 기본 글꼴: 플랫폼에 실제로 있는 한글 글꼴을 고른다(없는 이름을 주면 libass 가 글자마다 대체해 간격이 깨진다) */
function captionFont() {
  if (process.env.TRAY_CUT_CAPTION_FONT) return process.env.TRAY_CUT_CAPTION_FONT;
  if (process.platform === 'win32') return 'Malgun Gothic';
  if (process.platform === 'darwin') return 'Apple SD Gothic Neo';
  try {
    const r = require('child_process').spawnSync('fc-match', ['-f', '%{family}', 'Noto Sans CJK KR'], { encoding: 'utf8' });
    const fam = String(r.stdout || '').split(',')[0].trim();
    if (fam && !/\.(ttf|otf)$/i.test(fam) && fam !== 'FreeSerif') return fam;
  } catch (_) { /* fontconfig 없음 */ }
  return 'Noto Sans CJK KR';
}

/* ---------------- 장면 에셋(HTML·차트·슬라이드 → PNG) ---------------- */
function findBrowser() {
  if (process.env.TRAY_CUT_CHROME && fs.existsSync(process.env.TRAY_CUT_CHROME)) return process.env.TRAY_CUT_CHROME;
  const win = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  for (const w of win) if (fs.existsSync(w)) return w;
  for (const n of ['chromium', 'chromium-browser', 'google-chrome', 'chrome', 'msedge']) { const b = F.findBinary(n); if (b) return b; }
  const bases = [process.env.PLAYWRIGHT_BROWSERS_PATH, path.join(require('os').homedir(), '.cache', 'ms-playwright'), '/opt/pw-browsers', '/workspace/.cache/ms-playwright', path.join(F.ROOT, '.cache', 'ms-playwright')].filter(Boolean);
  for (const base of bases) {
    let dirs = [];
    try { dirs = fs.readdirSync(base).filter(d => /^chromium-\d/.test(d)).sort().reverse(); } catch (_) { continue; }
    if (!dirs.length) { try { dirs = fs.readdirSync(base).filter(d => /^chromium/.test(d)).sort().reverse(); } catch (_) { continue; } }
    for (const d of dirs) for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-win/chrome.exe']) {
      const p = path.join(base, d, sub); if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

/** HTML 문자열을 PNG 로 캡처(장면·차트·슬라이드 공통) */
async function captureHtml(html, png, { width, height, signal }) {
  const br = findBrowser();
  if (!br) throw new CutError('HTML 장면을 그리려면 Chromium/Edge/Chrome 이 필요합니다. TRAY_CUT_CHROME 환경변수로 경로를 지정하세요.', { code: 'NO_BROWSER' });
  fs.mkdirSync(path.dirname(png), { recursive: true });
  const htmlPath = png.replace(/\.png$/i, '.html');
  fs.writeFileSync(htmlPath, html);
  const prof = fs.mkdtempSync(path.join(require('os').tmpdir(), 'traycut-chrome-'));
  try {
    // Linux 일부 환경은 크로미움 의존 라이브러리가 기본 경로에 없다 → TRAY_CUT_CHROME_LIBS 로 보충
    const libs = [process.env.TRAY_CUT_CHROME_LIBS, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    const env = libs && process.platform !== 'win32' ? { ...process.env, LD_LIBRARY_PATH: libs } : process.env;
    const r = await F.run(br, ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--default-background-color=00000000', `--user-data-dir=${prof}`, `--window-size=${width},${height}`, `--screenshot=${png}`, '--virtual-time-budget=2500', 'file://' + htmlPath.split(path.sep).map(encodeURIComponent).join('/').replace(/^%2F/, '/')], { signal, env });
    if (!fs.existsSync(png)) throw new CutError('HTML 장면 캡처 실패: ' + (r.stderr.trim().split('\n').slice(-1)[0] || '출력 없음'), { code: 'SCENE_FAIL' });
  } finally { fs.rmSync(prof, { recursive: true, force: true }); }
  return png;
}
function readTextSafe(ws, rel) { try { return fs.readFileSync(ws.safePath(rel, { mustExist: true }), 'utf8'); } catch (_) { return null; } }

const nf3 = x => String(Number(Number(x).toFixed(3)));
/**
 * stabilize = vidstab 2패스: ① 각 클립(트림 구간)마다 vidstabdetect 로 .trf 생성(캐시)
 * ② 컴파일에 vidstabtransform 으로 적용. 필터가 없는 빌드/실패 시 deshake 폴백 사유를 돌려준다.
 */
async function prepareStabilize(ws, name, model, resolved, { signal } = {}) {
  if (!(model.fx && model.fx.stabilize)) return { applied: 0 };
  const caps = await C.ffmpegCaps();
  if (!C.hasFilters(caps, ['vidstabdetect', 'vidstabtransform'])) return { applied: 0, reason: '이 ffmpeg 빌드에 vidstab 필터가 없어 1패스 deshake 로 대체했습니다.' };
  const strength = Math.min(1, Math.max(0, Number(model.fx.stabilize.strength ?? 0.5)));
  const shakiness = Math.round(4 + 6 * strength), smoothing = Math.round(10 + 20 * strength);
  const dir = ws.sub(name, 'stab');
  const bin = F.requireBinary('ffmpeg');
  let applied = 0;
  for (const s of resolved.segments) {
    if (s.kind !== 'clip') continue;
    const media = model.media[s.src]; if (!media) continue;
    const abs = ws.safePath(media.src, { mustExist: true });
    const key = crypto.createHash('sha1').update(`${abs}|${s.inF}|${s.outF}|${shakiness}`).digest('hex').slice(0, 16);
    const trf = path.join(dir, `${String(s.src).replace(/[^\w-]/g, '_')}-${key}.trf`);
    const meta = trf + '.json';
    if (!fs.existsSync(trf) || !readJson(meta)) {
      const S = s.inF / model.fps, D = Math.max(0.1, (s.outF - s.inF) / model.fps);
      const r = await F.run(bin, ['-hide_banner', '-nostdin', '-y', '-ss', nf3(S), '-t', nf3(D), '-i', abs, '-an', '-vf', `vidstabdetect=shakiness=${shakiness}:accuracy=15:result=${trf}`, '-f', 'null', '-'], { signal });
      if (signal && signal.aborted) throw new CutError('작업이 취소되었습니다.', { code: 'CANCELLED' });
      if (r.code !== 0 || !fs.existsSync(trf)) {
        for (const x of resolved.segments) delete x.stabTrf;
        return { applied: 0, reason: 'stabilize 준비 실패: ' + (r.stderr.trim().split('\n').slice(-1)[0] || '출력 없음') + ' → 1패스 deshake 로 대체했습니다.' };
      }
      writeJson(meta, { at: Date.now(), shakiness, smoothing, size: fs.statSync(trf).size });
    }
    s.stabTrf = trf; s.stabSmoothing = smoothing; applied++;
  }
  return { applied, shakiness, smoothing };
}

async function prepareAssets(ws, name, model, { dry = false, signal } = {}) {
  const assets = {};
  const slides = {};
  const outDir = ws.sub(name, 'assets');
  const W = model.width, H = model.height;
  for (const tr of model.tracks.filter(t => t.type === 'overlay')) for (const it of tr.items) {
    if (it.kind === 'scene') {
      const key = `scene:${tr.id}:${it.index}`;
      const abs = ws.safePath(it.attrs.src, { mustExist: true });
      if (/\.(png|jpe?g|webp|bmp|gif)$/i.test(abs)) { assets[key] = abs; continue; }
      if (!/\.(html?)$/i.test(abs)) throw new CutError(`줄 ${it.line}: scene src 는 이미지 또는 .html 이어야 합니다: ${it.attrs.src}`, { code: 'SCENE_TYPE', line: it.line });
      const h = crypto.createHash('sha1').update(fs.readFileSync(abs)).update(`${W}x${H}|${it.attrs.slide || ''}`).digest('hex').slice(0, 12);
      const png = path.join(outDir, `scene-${h}.png`);
      assets[key] = png;
      if (dry || fs.existsSync(png)) continue;
      if (it.attrs.slide) throw new CutError(`줄 ${it.line}: scene slide="N" (코드포인트 슬라이드 선택)은 아직 구현되지 않았습니다. 슬라이드를 이미지로 내보낸 뒤 쓰세요.`, { code: 'NOT_IMPLEMENTED', line: it.line });
      await captureHtml(fs.readFileSync(abs, 'utf8'), png, { width: W, height: H, signal });
      continue;
    }
    if (it.kind === 'chart' || it.kind === 'card') {
      const key = `${it.kind}:${tr.id}:${it.index}`;
      const text = it.attrs.data !== undefined ? it.attrs.data : readTextSafe(ws, it.attrs.src);
      if (text === null) throw new CutError(`줄 ${it.line}: <${it.kind}> 데이터 파일을 읽지 못했습니다: ${it.attrs.src}`, { code: 'NOT_FOUND', line: it.line });
      let data;
      try { data = CH.parseChartData(text); } catch (e) { throw new CutError(`줄 ${it.line}: ${e.message}`, { code: 'CHART_DATA', line: it.line }); }
      const type = it.kind === 'card' ? 'bar' : (it.attrs.type || 'bar');
      const html = CH.chartHtml({ type, title: it.attrs.title, subtitle: it.attrs.subtitle, unit: it.attrs.unit, color: it.attrs.color, min: it.attrs.min, max: it.attrs.max, width: W, height: H, ...data });
      const h = crypto.createHash('sha1').update(html).digest('hex').slice(0, 12);
      const png = path.join(outDir, `chart-${h}.png`);
      assets[key] = png;
      if (dry || fs.existsSync(png)) continue;
      await captureHtml(html, png, { width: W, height: H, signal });
      continue;
    }
    if (it.kind === 'slides') {
      const key = `slides:${tr.id}:${it.index}`;
      const text = it.attrs.data !== undefined ? it.attrs.data : readTextSafe(ws, it.attrs.src);
      if (text === null) throw new CutError(`줄 ${it.line}: <slides> 목록 파일을 읽지 못했습니다: ${it.attrs.src}`, { code: 'NOT_FOUND', line: it.line });
      let entries;
      try { entries = SL.parseSlides(text); } catch (e) { throw new CutError(`줄 ${it.line}: ${e.message}`, { code: 'SLIDES_DATA', line: it.line }); }
      const totalDur = it.durF ? it.durF / model.fps : null;
      const times = SL.schedule(entries, { at: 0, totalDur });
      const list = [];
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i], tm = times[i];
        let png;
        if (e.image) png = ws.safePath(e.image, { mustExist: true });
        else {
          const html = SL.slideHtml(e, { width: W, height: H, index: i, count: entries.length });
          const h = crypto.createHash('sha1').update(html).digest('hex').slice(0, 12);
          png = path.join(outDir, `slide-${h}.png`);
          if (!dry && !fs.existsSync(png)) await captureHtml(html, png, { width: W, height: H, signal });
        }
        list.push({ png, at: Math.round((it.atF || 0) + tm.at * model.fps), dur: Math.round(tm.dur * model.fps), title: e.title, body: e.body });
      }
      slides[key] = list;
    }
  }
  return { assets, slides };
}

/* ---------------- 해석(resolve) / 계획(plan) ---------------- */
async function buildContext(ws, name, model, { dryAssets = false, signal } = {}) {
  const mediaInfo = await probeAll(ws, model);
  const an = loadAnalysis(ws, name, model);
  const lockFile = path.join(ws.sub(name), 'resolved.lock.json');
  const lock = readJson(lockFile);
  const assets = await prepareAssets(ws, name, model, { dry: dryAssets, signal });
  const vt = model.tracks.find(t => t.type === 'video'); const firstClip = vt && vt.items.find(i => i.kind === 'clip');
  const lv = firstClip && an.loudness[firstClip.src];
  const voiceLevelDb = lv ? lv.integrated : undefined;
  const voiceRmsDb = lv && Number.isFinite(lv.voiceRms) ? lv.voiceRms : undefined;
  const caps = await C.ffmpegCaps();
  const ctx = {
    mediaInfo, transcripts: an.transcripts, silences: an.silences, fillers: loadFillers(ws), lock, voiceLevelDb, voiceRmsDb,
    assets: assets.assets, slides: assets.slides, caps, encoders: caps.encoders, filterScript: caps.filterScript, encoder: process.env.TRAY_CUT_ENCODER || 'auto',
    resolvePath: rel => ws.safePath(rel, { mustExist: true }), readText: p => { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } },
    font: captionFont()
  };
  return { ctx, lockFile, analysis: an };
}

async function resolveProject(ws, name, { save = true, signal } = {}) {
  const { model, validation } = loadProject(ws, name);
  if (validation.errors.length) throw errorsToCut(validation.errors);
  const { ctx, lockFile } = await buildContext(ws, name, model, { dryAssets: true, signal });
  const resolved = resolveTimeline(model, ctx);
  if (save) writeJson(lockFile, resolved.lock);
  return { model, ctx, resolved };
}

function errorsToCut(errors) {
  return new CutError(`프로젝트 오류 ${errors.length}개:\n` + errors.slice(0, 8).map(e => ` - ${e.line ? `줄 ${e.line}: ` : ''}${e.message}`).join('\n'), { code: 'VALIDATION', candidates: errors });
}

async function plan(ws, name, { output, mode = 'final', range } = {}) {
  const { model, ctx, resolved } = await resolveProject(ws, name, { save: false });
  const oi = pickOutput(model, output);
  const rg = range ?? resolveRange(model.outputs[oi].range, model, resolved, ctx);
  const c = compile(model, resolved, { ...ctx }, { outputIndex: oi, mode, outFile: 'OUT.mp4', range: rg, filterScript: ctx.filterScript, encoders: ctx.encoders, encoder: ctx.encoder });
  return { model, resolved, compiled: c, summary: summarize(model, resolved), outputIndex: oi, range: rg };
}

function pickOutput(model, idOrFile) {
  if (idOrFile === undefined || idOrFile === null || idOrFile === '') return 0;
  const i = model.outputs.findIndex((o, k) => o.id === idOrFile || o.file === idOrFile || String(k + 1) === String(idOrFile));
  if (i < 0) throw new CutError(`output "${idOrFile}" 를 찾지 못했습니다. 있는 출력: ${model.outputs.map((o, k) => `${k + 1}:${o.id || o.file}`).join(', ')}`, { code: 'OUTPUT_REF' });
  return i;
}

/* ---------------- 렌더 ---------------- */
function writeSidecars(dir, sidecars) {
  for (const s of sidecars) {
    if (s.content !== undefined) fs.writeFileSync(path.join(dir, s.name), s.content);
    else fs.copyFileSync(s.copyFrom, path.join(dir, s.name));
  }
}

async function ffmpegJob(args, sidecars, { totalSec, signal, progress, logFile, tmpDir, outFile, cleanup }) {
  fs.mkdirSync(tmpDir, { recursive: true });
  writeSidecars(tmpDir, sidecars);
  const res = await F.runFfmpeg(args, { cwd: tmpDir, totalSec, onProgress: progress, signal, logFile });
  if (res.cancelled) { if (cleanup) cleanup(); throw new CutError('작업이 취소되었습니다. 임시 파일을 정리했습니다.', { code: 'CANCELLED' }); }
  if (res.code !== 0) {
    if (cleanup) cleanup();
    const s = F.summarizeFfmpegError(res.stderr);
    throw new CutError(`렌더 실패: ${s.summary}\n  ffmpeg: ${s.tail}\n  전체 로그: ${logFile}`, { code: 'FFMPEG', logFile, detail: s.tail });
  }
  void outFile;
  return res;
}

/** 최종/프록시 렌더. mode: 'final' | 'proxy' */
async function render(ws, name, opts = {}) {
  const { mode = 'final', signal, progress = () => {}, force = false } = opts;
  const release = ws.acquireRenderLock(`${mode}:${name}`);
  const jobId = Date.now().toString(36);
  const tmpDir = path.join(ws.sub(name, 'tmp'), jobId);
  const logFile = path.join(ws.sub(name, 'logs'), `${mode}-${jobId}.log`);
  let part = null;
  try {
    progress({ percent: 0, message: '준비 중' });
    const { model, ctx, resolved } = await resolveProject(ws, name, { save: true, signal });
    // 에셋은 resolveProject 에서 dry 로 만들었으므로 실제 생성
    const prep = await prepareAssets(ws, name, model, { signal });
    ctx.assets = prep.assets; ctx.slides = prep.slides;
    try { const st = await prepareStabilize(ws, name, model, resolved, { signal }); if (st.reason) ctx.stabFallbackReason = st.reason; } catch (e) { if (e && e.code === 'CANCELLED') throw e; ctx.stabFallbackReason = 'stabilize 준비 실패: ' + (e.message || e) + ' → deshake 로 대체했습니다.'; }
    const oi = pickOutput(model, opts.output);
    const outDef = model.outputs[oi];
    const range = opts.range ?? resolveRange(outDef.range, model, resolved, ctx);

    let finalPath;
    const codecDef = require('../engine/codecs').codecOf(outDef.codec || require('../engine/schema').presets[outDef.preset]?.codec || require('../engine/codecs').codecForExt(outDef.file));
    const ext = codecDef ? codecDef.ext : 'mp4';
    if (mode === 'final') {
      finalPath = ws.safePath(outDef.file);
      if (!finalPath.toLowerCase().endsWith('.' + ext)) throw new CutError(`출력 파일 확장자는 .${ext} 이어야 합니다(codec ${codecDef ? codecDef.key : '?'}): ${outDef.file}`, { code: 'OUTPUT_EXT' });
      if (fs.existsSync(finalPath) && !force) throw new CutError(`이미 있는 파일입니다: ${outDef.file} (덮어쓰려면 --force)`, { code: 'EXISTS' });
    } else {
      finalPath = path.join(ws.sub(name, 'proxy'), `${outDef.id || 'output' + (oi + 1)}${range ? `-${range[0]}-${range[1]}` : ''}.mp4`);
    }
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
    part = codecDef && codecDef.pattern ? finalPath : finalPath.replace(new RegExp('\\.' + ext + '$', 'i'), '.part.' + ext);

    // 음량 정규화는 2패스: 먼저 측정
    const hasLn = !!model.fx.loudnorm;
    let loudMeasure;
    if (hasLn) {
      progress({ percent: 1, message: '음량 측정(1/2)' });
      const m = compile(model, resolved, ctx, { outputIndex: oi, mode, measureLoud: true, range, outFile: part, filterScript: ctx.filterScript, encoders: ctx.encoders, encoder: ctx.encoder });
      const r = await F.runFfmpeg(m.args, { cwd: (fs.mkdirSync(tmpDir + '-m', { recursive: true }), writeSidecars(tmpDir + '-m', m.sidecars), tmpDir + '-m'), signal, logFile: logFile + '.measure' });
      if (r.cancelled) throw new CutError('작업이 취소되었습니다.', { code: 'CANCELLED' });
      const jm = /\{[^{}]*"input_i"[^{}]*\}/s.exec(r.stderr);
      if (r.code !== 0 || !jm) throw new CutError('음량 측정에 실패했습니다: ' + r.stderr.trim().split('\n').slice(-1)[0], { code: 'LOUD_MEASURE' });
      const j = JSON.parse(jm[0]);
      loudMeasure = { input_i: Number(j.input_i), input_tp: Number(j.input_tp), input_lra: Number(j.input_lra), input_thresh: Number(j.input_thresh), target_offset: Number(j.target_offset) };
      fs.rmSync(tmpDir + '-m', { recursive: true, force: true });
    }
    const c = compile(model, resolved, { ...ctx, loudMeasure }, { outputIndex: oi, mode, range, outFile: part, filterScript: ctx.filterScript, encoders: ctx.encoders, encoder: ctx.encoder });
    progress({ percent: 2, message: '인코딩' });
    const cleanup = () => { fs.rmSync(part, { force: true }); fs.rmSync(tmpDir, { recursive: true, force: true }); };
    await ffmpegJob(c.args, c.sidecars, { totalSec: c.outDurationF / model.fps, signal, progress: p => progress({ ...p, message: '인코딩' }), logFile, tmpDir, cleanup });
    if (mode === 'proxy' && fs.existsSync(finalPath)) fs.copyFileSync(finalPath, finalPath.replace(/\.mp4$/i, '.prev.mp4')); // A/B 비교용 이전본
    if (part !== finalPath) { fs.renameSync(part, finalPath); part = null; }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    const info = await A.probe(finalPath);
    const meta = { at: new Date().toISOString(), mode, file: finalPath, output: outDef, range, durationSec: info.duration, width: info.width, height: info.height, fps: info.fps, bytes: info.size, notes: c.notes, lockChanges: resolved.changes, loudMeasure };
    writeJson(path.join(ws.sub(name), `last-${mode}.json`), meta);
    progress({ percent: 100, message: '완료' });
    return { ...meta, relFile: path.relative(ws.root, finalPath), changes: resolved.changes, warnings: resolved.warnings };
  } catch (e) {
    if (part) fs.rmSync(part, { force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true }); fs.rmSync(tmpDir + '-m', { recursive: true, force: true });
    throw e;
  } finally { release(); }
}

/** 편집 결과의 특정 시점 프레임 PNG (같은 컴파일 경로) */
async function frames(ws, name, { at, count = 1, step = 1, output, signal, small = false } = {}) {
  const release = ws.acquireRenderLock('frame:' + name);
  const jobId = Date.now().toString(36);
  const tmpDir = path.join(ws.sub(name, 'tmp'), 'f' + jobId);
  try {
    const { model, ctx, resolved } = await resolveProject(ws, name, { save: false, signal });
    const prep = await prepareAssets(ws, name, model, { signal });
    ctx.assets = prep.assets; ctx.slides = prep.slides;
    try { const st = await prepareStabilize(ws, name, model, resolved, { signal }); if (st.reason) ctx.stabFallbackReason = st.reason; } catch (e) { if (e && e.code === 'CANCELLED') throw e; ctx.stabFallbackReason = 'stabilize 준비 실패: ' + (e.message || e) + ' → deshake 로 대체했습니다.'; }
    const oi = pickOutput(model, output);
    const atSec = at;
    if (atSec < 0 || atSec * model.fps >= resolved.durationF) throw new CutError(`프레임 시점 ${atSec}s 가 편집 영상 길이(${(resolved.durationF / model.fps).toFixed(2)}s) 밖입니다.`, { code: 'RANGE' });
    const dir = ws.sub(name, 'frames', jobId);
    const pattern = path.join(dir, count > 1 ? 'frame_%02d.png' : 'frame.png');
    const c = compile(model, resolved, ctx, { outputIndex: oi, mode: small ? 'frame-proxy' : 'frame', frame: { atSec, count, stepSec: step }, outFile: pattern, filterScript: ctx.filterScript, encoders: ctx.encoders, encoder: ctx.encoder });
    // frame 모드의 -ss 는 출력 옵션이라 모든 필터를 거친 뒤 건너뜀(정확). 길이가 긴 영상에서는 느릴 수 있음.
    await ffmpegJob(c.args, c.sidecars, { totalSec: undefined, signal, progress: () => {}, logFile: path.join(ws.sub(name, 'logs'), `frame-${jobId}.log`), tmpDir, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.png')).sort().map(f => path.join(dir, f));
    if (!files.length) throw new CutError('프레임이 만들어지지 않았습니다(시점이 영상 밖일 수 있습니다).', { code: 'FRAME_EMPTY' });
    return { files, at: atSec, width: c.width, height: c.height };
  } finally { release(); }
}

module.exports = { captionFont, loadProject, analyze, probeAll, loadAnalysis, buildContext, resolveProject, plan, render, frames, prepareAssets, prepareStabilize, captureHtml, pickOutput, errorsToCut, analysisDir, readJson, writeJson, loadFillers, findBrowser, presets };
