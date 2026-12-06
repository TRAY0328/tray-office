'use strict';
/** MCP(stdio, 줄 단위 JSON-RPC 2.0). 의존성 없이 구현. 명령 레지스트리를 그대로 도구로 노출한다. */
const fs = require('fs');
const path = require('path');
const { COMMANDS } = require('./api');
const { Workspace } = require('./workspace');
const { CutError } = require('../engine/errors');
const CC = require('./chat-client');
const pkg = require('../package.json');

const INSTRUCTIONS = `TRAY Cut — 영상 편집을 텍스트 프로젝트(.cut.html)와 도구 호출로 수행합니다. 앱 안에서 유료 AI API 를 쓰지 않으며, 당신(AI)이 편집자입니다.

권장 워크플로: cut_doctor → cut_new → cut_analyze(asr 포함) → cut_transcript / cut_find 로 구간 파악 → cut_clip_* 편집 → cut_validate → cut_plan → cut_preview → cut_frame / cut_review 로 결과 확인 → cut_render.
규칙:
- 시간을 직접 계산하지 마세요. <clip say="말한 문장"> 또는 cut_find 결과를 쓰세요. say 가 모호하면(오류에 후보 목록이 나옵니다) nth 또는 near 로 지정하세요. 임의로 첫 번째를 고르지 않습니다.
- 원본 미디어(raw/…)는 절대 수정·삭제되지 않습니다. 편집 정보는 프로젝트 텍스트에만 있습니다.
- 속성 이름·값을 추측하지 말고 cut_schema 로 확인하세요. 오류가 늘어나는 수정은 자동 거부됩니다. 잘못되면 cut_undo.
- cut_review 는 규칙 기반이라 연출·구도 같은 주관 품질은 판단하지 못합니다. cut_frame(이미지)과 컨택트 시트를 직접 보고 판단하세요. 오류(severity=error)가 남아 있으면 "완료"라고 보고하지 마세요.
- 사람의 구간 메모는 cut_note_list(open=true) 로 읽고, 처리 후 cut_note_done 으로 닫으세요.
실시간 채팅: 사람이 터미널(tray-cut chat)이나 브라우저에서 보낸 말은 chat_wait 로 받고, 진행 상황·결과는 chat_send 로 보고하세요(항상 한국어, 짧게).`;

function toolName(n) { return 'cut_' + n.replace(/ /g, '_'); }

function schemaFor(spec) {
  const props = {}; const required = [];
  spec.pos.forEach((p, i) => { props[p] = { type: 'string', description: p === 'project' ? '프로젝트 이름(확장자 제외)' : p }; if (i === 0 && p === 'project') required.push(p); });
  for (const [k, kind] of Object.entries(spec.flags || {})) {
    if (kind === 'bool') props[k] = { type: 'boolean' };
    else if (kind === 'num') props[k] = { type: 'number' };
    else if (kind === 'list') props[k] = { type: 'array', items: { type: 'string' } };
    else if (kind === 'any') props[k] = { description: 'true 또는 값' };
    else props[k] = { type: 'string' };
  }
  if (spec.kv) props.set = { type: 'object', additionalProperties: { type: 'string' }, description: 'key=value 속성들 (빈 문자열 값은 속성 삭제)' };
  if (spec.name === 'write') props.content = { type: 'string', description: '프로젝트 소스 전체' };
  return { type: 'object', properties: props, required, additionalProperties: false };
}

function listTools() {
  const tools = Object.values(COMMANDS).filter(c => c.name !== 'notes').map(c => ({ name: toolName(c.name), description: c.desc + (c.long ? ' (오래 걸릴 수 있음)' : ''), inputSchema: schemaFor(c) }));
  tools.push({ name: 'cut_contact_sheet', description: '분석된 영상의 컨택트 시트(대표 프레임 격자) 이미지를 돌려줍니다. 먼저 cut_analyze 필요', inputSchema: { type: 'object', properties: { project: { type: 'string' }, media: { type: 'string' } }, required: ['project'] } });
  tools.push({ name: 'chat_wait', description: '사람이 채팅으로 보낸 다음 메시지를 기다립니다(최대 timeout 초). 반환 {messages,lastId,timedOut}. since 에 이전 lastId 를 넣으세요', inputSchema: { type: 'object', properties: { since: { type: 'number' }, timeout: { type: 'number', description: '초(기본 30, 최대 55)' } } } });
  tools.push({ name: 'chat_send', description: '채팅에 AI 메시지를 보냅니다(사람의 터미널·브라우저에 실시간 표시). kind=status 는 짧은 진행 표시', inputSchema: { type: 'object', properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['chat', 'status'] }, project: { type: 'string' } }, required: ['text'] } });
  tools.push({ name: 'chat_log', description: '최근 대화 기록', inputSchema: { type: 'object', properties: { since: { type: 'number' }, limit: { type: 'number' } } } });
  return tools;
}

function toArgs(spec, input) {
  const a = {};
  for (const p of spec.pos) if (input[p] !== undefined) a[p] = String(input[p]);
  for (const [k, kind] of Object.entries(spec.flags || {})) if (input[k] !== undefined) a[k] = kind === 'num' ? Number(input[k]) : input[k];
  if (spec.kv) a.kv = Object.fromEntries(Object.entries(input.set || {}).map(([k, v]) => [k, String(v)]));
  if (spec.name === 'write' && input.content !== undefined) a.content = input.content;
  return a;
}

async function run(root) {
  root = fs.realpathSync(path.resolve(root));
  const ws = new Workspace(root);
  let conn = null;
  const getConn = async () => conn || (conn = await CC.ensureServer(root));
  const send = o => process.stdout.write(JSON.stringify(o) + '\n');
  const ok = (id, result) => send({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
  const text = (t, isError) => ({ content: [{ type: 'text', text: String(t) }], isError: !!isError });

  async function callTool(name, input, meta) {
    try {
      if (name === 'chat_send') { const r = await CC.chatSend(await getConn(), input.text, { from: 'ai', kind: input.kind || 'chat', project: input.project }); return text(`전송됨 #${r.message.id}${r.aiConnected ? '' : ' (참고: 사람 쪽 확인 필요)'}`); }
      if (name === 'chat_wait') {
        const c = await getConn(); let since = input.since; if (since === undefined) since = (await CC.chatLog(c, 0, 1)).lastId || 0;
        const to = Math.min(55, Math.max(1, Number(input.timeout || 30))); const t0 = Date.now(); let r;
        do { r = await CC.chatWait(c, since, Math.min(25, to)); } while (!r.messages.length && Date.now() - t0 < to * 1000);
        return text(JSON.stringify({ messages: r.messages, lastId: r.lastId, timedOut: !r.messages.length }, null, 2));
      }
      if (name === 'chat_log') { const r = await CC.chatLog(await getConn(), Number(input.since || 0), Number(input.limit || 30)); return text(JSON.stringify(r, null, 2)); }
      if (name === 'cut_contact_sheet') {
        const pj = input.project; const m = input.media; const base = path.join(ws.stateRoot, ws.checkName(pj), 'analysis');
        const id = m || (fs.existsSync(base) ? fs.readdirSync(base)[0] : null); const f = id && path.join(base, id, 'contact-sheet.jpg');
        if (!f || !fs.existsSync(f)) return text('컨택트 시트가 없습니다. 먼저 cut_analyze 를 실행하세요.', true);
        return { content: [{ type: 'text', text: `컨택트 시트: ${f}` }, { type: 'image', data: fs.readFileSync(f).toString('base64'), mimeType: 'image/jpeg' }] };
      }
      const cname = Object.keys(COMMANDS).find(n => toolName(n) === name);
      if (!cname) return text(`알 수 없는 도구 ${name}`, true);
      const spec = COMMANDS[cname];
      const progress = meta && meta.progressToken !== undefined ? p => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: meta.progressToken, progress: p.percent || 0, total: 100, message: p.message } }) : () => {};
      const result = await spec.run({ ws, progress, log() {} }, toArgs(spec, input || {}));
      if (cname === 'frame' && result.files) {
        const content = [{ type: 'text', text: `프레임 ${result.files.length}장 (${result.at}s)` }];
        for (const f of result.files.slice(0, 6)) content.push({ type: 'image', data: fs.readFileSync(f).toString('base64'), mimeType: 'image/png' });
        return { content };
      }
      return text(spec.fmt && !(result && result.exitCode) ? spec.fmt(result) : JSON.stringify(result, null, 2), result && result.exitCode);
    } catch (e) {
      if (e instanceof CutError) return text(`오류: ${e.message}${e.hint ? '\n→ ' + e.hint : ''}${e.candidates && e.candidates.length ? '\n후보: ' + JSON.stringify(e.candidates.slice(0, 6)) : ''}`, true);
      return text('내부 오류: ' + (e && e.message), true);
    }
  }

  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', async d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch (_) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      const { id, method, params } = msg;
      if (method === 'initialize') ok(id, { protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'tray-cut', version: pkg.version }, instructions: INSTRUCTIONS });
      else if (method === 'notifications/initialized' || (method && method.startsWith('notifications/'))) { /* 응답 없음 */ }
      else if (method === 'ping') ok(id, {});
      else if (method === 'tools/list') ok(id, { tools: listTools() });
      else if (method === 'tools/call') { const r = await callTool(params.name, params.arguments || {}, params._meta); ok(id, r); }
      else if (id !== undefined) fail(id, -32601, `Method not found: ${method}`);
    }
  });
  process.stdin.on('end', () => process.exit(0));
  return new Promise(() => {});
}

module.exports = { run, listTools, INSTRUCTIONS, toolName, toArgs };
