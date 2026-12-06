'use strict';
/* Office 안에서 v2 편집기를 실제로 열어 프록시(/cut/)가 v2 경로를 통과하는지 확인하고 스크린샷을 남긴다.
   경로: work/tray-office/screenshots/cut-integration/v2-editor.png
   실행: NODE_PATH=/workspace/.pw/node_modules node test/_v2-integration.js */
const fs = require('fs'); const path = require('path'); const os = require('os'); const assert = require('assert');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const CUT = path.join(root, 'third_party', 'tray-cut');
const { Workspace: CutWS } = require(path.join(CUT, 'server/workspace'));
const PL = require(path.join(CUT, 'server/pipeline'));
const { makeVideo, makeTone, makeImage } = require(path.join(CUT, 'server/synth'));
const ops = require(path.join(root, 'server/ops.js'));
const { createServer } = require(path.join(root, 'server/server.js'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SHOT = path.join(root, 'screenshots', 'cut-integration', 'v2-editor.png');
const NAME = '데모 영상';

(async () => {
  const W = fs.mkdtempSync(path.join(os.tmpdir(), 'office-v2-'));
  fs.mkdirSync(path.join(W, 'raw'), { recursive: true });
  await makeVideo({ file: path.join(W, 'raw', 'main.mp4'), dur: 12, tones: [[0, 3, 440], [4, 7, 660], [8, 11, 440]] });
  await makeTone(path.join(W, 'raw', 'bgm.mp3'), { dur: 20, hz: 220, amp: 0.4 });
  await makeImage(path.join(W, 'raw', 'logo.png'), { w: 160, h: 64, color: '0xf5a524' });
  fs.writeFileSync(path.join(W, NAME + '.cut.html'), `<cut title="${NAME}" size="960x540" fps="30" preset="youtube-1080p" lang="ko">
  <media id="main" src="raw/main.mp4"/><media id="bgm" src="raw/bgm.mp3"/><media id="logo" src="raw/logo.png"/>
  <timeline>
    <track id="V1" type="video" label="본편"><clip id="c1" src="main" in="0" out="3"/><transition type="dissolve" dur="0.4"/><clip id="c2" src="main" in="3.5" out="6.5"/></track>
    <track id="V2" type="overlay" label="그래픽"><title id="t1" at="0.3" dur="2" style="lower-third">Office 안의 TRAY Cut v2</title><watermark id="w" src="logo" pos="top-right" opacity="0.6" scale="0.14"/></track>
    <track id="A1" type="audio" label="배경"><audio id="a1" src="bgm" volume="0.25" duck="main:-12dB"/></track>
  </timeline>
  <output id="main" file="out/demo.mp4" preset="draft"/>
</cut>`);
  await PL.render(new CutWS(W), NAME, { mode: 'proxy', force: true });

  const ws = new ops.Workspace(W);
  const srv = createServer({ workspace: ws }); const { url } = await srv.listen(0);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, locale: 'ko-KR' });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  const report = {};
  try {
    await page.goto(`${url}/?cut=${encodeURIComponent(NAME)}`);
    await page.waitForSelector('.cut-editor', { timeout: 20000 });
    let frame = null;
    for (let t = 0; t < 200 && !frame; t++) { frame = page.frames().find(f => /\/cut\//.test(f.url())); if (!frame) await sleep(120); }
    assert.ok(frame, 'Office 안의 Cut iframe');
    await frame.waitForFunction(() => window.TC && TC.S.model && TC.S.model.tracks.length >= 3, null, { timeout: 30000 });
    await sleep(1200);

    // 1) v2 새 경로가 프록시를 그대로 통과하는가 (iframe 안의 상대경로는 /cut/ 아래로 재작성된 것을 쓴다)
    // UI 자신이 프록시 너머로 불러 온 것: 능력(caps, app.js 가 /api/capabilities 호출) · 썸네일(/api/frames)
    report.caps = await frame.evaluate(() => {
      const c = TC.S.caps || {};
      return { loaded: !!TC.S.caps, ffmpeg: !!(c.ffmpeg && (c.ffmpeg.path || c.ffmpeg.version)), filters: Object.keys((c.ffmpeg || {}).filters || {}).length, encoders: Object.keys((c.ffmpeg || {}).encoders || {}).length, codecs: Object.keys(c.codecs || {}).length };
    });
    report.frames = await frame.evaluate(async () => {
      const imgs = [...document.querySelectorAll('#lanes img')].filter(i => i.complete);
      const r = await fetch(`/cut/api/frames/${encodeURIComponent(TC.S.name)}?src=main&at=1.5&w=160`, { headers: { 'X-Tray-Token': TC.H['X-Tray-Token'] } });
      const b = await r.blob();
      return { ok: r.ok, type: r.headers.get('content-type'), bytes: b.size, laneThumbs: imgs.length, loadedThumbs: imgs.filter(i => i.naturalWidth > 0).length };
    });
    report.waveform = await frame.evaluate(async () => {
      const j = await TC.api('GET', `/cut/api/waveform/${encodeURIComponent(TC.S.name)}?src=main&buckets=24&from=0&to=6`);
      return { peaks: (j.peaks || j.values || []).length, keys: Object.keys(j) };
    });
    report.save = await frame.evaluate(async () => {
      const r = await fetch(`/cut/api/cut/${encodeURIComponent(TC.S.name)}/save`, { method: 'POST', headers: { ...TC.H }, body: JSON.stringify({ source: TC.S.source }) });
      const j = await r.json().catch(() => ({})); return { status: r.status, ok: !!j.ok, errors: (j.validation && j.validation.errors || []).length };
    });
    // 2) UI 로 실제 분할 → 프록시 너머 저장까지
    await frame.evaluate(() => TC.seek(2)); await sleep(200);
    await frame.locator('#lanes .clip.kind-clip').first().click({ position: { x: 40, y: 6 } }); await sleep(400);
    if (!(await frame.evaluate(() => TC.S.sel))) await frame.evaluate(() => { const t = TC.S.model.tracks.find(x => x.id === 'V1'); TC.select({ trackId: 'V1', index: t.items.find(i => i.kind === 'clip').index }); });
    await frame.evaluate(() => TC.seek(1.2)); await sleep(300);
    const n0 = await frame.locator('#lanes .clip.kind-clip').count();
    report.selBefore = await frame.evaluate(() => ({ sel: TC.S.sel, playhead: TC.S.playhead, items: TC.S.model.tracks[0].items.filter(i => i.kind === 'clip').map(i => [i.start, i.dur]) }));
    await frame.locator('#btn-split').click(); await sleep(1500);
    report.toast = await frame.locator('#toast').textContent().catch(() => '');
    report.split = {
      clips: [n0, await frame.locator('#lanes .clip.kind-clip').count()],
      saveState: await frame.locator('#save-state').textContent(),
      errors: await frame.evaluate(() => TC.S.validation.errors.length),
    };
    await frame.evaluate(() => { TC.workspace && 0; });
    await frame.evaluate(() => TC.seek(1.6)); await sleep(800);
    fs.mkdirSync(path.dirname(SHOT), { recursive: true });
    await page.screenshot({ path: SHOT });
    report.shot = SHOT;
    report.shotBytes = fs.statSync(SHOT).size;
    report.pageErrors = errs;
    console.log(JSON.stringify(report, null, 1));
    assert.ok(report.caps.ffmpeg && report.caps.codecs > 5, 'capabilities');
    assert.ok(report.waveform.peaks > 0, 'waveform');
    assert.ok(report.frames.ok && /png/.test(report.frames.type), 'frames');
    assert.strictEqual(report.save.status, 200); assert.strictEqual(report.save.errors, 0);
    assert.strictEqual(report.split.clips[1], report.split.clips[0] + 1); assert.strictEqual(report.split.errors, 0);
  } finally { await browser.close(); await srv.close(); try { fs.rmSync(W, { recursive: true, force: true }); } catch (_) { } }
})().catch(e => { console.error('FAIL', e && e.message); process.exit(2); });
