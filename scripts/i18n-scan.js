#!/usr/bin/env node
/*
 * i18n scan — opens every screen in English mode and fails if any Korean UI string
 * is left outside user content. Prints a per-screen report.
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
  const browser = await chromium.launch();
  const report = [];
  let total = 0;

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

  await browser.close();
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
  const out = path.join(ROOT, 'docs/i18n-scan.json');
  fs.writeFileSync(out, JSON.stringify({ total, screens: report }, null, 1));
  console.log('\ntotal untranslated UI strings: ' + total + '  → ' + out);
  process.exit(total === 0 ? 0 : 1);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
