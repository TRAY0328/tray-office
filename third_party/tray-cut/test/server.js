'use strict';
// HTTP 서버 · 채팅 · CLI · MCP · 에이전트 브리지 테스트 (실제 서버/프로세스 사용, 목업 없음)
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { test, sec, assert, tmpdir } = require('./harness');
const F = require('../server/ffmpeg');
const { createServer } = require('../server/http');
const CC = require('../server/chat-client');
const { makeVideo } = require('../server/synth');

const BIN = path.join(__dirname, '..', 'bin', 'tray-cut.js');
const HAS_FF = !!(F.findBinary('ffmpeg') && F.findBinary('ffprobe'));
const needFF = HAS_FF ? undefined : 'ffmpeg 없음';
const TF = (name, fn) => test(name, fn, { skip: needFF });

const W = tmpdir('srv-');
fs.mkdirSync(path.join(W, 'raw'), { recursive: true });
const SRC = `<cut title="t" size="640x360" fps="30" preset="youtube-1080p"><media id="main" src="raw/main.mp4"/><timeline><track id="V1" type="video"><clip src="main" in="0" out="4"/></track></timeline><output id="main" file="out/t.mp4" preset="youtube-1080p"/></cut>`;
fs.writeFileSync(path.join(W, 't.cut.html'), SRC);
let S, info;

/** 헤더를 마음대로 지정할 수 있는 저수준 요청 */
function rq(method, p, { body, headers = {}, token = true, host, raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : null;
    const h = { Host: host || `127.0.0.1:${info.port}`, ...headers };
    if (token === true) h['X-Tray-Token'] = info.token; else if (token) h['X-Tray-Token'] = token;
    if (data !== null) { h['Content-Length'] = Buffer.byteLength(data); if (!h['Content-Type'] && headers['Content-Type'] !== null) h['Content-Type'] = 'application/json'; }
    const req = http.request({ host: '127.0.0.1', port: info.port, path: p, method, headers: h }, res => {
      const chunks = []; res.on('data', d => chunks.push(d));
      res.on('end', () => { const buf = Buffer.concat(chunks); let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch (_) { /* */ } resolve({ status: res.statusCode, headers: res.headers, json, buf }); });
    });
    req.on('error', reject); if (data !== null) req.write(data); req.end();
  });
}
const cmd = (name, args) => rq('POST', `/api/cmd/${name.replace(/ /g, '.')}`, { body: { args } });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 20000, step = 100) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('시간 초과'); await sleep(step); } }

/** CLI 를 실제 프로세스로 실행 */
function cli(args, { input, cwd = W, env = {}, timeout = 60000 } = {}) {
  return new Promise(resolve => {
    const c = spawn(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, NO_COLOR: '1', TRAY_CUT_DIR: '', ...env }, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    let out = '', err = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
    const t = setTimeout(() => c.kill('SIGKILL'), timeout);
    c.on('close', code => { clearTimeout(t); resolve({ code, out, err }); });
    if (input !== undefined) c.stdin.end(input); else c.stdin.end();
  });
}

sec('서버 기동 · 보안 (T6)');
test('서버 기동: 127.0.0.1 에만 바인딩, server.json 은 토큰 포함', async () => {
  if (HAS_FF) await makeVideo({ file: path.join(W, 'raw', 'main.mp4'), dur: 12 });
  S = createServer({ root: W, quiet: true }); info = await S.listen();
  assert.ok(info.port > 0 && info.token.length >= 32);
  assert.strictEqual(S.server.address().address, '127.0.0.1');
  assert.ok(fs.existsSync(path.join(W, '.tray-cut', 'server.json')));
});
test('토큰 없음/틀림 → 401, 헬스체크만 공개', async () => {
  assert.strictEqual((await rq('GET', '/api/projects', { token: false })).status, 401);
  assert.strictEqual((await rq('GET', '/api/projects', { token: 'x'.repeat(48) })).status, 401);
  assert.strictEqual((await rq('GET', '/api/projects', { token: 'short' })).status, 401);
  const h = await rq('GET', '/api/health', { token: false }); assert.strictEqual(h.status, 200); assert.strictEqual(h.json.app, 'tray-cut');
  assert.strictEqual((await rq('GET', '/api/projects')).status, 200);
  assert.strictEqual((await rq('GET', `/api/projects?t=${info.token}`, { token: false })).status, 200, '쿼리 토큰(?t=) 도 허용');
});
test('Host 헤더 검증(DNS 리바인딩 방어): 낯선 Host → 403', async () => {
  for (const host of ['evil.example.com', `evil.example.com:${info.port}`, `127.0.0.1:${info.port + 1}`, '127.0.0.1', `localhost.evil.com:${info.port}`]) {
    const r = await rq('GET', '/api/health', { host, token: false }); assert.strictEqual(r.status, 403, host);
  }
  assert.strictEqual((await rq('GET', '/api/health', { host: `localhost:${info.port}`, token: false })).status, 200);
});
test('Origin 검증(CSRF 방어): 외부 Origin → 403, 자기 Origin/없음 → 허용', async () => {
  assert.strictEqual((await rq('GET', '/api/projects', { headers: { Origin: 'https://evil.example.com' } })).status, 403);
  assert.strictEqual((await rq('GET', '/api/projects', { headers: { Origin: `http://127.0.0.1:${info.port + 5}` } })).status, 403);
  assert.strictEqual((await rq('POST', '/api/chat/send', { body: { text: 'x' }, headers: { Origin: 'null' } })).status, 403);
  assert.strictEqual((await rq('GET', '/api/projects', { headers: { Origin: `http://127.0.0.1:${info.port}` } })).status, 200);
});
test('POST 는 application/json 만(415), 본문 2MB 초과는 413, 깨진 JSON 은 400', async () => {
  assert.strictEqual((await rq('POST', '/api/chat/send', { raw: 'text=hi', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.strictEqual((await rq('POST', '/api/chat/send', { raw: '{"text":"hi"}', headers: { 'Content-Type': 'text/plain' } })).status, 415);
  const big = JSON.stringify({ text: 'a'.repeat(2 * 1024 * 1024 + 10) });
  assert.strictEqual((await rq('POST', '/api/chat/send', { raw: big })).status, 413);
  assert.strictEqual((await rq('POST', '/api/chat/send', { raw: '{깨진' })).status, 400);
});
test('허용되지 않은 메서드/경로: PUT·DELETE → 405, 없는 경로 → 404', async () => {
  assert.strictEqual((await rq('PUT', '/api/projects')).status, 405);
  assert.strictEqual((await rq('DELETE', '/api/projects')).status, 405);
  assert.strictEqual((await rq('GET', '/api/nope')).status, 404);
});
test('경로 탈출 차단: 이름/파일 경로에 .. · 절대경로 · 인코딩 우회', async () => {
  for (const p of ['/api/cut/..%2F..%2Fetc%2Fpasswd', '/api/cut/%2e%2e', '/api/cut/a%5Cb', '/media/..%2Fx/proxy.mp4']) { const r = await rq('GET', p); assert.ok(r.status >= 400 && r.status < 500, `${p} → ${r.status}`); }
  for (const rel of ['../../../etc/passwd', '/etc/passwd', 'raw/main.mp4', '.tray-cut/server.json']) { const r = await rq('GET', `/media/file?path=${encodeURIComponent(rel)}`); assert.ok(r.status >= 400, `${rel} → ${r.status}`); }
  const w = await cmd('write', { project: '../evil', content: '<cut/>' }); assert.ok(w.status >= 400); assert.ok(!fs.existsSync(path.join(W, '..', 'evil.cut.html')));
});
test('뷰어 HTML: 토큰 주입 + CSP, 정적 파일은 ui/ 안만', async () => {
  const r = await rq('GET', '/', { token: false }); assert.strictEqual(r.status, 200);
  const html = r.buf.toString('utf8'); assert.ok(html.includes(info.token), '토큰이 주입되어야 함'); assert.ok(!html.includes('__TOKEN__'));
  assert.match(r.headers['content-security-policy'], /default-src 'self'/); assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.strictEqual((await rq('GET', '/ui/app.js', { token: false })).status, 200);
  for (const u of ['/ui/..%2Fpackage.json', '/ui/../package.json', '/ui/%2e%2e/package.json']) { const r = await rq('GET', u, { token: false }); assert.ok(r.status >= 400, `${u} → ${r.status}`); assert.ok(!r.buf.toString('utf8').includes('"tray-cut"'), 'package.json 이 노출됨'); }
});

sec('명령 API · 프로젝트 (T6)');
test('GET /api/projects · /api/cut/:name: 소스 + 검증 + 요약', async () => {
  const l = await rq('GET', '/api/projects'); assert.ok(l.json.projects.some(p => (p.name || p) === 't'));
  const c = await rq('GET', '/api/cut/t'); assert.strictEqual(c.status, 200); assert.strictEqual(c.json.source, SRC); assert.ok(c.json.validation);
});
test('POST /api/cmd/*: 알 수 없는 명령 404(후보 제공), 검증 오류는 4xx 로 사유 전달', async () => {
  const r = await cmd('nonexistent', {}); assert.strictEqual(r.status, 404); assert.ok(Array.isArray(r.json.candidates));
  const v = await cmd('clip set', { project: 't', target: 'V1:99', attrs: { speed: '2' } }); assert.ok(v.status >= 400 && v.json.error, JSON.stringify(v.json));
});
test('명령으로 편집 → 파일에 반영 → undo 로 복구 (원본 문서 보존)', async () => {
  const before = fs.readFileSync(path.join(W, 't.cut.html'), 'utf8');
  const a = await cmd('note add', { project: 't', at: '0:02', text: '여기 줄이기' }); assert.strictEqual(a.status, 200, JSON.stringify(a.json));
  const mid = fs.readFileSync(path.join(W, 't.cut.html'), 'utf8'); assert.ok(mid.includes('여기 줄이기') && mid !== before);
  const n = await cmd('notes', { project: 't' }); assert.ok(JSON.stringify(n.json).includes('여기 줄이기'));
  const u = await cmd('undo', { project: 't' }); assert.strictEqual(u.status, 200, JSON.stringify(u.json));
  assert.strictEqual(fs.readFileSync(path.join(W, 't.cut.html'), 'utf8'), before);
});
test('오류를 늘리는 편집은 거부되고 파일은 그대로', async () => {
  const before = fs.readFileSync(path.join(W, 't.cut.html'), 'utf8');
  const r = await cmd('write', { project: 't', content: '<cut><timeline><track type="bogus"><clip src="없는id"/></track></timeline></cut>' });
  assert.ok(r.status >= 400, `status ${r.status}`); assert.strictEqual(fs.readFileSync(path.join(W, 't.cut.html'), 'utf8'), before);
});

sec('Range · SSE · 작업/취소 (T6)');
test('SSE: hello 수신, 파일 변경·채팅이 실시간으로 전달됨', async () => {
  const got = []; const sub = CC.subscribe(info, (type, data) => got.push({ type, data }));
  try {
    await until(() => got.some(e => e.type === 'hello'));
    fs.appendFileSync(path.join(W, 't.cut.html'), '\n'); // 외부에서 파일 수정(감시 대상)
    await until(() => got.some(e => e.type === 'file' && e.data.project === 't'), 8000);
    await CC.chatSend(info, 'SSE 확인', { from: 'human' });
    await until(() => got.some(e => e.type === 'chat' && e.data.text === 'SSE 확인'), 5000);
  } finally { sub.stop(); fs.writeFileSync(path.join(W, 't.cut.html'), SRC); }
});
test('SSE: Last-Event-ID 재연결 시 놓친 이벤트 재전송', async () => {
  const m1 = await CC.chatSend(info, '재연결-1', { from: 'human' });
  const got = []; const sub = CC.subscribe(info, (type, data) => got.push({ type, data }));
  try { await until(() => got.some(e => e.type === 'hello')); } finally { sub.stop(); }
  await CC.chatSend(info, '재연결-2', { from: 'human' });
  const r = await new Promise((resolve, reject) => {
    const events = []; const req = http.request({ host: '127.0.0.1', port: info.port, path: '/api/events', headers: { Host: `127.0.0.1:${info.port}`, 'X-Tray-Token': info.token, 'Last-Event-ID': '1' } }, res => {
      res.setEncoding('utf8'); let b = ''; res.on('data', d => { b += d; if (b.includes('재연결-2')) { req.destroy(); resolve(b); } });
    }); req.on('error', e => { if (!/socket hang up|aborted/.test(e.message)) reject(e); }); req.end(); setTimeout(() => { req.destroy(); reject(new Error('재전송 없음')); }, 5000);
  });
  assert.match(r, /event: chat/); void m1;
});
TF('영상 Range 요청: 206 + Content-Range, 잘못된 범위 416', async () => {
  const a = await rq('POST', '/api/cmd/analyze', { body: { args: { project: 't', frames: 'off' } } }); assert.strictEqual(a.status, 202, JSON.stringify(a.json));
  await until(async () => { const j = (await rq('GET', `/api/jobs/${a.json.job.id}`)).json; if (j.status === 'error') throw new Error(JSON.stringify(j.error)); return j.status === 'done'; }, 60000, 300);
  const job = await rq('POST', '/api/cmd/preview', { body: { args: { project: 't' } } });
  assert.strictEqual(job.status, 202, JSON.stringify(job.json));
  const id = job.json.job.id; await until(async () => { const j = (await rq('GET', `/api/jobs/${id}`)).json; if (j.status === 'error') throw new Error(JSON.stringify(j.error)); return j.status === 'done'; }, 60000, 300);
  const full = await rq('GET', '/media/t/proxy.mp4'); assert.strictEqual(full.status, 200); assert.strictEqual(full.headers['accept-ranges'], 'bytes'); const size = full.buf.length; assert.ok(size > 1000);
  const part = await rq('GET', '/media/t/proxy.mp4', { headers: { Range: 'bytes=0-99' } }); assert.strictEqual(part.status, 206); assert.strictEqual(part.buf.length, 100); assert.strictEqual(part.headers['content-range'], `bytes 0-99/${size}`);
  const tail = await rq('GET', '/media/t/proxy.mp4', { headers: { Range: 'bytes=-50' } }); assert.strictEqual(tail.status, 206); assert.strictEqual(tail.buf.length, 50); assert.ok(tail.buf.equals(full.buf.subarray(size - 50)));
  const open = await rq('GET', '/media/t/proxy.mp4', { headers: { Range: `bytes=${size - 10}-` } }); assert.strictEqual(open.status, 206); assert.strictEqual(open.buf.length, 10);
  assert.strictEqual((await rq('GET', '/media/t/proxy.mp4', { headers: { Range: `bytes=${size + 5}-${size + 9}` } })).status, 416);
  assert.strictEqual((await rq('GET', '/media/t/final.mp4')).status, 404, '최종 렌더 전에는 404');
});
TF('작업: 동시 실행 상한 1(두 번째는 409 BUSY), 취소하면 cancelled 로 끝나고 임시파일 정리', async () => {
  const j1 = await rq('POST', '/api/cmd/render', { body: { args: { project: 't', force: true } } }); assert.strictEqual(j1.status, 202, JSON.stringify(j1.json));
  const j2 = await rq('POST', '/api/cmd/render', { body: { args: { project: 't', force: true } } }); assert.strictEqual(j2.status, 409); assert.strictEqual(j2.json.code, 'BUSY');
  const c = await rq('POST', `/api/jobs/${j1.json.job.id}/cancel`, { body: {} }); assert.strictEqual(c.status, 200);
  const fin = await until(async () => { const j = (await rq('GET', `/api/jobs/${j1.json.job.id}`)).json; return j.status !== 'running' && j; }, 30000, 200);
  assert.ok(['cancelled', 'done'].includes(fin.status), `취소 후 상태 ${fin.status}`); // 아주 빠르게 끝난 경우만 done 허용
  if (fin.status === 'cancelled') { const out = path.join(W, 'out'); const left = fs.existsSync(out) ? fs.readdirSync(out).filter(f => /\.part$/.test(f)) : []; assert.deepStrictEqual(left, [], '.part 임시파일이 남음'); }
  const ok = await until(async () => { const r = await rq('POST', '/api/cmd/review', { body: { args: { project: 't' } } }); return r.status !== 409 && r; }, 10000, 300); assert.ok([202, 400].includes(ok.status), `취소 후 새 작업 가능해야 함: ${ok.status}`);
  assert.ok(fs.existsSync(path.join(W, 'raw', 'main.mp4')));
});

sec('채팅 API · 실시간 (T6+)');
test('채팅 long-poll: 사람 메시지가 도착하면 즉시 반환, 없으면 timedOut', async () => {
  const last = (await CC.chatLog(info, 0, 1)).lastId;
  const waiting = CC.chatWait(info, last, 20);
  await sleep(300); await CC.chatSend(info, '실시간 확인', { from: 'human' });
  const r = await waiting; assert.strictEqual(r.messages.length, 1); assert.strictEqual(r.messages[0].text, '실시간 확인'); assert.strictEqual(r.messages[0].from, 'human');
  const t0 = Date.now(); const r2 = await CC.chatWait(info, r.lastId, 1); assert.strictEqual(r2.messages.length, 0); assert.ok(Date.now() - t0 < 4000);
});
test('AI 접속 표시(presence): 청취가 시작되면 aiConnected=true', async () => {
  const w = CC.chatWait(info, (await CC.chatLog(info, 0, 1)).lastId, 2);
  await sleep(200); const st = await rq('GET', '/api/chat/status'); assert.strictEqual(st.json.aiConnected, true); await w;
});
test('AI 답변은 from=ai 로 기록되고 빈 메시지는 거부', async () => {
  const r = await CC.chatSend(info, '네, 줄일게요', { from: 'ai', project: 't' }); assert.strictEqual(r.message.from, 'ai'); assert.strictEqual(r.message.project, 't');
  assert.strictEqual((await rq('POST', '/api/chat/send', { body: { text: '   ' } })).status, 400);
  assert.ok(fs.readFileSync(path.join(W, '.tray-cut', 'chat.jsonl'), 'utf8').includes('네, 줄일게요'), 'chat.jsonl 에 영속화');
});
test('메모 추가가 채팅 이벤트로 알려짐(사람→AI 신호)', async () => {
  const last = (await CC.chatLog(info, 0, 1)).lastId; await cmd('note add', { project: 't', at: '0:01', text: '자막 크게' });
  const log = await CC.chatLog(info, last, 20); assert.ok(log.messages.some(m => m.kind === 'event' && m.text.includes('자막 크게')), JSON.stringify(log.messages));
  await cmd('undo', { project: 't' });
});

sec('CLI · 에이전트 브리지 · MCP');
test('CLI: 종료 코드 — 정상 0, 검증 오류 2, 알 수 없는 명령/인자 오류 1 이상', async () => {
  const ok = await cli(['--dir', W, 'validate', 't']); assert.strictEqual(ok.code, 0, ok.err + ok.out);
  fs.writeFileSync(path.join(W, 'bad.cut.html'), '<cut><timeline><track type="video"><clip src="없음"/></track></timeline></cut>');
  const bad = await cli(['--dir', W, 'validate', 'bad']); assert.strictEqual(bad.code, 2, bad.err + bad.out);
  const unk = await cli(['--dir', W, 'nonexistent-cmd']); assert.ok(unk.code !== 0 && /알 수 없|없는 명령|사용 가능/.test(unk.err + unk.out), unk.err);
  const esc = await cli(['--dir', W, 'cat', '../../etc/passwd']); assert.ok(esc.code !== 0, '작업폴더 밖 접근은 실패해야 함');
  fs.unlinkSync(path.join(W, 'bad.cut.html'));
});
test('CLI --json: 오류도 JSON 으로 stderr', async () => {
  const r = await cli(['--dir', W, '--json', 'validate', 'nope']); assert.notStrictEqual(r.code, 0); assert.doesNotThrow(() => JSON.parse(r.err.trim().split('\n').pop()), r.err);
});
test('CLI chat: 서버 자동 연결(이미 떠 있는 서버 재사용) — send/log/wait', async () => {
  const s = await cli(['--dir', W, 'chat', 'send', '안녕하세요 CLI']); assert.strictEqual(s.code, 0, s.err); assert.match(s.out, /전송됨/);
  const l = await cli(['--dir', W, '--json', 'chat', 'log', '--since', '0', '--limit', '200']); const j = JSON.parse(l.out); assert.ok(j.messages.some(m => m.text === '안녕하세요 CLI' && m.from === 'ai'));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(W, '.tray-cut', 'server.json'), 'utf8')).port, info.port, '새 서버를 띄우지 않고 기존 서버 재사용');
  const last = (await CC.chatLog(info, 0, 1)).lastId;
  const w = cli(['--dir', W, 'chat', 'wait', '--since', String(last), '--timeout', '20']); await sleep(1200); await CC.chatSend(info, '대기 해제', { from: 'human' });
  const r = await w; const parsed = JSON.parse(r.out); assert.strictEqual(parsed.timedOut, false); assert.strictEqual(parsed.messages[0].text, '대기 해제');
});
test('CLI chat listen: 사람 메시지를 한 줄 JSON 으로 스트리밍(Monitor 용)', async () => {
  const c = spawn(process.execPath, [BIN, '--dir', W, 'chat', 'listen'], { stdio: ['ignore', 'pipe', 'pipe'], shell: false }); const lines = []; let buf = '';
  c.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); } });
  try {
    await until(() => lines.some(l => l.includes('"listening"')), 15000);
    await CC.chatSend(info, '첫 지시: 3초 컷', { from: 'human', project: 't' }); await CC.chatSend(info, '둘째 지시', { from: 'human' });
    await until(() => lines.filter(l => l.includes('"human"')).length >= 2, 15000);
    const h = lines.filter(l => l.includes('"human"')).map(l => JSON.parse(l)); assert.deepStrictEqual(h.map(x => x.text), ['첫 지시: 3초 컷', '둘째 지시']); assert.strictEqual(h[0].project, 't');
  } finally { c.kill('SIGTERM'); }
});
test('CLI 일반 명령이 서버에 떠 있으면 채팅에 한 줄 남김(사람이 진행을 봄)', async () => {
  const last = (await CC.chatLog(info, 0, 1)).lastId; const r = await cli(['--dir', W, 'note', 'add', 't', '--at', '0:01', '--text', 'CLI 메모']); assert.strictEqual(r.code, 0, r.err + r.out);
  const log = await until(async () => { const l = await CC.chatLog(info, last, 20); return l.messages.some(m => /CLI/.test(m.text)) && l; }, 5000); assert.ok(log); await cli(['--dir', W, 'undo', 't']);
});
test('에이전트 브리지: 인자 배열로 spawn(셸 해석 없음), 메시지는 stdin 또는 {msg}', async () => {
  const mock = path.join(W, 'mock-agent.js'); fs.writeFileSync(mock, `let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{console.log('ECHO:'+(s||process.argv[2]||''));});`);
  const a = await CC.runAgent([process.execPath, mock], '자막 크게; rm -rf / $(id) `x`', W); assert.strictEqual(a.code, 0); assert.strictEqual(a.out.trim(), 'ECHO:자막 크게; rm -rf / $(id) `x`', '특수문자가 해석되지 않고 그대로 전달');
  const b = await CC.runAgent([process.execPath, mock, '{msg}'], '인자 방식 | & > x', W); assert.strictEqual(b.out.trim(), 'ECHO:인자 방식 | & > x');
  const c = await CC.runAgent(['존재하지-않는-명령-xyz'], 'hi', W); assert.notStrictEqual(c.code, 0); assert.ok(c.err.length > 0, 'ENOENT 가 오류로 보고되어야 함');
  assert.deepStrictEqual(CC.splitCommand('claude -p "두 단어 인자" \'a b\' c'), ['claude', '-p', '두 단어 인자', 'a b', 'c']);
  assert.ok(!fs.existsSync('/tmp/x'), '셸 명령이 실행되지 않음');
});
test('사람용 REPL(파이프 입력): 일반 입력은 채팅으로, /명령은 도구 실행, --agent 응답이 AI 답변으로 기록', async () => {
  const mock = path.join(W, 'mock-agent2.js'); fs.writeFileSync(mock, `let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>console.log('에이전트응답:'+s.trim().slice(0,40)));`);
  const last = (await CC.chatLog(info, 0, 1)).lastId;
  const r = await cli(['--dir', W, 'chat', 't', '--agent', `${process.execPath} ${mock}`], { input: '지금 상태 알려줘\n/validate\n/quit\n', timeout: 60000 });
  assert.strictEqual(r.code, 0, r.err + r.out);
  const log = await until(async () => { const l = await CC.chatLog(info, last, 50); return l.messages.some(m => m.from === 'ai' && m.text.includes('에이전트응답')) && l; }, 15000);
  assert.ok(log.messages.some(m => m.from === 'human' && m.text === '지금 상태 알려줘'), JSON.stringify(log.messages.map(m => m.text)));
  assert.ok(/검증|오류 0|문제 없/.test(r.out + r.err) || r.out.length > 0, '/validate 결과가 출력되어야 함');
});
test('MCP(stdio JSON-RPC): initialize → tools/list → 도구 호출(cut_validate, chat_send), 잘못된 요청 처리', async () => {
  const c = spawn(process.execPath, [BIN, '--dir', W, 'mcp'], { stdio: ['pipe', 'pipe', 'pipe'], shell: false }); const msgs = []; let buf = '';
  c.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) msgs.push(JSON.parse(l)); } });
  const send = o => c.stdin.write(JSON.stringify(o) + '\n'); const reply = id => until(() => msgs.find(m => m.id === id), 20000, 50);
  try {
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } } });
    const init = await reply(1); assert.strictEqual(init.result.serverInfo.name, 'tray-cut'); assert.ok(init.result.instructions || init.result.capabilities.tools);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' }); const tl = await reply(2); const names = tl.result.tools.map(t => t.name);
    for (const n of ['cut_validate', 'cut_resolve', 'cut_render', 'cut_auto', 'chat_send', 'chat_wait', 'chat_log']) assert.ok(names.includes(n), `도구 ${n} 없음 (총 ${names.length}개)`);
    assert.ok(tl.result.tools.every(t => t.inputSchema && t.inputSchema.type === 'object' && t.description), '모든 도구에 스키마·설명');
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'cut_validate', arguments: { project: 't' } } }); const v = await reply(3); assert.ok(!v.result.isError, JSON.stringify(v.result));
    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'cut_validate', arguments: { project: '../../etc' } } }); const bad = await reply(4); assert.strictEqual(bad.result.isError, true, '경로 탈출은 오류 결과');
    send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'chat_send', arguments: { text: 'MCP 에서 보냄' } } }); const cs = await reply(5); assert.ok(!cs.result.isError, JSON.stringify(cs));
    assert.ok((await CC.chatLog(info, 0, 500)).messages.some(m => m.text === 'MCP 에서 보냄' && m.from === 'ai'));
    send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'no_such_tool', arguments: {} } }); assert.strictEqual((await reply(6)).result.isError, true);
    send({ jsonrpc: '2.0', id: 7, method: 'unknown/method' }); assert.strictEqual((await reply(7)).error.code, -32601);
    c.stdin.write('이건 JSON 이 아님\n'); await until(() => msgs.some(m => m.error && m.error.code === -32700), 5000);
  } finally { c.kill('SIGTERM'); }
});
sec('v2 API: 편집 모델 · 저장 · 능력 · 파형/프레임');
test('GET /api/cut/:name: model(트랙·항목·span/attrSpans·프로젝트·출력) 을 함께 준다', async () => {
  const r = await rq('GET', '/api/cut/t'); assert.strictEqual(r.status, 200);
  const m = r.json.model; assert.ok(m, 'model 없음');
  assert.deepStrictEqual(m.size, { w: 640, h: 360 }); assert.strictEqual(m.fps, 30);
  assert.ok(Array.isArray(m.tracks) && m.tracks.length >= 1);
  const it = m.tracks[0].items[0];
  assert.strictEqual(it.kind, 'clip'); assert.ok(it.span && it.span.line >= 1 && Number.isInteger(it.span.start));
  assert.ok(it.attrSpans.in && it.attrSpans.out, '속성 위치');
  assert.ok(m.project.attrSpans.title, '프로젝트 제목 위치'); assert.ok(m.outputs[0].attrSpans.file, '출력 경로 위치');
  const line = r.json.source.split('\n')[it.span.line - 1];
  assert.ok(line.slice(it.span.start).startsWith('<clip'), 'span 이 클립 시작을 가리킴');
});
test('POST /save: 유효한 수정은 원자적으로 저장되고 model/validation/summary 를 돌려준다', async () => {
  const before = fs.readFileSync(path.join(W, 't.cut.html'), 'utf8');
  const c = await rq('GET', '/api/cut/t'); const m = c.json.model; const sp = m.tracks[0].items[0].attrSpans.out;
  const starts = [0]; for (let i = 0; i < before.length; i++) if (before[i] === '\n') starts.push(i + 1);
  const a = starts[sp.line - 1] + sp.start, b = starts[sp.line - 1] + sp.end;
  const next = before.slice(0, a) + '3' + before.slice(b);
  const r = await rq('POST', '/api/cut/t/save', { body: { source: next } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json)); assert.strictEqual(r.json.ok, true); assert.ok(r.json.model && r.json.validation);
  assert.strictEqual(fs.readFileSync(path.join(W, 't.cut.html'), 'utf8'), next);
  assert.strictEqual(r.json.model.tracks[0].items[0].attrs.out, '3');
});
test('POST /save: 오류가 늘어나는 수정은 409 로 거부하고 파일을 건드리지 않는다', async () => {
  const before = fs.readFileSync(path.join(W, 't.cut.html'), 'utf8');
  const r = await rq('POST', '/api/cut/t/save', { body: { source: before.replace('<clip src="main"', '<clip src="nope"') } });
  assert.strictEqual(r.status, 409, JSON.stringify(r.json)); assert.strictEqual(r.json.code, 'WOULD_ADD_ERRORS'); assert.ok(r.json.errors.length);
  assert.strictEqual(fs.readFileSync(path.join(W, 't.cut.html'), 'utf8'), before);
});
test('GET /api/capabilities: ffmpeg 필터/인코더/코덱 목록과 브라우저 감지', async () => {
  const r = await rq('GET', '/api/capabilities'); assert.strictEqual(r.status, 200);
  assert.ok(r.json.ffmpeg.version); assert.strictEqual(typeof r.json.ffmpeg.filterScript, 'boolean');
  assert.ok('vidstab' in r.json.ffmpeg.filters && 'libass' in r.json.ffmpeg.filters);
  assert.ok('libx264' in r.json.ffmpeg.encoders && 'nvenc' in r.json.ffmpeg.encoders);
  assert.ok(r.json.codecs.h264 && r.json.codecs.vp9 && r.json.codecs.prores && r.json.codecs.mp3);
  assert.strictEqual(typeof r.json.codecs.h264.available, 'boolean');
  if (!r.json.ffmpeg.encoders.nvenc) assert.strictEqual(r.json.codecs.h264.hw.includes('h264_nvenc'), true, '후보는 남고 가용성은 false');
  assert.ok('whisper' in r.json && 'chrome' in r.json);
});
test('GET /api/waveform · /api/frames: 실제 파형과 PNG(캐시) 를 준다', async () => {
  const w = await rq('GET', '/api/waveform/t?src=main&buckets=24'); assert.strictEqual(w.status, 200, JSON.stringify(w.json));
  assert.strictEqual(w.json.peaks.length, 24); assert.ok(w.json.peaks.some(p => p > 0.01));
  const f = await rq('GET', '/api/frames/t?src=main&at=1&w=120'); assert.strictEqual(f.status, 200);
  assert.match(f.headers['content-type'], /image\/png/); assert.ok(f.buf.length > 500); assert.strictEqual(f.buf.slice(1, 4).toString(), 'PNG');
  const f2 = await rq('GET', '/api/frames/t?src=main&at=1&w=120'); assert.ok(f2.buf.equals(f.buf), '캐시 동일');
  assert.strictEqual((await rq('GET', '/api/frames/t?src=..%2Fetc&at=1')).status >= 400, true);
});
test('원본 미디어는 모든 서버/CLI 작업 후에도 변경되지 않음, 서버 종료 시 server.json 제거', async () => {
  if (HAS_FF) { const st = fs.statSync(path.join(W, 'raw', 'main.mp4')); assert.ok(st.size > 1000); }
  await S.close(); assert.ok(!fs.existsSync(path.join(W, '.tray-cut', 'server.json')));
  assert.strictEqual(CC.readServerInfo(W), null);
});
