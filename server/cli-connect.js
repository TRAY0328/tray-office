/*
 * TRAY Office · 공식 CLI 자동 연결 시스템
 *
 *  1) PATH 등록 — 설치 폴더의 tray-point.cmd / tray-doc.cmd / tray-office.cmd 를
 *     터미널 어디서나 실행할 수 있게 사용자 PATH(HKCU\Environment)에 안전하게 추가합니다.
 *     (이미 있으면 아무 것도 하지 않고, 바꾸기 전에 원래 값을 파일로 백업합니다.)
 *  2) 공식 AI CLI 탐색 — claude(Claude Code) / codex(Codex CLI) / gemini(Gemini CLI)를
 *     `where`(Windows) · `which`(macOS/Linux) · PATH 직접 검사로 찾습니다.
 *  3) MCP 자동 등록 — 찾은 공식 CLI 에 TRAY Office 공식 MCP 서버(server/mcp.js)와
 *     작업 폴더를 등록합니다. CLI 자체 명령(claude mcp add …)을 먼저 쓰고,
 *     안 되면 설정 파일(~/.claude.json, ~/.codex/config.toml, ~/.gemini/settings.json)을
 *     백업 후 안전하게 병합합니다.
 *  4) 앱 안 AI 대화창이 부르는 chat() — 연결된 공식 CLI 를 그대로 실행해
 *     작업 폴더의 파일을 고치게 하고, 결과 텍스트를 돌려줍니다.
 *
 *  외부 라이브러리 0개. Node 내장 모듈만 사용합니다.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const IS_WIN = process.platform === 'win32';
const APP_DIR = path.resolve(__dirname, '..');
const MCP_SCRIPT = path.join(APP_DIR, 'server', 'mcp.js');
const CLI_SCRIPT = path.join(APP_DIR, 'bin', 'tray-point.js');
const CUT_SCRIPT = path.join(APP_DIR, 'third_party', 'tray-cut', 'bin', 'tray-cut.js');

// 공식 AI CLI 목록 (여기에 없는 CLI 는 '기타'로만 보여 줍니다)
const KNOWN = [
  {
    id: 'claude', label: 'Claude Code', bin: 'claude', envKey: 'TRAY_CLI_BIN_CLAUDE',
    install: 'npm install -g @anthropic-ai/claude-code',
    docs: 'https://docs.claude.com/en/docs/claude-code/quickstart',
    args: prompt => ['-p', prompt, '--output-format', 'text', '--permission-mode', 'acceptEdits'],
  },
  {
    id: 'codex', label: 'Codex CLI', bin: 'codex', envKey: 'TRAY_CLI_BIN_CODEX',
    install: 'npm install -g @openai/codex',
    docs: 'https://developers.openai.com/codex/cli/',
    args: prompt => ['exec', '--full-auto', prompt],
  },
  {
    id: 'gemini', label: 'Gemini CLI', bin: 'gemini', envKey: 'TRAY_CLI_BIN_GEMINI',
    install: 'npm install -g @google/gemini-cli',
    docs: 'https://github.com/google-gemini/gemini-cli',
    args: prompt => ['-p', prompt, '--yolo'],
  },
];
const byId = id => KNOWN.find(k => k.id === id) || null;

// ───────────────────────── 실행 파일 탐색 ─────────────────────────
function exts() { return IS_WIN ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : ['']; }

function isExecutableFile(p) {
  try { const st = fs.statSync(p); if (!st.isFile()) return false; } catch (e) { return false; }
  if (IS_WIN) return true;
  try { fs.accessSync(p, fs.constants.X_OK); return true; } catch (e) { return false; }
}

/** PATH 디렉터리들을 직접 훑어 실행 파일을 찾습니다(where/which 없이도 동작). */
function scanPath(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const want = names.map(n => n.toLowerCase());
  for (const dir of dirs) {
    for (const ext of exts()) {
      for (const n of names) {
        const cand = path.join(dir, n + ext);
        if (isExecutableFile(cand)) return cand;
      }
    }
  }
  return null;
}

/** where(Windows) / which(macOS·Linux) 로도 한 번 확인합니다. */
function whichSync(name) {
  try {
    const r = cp.spawnSync(IS_WIN ? 'where' : 'which', [name], { encoding: 'utf8', timeout: 4000, windowsHide: true });
    if (r.status === 0 && r.stdout) {
      const first = r.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0];
      if (first && isExecutableFile(first)) return first;
    }
  } catch (e) { /* where/which 가 없으면 무시 */ }
  return null;
}

/** 공식 CLI 하나를 찾습니다. 테스트용으로 TRAY_CLI_BIN_<ID> 환경변수로 덮어쓸 수 있습니다. */
function findCli(def) {
  const override = def.envKey && process.env[def.envKey];
  if (override) {
    if (isExecutableFile(override) || override.includes(path.sep) || override.includes('/')) return { path: override, via: 'env' };
  }
  const p = whichSync(def.bin) || scanPath([def.bin]);
  return p ? { path: p, via: p === override ? 'env' : 'path' } : null;
}

/** 설치 폴더의 CLI 런처(tray-point.cmd 등)가 PATH 로 실행되는지 확인합니다. */
function findLauncher(name) {
  const dir = APP_DIR;
  for (const ext of exts()) { const p = path.join(dir, name + ext); if (isExecutableFile(p)) return p; }
  const onPath = whichSync(name) || scanPath([name]);
  return onPath || null;
}

// ───────────────────────── PATH 등록 ─────────────────────────
function readUserPathRaw() {
  if (!IS_WIN) return null;
  try {
    const r = cp.spawnSync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], { encoding: 'utf8', timeout: 6000, windowsHide: true });
    if (r.status !== 0 || !r.stdout) return { ok: true, value: '', missing: true };
    const m = /Path\s+REG_[A-Z_]+\s+(.*)/i.exec(r.stdout.replace(/\r/g, ''));
    return { ok: true, value: m ? m[1].trim() : '' };
  } catch (e) { return { ok: false, error: e.message }; }
}

function pathEntries(value) {
  return String(value || '').split(';').map(s => s.trim()).filter(Boolean);
}

function registerPath(dir, opts) {
  opts = opts || {};
  dir = dir || APP_DIR;
  const status = { platform: process.platform, dir, registered: false, changed: false, backup: null, method: null, entries: [] };
  const norm = p => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  if (!IS_WIN) {
    // macOS/Linux: 셸 프로필을 건드리지 않고, 안내만 합니다(필요하면 심볼릭 링크).
    const bin = path.join(os.homedir(), '.local', 'bin');
    status.method = 'posix';
    status.registered = pathEntries(process.env.PATH || '').some(p => norm(p) === norm(dir)) || pathEntries(process.env.PATH || '').some(p => norm(p) === norm(bin));
    if (!status.registered && opts.symlink !== false) {
      try {
        fs.mkdirSync(bin, { recursive: true });
        const target = path.join(dir, 'bin', 'tray-point.js');
        const link = path.join(bin, 'tray-point');
        if (fs.existsSync(target)) { try { fs.unlinkSync(link); } catch (e) {} fs.symlinkSync(target, link); status.method = 'symlink'; status.registered = true; status.link = link; }
      } catch (e) { status.error = e.message; }
    }
    status.hint = status.registered ? '' : `터미널에서 쓰려면: export PATH="${dir}/bin:$PATH"`;
    return status;
  }
  if (process.env.TRAY_NO_PATH_REGISTER) { status.method = 'skipped'; status.hint = 'TRAY_NO_PATH_REGISTER 로 건너뜀'; return status; }

  const cur = readUserPathRaw();
  if (!cur || cur.ok === false) { status.error = (cur && cur.error) || 'PATH 를 읽지 못했습니다'; return status; }
  const entries = pathEntries(cur.value);
  status.entries = entries;
  if (entries.some(e => norm(e) === norm(dir))) { status.registered = true; status.method = 'registry'; return status; }

  // 백업 → 새 값 → 레지스트리 쓰기 (PowerShell SetEnvironmentVariable 은 길이 제한이 없습니다)
  const backupDir = path.join(APP_DIR, '.tray');
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const bf = path.join(backupDir, `user-path-backup-${Date.now()}.txt`);
    fs.writeFileSync(bf, cur.value, 'utf8');
    status.backup = bf;
  } catch (e) { /* 백업 실패해도 아래 검증을 통과해야만 씁니다 */ }
  const next = [...entries, dir].join(';');
  const ps = `$p=[Environment]::GetEnvironmentVariable('Path','User'); if($p){ if(-not ($p.Split(';') -contains '${dir.replace(/'/g, "''")}')){ [Environment]::SetEnvironmentVariable('Path', $p.TrimEnd(';') + ';${dir.replace(/'/g, "''")}','User') } } else { [Environment]::SetEnvironmentVariable('Path','${dir.replace(/'/g, "''")}','User') }`;
  let writeErr = null;
  try {
    if (opts.dryRun) { status.changed = true; status.method = 'dry-run'; status.nextValue = next; }
    else {
      const r = cp.spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 15000, windowsHide: true });
      if (r.status !== 0) writeErr = (r.stderr || r.stdout || '').trim() || `exit ${r.status}`;
    }
  } catch (e) { writeErr = e.message; }
  if (!opts.dryRun) {
    const after = readUserPathRaw();
    status.registered = !!(after && after.ok && pathEntries(after.value).some(e => norm(e) === norm(dir)));
    status.changed = status.registered;
    status.method = 'registry';
  }
  if (writeErr && !status.registered) status.error = writeErr;
  return status;
}

// ───────────────────────── MCP 등록 ─────────────────────────
function mcpConfig(workspace) {
  return { command: IS_WIN ? 'node' : 'node', args: [CLI_SCRIPT, 'mcp', '--root', workspace || ''], env: {} };
}

function backupFile(file) {
  try {
    if (!fs.existsSync(file)) return null;
    const bak = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, bak);
    return bak;
  } catch (e) { return null; }
}

function readJson(file, fallback) {
  try { const t = fs.readFileSync(file, 'utf8'); return t.trim() ? JSON.parse(t) : fallback; } catch (e) { return fallback; }
}

function writeJsonSafe(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

/** TOML 에 [mcp_servers.<name>] 블록을 안전하게 병합합니다(기존 내용 유지). */
function mergeTomlMcp(text, name, cfg) {
  const q = s => JSON.stringify(String(s));
  const block = `[mcp_servers.${name}]\ncommand = ${q(cfg.command)}\nargs = [${(cfg.args || []).map(q).join(', ')}]\n`;
  const re = new RegExp(`^\\[mcp_servers\\.${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]\\s*$`, 'm');
  if (re.test(text)) {
    // 기존 블록을 새 블록으로 교체(다음 섹션 전까지)
    const lines = text.split(/\r?\n/);
    const out = [];
    let skip = false;
    for (const ln of lines) {
      if (re.test(ln.trim())) { skip = true; out.push(...block.trimEnd().split('\n')); continue; }
      if (skip) { if (/^\s*\[/.test(ln)) skip = false; else continue; }
      out.push(ln);
    }
    return out.join('\n').replace(/\n{3,}$/, '\n');
  }
  return text.replace(/\s*$/, '\n\n') + block;
}

const MCP_NAME = 'tray-office';

function mcpTarget(def) {
  const home = os.homedir();
  if (def.id === 'claude') return { kind: 'json', file: path.join(home, '.claude.json'), key: 'mcpServers' };
  if (def.id === 'codex') return { kind: 'toml', file: path.join(home, '.codex', 'config.toml') };
  if (def.id === 'gemini') return { kind: 'json', file: path.join(home, '.gemini', 'settings.json'), key: 'mcpServers' };
  return null;
}

function mcpRegistered(def, workspace) {
  const t = mcpTarget(def);
  if (!t) return false;
  try {
    if (t.kind === 'json') { const j = readJson(t.file, null); return !!(j && j[t.key] && j[t.key][MCP_NAME]); }
    const txt = fs.readFileSync(t.file, 'utf8');
    return new RegExp(`^\\[mcp_servers\\.${MCP_NAME}\\]`, 'm').test(txt);
  } catch (e) { return false; }
}

function registerMcpCli(def, workspace) {
  const cfg = mcpConfig(workspace);
  const args = def.id === 'claude'
    ? ['mcp', 'add', MCP_NAME, '--scope', 'user', '--', cfg.command, ...cfg.args]
    : ['mcp', 'add', MCP_NAME, '--', cfg.command, ...cfg.args];
  try {
    const r = cp.spawnSync(def.bin, args, { encoding: 'utf8', timeout: 25000, windowsHide: true, shell: IS_WIN });
    if (r.status === 0) return { ok: true, method: 'cli' };
    return { ok: false, method: 'cli', error: ((r.stderr || r.stdout) || '').trim().slice(0, 400) };
  } catch (e) { return { ok: false, method: 'cli', error: e.message } }
}

function registerMcpFile(def, workspace) {
  const t = mcpTarget(def);
  if (!t) return { ok: false, error: '지원하지 않는 CLI' };
  const cfg = mcpConfig(workspace);
  try {
    fs.mkdirSync(path.dirname(t.file), { recursive: true });
    const backup = backupFile(t.file);
    if (t.kind === 'json') {
      const j = readJson(t.file, {});
      j[t.key] = j[t.key] || {};
      j[t.key][MCP_NAME] = { command: cfg.command, args: cfg.args, env: cfg.env || {} };
      writeJsonSafe(t.file, j);
    } else {
      const old = fs.existsSync(t.file) ? fs.readFileSync(t.file, 'utf8') : '';
      fs.writeFileSync(t.file, mergeTomlMcp(old, MCP_NAME, cfg), 'utf8');
    }
    return { ok: mcpRegistered(def, workspace), method: 'file', file: t.file, backup };
  } catch (e) { return { ok: false, error: e.message, file: t.file }; }
}

function connectCli(id, workspace) {
  const def = byId(id);
  if (!def) return { id, ok: false, error: `알 수 없는 CLI: ${id}` };
  const found = findState(def);
  if (!found) return { id, ok: false, error: '설치되어 있지 않습니다', install: def.install, docs: def.docs };
  const viaCli = registerMcpCli(def, workspace);
  let res = viaCli;
  if (!viaCli.ok || !mcpRegistered(def, workspace)) {
    const viaFile = registerMcpFile(def, workspace);
    res = viaFile.ok ? viaFile : Object.assign({}, viaFile, { cliError: viaCli.error });
  }
  return Object.assign({ id, label: def.label, path: found.path }, res);
}

// ───────────────────────── 상태 ─────────────────────────
function findState(def) { return findCli(def); }

function detectCli() {
  const out = [];
  for (const def of KNOWN) {
    const f = findCli(def);
    if (f) out.push({ id: def.id, label: def.label, path: f.path, via: f.via, install: def.install, docs: def.docs });
  }
  return out;
}

function stateFile(workspace) { return path.join(workspace || APP_DIR, '.tray', 'cli-connect.json'); }

function readState(workspace) { try { return JSON.parse(fs.readFileSync(stateFile(workspace), 'utf8')); } catch (e) { return null; } }

function writeState(workspace, obj) {
  try {
    const f = stateFile(workspace);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(obj, null, 2), 'utf8');
  } catch (e) { /* 상태 기록 실패는 치명적이지 않음 */ }
}

function status(workspace) {
  const ws = workspace || APP_DIR;
  const detected = detectCli();
  const launchers = {
    trayPoint: findLauncher('tray-point'),
    trayDoc: findLauncher('tray-doc'),
    trayOffice: findLauncher('tray-office'),
  };
  const connected = detected.filter(d => mcpRegistered(byId(d.id), ws)).map(d => d.id);
  const pathInfo = IS_WIN ? pathEntries((readUserPathRaw() || {}).value) : pathEntries(process.env.PATH || '');
  const pathRegistered = pathInfo.some(p => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase() === path.resolve(APP_DIR).replace(/[\\/]+$/, '').toLowerCase());
  return {
    ok: true,
    platform: process.platform,
    appDir: APP_DIR,
    workspace: ws,
    path: { registered: pathRegistered, dir: APP_DIR, entries: pathInfo.length },
    cli: {
      trayPoint: { available: !!launchers.trayPoint, path: launchers.trayPoint },
      trayDoc: { available: !!launchers.trayDoc, path: launchers.trayDoc },
      trayOffice: { available: !!launchers.trayOffice, path: launchers.trayOffice },
    },
    known: KNOWN.map(k => ({ id: k.id, label: k.label, install: k.install, docs: k.docs })),
    detected,
    connected,
    mcp: KNOWN.reduce((a, k) => { a[k.id] = mcpRegistered(k, ws); return a; }, {}),
    mcpServer: { name: MCP_NAME, command: 'node', args: [CLI_SCRIPT, 'mcp', '--root', ws] },
    ai: { available: detected.length > 0, default: (connected[0] || (detected[0] && detected[0].id) || null) },
    state: readState(ws),
    hint: detected.length ? (connected.length ? '' : '감지된 공식 CLI에 MCP 를 아직 연결하지 않았습니다. "자동 연결"을 누르세요.') : 'claude · codex · gemini 같은 공식 AI CLI 가 설치되어 있지 않습니다. 설치 안내를 참고하세요.',
  };
}

/** 앱 시작 시: PATH 확인 → 공식 CLI 탐색 → 아직 연결 안 된 CLI 자동 연결 → 상태 기록 */
function autoConnect(opts) {
  opts = opts || {};
  const ws = opts.workspace || APP_DIR;
  const rec = { at: new Date().toISOString(), platform: process.platform, path: null, connected: [], errors: [] };
  if (opts.registerPath !== false) {
    try { rec.path = registerPath(APP_DIR, { dryRun: !!opts.dryRun }); } catch (e) { rec.errors.push({ step: 'path', error: e.message }); }
  }
  let detected = [];
  try { detected = detectCli(); } catch (e) { rec.errors.push({ step: 'detect', error: e.message }); }
  for (const d of detected) {
    const def = byId(d.id);
    if (mcpRegistered(def, ws)) { rec.connected.push({ id: d.id, ok: true, method: 'already' }); continue; }
    const r = connectCli(d.id, ws);
    rec.connected.push({ id: d.id, ok: !!r.ok, method: r.method, error: r.error });
    if (!r.ok) rec.errors.push({ step: 'connect:' + d.id, error: r.error });
  }
  rec.detected = detected.map(d => ({ id: d.id, path: d.path }));
  rec.status = status(ws);
  writeState(ws, rec);
  return rec;
}

// ───────────────────────── 앱 안 AI 대화 ─────────────────────────
const KIND_LABEL = { deck: '코드포인트(발표, .tp.html)', doc: '코글(문서, .kg.html)', sheet: '코셀(시트, .cs.html)', cut: 'TRAY Cut(영상, .cut.html)' };

function buildPrompt(message, ctx) {
  ctx = ctx || {};
  const ws = ctx.workspace || APP_DIR;
  const lines = [];
  lines.push('너는 TRAY Office 앱 안에서 실행되는 AI 도우미다. 사용자의 요청에 따라 작업 폴더의 파일을 직접 고친다.');
  lines.push(`작업 폴더: ${ws}`);
  if (ctx.kind && ctx.name) {
    const ext = ctx.kind === 'deck' ? 'tp' : ctx.kind === 'doc' ? 'kg' : ctx.kind === 'cut' ? 'cut' : 'cs';
    const file = `${ctx.name}.${ext}.html`;
    lines.push(`지금 화면에 열려 있는 파일: ${file} (${KIND_LABEL[ctx.kind] || ctx.kind}) — 사용자가 이 파일을 보고 있다. 특별한 말이 없으면 이 파일을 고쳐라.`);
  }
  if (ctx.kind === 'cut') {
    lines.push(`영상은 TRAY Cut 프로젝트(.cut.html)다. 문법·태그·프리셋은 \`node "${CUT_SCRIPT}" --dir "${ws}" schema\` 로, 검사는 \`... validate <이름>\`, 미리보기·렌더는 \`... preview|render <이름>\` 로 한다.`);
    lines.push('시간 숫자를 직접 계산하지 말고 `find`/`transcript` 결과를 쓰고, 원본 미디어는 절대 수정하지 마세요. 렌더·미리보기에는 ffmpeg 가 필요하다.');
  } else {
    lines.push('파일 형식은 TRAY Office 코드(.tp.html/.kg.html/.cs.html)이며, 태그·속성은 `node "' + CLI_SCRIPT + '" schema`(문서는 doc schema, 시트는 sheet schema)로 확인할 수 있다.');
    lines.push('고친 뒤에는 `node "' + CLI_SCRIPT + '" validate <이름>` 로 문법을 검사하고, 넘침이 의심되면 check/shot 으로 확인하라.');
  }
  lines.push('답변은 사용자가 읽기 쉽게 한국어로 짧게 하고, 무엇을 바꿨는지 bullet 로 정리하라.');
  if (ctx.hint) lines.push(`추가 정보: ${ctx.hint}`);
  lines.push('');
  lines.push('[사용자 요청]');
  lines.push(String(message || '').trim());
  return lines.join('\n');
}

function resolveCli(id) {
  const def = byId(id);
  if (def) { const f = findCli(def); if (f) return { def, path: f.path }; }
  // id 가 없으면 처음 발견된 CLI
  for (const d of KNOWN) { const f = findCli(d); if (f) return { def: d, path: f.path }; }
  return null;
}

function chat(opts) {
  return new Promise(resolve => {
    const o = opts || {};
    const ws = o.workspace || APP_DIR;
    const found = resolveCli(o.cli);
    if (!found) {
      return resolve({ ok: false, error: 'no-cli', message: '공식 AI CLI(claude·codex·gemini)가 설치되어 있지 않습니다. 설치 안내를 확인하거나 자동 연결을 눌러 주세요.', known: KNOWN.map(k => ({ id: k.id, label: k.label, install: k.install, docs: k.docs })) });
    }
    const prompt = buildPrompt(o.message, { workspace: ws, kind: o.kind, name: o.name, hint: o.hint });
    const args = found.def.args(prompt);
    const timeout = Math.max(5000, Math.min(600000, o.timeout || 180000));
    const started = Date.now();
    let out = '', err = '', done = false;
    let child;
    const finish = r => { if (done) return; done = true; resolve(Object.assign({ cli: found.def.id, label: found.def.label, ms: Date.now() - started }, r)); };
    try {
      child = cp.spawn(found.path, args, { cwd: ws, env: Object.assign({}, process.env, { NO_COLOR: '1', FORCE_COLOR: '0' }), shell: IS_WIN, windowsHide: true });
    } catch (e) {
      return finish({ ok: false, error: 'spawn', message: e.message });
    }
    const timer = setTimeout(() => {
      try { if (IS_WIN) cp.spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); else child.kill('SIGKILL'); } catch (e) {}
      finish({ ok: false, error: 'timeout', message: `AI CLI 응답이 ${Math.round(timeout / 1000)}초 안에 오지 않아 중단했습니다.`, text: out.trim() });
    }, timeout);
    child.stdout.on('data', d => { out += d.toString(); if (out.length > 400000) out = out.slice(-200000); });
    child.stderr.on('data', d => { err += d.toString(); if (err.length > 60000) err = err.slice(-30000); });
    child.on('error', e => { clearTimeout(timer); finish({ ok: false, error: 'spawn', message: e.message }); });
    child.on('close', code => {
      clearTimeout(timer);
      const text = out.trim();
      if (code === 0 || text) return finish({ ok: true, code, text, stderr: err.trim().slice(-4000) });
      finish({ ok: false, code, error: 'exit', message: (err.trim() || `CLI 가 코드 ${code} 로 끝났습니다.`).slice(-2000), stderr: err.trim().slice(-4000) });
    });
  });
}

module.exports = {
  KNOWN, byId, APP_DIR, MCP_SCRIPT, CLI_SCRIPT, MCP_NAME,
  findCli, detectCli, scanPath, whichSync, findLauncher,
  registerPath, readUserPathRaw, mcpConfig, mcpTarget, mcpRegistered, registerMcpCli, registerMcpFile, connectCli,
  status, autoConnect, readState, writeState, buildPrompt, chat,
};
