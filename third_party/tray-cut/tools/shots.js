'use strict';
// 스크린샷 캡처: 편집/플레이어/워크스페이스/모바일. phase 로 나눠 실행.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { createServer } = require('../server/http');

const OUT = process.env.SHOTS || '/workspace/downloads/tray-cut-v2-shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let n = Number(process.env.N0 || 10);
const shot = async (page, name) => { const f = path.join(OUT, `${String(n++).padStart(2, '0')}-${name}.png`); await page.screenshot({ path: f }); console.log('SHOT', f); return f; };

(async () => {
  const phase = process.argv[2] || 'edit';
  const srv = createServer({ root: process.env.WS, quiet: true }); const info = await srv.listen();
  const libs = [process.env.TRAY_CUT_CHROME_LIBS, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  const browser = await chromium.launch({ env: { ...process.env, ...(libs ? { LD_LIBRARY_PATH: libs } : {}) } });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'ko-KR' });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  const goto = async (p) => { await page.goto(`${info.url}?p=${p}`); await page.waitForFunction(n => window.TC && window.TC.S && window.TC.S.model && window.TC.S.name === n, p, { timeout: 25000 }); await sleep(800); };

  if (phase === 'edit') {
    await goto('demo');
    await page.waitForFunction(() => { const v = document.getElementById('v'); return v && v.readyState >= 2 && v.duration > 5; }, null, { timeout: 20000 });
    await page.evaluate(() => { TC.monitor.pause(); TC.seek(3.2); });
    await sleep(600);
    await page.mouse.move(700, 470); await sleep(300); // 컨트롤 보이게
    await shot(page, '편집-전체-플레이어');

    // 스크럽 호버 썸네일
    const sb = await page.locator('#scrub').boundingBox();
    await page.mouse.move(sb.x + sb.width * 0.62, sb.y + sb.height / 2);
    await sleep(700);
    const thumbOk = await page.evaluate(() => { const i = document.getElementById('scrub-thumb'); return i && i.naturalWidth > 0; });
    console.log('scrub thumb', thumbOk);
    await page.screenshot({ path: path.join(OUT, `${String(n++).padStart(2, '0')}-스크럽-썸네일.png`) });
    console.log('SHOT', path.join(OUT, `${String(n - 1).padStart(2, '0')}-스크럽-썸네일.png`));

    // 재생 중
    await page.mouse.move(700, 470);
    await page.evaluate(() => TC.monitor.play()); await sleep(1200);
    await shot(page, '재생-중');
    await page.evaluate(() => TC.monitor.pause()); await sleep(300);

    // A/B
    const hasPrev = await page.evaluate(() => !!(TC.S.data.proxy && TC.S.data.proxy.hasPrev));
    if (hasPrev) { await page.click('#btn-ab'); await sleep(900); await shot(page, 'AB-비교'); await page.click('#btn-ab'); await sleep(300); }

    // 드래그 중
    const b = await page.locator('#lanes .clip.kind-title').first().boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 120, b.y + b.height / 2, { steps: 10 });
    await shot(page, '드래그-이동-중');
    await page.mouse.up(); await sleep(900);

    // 분할
    await page.evaluate(() => TC.seek(2.4)); await sleep(200);
    await page.locator('#lanes .clip.kind-clip').first().click(); await sleep(300);
    await page.keyboard.press('b'); await sleep(900);
    await shot(page, '분할-후-타임라인');

    // 실행 취소
    await page.click('#btn-undo'); await sleep(800);

    // 코드 + 검증 오류
    await page.evaluate(() => { const it = TC.S.model.tracks[0].items[0]; return TC.patch.commit(TC.patch.setAttr(TC.S.source, it, 'in', '20'), { label: 'x' }); });
    await sleep(700);
    await page.click('#btn-code'); await sleep(400);
    await shot(page, '저장거부-검증오류-코드');
    await page.click('#code-close'); await sleep(200);

    // 인스펙터 클립 선택
    await page.locator('#lanes .clip.kind-clip').nth(1).click(); await sleep(500);
    await shot(page, '클립-선택-인스펙터');
  }

  if (phase === 'rest') {
    await goto('demo');
    await page.click('#workspaces button[data-ws="color"]');
    await page.waitForFunction(() => TC.color && TC.color.orig, null, { timeout: 20000 }); await sleep(1200);
    await shot(page, '색보정-스코프-휠');
    // 휠 조작
    const wb = await page.locator('.wheel[data-w="gain"] canvas').boundingBox();
    await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2); await page.mouse.down();
    await page.mouse.move(wb.x + wb.width * 0.8, wb.y + wb.height * 0.25, { steps: 8 });
    await page.mouse.up(); await sleep(1400);
    await shot(page, '색보정-적용-휠');

    await page.click('#workspaces button[data-ws="audio"]'); await sleep(1200);
    await page.locator('#audio-clips .ci').first().click(); await sleep(400);
    await shot(page, '오디오-미터-덕킹');

    await page.click('#workspaces button[data-ws="deliver"]'); await sleep(1400);
    await shot(page, '출력-형식-코덱카드');
    const vp9 = page.locator('#codecs .codec-card', { hasText: 'VP9' }).first();
    if (await vp9.count()) { await vp9.click(); await sleep(900); await shot(page, '출력-VP9-WebM-선택'); }
    // H.264 로 되돌리고 렌더
    const h264 = page.locator('#codecs .codec-card', { hasText: 'H.264' }).first();
    await h264.click(); await sleep(800);
    await page.locator('#outputs .out-card button', { hasText: '렌더' }).first().click();
    await page.waitForSelector('#jobbar:not([hidden])', { timeout: 8000 }).catch(() => { });
    await sleep(700);
    await shot(page, '출력-렌더-진행');
    await page.waitForFunction(() => { const j = document.getElementById('jobbar'); return !j || j.hidden; }, null, { timeout: 120000 }).catch(() => { });
    await sleep(900);
    await shot(page, '출력-렌더-완료');

    // AI 패널
    await page.click('#workspaces button[data-ws="edit"]'); await sleep(400);
    await page.click('#btn-ai'); await sleep(400);
    await page.fill('#chat-input', '차트 색을 조금 더 차분하게 바꿔 주세요'); await page.press('#chat-input', 'Enter');
    await sleep(600);
    await shot(page, 'AI-패널');
  }

  if (phase === 'responsive') {
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ko-KR' });
    const mp = await m.newPage(); await mp.goto(`${info.url}?p=demo`);
    await mp.waitForFunction(() => window.TC && window.TC.S && window.TC.S.model, null, { timeout: 25000 });
    await sleep(1200);
    let f = path.join(OUT, `${String(n++).padStart(2, '0')}-모바일-390x844-편집.png`); await mp.screenshot({ path: f }); console.log('SHOT', f);
    await mp.evaluate(() => TC.monitor.play()); await sleep(900);
    f = path.join(OUT, `${String(n++).padStart(2, '0')}-모바일-390x844-재생.png`); await mp.screenshot({ path: f }); console.log('SHOT', f);
    await mp.click('#workspaces button[data-ws="deliver"]'); await sleep(1200);
    f = path.join(OUT, `${String(n++).padStart(2, '0')}-모바일-390x844-출력.png`); await mp.screenshot({ path: f }); console.log('SHOT', f);
    await m.close();

    const t = await browser.newContext({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 2, locale: 'ko-KR' });
    const tp = await t.newPage(); await tp.goto(`${info.url}?p=demo`);
    await tp.waitForFunction(() => window.TC && window.TC.S && window.TC.S.model, null, { timeout: 25000 }); await sleep(1000);
    f = path.join(OUT, `${String(n++).padStart(2, '0')}-태블릿-1024x768.png`); await tp.screenshot({ path: f }); console.log('SHOT', f);
    await t.close();
  }

  if (phase === 'many') {
    const W = process.env.WS;
    if (!fs.existsSync(path.join(W, 'many.cut.html'))) {
      let many = '';
      for (let i = 0; i < 1000; i++) many += `<clip src="main" in="${(i % 12)}" out="${(i % 12) + 0.4}"/>`;
      fs.writeFileSync(path.join(W, 'many.cut.html'), `<cut title="many" size="640x360" fps="30"><media id="main" src="raw/main.mp4"/><timeline><track id="V1" type="video">${many}</track><track id="V2" type="overlay">${Array.from({ length: 60 }, (_, i) => `<title at="${i * 0.7}" dur="0.6">자막 ${i + 1}</title>`).join('')}</track></timeline><output id="main" file="out/many.mp4" preset="youtube-1080p"/></cut>`);
    }
    await goto('many');
    await shot(page, '대용량-1000항목-타임라인');
  }

  console.log('errors', errs.slice(0, 5));
  await browser.close(); await srv.close();
})().catch(e => { console.error(e); process.exit(1); });
