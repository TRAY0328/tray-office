/*
 * TRAY Office · Electron 진입점 (Windows .exe 용)
 *  - 내장 서버를 127.0.0.1 의 빈 포트에서 띄우고 창에 보여줍니다.
 *  - 작업 폴더: 문서\TRAY Office  (처음 실행하면 데모 덱을 복사해 둡니다)
 *  - 발표자 뷰 등 새 창은 앱 안에서만 열리고, 바깥 주소는 기본 브라우저로 보냅니다.
 */
'use strict';
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { createServer } = require('../server/server.js');
const ops = require('../server/ops.js');

let server, win, baseUrl;

function seedWorkspace() {
  const dir = process.env.TRAY_WORKSPACE || path.join(app.getPath('documents'), 'TRAY Office');
  fs.mkdirSync(dir, { recursive: true });
  const tpl = path.join(__dirname, '..', 'workspace-template');
  if (fs.existsSync(tpl) && !fs.readdirSync(dir).some(f => f.endsWith('.tp.html') || f.endsWith('.kg.html') || f.endsWith('.cs.html') || f.endsWith('.cut.html'))) {
    for (const f of fs.readdirSync(tpl)) fs.cpSync(path.join(tpl, f), path.join(dir, f), { recursive: true });
  }
  return dir;
}

async function start() {
  const ws = new ops.Workspace(seedWorkspace());
  server = createServer({ workspace: ws });
  const r = await server.listenAuto(8765);
  baseUrl = r.url;
  win = new BrowserWindow({
    width: 1480, height: 900, minWidth: 980, minHeight: 640, backgroundColor: '#ffffff', title: 'TRAY Office',
    autoHideMenuBar: true, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(baseUrl)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: '#ffffff' } };
    shell.openExternal(url); return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(baseUrl)) { e.preventDefault(); shell.openExternal(url); } });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '파일', submenu: [
      { label: '시작 화면 (발표/문서/시트/영상 선택)', click: () => win.loadURL(baseUrl) },
      { label: '새 발표(코드포인트) 화면', click: () => win.loadURL(baseUrl + '/?deck=') },
      { label: '새 문서(코글) 화면', click: () => win.loadURL(baseUrl + '/?doc=') },
      { label: '새 시트(코셀) 화면', click: () => win.loadURL(baseUrl + '/?sheet=') },
      { label: '새 영상(TRAY Cut) 화면', click: () => win.loadURL(baseUrl + '/?cut=') },
      { label: '영상 편집 화면을 기본 브라우저로 열기', click: () => shell.openExternal(baseUrl + '/?cut=') },
      { label: '작업 폴더 열기', click: () => shell.openPath(ws.root) },
      { type: 'separator' }, { role: 'quit', label: '끝내기' }] },
    { label: '보기', submenu: [{ role: 'reload', label: '새로고침' }, { role: 'togglefullscreen', label: '전체 화면' }, { role: 'toggleDevTools', label: '개발자 도구' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }] }
  ]));
  await win.loadURL(baseUrl);

  // ── 공식 CLI 자동 연결 ──
  //  PATH 등록 → claude/codex/gemini 탐색 → MCP 서버·작업 폴더 자동 등록.
  //  앱 창은 이미 떠 있으므로, 실패해도 사용자는 그대로 앱을 쓸 수 있습니다.
  setTimeout(() => {
    try {
      const cc = require('../server/cli-connect.js');
      const rec = cc.autoConnect({ workspace: ws.root });
      console.log('[TRAY CLI] 연결:', JSON.stringify(rec.connected || []), '감지:', (rec.detected || []).map(d => d.id).join(',') || '없음');
    } catch (e) { console.warn('[TRAY CLI] 자동 연결 실패:', e && e.message); }
  }, 1200);
}

const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(start).catch(e => { dialog.showErrorBox('TRAY Point를 시작하지 못했습니다', String(e && e.stack || e)); app.quit(); });
  app.on('window-all-closed', () => { if (server) server.close(); app.quit(); });
}
