#!/usr/bin/env node
/*
 * Screenshots for the README: English UI and Korean UI.
 * Usage: NODE_PATH=<playwright node_modules> node scripts/screenshots.js [outDir]
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'docs/screenshots'));
const { chromium } = require('playwright');
const { createServer } = require(path.join(ROOT, 'server/server.js'));
const ops = require(path.join(ROOT, 'server/ops.js'));
const cutOps = require(path.join(ROOT, 'server/cut-ops.js'));
const FFMPEG = process.env.TRAY_SHOT_FFMPEG || '/workspace/bin/ffmpeg';

function makeWorkspace(kind, withVideo) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-shots-'));
  fs.mkdirSync(path.join(d, 'images'), { recursive: true });
  const keep = kind === 'en'
    ? ['welcome-en.tp.html', 'sample-report-en.kg.html', 'sample-budget-en.cs.html']
    : ['demo.tp.html', 'sample-report.kg.html', 'sample-sheet.cs.html'];
  for (const f of keep) fs.copyFileSync(path.join(ROOT, 'workspace-template', f), path.join(d, f));
  if (withVideo) {
    fs.mkdirSync(path.join(d, 'raw'), { recursive: true });
    const ws = new ops.Workspace(d);
    try {
      execFileSync(FFMPEG, ['-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=30:duration=6',
        '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
        path.join(d, 'raw', 'autumn.mp4')]);
      cutOps.newCut(ws, 'Autumn vlog', {});
      cutOps.writeCut(ws, 'Autumn vlog', `<cut title="Autumn vlog" size="1920x1080" fps="30" preset="youtube-1080p" lang="ko">
  <media id="main" src="raw/autumn.mp4"/>
  <timeline>
    <track id="V1" type="video">
      <clip src="main" in="0" out="5.5" speed="1"/>
      <gap dur="0.4"/>
    </track>
    <track id="T1" type="overlay">
      <title at="0.3" dur="2.4" style="title" anim="up">Autumn walk</title>
    </track>
  </timeline>
  <output id="main" file="out/autumn.mp4" preset="youtube-1080p"/>
</cut>`, { force: true });
    } catch (e) { console.log('video setup skipped:', e.message.split('\n')[0]); }
  }
  return d;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  process.env.TRAY_CUT_FFMPEG = FFMPEG;
  const enDir = makeWorkspace('en', true);
  const koDir = makeWorkspace('ko', true);
  // Render a preview so the video screen shows a real frame instead of an empty program monitor.
  for (const dir of [enDir, koDir]) {
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'third_party/tray-cut/bin/tray-cut.js'), '--dir', dir, 'preview', 'Autumn vlog'],
        { env: { ...process.env, TRAY_CUT_FFMPEG: FFMPEG }, stdio: 'ignore' });
      console.log('preview rendered');
    } catch (e) { console.log('preview render skipped:', e.message.split('\n')[0]); }
  }
  const enSrv = createServer({ workspace: new ops.Workspace(enDir) });
  const koSrv = createServer({ workspace: new ops.Workspace(koDir) });
  const enUrl = (await enSrv.listen(0)).url;
  const koUrl = (await koSrv.listen(0)).url;
  const browser = await chromium.launch();

  async function shot(locale, name, href, opts) {
    const o = opts || {};
    const ctx = await browser.newContext({ viewport: o.viewport || { width: 1500, height: 900 }, locale, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    await page.goto((o.base || url) + href, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(o.wait || 1100);
    if (o.prepare) await o.prepare(page);
    if (o.style) await page.addStyleTag({ content: o.style });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(OUT, name + '.png') });
    if (errs.length) console.log('  errors on', name, errs.slice(0, 3));
    await ctx.close();
    console.log('shot', name);
  }

  // English
  await shot('en-US', 'en-home', '/', { base: enUrl });
  await shot('en-US', 'en-slides', '/?deck=welcome-en', { base: enUrl });
  await shot('en-US', 'en-document', '/?doc=sample-report-en', { base: enUrl, wait: 1600, prepare: async page => { await page.evaluate(() => { const p = document.querySelector('.kg-preview .kg-pages'); if (p) p.scrollTop = 0; }); } });
  await shot('en-US', 'en-sheet', '/?sheet=sample-budget-en', { base: enUrl, wait: 1400 });
  // presenter view (popup window)
  {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, locale: 'en-US', deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.goto(enUrl + '/?deck=welcome-en');
    await page.waitForTimeout(900);
    const [pop] = await Promise.all([
      ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null),
      page.locator('button.presenter-btn').first().click().catch(() => {}),
    ]);
    if (pop) { await pop.waitForTimeout(1400); await pop.screenshot({ path: path.join(OUT, 'en-presenter.png') }); console.log('shot en-presenter'); }
    await ctx.close();
  }
  // AI chat panel
  await shot('en-US', 'en-ai', '/?doc=sample-report-en', {
    base: enUrl,
    prepare: async page => {
      await page.keyboard.press('Control+j');
      await page.waitForTimeout(700);
    },
  });
  // video editor
  await shot('en-US', 'en-video', '/?cut=Autumn%20vlog', {
    base: enUrl,
    wait: 3200,
    prepare: async page => {
      const frame = page.frames().find(f => /\/cut\//.test(f.url()));
      if (frame) {
        await frame.evaluate(() => { const v = document.querySelector('#v') || document.querySelector('video'); if (v) { v.currentTime = 1.6; } }).catch(() => {});
        await page.waitForTimeout(700);
      }
    },
  });

  // Korean
  await shot('ko-KR', 'ko-home', '/', { base: koUrl });
  {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, locale: 'ko-KR', deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.goto(koUrl + '/?deck=demo');
    await page.waitForTimeout(900);
    const [pop] = await Promise.all([
      ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null),
      page.locator('button.presenter-btn').first().click().catch(() => {}),
    ]);
    if (pop) { await pop.waitForTimeout(1400); await pop.screenshot({ path: path.join(OUT, 'ko-presenter.png') }); console.log('shot ko-presenter'); }
    await ctx.close();
  }
  await shot('ko-KR', 'ko-slides', '/?deck=demo', { base: koUrl });
  await shot('ko-KR', 'ko-document', '/?doc=sample-report', { base: koUrl, wait: 1600 });
  await shot('ko-KR', 'ko-sheet', '/?sheet=sample-sheet', { base: koUrl, wait: 1400 });
  await shot('ko-KR', 'ko-video', '/?cut=Autumn%20vlog', { base: koUrl, wait: 3200 });

  await browser.close();
  await enSrv.close(); await koSrv.close();
  fs.rmSync(enDir, { recursive: true, force: true }); fs.rmSync(koDir, { recursive: true, force: true });
  console.log('done →', OUT);
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
