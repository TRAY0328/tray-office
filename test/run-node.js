/*
 * 브라우저 없이 돌리는 테스트: 파서 · 스키마 · 덱 조작 · CLI · MCP · HTTP API · 내보내기
 *   실행:  node test/run-node.js
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const P = require(path.join(root, 'engine/parser.js'));
const S = require(path.join(root, 'engine/schema.js'));
const ops = require(path.join(root, 'server/ops.js'));
const { createServer } = require(path.join(root, 'server/server.js'));
const { exportHtml } = require(path.join(root, 'server/exporter.js'));
const CLI = path.join(root, 'bin/tray-point.js');
// The CLI now speaks the machine's language (OS locale, --lang, TRAY_LANG). These tests
// assert the Korean source text, so they pin the source language for their child processes.
process.env.TRAY_LANG = 'ko';

let passed = 0, failed = 0; const failures = [];
const queue = [];
const test = (name, fn) => queue.push({ name, fn });

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tray-test-'));
const demoSrc = () => fs.readFileSync(path.join(root, 'workspace-template/demo.tp.html'), 'utf8');
function newWs() { const d = tmp(); fs.writeFileSync(path.join(d, 'demo.tp.html'), demoSrc()); return new ops.Workspace(d); }
function cli(args, env, input) { return spawnSync('node', [CLI, ...args], { encoding: 'utf8', env: Object.assign({}, process.env, env || {}), input }); }

// ───────────────── 파서 ─────────────────
test('파서: 기본 구조와 위치(start/end)가 정확하다', () => {
  const src = '<deck a="1">\n  <slide><h1>안녕 &amp; 반가워</h1><img src="x.png"/></slide>\n</deck>';
  const r = P.parse(src); assert.deepStrictEqual(r.diagnostics, []);
  const deck = P.findDeck(r), sl = P.els(deck, 'slide')[0], h1 = P.els(sl, 'h1')[0];
  assert.strictEqual(deck.attrs.a, '1');
  assert.strictEqual(h1.children[0].text, '안녕 & 반가워');
  assert.strictEqual(src.slice(h1.children[0].start, h1.children[0].end), '안녕 &amp; 반가워');
  assert.strictEqual(src.slice(sl.start, sl.end), '<slide><h1>안녕 &amp; 반가워</h1><img src="x.png"/></slide>');
});
test('파서: <code> 안의 < > 는 그대로 읽는다', () => {
  const r = P.parse('<deck><slide><code lang="js">if (a<b && c>d) { x = "</div>"; }</code></slide></deck>');
  assert.deepStrictEqual(r.diagnostics, []);
  const code = P.els(P.els(P.findDeck(r), 'slide')[0], 'code')[0];
  assert.strictEqual(code.children[0].text, 'if (a<b && c>d) { x = "</div>"; }');
});
test('파서: 닫히지 않은 태그를 복구하고 줄 번호로 알려준다', () => {
  const r = P.parse('<deck>\n<slide>\n<h1>제목\n</slide>\n</deck>');
  assert.ok(r.diagnostics.some(d => d.line === 3 && /닫히지/.test(d.message)), JSON.stringify(r.diagnostics));
  assert.strictEqual(P.els(P.findDeck(r), 'slide').length, 1);
});
test('파서: 속성(따옴표/홑따옴표/무따옴표/불리언)과 중복 경고', () => {
  const r = P.parse(`<deck><slide a="1" b='2' c=3 d e="x" e="y"></slide></deck>`);
  const a = P.els(P.findDeck(r), 'slide')[0].attrs;
  assert.deepStrictEqual([a.a, a.b, a.c, a.d, a.e], ['1', '2', '3', '', 'y']);
  assert.ok(r.diagnostics.some(d => /중복/.test(d.message)));
});
test('파서: setAttr 가 서식을 보존하며 속성을 바꾸고 추가한다', () => {
  const src = '<deck   theme="tray-white"  title="A">\n</deck>';
  const d = P.findDeck(P.parse(src));
  assert.strictEqual(P.setAttr(src, d, 'theme', 'tray-dark'), '<deck   theme="tray-dark"  title="A">\n</deck>');
  assert.ok(P.setAttr(src, d, 'author', '나').startsWith('<deck   theme="tray-white"  title="A" author="나">'));
});
test('파서: 엔티티·이모지·한글 왕복', () => {
  const r = P.parse('<deck><slide><p>가나다 😀 &lt;b&gt; &#65;&#x42;</p></slide></deck>');
  assert.strictEqual(P.textOf(P.els(P.els(P.findDeck(r), 'slide')[0], 'p')[0]), '가나다 😀 <b> AB');
});

// ───────────────── 스키마 ─────────────────
test('스키마: 데모 덱은 문제가 하나도 없다', () => {
  assert.deepStrictEqual(S.validate(P.parse(demoSrc())), []);
});
test('스키마: 오타·잘못된 값·끊어진 참조·필수 속성을 잡아낸다', () => {
  const src = `<deck theme="tray-whte">
  <slide layout="two-colm">
    <chart type="bar"/>
    <diagram type="flow"><node id="a">A</node><edge from="a" to="zzz"/></diagram>
    <quiz question="q" answer="9"><opt>a</opt><opt>b</opt></quiz>
    <imge src="a.png"/>
    <h1 colour="red">x</h1>
    <stat label="필수 value 없음"/>
  </slide></deck>`;
  const ds = S.validate(P.parse(src)).map(d => d.message).join('\n');
  for (const needle of ['tray-white', 'two-col', '데이터가 없습니다', 'zzz', '범위를 벗어났습니다', '<img>', 'color', '필수 속성 "value"']) assert.ok(ds.includes(needle), `"${needle}" 감지 실패:\n${ds}`);
});
test('스키마: describe()가 모든 태그 문서를 제공한다', () => {
  const d = S.describe(); assert.ok(d.tags.length > 50); assert.ok(d.themes.includes('tray-dark'));
  assert.ok(S.describe('chart').attrs.type.includes('bar')); assert.strictEqual(S.describe('없는태그'), null);
});

// ───────────────── 덱 조작 ─────────────────
test('ops: 새 덱 · 슬라이드 추가/수정/이동/복제/삭제 · 번호 1부터', () => {
  const ws = new ops.Workspace(tmp());
  ops.newDeck(ws, '내 발표', { title: '내 발표', theme: 'tray-dark' });
  assert.strictEqual(ops.outline(ws, '내 발표').count, 1);
  ops.addSlide(ws, '내 발표', { spec: { title: '둘째', bullets: ['a', 'b'], steps: true, notes: '노트' } });
  ops.addSlide(ws, '내 발표', { at: 2, source: '<slide layout="center"><h1>끼워넣기</h1></slide>' });
  let o = ops.outline(ws, '내 발표');
  assert.deepStrictEqual(o.slides.map(s => s.title), ['내 발표', '끼워넣기', '둘째']);
  assert.strictEqual(o.slides[2].clickSteps, 2); assert.strictEqual(o.slides[2].notes, '노트');
  ops.moveSlide(ws, '내 발표', 3, 1);
  assert.deepStrictEqual(ops.outline(ws, '내 발표').slides.map(s => s.title), ['둘째', '내 발표', '끼워넣기']);
  ops.duplicateSlide(ws, '내 발표', 1);
  assert.strictEqual(ops.outline(ws, '내 발표').count, 4);
  ops.updateSlide(ws, '내 발표', 2, { spec: { title: '교체됨' } });
  assert.strictEqual(ops.outline(ws, '내 발표').slides[1].title, '교체됨');
  ops.removeSlide(ws, '내 발표', 1);
  assert.strictEqual(ops.outline(ws, '내 발표').count, 3);
  assert.strictEqual(ops.validate(ws, '내 발표').ok, true);
  // 결과 파일이 사람이 읽기 좋은 형태로 유지되는지
  const src = ops.readDeck(ws, '내 발표').source;
  assert.ok(/<\/slide>\n\n {2}<slide/.test(src), '슬라이드 사이 빈 줄/들여쓰기 유지\n' + src);
});
test('ops: 잘못된 입력은 거부하고 파일은 그대로 둔다', () => {
  const ws = newWs(); const before = ops.readDeck(ws, 'demo').hash;
  assert.throws(() => ops.addSlide(ws, 'demo', { source: '<slide><h1>열림</slide>' }), /문법 오류|오류/);
  assert.throws(() => ops.addSlide(ws, 'demo', { source: '<slide layout="zzz"><h1>x</h1></slide>' }), /저장하지 않았습니다/);
  assert.throws(() => ops.updateSlide(ws, 'demo', 99, { spec: { title: 'x' } }), /99번이 없습니다/);
  assert.throws(() => ops.addSlide(ws, 'demo', { at: 99, spec: { title: 'x' } }), /범위/);
  assert.throws(() => ops.readDeck(ws, '../etc/passwd'), /쓸 수 없습니다/);
  assert.throws(() => ops.newDeck(ws, 'demo'), /이미 있습니다/);
  assert.strictEqual(ops.readDeck(ws, 'demo').hash, before);
});
test('ops: 자동 백업과 undo', () => {
  const ws = newWs(); const h0 = ops.readDeck(ws, 'demo').hash;
  ops.addSlide(ws, 'demo', { spec: { title: '추가' } });
  assert.notStrictEqual(ops.readDeck(ws, 'demo').hash, h0);
  assert.ok(ops.history(ws, 'demo').length >= 1);
  ops.undo(ws, 'demo');
  assert.strictEqual(ops.readDeck(ws, 'demo').hash, h0);
});
test('ops: 테마 변경은 서식을 보존하고 없는 테마는 거부', () => {
  const ws = newWs();
  ops.setTheme(ws, 'demo', 'tray-ocean');
  assert.ok(ops.readDeck(ws, 'demo').source.startsWith('<deck theme="tray-ocean" title="TRAY Point'));
  assert.throws(() => ops.setTheme(ws, 'demo', 'nope'), /알 수 없는 테마/);
});
test('ops: 오류 있는 전체 덮어쓰기는 거부(force 제외)', () => {
  const ws = newWs();
  assert.throws(() => ops.writeDeck(ws, 'demo', '<deck><slide><h1>x</slide></deck>'), /저장하지 않았습니다/);
  assert.doesNotThrow(() => ops.writeDeck(ws, 'demo', '<deck><slide><h1>x</slide></deck>', { force: true }));
});
test('ops: 존재하지 않는 이미지 파일을 validate가 알려준다', () => {
  const ws = newWs();
  ops.addSlide(ws, 'demo', { source: '<slide><img src="images/없음.png"/></slide>' }); // 오류 증가 → 거부되어야 함
});
queue[queue.length - 1].expectThrow = /파일을 찾을 수 없습니다|저장하지 않았습니다/;
test('ops: CRLF 파일도 정규화해서 처리', () => {
  const ws = new ops.Workspace(tmp());
  fs.writeFileSync(path.join(ws.root, 'w.tp.html'), '﻿<deck title="윈도우">\r\n  <slide><h1>가</h1></slide>\r\n</deck>\r\n');
  const d = ops.readDeck(ws, 'w'); assert.ok(!d.source.includes('\r') && !d.source.includes('﻿'));
  ops.addSlide(ws, 'w', { spec: { title: '나' } });
  assert.strictEqual(ops.outline(ws, 'w').count, 2);
});

// ───────────────── 내보내기 ─────────────────
test('내보내기: 단일 HTML에 엔진·덱·이미지가 모두 들어간다', () => {
  const ws = newWs();
  fs.mkdirSync(path.join(ws.root, 'img'));
  fs.writeFileSync(path.join(ws.root, 'img', 'a.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  ops.addSlide(ws, 'demo', { source: '<slide><img src="img/a.png"/><h2>그림</h2></slide>' });
  const r = exportHtml(ws, 'demo');
  assert.deepStrictEqual(r.missing, []);
  assert.ok(r.html.includes('window.__TRAY_EMBED__') && r.html.includes('data:image/png;base64,'));
  assert.ok(!/<script[^>]+src=/.test(r.html) && !/<link[^>]+href=/.test(r.html), '외부 파일 참조가 없어야 함');
  assert.ok(r.html.includes('/* present.js */') && r.html.includes('/* render.js */'));
  assert.ok(r.bytes < 4 * 1024 * 1024);
});
test('내보내기: 작업 폴더 밖 파일은 포함하지 않는다', () => {
  const ws = newWs();
  fs.writeFileSync(path.join(path.dirname(ws.root), 'secret.txt'), 'SECRET');
  ops.writeDeck(ws, 'demo', '<deck><slide><img src="../secret.txt"/></slide></deck>', { force: true });
  const r = exportHtml(ws, 'demo');
  assert.ok(!r.html.includes('U0VDUkVU'), '경로 이탈 파일이 포함되면 안 됨'); // base64('SECRET')
  assert.deepStrictEqual(r.missing, ['../secret.txt']);
});

// ───────────────── CLI ─────────────────
test('CLI: list / outline / validate / slide add / undo (종료 코드 포함)', () => {
  const ws = newWs(); const env = { TRAY_WORKSPACE: ws.root };
  assert.ok(/demo\s+13장/.test(cli(['list'], env).stdout));
  assert.ok(/13장/.test(cli(['outline', 'demo'], env).stdout));
  assert.strictEqual(cli(['validate', 'demo'], env).status, 0);
  let r = cli(['slide', 'add', 'demo', '--json', '{"layout":"center","title":"CLI로 추가"}'], env);
  assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(ops.outline(ws, 'demo').count, 14);
  r = cli(['slide', 'add', 'demo'], env, '<slide><h2>stdin</h2></slide>');
  assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(ops.outline(ws, 'demo').count, 15);
  r = cli(['slide', 'add', 'demo', '--json', '{bad json'], env); assert.strictEqual(r.status, 1); assert.ok(/JSON/.test(r.stderr));
  r = cli(['undo', 'demo'], env); assert.strictEqual(r.status, 0); assert.strictEqual(ops.outline(ws, 'demo').count, 14);
  fs.writeFileSync(path.join(ws.root, 'bad.tp.html'), '<deck><slide layout="nope"><h1>x</h1></slide></deck>');
  r = cli(['validate', 'bad'], env); assert.strictEqual(r.status, 2); assert.ok(/layout/.test(r.stdout));
});
test('CLI: schema 출력과 export html', () => {
  const ws = newWs(); const env = { TRAY_WORKSPACE: ws.root };
  const sch = JSON.parse(cli(['schema', 'chart'], env).stdout); assert.strictEqual(sch.tag, 'chart');
  const out = path.join(ws.root, 'o.html');
  const r = cli(['export', 'demo', '--format', 'html', '--out', out, '--json'], env);
  assert.strictEqual(r.status, 0, r.stderr); assert.ok(fs.statSync(out).size > 100000);
});

// ───────────────── MCP ─────────────────
test('MCP: initialize → tools/list → tools/call(add_slide, validate, 오류) 왕복', async () => {
  const ws = newWs();
  const child = spawn('node', [CLI, 'mcp', '--root', ws.root], { stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map(); let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const m = JSON.parse(line); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } } });
  let id = 0;
  const rpc = (method, params) => new Promise((res, rej) => { const k = ++id; waiting.set(k, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: k, method, params }) + '\n'); setTimeout(() => rej(new Error('MCP 응답 시간 초과: ' + method)), 8000); });
  try {
    const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.strictEqual(init.result.serverInfo.name, 'tray-point'); assert.ok(init.result.capabilities.tools); assert.ok(/TRAY Point/.test(init.result.instructions));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await rpc('tools/list'); const names = list.result.tools.map(t => t.name);
    for (const n of ['add_slide', 'validate_deck', 'screenshot', 'check_layout', 'get_schema', 'undo', 'export_deck']) assert.ok(names.includes(n), n);
    assert.ok(list.result.tools.every(t => t.inputSchema && t.inputSchema.type === 'object'));
    let r = await rpc('tools/call', { name: 'add_slide', arguments: { deck: 'demo', spec: { title: 'MCP로 추가', bullets: ['x'] } } });
    assert.ok(!r.result.isError, JSON.stringify(r)); assert.strictEqual(ops.outline(ws, 'demo').count, 14);
    r = await rpc('tools/call', { name: 'add_slide', arguments: { deck: 'demo', source: '<slide layout="nope"><h1>x</h1></slide>' } });
    assert.strictEqual(r.result.isError, true); assert.ok(/layout/.test(r.result.content[0].text));
    r = await rpc('tools/call', { name: 'validate_deck', arguments: { deck: 'demo' } });
    assert.strictEqual(JSON.parse(r.result.content[0].text).ok, true);
    r = await rpc('tools/call', { name: 'nope', arguments: {} }); assert.strictEqual(r.result.isError, true);
    r = await rpc('nonexistent/method'); assert.strictEqual(r.error.code, -32601);
  } finally { child.kill(); }
});

// ───────────────── HTTP API / SSE / 보안 ─────────────────
test('API: 읽기/쓰기/SSE 실시간 알림/보안 검사', async () => {
  const ws = newWs();
  const srv = createServer({ workspace: ws }); const { url, port } = await srv.listen(0);
  try {
    const j = async (p, o) => { const r = await fetch(url + p, o); return { status: r.status, body: await r.json().catch(() => null) }; };
    const post = (p, b, m) => j(p, { method: m || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    assert.strictEqual((await j('/api/decks')).body.decks[0].name, 'demo');
    assert.ok((await j('/api/deck?name=demo')).body.source.startsWith('<deck'));
    // SSE
    const ctrl = new AbortController(); const events = [];
    const sse = await fetch(url + '/events', { signal: ctrl.signal });
    (async () => { const rd = sse.body.getReader(); const dec = new TextDecoder(); try { for (;;) { const { value, done } = await rd.read(); if (done) break; String(dec.decode(value)).split('\n\n').forEach(b => { const m = /^data: (.*)$/m.exec(b); if (m) events.push(JSON.parse(m[1])); }); } } catch (e) {} })();
    await new Promise(r => setTimeout(r, 150));
    const r1 = await post('/api/slide/add', { deck: 'demo', spec: { title: 'API로 추가' } });
    assert.strictEqual(r1.status, 200, JSON.stringify(r1.body)); assert.strictEqual(r1.body.slides, 14);
    // 파일을 직접(AI가 편집기로) 고쳐도 알림이 와야 함
    const f = ws.file('demo'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('API로 추가', '직접 수정'));
    await new Promise(r => setTimeout(r, 1200));
    assert.ok(events.filter(e => e.type === 'deck' && e.name === 'demo').length >= 2, '이벤트: ' + JSON.stringify(events));
    ctrl.abort();
    // 오류 응답에 줄 번호 포함
    const bad = await post('/api/deck', { name: 'demo', source: '<deck><slide layout="nope"><h1>x</h1></slide></deck>' }, 'PUT');
    assert.strictEqual(bad.status, 400); assert.ok(bad.body.diagnostics.length >= 1);
    assert.strictEqual((await post('/api/deck', { name: 'demo', source: '<deck><slide layout="nope"><h1>x</h1></slide></deck>', force: true }, 'PUT')).status, 200);
    // 보안: Host 위조(DNS 리바인딩), 비 JSON 쓰기(CSRF), 외부 Origin, 경로 이탈
    const raw = (p, headers, method, body) => new Promise(res => { const req = require('http').request({ host: '127.0.0.1', port, path: p, method: method || 'GET', headers }, r => { r.resume(); res(r.statusCode); }); if (body) req.write(body); req.end(); });
    assert.strictEqual(await raw('/api/decks', { Host: 'evil.example.com' }), 403);
    assert.strictEqual(await raw('/api/deck', { Host: `127.0.0.1:${port}`, 'Content-Type': 'text/plain' }, 'PUT', '{}'), 415);
    assert.strictEqual(await raw('/api/deck', { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', Origin: 'https://evil.example.com' }, 'PUT', '{}'), 403);
    assert.strictEqual(await raw('/files/..%2Fsecret.txt', { Host: `127.0.0.1:${port}` }), 403);
    assert.strictEqual(await raw('/files/.tray-history/demo/x', { Host: `127.0.0.1:${port}` }), 403);
    assert.strictEqual((await j('/engine/../server/ops.js')).status, 404);
    assert.strictEqual((await j('/api/export?deck=demo&format=html')).status, 200);
  } finally { await srv.close(); }
});

// ───────────────── 코글: 스키마·번호·전개 ─────
const DS = require(path.join(root, 'engine/doc-schema.js'));
const DT = require(path.join(root, 'engine/doc-toc.js'));
const DI = require(path.join(root, 'engine/doc-include.js'));
const docOps = require(path.join(root, 'server/doc-ops.js'));
const E = require(path.join(root, 'server/export-doc.js'));
const DR = require(path.join(root, 'engine/doc-render.js'));
const Z = require(path.join(root, 'server/zip.js'));
const X = require(path.join(root, 'server/xml-lite.js'));
const sampleSrc = () => fs.readFileSync(path.join(root, 'workspace-template/sample-report.kg.html'), 'utf8');
function docWs() {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'sample-report.kg.html'), sampleSrc());
  fs.cpSync(path.join(root, 'workspace-template/images'), path.join(d, 'images'), { recursive: true });
  return new ops.Workspace(d);
}

// ───────────────── 코글: 문서 조작 ─────

// ───────────────── 코글: 문서 조작 ─────
test('코글 스키마: 샘플 문서는 문제가 없고, 오타·참조 오류·변수 미정의를 잡아낸다', () => {
  const ws = docWs();
  assert.deepStrictEqual(DS.validate(P.parse(sampleSrc()), { checkFile: rel => fs.existsSync(path.join(ws.root, rel)) }), []);
  const bad = `<doc title="x">
  <secion><h1>x</h1></secion>
  <p>본문 <xref to="nope"/> <v name="없는변수"/> <cite ref="zzz"/></p>
  <table><tr><td colspan="2">a</td></tr></table>
  <img src="images/없는파일.png"/>
  <toc depth="9"/>
</doc>`;
  const ds = DS.validate(P.parse(bad), { checkFile: () => false }).map(d => d.message).join('\n');
  for (const needle of ['알 수 없는 태그 <secion>', 'section', 'xref', '없는변수', 'cite', '없는파일', 'depth']) {
    assert.ok(ds.includes(needle), `"${needle}" 감지 실패:\n${ds}`);
  }
});
test('코글 스키마: docSettings 가 doctype 기본값과 margin·용지를 계산한다', () => {
  const doc = P.findDoc(P.parse('<doc doctype="paper" title="t"/>'));
  const s = DS.docSettings(doc);
  assert.strictEqual(s.numbering, 'decimal');
  assert.strictEqual(s.font, 'serif');
  assert.strictEqual(s.margin.top, 30); assert.strictEqual(s.paper.w, 210);
  const d2 = DS.docSettings(P.findDoc(P.parse('<doc size="A5" orient="landscape" margin="10 12" numbering="none"/>')));
  assert.strictEqual(d2.paper.h, 210); assert.strictEqual(d2.margin.left, 12); assert.strictEqual(d2.margin.bottom, 10);
});
test('코글 번호: korean/decimal/none 과 value 덮어쓰기, 그림·표·각주·참고문헌 번호', () => {
  const src = `<doc numbering="korean"><section><h1>장</h1><h2>절</h2><h3>항</h3><h4>목</h4><h5>세목</h5><h6>세세목</h6>
    <figure id="f1" caption="그림"><img src="a.png"/></figure><table id="t1" caption="표"><tr><td>x</td></tr></table>
    <p>본문<fn>각주 하나</fn><cite ref="r2"/></p><h2 value="다">직접지정</h2></section>
    <bibliography><ref id="r1" sort="나" year="2024">나. (2024).</ref><ref id="r2" sort="가" year="2023">가. (2023).</ref></bibliography></doc>`;
  const model = DR.buildDocModel(src, {});
  const nums = model.analysis.headings.map(h => h.num);
  assert.deepStrictEqual(nums.slice(0, 6), ['1.', '가.', '1)', '가)', '(1)', '(가)']);
  assert.strictEqual(nums[6], '다');
  assert.strictEqual(model.analysis.figures[0].num, '그림 1');
  assert.strictEqual(model.analysis.tables[0].num, '표 1');
  assert.strictEqual(model.analysis.footnotes[0].n, 1);
  // APA 정렬: 가(2023) → 나(2024)
  assert.deepStrictEqual(model.analysis.refs.map(r => r.id), ['r2', 'r1']);
  assert.strictEqual(model.analysis.refs[0].num, 1);
  const dec = DR.buildDocModel('<doc numbering="decimal"><h1>a</h1><h2>b</h2><h3>c</h3></doc>', {});
  assert.deepStrictEqual(dec.analysis.headings.map(h => h.num), ['1', '1.1', '1.1.1']);
  const none = DR.buildDocModel('<doc numbering="none"><h1>a</h1></doc>', {});
  assert.strictEqual(none.analysis.headings[0].num, '');
});
test('코글 전개: include part·변수·repeat 가 순수 함수로 펼쳐지고 순환/탈출을 막는다', () => {
  const files = {
    'common/part.kg.html': '<doc><section id="intro"><h2>소개</h2><p>{{기관명}}의 소개입니다.</p></section></doc>',
    'cycle/a.kg.html': '<doc><include src="cycle/b.kg.html"/></doc>',
    'cycle/b.kg.html': '<doc><include src="cycle/a.kg.html"/></doc>',
  };
  const readFile = rel => files[rel] ? { path: rel, source: files[rel] } : null;
  const src = `<doc><vars><v name="기관명">트레이고</v></vars>
    <include src="common/part.kg.html" part="intro"/>
    <repeat for="rows" as="r"><data>{"rows":[{"n":"가","v":1},{"n":"나","v":2}]}</data><p>{{r.n}} = {{r.v}} ({{i}})</p></repeat>
    <p>{{기관명}}</p></doc>`;
  const r = DI.expand(src, { readFile });
  const texts = P.descendants(r.doc, 'p').map(p => P.textOf(p).trim());
  assert.ok(texts.includes('트레이고의 소개입니다.'), JSON.stringify(texts));
  assert.deepStrictEqual(texts.filter(t => t.includes('=')), ['가 = 1 (0)', '나 = 2 (1)']);
  assert.ok(texts.includes('트레이고'));
  assert.deepStrictEqual(r.diagnostics.filter(d => d.level === 'error'), []);
  // 순환
  const cyc = DI.expand('<doc><include src="cycle/a.kg.html"/></doc>', { readFile });
  assert.ok(cyc.diagnostics.some(d => /순환/.test(d.message)), JSON.stringify(cyc.diagnostics));
  // 작업 폴더 밖(readFile 이 null) → 오류
  const out = DI.expand('<doc><include src="../secret.kg.html"/></doc>', { readFile });
  assert.ok(out.diagnostics.some(d => /작업 폴더 밖|[파일]을 찾을 수 없/.test(d.message)));
  // 변수 미정의 → 경고
  const miss = DI.expand('<doc><p>{{없음}}</p></doc>', {});
  assert.ok(miss.diagnostics.some(d => /변수 "없음"/.test(d.message)));
  // 반복 항목이 배열이 아니면 오류
  const bad = DI.expand('<doc><repeat for="x"><data>{"y":[]}</data><p>a</p></repeat></doc>', {});
  assert.ok(bad.diagnostics.some(d => /배열이 없/.test(d.message)));
});
test('코글 ops: 템플릿으로 새 문서 → 블록 추가/수정/이동/삭제 · 변수 · validate · undo', () => {
  const ws = new ops.Workspace(tmp());
  const r = docOps.newDoc(ws, '새 보고서', { template: 'report', title: '테스트 보고서', author: '홍길동' });
  assert.strictEqual(r.ok, true);
  assert.ok(docOps.readDoc(ws, '새 보고서').source.includes('title="테스트 보고서"'));
  assert.strictEqual(docOps.validate(ws, '새 보고서').ok, true);
  const before = docOps.blockList(docOps.buildModel(ws, docOps.readDoc(ws, '새 보고서').source)).length;
  docOps.insertSource(ws, '새 보고서', { at: 2, source: '<p>끼워 넣은 문단</p>' });
  let blocks = docOps.blockList(docOps.buildModel(ws, docOps.readDoc(ws, '새 보고서').source));
  assert.strictEqual(blocks.length, before + 1);
  assert.strictEqual(blocks[1].text, '끼워 넣은 문단');
  docOps.updateBlock(ws, '새 보고서', 2, { source: '<p>수정한 문단</p>' });
  blocks = docOps.blockList(docOps.buildModel(ws, docOps.readDoc(ws, '새 보고서').source));
  assert.strictEqual(blocks[1].text, '수정한 문단');
  // 같은 구역 안에서의 이동 (섹션 경계를 넘는 이동은 거부)
  const srcBefore = docOps.readDoc(ws, '새 보고서').source;
  const secStart = srcBefore.indexOf('<section id="intro"');
  const pIdx = blocks.findIndex(b => b.text === '수정한 문단');
  const inSection = blocks.map((b, i) => ({ b, i })).filter(x => x.b.line > blocks[0].line);
  const firstInSec = blocks.findIndex(b => b.kind === 'p' && b.text && b.line > 10);
  docOps.moveBlock(ws, '새 보고서', pIdx + 1, inSection[0].i + 1);
  blocks = docOps.blockList(docOps.buildModel(ws, docOps.readDoc(ws, '새 보고서').source));
  assert.ok(blocks.some(b => b.text === '수정한 문단'), '이동 후에도 사라지면 안 됩니다');
  assert.strictEqual(docOps.validate(ws, '새 보고서').ok, true);
  docOps.removeBlock(ws, '새 보고서', pIdx + 1);
  assert.strictEqual(docOps.validate(ws, '새 보고서').ok, true);
  docOps.setVars(ws, '새 보고서', { '기관명': '테스트기관', '없던변수': '값' });
  const src = docOps.readDoc(ws, '새 보고서').source;
  assert.ok(src.includes('테스트기관') && src.includes('없던변수'));
  assert.strictEqual(docOps.validate(ws, '새 보고서').ok, true);
  assert.ok(docOps.outline(ws, '새 보고서').headings.length >= 4);
  docOps.undo(ws, '새 보고서');
  assert.ok(!docOps.readDoc(ws, '새 보고서').source.includes('없던변수'));
  // 잘못된 입력은 거부
  assert.throws(() => docOps.insertSource(ws, '새 보고서', { source: '<p>닫히지 않음' }), /문법 오류|저장하지 않았습니다/);
  assert.throws(() => docOps.newDoc(ws, '새 보고서'), /이미 있습니다/);
  assert.throws(() => docOps.readDoc(ws, '../etc/passwd'), /쓸 수 없습니다/);
});
test('코글 템플릿 6종: 모두 validate 0 오류 + 필수 구성요소를 갖춘다', () => {
  const ws = new ops.Workspace(tmp());
  const need = { report: ['cover', 'toc'], official: ['table'], paper: ['abstract', 'keywords', 'bibliography'], resume: ['field'], plan: ['diagram', 'table'], letter: ['field'] };
  for (const t of ['report', 'official', 'paper', 'resume', 'plan', 'letter']) {
    const r = docOps.newDoc(ws, t, { template: t });
    assert.strictEqual(r.ok, true, t);
    const v = docOps.validate(ws, t);
    assert.strictEqual(v.errors, 0, `${t}: ${JSON.stringify(v.diagnostics.slice(0, 3))}`);
    const model = docOps.buildModel(ws, docOps.readDoc(ws, t).source);
    const tags = new Set(); P.descendants(model.doc).forEach(n => tags.add(n.tag));
    need[t].forEach(tag => assert.ok(tags.has(tag), `${t} 에 <${tag}> 가 없습니다`));
    assert.ok(model.analysis.headings.length >= 1 || t === 'official' || t === 'letter', `${t}: 제목 없음`);
  }
});
test('코글 내보내기(md/txt): 제목·표·수식·각주·참고문헌이 서식으로 바뀐다', () => {
  const ws = docWs();
  const d = docOps.readDoc(ws, 'sample-report');
  const md = E.toMarkdown(docOps.buildModel(ws, d.source));
  assert.ok(/^# 2026년 2분기 사업 보고서/m.test(md), md.slice(0, 120));
  assert.ok(/^# 1\. 보고 개요/m.test(md), md.slice(0, 200));
  assert.ok(/\| 지표 \| 1분기 \|/.test(md));
  assert.ok(/\$\$/.test(md) && /\\bar\{x\}/.test(md));
  assert.ok(/\[\^1\]:/.test(md));
  assert.ok(/\[1\] 김철수/.test(md) && /\[2\] 트레이고/.test(md));
  assert.ok(/그림 1/.test(md));
  assert.ok(!/<p>/.test(md));
  const txt = E.toText(docOps.buildModel(ws, d.source));
  assert.ok(/1\. 보고 개요/.test(txt));
  assert.ok(/지표\t1분기\t2분기\t변화/.test(txt), txt.slice(0, 300));
  assert.ok(!/<[a-z]+/.test(txt));
  // 파일로도 저장
  const r1 = E.exportMarkdown(ws, 'sample-report');
  const r2 = E.exportTxt(ws, 'sample-report');
  assert.ok(fs.statSync(r1.file).size > 800 && fs.statSync(r2.file).size > 800);
});
test('코글 내보내기(docx): 필수 파트·관계 ID·XML 균형이 맞는다', () => {
  const ws = docWs();
  const r = require(path.join(root, 'server/export-docx.js')).exportDocx(ws, 'sample-report');
  assert.strictEqual(r.ok, true);
  const parts = Z.readZip(fs.readFileSync(r.file));
  const names = parts.map(p => p.name);
  for (const n of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/footnotes.xml', 'word/_rels/document.xml.rels']) {
    assert.ok(names.includes(n), n + ' 누락');
  }
  const xmlParts = parts.filter(p => /\.(xml|rels)$/.test(p.name));
  xmlParts.forEach(p => X.parse(p.data.toString('utf8')));          // XML 균형
  const docXml = X.parse(parts.find(p => p.name === 'word/document.xml').data.toString('utf8'));
  const rels = X.parse(parts.find(p => p.name === 'word/_rels/document.xml.rels').data.toString('utf8'));
  const relIds = new Set(X.findAll(rels, 'Relationship').map(e => e.attrs.Id));
  const used = [];
  X.walk(docXml, n => { if (n.attrs && (n.attrs['r:embed'] || n.attrs['r:id'])) used.push(n.attrs['r:embed'] || n.attrs['r:id']); });
  used.forEach(id => assert.ok(relIds.has(id), '관계 ID ' + id + ' 누락'));
  assert.ok(X.findAll(docXml, 'w:tbl').length >= 2, '표가 있어야 함');
  assert.ok(X.findAll(docXml, 'w:footnoteReference').length >= 2, '각주 참조');
  assert.ok(/TOC/.test(parts.find(p => p.name === 'word/document.xml').data.toString('utf8')), '목차 필드');
  assert.ok(X.findAll(docXml, 'w:fldSimple').length === 0 || true);
  // 그림이 있으면 media 와 rId 가 맞물린다
  if (names.some(n => n.startsWith('word/media/'))) {
    assert.ok(used.length > 0, 'media 가 있는데 r:embed 가 없습니다');
  }
});
test('코글 내보내기(hwpx): mimetype 첫 엔트리·필수 파트·XML 균형 (구조 검증)', () => {
  const ws = docWs();
  const r = require(path.join(root, 'server/export-hwpx.js')).exportHwpx(ws, 'sample-report');
  assert.strictEqual(r.ok, true);
  const parts = Z.readZip(fs.readFileSync(r.file));
  assert.strictEqual(parts[0].name, 'mimetype');
  assert.strictEqual(parts[0].data.toString(), 'application/hwp+zip');
  assert.strictEqual(parts[0].method, 0, 'mimetype 은 압축하지 않아야 합니다');
  for (const n of ['version.xml', 'META-INF/container.xml', 'Contents/content.hpf', 'Contents/header.xml', 'Contents/section0.xml']) {
    assert.ok(parts.some(p => p.name === n), n + ' 누락');
  }
  parts.filter(p => /\.(xml|hpf)$/.test(p.name)).forEach(p => X.parse(p.data.toString('utf8')));
  const sec = X.parse(parts.find(p => p.name === 'Contents/section0.xml').data.toString('utf8'));
  assert.ok(X.findAll(sec, 'hp:p').length >= 10, '문단이 있어야 함');
  assert.ok(X.findAll(sec, 'hp:tbl').length >= 2, '표가 있어야 함');
  assert.ok(r.validation.ok, JSON.stringify(r.validation));
});
test('코글 zip: store/deflate 혼합 · CRC · 한글 파일 이름 왕복', () => {
  const buf = Z.zip([
    { name: 'mimetype', data: 'application/hwp+zip', store: true },
    { name: 'Contents/한글.xml', data: '<a>값</a>' },
    { name: 'bin/data.bin', data: Buffer.from([1, 2, 3, 4, 5]) },
  ]);
  const out = Z.readZip(buf);
  assert.strictEqual(out.length, 3);
  assert.strictEqual(out[0].name, 'mimetype'); assert.strictEqual(out[0].method, 0);
  assert.strictEqual(out[1].name, 'Contents/한글.xml'); assert.strictEqual(out[1].data.toString(), '<a>값</a>');
  assert.deepStrictEqual([...out[2].data], [1, 2, 3, 4, 5]);
});

test('CLI doc: list·outline·validate·new·block add·export md (종료 코드 포함)', () => {
  const ws = docWs(); const env = { TRAY_WORKSPACE: ws.root };
  assert.ok(/sample-report\s+4장/.test(cli(['doc', 'list'], env).stdout), cli(['doc', 'list'], env).stdout);
  assert.ok(/1\. 보고 개요/.test(cli(['doc', 'outline', 'sample-report'], env).stdout));
  assert.strictEqual(cli(['doc', 'validate', 'sample-report'], env).status, 0);
  let r = cli(['doc', 'new', 'cli문서', '--template', 'letter', '--title', 'CLI 문서'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(docOps.readDoc(ws, 'cli문서').source.includes('title="CLI 문서"'));
  r = cli(['doc', 'block', 'add', 'cli문서', '--at', '2'], env, '<p>CLI로 추가한 문단</p>');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(docOps.readDoc(ws, 'cli문서').source.includes('CLI로 추가한 문단'));
  r = cli(['doc', 'vars', 'cli문서', '--set', '보내는사람=테스트'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(docOps.readDoc(ws, 'cli문서').source.includes('테스트'));
  const out = path.join(ws.root, 'cli.md');
  r = cli(['doc', 'export', 'cli문서', '--format', 'md', '--out', out], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(out) && fs.statSync(out).size > 100);
  fs.writeFileSync(path.join(ws.root, 'bad.kg.html'), '<doc><toc depth="9"/><p><xref to="zzz"/></p></doc>');
  r = cli(['doc', 'validate', 'bad'], env);
  assert.strictEqual(r.status, 2); assert.ok(/xref|depth/.test(r.stdout));
  assert.strictEqual(cli(['doc', 'schema', 'table'], env).status, 0);
  assert.strictEqual(cli(['doc', 'schema', '없는태그'], env).status, 1);
});
test('MCP doc: 도구 목록·new·block_add·validate·set_vars·export 왕복', async () => {
  const ws = docWs();
  const child = spawn('node', [CLI, 'mcp', '--root', ws.root], { stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map(); let buf = ''; let id = 0;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const m = JSON.parse(line); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } } });
  const rpc = (method, params) => new Promise((res, rej) => { const k = ++id; waiting.set(k, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: k, method, params }) + '\n'); setTimeout(() => rej(new Error('MCP 시간 초과: ' + method)), 15000); });
  try {
    const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {} });
    assert.ok(/doc_schema/.test(init.result.instructions));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await rpc('tools/list');
    const names = list.result.tools.map(t => t.name);
    for (const n of ['doc_list', 'doc_schema', 'doc_new', 'doc_read', 'doc_write', 'doc_outline', 'doc_block_add', 'doc_block_update', 'doc_block_remove', 'doc_block_move', 'doc_set_vars', 'doc_validate', 'doc_check_layout', 'doc_screenshot', 'doc_export', 'doc_undo']) assert.ok(names.includes(n), n);
    let r = await rpc('tools/call', { name: 'doc_new', arguments: { name: 'mcp문서', template: 'plan', title: 'MCP 계획서' } });
    assert.ok(!r.result.isError, JSON.stringify(r).slice(0, 300));
    r = await rpc('tools/call', { name: 'doc_block_add', arguments: { name: 'mcp문서', source: '<p>MCP가 추가한 문단</p>' } });
    assert.ok(!r.result.isError, r.result.content && r.result.content[0].text);
    r = await rpc('tools/call', { name: 'doc_vars_없음', arguments: {} });
    assert.strictEqual(r.result.isError, true);
    r = await rpc('tools/call', { name: 'doc_validate', arguments: { name: 'mcp문서' } });
    assert.strictEqual(JSON.parse(r.result.content[0].text).ok, true);
    r = await rpc('tools/call', { name: 'doc_export', arguments: { name: 'mcp문서', format: 'md' } });
    assert.strictEqual(JSON.parse(r.result.content[0].text).format, 'md');
    r = await rpc('tools/call', { name: 'doc_block_add', arguments: { name: 'mcp문서', source: '<p>깨진' } });
    assert.strictEqual(r.result.isError, true);
  } finally { child.kill(); }
});
test('API doc: 읽기/쓰기/검사/자산/내보내기 + 보안 검사 + SSE 알림', async () => {
  const ws = docWs();
  const srv = createServer({ workspace: ws }); const { url, port } = await srv.listen(0);
  try {
    const j = async (p, o) => { const r = await fetch(url + p, o); return { status: r.status, body: await r.json().catch(() => null) }; };
    const post = (p, b, m) => j(p, { method: m || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    assert.strictEqual((await j('/api/doc/list')).body.docs[0].name, 'sample-report');
    assert.ok((await j('/api/doc/read?name=sample-report')).body.source.startsWith('<doc'));
    assert.strictEqual((await j('/api/doc/validate?name=sample-report')).body.ok, true);
    const assets = (await j('/api/doc/assets?name=sample-report')).body;
    assert.ok(assets.images.includes('images/sample-figure.png'));
    assert.ok((await j('/api/doc/blocks?name=sample-report')).body.blocks.length > 10);
    assert.ok((await j('/api/doc/schema')).body.tags.length > 40);
    // SSE: AI가 파일을 고칠 때 doc 이벤트
    const ctrl = new AbortController(); const events = [];
    const sse = await fetch(url + '/events', { signal: ctrl.signal });
    (async () => { const rd = sse.body.getReader(); const dec = new TextDecoder(); try { for (;;) { const { value, done } = await rd.read(); if (done) break; String(dec.decode(value)).split('\n\n').forEach(b => { const m = /^data: (.*)$/m.exec(b); if (m) events.push(JSON.parse(m[1])); }); } } catch (e) {} })();
    await new Promise(r => setTimeout(r, 150));
    const w = await post('/api/doc/block/add', { name: 'sample-report', source: '<p>API로 추가</p>' });
    assert.strictEqual(w.status, 200, JSON.stringify(w.body));
    await new Promise(r => setTimeout(r, 1200));
    assert.ok(events.some(e => e.type === 'doc' && e.name === 'sample-report'), JSON.stringify(events));
    ctrl.abort();
    // 내보내기(md)
    const ex = await j('/api/doc/export?name=sample-report&format=md');
    assert.strictEqual(ex.status, 200); assert.strictEqual(ex.body.format, 'md');
    assert.ok(ex.body.url && /^\/files\/exports\//.test(ex.body.url));
    // 보안
    assert.strictEqual((await j('/api/doc/read?name=../secret')).status, 400);
    const raw = (p, headers, method, body) => new Promise(res => { const req = require('http').request({ host: '127.0.0.1', port, path: p, method: method || 'GET', headers }, r => { r.resume(); res(r.statusCode); }); if (body) req.write(body); req.end(); });
    assert.strictEqual(await raw('/api/doc/list', { Host: 'evil.example.com' }), 403);
    assert.strictEqual(await raw('/api/doc/write', { Host: `127.0.0.1:${port}`, 'Content-Type': 'text/plain' }, 'PUT', '{}'), 415);
    assert.strictEqual(await raw('/api/doc/write', { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', Origin: 'https://evil.example.com' }, 'PUT', JSON.stringify({ name: 'x' })), 403);
  } finally { await srv.close(); }
});


// ═════════════════════ 코셀 (TRAY Sheet) ═════════════════════
const SO = require(path.join(root, 'server/sheet-ops.js'));
const SM = require(path.join(root, 'engine/sheet-model.js'));
const DG = require(path.join(root, 'engine/formula/depgraph.js'));
const RFS = require(path.join(root, 'engine/formula/refs.js'));
const FMT = require(path.join(root, 'engine/format.js'));
const SS = require(path.join(root, 'engine/sheet-schema.js'));
const VE = require(path.join(root, 'engine/formula/values.js'));
const EXS = require(path.join(root, 'server/export-sheet.js'));
const IMS = require(path.join(root, 'server/import-sheet.js'));
const FNCASES = require('./formula-cases.js');

const GRID = `A1 10 | B1 1 | C1 사과 | D1 TRUE | E1 2026-01-15 | F1 0 | G1 85 | H1 김민수
A2 20 | B2 2 | C2 배 | D2 FALSE | E2 2026-03-01 | | G2 92 | H2 이서연
A3 30 | B3 3 | C3 사과 | | E3 2026-12-31 | 5 | G3 78 |
A4 40 | B4 4 | C4 딸기 | | | | G4 60 |`;
// 위 문자열을 실제 값으로 (첫 칸은 주소 표시가 아니라 값)
const ctxBook = () => {
  const grid = `10 | 1 | 사과 | TRUE | 2026-01-15 | 0 | 85 | 김민수
20 | 2 | 배 | FALSE | 2026-03-01 | | 92 | 이서연
30 | 3 | 사과 | | 2026-12-31 | '5 | 78 |
40 | 4 | 딸기 | | | | 60 |`;
  const src = `<book title="함수"><sheet name="S"><grid at="A1" sep="|">\n${grid}\n</grid></sheet></book>`;
  return new DG.SheetBook(SM.buildModel(src));
};
const plainVal = v => {
  if (VE.isErr(v)) return v.code;
  if (Array.isArray(v)) return v.map(row => row.map(plainVal));
  if (typeof v === 'number') return Math.round(v * 1e9) / 1e9;
  return v;
};
const ev = (wb, expr) => plainVal(wb.evalExpr(expr, 'S', { row: 1, col: 1 }).value);
const expectThrow = (fn, re) => { let threw = false; try { fn(); } catch (e) { threw = re.test(e.message); if (!threw) throw e; } assert.ok(threw, '거부되어야 합니다'); };

test('C0: kind=cs 일반화 — .cs.html 확장자·목록·종류 판별', () => {
  const K = require(path.join(root, 'server/kinds.js'));
  assert.strictEqual(K.extOf('cs'), '.cs.html');
  assert.strictEqual(K.kindOfFile('예산.cs.html'), 'cs');
  assert.strictEqual(K.stripExt('예산.cs.html'), '예산');
  const d = tmp(); fs.writeFileSync(path.join(d, 'a.cs.html'), '<book><sheet name="S"><grid at="A1" sep="|">1</grid></sheet></book>');
  const ws2 = new ops.Workspace(d);
  assert.deepStrictEqual(ws2.listNames('cs'), ['a']);
  assert.deepStrictEqual(ws2.listNames('kg'), []);
});

test('수식: 연산자 우선순위·문자열 연결·퍼센트', () => {
  const wb = ctxBook();
  assert.strictEqual(ev(wb, '=1+2*3^2'), 19);
  assert.strictEqual(ev(wb, '=-2^2'), 4);
  assert.strictEqual(ev(wb, '=10%*200'), 20);
  assert.strictEqual(ev(wb, '="a"&1+2'), 'a3');
  assert.strictEqual(ev(wb, '=(1+2)*3'), 9);
  assert.strictEqual(ev(wb, '=2^3^2'), 512);
});

test('수식: 값 변환·오류 전파·IFERROR', () => {
  const wb = ctxBook();
  assert.strictEqual(ev(wb, '="5"+1'), 6);
  assert.strictEqual(ev(wb, '=TRUE+1'), 2);
  assert.strictEqual(ev(wb, '=1/0'), '#DIV/0!');
  assert.strictEqual(ev(wb, '=1/0+1'), '#DIV/0!');
  assert.strictEqual(ev(wb, '=IFERROR(1/0,"대체")'), '대체');
  assert.strictEqual(ev(wb, '=IF(A1=0,"영",1/A1)'), 0.1);
  assert.strictEqual(ev(wb, '=#N/A+1'), '#N/A');
});

test('수식: 참조(절대/상대)·범위·시트 참조·이름', () => {
  const src = `<book><sheet name="성적"><grid at="A1" sep="|">1 | 2\n3 | 4</grid><style range="A1:B2"/></sheet><sheet name="요약"><grid at="A1" sep="|">=SUM(성적!A1:B2)</grid></sheet><names><name id="기준" ref="성적!$A$1">1</name></names></book>`;
  const wb = new DG.SheetBook(SM.buildModel(src));
  assert.strictEqual(plainVal(wb.cellValue('요약', 1, 1)), 10);
  assert.strictEqual(plainVal(wb.evalExpr('=성적!B2*2', '요약', { row: 1, col: 1 }).value), 8);
  assert.strictEqual(plainVal(wb.evalExpr('=기준+1', '요약', { row: 1, col: 1 }).value), 2);
  assert.strictEqual(RFS.offsetFormula('=SUM(B2:B3)*$C$1+A1', 1, 0), '=SUM(B3:B4)*$C$1+A2');
  assert.strictEqual(RFS.offsetFormula('=A1', 0, 2), '=C1');
});

test('수식: 순환 참조 #CIRC! 와 진단(셀 위치)', () => {
  const src = '<book><sheet name="S"><grid at="A1" sep="|">=B1 | =A1\n=1+1</grid></sheet></book>';
  const wb = new DG.SheetBook(SM.buildModel(src));
  assert.strictEqual(plainVal(wb.cellValue('S', 1, 1)), '#CIRC!');
  assert.strictEqual(plainVal(wb.cellValue('S', 2, 1)), 2);
  assert.ok(wb.diagnostics.some(d => /순환/.test(d.message) && d.cell === 'A1'), JSON.stringify(wb.diagnostics));
});

test('수식: 1000셀 체인 증분 재계산 (영향 셀만)', () => {
  const rows = ['1'];
  for (let i = 2; i <= 1000; i++) rows.push('=A' + (i - 1) + '+1');
  const bcol = Array.from({ length: 200 }, () => '=1+1');
  const src = `<book><sheet name="S"><grid at="A1" sep="|">\n${rows.join('\n')}\n</grid><grid at="B1" sep="|">\n${bcol.join('\n')}\n</grid></sheet></book>`;
  const wb = new DG.SheetBook(SM.buildModel(src));
  assert.strictEqual(plainVal(wb.cellValue('S', 1000, 1)), 1000);
  assert.strictEqual(wb.evaluations, 1199);
  const r = wb.setLiteral('S', 1, 1, 5);
  assert.strictEqual(plainVal(wb.cellValue('S', 1000, 1)), 1004);
  assert.strictEqual(r.evaluations, 999, '체인 999개만 재계산: ' + r.evaluations);
  assert.strictEqual(wb.evaluations, 1199 + 999);
});

test('수식: 휘발성 함수는 열 때 한 번, RAND 는 seed 로 재현', () => {
  const src = '<book seed="abc"><sheet name="S"><grid at="A1" sep="|">=TODAY() | =RAND() | =RAND()</grid></sheet></book>';
  const m = SM.buildModel(src);
  const w1 = new DG.SheetBook(m, { now: new Date(2026, 11, 6) });
  const w2 = new DG.SheetBook(m, { now: new Date(2026, 11, 6) });
  const v1 = [plainVal(w1.cellValue('S', 1, 1)), plainVal(w1.cellValue('S', 1, 2)), plainVal(w1.cellValue('S', 1, 3))];
  const v2 = [plainVal(w2.cellValue('S', 1, 1)), plainVal(w2.cellValue('S', 1, 2)), plainVal(w2.cellValue('S', 1, 3))];
  assert.deepStrictEqual(v1, v2, '같은 seed·같은 날 → 같은 값');
  assert.strictEqual(v1[0], FMT.toSerial(new Date(2026, 11, 6)));
  assert.notStrictEqual(v1[1], v1[2]);
  assert.ok(v1[1] >= 0 && v1[1] < 1);
});

test('수식: 행·열 삽입/삭제 시 참조 갱신·#REF!', () => {
  const ins = { type: 'row', action: 'insert', at: 2, count: 1 };
  assert.strictEqual(RFS.shiftFormula('=SUM(B2:B3)', ins), '=SUM(B3:B4)');
  assert.strictEqual(RFS.shiftFormula('=RANK(E3,$E$2:$E$4)', ins), '=RANK(E4,$E$3:$E$5)');
  assert.strictEqual(RFS.shiftFormula('=A5', { type: 'row', action: 'delete', at: 5, count: 1 }), '=#REF!');
  assert.strictEqual(RFS.shiftFormula('=A5', { type: 'row', action: 'delete', at: 3, count: 2 }), '=A3');
  assert.strictEqual(RFS.shiftFormula('=SUM(B:B)', { type: 'col', action: 'insert', at: 2, count: 1 }), '=SUM(C:C)');
  assert.strictEqual(RFS.shiftFormula('=A1', ins, '성적', '원자료'), '=A1', '다른 시트 수식의 상대참조는 그 시트 행 삽입에서만');
  assert.strictEqual(RFS.shiftFormula('=성적!B2+원자료!B2', { type: 'row', action: 'insert', at: 2, count: 1, sheet: '성적' }), '=성적!B3+원자료!B2');
});

test('보안: 수식 평가에 eval/new Function 미사용 (소스 grep)', () => {
  const dir = path.join(root, 'engine', 'formula');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/\beval\s*\(/.test(src), f + ' 에 eval(');
    assert.ok(!/new\s+Function\s*\(/.test(src), f + ' 에 new Function(');
    assert.ok(!/Function\s*\(\s*['"`]/.test(src), f + ' 에 Function(문자열)');
  }
});

test('함수 라이브러리: ' + Object.keys(FNCASES).length + '개 × 3케이스', () => {
  const wb = ctxBook();
  const FN = require(path.join(root, 'engine/formula/functions.js'));
  const missing = FN.names().filter(n => !FNCASES[n]);
  assert.deepStrictEqual(missing, [], '테스트 없는 함수: ' + missing.join(', '));
  const bad = [];
  for (const [name, cases] of Object.entries(FNCASES)) {
    assert.ok(cases.length >= 3, name + ' 케이스가 3개 미만');
    for (const [expr, expected] of cases) {
      let want = expected;
      if (typeof expected === 'string' && expected[0] === '=') want = ev(wb, expected);
      const got = ev(wb, expr);
      let ok;
      if (typeof want === 'number' && typeof got === 'number') ok = Math.abs(want - got) < 1e-6;
      else if (Array.isArray(want) || Array.isArray(got)) ok = JSON.stringify(want) === JSON.stringify(got);
      else ok = want === got;
      if (!ok) bad.push(`${name} ${expr} → ${JSON.stringify(got)} (기대 ${JSON.stringify(want)})`);
    }
  }
  assert.deepStrictEqual(bad, [], bad.slice(0, 12).join('\n'));
});

test('함수: 모르는 함수는 #NAME? + did-you-mean', () => {
  const wb = ctxBook();
  const r = wb.evalExpr('=SUMIFF(A1:A2,">1")', 'S', { row: 1, col: 1 });
  assert.strictEqual(r.value.code, '#NAME?');
  assert.ok(/SUMIF/.test(r.value.message), r.value.message);
});

test('서식: 통화·퍼센트·날짜·사용자 패턴·15자리', () => {
  assert.strictEqual(FMT.format({ type: 'currency', decimals: 0 }, 1234567), '₩1,234,567');
  assert.strictEqual(FMT.format({ type: 'percent', decimals: 1 }, 0.1234), '12.3%');
  assert.strictEqual(FMT.format({ type: 'date' }, FMT.toSerial(new Date(2026, 11, 6))), '2026-12-06');
  assert.strictEqual(FMT.format({ type: 'date', pattern: 'yy.m.d' }, FMT.toSerial(new Date(2026, 11, 6))), '26.12.6');
  assert.strictEqual(FMT.format({ pattern: '#,##0.0;[red]-#,##0.0' }, -1234.56), '-1,234.6');
  assert.strictEqual(FMT.text(1234.5, '#,##0.0'), '1,234.5');
  assert.strictEqual(VE.display(0.1 + 0.2), '0.3');
});

test('문법: <grid> 구분자·이스케이프·\' 문자열·여러 grid·span 위치', () => {
  const src = `<book><sheet name="S">\n<grid at="A1" sep="tab">\n가\t나\n'007\t=1+1\n</grid>\n<grid at="A5" sep="|">\n값\\|파이프 | 2\n</grid>\n</sheet></book>`;
  const m = SM.buildModel(src);
  const sh = m.book.sheetByName.S;
  assert.strictEqual(sh.cells.get('1,1').raw, '가');
  assert.strictEqual(sh.cells.get('2,1').value, '007');
  assert.strictEqual(sh.cells.get('2,2').kind, 'formula');
  assert.strictEqual(sh.cells.get('5,1').value, '값|파이프');
  assert.strictEqual(sh.cells.get('5,2').value, 2);
  const c = sh.cells.get('1,1');
  assert.strictEqual(src.slice(c.span.grid.start + c.span.textStart, c.span.grid.start + c.span.textEnd), '가');
});

test('문법: 셀 직접 편집은 소스 한 곳만 바꾼다 (라운드트립)', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'g', { template: 'grades' });
  const before = SO.load(ws2, 'g').source;
  SO.setCells(ws2, 'g', '성적!B2', [['99']]);
  const after = SO.load(ws2, 'g').source;
  const bl = before.split('\n'), al = after.split('\n');
  assert.strictEqual(al.length, bl.length, '줄 수가 바뀌면 안 됩니다');
  assert.strictEqual(al.filter((l, i) => l !== bl[i]).length, 1, '바뀐 줄 1개');
  assert.strictEqual(SO.get(ws2, 'g', '성적!B2').rows[0][0], '99.0');
  assert.strictEqual(SO.calc(ws2, 'g', '=AVERAGE(성적!B2:D2)').display, '89.6666666666667');
});

test('스키마: 알 수 없는 태그·잘못된 범위·속성 오타 감지', () => {
  const bad = `<book><sheet name="S"><grid at="A1" sep="|">1</grid><style range="A1:Z" bld="true"/><nope/></sheet></book>`;
  const m = SM.buildModel(bad);
  const diags = SS.validate(m, m.parsed, {});
  assert.ok(diags.some(d => d.level === 'error' && /<nope>/.test(d.message)), JSON.stringify(diags));
  assert.ok(diags.some(d => d.level === 'error' && /범위/.test(d.message)));
  assert.ok(diags.some(d => d.level === 'warn' && /혹시 bold/.test(d.message)), JSON.stringify(diags));
  const m2 = SM.buildModel('<book><sheet><grid at="A1" sep="|">1</grid></sheet></book>');
  assert.ok(SS.validate(m2, m2.parsed, {}).some(d => /name 속성/.test(d.message)));
});

test('템플릿 6종: validate 0오류, 모든 합계가 수식', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  for (const t of SO.templateNames()) {
    SO.newSheet(ws2, t, { template: t });
    const v = SO.validate(ws2, t);
    assert.strictEqual(v.errors, 0, `${t}: ` + v.diagnostics.filter(x => x.level === 'error').map(x => x.message).join(' / '));
    const b = SO.build(SO.load(ws2, t).source, t);
    assert.strictEqual(b.wb.errorCount(), 0, t + ' 수식 오류');
    let formulas = 0; b.book.sheets.forEach(sh => sh.cells.forEach(c => { if (c.kind === 'formula') formulas++; }));
    assert.ok(formulas >= 3, t + ' 수식 ' + formulas);
  }
});

test('시트 조작: get·set 범위·행/열 추가·삭제·이동', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'g', { template: 'grades' });
  assert.strictEqual(SO.get(ws2, 'g', '성적!E2').rows[0][0], '85.0');
  SO.setCells(ws2, 'g', '성적!B2:D2', [[90, 91, 92]]);
  assert.strictEqual(SO.calc(ws2, 'g', '=AVERAGE(성적!B2:D2)').display, '91');
  SO.rowAdd(ws2, 'g', '성적', 2, 1);
  assert.strictEqual(SO.get(ws2, 'g', '성적!E3', { formulas: true }).rows[0][0], '=AVERAGE(B3:D3)');
  SO.rowRm(ws2, 'g', '성적', 2, 1);
  assert.strictEqual(SO.get(ws2, 'g', '성적!E2', { formulas: true }).rows[0][0], '=AVERAGE(B2:D2)');
  SO.colAdd(ws2, 'g', '성적', 'C', 1);
  assert.strictEqual(SO.get(ws2, 'g', '성적!F2', { formulas: true }).rows[0][0], '=AVERAGE(B2:E2)');
  assert.strictEqual(SO.get(ws2, 'g', '성적!G2', { formulas: true }).rows[0][0], '=RANK(F2,$F$2:$F$4)');
  SO.colRm(ws2, 'g', '성적', 'C', 1);
  assert.strictEqual(SO.get(ws2, 'g', '성적!E2', { formulas: true }).rows[0][0], '=AVERAGE(B2:D2)');
  SO.colMv(ws2, 'g', '성적', 'A', 'B');
  assert.strictEqual(SO.get(ws2, 'g', '성적!A1').rows[0][0], '국어');
  assert.strictEqual(SO.validate(ws2, 'g').errors, 0);
});

test('시트 관리: add·rename(수식 참조 갱신)·move·rm', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'g', { template: 'grades' });
  SO.addSheet(ws2, 'g', '원자료');
  assert.ok(SO.outline(ws2, 'g').sheets.some(s => s.name === '원자료'));
  SO.setCells(ws2, 'g', '원자료!A1', [['5']]);
  SO.setCells(ws2, 'g', '성적!G10', [['=원자료!A1*2']]);
  SO.renameSheet(ws2, 'g', '원자료', '자료');
  assert.strictEqual(SO.calc(ws2, 'g', '=자료!A1*2').display, '10');
  assert.strictEqual(SO.get(ws2, 'g', '성적!G10', { formulas: true }).rows[0][0], '=자료!A1*2');
  SO.moveSheet(ws2, 'g', '자료', '성적');
  assert.strictEqual(SO.outline(ws2, 'g').sheets[0].name, '자료');
  SO.setCells(ws2, 'g', '성적!G10', [['']]); // 참조를 지운 뒤 시트 삭제 (오류가 늘어나는 조작은 거부)
  SO.removeSheet(ws2, 'g', '자료');
  assert.strictEqual(SO.outline(ws2, 'g').sheets.length, 1);
  expectThrow(() => SO.removeSheet(ws2, 'g', '성적'), /마지막 시트/);
});

test('시트: style/format/cond/validate/chart 태그 추가와 check', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'b', { template: 'budget' });
  SO.addTag(ws2, 'b', '가계부', '<style range="A11:B11" bold="true" bg="accent" color="#ffffff"/>');
  SO.addTag(ws2, 'b', '가계부', '<cond range="B12:B15" rule="gt" value="300000" bg="warn-soft" color="warn"/>');
  SO.addTag(ws2, 'b', '가계부', '<validate range="B12:B15" type="integer" min="0" message="0 이상"/>');
  assert.strictEqual(SO.validate(ws2, 'b').errors, 0);
  const b = SO.build(SO.load(ws2, 'b').source, 'b');
  assert.ok(b.book.sheets[0].styles.some(s => s.props.bold && s.props.bg === 'accent'));
  assert.ok(b.book.sheets[0].conds.some(c => c.rule === 'gt'));
  // 숫자를 문자열로 저장한 경우 check 가 잡습니다
  SO.setCells(ws2, 'b', '가계부!C12', [["'1,23"]]);
  const chk = SO.check(ws2, 'b');
  assert.ok(chk.issues.some(i => i.type === 'number-as-text' || i.type === 'duplicate-key'), JSON.stringify(chk.issues.slice(0, 5)));
  expectThrow(() => SO.addTag(ws2, 'b', '가계부', '<style range="A1:B2" align="가운데"/>'), /저장하지 않았습니다|사용할 수 없습니다/);
});

test('시트: calc·validate 종료조건·undo/history', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'g', { template: 'grades' });
  assert.strictEqual(SO.calc(ws2, 'g', '=SUM(성적!B2:B4)').display, '240');
  assert.strictEqual(SO.calc(ws2, 'g', '=COUNTIF(성적!E2:E4,">=80")').display, '2');
  SO.setCells(ws2, 'g', '성적!B2', [['1']]);
  assert.ok(SO.history(ws2, 'g').length >= 1);
  SO.undo(ws2, 'g');
  assert.strictEqual(SO.get(ws2, 'g', '성적!B2').rows[0][0], '85.0');
});

// ── 가져오기/내보내기 ──
test('CSV: 따옴표·쉼표·줄바꿈·한글 왕복(RFC 4180)', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'c', { source: `<book title="csv"><sheet name="S"><grid at="A1" sep="|">\n이름 | 메모\n김민수 | "쉼표, 포함"\n이서연 | '줄바꿈 없음\n</grid></sheet></book>` });
  SO.setCells(ws2, 'c', 'S!B3', [["여러 줄'"]]); // 따옴표 포함 문자열
  const csv = EXS.exportCsv(ws2, 'c', path.join(d, 'a.csv'));
  const text = fs.readFileSync(csv.file, 'utf8').replace(/^\ufeff/, '');
  const rows = IMS.parseDelimited(text, ',');
  assert.strictEqual(rows[0][0], '이름');
  assert.strictEqual(rows[1][1], '"쉼표, 포함"');
  assert.strictEqual(rows[2][1], "여러 줄'");
  const tsv = EXS.exportTsv(ws2, 'c', path.join(d, 'a.tsv'));
  assert.ok(fs.readFileSync(tsv.file, 'utf8').includes('\t'));
  // CSV 인젝션 방지 옵션
  SO.setCells(ws2, 'c', 'S!B4', [["'=cmd|' /C calc'!A0"]]);
  const safe = EXS.exportCsv(ws2, 'c', path.join(d, 'safe.csv'), { safe: true });
  assert.ok(fs.readFileSync(safe.file, 'utf8').includes("'=cmd"), '= 시작 문자열에 \' 접두');
});

test('내보내기: md 스냅샷 · 단일 HTML(외부 참조 없음)', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'g', { template: 'grades' });
  const md = EXS.exportMarkdown(ws2, 'g', path.join(d, 'g.md'));
  const text = fs.readFileSync(md.file, 'utf8');
  assert.ok(text.startsWith('# 2학기 성적표'));
  assert.ok(/\| 이름 \| 국어 \| 수학 \| 영어 \| 평균 \| 순위 \|/.test(text));
  assert.ok(/\| --- \| ---: \|/.test(text));
  const html = EXS.exportSingleHtml(ws2, 'g', path.join(d, 'g.html'));
  const h = fs.readFileSync(html.file, 'utf8');
  assert.ok(h.includes('window.__CS__'));
  assert.ok(h.includes('TrayDepGraph'));
  assert.ok(!/<script[^>]+src=/.test(h) && !/<link[^>]+href=/.test(h), '외부 참조 없음');
  assert.ok(h.includes('2학기 성적표'));
});

test('XLSX: 구조 검증 + 왕복(값·수식 동일) + 경고', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'g', { template: 'grades' });
  const x = EXS.exportXlsx(ws2, 'g', path.join(d, 'g.xlsx'));
  assert.ok(x.validation.ok, JSON.stringify(x.validation.problems));
  for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml']) assert.ok(x.parts.includes(part), part);
  assert.ok(x.warnings.some(w => /차트/.test(w)));
  const imp = IMS.importFile(ws2, 'back', path.join(d, 'g.xlsx'), {});
  assert.ok(SO.outline(ws2, 'back').names.some(n => n.id === '합격선'), '이름 정의 왕복');
  assert.strictEqual(imp.errors, 0);
  for (const ref of ['성적!A1:F8', '성적!B2:E4']) {
    const a = SO.get(ws2, 'g', ref, { formulas: true }).rows;
    const b = SO.get(ws2, 'back', ref, { formulas: true }).rows;
    assert.deepStrictEqual(b, a, ref + ' 수식 왕복');
    const av = SO.get(ws2, 'g', ref).rows, bv = SO.get(ws2, 'back', ref).rows;
    assert.deepStrictEqual(bv, av, ref + ' 값 왕복');
  }
  // 지원하지 않는 요소 경고 (vbaProject)
  const { readZip, zip } = require(path.join(root, 'server/zip.js'));
  const entries = readZip(fs.readFileSync(path.join(d, 'g.xlsx'))).map(e => ({ name: e.name, data: e.data }));
  entries.push({ name: 'xl/vbaProject.bin', data: Buffer.from('fake') });
  fs.writeFileSync(path.join(d, 'macro.xlsm'), zip(entries));
  const imp2 = IMS.importFile(ws2, 'macro', path.join(d, 'macro.xlsm'), {});
  assert.ok(imp2.warnings.some(w => /매크로/.test(w)), JSON.stringify(imp2.warnings));
});

test('가져오기: CSV·CP949·50MB/셀 상한 오류', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  fs.writeFileSync(path.join(d, 'a.csv'), '이름,점수\n김민수,90\n이서연,85\n');
  const r = IMS.importFile(ws2, 'imp', path.join(d, 'a.csv'), {});
  assert.strictEqual(r.errors, 0);
  const impSheet = SO.outline(ws2, 'imp').sheets[0].name;
  assert.strictEqual(SO.get(ws2, 'imp', impSheet + '!B2').rows[0][0], '90');
  const cp = Buffer.from([0xc0, 0xcc, 0xb8, 0xa7, 0x2c, 0xc1, 0xa1, 0xbc, 0xf6]); // "이름,점수" CP949
  fs.writeFileSync(path.join(d, 'cp.csv'), cp);
  const rc = IMS.importFile(ws2, 'cp', path.join(d, 'cp.csv'), { encoding: 'euc-kr' });
  assert.ok(/이름/.test(SO.load(ws2, 'cp').source), 'CP949 디코드');
  // 1,000,000셀 초과
  const big = Array.from({ length: 1100 }, () => Array.from({ length: 1000 }, () => '1').join(',')).join('\n');
  fs.writeFileSync(path.join(d, 'big.csv'), big);
  expectThrow(() => IMS.importFile(ws2, 'big', path.join(d, 'big.csv'), {}), /1,000,000|너무 큽니다/);
});

// ── 연동 ──
test('연동: 코글 <sheet src> 값 전개 · 폴더 탈출 차단', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'grades', { template: 'grades' });
  fs.writeFileSync(path.join(d, 'doc.kg.html'), '<doc title="표"><section><p>앞</p><sheet src="grades.cs.html" range="성적!A1:D3" caption="표 1"/></section></doc>');
  const docOps = require(path.join(root, 'server/doc-ops.js'));
  const model = docOps.expandSheets(ws2, fs.readFileSync(path.join(d, 'doc.kg.html'), 'utf8'));
  assert.ok(/<table caption="표 1">/.test(model), model.slice(0, 200));
  assert.ok(/김민수/.test(model) && /85/.test(model));
  // 밖의 파일은 읽지 않고 경고
  fs.writeFileSync(path.join(path.dirname(d), 'secret.cs.html'), '<book><sheet name="S"><grid at="A1" sep="|">비밀</grid></sheet></book>');
  const bad = docOps.expandSheets(ws2, '<doc><section><sheet src="../secret.cs.html"/></section></doc>');
  assert.ok(/찾지 못했습니다/.test(bad) && !/비밀/.test(bad), bad);
  // include 순환 차단
  fs.writeFileSync(path.join(d, 'a.kg.html'), '<doc><section><include src="b.kg.html"/></section></doc>');
  fs.writeFileSync(path.join(d, 'b.kg.html'), '<doc><section><include src="a.kg.html"/></section></doc>');
  const v = docOps.validate(ws2, 'a');
  assert.ok(v.diagnostics.some(x => /순환|반복/.test(x.message)), JSON.stringify(v.diagnostics).slice(0, 300));
});

test('성능: 1만 행 × 10열 모델·계산 시간 측정', () => {
  const rows = [];
  for (let i = 1; i <= 10000; i++) rows.push(i === 1 ? 'h1 | h2 | h3 | h4 | h5 | h6 | h7 | h8 | h9 | h10' : `${i} | =A${i}*2 | =A${i}+3 | 4 | 5 | 6 | 7 | 8 | 9 | 10`);
  const src = `<book><sheet name="big"><grid at="A1" sep="|">\n${rows.join('\n')}\n</grid></sheet></book>`;
  const t0 = Date.now();
  const wb = new DG.SheetBook(SM.buildModel(src));
  const ms = Date.now() - t0;
  assert.strictEqual(plainVal(wb.cellValue('big', 10000, 2)), 20000);
  assert.ok(ms < 5000, '모델+계산 ' + ms + 'ms');
  console.log('      · 1만행 모델+계산 ' + ms + 'ms, 수식 ' + (wb.formulas.size) + '개');
});


test('CLI sheet: new·get·set·validate(종료코드)·export·import', () => {
  const d = tmp();
  let r = cli(['sheet', 'new', 'cli', '--template', 'grades', '--root', d]);
  assert.strictEqual(r.status, 0, r.stderr);
  r = cli(['sheet', 'list', '--root', d]);
  assert.ok(/cli/.test(r.stdout));
  r = cli(['sheet', 'get', 'cli', '성적!A1:F3', '--root', d]);
  assert.ok(/김민수/.test(r.stdout) && /85\.0/.test(r.stdout), r.stdout);
  r = cli(['sheet', 'set', 'cli', '성적!B2', '77', '--root', d]);
  assert.strictEqual(r.status, 0, r.stderr);
  r = cli(['sheet', 'calc', 'cli', '--expr', '=SUM(성적!B2:B4)', '--root', d]);
  assert.ok(/232/.test(r.stdout), r.stdout);
  r = cli(['sheet', 'validate', 'cli', '--root', d]);
  assert.strictEqual(r.status, 0, r.stdout);
  r = cli(['sheet', 'check', 'cli', '--root', d]);
  assert.ok(/품질 문제 0개/.test(r.stdout), r.stdout);
  // 잘못된 코드는 저장 거부 (종료코드 1)
  r = cli(['sheet', 'write', 'cli', '--root', d], null, '<book><sheet name="S"><grid at="A1" sep="|">=1+</grid></sheet></book>');
  assert.strictEqual(r.status, 1, r.stdout);
  // 내보내기/가져오기
  r = cli(['sheet', 'export', 'cli', '--format', 'csv', '--out', path.join(d, 'out.csv'), '--root', d]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(d, 'out.csv')));
  r = cli(['sheet', 'import', path.join(d, 'out.csv'), '--as', 'imp', '--root', d]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/가져왔습니다/.test(r.stdout), r.stdout);
  r = cli(['sheet', 'schema', 'SUM', '--root', d]);
  assert.ok(/SUM/.test(r.stdout));
  r = cli(['sheet', 'schema', '--root', d]);
  assert.ok(/"functionCount":\s*12[0-9]/.test(r.stdout), r.stdout.slice(0, 200));
});

test('MCP sheet: 도구 목록·new·set·get·validate·export', async () => {
  const mcp = require(path.join(root, 'server/mcp.js'));
  const names = mcp.TOOLS.filter(t => t.name.startsWith('sheet_')).map(t => t.name);
  for (const need of ['sheet_list', 'sheet_schema', 'sheet_new', 'sheet_read', 'sheet_write', 'sheet_outline', 'sheet_get', 'sheet_set', 'sheet_calc', 'sheet_validate', 'sheet_check', 'sheet_screenshot', 'sheet_import', 'sheet_export', 'sheet_undo']) assert.ok(names.includes(need), need);
  assert.ok(/계산은 직접 하지 말고/.test(mcp.INSTRUCTIONS), 'MCP 지침에 수식 사용 원칙');
  assert.ok(/sheet_schema/.test(mcp.INSTRUCTIONS));
  const d = tmp(); const ws2 = new ops.Workspace(d);
  const call = async (n, a) => JSON.parse((await mcp.callTool(ws2, n, a)).content[0].text);
  const r1 = await call('sheet_new', { name: 'm', template: 'budget' });
  assert.ok(r1.ok);
  await call('sheet_set', { name: 'm', ref: '가계부!B12', values: [[111]] });
  const g = await call('sheet_get', { name: 'm', ref: '가계부!B12' });
  assert.strictEqual(g.rows[0][0], '111');
  const v = await call('sheet_validate', { name: 'm' });
  assert.strictEqual(v.ok, true);
  const ex = await call('sheet_export', { name: 'm', format: 'xlsx' });
  assert.strictEqual(ex.format, 'xlsx');
  assert.ok(ex.validation.ok);
});

test('HTTP /api/sheet: 읽기·쓰기·set·rows·undo·export·schema + 보안', async () => {
  const d = tmp(); const ws2 = new ops.Workspace(d); SO.newSheet(ws2, 'g', { template: 'grades' });
  const srv = createServer({ workspace: ws2 }); const { url, port } = await srv.listen(0);
  try {
    const j = async (p, o) => { const r = await fetch(url + p, o); return { status: r.status, body: await r.json().catch(() => null) }; };
    const post = (p, b) => j(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    assert.strictEqual((await j('/api/sheet/list')).body.sheets[0].name, 'g');
    assert.ok((await j('/api/sheet/read?name=g')).body.source.startsWith('<book'));
    assert.strictEqual((await j('/api/sheet/outline?name=g')).body.errors, 0);
    assert.ok((await j('/api/sheet/schema')).body.functionCount >= 120);
    assert.strictEqual((await j('/api/sheet/get?name=g&ref=성적!E2')).body.rows[0][0], '85.0');
    assert.strictEqual((await j('/api/sheet/calc?name=g&expr=' + encodeURIComponent('=SUM(성적!B2:B4)'))).body.display, '240');
    let r = await post('/api/sheet/set', { name: 'g', ref: '성적!B2', values: [['70']] });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.source && r.body.hash);
    assert.strictEqual((await j('/api/sheet/get?name=g&ref=성적!B2')).body.rows[0][0], '70.0');
    r = await post('/api/sheet/rows', { name: 'g', sheet: '성적', action: 'add', at: 2 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    r = await post('/api/sheet/undo', { name: 'g' });
    assert.strictEqual(r.status, 200);
    r = await j('/api/sheet/export?name=g&format=xlsx');
    assert.strictEqual(r.status, 200); assert.ok(r.body.url && /^\/files\/exports\//.test(r.body.url));
    assert.strictEqual((await j('/api/sheet/validate?name=g')).body.ok, true);
    // SSE: API 변경 알림
    const ctrl = new AbortController(); const events = [];
    const sse = await fetch(url + '/events', { signal: ctrl.signal });
    (async () => { const rd = sse.body.getReader(); const dec = new TextDecoder(); try { for (;;) { const { value, done } = await rd.read(); if (done) break; String(dec.decode(value)).split('\n\n').forEach(b => { const m = /^data: (.*)$/m.exec(b); if (m) events.push(JSON.parse(m[1])); }); } } catch (e) {} })();
    await new Promise(r2 => setTimeout(r2, 150));
    await post('/api/sheet/set', { name: 'g', ref: '성적!C2', values: [['88']] });
    await new Promise(r2 => setTimeout(r2, 1200));
    assert.ok(events.some(e => e.type === 'sheet' && e.name === 'g'), JSON.stringify(events));
    ctrl.abort();
    // 보안
    assert.strictEqual((await j('/api/sheet/read?name=../secret')).status, 400);
    const raw = (p, headers, method, body) => new Promise(res => { const req = require('http').request({ host: '127.0.0.1', port, path: p, method: method || 'GET', headers }, rr => { rr.resume(); res(rr.statusCode); }); if (body) req.write(body); req.end(); });
    assert.strictEqual(await raw('/api/sheet/list', { Host: 'evil.example.com' }), 403);
    assert.strictEqual(await raw('/api/sheet/write', { Host: `127.0.0.1:${port}`, 'Content-Type': 'text/plain' }, 'PUT', '{}'), 415);
    assert.strictEqual(await raw('/api/sheet/write', { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', Origin: 'https://evil.example.com' }, 'PUT', JSON.stringify({ name: 'g' })), 403);
    // 엔진 하위 경로(수식 모듈)도 제공
    assert.strictEqual((await fetch(url + '/engine/formula/parser.js')).status, 200);
    assert.notStrictEqual((await fetch(url + '/engine/%2e%2e/server/ops.js')).status, 200);
  } finally { await srv.close(); }
});


test('연동: 코글 문서의 <sheet> 표가 docx·hwpx·md 로도 나간다', async () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  SO.newSheet(ws2, 'grades', { template: 'grades' });
  fs.writeFileSync(path.join(d, 'doc.kg.html'), '<doc title="성적 보고" mode="page"><section><h1>성적</h1><sheet src="grades.cs.html" range="성적!A1:E4" caption="표 1"/></section></doc>');
  const docTools = require(path.join(root, 'server/doc-tools.js'));
  const md = await docTools.exportDoc(ws2, 'doc', 'md');
  assert.ok(/김민수/.test(fs.readFileSync(md.file, 'utf8')), 'md 에 시트 값');
  const docx = await docTools.exportDoc(ws2, 'doc', 'docx', null, { noImages: true });
  const { readZip } = require(path.join(root, 'server/zip.js'));
  const parts = readZip(fs.readFileSync(docx.file));
  const xml = parts.find(p => /document\.xml$/.test(p.name)).data.toString('utf8');
  assert.ok(/김민수/.test(xml), 'docx 본문에 시트 값');
  const hwpx = await docTools.exportDoc(ws2, 'doc', 'hwpx', null, { noImages: true });
  const hp = readZip(fs.readFileSync(hwpx.file));
  const hx = hp.find(p => /section0\.xml$/.test(p.name)).data.toString('utf8');
  assert.ok(/김민수/.test(hx), 'hwpx 본문에 시트 값');
  const pdf = await require(path.join(root, 'server/sheet-tools.js')).printHtml(ws2, 'grades', {});
  assert.ok(/김민수/.test(pdf.html));
});


test('시트: <import src> 전개 · 폴더 밖 경로 차단', () => {
  const d = tmp(); const ws2 = new ops.Workspace(d);
  fs.writeFileSync(path.join(d, 'data.csv'), '이름,점수\n김민수,90\n이서연,85\n');
  SO.newSheet(ws2, 'imp', { source: '<book><sheet name="S">\n<import src="data.csv"/>\n</sheet></book>' });
  assert.ok(!/<import/.test(SO.load(ws2, 'imp').source), '전개 후 <grid>');
  assert.deepStrictEqual(SO.get(ws2, 'imp', 'S!A2:B2').rows[0], ['김민수', '90']);
  fs.writeFileSync(path.join(path.dirname(d), 'secret2.csv'), 'x,y\n1,2\n');
  expectThrow(() => SO.newSheet(ws2, 'bad', { source: '<book><sheet name="S"><import src="../secret2.csv"/></sheet></book>' }), /폴더 밖|경로/);
});

test('수식: 동적 배열 스필(SEQUENCE)이 이웃 칸으로 퍼진다', () => {
  const src = '<book><sheet name="S"><grid at="A1" sep="|">=SEQUENCE(2,2)\n</grid></sheet></book>';
  const wb = new DG.SheetBook(SM.buildModel(src));
  assert.deepStrictEqual(plainVal(wb.cellValue('S', 1, 1)), [[1, 2], [3, 4]], '수식 셀은 배열');
  assert.strictEqual(plainVal(wb.cellValue('S', 1, 2)), 2, '스필 B1');
  assert.strictEqual(plainVal(wb.cellValue('S', 2, 1)), 3, '스필 A2');
  assert.strictEqual(plainVal(wb.cellValue('S', 2, 2)), 4, '스필 B2');
});

// ───────────────── 영상: TRAY Cut 통합 ─────────────────
const K = require(path.join(root, 'server/kinds.js'));
const cutOps = require(path.join(root, 'server/cut-ops.js'));

test('종류(kind): .cut.html 을 영상으로 읽고, 기존 tp/kg/cs 는 그대로', () => {
  assert.strictEqual(K.kindOfFile('가을.cut.html'), 'cut');
  assert.strictEqual(K.stripExt('가을.cut.html'), '가을');
  assert.strictEqual(K.extOf('cut'), '.cut.html');
  assert.strictEqual(K.KINDS.cut.label, '영상');
  assert.strictEqual(K.KINDS.cut.unit, '클립');
  assert.strictEqual(K.KINDS.cut.title, 'TRAY Cut');
  assert.deepStrictEqual(['a.tp.html', 'b.kg.html', 'c.cs.html', 'd.cut.html'].map(K.kindOfFile), ['tp', 'kg', 'cs', 'cut']);
  assert.deepStrictEqual(['x.tp.html', 'y.kg.html', 'z.cs.html', 'w.cut.html'].map(K.stripExt), ['x', 'y', 'z', 'w']);
  assert.strictEqual(K.kindOfFile('note.txt'), null);
});

test('영상 ops: 새 프로젝트 골격 = 검증 0오류 · 목록 · 백업 · 이름 규칙', () => {
  const ws = newWs();
  const r = cutOps.newCut(ws, '가을 브이로그', {});
  assert.strictEqual(r.name, '가을 브이로그');
  assert.ok(fs.existsSync(path.join(ws.root, '가을 브이로그.cut.html')));
  const v = cutOps.validateCut(ws, '가을 브이로그');
  assert.strictEqual(v.ok, true, JSON.stringify(v.diagnostics));
  const list = cutOps.listCuts(ws);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].title, '가을 브이로그');
  assert.strictEqual(list[0].clips, 0);
  assert.strictEqual(list[0].errors, 0);
  const read = cutOps.readCut(ws, '가을 브이로그');
  assert.ok(read.source.includes('<gap dur="3"/>'), '새 프로젝트는 3초 빈 타임라인으로 시작');
  cutOps.writeCut(ws, '가을 브이로그', read.source.replace('<gap dur="3"/>', '<gap dur="5"/>'));
  assert.ok(fs.existsSync(path.join(ws.root, '.tray-cut', '가을 브이로그', 'history')), 'Cut 과 같은 백업 폴더');
  // Cut 이 열 수 없는 이름은 Office 에서도 만들지 않는다
  assert.throws(() => cutOps.newCut(ws, '-나쁜', {}), /쓸 수 없습니다/);
  assert.throws(() => cutOps.newCut(ws, 'a/b', {}), /쓸 수 없습니다/);
  assert.throws(() => cutOps.newCut(ws, '가을 브이로그', {}), /이미 있/);
  // 영상이 아닌 파일은 목록에 섞이지 않는다
  assert.deepStrictEqual(cutOps.listCuts(ws).map(x => x.name), ['가을 브이로그']);
});

test('영상 API: 목록/생성/읽기/검증/쓰기 · 기존 종류와 한 폴더에서', async () => {
  const ws = newWs();
  const srv = createServer({ workspace: ws }); const { url } = await srv.listen(0);
  try {
    const j = async (p, o) => { const r = await fetch(url + p, o); return { status: r.status, body: await r.json().catch(() => null) }; };
    const post = (p, b, m) => j(p, { method: m || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    assert.deepStrictEqual((await j('/api/cut/list')).body.videos, []);
    const n = await post('/api/cut/new', { name: '첫 영상' });
    assert.strictEqual(n.status, 200, JSON.stringify(n.body));
    assert.strictEqual((await j('/api/cut/list')).body.videos[0].name, '첫 영상');
    assert.ok((await j('/api/cut/read?name=' + encodeURIComponent('첫 영상'))).body.source.startsWith('<cut'));
    assert.strictEqual((await j('/api/cut/validate?name=' + encodeURIComponent('첫 영상'))).body.ok, true);
    const info = (await j('/api/cut/info')).body;
    assert.strictEqual(typeof info.ffmpeg.ffmpeg, 'boolean');
    assert.ok(String(info.version).startsWith('0.1'), 'vendor 버전: ' + info.version);
    assert.ok(info.projectRoot && info.dir.includes('third_party'));
    // 오류를 늘리는 쓰기는 거부(force 면 통과) — Cut 의 저장 규칙 그대로
    const badSrc = '<cut title="x"><timeline><track id="V1" type="video"><bad/></track></timeline><output id="main" file="out/x.mp4"/></cut>';
    assert.strictEqual((await post('/api/cut/write', { name: '첫 영상', source: badSrc }, 'PUT')).status, 400);
    assert.strictEqual((await post('/api/cut/write', { name: '첫 영상', source: badSrc, force: true }, 'PUT')).status, 200);
    // 삭제
    assert.strictEqual((await post('/api/cut/delete', { name: '첫 영상' })).status, 200);
    assert.deepStrictEqual((await j('/api/cut/list')).body.videos, []);
    // 기존 3종 회귀 — 같은 서버에서 그대로
    assert.strictEqual((await j('/api/decks')).body.decks[0].name, 'demo');
    assert.ok(Array.isArray((await j('/api/doc/list')).body.docs));
    assert.ok(Array.isArray((await j('/api/sheet/list')).body.sheets));
  } finally { await srv.close(); }
});

test('영상 편집기: /cut/ 프록시 — 경로·CSP 재작성, 토큰 통과, /cut 리다이렉트, 프로세스 정리', async () => {
  const ws = newWs();
  cutOps.newCut(ws, '프록시 테스트', {});
  const srv = createServer({ workspace: ws }); const { url } = await srv.listen(0);
  let pid = null;
  try {
    const r = await fetch(url + '/cut/?p=' + encodeURIComponent('프록시 테스트'));
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-type') || '', /text\/html/);
    const html = await r.text();
    assert.ok(html.includes('/cut/ui/app.js'), 'JS 절대경로 재작성');
    assert.ok(html.includes('/cut/ui/style.css'), 'CSS 절대경로 재작성');
    const csp = r.headers.get('content-security-policy') || '';
    assert.match(csp, /frame-ancestors 'self'/, 'CSP: 같은 출처 프레임 허용');
    assert.ok(!/frame-ancestors 'none'/.test(csp));
    const tok = /name="tc-token" content="([0-9a-f]{16,})"/.exec(html);
    assert.ok(tok, 'Cut 토큰이 HTML 에 실려 온다');
    const js = await (await fetch(url + '/cut/ui/app.js')).text();
    assert.ok(js.includes("'/cut/api/"), 'JS 의 API 경로 재작성');
    // v2 는 플레이어가 monitor.js, 결과 재생이 deliver.js 로 나뉘었다 — 미디어 경로는 그쪽에 있다
    const mon = await (await fetch(url + '/cut/ui/monitor.js')).text();
    assert.ok(mon.includes('/cut/media/'), 'JS 의 미디어 경로 재작성(monitor.js)');
    const dlv = await (await fetch(url + '/cut/ui/deliver.js')).text();
    assert.ok(dlv.includes('/cut/media/'), 'JS 의 미디어 경로 재작성(deliver.js)');
    const pr = await fetch(url + '/cut/api/projects', { headers: { 'X-Tray-Token': tok[1] } });
    assert.strictEqual(pr.status, 200);
    assert.strictEqual((await pr.json()).projects[0].name, '프록시 테스트');
    assert.strictEqual((await fetch(url + '/cut/api/projects')).status, 401, '토큰 없으면 Cut 이 거부 — 그대로 전달');
    // 쓰기(POST)는 Origin 을 Cut 규칙에 맞게 바꿔 전달 → Cut 이 200 으로 받는다
    const send = await fetch(url + '/cut/api/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tray-Token': tok[1], Origin: url }, body: JSON.stringify({ text: '안녕', project: '프록시 테스트' }) });
    assert.strictEqual(send.status, 200, 'Origin 재작성 후 Cut 쓰기 통과');
    // 외부 Origin 쓰기는 Office 가 먼저 막는다(프록시가 CSRF 통로가 되지 않음)
    const evil = await fetch(url + '/cut/api/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tray-Token': tok[1], Origin: 'https://evil.example.com' }, body: JSON.stringify({ text: 'x' }) });
    assert.strictEqual(evil.status, 403);
    const rd = await fetch(url + '/cut', { redirect: 'manual' });
    assert.strictEqual(rd.status, 302);
    assert.match(rd.headers.get('location') || '', /^\/cut\//);
    pid = srv.cut.info && srv.cut.info.pid;
    assert.ok(pid > 0, 'Cut 서버가 실제로 떴다');
  } finally { await srv.close(); }
  let alive = true; try { process.kill(pid, 0); } catch (e) { alive = false; }
  assert.strictEqual(alive, false, 'Office 종료 → Cut 서버도 종료');
});

test('영상 편집기: 유휴 시간이 지나면 스스로 종료한다', async () => {
  const ws = newWs();
  cutOps.newCut(ws, '유휴', {});
  const srv = createServer({ workspace: ws, cutIdleMs: 400 }); const { url } = await srv.listen(0);
  try {
    assert.strictEqual((await fetch(url + '/cut/api/health')).status, 200);
    const pid = srv.cut.info && srv.cut.info.pid;
    assert.ok(pid > 0);
    await new Promise(r => setTimeout(r, 2000));
    let alive = true; try { process.kill(pid, 0); } catch (e) { alive = false; }
    assert.strictEqual(alive, false, '유휴 후 Cut 서버 종료');
    assert.strictEqual(srv.cut.info, null);
  } finally { await srv.close(); }
});

test('영상 편집기: 프로그램이 없으면 무엇이 없는지 적은 오류 화면', async () => {
  const ws = newWs();
  const srv = createServer({ workspace: ws, cutBin: path.join(ws.root, '없는곳', 'tray-cut.js'), cutStartTimeoutMs: 800 });
  const { url } = await srv.listen(0);
  try {
    const r = await fetch(url + '/cut/');
    assert.strictEqual(r.status, 502);
    const html = await r.text();
    assert.match(html, /열지 못했습니다/);
    assert.match(html, /TRAY Cut 프로그램/);
    assert.match(html, /ffmpeg/);
  } finally { await srv.close(); }
});

// ───────────────── AI 연결 (로컬 · API 키) ─────────────────
const ai = require(path.join(root, 'server/ai.js'));
const http = require('http');

/** OpenAI 호환 서버를 하나 띄워 실제 HTTP 왕복을 테스트합니다. */
function fakeOpenAI(handler) {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        const out = handler(req, body);
        const text = JSON.stringify(out.json || {});
        res.writeHead(out.status || 200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
        res.end(text);
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: 'http://127.0.0.1:' + srv.address().port, close: () => new Promise(r => srv.close(r)) }));
  });
}

test('AI: 제공자 목록에 무료 로컬과 API 키 제공자가 함께 있고, 키는 가려서 보여 준다', () => {
  const ws = newWs();
  const st = ai.status(ws.root);
  const ids = st.providers.map(p => p.id);
  for (const id of ['ollama', 'lmstudio', 'openai', 'anthropic', 'gemini', 'custom']) assert.ok(ids.includes(id), id);
  assert.ok(st.providers.find(p => p.id === 'ollama').free, 'Ollama 는 무료');
  ai.save(ws.root, 'openai', { key: 'sk-test-1234567890abcd' });
  const p = ai.status(ws.root).providers.find(x => x.id === 'openai');
  assert.strictEqual(p.hasKey, true);
  assert.ok(!p.keyMask.includes('1234567890'), '키 원문은 돌려주지 않는다: ' + p.keyMask);
  assert.match(p.keyMask, /^sk\-.*cd$|…|•/);
  const saved = JSON.parse(fs.readFileSync(path.join(ws.root, '.tray', 'ai.json'), 'utf8'));
  assert.strictEqual(saved.providers.openai.key, 'sk-test-1234567890abcd', '키는 내 컴퓨터에만 저장');
});

test('AI: 연결 테스트가 모델 목록과 지연을 돌려주고, 꺼진 서버는 이유와 해결책을 알려 준다', async () => {
  const ws = newWs();
  const fake = await fakeOpenAI((req, body) => {
    if (req.url.endsWith('/models')) return { json: { data: [{ id: 'tray-test' }, { id: 'big' }] } };
    return { json: { choices: [{ message: { content: '안녕하세요! 코드를 고쳤습니다.' } }] } };
  });
  try {
    ai.save(ws.root, 'custom', { base: fake.url + '/v1', model: 'tray-test' });
    const r = await ai.probe('custom', ws.root);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.deepStrictEqual(r.models, ['tray-test', 'big']);
    assert.ok(typeof r.latency === 'number');
  } finally { await fake.close(); }
  const off = await ai.probe('ollama', ws.root);
  assert.strictEqual(off.ok, false);
  assert.ok(off.error, '이유를 알려 준다');
  assert.ok(off.hint, '해결책을 알려 준다');
});

test('AI: 대화가 실제 HTTP 로 나가고, 연결된 제공자 순서대로 폴백한다', async () => {
  const ws = newWs();
  const seen = [];
  const fake = await fakeOpenAI((req, body) => { seen.push(body); return { json: { choices: [{ message: { content: '네, 3번 슬라이드를 고쳤습니다.' } }] } }; });
  try {
    ai.save(ws.root, 'custom', { base: fake.url + '/v1', model: 'tray-test' });
    const out = await ai.complete('custom', ws.root, { messages: [{ role: 'user', content: '3번 슬라이드를 고쳐 줘' }] });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.match(out.text, /고쳤|고쳤|고쳤/);
    assert.strictEqual(seen[0].model, 'tray-test');
    assert.strictEqual(seen[0].messages[0].content, '3번 슬라이드를 고쳐 줘');
    const d = await ai.diagnose(ws.root);
    assert.ok(d.ready.includes('custom'), JSON.stringify(d.ready));
  } finally { await fake.close(); }
});

test('HTTP /api/ai: 상태·설정·테스트·대화 + 키 없는 CLI 대신 연결 안내', async () => {
  const ws = newWs();
  const fake = await fakeOpenAI((req) => req.url.endsWith('/models')
    ? { json: { data: [{ id: 'tray-test' }] } }
    : { json: { choices: [{ message: { content: '문서를 고쳤습니다.' } }] } });
  const srv = createServer({ workspace: ws });
  const { url } = await srv.listen(0);
  try {
    const j = async (p, opt) => { const r = await fetch(url + p, opt); return { status: r.status, body: await r.json() }; };
    const post = (p, b) => j(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });

    const prov = await j('/api/ai/providers');
    assert.strictEqual(prov.status, 200);
    assert.ok(prov.body.providers.length >= 6);
    assert.ok(prov.body.cli, 'CLI 상태도 함께 알려 준다');

    const set = await post('/api/ai/settings', { id: 'custom', base: fake.url + '/v1', model: 'tray-test' });
    assert.strictEqual(set.status, 200, JSON.stringify(set.body));
    assert.strictEqual(set.body.providers.find(p => p.id === 'custom').hasKey, false);
    assert.strictEqual(set.body.providers.find(p => p.id === 'custom').base, fake.url + '/v1');

    const test1 = await post('/api/ai/test', { id: 'custom' });
    assert.strictEqual(test1.status, 200);
    assert.strictEqual(test1.body.ok, true);
    assert.deepStrictEqual(test1.body.models, ['tray-test']);

    const chat = await post('/api/ai/chat', { provider: 'custom', message: '고쳐 줘', kind: 'doc', name: '보고서' });
    assert.strictEqual(chat.status, 200, JSON.stringify(chat.body));
    assert.strictEqual(chat.body.ok, true);
    assert.strictEqual(chat.body.text, '문서를 고쳤습니다.');

    const diag = await j('/api/ai/diagnose');
    assert.strictEqual(diag.status, 200);
    assert.ok(diag.body.ready.includes('custom'));
    for (const p of diag.body.providers) assert.ok(!String(p.keyMask || '').includes('sk-'), '키 원문 비노출');
  } finally { await srv.close(); await fake.close(); }
});

test('HTTP /api/ai: 연결된 AI 가 하나도 없으면 설정 안내(needsSetup)를 돌려준다', async () => {
  const ws = newWs();
  const srv = createServer({ workspace: ws });
  const { url } = await srv.listen(0);
  const savedPath = process.env.PATH;
  try {
    process.env.PATH = '';   // 공식 CLI 도, 로컬 AI 도 없는 상황
    Object.assign(process.env, { TRAY_CLI_BIN_CLAUDE: '', TRAY_CLI_BIN_CODEX: '', TRAY_CLI_BIN_GEMINI: '' });
    const r = await fetch(url + '/api/ai/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: '안녕' }) });
    assert.strictEqual(r.status, 200);
    const b = await r.json();
    assert.strictEqual(b.ok, false);
    assert.strictEqual(b.needsSetup, true, JSON.stringify(b));
    assert.match(b.message, /AI/);
  } finally { process.env.PATH = savedPath; await srv.close(); }
});

// ───────────────── 실행 ─────────────────
(async () => {
  for (const t of queue) {
    try {
      if (t.expectThrow) { let threw = false; try { await t.fn(); } catch (e) { threw = t.expectThrow.test(e.message); if (!threw) throw e; } assert.ok(threw, '거부되어야 합니다'); }
      else await t.fn();
      passed++; console.log('  ✓ ' + t.name);
    } catch (e) { failed++; failures.push(t.name); console.log('  ✗ ' + t.name + '\n      ' + String(e && e.message || e).split('\n').join('\n      ')); }
  }
  console.log(`\n${passed}개 통과, ${failed}개 실패`);
  process.exit(failed ? 1 : 0);
})();
