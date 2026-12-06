'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Workspace } = require('./workspace');
const { COMMANDS } = require('./api');
const { ChatStore } = require('./chat-store');
const PL = require('./pipeline');
const { CutError } = require('../engine/errors');
const S = require('../engine/schema');
const N = require('./nodeops');
const C = require('./caps');
const ED = require('./editor');
const TH = require('./thumbs');
const Tx = require('./transcribe');
const CODECS = require('../engine/codecs');
const { ROOT } = require('./ffmpeg');
const pkg = require('../package.json');

const MAX_BODY = 2 * 1024 * 1024;
const UI_DIR = path.join(ROOT, 'ui');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

class Bus extends EventEmitter {
  constructor() { super(); this.seq = 0; this.ring = []; this.setMaxListeners(100); }
  publish(type, data) { const e = { id: ++this.seq, type, data }; this.ring.push(e); if (this.ring.length > 300) this.ring.shift(); this.emit('event', e); return e; }
}

function errJson(e) {
  if (e instanceof CutError) return { error: e.message, code: e.code, hint: e.hint, line: e.line, candidates: e.candidates };
  return { error: '내부 오류: ' + (e && e.message), code: 'INTERNAL' };
}

function createServer({ root, port = 0, host = '127.0.0.1', quiet = false }) {
  const ws = new Workspace(root);
  const bus = new Bus();
  const chat = new ChatStore(ws.root);
  const token = crypto.randomBytes(24).toString('hex');
  const jobs = new Map();
  let boundPort = 0;
  let running = null; // 동시 실행 상한 1(프로세스 내)

  chat.on('message', m => bus.publish('chat', m));
  chat.on('presence', () => bus.publish('ai-status', { connected: chat.aiConnected() }));

  /* ---- 파일 감시 ---- */
  const timers = new Map();
  let watcher = null;
  try {
    watcher = fs.watch(ws.root, { persistent: false }, (ev, fn) => {
      if (!fn || !fn.endsWith('.cut.html')) return;
      clearTimeout(timers.get(fn));
      timers.set(fn, setTimeout(() => { timers.delete(fn); try { bus.publish('file', { project: fn.slice(0, -'.cut.html'.length), mtime: fs.statSync(path.join(ws.root, fn)).mtimeMs }); } catch (_) { bus.publish('file', { project: fn.slice(0, -'.cut.html'.length), deleted: true }); } }, 120));
    });
  } catch (_) { /* 감시 불가 환경: 새로고침으로 대체 */ }

  /* ---- 잡 ---- */
  function startJob(name, args, hooks = {}) {
    const spec = COMMANDS[name];
    const id = crypto.randomBytes(5).toString('hex');
    const ac = new AbortController();
    const job = { id, command: name, args: { ...args, stdin: undefined }, status: 'running', progress: { percent: 0, message: '시작' }, startedAt: Date.now(), ac };
    jobs.set(id, job);
    if (hooks.onStart) { try { hooks.onStart(publicJob(job)); } catch (_) { /* */ } }
    const emit = () => { bus.publish('job', publicJob(job)); if (hooks.onProgress) { try { hooks.onProgress(publicJob(job)); } catch (_) { /* */ } } };
    const ctx = { ws, signal: ac.signal, progress: p => { job.progress = { ...job.progress, ...p }; emit(); }, log: m => bus.publish('job-log', { id, message: m }) };
    emit();
    (async () => {
      try {
        job.result = await spec.run(ctx, args);
        job.status = 'done'; job.progress = { percent: 100, message: '완료' };
      } catch (e) {
        job.status = e && e.code === 'CANCELLED' ? 'cancelled' : 'error'; job.error = errJson(e);
        if (job.status === 'error' && !(e instanceof CutError)) console.error(e);
      } finally { job.endedAt = Date.now(); if (running === id) running = null; emit(); announce(job); if (hooks.onDone) { try { hooks.onDone(publicJob(job)); } catch (_) { /* */ } } }
    })();
    return job;
  }
  function announce(job) {
    const proj = job.args && job.args.project;
    if (job.status === 'done') {
      const r = job.result || {};
      const extra = job.command === 'review' ? ` 오류 ${r.errors} / 경고 ${r.warnings}` : job.command === 'auto' ? ` (${r.status})` : r.relFile ? ` → ${r.relFile}` : '';
      chat.append({ from: 'system', kind: 'event', project: proj || null, text: `✔ ${job.command}${proj ? ' ' + proj : ''} 완료${extra}` });
    } else if (job.status === 'error') chat.append({ from: 'system', kind: 'event', project: proj || null, text: `✘ ${job.command}${proj ? ' ' + proj : ''} 실패: ${job.error.error}` });
    else if (job.status === 'cancelled') chat.append({ from: 'system', kind: 'event', project: proj || null, text: `■ ${job.command} 취소됨` });
  }
  const publicJob = j => ({ id: j.id, command: j.command, project: j.args && j.args.project, status: j.status, progress: j.progress, result: j.status === 'done' ? slim(j.result) : undefined, error: j.error, startedAt: j.startedAt, endedAt: j.endedAt });
  const slim = r => { try { const s = JSON.stringify(r); return s.length > 200000 ? { truncated: true } : r; } catch (_) { return undefined; } };

  /* ---- 인증/보안 ---- */
  const hostOk = h => { if (!h) return false; const m = /^(127\.0\.0\.1|localhost|\[::1\]):(\d+)$/.exec(h); return !!m && Number(m[2]) === boundPort; };
  const originOk = o => { if (!o) return true; try { const u = new URL(o); return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && Number(u.port) === boundPort; } catch (_) { return false; } };
  const tokenOk = (req, url) => { const t = req.headers['x-tray-token'] || url.searchParams.get('t'); if (!t || typeof t !== 'string' || t.length !== token.length) return false; return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(token)); };

  const send = (res, code, body, headers = {}) => { const s = typeof body === 'string' ? body : JSON.stringify(body); res.writeHead(code, { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }); res.end(s); };

  async function readBody(req) {
    const ct = String(req.headers['content-type'] || '');
    if (!/^application\/json\b/i.test(ct)) throw Object.assign(new Error('Content-Type 은 application/json 이어야 합니다.'), { status: 415 });
    let n = 0; const chunks = [];
    for await (const c of req) { n += c.length; if (n > MAX_BODY) throw Object.assign(new Error('요청이 너무 큽니다(2MB 상한).'), { status: 413 }); chunks.push(c); }
    if (!n) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { throw Object.assign(new Error('JSON 형식이 올바르지 않습니다.'), { status: 400 }); }
  }

  function serveFile(req, res, file, ctype) {
    let st; try { st = fs.statSync(file); } catch (_) { return send(res, 404, { error: '파일 없음' }); }
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    const h = { 'Content-Type': ctype || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (range) {
      let a = range[1] === '' ? st.size - Number(range[2]) : Number(range[1]); let b = range[1] === '' || range[2] === '' ? st.size - 1 : Number(range[2]);
      if (!(a >= 0 && a <= b && a < st.size)) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      b = Math.min(b, st.size - 1);
      res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Content-Length': b - a + 1 });
      fs.createReadStream(file, { start: a, end: b }).pipe(res);
    } else { res.writeHead(200, { ...h, 'Content-Length': st.size }); fs.createReadStream(file).pipe(res); }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (!hostOk(req.headers.host)) return send(res, 403, { error: '허용되지 않은 Host 입니다.' });
      if (!originOk(req.headers.origin)) return send(res, 403, { error: '허용되지 않은 Origin 입니다.' });
      const p = url.pathname;

      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        const html = fs.readFileSync(path.join(UI_DIR, 'index.html'), 'utf8').replace('__TOKEN__', token);
        return send(res, 200, html, { 'Content-Type': MIME['.html'], 'Content-Security-Policy': "default-src 'self'; media-src 'self'; img-src 'self' data:; connect-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" });
      }
      if (req.method === 'GET' && /^\/ui\/[\w.-]+$/.test(p)) return serveFile(req, res, path.join(UI_DIR, path.basename(p)));
      if (p === '/api/health') return send(res, 200, { ok: true, app: 'tray-cut', version: pkg.version, root: ws.root, pid: process.pid });

      if (!tokenOk(req, url)) return send(res, 401, { error: '인증 토큰이 없거나 올바르지 않습니다.' });
      if (req.method === 'POST') { /* 본문은 각 라우트에서 */ } else if (req.method !== 'GET') return send(res, 405, { error: '허용되지 않은 메서드' });

      /* ---- SSE ---- */
      if (p === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        const write = e => res.write(`id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`);
        res.write(`retry: 1500\n\n`);
        const last = Number(req.headers['last-event-id'] || url.searchParams.get('last') || 0);
        write({ id: 0, type: 'hello', data: { root: ws.root, aiConnected: chat.aiConnected(), lastChatId: chat.seq } });
        if (last) for (const e of bus.ring) if (e.id > last) write(e);
        const on = e => write(e); bus.on('event', on);
        const ka = setInterval(() => res.write(': ka\n\n'), 15000);
        req.on('close', () => { bus.off('event', on); clearInterval(ka); });
        return;
      }

      /* ---- 프로젝트 ---- */
      if (req.method === 'GET' && p === '/api/projects') return send(res, 200, { projects: ws.list(), root: ws.root });
      let m;
      if (req.method === 'GET' && p === '/api/capabilities') {
        const caps = await C.ffmpegCaps();
        const asr = Tx.asrStatus(Tx.DEFAULT_MODEL); const asrSmall = Tx.asrStatus('small');
        const chrome = PL.findBrowser();
        return send(res, 200, {
          ffmpeg: { path: caps.path, version: caps.version, filters: { vidstab: !!(caps.filters.vidstabdetect && caps.filters.vidstabtransform), libass: !!caps.filters.ass, drawtext: !!caps.filters.drawtext }, encoders: { libx264: !!caps.encoders.libx264, libx265: !!caps.encoders.libx265, nvenc: !!caps.encoders.h264_nvenc, hevcNvenc: !!caps.encoders.hevc_nvenc, qsv: !!caps.encoders.h264_qsv, vaapi: !!caps.encoders.h264_vaapi, videotoolbox: !!caps.encoders.h264_videotoolbox }, filterScript: caps.filterScript },
          whisper: { available: !!(asr.binary && asr.model), binary: !!asr.binary, model: asr.model || null, engine: 'whisper.cpp', version: asr.binary ? await Tx.whisperVersion(asr.binary) : null, models: { base: !!asr.model, small: !!asrSmall.model } },
          chrome: { available: !!chrome, path: chrome || null },
          codecs: Object.fromEntries(Object.entries(CODECS.CODECS).map(([k, c]) => {
            const a = CODECS.codecAvailable({ key: k, ...c }, caps.encoders);
            return [k, { label: c.label, kind: c.kind, container: c.container, ext: c.ext, available: a.ok, reason: a.ok ? undefined : a.reason, quality: c.quality, note: c.note, hw: c.hw || [] }];
          }))
        });
      }
      /* ---- 편집 UI 모델 ---- */
      if (req.method === 'GET' && (m = /^\/api\/cut\/([^/]+)$/.exec(p))) {
        const name = decodeURIComponent(m[1]); const src = ws.read(name);
        const validation = S.validate(src, { fileCheck: f => ws.fileCheck(f) });
        let model = null; let summary = null; let output = null; let planError = null; let resolved = null;
        try {
          const pl = await PL.plan(ws, name, {});
          model = pl.model; resolved = pl.resolved; summary = pl.summary; output = { width: pl.compiled.width, height: pl.compiled.height, fps: pl.compiled.fps };
        } catch (e) { planError = errJson(e); try { model = PL.loadProject(ws, name).model; } catch (_) { model = null; } }
        const probes = {};
        try { for (const mm of Object.values(model ? model.media : {})) { const j = PL.readJson(path.join(ws.stateRoot, name, 'analysis', mm.id, 'probe.json')); if (j) probes[mm.id] = j; } } catch (_) { /* */ }
        const out = { name, source: src, validation, summary, output, planError };
        if (model) out.model = ED.buildEditorModel(src, model, { resolved, probes, name });
        const analysis = {};
        try {
          for (const mm of Object.values(model ? model.media : {})) {
            const d = path.join(ws.stateRoot, name, 'analysis', mm.id);
            analysis[mm.id] = { loudness: PL.readJson(path.join(d, 'loudness.json')), silences: (PL.readJson(path.join(d, 'silences.json')) || {}).silences || null, scenes: (PL.readJson(path.join(d, 'scenes.json')) || {}).times || null, transcript: !!PL.readJson(path.join(d, 'transcript.json')) };
          }
        } catch (_) { /* */ }
        out.analysis = analysis;
        const sd = path.join(ws.stateRoot, name);
        const pj = PL.readJson(path.join(sd, 'last-proxy.json'));
        out.proxy = pj && { at: pj.at, hasPrev: fs.existsSync(pj.file.replace(/\.mp4$/i, '.prev.mp4')), duration: pj.durationSec, width: pj.width, height: pj.height };
        const fj = PL.readJson(path.join(sd, 'last-final.json')); out.final = fj && { at: fj.at, file: path.relative(ws.root, fj.file), duration: fj.durationSec, width: fj.width, height: fj.height, bytes: fj.bytes };
        out.review = PL.readJson(path.join(sd, 'review.json'));
        return send(res, 200, out);
      }
      /* ---- 편집 소스 저장(검증 후 원자적, 오류가 늘면 409) ---- */
      if (req.method === 'POST' && (m = /^\/api\/cut\/([^/]+)\/save$/.exec(p))) {
        const name = decodeURIComponent(m[1]);
        const body = await readBody(req);
        if (typeof body.source !== 'string') return send(res, 400, { error: 'source(문자열) 가 필요합니다.' });
        const before = S.validate(ws.read(name), { fileCheck: f => ws.fileCheck(f) });
        const after = S.validate(body.source, { fileCheck: f => ws.fileCheck(f) });
        if (after.errors.length > before.errors.length) {
          const fresh = after.errors.filter(e => !before.errors.some(b => b.message === e.message));
          return send(res, 409, { error: `이 수정은 오류를 ${before.errors.length}개 → ${after.errors.length}개로 늘립니다. 저장하지 않았습니다.`, code: 'WOULD_ADD_ERRORS', errors: after.errors, fresh });
        }
        const w = ws.write(name, body.source, { reason: 'ui-save' });
        let model = null; let summary = null; let planError = null;
        try { const pl = await PL.plan(ws, name, {}); model = ED.buildEditorModel(body.source, pl.model, { resolved: pl.resolved, name }); summary = pl.summary; }
        catch (e) { planError = errJson(e); }
        bus.publish('file', { project: name, mtime: Date.now(), by: 'ui' });
        return send(res, 200, { ok: true, model, validation: { errors: w.errors, warnings: w.warnings }, summary, planError });
      }
      if (req.method === 'GET' && (m = /^\/api\/waveform\/([^/]+)$/.exec(p))) {
        const name = decodeURIComponent(m[1]); const model = PL.loadProject(ws, name).model;
        const r = await TH.waveform(ws, name, model, { src: url.searchParams.get('src'), buckets: url.searchParams.get('buckets'), from: url.searchParams.get('from'), to: url.searchParams.get('to') });
        return send(res, 200, r);
      }
      if (req.method === 'GET' && (m = /^\/api\/frames\/([^/]+)$/.exec(p))) {
        const name = decodeURIComponent(m[1]); const model = PL.loadProject(ws, name).model;
        const r = await TH.frameFile(ws, name, model, { src: url.searchParams.get('src'), at: url.searchParams.get('at'), w: url.searchParams.get('w'), h: url.searchParams.get('h') });
        const st = fs.statSync(r.file);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=300', 'X-Frame-At': String(r.at), 'X-Frame-Width': String(r.width), 'Content-Length': st.size });
        return fs.createReadStream(r.file).pipe(res);
      }
      if (req.method === 'POST' && p === '/api/reveal') {
        const body = await readBody(req);
        const name = body.project; if (!name) return send(res, 400, { error: 'project 가 필요합니다.' });
        ws.checkName(name);
        const dir = body.file ? path.dirname(ws.safePath(body.file, { mustExist: true })) : ws.root;
        const { spawn } = require('child_process');
        const cmd = process.platform === 'win32' ? ['explorer', [dir]] : process.platform === 'darwin' ? ['open', [dir]] : ['xdg-open', [dir]];
        try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true, shell: false }).on('error', () => { }).unref(); return send(res, 200, { ok: true, dir }); }
        catch (e) { return send(res, 500, { error: '폴더를 열 수 없습니다: ' + e.message }); }
      }
      if (req.method === 'GET' && (m = /^\/media\/([^/]+)\/(proxy|prev|final)\.mp4$/.exec(p))) {
        const name = decodeURIComponent(m[1]); const kind = m[2]; ws.checkName(name);
        const meta = PL.readJson(path.join(ws.stateRoot, name, kind === 'final' ? 'last-final.json' : 'last-proxy.json'));
        if (!meta) return send(res, 404, { error: '렌더 결과가 없습니다.' });
        let f = meta.file; if (kind === 'prev') f = f.replace(/\.mp4$/i, '.prev.mp4');
        const rel = path.relative(ws.root, f); if (rel.startsWith('..')) return send(res, 403, { error: '허용되지 않은 경로' });
        return serveFile(req, res, f, 'video/mp4');
      }
      if (req.method === 'GET' && p === '/media/file') {
        const rel = url.searchParams.get('path') || ''; const abs = ws.safePath(rel, { mustExist: true });
        const inState = path.relative(ws.stateRoot, abs); if (inState.startsWith('..') || !/\.(png|jpe?g)$/i.test(abs)) return send(res, 403, { error: '.tray-cut 안의 이미지(png/jpg)만 제공합니다.' });
        return serveFile(req, res, abs);
      }

      /* ---- 받아쓰기 (whisper.cpp) ---- */
      if (req.method === 'GET' && p === '/api/transcribe/status') {
        const models = {};
        for (const m of ['base', 'small']) { const s = Tx.asrStatus(m); models[m] = { ready: s.ready, model: s.model, binary: s.binary, missing: s.missing }; }
        return send(res, 200, { models, defaultModel: Tx.DEFAULT_MODEL, defaultLang: Tx.DEFAULT_LANG, chunkSec: Tx.DEFAULT_CHUNK_SEC, modelsDir: Tx.modelDirs()[0] });
      }
      if (req.method === 'GET' && p === '/api/transcribe') {
        const project = url.searchParams.get('project'); if (!project) return send(res, 400, { error: 'project 가 필요합니다.' });
        try { return send(res, 200, await COMMANDS['transcribe get'].run({ ws }, { project, media: url.searchParams.get('media') || undefined })); }
        catch (e) { return send(res, e instanceof CutError ? 400 : 500, errJson(e)); }
      }
      if (req.method === 'POST' && p === '/api/transcribe/save') {
        const body = await readBody(req);
        if (!body.project) return send(res, 400, { error: 'project 가 필요합니다.' });
        if (!Array.isArray(body.cues) && typeof body.srt !== 'string') return send(res, 400, { error: 'cues(배열) 또는 srt(문자열) 가 필요합니다.' });
        try {
          const args = { project: body.project, media: body.media, lang: body.lang, cues: Array.isArray(body.cues) ? JSON.stringify(body.cues) : undefined, srt: typeof body.srt === 'string' ? body.srt : undefined, apply: !!body.apply, style: body.style };
          const out = await COMMANDS['transcribe save'].run({ ws }, args);
          if (body.apply) bus.publish('file', { project: body.project, mtime: Date.now(), by: 'ui' });
          return send(res, 200, out);
        } catch (e) { return send(res, e instanceof CutError ? 400 : 500, errJson(e)); }
      }
      if (req.method === 'POST' && p === '/api/transcribe') {
        const body = await readBody(req);
        if (!body.project) return send(res, 400, { error: 'project 가 필요합니다.' });
        if (running && jobs.get(running) && jobs.get(running).status === 'running') return send(res, 409, { error: '다른 작업이 실행 중입니다(동시 실행 상한 1).', code: 'BUSY', job: publicJob(jobs.get(running)) });
        const args = {
          project: body.project, media: body.media, lang: body.lang || Tx.DEFAULT_LANG, model: body.model || Tx.DEFAULT_MODEL,
          chunk: body.chunkSec !== undefined ? Number(body.chunkSec) : undefined, apply: !!body.apply, style: body.style
        };
        /* SSE 로 진행률을 직접 받는 모드(POST + text/event-stream) */
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
          let closed = false;
          const w = (ev, data) => { if (!closed) { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch (_) { closed = true; } } };
          let job = null;
          job = startJob('transcribe', args, {
            onStart: j => w('start', { id: j.id, command: 'transcribe', project: args.project }),
            onProgress: j => w('progress', { id: j.id, status: j.status, progress: j.progress }),
            onDone: j => { if (!closed) { w('done', j); res.end(); closed = true; } }
          });
          running = job.id;
          req.on('close', () => { if (!closed && job.status === 'running') job.ac.abort(); closed = true; });
          return;
        }
        const job = startJob('transcribe', args); running = job.id;
        return send(res, 202, { job: publicJob(job) });
      }

      /* ---- 명령 ---- */
      if (req.method === 'POST' && (m = /^\/api\/cmd\/(.+)$/.exec(p))) {
        const name = decodeURIComponent(m[1]).replace(/\./g, ' ');
        const spec = COMMANDS[name];
        if (!spec) return send(res, 404, { error: `알 수 없는 명령 "${name}"`, candidates: Object.keys(COMMANDS) });
        if (name === 'write' || true) { /* 모든 명령은 JSON args */ }
        const body = await readBody(req); const args = body.args || {};
        if (spec.long) {
          if (running && jobs.get(running) && jobs.get(running).status === 'running') return send(res, 409, { error: '다른 작업이 실행 중입니다(동시 실행 상한 1).', code: 'BUSY', job: publicJob(jobs.get(running)) });
          const job = startJob(name, args); running = job.id;
          return send(res, 202, { job: publicJob(job) });
        }
        try {
          const result = await spec.run({ ws, signal: undefined, progress() {}, log() {} }, args);
          if (name === 'note add' && args.project) chat.append({ from: 'system', kind: 'event', project: args.project, text: `📝 메모 추가 [${args.at || '-'}] ${args.text}` });
          return send(res, 200, { result });
        } catch (e) { return send(res, e instanceof CutError ? 400 : 500, errJson(e)); }
      }
      if (req.method === 'GET' && (m = /^\/api\/jobs\/([\w]+)$/.exec(p))) { const j = jobs.get(m[1]); return j ? send(res, 200, publicJob(j)) : send(res, 404, { error: '작업 없음' }); }
      if (req.method === 'GET' && p === '/api/jobs') return send(res, 200, { jobs: [...jobs.values()].map(publicJob).slice(-20) });
      if (req.method === 'POST' && (m = /^\/api\/jobs\/([\w]+)\/cancel$/.exec(p))) { await readBody(req); const j = jobs.get(m[1]); if (!j) return send(res, 404, { error: '작업 없음' }); if (j.status === 'running') j.ac.abort(); return send(res, 200, { ok: true }); }
      if (req.method === 'POST' && p === '/api/cancel') { await readBody(req); let n = 0; for (const j of jobs.values()) if (j.status === 'running') { j.ac.abort(); n++; } return send(res, 200, { cancelled: n }); }

      /* ---- 채팅 ---- */
      if (req.method === 'GET' && p === '/api/chat/log') { const since = Number(url.searchParams.get('since') || 0); return send(res, 200, { messages: chat.since(since, { limit: Number(url.searchParams.get('limit') || 100) }), lastId: chat.seq, aiConnected: chat.aiConnected() }); }
      if (req.method === 'GET' && p === '/api/chat/status') return send(res, 200, { aiConnected: chat.aiConnected(), lastId: chat.seq, root: ws.root });
      if (req.method === 'POST' && p === '/api/chat/send') {
        const b = await readBody(req);
        try { const msg = chat.append({ from: b.from || 'human', kind: b.kind || 'chat', project: b.project || null, text: b.text }); return send(res, 200, { message: msg, aiConnected: chat.aiConnected() }); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (req.method === 'POST' && p === '/api/chat/presence') { await readBody(req); chat.lastAiSeen = Date.now(); chat.emit('presence'); return send(res, 200, { aiConnected: chat.aiConnected() }); }
      if (req.method === 'GET' && p === '/api/chat/wait') {
        const since = Number(url.searchParams.get('since') || 0); const timeoutMs = Math.min(55000, Math.max(1000, Number(url.searchParams.get('timeout') || 25) * 1000));
        const from = url.searchParams.get('from') || undefined; const role = url.searchParams.get('role') || undefined;
        const ac = new AbortController(); req.on('close', () => ac.abort());
        const r = await chat.wait(since, { from, timeoutMs, role, signal: ac.signal });
        if (res.writableEnded || res.destroyed) return;
        return send(res, 200, { ...r, lastId: chat.seq, aiConnected: chat.aiConnected() });
      }
      return send(res, 404, { error: '없는 경로' });
    } catch (e) {
      if (e && e.status) return send(res, e.status, { error: e.message });
      if (e instanceof CutError) return send(res, 400, errJson(e));
      console.error(e); return send(res, 500, errJson(e));
    }
  });

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        boundPort = server.address().port;
        const info = { port: boundPort, pid: process.pid, token, root: ws.root, startedAt: new Date().toISOString(), url: `http://127.0.0.1:${boundPort}/` };
        fs.mkdirSync(ws.stateRoot, { recursive: true });
        fs.writeFileSync(path.join(ws.stateRoot, 'server.json'), JSON.stringify(info), { mode: 0o600 });
        resolve(info);
      });
    });
  }
  function close() {
    try { fs.unlinkSync(path.join(ws.stateRoot, 'server.json')); } catch (_) { /* */ }
    if (watcher) watcher.close();
    for (const j of jobs.values()) if (j.status === 'running') j.ac.abort();
    server.closeAllConnections && server.closeAllConnections();
    return new Promise(r => server.close(() => r()));
  }
  return { server, listen, close, ws, chat, bus, jobs, token: () => token };
}

module.exports = { createServer };
