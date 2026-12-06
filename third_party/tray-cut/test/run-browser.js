'use strict';
/* 브라우저 E2E (v2 UI): 실제 편집이 소스를 바꾸는지, 저장 검증·색보정 스코프·출력·모바일을 확인한다.
   실행: node test/run-browser.js   (SHOTS=경로 로 스크린샷 위치 지정, 기본 docs/screenshots) */
const fs = require('fs'); const path = require('path'); const os = require('os'); const assert = require('assert');
const { chromium } = require('playwright');
const { createServer } = require('../server/http');
const { Workspace } = require('../server/workspace');
const { makeVideo, makeTone, makeImage } = require('../server/synth');
const PL = require('../server/pipeline');
const F = require('../server/ffmpeg');
const Tx = require('../server/transcribe');
const HAS_FF = !!(F.findBinary('ffmpeg') && F.findBinary('ffprobe'));
const ASR_READY = HAS_FF && Tx.asrStatus(Tx.DEFAULT_MODEL).ready;

const OUT = process.env.SHOTS || path.join(__dirname, '..', 'docs', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const W = process.env.WS || fs.mkdtempSync(path.join(process.env.TRAY_TEST_TMP || os.tmpdir(), 'e2e-'));
const ws = new Workspace(W);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rows = []; let n = 0;
const step = async (name, fn) => { const t = Date.now(); try { const r = await fn(); if (r === 'skip') { rows.push({ name, skip: true }); console.log(`  - SKIP ${name}`); return; } rows.push({ name, ok: true }); console.log(`  ✓ ${name} (${Date.now() - t}ms)`); } catch (e) { rows.push({ name, ok: false, error: e.message }); console.log(`  ✗ ${name}: ${e.message.split('\n')[0]}`); } };

async function prepare() {
  if (!fs.existsSync(path.join(W, 'raw', 'main.mp4'))) {
    fs.mkdirSync(path.join(W, 'raw'), { recursive: true });
    await makeVideo({ file: path.join(W, 'raw', 'main.mp4'), dur: 12, tones: [[0, 3, 440], [4, 7, 660], [8, 11, 440]] });
    await makeTone(path.join(W, 'raw', 'bgm.mp3'), { dur: 20, hz: 220, amp: 0.4 });
    await makeImage(path.join(W, 'raw', 'logo.png'), { w: 160, h: 64, color: '0xf5a524' });
  }
  fs.writeFileSync(path.join(W, 'e2e.cut.html'), `<cut title="E2E" size="960x540" fps="30" preset="youtube-1080p" lang="ko">
  <media id="main" src="raw/main.mp4"/><media id="bgm" src="raw/bgm.mp3"/><media id="logo" src="raw/logo.png"/>
  <timeline>
    <track id="V1" type="video" label="본편"><clip id="c1" src="main" in="0" out="3"/><transition type="dissolve" dur="0.4"/><clip id="c2" src="main" in="3.5" out="6.5"/></track>
    <track id="V2" type="overlay" label="그래픽"><title id="t1" at="0.3" dur="2" style="lower-third">E2E 테스트</title><watermark id="w" src="logo" pos="top-right" opacity="0.6" scale="0.14"/></track>
    <track id="A1" type="audio" label="배경"><audio id="a1" src="bgm" volume="0.25" duck="main:-12dB"/></track>
  </timeline>
  <output id="main" file="out/e2e.mp4" preset="draft"/>
</cut>`);
  // 분석(받아쓰기 자막) 없이도 되도록 캡션 없음. 음량 측정 파일만 있으면 충분.
  await PL.render(ws, 'e2e', { mode: 'proxy', force: true });
  /* 받아쓰기 E2E 용: 실제 한국어 음성(고정 픽스처)을 영상에 얹은 프로젝트 */
  if (ASR_READY) {
    const speech = path.join(W, 'raw', 'speech.mp4');
    if (!fs.existsSync(speech)) await F.run(F.requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=10.1',
      '-i', path.join(__dirname, 'fixtures', 'ko-short.wav'), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', speech]);
    fs.writeFileSync(path.join(W, 'cap.cut.html'), `<cut title="받아쓰기 E2E" size="640x360" fps="30" preset="youtube-1080p" lang="ko">
  <media id="voice" src="raw/speech.mp4"/>
  <timeline><track id="V1" type="video"><clip src="voice"/></track></timeline>
  <output id="main" file="out/cap.mp4" preset="draft"/>
</cut>`);
  }
}

(async () => {
  console.log('■ 브라우저 E2E v2 — ' + W);
  await prepare();
  const S = createServer({ root: W, quiet: true }); const info = await S.listen();
  const libs = [process.env.TRAY_CUT_CHROME_LIBS, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  const browser = await chromium.launch({ env: { ...process.env, ...(libs ? { LD_LIBRARY_PATH: libs } : {}) }, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  const page = await ctx.newPage(); const errs = [];
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const shot = async name => { const f = path.join(OUT, `${String(++n).padStart(2, '0')}-${name}.png`); await page.screenshot({ path: f }); return f; };
  const src = () => fs.readFileSync(path.join(W, 'e2e.cut.html'), 'utf8');
  const box = (tr, i) => page.locator(`#lanes .clip[data-track="${tr}"][data-index="${i}"]`).boundingBox();

  await page.goto(info.url + '?p=e2e');
  await page.waitForFunction(() => window.TC && TC.S.model && TC.S.name === 'e2e', null, { timeout: 45000 });
  await page.waitForFunction(() => { const v = document.getElementById('v'); return v.readyState >= 1 && v.duration > 2; }, null, { timeout: 60000 });
  await sleep(500);

  await step('열기: 모델·미디어·타임라인·플레이어 준비', async () => {
    assert.strictEqual(await page.locator('#status').textContent(), '정상');
    assert.ok(await page.locator('#lanes .clip').count() >= 4);
    const bar = await page.evaluate(() => document.querySelectorAll('#pbar button').length); assert.ok(bar >= 8, '플레이어 컨트롤 ' + bar);
    await shot('편집');
  });
  await step('기본 controls 속성 없이 커스텀 플레이어만 쓴다', async () => {
    assert.strictEqual(await page.evaluate(() => document.getElementById('v').hasAttribute('controls')), false);
    const f = await shot('플레이어'); assert.ok(fs.statSync(f).size > 20000);
  });
  await step('드래그: V2 제목 이동 → 소스 at 변경', async () => {
    const before = src(); const b = await box('V2', 0); assert.ok(b);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 80, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up(); await sleep(900);
    const after = src(); assert.notStrictEqual(after, before); assert.match(after, /at="1\.\d+"/, after.match(/<title[^>]*>/)[0]);
  });
  await step('트림: V1 클립 오른쪽 끝 → out 감소', async () => {
    const before = src(); const idx = await page.evaluate(() => { const t = TC.S.model.tracks.find(x => x.id === 'V1'); return t.items.find(i => i.kind === 'clip').index; }); const b = await box('V1', idx);
    await page.mouse.move(b.x + 4, b.y + b.height / 2); await page.mouse.down();
    await page.mouse.move(b.x + 70, b.y + b.height / 2, { steps: 10 }); await page.mouse.up(); await sleep(1200);
    assert.notStrictEqual(src(), before); assert.notStrictEqual(src().match(/<clip[^>]*>/)[0], before.match(/<clip[^>]*>/)[0]);
  });
  await step('분할 → 클립 수 증가, 실행 취소 → 복원', async () => {
    const n0 = await page.locator('#lanes .clip.kind-clip').count();
    await page.evaluate(() => TC.seek(1.2)); await page.locator('#lanes .clip.kind-clip').first().click({ position: { x: 30, y: 20 } }); await sleep(300);
    console.log('      선택:', await page.evaluate(() => TC.S.sel && TC.S.sel.trackId + ':' + TC.S.sel.index));
    await page.click('#btn-split'); await sleep(1000);
    const n1 = await page.locator('#lanes .clip.kind-clip').count(); assert.ok(n1 > n0, `${n0}→${n1}`);
    const cut = src();
    assert.deepStrictEqual(await page.evaluate(() => TC.S.validation.errors.map(e => e.message)), [], '분할 후 오류 0');
    await page.click('#btn-undo'); await sleep(900);
    assert.notStrictEqual(src(), cut); assert.strictEqual((src().match(/<clip /g) || []).length, (cut.match(/<clip /g) || []).length - 1);
  });
  await step('회귀: 한 줄 트랙에서 오른쪽 트림 직후·전환 뒤 클립 분할도 저장된다', async () => {
    // 실패하던 조건 그대로: V1 트랙이 한 줄(인라인) + 전환으로 경계가 붙은 클립 + 재생헤드 분할
    const inline = await page.evaluate(() => {
      const t = TC.S.model.tracks.find(x => x.id === 'V1'); const it = t.items.find(i => i.kind === 'clip');
      return /<track[^>]*>\s*<clip/.test(TC.S.source.split('\n')[it.span.line - 1]);
    });
    assert.ok(inline, '한 줄 트랙 전제');
    const idx = await page.evaluate(() => { const t = TC.S.model.tracks.find(x => x.id === 'V1'); const cs = t.items.filter(i => i.kind === 'clip'); return cs[cs.length - 1].index; });
    const b = await box('V1', idx); assert.ok(b);
    await page.mouse.move(b.x + b.width - 4, b.y + b.height / 2); await page.mouse.down();
    await page.mouse.move(b.x + b.width - 40, b.y + b.height / 2, { steps: 8 }); await page.mouse.up(); await sleep(1000);
    const n0 = await page.locator('#lanes .clip.kind-clip').count();
    const mid = await page.evaluate(() => { const t = TC.S.model.tracks.find(x => x.id === 'V1'); const it = t.items.filter(i => i.kind === 'clip').pop(); return it.start + it.dur / 2; });
    await page.locator('#lanes .clip.kind-clip').last().click({ position: { x: 40, y: 20 } }); await sleep(250);
    await page.evaluate(t => TC.seek(t), mid); await sleep(250);
    const errors0 = await page.evaluate(() => TC.S.validation.errors.length);
    await page.click('#btn-split'); await sleep(1200);
    const n1 = await page.locator('#lanes .clip.kind-clip').count(); assert.strictEqual(n1, n0 + 1, `${n0}→${n1}`);
    assert.deepStrictEqual(await page.evaluate(() => TC.S.validation.errors.map(e => e.message)), [], '분할 후 오류 0 (이전 ' + errors0 + ')');
    assert.strictEqual((src().match(/<track /g) || []).length, 3, '트랙이 복제되지 않는다');
    const srv = await page.evaluate(() => TC.api('GET', '/api/cut/e2e'));
    assert.deepStrictEqual((srv.validation.errors || []).map(e => e.message), [], '서버 검증 오류 0');
    await shot('분할-회귀');
  });
  await step('검증: 오류가 늘면 409 로 거부되고 파일은 그대로', async () => {
    const before = src();
    await page.locator('#lanes .clip.kind-clip').first().click(); await sleep(250);
    const f = page.locator('#inspector .field', { hasText: '원본 시작' }).locator('input');
    await f.fill('30'); await f.press('Enter'); await sleep(800);
    assert.strictEqual(src(), before); assert.ok(await page.locator('#errors').isVisible());
    await shot('저장거부');
  });
  await step('색보정: 스코프 캔버스에 실제 픽셀 + 휠 조작이 소스(fx)에 반영', async () => {
    await page.click('#workspaces button[data-ws="color"]');
    await page.waitForFunction(() => TC.color && TC.color.orig, null, { timeout: 40000 }); await sleep(700);
    const px = await page.evaluate(() => { const c = document.getElementById('scope-vector'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let k = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 40) k++; return k; });
    assert.ok(px > 100, '벡터스코프 픽셀 ' + px);
    const wb = await page.locator('.wheel[data-w="gain"] canvas').boundingBox();
    await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2); await page.mouse.down();
    await page.mouse.move(wb.x + wb.width * 0.8, wb.y + wb.height * 0.2, { steps: 6 }); await page.mouse.up(); await sleep(1200);
    assert.match(src(), /gamma="[0-9.]+"/);
    await shot('색보정');
  });
  await step('출력: 코덱 카드 VP9 → codec/확장자 변경', async () => {
    await page.click('#workspaces button[data-ws="deliver"]'); await page.waitForSelector('#codecs .codec-card'); await sleep(600);
    assert.ok(await page.locator('#codecs .codec-card').count() >= 10);
    await page.locator('#codecs .codec-card', { hasText: 'VP9' }).first().click(); await sleep(900);
    assert.match(src(), /codec="vp9"/); assert.match(src(), /e2e\.webm/);
    await page.locator('#codecs .codec-card', { hasText: 'H.264' }).first().click(); await sleep(800);
    assert.match(src(), /codec="h264"/); assert.match(src(), /e2e\.mp4/);
    await shot('출력');
  });
  await step('렌더: 시작 → 진행 → 완료, 출력 파일 생성', async () => {
    await page.locator('#outputs .out-card button', { hasText: '렌더' }).first().click();
    await page.waitForSelector('#jobbar:not([hidden])', { timeout: 8000 }); await sleep(400);
    await page.waitForFunction(() => { const j = document.getElementById('jobbar'); return !j || j.hidden; }, null, { timeout: 120000 });
    await sleep(800);
    assert.ok(fs.existsSync(path.join(W, 'out', 'e2e.mp4')), '출력 없음');
    assert.match(await page.locator('#queue').textContent(), /완료/);
    await shot('렌더완료');
  });
  await step('AI 패널: 채팅 전송이 기록된다', async () => {
    await page.click('#workspaces button[data-ws="edit"]'); await page.click('#btn-ai'); await sleep(300);
    await page.fill('#chat-input', '테스트 메시지'); await page.press('#chat-input', 'Enter'); await sleep(600);
    assert.ok(fs.readFileSync(path.join(W, '.tray-cut', 'chat.jsonl'), 'utf8').includes('테스트 메시지'));
    await shot('AI');
  });
  await step('받아쓰기: 자막 탭 → whisper.cpp 실행(SSE 진행) → 자막 목록이 뜬다', async () => {
    if (!ASR_READY) return 'skip';
    await page.selectOption('#project', 'cap');
    await page.waitForFunction(() => TC.S.name === 'cap' && TC.S.model && TC.S.model.media.some(m => m.id === 'voice'), null, { timeout: 30000 });
    await page.click('#btn-transcribe-quick');
    await page.waitForSelector('#rt-cap.on', { timeout: 5000 });
    await page.waitForFunction(() => /받아쓰기|준비/.test(document.getElementById('cap-status').textContent), null, { timeout: 20000 });
    await page.click('#btn-transcribe');
    await page.waitForFunction(() => document.querySelectorAll('#cap-list .cap-row').length >= 2, null, { timeout: 180000 });
    const n = await page.locator('#cap-list .cap-row').count();
    assert.ok(n >= 2, '자막 행 ' + n);
    assert.match(await page.locator('#cap-status').textContent(), /자막 \d+개/);
    await shot('받아쓰기-자막목록');
  });
  await step('받아쓰기: 자막 클릭 → 재생헤드 이동, 텍스트 수정 → 저장 → .cut.html 에 <captions srt>', async () => {
    if (!ASR_READY) return 'skip';
    const start = await page.evaluate(() => TC.captions.state.cues[1].start);
    await page.locator('#cap-list .cap-row .cap-time').nth(1).click(); await sleep(250);
    const ph = await page.evaluate(() => TC.S.playhead);
    assert.ok(Math.abs(ph - start) < 0.2, `재생헤드 ${ph} vs 자막 ${start}`);
    await page.locator('#cap-list .cap-row textarea').first().fill('안녕하세요? (E2E 수정)');
    await page.click('#btn-cap-save');
    await page.waitForFunction(() => /저장됨/.test(document.getElementById('cap-status').textContent), null, { timeout: 20000 });
    const srt = fs.readFileSync(path.join(W, 'captions', 'cap.voice.ko.srt'), 'utf8');
    assert.match(srt, /\(E2E 수정\)/);
    const srcCap = fs.readFileSync(path.join(W, 'cap.cut.html'), 'utf8');
    assert.match(srcCap, /<captions srt="captions\/cap\.voice\.ko\.srt"/, srcCap);
    await shot('자막-저장');
  });
  await step('받아쓰기: 렌더한 영상에 자막이 실제로 그려진다', async () => {
    if (!ASR_READY) return 'skip';
    const r = await PL.render(ws, 'cap', { mode: 'proxy', force: true });
    assert.match(r.notes.join(' '), /자막 \d+개/);
    await page.evaluate(() => TC.reload(true)); await sleep(800);
    await page.evaluate(() => { TC.monitor.pause(); TC.monitor.seek(3.2); }); await sleep(900);
    await page.locator('#player').screenshot({ path: path.join(OUT, `${String(++n).padStart(2, '0')}-자막-화면.png`) });
  });
  /* 모바일/태블릿은 새 컨텍스트를 만든다 — 이 샌드박스의 프로세스 한도 때문에 메인 페이지를 먼저 닫는다 */
  try { await ctx.close(); } catch (_) { /* */ }
  await step('모바일 390x844: 가로 넘침 없음 + 플레이어/타임라인 표시', async () => {
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ko-KR' });
    const mp = await m.newPage(); await mp.goto(`${info.url}?p=e2e`);
    await mp.waitForFunction(() => window.TC && TC.S.model, null, { timeout: 25000 }); await sleep(900);
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 3, '가로 넘침 ' + over);
    assert.ok(await mp.locator('#player').isVisible()); assert.ok(await mp.locator('#timeline').isVisible());
    const f = path.join(OUT, `${String(++n).padStart(2, '0')}-모바일.png`); await mp.screenshot({ path: f }); await m.close();
  });
  await step('태블릿 1024x768: 가로 넘침 없음', async () => {
    const m = await browser.newContext({ viewport: { width: 1024, height: 768 }, locale: 'ko-KR' });
    const mp = await m.newPage(); await mp.goto(`${info.url}?p=e2e`);
    await mp.waitForFunction(() => window.TC && TC.S.model, null, { timeout: 25000 }); await sleep(800);
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(over <= 3, '가로 넘침 ' + over);
    const f = path.join(OUT, `${String(++n).padStart(2, '0')}-태블릿.png`); await mp.screenshot({ path: f }); await m.close();
  });
  await step('콘솔 오류 0건', async () => {
    const real = errs.filter(e => !/favicon|Failed to load resource|net::ERR|401/.test(e));
    assert.deepStrictEqual(real, [], real.slice(0, 3).join(' | '));
  });

  await browser.close(); await S.close();
  const pass = rows.filter(r => r.ok).length, fail = rows.filter(r => !r.ok && !r.skip).length, skip = rows.filter(r => r.skip).length;
  fs.writeFileSync(path.join(__dirname, 'browser-last.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, skip, rows }, null, 1));
  console.log(`\n브라우저 E2E: 통과 ${pass} · 실패 ${fail} · 건너뜀 ${skip} · 스크린샷 ${n}장 → ${OUT}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
