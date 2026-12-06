'use strict';
/* 받아쓰기 UI 전용 브라우저 E2E (빠름): 자막 탭 → 받아쓰기 → 목록 → 클릭 이동 → 수정 → 저장 → 렌더에 자막.
   실행: node test/run-browser-captions.js   (SHOTS=경로, 기본 docs/screenshots) */
const fs = require('fs'); const path = require('path'); const os = require('os'); const assert = require('assert');
const { chromium } = require('playwright');
const { createServer } = require('../server/http');
const F = require('../server/ffmpeg');
const PL = require('../server/pipeline');
const { Workspace } = require('../server/workspace');
const Tx = require('../server/transcribe');

const OUT = process.env.SHOTS || path.join(__dirname, '..', 'docs', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const W = fs.mkdtempSync(path.join(process.env.TRAY_TEST_TMP || os.tmpdir(), 'e2e-cap-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const steps = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { const r = await fn(); if (r === 'skip') { steps.push({ name, skip: true }); console.log(`  - SKIP ${name}`); return; } steps.push({ name, ok: true }); console.log(`  ✓ ${name} (${Date.now() - t}ms)`); }
  catch (e) { steps.push({ name, ok: false, error: e.message }); console.log(`  ✗ ${name}: ${e.message.split('\n')[0]}`); }
};

(async () => {
  if (!Tx.asrStatus(Tx.DEFAULT_MODEL).ready) { console.log('whisper-cli/모델이 없어 건너뜁니다 (docs/transcribe.md)'); process.exit(0); }
  const st = Tx.asrStatus(Tx.DEFAULT_MODEL);
  fs.mkdirSync(path.join(W, 'raw'), { recursive: true });
  await F.run(F.requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=10.1',
    '-i', path.join(__dirname, 'fixtures', 'ko-short.wav'), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(W, 'raw', 'speech.mp4')]);
  fs.writeFileSync(path.join(W, 'cap.cut.html'), `<cut title="받아쓰기 E2E" size="640x360" fps="30" preset="youtube-1080p" lang="ko">
  <media id="voice" src="raw/speech.mp4"/>
  <timeline><track id="V1" type="video"><clip src="voice"/></track></timeline>
  <output id="main" file="out/cap.mp4" preset="draft"/>
</cut>`);
  const ws = new Workspace(W);
  const S = createServer({ root: W, quiet: true }); const info = await S.listen();
  const libs = [process.env.TRAY_CUT_CHROME_LIBS, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  const browser = await chromium.launch({ env: { ...process.env, ...(libs ? { LD_LIBRARY_PATH: libs } : {}) }, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  const page = await ctx.newPage(); let n = 0; const errs = [];
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const shot = async name => { const f = path.join(OUT, `${String(++n).padStart(2, '0')}-${name}.png`); await page.screenshot({ path: f }); return f; };
  await page.goto(info.url + '?p=cap', { timeout: 60000 });
  await page.waitForFunction(() => window.TC && TC.S.model && TC.S.model.media.some(m => m.id === 'voice'), null, { timeout: 60000 });

  await step('받아쓰기 탭: 미디어·언어·모델과 준비 상태가 보인다', async () => {
    await page.click('#btn-transcribe-quick');
    await page.waitForSelector('#rt-cap.on', { timeout: 10000 });
    await page.waitForFunction(() => /받아쓰기|준비/.test(document.getElementById('cap-status').textContent), null, { timeout: 30000 });
    assert.strictEqual(await page.inputValue('#cap-lang'), 'ko');
    assert.strictEqual(await page.inputValue('#cap-model'), 'base');
  });
  await step('받아쓰기 실행 → 진행률 → 자막 목록(시간·텍스트)', async () => {
    await page.click('#btn-transcribe');
    await page.waitForFunction(() => document.querySelectorAll('#cap-list .cap-row').length >= 2, null, { timeout: 300000 });
    const n2 = await page.locator('#cap-list .cap-row').count();
    assert.ok(n2 >= 2, '자막 행 ' + n2);
    assert.match(await page.locator('#cap-status').textContent(), /자막 \d+개/);
    await shot('받아쓰기-자막목록');
  });
  await step('자막 클릭 → 재생헤드 이동', async () => {
    const start = await page.evaluate(() => TC.captions.state.cues[1].start);
    await page.locator('#cap-list .cap-row .cap-time').nth(1).click(); await sleep(300);
    const ph = await page.evaluate(() => TC.S.playhead);
    assert.ok(Math.abs(ph - start) < 0.25, `재생헤드 ${ph} vs 자막 ${start}`);
  });
  await step('텍스트 수정 → 저장 → SRT 파일과 .cut.html <captions srt> 반영', async () => {
    await page.locator('#cap-list .cap-row textarea').first().fill('안녕하세요? (E2E 수정)');
    await page.click('#btn-cap-save');
    await page.waitForFunction(() => /저장됨/.test(document.getElementById('cap-status').textContent), null, { timeout: 30000 });
    const srt = fs.readFileSync(path.join(W, 'captions', 'cap.voice.ko.srt'), 'utf8');
    assert.match(srt, /\(E2E 수정\)/);
    assert.match(fs.readFileSync(path.join(W, 'cap.cut.html'), 'utf8'), /<captions srt="captions\/cap\.voice\.ko\.srt"/);
    await shot('자막-저장');
  });
  await step('렌더: 자막이 실제 영상에 그려진다', async () => {
    const r = await PL.render(ws, 'cap', { mode: 'proxy', force: true });
    assert.match(r.notes.join(' '), /자막 \d+개/);
    await page.evaluate(() => TC.reload(true)); await sleep(700);
    await page.evaluate(() => { TC.monitor.pause(); TC.monitor.seek(3.2); }); await sleep(900);
    const f = path.join(OUT, `${String(++n).padStart(2, '0')}-자막-화면.png`);
    await page.locator('#player').screenshot({ path: f });
  });
  await step('콘솔 오류 0건', async () => {
    const real = errs.filter(e => !/favicon|Failed to load resource|net::ERR|401/.test(e));
    assert.deepStrictEqual(real, [], real.slice(0, 3).join(' | '));
  });

  await browser.close(); await S.close();
  const pass = steps.filter(s => s.ok).length, fail = steps.filter(s => !s.ok && !s.skip).length, skip = steps.filter(s => s.skip).length;
  fs.writeFileSync(path.join(__dirname, 'browser-captions-last.json'), JSON.stringify({ at: new Date().toISOString(), whisper: st.binary, model: st.model, pass, fail, skip, steps }, null, 1));
  console.log(`\n받아쓰기 브라우저 E2E: 통과 ${pass} · 실패 ${fail} · 건너뜀 ${skip} → ${OUT}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
