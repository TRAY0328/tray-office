'use strict';
/* 받아쓰기 HTTP API 테스트: 상태 · 진행률 SSE · 작업(폴링) · 자막 저장/적용 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { test, sec, assert, tmpdir } = require('./harness');
const F = require('../server/ffmpeg');
const { createServer } = require('../server/http');
const Tx = require('../server/transcribe');

const HAS_FF = !!(F.findBinary('ffmpeg') && F.findBinary('ffprobe'));
const ST = Tx.asrStatus(Tx.DEFAULT_MODEL);
const skip = !HAS_FF ? 'ffmpeg 없음' : !ST.ready ? `whisper 준비 안 됨(${ST.missing.join(', ')})` : undefined;
const T = (name, fn) => test(name, fn, { skip });

const FIX = path.join(__dirname, 'fixtures');
const W = tmpdir('asr-srv-');
fs.mkdirSync(path.join(W, 'raw'), { recursive: true });
const SRC = `<cut title="cap" size="640x360" fps="30" preset="youtube-1080p">
  <media id="voice" src="raw/speech.mp4"/>
  <timeline><track id="V1" type="video"><clip src="voice"/></track></timeline>
  <output id="main" file="out/cap.mp4" preset="youtube-1080p"/>
</cut>`;
fs.writeFileSync(path.join(W, 'cap.cut.html'), SRC);
let S, info;

function rq(method, p, body, { stream = false } = {}) {
  const data = body !== undefined ? JSON.stringify(body) : null;
  return new Promise((resolve, reject) => {
    const h = { Host: `127.0.0.1:${info.port}`, 'X-Tray-Token': info.token };
    if (data !== null) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const req = http.request({ host: '127.0.0.1', port: info.port, path: p, method, headers: h }, res => {
      if (stream) {
        const events = []; let buf = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          buf += chunk; let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, i); buf = buf.slice(i + 2);
            let ev = 'message', d = '';
            for (const line of frame.split('\n')) { if (line.startsWith('event:')) ev = line.slice(6).trim(); else if (line.startsWith('data:')) d += line.slice(5).trim(); }
            if (d) { try { events.push({ ev, data: JSON.parse(d) }); } catch (_) { /* */ } }
          }
        });
        res.on('end', () => resolve({ status: res.statusCode, events }));
        return;
      }
      const chunks = []; res.on('data', d => chunks.push(d));
      res.on('end', () => { const b = Buffer.concat(chunks); let json = null; try { json = JSON.parse(b.toString('utf8')); } catch (_) { /* */ } resolve({ status: res.statusCode, json, buf: b }); });
    });
    req.on('error', reject); if (data !== null) req.write(data); req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 120000, step = 150) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('시간 초과'); await sleep(step); } }

sec('받아쓰기 API: 상태 · 진행률 SSE · 저장/적용');
test('GET /api/transcribe/status: base/small 준비 상태와 기본값', async () => {
  if (HAS_FF) {
    await F.run(F.requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=10.1',
      '-i', path.join(FIX, 'ko-short.wav'), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(W, 'raw', 'speech.mp4')]);
    S = createServer({ root: W, quiet: true }); info = await S.listen();
  }
  const r = await rq('GET', '/api/transcribe/status');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.defaultModel, 'base');
  assert.ok(r.json.models.base && 'ready' in r.json.models.base);
  if (ST.ready) assert.strictEqual(r.json.models.base.ready, true);
});
T('POST /api/transcribe (stream): 진행률 SSE(start→progress…→done)와 자막 결과', async () => {
  const r = await rq('POST', '/api/transcribe', { project: 'cap', media: 'voice', lang: 'ko', model: Tx.DEFAULT_MODEL, stream: true }, { stream: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.events));
  const evs = r.events.map(e => e.ev);
  assert.ok(evs[0] === 'start', evs.join(','));
  assert.ok(evs.includes('done'), evs.join(','));
  const prog = r.events.filter(e => e.ev === 'progress');
  assert.ok(prog.length >= 3, `진행 이벤트 ${prog.length}`);
  const pcts = prog.map(p => p.data.progress.percent);
  assert.ok(pcts[pcts.length - 1] >= 0 && Math.max(...pcts) >= 90, `퍼센트 ${pcts.join(',')}`);
  assert.ok(prog.some(p => /받아쓰기/.test(p.data.progress.message || '')), '진행 메시지');
  const done = r.events.find(e => e.ev === 'done').data;
  assert.strictEqual(done.status, 'done', JSON.stringify(done.error));
  assert.ok(done.result.cueList.length >= 2, `큐 ${done.result.cueList.length}`);
  assert.strictEqual(done.result.language, 'ko');
  assert.ok(fs.existsSync(path.join(W, done.result.srtFile)), done.result.srtFile);
  assert.match(fs.readFileSync(path.join(W, done.result.srtFile), 'utf8'), /-->/, 'SRT 형식');
  assert.ok(fs.existsSync(path.join(W, '.tray-cut', 'cap', 'analysis', 'voice', 'transcript.json')));
  assert.ok(fs.existsSync(path.join(W, '.tray-cut', 'cap', 'analysis', 'voice', 'transcript.vtt')));
});
T('POST /api/transcribe (job): 202 + /api/jobs 폴링으로 완료, GET 으로 큐 조회', async () => {
  const r = await rq('POST', '/api/transcribe', { project: 'cap', media: 'voice', lang: 'ko', model: Tx.DEFAULT_MODEL });
  assert.strictEqual(r.status, 202, JSON.stringify(r.json));
  const id = r.json.job.id;
  const done = await until(async () => { const j = await rq('GET', '/api/jobs/' + id); return j.json.status !== 'running' ? j.json : null; });
  assert.strictEqual(done.status, 'done', JSON.stringify(done.error));
  const g = await rq('GET', '/api/transcribe?project=cap&media=voice');
  assert.strictEqual(g.status, 200);
  assert.strictEqual(g.json.available, true);
  assert.ok(g.json.cues.length >= 2);
  assert.match(g.json.srt, /-->/);
});
T('POST /api/transcribe/save: 수정한 큐를 SRT 로 저장하고 <captions srt> 로 프로젝트에 적용', async () => {
  const g = await rq('GET', '/api/transcribe?project=cap&media=voice');
  const cues = g.json.cues.map(c => ({ start: c.start, end: c.end, text: c.text }));
  cues[0].text = '안녕하세요? (수정됨)';
  const s = await rq('POST', '/api/transcribe/save', { project: 'cap', media: 'voice', lang: 'ko', cues, apply: true, style: 'youtube-bold' });
  assert.strictEqual(s.status, 200, JSON.stringify(s.json));
  assert.strictEqual(s.json.applied.errors, 0);
  const srt = fs.readFileSync(path.join(W, s.json.srtFile), 'utf8');
  assert.match(srt, /\(수정됨\)/);
  const src = fs.readFileSync(path.join(W, 'cap.cut.html'), 'utf8');
  assert.match(src, /<captions srt="captions\/cap\.voice\.ko\.srt" style="youtube-bold"\/>/, src);
  assert.doesNotMatch(src, /<captions[^>]*from=/, 'from 속성은 제거');
  const v = await rq('POST', '/api/cmd/validate', { args: { project: 'cap' } });
  assert.strictEqual(v.json.result.ok, true, JSON.stringify(v.json.result && v.json.result.errors));
  const back = await rq('GET', '/api/transcribe?project=cap&media=voice');
  assert.strictEqual(back.json.edited, true);
  assert.match(back.json.srt, /\(수정됨\)/);
});
test('받아쓰기 API 는 토큰 없이 거부(401)', async () => {
  const data = JSON.stringify({ project: 'cap', media: 'voice' });
  const r = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: info.port, path: '/api/transcribe', method: 'POST', headers: { Host: `127.0.0.1:${info.port}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      const ch = []; res.on('data', d => ch.push(d)); res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', reject); req.write(data); req.end();
  });
  assert.strictEqual(r.status, 401);
  if (S) await S.close();
});
