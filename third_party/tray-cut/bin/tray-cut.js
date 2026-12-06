#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { COMMANDS } = require('../server/api');
const { parseArgv } = require('../server/cli-parse');
const { Workspace } = require('../server/workspace');
const { CutError } = require('../engine/errors');
const CC = require('../server/chat-client');
const pkg = require('../package.json');

const HELP_TOP = `TRAY Cut ${pkg.version} — AI가 코드로 편집하는 영상 편집기 (프로젝트 = 텍스트 .cut.html)

사용법: tray-cut [--dir 작업폴더] [--json] <명령> [인자]

실시간 작업 (채팅)
  chat [프로젝트] [--agent "claude -p"]   사람용 채팅: 서버 자동 연결 + 실시간 진행 + /명령
  chat listen                            AI용: 사람 메시지를 한 줄 JSON 으로 계속 출력(스트리밍)
  chat send "내용"                        AI용: 답변/상태 전송      chat wait [--since N]  다음 사람 메시지까지 대기
  chat log [--since N]                   대화 기록
  serve [--port N] [--open]              확인 화면(브라우저) + API 서버     serve --stop  서버 종료
  mcp                                    MCP(stdio) 서버

편집 워크플로 (권장 순서)
  doctor → new → analyze → transcript/find 로 구간 파악 → clip 편집 → validate → plan → preview → frame/review 확인 → render
  (시간 숫자를 직접 계산하지 말고 say / find 결과를 쓰세요. 원본 미디어는 절대 수정되지 않습니다.)

명령 목록
`;

function globalFlags(argv) {
  const out = { dir: process.env.TRAY_CUT_DIR || process.cwd(), json: false }; const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') { out.dir = argv[++i]; if (!out.dir) throw new CutError('--dir 에 폴더가 필요합니다.', { code: 'ARGS' }); }
    else if (argv[i] === '--json') out.json = true;
    else if (argv[i] === '--no-color') process.env.NO_COLOR = '1';
    else rest.push(argv[i]);
  }
  return { g: out, rest };
}

function printHelp() {
  const rows = Object.values(COMMANDS).map(c => `  ${(c.name + (c.pos.length ? ' ' + c.pos.map(p => '<' + p + '>').join(' ') : '')).padEnd(38)} ${c.desc}`);
  console.log(HELP_TOP + rows.join('\n') + '\n');
}

function printError(e, json) {
  if (json) { console.error(JSON.stringify(e instanceof CutError ? e.toJSON() : { message: e.message })); return; }
  if (e instanceof CutError) {
    console.error(`오류: ${e.message}`);
    if (e.hint) console.error(`  → ${e.hint}`);
    if (e.candidates && e.candidates.length && e.code !== 'VALIDATION' && e.code !== 'WOULD_ADD_ERRORS') console.error('  후보: ' + e.candidates.slice(0, 6).map(c => typeof c === 'string' ? c : (c.at ? `[${c.at}] ${c.text}` : (c.text ? `${c.text}` : JSON.stringify(c)))).join(' | '));
  } else console.error('내부 오류: ' + (e && e.stack || e));
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true, shell: false }).on('error', () => {}).unref(); } catch (_) { /* */ }
}

async function readStdin() { if (process.stdin.isTTY) return undefined; let s = ''; process.stdin.setEncoding('utf8'); for await (const c of process.stdin) s += c; return s; }

/** 서버가 떠 있으면 사람이 볼 수 있도록 채팅에 한 줄 남긴다(자동 기동은 하지 않음, 실패는 무시). */
async function notifyChat(root, text, project) {
  try { const info = CC.readServerInfo(root); if (!info || !(await CC.healthy(info, root))) return; await CC.chatSend(info, text, { from: 'system', kind: 'event', project }); } catch (_) { /* */ }
}
const NOTIFY = /^(clip|node|title|audio|fx|captions|transition|track|output|note add|note done|undo|write|new|batch)/;

async function main() {
  let { g, rest } = globalFlags(process.argv.slice(2));
  const cmd = rest[0];
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return printHelp();
  if (cmd === 'version' || cmd === '--version') return console.log(pkg.version);
  const root = path.resolve(g.dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new CutError(`작업폴더가 없습니다: ${root}`, { code: 'NO_DIR' });

  /* ----- serve ----- */
  if (cmd === 'serve') {
    const a = rest.slice(1);
    if (a.includes('--stop')) {
      const info = CC.readServerInfo(root);
      if (!info || !(await CC.healthy(info, root))) return console.log('실행 중인 서버가 없습니다.');
      try { process.kill(info.pid, 'SIGTERM'); console.log('서버 종료 요청을 보냈습니다.'); } catch (e) { console.error('종료 실패: ' + e.message); }
      return;
    }
    const existing = CC.readServerInfo(root);
    if (existing && await CC.healthy(existing, root)) { console.log(`이미 실행 중입니다: ${existing.url}`); if (a.includes('--open')) openBrowser(existing.url); return; }
    const { createServer } = require('../server/http');
    const pi = a.indexOf('--port'); const port = pi >= 0 ? Number(a[pi + 1]) : 0;
    if (pi >= 0 && !(port >= 0 && port < 65536)) throw new CutError('--port 값이 올바르지 않습니다.', { code: 'ARGS' });
    const srv = createServer({ root, port });
    const info = await srv.listen();
    if (!a.includes('--quiet')) console.log(`TRAY Cut 서버 실행 중: ${info.url}\n작업폴더: ${info.root}\n종료: Ctrl+C`);
    if (a.includes('--open')) openBrowser(info.url);
    const stop = async () => { await srv.close(); process.exit(0); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
    return new Promise(() => {});
  }

  /* ----- mcp ----- */
  if (cmd === 'mcp') return require('../server/mcp').run(root);

  /* ----- chat ----- */
  if (cmd === 'chat') {
    const sub = rest[1];
    const getConn = async () => CC.ensureServer(root);
    const flag = (name, def) => { const i = rest.indexOf('--' + name); return i >= 0 ? rest[i + 1] : def; };
    if (sub === 'listen') { const conn = await getConn(); const since = flag('since'); return CC.chatListen(conn, { since: since !== undefined ? Number(since) : undefined }); }
    if (sub === 'send') {
      const conn = await getConn(); const from = flag('from', 'ai'); const kind = flag('kind', 'chat'); const project = flag('project');
      const words = rest.slice(2).filter((x, i, a) => !x.startsWith('--') && !['--from', '--kind', '--project'].includes(a[i - 1]));
      let text = words.join(' '); if (!text) text = (await readStdin()) || '';
      const r = await CC.chatSend(conn, text, { from, kind, project }); return console.log(g.json ? JSON.stringify(r) : `전송됨 (#${r.message.id})${r.aiConnected ? '' : ' — 참고: 연결된 AI 청취자 없음'}`);
    }
    if (sub === 'wait') {
      const conn = await getConn(); let since = flag('since'); const to = Number(flag('timeout', '60'));
      if (since === undefined) since = (await CC.chatLog(conn, 0, 1)).lastId || 0;
      const t0 = Date.now(); let r;
      do { r = await CC.chatWait(conn, Number(since), Math.min(25, to)); } while (!r.messages.length && Date.now() - t0 < to * 1000);
      return console.log(JSON.stringify({ messages: r.messages, lastId: r.lastId, timedOut: !r.messages.length }, null, g.json ? 0 : 2));
    }
    if (sub === 'log') { const conn = await getConn(); const r = await CC.chatLog(conn, Number(flag('since', 0)), Number(flag('limit', 50))); return console.log(g.json ? JSON.stringify(r) : r.messages.map(m => `#${m.id} [${m.from}${m.kind !== 'chat' ? '/' + m.kind : ''}] ${m.text}`).join('\n') || '(대화 없음)'); }
    // 사람용 REPL
    let project; const ai = rest.indexOf('--agent'); let agent;
    if (ai >= 0) { agent = CC.splitCommand(rest[ai + 1] || ''); if (!agent.length) throw new CutError('--agent 에 실행할 명령이 필요합니다. 예: --agent "claude -p"', { code: 'ARGS' }); }
    if (sub && !sub.startsWith('--')) project = sub;
    return CC.repl({ root, project, agent, openBrowser, argvParser: parseArgv });
  }

  /* ----- 일반 명령 ----- */
  const ws = new Workspace(root);
  const { spec, args } = parseArgv(rest);
  if (spec.name === 'write' && args.content === undefined && !args.file) { const s = await readStdin(); if (s !== undefined) args.stdin = s; }
  const ac = new AbortController(); process.on('SIGINT', () => { ac.abort(); setTimeout(() => process.exit(130), 3000).unref(); });
  let lastPct = -1;
  const progress = p => {
    if (g.json || p.percent === undefined) return;
    if (process.stderr.isTTY) process.stderr.write(`\r${(p.message || '').padEnd(14)} ${String(p.percent).padStart(3)}%${p.etaSec ? `  남은 약 ${p.etaSec}초` : ''}   `);
    else if (p.percent - lastPct >= 20 || p.percent === 100) { lastPct = p.percent; process.stderr.write(`[${p.percent}%] ${p.message || ''}\n`); }
  };
  const t0 = Date.now();
  const result = await spec.run({ ws, signal: ac.signal, progress, log: m => !g.json && process.stderr.write(m + '\n') }, args);
  if (process.stderr.isTTY && spec.long) process.stderr.write('\r' + ' '.repeat(50) + '\r');
  if (g.json || !spec.fmt) {
    const out = result && typeof result === 'object' ? { ...result } : result; if (out && out.exitCode !== undefined) delete out.exitCode;
    console.log(JSON.stringify(g.json ? out : (out && out.ok !== undefined && out.changed !== undefined ? out : out), null, g.json ? 0 : 2));
  } else console.log(spec.fmt(result));
  if (spec.long || NOTIFY.test(spec.name)) notifyChat(root, `⚙ CLI: ${spec.name}${args.project ? ' ' + args.project : ''} 완료 (${((Date.now() - t0) / 1000).toFixed(1)}초)`, args.project || null).finally(() => process.exit(result && result.exitCode ? result.exitCode : 0));
  else if (result && result.exitCode) process.exitCode = result.exitCode;
}

main().then(() => { }, e => {
  const json = process.argv.includes('--json');
  printError(e, json);
  process.exitCode = e instanceof CutError ? (e.code === 'VALIDATION' ? 2 : 1) : 70;
});
