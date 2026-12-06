/*
 * TRAY Office · TRAY Cut 편집 서버 브리지
 *
 *  TRAY Cut(third_party/tray-cut)은 "확인 화면 + HTTP API"를 자기 서버로 띄웁니다.
 *  Office 는 그 서버를 필요할 때 자식 프로세스로 띄우고, /cut/ 아래로 리버스 프록시합니다.
 *
 *   - 왜 프록시인가: Cut 서버는 Host·Origin 을 자기 포트로만 허용하고,
 *     화면 HTML 의 CSP 가 frame-ancestors 'none' 이라 그대로는 Office 안에 넣을 수 없습니다.
 *     프록시가 Host·Origin 을 Cut 규칙에 맞게 바꾸고, HTML/JS 의 절대경로를 /cut/ 아래로 옮기고,
 *     CSP 의 frame-ancestors 만 'self' 로 완화합니다. Cut 쪽 코드는 한 줄도 고치지 않습니다.
 *   - 수명: 첫 /cut/ 요청에 기동 → 오래 안 쓰면 종료 → Office 서버가 닫히면 함께 종료.
 *   - 실패하면 무엇이 없는지(ffmpeg? 폴더? 포트? 로그) 적은 오류 화면을 보여 줍니다.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PREFIX = '/cut';
const CUT_DIR = path.resolve(__dirname, '..', 'third_party', 'tray-cut');
const CUT_BIN = path.join(CUT_DIR, 'bin', 'tray-cut.js');
const MAX_REWRITE_BODY = 8 * 1024 * 1024;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function create(opts) {
  opts = opts || {};
  const root = path.resolve(opts.root);
  const bin = opts.bin || CUT_BIN;
  const idleMs = opts.idleMs != null ? opts.idleMs : 10 * 60 * 1000;
  const startTimeoutMs = opts.startTimeoutMs || 20000;
  const stateDir = path.join(root, '.tray-cut');
  const logFile = path.join(stateDir, 'office-serve.log');

  let child = null;          // 우리가 띄운 프로세스
  let info = null;           // { port, token, pid, url, owned }
  let starting = null;
  let lastUse = 0;
  let active = 0;            // 지금 열려 있는 프록시 연결(SSE 포함)
  let lastError = null;
  const logRing = [];
  let idleTimer = null;

  function pushLog(s) {
    String(s).split(/\r?\n/).filter(Boolean).forEach(line => {
      logRing.push(line.slice(0, 500));
      if (logRing.length > 60) logRing.shift();
    });
  }
  function appendLog(s) {
    pushLog(s);
    try { fs.mkdirSync(stateDir, { recursive: true }); fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${s}`); } catch (_) { /* */ }
  }

  function readServerInfo() {
    try { return JSON.parse(fs.readFileSync(path.join(stateDir, 'server.json'), 'utf8')); } catch (_) { return null; }
  }

  /** Cut 서버 /api/health (토큰 불필요, Host 는 자기 포트) */
  function healthy(si, timeoutMs) {
    return new Promise(resolve => {
      if (!si || !si.port) return resolve(false);
      const req = http.request({ host: '127.0.0.1', port: si.port, path: '/api/health', method: 'GET', timeout: timeoutMs || 1200, headers: { Host: `127.0.0.1:${si.port}` } }, res => {
        let buf = ''; res.setEncoding('utf8');
        res.on('data', d => { buf += d; });
        res.on('end', () => {
          try { const j = JSON.parse(buf); resolve(res.statusCode === 200 && j && j.app === 'tray-cut'); } catch (_) { resolve(false); }
        });
      });
      req.on('timeout', () => { req.destroy(new Error('timeout')); });
      req.on('error', () => resolve(false));
      req.end();
    });
  }

  function alive(pid) {
    if (!pid) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  }

  async function ensure() {
    if (info && await healthy(info, 800)) return info;
    if (info && !alive(info.pid)) info = null;
    if (starting) return starting;
    starting = (async () => {
      // 1) 이미 떠 있는 Cut 서버(사용자가 `tray-cut serve`, 또는 지난 실행에서 남은 것)를 재사용
      const existing = readServerInfo();
      if (existing && existing.port && await healthy(existing)) {
        info = { port: existing.port, token: existing.token, pid: existing.pid, url: existing.url, owned: false, adopted: true };
        return info;
      }
      // 2) 우리가 띄운다 — 포트가 겹치지 않도록 Cut 이 빈 포트를 고르게 한다(--port 0)
      const attempt = async (waitMs) => {
        try { fs.unlinkSync(path.join(stateDir, 'server.json')); } catch (_) { /* 없으면 그만 */ }
        fs.mkdirSync(stateDir, { recursive: true });
        const env = Object.assign({}, process.env, { NO_COLOR: '1', FORCE_COLOR: '0' });
        // Electron 안에서는 execPath 가 Electron 이므로 Node 처럼 실행시킨다.
        if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
        const c = spawn(process.execPath, [bin, 'serve', '--dir', root, '--quiet', '--port', '0'], {
          cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false,
        });
        child = c;
        c.stdout.on('data', d => appendLog('[out] ' + d));
        c.stderr.on('data', d => appendLog('[err] ' + d));
        c.on('error', e => appendLog('[spawn error] ' + e.message));
        c.on('exit', (code, sig) => {
          appendLog(`[exit] code=${code} signal=${sig}`);
          if (info && info.pid === c.pid) info = null;
          if (child === c) child = null;
        });
        const t0 = Date.now();
        while (Date.now() - t0 < waitMs) {
          await sleep(150);
          const si = readServerInfo();
          if (!si || !si.port) continue;
          if (!(await healthy(si))) continue;
          if (si.pid === c.pid) { info = { ...si, owned: true }; return info; }
          // 다른 프로세스가 먼저 떴다(이미 실행 중) → 그 서버를 쓴다.
          info = { ...si, owned: false, adopted: true };
          return info;
        }
        const tail = logRing.join('\n');
        let msg = 'TRAY Cut 서버가 시간 안에 뜨지 않았습니다.';
        if (/Cannot find module|ENOENT/i.test(tail)) msg = `TRAY Cut 프로그램을 실행하지 못했습니다 — 파일이 없습니다: ${bin}`;
        else if (/EADDRINUSE/i.test(tail)) msg = 'TRAY Cut 서버가 포트를 잡지 못했습니다(포트 충돌). 잠시 뒤 다시 열어 보세요.';
        else if (/EACCES|EPERM/i.test(tail)) msg = 'TRAY Cut 프로그램을 실행할 권한이 없습니다.';
        else if (/^\[exit\] code=-?\d+/m.test(tail)) msg = 'TRAY Cut 서버가 시작하자마자 종료했습니다(아래 로그 확인).';
        throw new BridgeError(msg, { hint: `로그: ${logFile}` });
      };
      try { return await attempt(startTimeoutMs); }
      catch (e) {
        lastError = e;
        // 한 번 더: 포트/상태 파일 문제일 수 있으니 재시도(짧게)
        await sleep(300);
        try { return await attempt(Math.min(8000, startTimeoutMs)); }
        catch (e2) { lastError = e2; throw e2; }
      }
    })().finally(() => { starting = null; });
    return starting;
  }

  function killOwned(why) {
    const c = child;
    const si = info;
    info = null; child = null;
    const pids = new Set();
    if (c && c.pid) pids.add(c.pid);
    if (si && si.owned && si.pid) pids.add(si.pid);
    for (const pid of pids) {
      try { process.kill(pid, 'SIGTERM'); } catch (_) { /* gone */ }
      setTimeout(() => { try { if (alive(pid)) process.kill(pid, 'SIGKILL'); } catch (_) { /* */ } }, 2500).unref();
    }
    if (pids.size) appendLog(`[stop] ${why} — pid ${[...pids].join(',')}`);
    return pids.size > 0;
  }

  async function shutdown() {
    if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
    if (info && info.owned) {
      const pid = info.pid;
      killOwned('office-close');
      for (let i = 0; i < 30 && alive(pid); i++) await sleep(100);
    }
  }

  if (idleMs > 0) {
    // idleMs 가 짧으면(테스트) 더 자주 확인합니다.
    const tick = Math.max(150, Math.min(30000, Math.round(idleMs / 2)));
    idleTimer = setInterval(() => {
      if (!info || !info.owned || active > 0) return;
      if (Date.now() - lastUse < idleMs) return;
      killOwned('idle');
    }, tick);
    if (idleTimer.unref) idleTimer.unref();
  }

  // ───────────────────────── 프록시 ─────────────────────────

  const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
  const REQ_HEADERS = ['accept', 'accept-language', 'content-type', 'content-length', 'x-tray-token', 'last-event-id', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'cache-control'];

  function rewriteBody(body, type, cutPort) {
    if (/text\/html/i.test(type)) {
      return body
        // 절대경로 → /cut/ 아래로
        .replace(/(["'])\/(ui|api|media)\//g, `$1${PREFIX}/$2/`)
        // CSP: Cut 은 frame-ancestors 'none' 이라 iframe 에 못 들어간다 → 같은 출처(Office)만 허용
        .replace(/frame-ancestors[^;"]*/gi, "frame-ancestors 'self'");
    }
    if (/javascript/i.test(type)) {
      return body.replace(/(["'`])\/(api|media|ui)\//g, `$1${PREFIX}/$2/`);
    }
    return body;
  }

  function rewriteCsp(v) {
    return String(v).replace(/frame-ancestors[^;]*/gi, "frame-ancestors 'self'");
  }

  function sendErrorPage(res, err, extra) {
    const rows = [];
    const add = (ok, label, detail) => rows.push(`<li class="${ok === true ? 'ok' : ok === false ? 'bad' : ''}">${ok === true ? '✓' : ok === false ? '✗' : '·'} <b>${label}</b> ${detail ? `<span>${String(detail).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</span>` : ''}</li>`);
    add(fs.existsSync(root) ? true : false, '작업 폴더', root);
    add(fs.existsSync(bin) ? true : false, 'TRAY Cut 프로그램', bin);
    add(null, 'Node', process.execPath + ' (' + process.version + ')');
    if (extra && extra.ffmpeg) add(extra.ffmpeg.ffmpeg, 'ffmpeg (렌더·미리보기에 필요)', extra.ffmpeg.ffmpeg ? (extra.ffmpeg.version + ' · ' + extra.ffmpeg.path) : '찾지 못했습니다 — PATH 또는 TRAY_CUT_FFMPEG 환경변수로 지정하세요.');
    const tail = logRing.slice(-14).join('\n') || '(기록 없음)';
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>TRAY Cut — 열지 못했습니다</title>
<style>
 body{font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Malgun Gothic",sans-serif;background:#0f1115;color:#e7e9ee;margin:0;padding:40px}
 main{max-width:760px;margin:0 auto}
 h1{font-size:22px;margin:0 0 6px} p.sub{color:#98a0b3;margin:0 0 22px}
 .why{background:#231a1c;border:1px solid #55323a;color:#ffc9d2;padding:12px 14px;border-radius:10px;margin-bottom:18px}
 ul{list-style:none;padding:0;margin:0 0 18px}
 li{padding:6px 0;border-bottom:1px solid #1d2230;display:flex;gap:10px;align-items:baseline}
 li.ok b{color:#7ee2a8} li.bad b{color:#ff8fa3}
 li b{min-width:190px;font-weight:600} li span{color:#a7b0c4;word-break:break-all}
 pre{background:#151922;border:1px solid #232a38;border-radius:10px;padding:12px;overflow:auto;max-height:260px;font-size:12.5px;color:#9fb0c9}
 code{background:#1b2130;padding:1px 6px;border-radius:5px}
 .tip{color:#8f98ab;font-size:13.5px;margin-top:16px}
</style></head><body><main>
<h1>TRAY Cut 편집 화면을 열지 못했습니다</h1>
<p class="sub">TRAY Office 안에서 영상 편집기를 띄우는 중 문제가 생겼습니다. 아래 항목을 확인하세요.</p>
<div class="why">${String((err && err.message) || err).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</div>
<ul>${rows.join('')}</ul>
<pre>${tail.replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</pre>
<p class="tip">고친 뒤 이 화면을 새로고침하세요 · 로그: <code>${logFile}</code></p>
</main></body></html>`;
    const buf = Buffer.from(html, 'utf8');
    res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(buf);
  }

  function proxyOnce(req, res, target, si) {
    return new Promise(resolve => {
      const headers = {};
      for (const h of REQ_HEADERS) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
      headers.host = `127.0.0.1:${si.port}`;
      if (req.headers.origin) headers.origin = `http://127.0.0.1:${si.port}`;

      const preq = http.request({ host: '127.0.0.1', port: si.port, method: req.method, path: target, headers }, pres => {
        const type = String(pres.headers['content-type'] || '');
        const out = {};
        for (const [k, v] of Object.entries(pres.headers)) {
          if (HOP.has(k)) continue;
          out[k] = k === 'content-security-policy' ? rewriteCsp(v) : v;
        }
        const text = /^(text\/html|text\/javascript|application\/javascript)/i.test(type);
        if (text) {
          let size = 0; const chunks = [];
          pres.on('data', d => { size += d.length; if (size <= MAX_REWRITE_BODY) chunks.push(d); });
          pres.on('end', () => {
            if (size > MAX_REWRITE_BODY) { // 너무 크면 그대로
              res.writeHead(pres.statusCode, out); res.end(Buffer.concat(chunks)); return resolve(true);
            }
            const body = Buffer.from(rewriteBody(Buffer.concat(chunks).toString('utf8'), type, si.port), 'utf8');
            delete out['content-length']; delete out['transfer-encoding'];
            out['content-length'] = body.length;
            res.writeHead(pres.statusCode, out); res.end(body); resolve(true);
          });
          pres.on('error', () => { try { res.destroy(); } catch (_) { /* */ } resolve(true); });
          return;
        }
        // 스트리밍(SSE·동영상 Range·이미지)
        if (pres.statusMessage) res.writeHead(pres.statusCode, pres.statusMessage, out);
        else res.writeHead(pres.statusCode, out);
        if (res.flushHeaders) res.flushHeaders();
        pres.pipe(res);
        pres.on('error', () => { try { res.destroy(); } catch (_) { /* */ } resolve(true); });
        res.on('close', () => { try { pres.destroy(); } catch (_) { /* */ } });
        resolve(true);
      });
      preq.on('error', e => resolve({ error: e }));
      preq.setTimeout(0);
      if (req.method === 'GET' || req.method === 'HEAD') preq.end();
      else req.pipe(preq);
      res.on('close', () => { if (!res.writableEnded) { try { preq.destroy(); } catch (_) { /* */ } } });
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === PREFIX) { // /cut → /cut/
      res.writeHead(302, { Location: PREFIX + '/' + (url.search || '') });
      return res.end();
    }
    const rest = url.pathname.slice(PREFIX.length); // '/...' 또는 '/'
    const target = (rest || '/') + (url.search || '');

    active++; lastUse = Date.now();
    let done = false;
    const finish = () => { if (!done) { done = true; active--; } };
    res.on('close', finish); res.on('finish', finish);

    let si;
    try { si = await ensure(); }
    catch (e) {
      lastError = e;
      let ff = null; try { ff = await require('./cut-ops.js').ffmpegInfo(); } catch (_) { /* */ }
      lastUse = Date.now();
      sendErrorPage(res, e, { ffmpeg: ff });
      return;
    }
    lastUse = Date.now();
    const r = await proxyOnce(req, res, target, si);
    if (r && r.error) {
      const refused = /ECONNREFUSED|ECONNRESET|EPIPE/.test(String(r.error.code || r.error.message));
      if (refused) {
        info = null;
        if (req.method === 'GET' || req.method === 'HEAD') {
          try {
            const si2 = await ensure();
            const r2 = await proxyOnce(req, res, target, si2);
            if (!r2 || !r2.error) return;
          } catch (e) { lastError = e; }
        }
        if (!res.headersSent) {
          let ff = null; try { ff = await require('./cut-ops.js').ffmpegInfo(); } catch (_) { /* */ }
          sendErrorPage(res, lastError || r.error, { ffmpeg: ff });
        } else { try { res.destroy(); } catch (_) { /* */ } }
      } else if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('TRAY Cut 서버 연결 오류: ' + (r.error.message || r.error));
      }
    }
  }

  async function status() {
    let ff = null; try { ff = await require('./cut-ops.js').ffmpegInfo(); } catch (_) { /* */ }
    let running = false;
    if (info) running = true;
    else { const si = readServerInfo(); if (si && si.port) running = await healthy(si, 400); }
    let version = null;
    try { version = require(path.join(CUT_DIR, 'package.json')).version; } catch (_) { /* */ }
    return {
      running, port: info ? info.port : null, owned: info ? !!info.owned : false,
      url: PREFIX + '/', version, ffmpeg: ff, log: logFile, logTail: logRing.slice(-20),
      error: lastError ? String(lastError.message || lastError) : null,
    };
  }

  function urlFor(name) { return PREFIX + '/' + (name ? '?p=' + encodeURIComponent(name) : ''); }

  return { root, ensure, handle, shutdown, status, urlFor, killOwned, get info() { return info; }, get port() { return info && info.port; } };
}

class BridgeError extends Error {
  constructor(message, extra) { super(message); this.extra = extra || {}; this.hint = (extra || {}).hint; }
}

module.exports = { create, PREFIX, CUT_DIR, CUT_BIN, BridgeError };
