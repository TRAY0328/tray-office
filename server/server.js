/*
 * TRAY Point · 로컬 서버 (외부 라이브러리 없이 Node 기본 기능만 사용)
 *  - 편집기/뷰어 화면 제공, 작업 폴더 파일 제공
 *  - JSON API (/api/...) — AI·스크립트가 호출
 *  - SSE(/events) — 파일이 바뀌면 화면에 즉시 알림 (AI가 코드를 쓰는 즉시 슬라이드가 갱신됨)
 *  - 보안: 127.0.0.1에만 바인딩, Host 검사(DNS 리바인딩 방지), 쓰기는 JSON만 허용(CSRF 방지)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const P = require('../engine/parser.js');
const ops = require('./ops.js');
const sheetOps = require('./sheet-ops.js');
const K = require('./kinds.js');
const cutBridge = require('./cut-bridge.js');
const cutOps = require('./cut-ops.js');
const cliConnect = require('./cli-connect.js');
const { exportHtml } = require('./exporter.js');

const ENGINE = path.resolve(__dirname, '..', 'engine');
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8' };

function createServer(opts) {
  const ws = opts.workspace instanceof ops.Workspace ? opts.workspace : new ops.Workspace(opts.root);
  const clients = new Set();
  const known = new Map(); // kind:name -> hash
  let listSig = '', listSigKg = '', listSigCs = '', listSigCut = '';
  let port = 0;
  const cutSrv = cutBridge.create({ root: ws.root, idleMs: opts.cutIdleMs, bin: opts.cutBin, startTimeoutMs: opts.cutStartTimeoutMs }); // 영상 편집기(TRAY Cut) 서버 브리지

  const broadcast = obj => { const data = `data: ${JSON.stringify(obj)}\n\n`; clients.forEach(res => { try { res.write(data); } catch (e) {} }); };

  // ── 파일 감시: 폴링(모든 OS에서 안정적) ──
  function scan(first) {
    let files;
    try { files = fs.readdirSync(ws.root).filter(f => K.kindOfFile(f)); } catch (e) { return; }
    // 종류별 목록 변화 → 화면의 목록 갱신
    const tp = files.filter(f => K.kindOfFile(f) === 'tp').sort();
    const kg = files.filter(f => K.kindOfFile(f) === 'kg').sort();
    const cs = files.filter(f => K.kindOfFile(f) === 'cs').sort();
    const cut = files.filter(f => K.kindOfFile(f) === 'cut').sort();
    const sig = tp.join('|');
    if (sig !== listSig) { listSig = sig; if (!first) broadcast({ type: 'decks' }); }
    const sigKg = kg.join('|');
    if (sigKg !== listSigKg) { listSigKg = sigKg; if (!first) broadcast({ type: 'docs' }); }
    const sigCs = cs.join('|');
    if (sigCs !== listSigCs) { listSigCs = sigCs; if (!first) broadcast({ type: 'sheets' }); }
    const sigCut = cut.join('|');
    if (sigCut !== listSigCut) { listSigCut = sigCut; if (!first) broadcast({ type: 'cut' }); }
    for (const f of files) {
      const kind = K.kindOfFile(f), name = K.stripExt(f), key = kind + ':' + name;
      let src; try { src = ops.normalize(fs.readFileSync(path.join(ws.root, f), 'utf8')); } catch (e) { continue; }
      const hash = P.hash(src);
      if (known.get(key) !== hash) {
        const had = known.has(key); known.set(key, hash);
        if (!first && had) broadcast({ type: kind === 'tp' ? 'deck' : kind === 'kg' ? 'doc' : kind === 'cs' ? 'sheet' : 'cut', name, hash, kind, by: 'file' });
      }
    }
  }
  scan(true);
  const timer = setInterval(() => scan(false), 450);
  timer.unref && timer.unref();
  const ping = setInterval(() => clients.forEach(res => { try { res.write(': ping\n\n'); } catch (e) {} }), 15000);
  ping.unref && ping.unref();

  function send(res, status, body, type, extra) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, Object.assign({ 'Content-Type': type || 'application/json; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, extra || {}));
    res.end(buf);
  }
  const fail = (res, e, status) => {
    const body = { error: e.message || String(e) };
    if (e.extra && e.extra.diagnostics) body.diagnostics = e.extra.diagnostics;
    send(res, status || (e.code === 'TRAY_OP' ? 400 : 500), body);
  };
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', c => { n += c.length; if (n > 40 * 1024 * 1024) { reject(new ops.OpError('요청이 너무 큽니다.')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => { try { const t = Buffer.concat(chunks).toString('utf8'); resolve(t ? JSON.parse(t) : {}); } catch (e) { reject(new ops.OpError('JSON 형식이 올바르지 않습니다.')); } });
      req.on('error', reject);
    });
  }
  function serveFile(req, res, file, cacheable) {
    let st; try { st = fs.statSync(file); } catch (e) { return send(res, 404, { error: '파일 없음' }); }
    if (!st.isFile()) return send(res, 404, { error: '파일 없음' });
    const ext = path.extname(file).slice(1).toLowerCase();
    const type = TYPES[ext] || 'application/octet-stream';
    const range = req.headers.range;
    const hdr = { 'Content-Type': type, 'Cache-Control': cacheable ? 'no-cache' : 'no-store', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' };
    if (range && /^bytes=/.test(range)) { // 동영상 탐색용 Range 지원
      const m = /bytes=(\d*)-(\d*)/.exec(range); let s = m[1] ? parseInt(m[1]) : 0, e = m[2] ? parseInt(m[2]) : st.size - 1;
      if (s >= st.size || e >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, Object.assign(hdr, { 'Content-Range': `bytes ${s}-${e}/${st.size}`, 'Content-Length': e - s + 1 }));
      return fs.createReadStream(file, { start: s, end: e }).pipe(res);
    }
    res.writeHead(200, Object.assign(hdr, { 'Content-Length': st.size }));
    fs.createReadStream(file).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://x');
      // Host 검사: localhost 계열만
      const host = (req.headers.host || '').toLowerCase();
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return send(res, 403, { error: '허용되지 않은 Host' });
      const p = u.pathname;
      const writeMethod = req.method !== 'GET' && req.method !== 'HEAD';
      if (writeMethod) {
        const ct = (req.headers['content-type'] || '').toLowerCase();
        if (!ct.startsWith('application/json')) return send(res, 415, { error: 'Content-Type: application/json 이 필요합니다.' });
        const origin = req.headers.origin;
        if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin)) return send(res, 403, { error: '허용되지 않은 Origin' });
      }
      const sheetTools = require('./sheet-tools.js');
      async function handleSheetApi(route, req2, u2, res2) {
        const nameQ = u2.searchParams.get('name') || u2.searchParams.get('sheet') || '';
        let b = {};
        if (writeMethod) b = await readBody(req2);
        const sname = b.name || nameQ;
        const notify = n => {
          try { const d = sheetOps.load(ws, n); known.set('cs:' + n, d.hash); broadcast({ type: 'sheet', name: n, hash: d.hash, kind: 'cs', by: 'api' }); } catch (e) {}
        };
        const withSource = (fn) => { const r = fn(); if (r && r.ok) { try { const d = sheetOps.load(ws, sname); r.source = d.source; r.hash = d.hash; } catch (e) {} notify(sname); } return r; };
        switch (req2.method + ' ' + route) {
          case 'GET list': return send(res2, 200, { sheets: sheetOps.listSheets(ws) }), true;
          case 'GET read': { const d = sheetOps.load(ws, nameQ); return send(res2, 200, { name: d.name, source: d.source, hash: d.hash }), true; }
          case 'PUT write': { const r = sheetOps.writeSheet(ws, sname, b.source || '', { force: !!b.force }); notify(r.name); return send(res2, 200, r), true; }
          case 'POST new': { const r = withSource(() => sheetOps.newSheet(ws, sname, { template: b.template, source: b.source })); return send(res2, 200, r), true; }
          case 'GET outline': return send(res2, 200, sheetOps.outline(ws, nameQ)), true;
          case 'GET get': {
            const mode = u2.searchParams.get('mode') || 'values';
            const r = sheetOps.get(ws, nameQ, u2.searchParams.get('ref') || u2.searchParams.get('range'), { values: mode === 'values', formulas: mode === 'formulas', json: mode === 'json' });
            return send(res2, 200, r), true;
          }
          case 'POST set': { const r = withSource(() => sheetOps.setCells(ws, sname, b.ref || 'A1', b.values, { force: !!b.force })); return send(res2, 200, r), true; }
          case 'POST rows': {
            const r = withSource(() => b.action === 'add' ? sheetOps.rowAdd(ws, sname, b.sheet, b.at, b.count)
              : b.action === 'rm' ? sheetOps.rowRm(ws, sname, b.sheet, b.at, b.count)
                : sheetOps.rowMv(ws, sname, b.sheet, b.from, b.to));
            return send(res2, 200, r), true;
          }
          case 'POST cols': {
            const r = withSource(() => b.action === 'add' ? sheetOps.colAdd(ws, sname, b.sheet, b.at, b.count)
              : b.action === 'rm' ? sheetOps.colRm(ws, sname, b.sheet, b.at, b.count)
                : sheetOps.colMv(ws, sname, b.sheet, b.from, b.to));
            return send(res2, 200, r), true;
          }
          case 'POST sheet': {
            let r;
            if (b.action === 'add') r = sheetOps.addSheet(ws, sname, b.sheet || b.newName);
            else if (b.action === 'rm') r = sheetOps.removeSheet(ws, sname, b.sheet);
            else if (b.action === 'rename') r = sheetOps.renameSheet(ws, sname, b.sheet, b.newName || b.to);
            else if (b.action === 'mv') r = sheetOps.moveSheet(ws, sname, b.sheet, b.to);
            else throw new ops.OpError('sheet.action 은 add|rm|rename|mv 입니다.');
            return send(res2, 200, withSource(() => r)), true;
          }
          case 'POST tag': { const r = withSource(() => sheetOps.addTag(ws, sname, b.sheet, b.markup)); return send(res2, 200, r), true; }
          case 'GET calc': { const r = sheetOps.calc(ws, nameQ, u2.searchParams.get('expr'), u2.searchParams.get('sheetName')); return send(res2, 200, r), true; }
          case 'GET validate': return send(res2, 200, sheetOps.validate(ws, nameQ)), true;
          case 'GET check': return send(res2, 200, sheetOps.check(ws, nameQ)), true;
          case 'POST undo': { const r = withSource(() => sheetOps.undo(ws, sname, b.id)); return send(res2, 200, r), true; }
          case 'GET history': return send(res2, 200, { history: sheetOps.history(ws, nameQ) }), true;
          case 'GET export': {
            const fmt = String(u2.searchParams.get('format') || 'xlsx');
            return sheetTools.exportSheet(ws, nameQ, fmt, u2.searchParams.get('out') || null)
              .then(r => { const file = r.file ? path.basename(r.file) : ''; send(res2, 200, Object.assign({}, r, { file, url: r.file ? '/files/exports/' + encodeURIComponent(file) : undefined })); })
              .catch(e => fail(res2, e)), true;
          }
          case 'GET shot': return sheetTools.shot(ws, nameQ, { sheetName: u2.searchParams.get('sheetName'), range: u2.searchParams.get('range'), out: u2.searchParams.get('out'), width: parseInt(u2.searchParams.get('width')) || 1400 })
            .then(r => send(res2, 200, Object.assign({}, r, { url: '/files/exports/' + encodeURIComponent(path.basename(r.file)) }))).catch(e => fail(res2, e)), true;
          case 'GET schema': { const r = require('../engine/sheet-schema.js').describe(u2.searchParams.get('tag') || undefined); return r ? (send(res2, 200, r), true) : (send(res2, 404, { error: '알 수 없는 태그' }), true); }
          case 'POST import': { const r = withSource(() => require('./import-sheet.js').importFile(ws, sname, b.file, { sheetName: b.sheetName, delimiter: b.delimiter, encoding: b.encoding })); return send(res2, 200, r), true; }
          default: return send(res2, 404, { error: `알 수 없는 시트 API: ${req2.method} /api/sheet/${route}` }), true;
        }
      }

      const docOps = require('./doc-ops.js');
      async function handleDocApi(route, req2, u2, res2) {
        const name = u2.searchParams.get('name') || u2.searchParams.get('doc') || '';
        let b = {};
        if (writeMethod) b = await readBody(req2);
        const docName = b.name || b.doc || name;
        const notify = n => {
          try { const d = docOps.readDoc(ws, n); known.set('kg:' + n, d.hash); broadcast({ type: 'doc', name: n, hash: d.hash, kind: 'kg', by: 'api' }); } catch (e) {}
        };
        const wrap = fn => { try { return fn(); } catch (e) { fail(res2, e); return true; } };
        switch (req2.method + ' ' + route) {
          case 'GET list': return send(res2, 200, { docs: docOps.listDocs(ws) }), true;
          case 'GET read': { const d = docOps.readDoc(ws, name); return send(res2, 200, { name: d.name, source: d.source, hash: d.hash }), true; }
          case 'PUT write': { const r = docOps.writeDoc(ws, docName, b.source || '', { force: !!b.force }); notify(r.name); return send(res2, 200, r), true; }
          case 'POST new': { const r = docOps.newDoc(ws, docName, { template: b.template, title: b.title, source: b.source, author: b.author }); notify(r.name); return send(res2, 200, r), true; }
          case 'GET assets': return send(res2, 200, docOps.assets(ws, name)), true;
          case 'GET outline': return send(res2, 200, docOps.outline(ws, name)), true;
          case 'GET validate': return send(res2, 200, docOps.validate(ws, name)), true;
          case 'GET blocks': { const d = docOps.readDoc(ws, name); return send(res2, 200, { name: d.name, blocks: docOps.blockList(docOps.buildModel(ws, d.source)) }), true; }
          case 'GET schema': { const S2 = require('../engine/doc-schema.js'); const r = S2.describe(u2.searchParams.get('tag') || undefined); return r ? (send(res2, 200, r), true) : (send(res2, 404, { error: '알 수 없는 태그' }), true); }
          case 'GET templates': return send(res2, 200, { templates: docOps.templateNames() }), true;
          case 'POST block/add': { const r = docOps.insertSource(ws, docName, { at: b.at, source: b.source }); notify(r.name); return send(res2, 200, r), true; }
          case 'POST block/set': { const r = docOps.updateBlock(ws, docName, parseInt(b.n), { source: b.source }); notify(r.name); return send(res2, 200, r), true; }
          case 'POST block/rm': { const r = docOps.removeBlock(ws, docName, parseInt(b.n)); notify(r.name); return send(res2, 200, r), true; }
          case 'POST block/mv': { const r = docOps.moveBlock(ws, docName, parseInt(b.from), parseInt(b.to)); notify(r.name); return send(res2, 200, r), true; }
          case 'POST vars': { const r = docOps.setVars(ws, docName, b.vars || b.set || {}); notify(r.name); return send(res2, 200, r), true; }
          case 'POST undo': { const r = docOps.undo(ws, docName, b.id); notify(r.name); return send(res2, 200, r), true; }
          case 'GET history': return send(res2, 200, { history: docOps.history(ws, name) }), true;
          case 'GET export': {
            const fmt = String(u2.searchParams.get('format') || 'pdf');
            const out = u2.searchParams.get('out') || null;
            return require('./doc-tools.js').exportDoc(ws, name, fmt, out)
              .then(r => {
                const file = r.file ? path.basename(r.file) : '';
                send(res2, 200, Object.assign({}, r, { file, url: r.file ? '/files/exports/' + encodeURIComponent(file) : undefined, text: undefined }));
              })
              .catch(e => fail(res2, e)), true;
          }
          case 'GET check':
            return require('./doc-tools.js').check(ws, name).then(r => send(res2, 200, r)).catch(e => fail(res2, e)), true;
          case 'GET shot':
            return require('./doc-tools.js').shot(ws, name, { page: parseInt(u2.searchParams.get('page')) || 1, out: u2.searchParams.get('out') || null })
              .then(r => send(res2, 200, Object.assign({}, r, { url: '/files/exports/' + encodeURIComponent(path.basename(r.file)) })))
              .catch(e => fail(res2, e)), true;
          default: return send(res2, 404, { error: `알 수 없는 문서 API: ${req2.method} /api/doc/${route}` }), true;
        }
      }

      // ── 화면/정적 파일 ──
      if (p === '/' || p === '/index.html') return serveFile(req, res, path.join(ENGINE, 'index.html'), true);
      if (p.startsWith('/engine/')) {
        const rel = decodeURIComponent(p.slice('/engine/'.length)).replace(/^\/+/, '');
        const f = path.resolve(ENGINE, rel);
        if (f !== ENGINE && !f.startsWith(ENGINE + path.sep)) return send(res, 403, { error: '허용되지 않은 경로' });
        if (!/\.(js|css|html)$/.test(f)) return send(res, 404, { error: 'not found' });
        return serveFile(req, res, f, true);
      }
      if (p.startsWith('/ui/')) {
        const rel = decodeURIComponent(p.slice('/ui/'.length)).replace(/^\/+/, '');
        const dir = path.resolve(ENGINE, '..', 'ui');
        const f = path.resolve(dir, rel);
        if (f !== dir && !f.startsWith(dir + path.sep)) return send(res, 403, { error: '허용되지 않은 경로' });
        if (!/\.(json|js|css|svg|png)$/.test(f)) return send(res, 404, { error: 'not found' });
        return serveFile(req, res, f, true);
      }
      if (p.startsWith('/files/')) {
        const f = ws.resolveInside(p.slice('/files/'.length));
        if (!f) return send(res, 403, { error: '허용되지 않은 경로' });
        return serveFile(req, res, f, false);
      }
      if (p === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write('retry: 1500\n\n'); clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }

      // ── 코글(문서) API ──
      if (p.startsWith('/api/sheet/')) return await handleSheetApi(p.slice('/api/sheet/'.length), req, u, res);
      if (p.startsWith('/api/doc/')) return await handleDocApi(p.slice('/api/doc/'.length), req, u, res);

      // ── 영상(TRAY Cut) 편집 화면 — Cut 서버로 리버스 프록시 ──
      if (p === '/cut' || p.startsWith('/cut/')) { await cutSrv.handle(req, res); return; }

      async function handleCutApi(route, req2, u2, res2) {
        const qName = u2.searchParams.get('name') || u2.searchParams.get('project') || u2.searchParams.get('video') || '';
        let b = {};
        if (writeMethod) b = await readBody(req2);
        const cname = b.name || b.project || qName;
        const notify = n => { try { const d = cutOps.readCut(ws, n); known.set('cut:' + n, d.hash); broadcast({ type: 'cut', name: n, hash: d.hash, kind: 'cut', by: 'api' }); } catch (e) {} };
        const run = fn => { try { return fn(); } catch (e) { fail(res2, e); return undefined; } };
        switch (req2.method + ' ' + route) {
          case 'GET list': return send(res2, 200, { videos: cutOps.listCuts(ws) });
          case 'GET info': return send(res2, 200, Object.assign({ projects: cutOps.listCuts(ws), dir: cutOps.CUT_DIR, bin: cutOps.CUT_BIN, projectRoot: ws.root, editor: '/?cut=' }, await cutSrv.status()));
          case 'POST start': return send(res2, 200, await cutSrv.status());
          case 'POST stop': await cutSrv.shutdown(); return send(res2, 200, { ok: true, stopped: true });
          case 'GET read': { const d = cutOps.readCut(ws, cname); return send(res2, 200, { name: d.name, source: d.source, hash: d.hash }); }
          case 'GET validate': return send(res2, 200, cutOps.validateCut(ws, cname));
          case 'GET schema': { try { return send(res2, 200, cutOps.schema(u2.searchParams.get('tag') || undefined)); } catch (e) { return fail(res2, e, e.cutCode === 'SCHEMA_TOPIC' ? 404 : 400); } }
          case 'GET doctor': return send(res2, 200, await cutOps.ffmpegInfo(true));
          case 'POST new': { const r = run(() => cutOps.newCut(ws, cname, { title: b.title, preset: b.preset, size: b.size, source: b.source })); if (!r) return; notify(r.name); return send(res2, 200, r); }
          case 'PUT write': { const r = run(() => cutOps.writeCut(ws, cname, b.source || '', { force: !!b.force })); if (!r) return; notify(r.name); return send(res2, 200, r); }
          case 'POST delete': { const r = run(() => cutOps.deleteCut(ws, cname)); if (!r) return; broadcast({ type: 'cut', name: cname, deleted: true, kind: 'cut', by: 'api' }); return send(res2, 200, r); }
          default: return send(res2, 404, { error: `알 수 없는 영상 API: ${req2.method} /api/cut/${route}` });
        }
      }

      if (p === '/api/cut' || p.startsWith('/api/cut/')) return await handleCutApi(p.slice('/api/cut'.length).replace(/^\//, ''), req, u, res);

      // ── API ──
      if (p.startsWith('/api/')) {
        const name = u.searchParams.get('name') || u.searchParams.get('deck');
        const route = p.slice(5);
        let b = {};
        if (writeMethod) b = await readBody(req);
        const deck = b.deck || b.name || name;
        const done = (r, notify) => { if (notify) { const d = ops.readDeck(ws, notify); known.set('tp:' + notify, d.hash); broadcast({ type: 'deck', name: notify, hash: d.hash, by: 'api' }); } send(res, 200, r); };

        switch (req.method + ' ' + route) {
          case 'GET info': return send(res, 200, ops.info(ws, { port }));
          // ── 공식 CLI 자동 연결 · 앱 안 AI 대화 ──
          case 'GET cli/status': return send(res, 200, cliConnect.status(ws.root));
          case 'POST cli/connect': {
            const want = b.cli && b.cli !== 'all' ? [].concat(b.cli) : null;
            const reg = b.registerPath === false ? null : cliConnect.registerPath(cliConnect.APP_DIR, { dryRun: !!b.dryRun });
            const targets = want || cliConnect.detectCli().map(d => d.id);
            const results = targets.map(id => { try { return cliConnect.connectCli(id, ws.root); } catch (e) { return { id, ok: false, error: e.message }; } });
            const st = cliConnect.status(ws.root);
            const rec = Object.assign({}, cliConnect.readState(ws.root) || {}, { at: new Date().toISOString(), lastConnect: { path: reg, results } });
            cliConnect.writeState(ws.root, rec);
            return send(res, 200, { ok: results.every(r => r.ok) || results.some(r => r.ok), path: reg, results, status: st });
          }
          // ── AI 연결: 상태 · 진단 · 설정 · 대화(CLI 또는 로컬/API) ──
          case 'GET ai/providers': {
            const ai = require('./ai.js');
            const cli = (() => { try { return cliConnect.status(ws.root); } catch (e) { return null; } })();
            return send(res, 200, Object.assign(ai.status(ws.root), { cli }));
          }
          case 'GET ai/diagnose': {
            const ai = require('./ai.js');
            const cli = (() => { try { return cliConnect.status(ws.root); } catch (e) { return null; } })();
            return ai.diagnose(ws.root)
              .then(r => send(res, 200, Object.assign(r, { cli })))
              .catch(e => fail(res, e));
          }
          case 'POST ai/test': {
            const ai = require('./ai.js');
            const id = b.id || b.provider;
            return ai.probe(id, ws.root, { key: b.key, base: b.base, model: b.model })
              .then(r => send(res, 200, Object.assign({ id }, r)))
              .catch(e => fail(res, e));
          }
          case 'POST ai/settings': {
            const ai = require('./ai.js');
            const id = b.id || b.provider;
            if (!ai.byId(id)) return send(res, 400, { error: '알 수 없는 AI 제공자입니다: ' + id });
            const saved = ai.save(ws.root, id, { key: b.key, base: b.base, model: b.model, default: b.default });
            return send(res, 200, Object.assign({ ok: true, id, saved: { model: saved.model || '', base: saved.base || '', hasKey: !!saved.key, keyMask: ai.mask(saved.key) } }, ai.status(ws.root)));
          }
          case 'POST ai/chat': {
            const ai = require('./ai.js');
            const want = b.provider || (b.cli && b.cli !== 'cli' && b.cli !== 'auto' ? b.cli : '');
            const useCli = b.cli === 'cli' || b.provider === 'cli' || (!want && !b.provider);
            const ctx = { workspace: ws.root, kind: b.kind, name: b.name, hint: b.hint };
            const finish = r => { setTimeout(() => scan(false), 120); send(res, 200, r); };
            if (useCli || b.provider === 'cli') {
              return cliConnect.chat({ workspace: ws.root, cli: b.cli, message: b.message, kind: b.kind, name: b.name, hint: b.hint, timeout: b.timeout })
                .then(r => {
                  if (r && r.ok) return finish(r);
                  if (b.noFallback) return finish(r);
                  // 공식 CLI 가 없거나 실패하면 준비된 다른 AI 로 한 번 더 시도합니다.
                  return aiFallback(ai, ws.root, ctx, b, r).then(finish);
                })
                .catch(e => fail(res, e));
            }
            if (!ai.byId(want)) return send(res, 400, { error: '알 수 없는 AI 제공자입니다: ' + want });
            const prompt = cliConnect.buildPrompt(b.message, ctx);
            return ai.complete(want, ws.root, { messages: [{ role: 'user', content: prompt }] })
              .then(r => finish(Object.assign({ label: (ai.byId(want) || {}).label || want }, r)))
              .catch(e => fail(res, e));
          }
          case 'GET decks': return send(res, 200, { decks: ops.listDecks(ws) });
          case 'GET deck': { const d = ops.readDeck(ws, name); return send(res, 200, { name: d.name, source: d.source, hash: d.hash }); }
          case 'PUT deck': { const r = ops.writeDeck(ws, deck, b.source || '', { force: !!b.force }); return done(r, r.name); }
          case 'POST deck/new': { const r = ops.newDeck(ws, deck, { title: b.title, theme: b.theme, source: b.source }); return done(r, r.name); }
          case 'GET outline': return send(res, 200, ops.outline(ws, name));
          case 'GET slide': return send(res, 200, ops.getSlide(ws, name, parseInt(u.searchParams.get('n'))));
          case 'GET validate': return send(res, 200, ops.validate(ws, name));
          case 'GET schema': { const S = require('../engine/schema.js'); const t = u.searchParams.get('tag'); const r = S.describe(t || undefined); return r ? send(res, 200, r) : send(res, 404, { error: `알 수 없는 태그 ${t}` }); }
          case 'GET history': return send(res, 200, { history: ops.history(ws, name) });
          case 'POST slide/add': { const r = ops.addSlide(ws, deck, b); return done(r, r.name); }
          case 'POST slide/update': { const r = ops.updateSlide(ws, deck, parseInt(b.n), b); return done(r, r.name); }
          case 'POST slide/remove': { const r = ops.removeSlide(ws, deck, parseInt(b.n)); return done(r, r.name); }
          case 'POST slide/move': { const r = ops.moveSlide(ws, deck, parseInt(b.from), parseInt(b.to)); return done(r, r.name); }
          case 'POST slide/dup': { const r = ops.duplicateSlide(ws, deck, parseInt(b.n)); return done(r, r.name); }
          case 'POST theme': { const r = ops.setTheme(ws, deck, b.theme); return done(r, r.name); }
          case 'POST undo': { const r = ops.undo(ws, deck, b.id); return done(r, r.name); }
          case 'POST goto': { broadcast({ type: 'goto', deck, index: (parseInt(b.slide || b.index) || 1) - 1, step: parseInt(b.step) || 0 }); return send(res, 200, { ok: true }); }
          case 'GET export': {
            const fmt = u.searchParams.get('format') || 'html';
            if (fmt !== 'html') return send(res, 400, { error: 'html 형식만 지원합니다 (PDF/PNG는 CLI 사용).' });
            const r = exportHtml(ws, name);
            return send(res, 200, r.html, 'text/html; charset=utf-8', { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}.html`, 'X-Tray-Missing': encodeURIComponent(r.missing.join(',')) });
          }
          default: return send(res, 404, { error: `알 수 없는 API: ${req.method} /api/${route}` });
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) { fail(res, e); }
  });

  function listen(p, host) {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(p, host || '127.0.0.1', () => { port = server.address().port; server.off('error', reject); resolve({ port, url: `http://127.0.0.1:${port}` }); });
    });
  }
  async function listenAuto(preferred) {
    try { return await listen(preferred); }
    catch (e) { if (e.code === 'EADDRINUSE') { server.removeAllListeners('error'); return await listen(0); } throw e; }
  }
  function close() {
    clearInterval(timer); clearInterval(ping);
    clients.forEach(r => { try { r.end(); } catch (e) {} });
    return new Promise(async r => {
      try { await cutSrv.shutdown(); } catch (e) { /* 이미 까라음 */ }
      server.close(() => r());
      server.closeAllConnections && server.closeAllConnections();
    });
  }

  return { ws, server, listen, listenAuto, close, broadcast, cut: cutSrv, get port() { return port; } };
}

module.exports = { createServer };

/**
 * 공식 CLI 가 없거나 실패했을 때, 준비된 로컬·API AI 로 이어서 시도합니다.
 *  - 작업 폴더의 같은 안내문을 쓰고, 어떤 AI 가 답했는지 화면에 알려 줍니다.
 */
async function aiFallback(ai, root, ctx, b, prev) {
  const prompt = cliConnect.buildPrompt(b.message, ctx);
  const messages = [{ role: 'user', content: prompt }];
  let order = [];
  try { const d = await ai.diagnose(root); order = d.ready.slice(); if (d.default && order.includes(d.default)) order = [d.default].concat(order.filter(x => x !== d.default)); } catch (e) { order = []; }
  if (!order.length) {
    return Object.assign({}, prev, {
      ok: false,
      error: prev.error || 'no-ai',
      message: 'AI 가 아직 연결되지 않았습니다. 위의 「AI 연결 가이드」에서 무료 로컬 AI(Ollama)나 API 키를 한 번만 설정하면 여기서 바로 대화할 수 있습니다.',
      prevError: prev.error || '',
      needsSetup: true,
    });
  }
  const tried = [];
  for (const id of order) {
    const r = await ai.complete(id, root, { messages });
    if (r.ok) {
      const def = ai.byId(id) || {};
      return Object.assign({}, r, { fallbackFrom: prev.error || prev.cli || '', note: prev.error === 'no-cli' ? '공식 CLI 대신 ' + (def.label || id) + ' 로 답했습니다.' : '' });
    }
    tried.push({ id, error: r.message || r.error });
  }
  return {
    ok: false,
    error: 'all-failed',
    message: '연결된 AI 가 모두 응답하지 않았습니다.',
    details: tried,
  };
}
