/*
 * TRAY Point · 시스템 브라우저(Chrome / Edge / Chromium)를 헤드리스로 돌려
 *   스크린샷 · PDF · 레이아웃 검사를 하는 도우미. 추가 설치가 필요 없습니다.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { OpError } = require('./ops.js');

function candidates() {
  const list = [];
  if (process.env.TRAY_BROWSER) list.push(process.env.TRAY_BROWSER);
  const pf = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], process.env['LOCALAPPDATA']].filter(Boolean);
  pf.forEach(b => {
    list.push(path.join(b, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    list.push(path.join(b, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  });
  list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'chrome'].forEach(n => (process.env.PATH || '').split(path.delimiter).forEach(d => list.push(path.join(d, n))));
  // Playwright가 받아 둔 크로미움
  ['/opt/pw-browsers', path.join(os.homedir(), '.cache', 'ms-playwright')].forEach(base => {
    try {
      // headless shell 을 먼저 (가볍고 --print-to-pdf·--screenshot 이 모두 됩니다)
      fs.readdirSync(base).filter(x => /^chromium_headless_shell-\d+$/.test(x)).sort().reverse().forEach(x => {
        list.push(path.join(base, x, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
          path.join(base, x, 'chrome-linux', 'headless_shell'), path.join(base, x, 'chrome-win', 'headless_shell.exe'));
      });
      fs.readdirSync(base).filter(x => /^chromium-\d+$/.test(x)).sort().reverse().forEach(x => {
        list.push(path.join(base, x, 'chrome-linux', 'chrome'), path.join(base, x, 'chrome-win', 'chrome.exe'),
          path.join(base, x, 'chrome-linux64', 'chrome'), path.join(base, x, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
      });
      // playwright headless shell
      fs.readdirSync(base).filter(x => /^chromium_headless_shell-\d+$/.test(x)).sort().reverse().forEach(x => {
        list.push(path.join(base, x, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
          path.join(base, x, 'chrome-linux', 'headless_shell'), path.join(base, x, 'chrome-win', 'headless_shell.exe'));
      });
    } catch (e) {}
  });
  list.push('/opt/pw-browsers/chromium/chrome');
  return list;
}
let cached;
function findBrowser() {
  if (cached) return cached;
  for (const c of candidates()) { try { if (fs.existsSync(c) && fs.statSync(c).isFile()) return (cached = c); } catch (e) {} }
  return null;
}

function run(args, { timeout = 60000, binary = false } = {}) {
  const exe = findBrowser();
  if (!exe) throw new OpError('Chrome 또는 Edge를 찾지 못했습니다. 설치하거나 환경변수 TRAY_BROWSER에 실행 파일 경로를 지정하세요. (스크린샷·PDF·레이아웃 검사에 필요)');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-browser-'));
  const base = ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--disable-extensions', '--disable-dev-shm-usage', `--user-data-dir=${profile}`, '--run-all-compositor-stages-before-draw'];
  return new Promise((resolve, reject) => {
    execFile(exe, base.concat(args), { timeout, maxBuffer: 64 * 1024 * 1024, encoding: binary ? 'buffer' : 'utf8' }, (err, stdout, stderr) => {
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
      if (err && !stdout) return reject(new OpError('브라우저 실행 실패: ' + (err.killed ? '시간 초과' : err.message)));
      resolve({ stdout, stderr });
    });
  });
}

async function screenshot(url, out, { width = 1920, height = 1080 } = {}) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  if (fs.existsSync(out)) fs.unlinkSync(out);
  await run([`--window-size=${width},${height}`, '--force-device-scale-factor=1', '--virtual-time-budget=6000', `--screenshot=${path.resolve(out)}`, url]);
  if (!fs.existsSync(out)) throw new OpError('스크린샷 파일이 만들어지지 않았습니다.');
  return out;
}
async function dumpReport(url, id) {
  const { stdout } = await run(['--window-size=1920,1080', '--virtual-time-budget=15000', '--dump-dom', url]);
  const rid = id || 'tray-report';
  const m = new RegExp('<script type="application\\/json" id="' + rid + '">([\\s\\S]*?)<\\/script>').exec(stdout);
  if (!m) throw new OpError('레이아웃 검사 결과를 얻지 못했습니다. (페이지가 완전히 로드되지 않았을 수 있습니다)');
  return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
}
async function printPdf(url, out) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  if (fs.existsSync(out)) fs.unlinkSync(out);
  await run(['--virtual-time-budget=8000', '--no-pdf-header-footer', `--print-to-pdf=${path.resolve(out)}`, url], { timeout: 120000 });
  if (!fs.existsSync(out)) throw new OpError('PDF 파일이 만들어지지 않았습니다.');
  return out;
}

module.exports = { findBrowser, screenshot, dumpReport, printPdf };
