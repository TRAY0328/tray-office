/*
 * 공식 CLI 자동 연결 · 앱 안 AI 대화 테스트 (브라우저 없이)
 *   실행:  node test/run-cli.js
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = path.resolve(__dirname, '..');
const ops = require(path.join(root, 'server/ops.js'));
const CC = require(path.join(root, 'server/cli-connect.js'));
const { createServer } = require(path.join(root, 'server/server.js'));

let passed = 0, failed = 0; const failures = [];
const queue = []; const test = (name, fn) => queue.push({ name, fn });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tray-cli-'));
const demoSrc = () => fs.readFileSync(path.join(root, 'workspace-template/demo.tp.html'), 'utf8');
function newWs() { const d = tmp(); fs.writeFileSync(path.join(d, 'demo.tp.html'), demoSrc()); return new ops.Workspace(d); }

/** 가짜 공식 CLI: 받은 프롬프트를 파일로 남기고, 작업 폴더에 파일을 하나 만듭니다. */
function stubCli(dir, opts) {
  const p = path.join(dir, 'stub-cli-' + Math.random().toString(36).slice(2) + '.js');
  const body = `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
const prompt = argv.find(a => a.length > 40) || argv.join(' ');
try { fs.writeFileSync('prompt.txt', prompt); } catch (e) {}
${opts && opts.sleepMs ? `setTimeout(() => { console.log('느린 응답'); }, ${opts.sleepMs});` : `try { fs.writeFileSync('ai-touched.txt', 'ok'); } catch (e) {}
console.log('완료: 요청을 반영했습니다.');`}
`;
  fs.writeFileSync(p, body, 'utf8'); fs.chmodSync(p, 0o755); return p;
}
function withEnv(env, fn) {
  const old = {};
  for (const k in env) { old[k] = process.env[k]; if (env[k] == null) delete process.env[k]; else process.env[k] = env[k]; }
  const restore = () => { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } };
  try { const r = fn(); if (r && r.then) return r.finally(restore); restore(); return r; } catch (e) { restore(); throw e; }
}

// ───────── 탐색 ─────────
test('CLI 탐색: TRAY_CLI_BIN_* 로 지정한 공식 CLI 를 찾는다', () => {
  const d = tmp(); const stub = stubCli(d);
  withEnv({ TRAY_CLI_BIN_CLAUDE: stub, TRAY_CLI_BIN_CODEX: null, TRAY_CLI_BIN_GEMINI: null, PATH: '' }, () => {
    const det = CC.detectCli();
    assert.deepStrictEqual(det.map(x => x.id), ['claude']);
    assert.strictEqual(det[0].path, stub);
  });
});
test('CLI 탐색: 하나도 없으면 detected 가 비고 ai.available=false', () => {
  withEnv({ TRAY_CLI_BIN_CLAUDE: null, TRAY_CLI_BIN_CODEX: null, TRAY_CLI_BIN_GEMINI: null, PATH: '/nonexistent-dir' }, () => {
    const st = CC.status(tmp());
    assert.deepStrictEqual(st.detected, []);
    assert.strictEqual(st.ai.available, false);
    assert.ok(st.known.length >= 3, '설치 안내 목록');
  });
});
test('상태 API 모양: platform · path · cli · mcp · known', () => {
  const st = CC.status(tmp());
  for (const k of ['platform', 'appDir', 'workspace', 'path', 'cli', 'known', 'detected', 'connected', 'mcp', 'ai']) assert.ok(k in st, k);
  assert.ok('trayPoint' in st.cli && 'trayDoc' in st.cli);
  assert.ok(st.mcpServer.args.join(' ').includes('mcp'));
});

// ───────── PATH 등록 ─────────
test('PATH 등록: 중복이면 아무 것도 바꾸지 않고, POSIX 에서는 심볼릭 링크/안내', () => {
  const r = CC.registerPath(CC.APP_DIR, { dryRun: true });
  assert.ok(['posix', 'symlink', 'registry', 'skipped', 'dry-run'].includes(r.method), r.method);
  if (process.platform !== 'win32') assert.strictEqual(typeof r.hint, 'string');
});

// ───────── MCP 등록 ─────────
test('MCP 등록(파일 병합): claude · gemini JSON, codex TOML — 백업 후 병합', () => {
  const home = tmp(); const ws = tmp();
  withEnv({ HOME: home, USERPROFILE: home }, () => {
    const claude = CC.registerMcpFile(CC.byId('claude'), ws);
    assert.ok(claude.ok, JSON.stringify(claude));
    const cj = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
    assert.ok(cj.mcpServers['tray-office'], 'claude mcpServers');
    assert.ok(cj.mcpServers['tray-office'].args.join(' ').includes(ws));

    const gem = CC.registerMcpFile(CC.byId('gemini'), ws);
    assert.ok(gem.ok);
    const gj = JSON.parse(fs.readFileSync(path.join(home, '.gemini/settings.json'), 'utf8'));
    assert.ok(gj.mcpServers['tray-office']);

    const codex = CC.registerMcpFile(CC.byId('codex'), ws);
    assert.ok(codex.ok, JSON.stringify(codex));
    const toml = fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8');
    assert.ok(/\[mcp_servers\.tray-office\]/.test(toml), toml);
    assert.ok(toml.includes('mcp'), toml);

    // 두 번째 등록은 파일을 하나로 유지(중복 블록 없음)
    CC.registerMcpFile(CC.byId('codex'), ws);
    const toml2 = fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8');
    assert.strictEqual((toml2.match(/\[mcp_servers\.tray-office\]/g) || []).length, 1, 'TOML 중복 없음');
    assert.ok(fs.readdirSync(path.join(home, '.codex')).some(f => f.includes('.bak-')), '백업 파일');
    assert.ok(CC.mcpRegistered(CC.byId('claude'), ws));
  });
});
test('MCP 등록: 기존 JSON 내용(다른 서버·설정)을 보존한다', () => {
  const home = tmp(); const ws = tmp();
  withEnv({ HOME: home, USERPROFILE: home }, () => {
    fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini/settings.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }, null, 2));
    const r = CC.registerMcpFile(CC.byId('gemini'), ws);
    assert.ok(r.ok);
    const j = JSON.parse(fs.readFileSync(path.join(home, '.gemini/settings.json'), 'utf8'));
    assert.strictEqual(j.theme, 'dark'); assert.ok(j.mcpServers.other); assert.ok(j.mcpServers['tray-office']);
    assert.ok(r.backup && fs.existsSync(r.backup), '백업 파일이 남는다');
  });
});

// ───────── 프롬프트 · 대화 ─────────
test('프롬프트: 작업 폴더 · 열려 있는 파일 · CLI 안내를 포함한다', () => {
  const p = CC.buildPrompt('3번 슬라이드를 고쳐 줘', { workspace: '/tmp/ws', kind: 'deck', name: 'demo' });
  assert.ok(p.includes('/tmp/ws'));
  assert.ok(p.includes('demo.tp.html'));
  assert.ok(p.includes('3번 슬라이드를 고쳐 줘'));
  assert.ok(/validate/.test(p));
});
test('대화: 연결된 CLI 를 작업 폴더에서 실행하고 응답을 돌려준다', async () => {
  const d = tmp(); const stub = stubCli(d); const ws = tmp();
  await withEnv({ TRAY_CLI_BIN_CLAUDE: stub, TRAY_CLI_BIN_CODEX: null, TRAY_CLI_BIN_GEMINI: null }, async () => {
    const r = await CC.chat({ workspace: ws, cli: 'claude', message: '슬라이드 추가해 줘', kind: 'deck', name: 'demo' });
    assert.ok(r.ok, JSON.stringify(r));
    assert.ok(/완료/.test(r.text), r.text);
    assert.strictEqual(r.cli, 'claude');
    assert.ok(fs.existsSync(path.join(ws, 'ai-touched.txt')), '작업 폴더(cwd)에서 실행됨');
    assert.ok(fs.readFileSync(path.join(ws, 'prompt.txt'), 'utf8').includes('demo.tp.html'), '파일 컨텍스트 전달');
  });
});
test('대화: CLI 가 없으면 ok:false + 설치 안내(no-cli)', async () => {
  await withEnv({ TRAY_CLI_BIN_CLAUDE: null, TRAY_CLI_BIN_CODEX: null, TRAY_CLI_BIN_GEMINI: null, PATH: '/nonexistent-dir' }, async () => {
    const r = await CC.chat({ workspace: tmp(), message: 'hi' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'no-cli');
    assert.ok(Array.isArray(r.known) && r.known.length >= 3);
  });
});

// ───────── HTTP API ─────────
test('HTTP /api/cli/status · /api/cli/connect · /api/ai/chat', async () => {
  const d = tmp(); const stub = stubCli(d); const ws = newWs();
  await withEnv({ TRAY_CLI_BIN_CLAUDE: stub, TRAY_CLI_BIN_CODEX: null, TRAY_CLI_BIN_GEMINI: null, HOME: d, USERPROFILE: d, TRAY_NO_PATH_REGISTER: '1' }, async () => {
    const srv = createServer({ workspace: ws }); const { url } = await srv.listenAuto(0);
    const j = async (p, o) => { const r = await fetch(url + p, o); return { status: r.status, body: await r.json() }; };
    const post = (p, b) => j(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    try {
      const st = await j('/api/cli/status');
      assert.strictEqual(st.status, 200);
      assert.strictEqual(st.body.detected[0].id, 'claude');
      const con = await post('/api/cli/connect', { cli: 'all', registerPath: false });
      assert.strictEqual(con.status, 200);
      assert.strictEqual(con.body.results[0].id, 'claude');
      assert.ok(con.body.status.connected.includes('claude'), JSON.stringify(con.body.status.connected));
      const chat = await post('/api/ai/chat', { cli: 'claude', message: '고쳐 줘', kind: 'deck', name: 'demo' });
      assert.strictEqual(chat.status, 200);
      assert.ok(chat.body.ok, JSON.stringify(chat.body));
      assert.ok(fs.existsSync(path.join(ws.root, 'ai-touched.txt')));
      // CSRF 방어: JSON 이 아닌 본문은 거부
      const bad = await j('/api/ai/chat', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
      assert.strictEqual(bad.status, 415);
    } finally { await srv.close(); }
  });
});

// ───────── 실행 ─────────
(async () => {
  for (const t of queue) {
    try { await t.fn(); passed++; console.log('  ✓ ' + t.name); }
    catch (e) { failed++; failures.push(t.name); console.log('  ✗ ' + t.name + '\n      ' + String(e && e.message || e).split('\n').join('\n      ')); }
  }
  console.log(`\n${passed}개 통과, ${failed}개 실패`);
  process.exit(failed ? 1 : 0);
})();
