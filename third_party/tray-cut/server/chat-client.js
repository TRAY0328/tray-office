'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const readline = require('readline');
const { spawn } = require('child_process');

const BIN = path.join(__dirname, '..', 'bin', 'tray-cut.js');

/* ---------- HTTP 헬퍼 ---------- */
function request(conn, method, p, body, { timeoutMs = 30000, auth = true } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const headers = { Host: `127.0.0.1:${conn.port}` };
    if (auth) headers['X-Tray-Token'] = conn.token;
    if (data !== null) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    const req = http.request({ host: '127.0.0.1', port: conn.port, path: p, method, headers }, res => {
      let buf = ''; res.setEncoding('utf8'); res.on('data', d => buf += d);
      res.on('end', () => { let j = null; try { j = JSON.parse(buf); } catch (_) { /* */ } resolve({ status: res.statusCode, body: j, raw: buf }); });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('요청 시간 초과')));
    req.on('error', reject);
    if (data !== null) req.write(data);
    req.end();
  });
}

function readServerInfo(root) { try { return JSON.parse(fs.readFileSync(path.join(root, '.tray-cut', 'server.json'), 'utf8')); } catch (_) { return null; } }

async function healthy(info, root) {
  if (!info) return false;
  try { const r = await request(info, 'GET', '/api/health', undefined, { timeoutMs: 1200, auth: false }); return r.status === 200 && r.body && r.body.app === 'tray-cut' && path.resolve(r.body.root) === fs.realpathSync(root); } catch (_) { return false; }
}

/** 자동 연결: 떠 있는 서버를 찾고, 없으면 백그라운드로 기동한 뒤 접속 정보를 돌려준다 */
async function ensureServer(root, { start = true } = {}) {
  root = fs.realpathSync(path.resolve(root));
  let info = readServerInfo(root);
  if (await healthy(info, root)) return { ...info, started: false };
  if (!start) return null;
  try { fs.unlinkSync(path.join(root, '.tray-cut', 'server.json')); } catch (_) { /* */ }
  fs.mkdirSync(path.join(root, '.tray-cut'), { recursive: true });
  const log = fs.openSync(path.join(root, '.tray-cut', 'server.log'), 'a');
  const child = spawn(process.execPath, [BIN, 'serve', '--dir', root, '--quiet'], { detached: true, stdio: ['ignore', log, log], windowsHide: true, shell: false });
  child.unref();
  const t0 = Date.now();
  while (Date.now() - t0 < 10000) {
    await new Promise(r => setTimeout(r, 150));
    info = readServerInfo(root);
    if (info && await healthy(info, root)) return { ...info, started: true };
  }
  throw new Error(`서버를 시작하지 못했습니다. 로그: ${path.join(root, '.tray-cut', 'server.log')}`);
}

/* ---------- SSE ---------- */
function subscribe(conn, onEvent, { onState } = {}) {
  let stopped = false, lastId = 0, req = null;
  const connect = () => {
    if (stopped) return;
    req = http.request({ host: '127.0.0.1', port: conn.port, path: `/api/events?last=${lastId}`, method: 'GET', headers: { Host: `127.0.0.1:${conn.port}`, 'X-Tray-Token': conn.token, Accept: 'text/event-stream' } }, res => {
      if (res.statusCode !== 200) { res.resume(); return setTimeout(connect, 2000); }
      if (onState) onState('open');
      let buf = ''; res.setEncoding('utf8');
      res.on('data', d => {
        buf += d; let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          let id, type = 'message', data = '';
          for (const line of block.split('\n')) { if (line.startsWith('id:')) id = Number(line.slice(3)); else if (line.startsWith('event:')) type = line.slice(6).trim(); else if (line.startsWith('data:')) data += line.slice(5).trim(); }
          if (id) lastId = Math.max(lastId, id);
          if (!data) continue; try { onEvent(type, JSON.parse(data)); } catch (_) { /* */ }
        }
      });
      res.on('end', () => { if (onState) onState('closed'); setTimeout(connect, 1500); });
    });
    req.on('error', () => { if (onState) onState('closed'); setTimeout(connect, 2000); });
    req.end();
  };
  connect();
  return { stop() { stopped = true; if (req) req.destroy(); } };
}

/* ---------- AI 쪽 명령 (Claude Code 등) ---------- */
async function chatSend(conn, text, { from = 'ai', kind = 'chat', project } = {}) {
  const r = await request(conn, 'POST', '/api/chat/send', { from, kind, text, project });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || '전송 실패');
  return r.body;
}
async function chatLog(conn, since = 0, limit = 50) { const r = await request(conn, 'GET', `/api/chat/log?since=${since}&limit=${limit}`); return r.body; }
/** 사람이 쓴 새 메시지가 올 때까지 대기(long-poll). 반환: {messages,lastId,timedOut} */
async function chatWait(conn, since, timeoutSec = 25) {
  const r = await request(conn, 'GET', `/api/chat/wait?since=${since}&from=human&role=ai&timeout=${timeoutSec}`, undefined, { timeoutMs: (timeoutSec + 8) * 1000 });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || '대기 실패');
  return r.body;
}
/** 연속 청취: 사람 메시지를 한 줄 JSON 으로 stdout 에 계속 출력 (Claude Code 의 Monitor 도구로 스트리밍 가능) */
async function chatListen(conn, { since, out = s => process.stdout.write(s + '\n'), signal } = {}) {
  if (since === undefined) since = (await chatLog(conn, 0, 1)).lastId || 0; // 기본: 지금부터의 새 메시지
  out(JSON.stringify({ type: 'listening', since, note: '사람이 채팅을 보내면 이 줄에 JSON 으로 나옵니다. 답은 `tray-cut chat send "…"`' }));
  while (!(signal && signal.aborted)) {
    try {
      const r = await chatWait(conn, since, 25);
      for (const m of r.messages) { since = Math.max(since, m.id); out(JSON.stringify({ type: 'human', id: m.id, project: m.project, text: m.text, ts: m.ts })); }
      since = Math.max(since, r.lastId && r.messages.length ? since : since);
    } catch (e) { await new Promise(r => setTimeout(r, 2000)); }
  }
}

/* ---------- 에이전트 브리지 ---------- */
function splitCommand(s) {
  const out = []; let cur = '', q = null, has = false;
  for (const ch of String(s)) {
    if (q) { if (ch === q) q = null; else cur += ch; } else if (ch === '"' || ch === "'") { q = ch; has = true; } else if (/\s/.test(ch)) { if (cur || has) out.push(cur); cur = ''; has = false; } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}
function runAgent(argv, prompt, cwd, signal) {
  return new Promise(resolve => {
    const args = argv.slice(1).map(a => a.replace(/\{msg\}/g, prompt));
    const child = spawn(argv[0], args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false });
    let out = '', err = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => err += d);
    child.on('error', e => resolve({ code: -1, out, err: String(e.message) }));
    child.on('close', code => resolve({ code, out, err }));
    if (signal) signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
    if (!argv.slice(1).some(a => a.includes('{msg}'))) { child.stdin.on('error', () => {}); child.stdin.end(prompt); } else child.stdin.end();
  });
}

/* ---------- 사람용 REPL ---------- */
const C = process.stdout.isTTY && !process.env.NO_COLOR ? { dim: s => `\x1b[2m${s}\x1b[0m`, b: s => `\x1b[1m${s}\x1b[0m`, g: s => `\x1b[32m${s}\x1b[0m`, y: s => `\x1b[33m${s}\x1b[0m`, r: s => `\x1b[31m${s}\x1b[0m`, c: s => `\x1b[36m${s}\x1b[0m` } : { dim: s => s, b: s => s, g: s => s, y: s => s, r: s => s, c: s => s };

const HELP = `
  ${C.b('채팅')}   그냥 입력하면 연결된 AI 에게 메시지가 갑니다 (브라우저 확인 화면에도 보입니다).
  ${C.b('명령')}   / 로 시작하면 편집 도구를 직접 실행합니다.
    /project <이름>        현재 프로젝트 지정 (이후 명령에서 프로젝트 이름 생략 가능)
    /list                  프로젝트 목록        /status         현황
    /analyze [--asr ko]    분석                  /plan           타임라인 계획
    /preview [--range 1:00-1:30]   저화질 미리보기      /render [--force]  최종 렌더
    /review                자동 검수             /auto [--max-rounds 3]   자동 루프
    /frame 3:20            그 시점 프레임 PNG    /find --say "문장" | --silence | --scene
    /note 3:20 너무 길어요  구간 메모(AI에게 전달)  /notes   메모 목록
    /undo                  직전 수정 되돌리기    /cancel         실행 중 작업 취소
    /open                  브라우저 확인 화면 열기 /who  연결 상태    /quit  종료
    그 밖에 모든 도구는 /<명령> 형태로: 예) /clip set V1:2 speed=1.2   /fx set loudnorm target="-14 LUFS"
`;

async function repl({ root, project, agent, openBrowser, argvParser, commands }) {
  const conn = await ensureServer(root);
  let current = project || null; let lastChat = 0; let aiOn = false;
  const own = new Set(); const jobLast = new Map();
  let readline_ = null; // 입력 유실을 막기 위해 준비가 끝난 뒤에 만든다(파이프 입력 포함)
  const prompt = () => { if (!readline_) return; readline_.setPrompt(C.c(`tray-cut${current ? '(' + current + ')' : ''}> `)); readline_.prompt(true); };
  const say = (s) => { if (process.stdout.isTTY) { readline.cursorTo(process.stdout, 0); readline.clearLine(process.stdout, 0); } process.stdout.write(s + '\n'); if (!closed) prompt(); };
  let closed = false;

  const st = await request(conn, 'GET', '/api/chat/status');
  aiOn = !!(st.body && st.body.aiConnected); lastChat = (st.body && st.body.lastId) || 0;
  const projects = (await request(conn, 'GET', '/api/projects')).body.projects.map(p => p.name);
  if (!current && projects.length === 1) current = projects[0];

  process.stdout.write(`\n${C.b('TRAY Cut 채팅')}  ${C.dim(conn.started ? '(서버를 새로 시작했습니다)' : '(실행 중인 서버에 연결했습니다)')}\n`);
  process.stdout.write(`  작업폴더: ${conn.root}\n  확인 화면: ${conn.url}\n  프로젝트: ${projects.length ? projects.join(', ') : '(없음 — /new 이름)'}${current ? `  → 현재: ${C.b(current)}` : ''}\n`);
  process.stdout.write(agent ? `  AI: ${C.g('🟢 에이전트 자동 연결')} (${agent.join(' ')})\n` : `  AI: ${aiOn ? C.g('🟢 연결됨') : C.y('⚪ 아직 연결 안 됨')} ${aiOn ? '' : C.dim('— 다른 터미널에서 Claude Code 를 열고 `tray-cut chat listen` 을 실행하면 연결됩니다')}\n`);
  process.stdout.write(C.dim('  /help 로 도움말, /quit 로 종료\n\n'));

  // 최근 대화 복원
  const log = await chatLog(conn, Math.max(0, lastChat - 8), 8);
  for (const m of log.messages) process.stdout.write(fmtMsg(m) + '\n');

  /* ---- 실시간 이벤트 ---- */
  const queue = []; let busy = false;
  const handleAgent = async () => {
    if (busy) return; busy = true;
    while (queue.length) {
      const m = queue.shift();
      const prompt_ = `[TRAY Cut 채팅 · 작업폴더: ${conn.root}${m.project || current ? ' · 프로젝트: ' + (m.project || current) : ''}]\n사용자 메시지: ${m.text}\n\n지침: \`tray-cut\` CLI(또는 MCP 도구)로 프로젝트를 읽고 편집하고, 한국어로 짧게 결과를 보고하세요. 시간은 직접 계산하지 말고 find/say 결과를 쓰고, 원본 미디어는 건드리지 마세요. 먼저 \`tray-cut schema\` 와 \`tray-cut cat <프로젝트>\` 로 현재 상태를 확인하세요.`;
      await chatSend(conn, '🤖 처리 중…', { from: 'ai', kind: 'status', project: m.project || current });
      const r = await runAgent(agent, prompt_, conn.root);
      const txt = (r.out || '').trim() || (r.code === 0 ? '(응답 없음)' : `에이전트 실행 실패(코드 ${r.code}): ${(r.err || '').trim().slice(-300)}`);
      await chatSend(conn, txt.slice(0, 19000), { from: 'ai', kind: 'chat', project: m.project || current });
    }
    busy = false;
  };
  const sub = subscribe(conn, (type, d) => {
    if (type === 'chat') {
      lastChat = Math.max(lastChat, d.id);
      if (own.has(d.id)) return;
      say(fmtMsg(d));
      if (agent && d.from === 'human' && d.kind === 'chat') { queue.push(d); handleAgent().catch(e => say(C.r('에이전트 오류: ' + e.message))); }
    } else if (type === 'ai-status') {
      if (agent) return;
      if (d.connected !== aiOn) { aiOn = d.connected; say(aiOn ? C.g('🟢 AI 연결됨') : C.y('⚪ AI 연결이 끊겼습니다')); }
    } else if (type === 'job') {
      const prev = jobLast.get(d.id) || -1;
      if (d.status === 'running' && d.progress && d.progress.percent !== undefined && d.progress.percent - prev >= 10) { jobLast.set(d.id, d.progress.percent); say(C.dim(`⏳ ${d.command}${d.project ? ' ' + d.project : ''} ${d.progress.percent}% ${d.progress.message || ''}${d.progress.etaSec ? ` (남은 약 ${d.progress.etaSec}초)` : ''}`)); }
    } else if (type === 'file') say(C.dim(`📄 ${d.project}.cut.html ${d.deleted ? '삭제됨' : '변경됨'}`));
  });
  let presence = null;
  if (agent) { presence = setInterval(() => request(conn, 'POST', '/api/chat/presence', {}).catch(() => {}), 20000); request(conn, 'POST', '/api/chat/presence', {}).catch(() => {}); }

  /* ---- 슬래시 명령 ---- */
  async function runSlash(line) {
    const toks = splitCommand(line.slice(1)); if (!toks.length) return;
    const head = toks[0].toLowerCase();
    const sys = { help: () => say(HELP), quit: () => rl_close(), exit: () => rl_close(), who: async () => { const s = await request(conn, 'GET', '/api/chat/status'); say(`서버 ${conn.url}  ·  AI ${s.body.aiConnected ? '🟢 연결' : '⚪ 대기'}  ·  현재 프로젝트 ${current || '(없음)'}`); }, open: () => { say(`확인 화면: ${conn.url}`); if (openBrowser) openBrowser(conn.url); },
      project: async () => { const n = toks[1]; if (!n) return say(`현재 프로젝트: ${current || '(없음)'}`); const l = (await request(conn, 'GET', '/api/projects')).body.projects.map(p => p.name); if (!l.includes(n)) return say(C.r(`프로젝트 "${n}" 가 없습니다. 있는 것: ${l.join(', ') || '(없음)'}`)); current = n; say(C.g(`현재 프로젝트 → ${n}`)); },
      cancel: async () => { const r = await request(conn, 'POST', '/api/cancel', {}); say(`취소 요청: ${r.body.cancelled}개 작업`); } };
    if (sys[head]) return sys[head]();
    // 별칭
    let argv = toks.slice();
    if (head === 'note' && toks.length >= 3 && toks[1] !== 'add' && toks[1] !== 'list' && toks[1] !== 'done') argv = ['note', 'add', ...(current ? [current] : []), '--at', toks[1], '--text', toks.slice(2).join(' '), '--by', 'human'];
    else if (head === 'frame' && toks[1] && !toks[1].startsWith('--')) argv = ['frame', ...(current ? [current] : []), '--at', toks[1], ...toks.slice(2), '--small'];
    else if (head === 'preview' || head === 'p') argv = ['preview', ...(current ? [current] : []), ...toks.slice(1)];
    const parsed = argvParser(argv, { current, projects: (await request(conn, 'GET', '/api/projects')).body.projects.map(p => p.name) });
    const spec = parsed.spec; const body = { args: parsed.args };
    if (parsed.args.stdin === undefined) delete body.args.stdin;
    const r = await request(conn, 'POST', `/api/cmd/${encodeURIComponent(spec.name)}`, body, { timeoutMs: 600000 });
    if (r.status === 202) {
      const jid = r.body.job.id; const t0 = Date.now();
      for (;;) {
        await new Promise(x => setTimeout(x, 400));
        const j = (await request(conn, 'GET', `/api/jobs/${jid}`)).body;
        if (j.status === 'running') { if (Date.now() - t0 > 3 * 3600 * 1000) return say(C.r('시간 초과')); continue; }
        if (j.status === 'done') return say(spec.fmt ? spec.fmt(j.result) : JSON.stringify(j.result, null, 2));
        return say(C.r(`✘ ${j.error ? j.error.error : j.status}`) + (j.error && j.error.hint ? '\n  → ' + j.error.hint : ''));
      }
    }
    if (r.status === 409) return say(C.y('다른 작업이 실행 중입니다. 끝난 뒤 다시 시도하세요.'));
    if (r.status !== 200) return say(C.r(`✘ ${r.body ? r.body.error : r.raw}`) + (r.body && r.body.hint ? '\n  → ' + r.body.hint : ''));
    let res = r.body.result;
    const out = spec.fmt ? spec.fmt(res) : (res && res.ok !== undefined && res.changed !== undefined ? `✔ 반영됨 (오류 ${res.errors}, 경고 ${res.warnings})${res.problems && res.problems.length ? '\n' + res.problems.join('\n') : ''}` : JSON.stringify(res, null, 2));
    say(out);
  }
  let rl_close = () => { closed = true; if (presence) clearInterval(presence); sub.stop(); if (readline_) readline_.close(); };

  return new Promise(resolve => {
    readline_ = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '', terminal: !!process.stdin.isTTY });
    // 파이프 입력 등에서 줄 처리가 끝나기 전에 종료되지 않도록 직렬 처리
    let chain = Promise.resolve();
    readline_.on('close', () => { chain.then(() => { closed = true; if (presence) clearInterval(presence); sub.stop(); process.stdout.write('\n채팅을 종료합니다. (서버는 계속 실행 중이며 `tray-cut serve --stop` 으로 끌 수 있습니다)\n'); resolve(); }); });
    readline_.on('line', line => {
      chain = chain.then(async () => {
        const text = line.trim(); if (!text) return prompt();
        try {
          if (text.startsWith('/')) await runSlash(text);
          else {
            const r = await chatSend(conn, text, { from: 'human', project: current });
            own.add(r.message.id);
            if (agent) { queue.push(r.message); handleAgent().catch(e => say(C.r('에이전트 오류: ' + e.message))); }
            else if (!r.aiConnected) say(C.y('⚪ 아직 AI 가 연결되어 있지 않습니다. 메시지는 저장되었고, AI 가 연결되면 전달됩니다.'));
            else say(C.dim('→ AI 에게 전달됨'));
          }
        } catch (e) { say(C.r('✘ ' + e.message) + (e.hint ? '\n  → ' + e.hint : '')); }
        if (!closed) prompt();
      });
    });
    prompt();
  });
}

function fmtMsg(m) {
  const who = m.from === 'ai' ? C.g('🤖 AI') : m.from === 'human' ? C.c('👤 나') : C.dim('·');
  if (m.from === 'system') return C.dim(`· ${m.text}`);
  if (m.kind === 'status') return C.dim(`🤖 ${m.text}`);
  return `${who}: ${m.text}`;
}

module.exports = { ensureServer, request, subscribe, chatSend, chatLog, chatWait, chatListen, readServerInfo, healthy, repl, splitCommand, runAgent, HELP };
