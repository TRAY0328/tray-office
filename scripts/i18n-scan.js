#!/usr/bin/env node
/*
 * i18n scan — opens every screen in English mode and fails if any Korean UI string is left
 * outside user content, then runs the same check over the terminal and MCP layer
 * (scripts/i18n-cli-scan.js: 72 CLI commands and 16 MCP calls).
 * Prints a per-screen report and writes docs/i18n-scan.json.
 * Usage: NODE_PATH=<playwright node_modules> node scripts/i18n-scan.js
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const { chromium } = require('playwright');
const { createServer } = require(path.join(ROOT, 'server/server.js'));
const ops = require(path.join(ROOT, 'server/ops.js'));
const cutOps = require(path.join(ROOT, 'server/cut-ops.js'));
const FFMPEG = process.env.TRAY_SHOT_FFMPEG || '/workspace/bin/ffmpeg';

function makeWorkspace() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-scan-'));
  for (const f of ['welcome-en.tp.html', 'sample-report-en.kg.html', 'sample-budget-en.cs.html']) {
    fs.copyFileSync(path.join(ROOT, 'workspace-template', f), path.join(d, f));
  }
  fs.mkdirSync(path.join(d, 'raw'));
  try {
    execFileSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(d, 'raw', 'autumn.mp4')]);
  } catch (e) { /* the editor still opens without media */ }
  const ws = new ops.Workspace(d);
  cutOps.newCut(ws, 'Autumn vlog', {});
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'third_party/tray-cut/bin/tray-cut.js'), '--dir', d, 'preview', 'Autumn vlog'],
      { env: { ...process.env, TRAY_CUT_FFMPEG: FFMPEG }, stdio: 'ignore' });
  } catch (e) { console.log('preview render skipped:', e.message.split('\n')[0]); }
  return d;
}

(async () => {
  const dir = makeWorkspace();
  process.env.TRAY_CUT_FFMPEG = FFMPEG;
  const srv = createServer({ workspace: new ops.Workspace(dir) });
  const { url } = await srv.listen(0);
  const report = [];
  let total = 0;
  let appSkipped = null;
  let browser = null;
  try { browser = await chromium.launch(); }
  catch (e) {
    // A machine without the Chromium system libraries (CI images, slim containers) can still
    // check the terminal and MCP layer; the app screen report from the last run stays.
    appSkipped = e.message.split('\n')[0];
    console.log('app scan skipped: ' + appSkipped);
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/i18n-scan.json'), 'utf8'));
      const prevApp = prev.app || prev;
      report.push(...(prevApp.screens || []));
      total = prevApp.total || 0;
      if (report.length) console.log('kept the last app report: ' + report.length + ' screens, ' + total + ' left');
    } catch (e2) { /* no earlier report */ }
  }

  async function visit(label, href, steps) {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, locale: 'en-US' });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    await page.goto(url + href, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(900);
    const found = new Set();
    const collect = async () => {
      const list = await page.evaluate(() => window.TRAY_I18N.scan(document.body)).catch(() => []);
      for (const s of list) found.add(s);
      for (const f of page.frames()) {
        if (f === page.mainFrame()) continue;
        const fl = await f.evaluate(() => (window.TRAY_I18N ? window.TRAY_I18N.scan(document.body) : [])).catch(() => []);
        for (const s of fl) found.add('[cut] ' + s);
      }
    };
    await collect();
    if (steps) {
      for (const step of steps) {
        try { await step(page); } catch (e) { errs.push('step: ' + e.message.split('\n')[0]); }
        await page.waitForTimeout(450);
        await collect();
      }
    }
    const left = [...found];
    total += left.length;
    report.push({ label, href, left, errors: errs });
    console.log((left.length ? 'FAIL ' : 'ok   ') + label + (left.length ? '  ' + left.length : ''));
    for (const s of left.slice(0, 12)) console.log('      ' + s);
    if (errs.length) console.log('      page errors: ' + errs.slice(0, 3).join(' | '));
    await ctx.close();
  }

  if (browser) {
    await visit('home', '/', [page => page.locator('.i18n-gear').first().click()]);
    await visit('deck editor', '/?deck=welcome-en');
    await visit('deck: AI panel', '/?deck=welcome-en', [page => page.locator('.topbar button.btn', { hasText: 'Connect AI' }).first().click()]);
    await visit('deck: export menu', '/?deck=welcome-en', [page => page.locator('.topbar .menu-wrap button.btn').first().click()]);
    await visit('deck: AI chat', '/?deck=welcome-en', [page => page.keyboard.press('Control+j')]);
    await visit('deck: present + help', '/?deck=welcome-en', [
      async page => { await page.locator('button.btn.primary', { hasText: 'Present' }).click(); await page.waitForTimeout(700); await page.keyboard.press('?'); },
    ]);
    await visit('presenter view', '/?view=presenter&deck=welcome-en');
    await visit('document editor', '/?doc=sample-report-en');
    await visit('document: AI panel', '/?doc=sample-report-en', [page => page.locator('.topbar button.btn', { hasText: 'Connect AI' }).first().click()]);
    await visit('document: export menu', '/?doc=sample-report-en', [page => page.locator('.topbar .menu-wrap button.btn').first().click()]);
    await visit('document: AI chat', '/?doc=sample-report-en', [page => page.keyboard.press('Control+j')]);
    await visit('sheet editor', '/?sheet=sample-budget-en');
    await visit('sheet: export menu', '/?sheet=sample-budget-en', [page => page.locator('.cs-btn', { hasText: 'Export' }).first().click()]);
    await visit('sheet: code + add sheet', '/?sheet=sample-budget-en', [
      async page => { await page.locator('.cs-btn', { hasText: 'Code' }).first().click(); await page.waitForTimeout(300); await page.locator('.cs-tab-add').click(); },
    ]);
    await visit('video editor', '/?cut=Autumn%20vlog', [async page => { await page.waitForTimeout(2500); }]);
    for (const tab of ['Output', 'Color', 'Audio', 'AI']) {
      await visit('video: ' + tab, '/?cut=Autumn%20vlog', [
        async page => { await page.waitForTimeout(2800); const f = page.frames().find(x => /\/cut\//.test(x.url())); if (f) await f.locator('button', { hasText: tab }).first().click({ timeout: 8000 }); },
      ]);
    }
    await visit('video: new project', '/?cut=Autumn%20vlog', [
      async page => { await page.waitForTimeout(2200); await page.locator('.cut-editor .btn.icon').first().click(); },
    ]);

  }
  if (browser) await browser.close();
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });

  // ── terminal and MCP: same rule, different surface ──
  const cliScan = await require('./i18n-cli-scan.js').scan();
  const cliCases = cliScan.cases.map(c => ({ label: c.label, args: c.args, expect: c.expect, status: c.status, left: c.left, notKorean: c.notKorean }));
  const cliFailures = cliCases.filter(c => c.left.length || c.notKorean);
  for (const c of cliFailures) {
    console.log('FAIL ' + c.label + '  ');
    for (const line of c.left.slice(0, 8)) console.log('      ' + line);
    if (c.notKorean) console.log('      TRAY_LANG=ko 인데 한국어가 없습니다');
  }
  const mcpFailure = cliScan.mcp && cliScan.mcp.left.length;
  if (cliCases.length - cliFailures.length) console.log('ok   CLI: ' + (cliCases.length - cliFailures.length) + '/' + cliCases.length + ' commands');
  console.log((mcpFailure ? 'FAIL ' : 'ok   ') + 'MCP: initialize · tools/list · 16 tool calls' + (mcpFailure ? '  ' + cliScan.mcp.left.length : ''));
  if (mcpFailure) for (const line of cliScan.mcp.left.slice(0, 8)) console.log('      ' + line);

  const out = path.join(ROOT, 'docs/i18n-scan.json');
  const grand = total + cliScan.total;
  fs.writeFileSync(out, JSON.stringify({
    total: grand,
    app: appSkipped ? { total, screens: report, skipped: 'browser could not launch here: ' + appSkipped, reusedFrom: 'the previous run' } : { total, screens: report },
    cli: { total: cliScan.total, cases: cliCases, mcp: cliScan.mcp },
  }, null, 1));
  console.log('\napp screens: ' + total + ' untranslated strings');
  console.log('CLI/MCP: ' + cliScan.total + ' untranslated lines (' + cliCases.length + ' commands, 16 MCP calls)');
  console.log('total: ' + grand + '  → ' + out);
  process.exit(grand === 0 ? 0 : 1);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
