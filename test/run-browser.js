/*
 * 실제 브라우저(Chromium) 테스트: 편집기 · 클릭 단계 · 직접 편집 · 발표자 뷰 동기화 · 내보낸 HTML(file://) · PDF
 *   실행:  node test/run-browser.js        (playwright 필요: npm i -D playwright)
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.log('playwright 가 없어 브라우저 테스트를 건너뜁니다 (npm i -D playwright)'); process.exit(0); }
const root = path.resolve(__dirname, '..');
const ops = require(path.join(root, 'server/ops.js'));
const { createServer } = require(path.join(root, 'server/server.js'));
const { exportHtml } = require(path.join(root, 'server/exporter.js'));

const queue = []; const test = (n, f) => queue.push({ n, f });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, srv, url, browser, outFile;

const STEPS = `<deck title="단계" theme="tray-white" transition="none">
  <slide layout="content"><h2>하나</h2><ul animate="steps"><li>가</li><li>나</li><li>다</li></ul><notes>노트 하나</notes></slide>
  <slide layout="center"><h1 id="t2">둘째 슬라이드</h1><notes>노트 둘</notes></slide>
  <slide layout="content"><h2>셋</h2><p>끝</p></slide>
</deck>`;

async function consoleGuard(page, errs) { page.on('pageerror', e => errs.push('pageerror: ' + e.message)); page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); }); }
const onCount = page => page.evaluate(() => document.querySelectorAll('.slide.current .on, .slide.active .on, .slide[data-active="1"] .on').length);

test('편집기: 로드 · 썸네일 · 오류 없음', async () => {
  const errs = []; const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } }); consoleGuard(page, errs);
  await page.goto(url + '/?deck=steps'); await page.waitForSelector('.thumb', { timeout: 8000 });
  assert.strictEqual(await page.locator('.thumb').count(), 3);
  assert.ok(/문제 없음/.test(await page.locator('.badge-ok, .badge-err, .badge-warn').first().textContent()));
  const box = await page.locator('.preview-stage').boundingBox(); assert.ok(box.width > 400 && box.height > 250, JSON.stringify(box));
  assert.deepStrictEqual(errs, []); await page.close();
});

test('편집기: 코드를 고치면 미리보기와 진단이 즉시 바뀐다', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
  await page.goto(url + '/?deck=steps'); await page.waitForSelector('.thumb');
  const ta = page.locator('textarea.code'); const v = await ta.inputValue();
  await ta.fill(v.replace('둘째 슬라이드', '고친 제목')); await sleep(600);
  assert.ok((await page.locator('.thumb .cap').allTextContents()).some(t => t.includes('고친 제목')));
  await ta.fill(v.replace('<h2>하나</h2>', '<h2>하나</h3>')); await sleep(500);
  assert.ok(/오류/.test(await page.locator('.badge-err').first().textContent()), '문법 오류 배지'); await ta.fill(v); await sleep(300);
  await page.close();
});

test('편집기: 미리보기 글자를 직접 고치면 코드의 그 부분만 바뀌고 저장된다', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
  await page.goto(url + '/?deck=steps'); await page.waitForSelector('.thumb');
  await page.locator('.thumb').nth(1).click(); await sleep(400);
  const before = await page.locator('textarea.code').inputValue();
  const el = page.locator('.preview-stage [contenteditable]', { hasText: '둘째 슬라이드' }).first();
  await el.click(); await page.keyboard.press('Control+A'); await page.keyboard.type('직접 고친 제목 & 기호'); await page.keyboard.press('Enter'); await sleep(900);
  const after = await page.locator('textarea.code').inputValue();
  assert.ok(after.includes('직접 고친 제목 &amp; 기호'), after.slice(0, 400));
  assert.strictEqual(after.replace('직접 고친 제목 &amp; 기호', '둘째 슬라이드'), before, '다른 부분은 한 글자도 변하지 않아야 함');
  await sleep(1200);
  assert.ok(ops.readDeck(ws, 'steps').source.includes('직접 고친 제목 &amp; 기호'), '디스크에 저장');
  await page.close();
});

test('편집기: AI가 파일을 고치면(SSE) 화면이 따라온다', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
  await page.goto(url + '/?deck=steps'); await page.waitForSelector('.thumb');
  ops.addSlide(ws, 'steps', { spec: { title: 'AI가 추가한 슬라이드' } }); await sleep(1800);
  assert.strictEqual(await page.locator('.thumb').count(), 4);
  assert.ok((await page.locator('textarea.code').inputValue()).includes('AI가 추가한 슬라이드'));
  ops.undo(ws, 'steps'); await sleep(1500); assert.strictEqual(await page.locator('.thumb').count(), 3);
  await page.close();
});

async function exportAndOpen() {
  const r = exportHtml(ws, 'steps'); outFile = path.join(ws.root, 'exports', 'steps.html'); fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, r.html);
  return 'file://' + outFile;
}

test('내보낸 HTML(file://): 서버 없이 열리고 키보드로 단계·슬라이드가 넘어간다', async () => {
  const errs = []; const ctx = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1280, height: 720 } }); const page = await ctx.newPage(); consoleGuard(page, errs);
  await page.goto(await exportAndOpen()); await page.waitForSelector('.slide', { timeout: 8000 }); await sleep(600);
  const lis = () => page.evaluate(() => { const s = [...document.querySelectorAll('.slide')].find(x => x.offsetParent && getComputedStyle(x).visibility !== 'hidden' && x.querySelector('ul')); return s ? [...s.querySelectorAll('li')].map(l => +getComputedStyle(l).opacity > 0.9) : null; });
  assert.deepStrictEqual(await lis(), [false, false, false]);
  await page.keyboard.press('ArrowRight'); await sleep(1000); assert.deepStrictEqual(await lis(), [true, false, false]);
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await sleep(1000); assert.deepStrictEqual(await lis(), [true, true, true]);
  await page.keyboard.press('ArrowRight'); await sleep(700); assert.ok(/#2$/.test(page.url()), page.url());
  await page.keyboard.press('ArrowLeft'); await sleep(500); assert.ok(/#1$/.test(page.url()));
  await page.keyboard.press('End'); await sleep(500); assert.ok(/#3$/.test(page.url()));
  await page.keyboard.press('Home'); await sleep(500); assert.ok(/#1$/.test(page.url()));
  await page.keyboard.press('t'); await sleep(300); // 테마 순환
  assert.notStrictEqual(await page.evaluate(() => document.querySelector('.tp-stage, [data-theme]').closest('[data-theme]').dataset.theme), 'tray-white');
  await page.keyboard.press('o'); await sleep(500); assert.ok(await page.locator('.tp-overview, .overview').first().isVisible(), '개요 격자'); await page.keyboard.press('Escape');
  await page.keyboard.press('?'); await sleep(300); assert.ok(await page.locator('.tp-help, .help').first().isVisible(), '도움말'); await page.keyboard.press('Escape');
  assert.deepStrictEqual(errs, []); await ctx.close();
});

test('발표자 뷰: 청중 화면과 동기화되고 노트·다음 슬라이드가 보인다', async () => {
  const ctx = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1280, height: 720 } });
  const aud = await ctx.newPage(); const file = await exportAndOpen();
  await aud.goto(file); await aud.waitForSelector('.slide'); await sleep(500);
  const pv = await ctx.newPage(); await pv.goto(file.split('#')[0] + '?view=presenter'); await pv.waitForSelector('.pv-cur', { timeout: 8000 }); await sleep(1200);
  assert.ok(/노트 하나/.test(await pv.locator('.pv-notes').textContent()), '노트');
  await pv.locator('button', { hasText: '다음 ›' }).click(); await sleep(500); await pv.locator('button', { hasText: '다음 ›' }).click(); await sleep(500);
  await pv.locator('button', { hasText: '다음 ›' }).click(); await sleep(500);
  await pv.locator('button', { hasText: '다음 ›' }).click(); await sleep(1000); // 단계 3번 + 슬라이드 넘김 1번
  assert.ok(/노트 둘/.test(await pv.locator('.pv-notes').textContent()), '노트 둘: ' + await pv.locator('.pv-notes').textContent());
  assert.ok(/#2$/.test(aud.url()), '청중 화면이 따라가야 함: ' + aud.url());
  await aud.keyboard.press('ArrowRight'); await sleep(900);
  assert.ok(/3\s*\/\s*3/.test(await pv.locator('.pv-info').textContent()), '발표자 뷰도 3/3: ' + await pv.locator('.pv-info').textContent());
  await ctx.close();
});

test('발표 모드: 펜 그리기 · 블랙아웃 · 레이저', async () => {
  const ctx = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1280, height: 720 } }); const page = await ctx.newPage();
  await page.goto(await exportAndOpen()); await page.waitForSelector('.slide'); await sleep(500);
  await page.keyboard.press('d'); await sleep(200);
  await page.mouse.move(300, 300); await page.mouse.down(); await page.mouse.move(500, 380, { steps: 8 }); await page.mouse.up(); await sleep(200);
  assert.ok(await page.locator('.tp-pen path, .tp-pen line, .pen-layer path, svg.tp-ink path, canvas.tp-pen').count() > 0, '펜 획이 그려져야 함');
  await page.keyboard.press('d'); await page.keyboard.press('b'); await sleep(300);
  assert.ok(await page.evaluate(() => { const b = document.querySelector('.tp-blackout'); return !!b && getComputedStyle(b).opacity > 0.5 || (b && b.classList.contains('on')); }), '블랙아웃');
  await ctx.close();
});

test('PDF: 슬라이드 수만큼 페이지가 나온다 (인쇄 경로)', async () => {
  const page = await browser.newPage(); await page.goto(url + '/?deck=steps&print=1'); await page.waitForSelector('.print-page', { state: 'attached', timeout: 8000 }); await sleep(800);
  const buf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const pages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length; assert.strictEqual(pages, 3, '페이지 수 ' + pages); await page.close();
});


// ───────────────── 코글(문서) ─────
const docOps = require(path.join(root, 'server/doc-ops.js'));
const E = require(path.join(root, 'server/export-doc.js'));
const PARA30 = '문서 엔진은 한국어 문서의 조판 규칙을 지키면서 쪽을 나눕니다. 문단은 줄 단위로 나뉘고, 제목은 다음 내용과 붙어 있어야 하며, 표는 행 단위로 나뉘면서 머리 행이 다음 쪽에 다시 나타납니다. ';
function longDoc(sections, per) {
  const parts = [`<doc title="30쪽 합성 문서" author="테스트" date="2026-12-06" doctype="report" numbering="korean" mode="page" size="A4" margin="25 20 25 20">`,
    '<cover org="TRAY Office" subtitle="쪽 나누기 검증" author="테스트" date="2026. 12. 06."/>', '<toc depth="2"/>',
    '<header align="right" rule="true">{title} · {page}/{pages}</header>', '<footer align="center" rule="true">합성 문서 · {page} / {pages}</footer>'];
  for (let s = 0; s < sections; s++) {
    parts.push(`<section id="s${s + 1}" break="page"><h1>${s + 1}장 합성 장</h1>`);
    for (let k = 0; k < per; k++) {
      parts.push(`<h2>${k + 1}절 설명</h2>`);
      parts.push(`<p>${PARA30.repeat(3)}<fn>${s + 1}장 ${k + 1}절 각주입니다.</fn></p>`);
      parts.push(`<p>${PARA30.repeat(2)}</p>`);
      if (k === 1) {
        parts.push(`<table id="t${s + 1}" caption="긴 표 ${s + 1}" widths="10,30,20,20,20"><thead><tr><th>번호</th><th>항목</th><th>수량</th><th>단가</th><th>금액</th></tr></thead><tbody>`);
        for (let r = 1; r <= 34; r++) parts.push(`<tr><td>${r}</td><td>품목 ${r}번 설명입니다</td><td>${r * 2}</td><td>${(r * 1000).toLocaleString()}</td><td>${(r * 2000).toLocaleString()}</td></tr>`);
        parts.push('</tbody></table>');
      }
      if (k === 3) parts.push('<code lang="python" title="long.py">' + Array.from({ length: 60 }, (_, i) => `# 줄 ${i + 1}: 긴 코드 블록입니다`).join('\n') + '</code>');
    }
    parts.push('</section>');
  }
  parts.push('</doc>');
  return parts.join('\n');
}

test('코글 편집기: 로드 · 쪽 그리기 · 진단 · 직접 편집 대상 표시', async () => {
  const errs = []; const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1600, height: 950 } }); consoleGuard(page, errs);
  await page.goto(url + '/?doc=sample-report');
  await page.waitForSelector('.kg-page', { timeout: 25000 });
  await page.waitForTimeout(700);
  assert.ok(await page.locator('.kg-page').count() >= 6, '쪽이 그려져야 함');
  assert.ok(/쪽/.test(await page.locator('.poslbl').textContent()));
  assert.ok(/문제 없음/.test(await page.locator('.badge-ok,.badge-err,.badge-warn').first().textContent()));
  assert.ok(await page.locator('.kg-page [contenteditable]').count() > 10, '직접 편집 대상');
  const stats = await page.evaluate(() => window.__kgStats);
  assert.ok(stats && stats.total > 0, JSON.stringify(stats));
  assert.deepStrictEqual(errs, []);
  await page.close();
});

test('코글 직접 편집: 글자를 고치면 소스의 그 문단만 바뀌고 저장된다', async () => {
  fs.writeFileSync(ws.file('edit', 'kg'), '<doc title="직접 편집" mode="page"><section><h1>제목</h1><p>한 줄짜리 첫 문단입니다.</p><p>두 번째 문단입니다.</p></section></doc>');
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1600, height: 950 } });
  await page.goto(url + '/?doc=edit');
  await page.waitForSelector('.kg-page .kg-p'); await page.waitForTimeout(900);
  const before = await page.locator('textarea.code').inputValue();
  const target = page.locator('.kg-page .kg-p[contenteditable]').first();
  await target.click();
  await target.fill('직접 고친 문단입니다 & 기호 포함');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1600);
  const after = await page.locator('textarea.code').inputValue();
  assert.ok(after.includes('직접 고친 문단입니다 &amp; 기호 포함'), after);
  const bl = before.split('\n'), al = after.split('\n');
  const changed = al.filter((l, i) => l !== bl[i]).length;
  assert.strictEqual(al.length, bl.length, '줄 수가 바뀌면 안 됩니다');
  assert.strictEqual(changed, 1, '바뀐 줄: ' + changed);
  assert.ok(after.includes('<p>두 번째 문단입니다.</p>'), '다른 문단은 그대로');
  await page.waitForTimeout(1000);
  assert.ok(docOps.readDoc(ws, 'edit').source.includes('직접 고친 문단입니다'), '디스크에 저장');
  await page.close();
});

test('코글 보기 전환(쪽↔흐름)과 테마 변경', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1600, height: 950 } });
  await page.goto(url + '/?doc=sample-report');
  await page.waitForSelector('.kg-page'); await page.waitForTimeout(700);
  await page.selectOption('.topbar select >> nth=1', 'flow');
  await page.waitForTimeout(1000);
  assert.ok(await page.locator('.kg-flow').count() > 0, '흐름 보기');
  assert.ok(await page.locator('.kg-flow .kg-h1').count() > 0);
  await page.selectOption('.topbar select >> nth=1', 'page');
  await page.waitForTimeout(1400);
  assert.ok(await page.locator('.kg-page').count() >= 6);
  const themes = await page.locator('.topbar select >> nth=2').locator('option').allTextContents();
  assert.ok(themes.some(t => /tray-dark/.test(t)));
  await page.selectOption('.topbar select >> nth=2', 'tray-ocean');
  await page.waitForTimeout(1400);
  assert.ok((await page.locator('textarea.code').inputValue()).includes('theme="tray-ocean"'));
  assert.strictEqual(await page.locator('.kg-page').first().getAttribute('data-theme'), 'tray-ocean');
  fs.writeFileSync(ws.file('sample-report', 'kg'), fs.readFileSync(path.join(root, 'workspace-template/sample-report.kg.html')));
  await page.close();
});

test('코글 SSE: AI(API)가 블록을 추가하면 화면이 따라온다', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1600, height: 950 } });
  await page.goto(url + '/?doc=sample-report');
  await page.waitForSelector('.kg-page'); await page.waitForTimeout(800);
  const before = await page.locator('.kg-page').count();
  docOps.insertSource(ws, 'sample-report', { at: 6, source: '<p>AI가 넣은 문단입니다.</p>' });
  await page.waitForTimeout(2500);
  assert.ok((await page.locator('textarea.code').inputValue()).includes('AI가 넣은 문단입니다.'));
  assert.ok(await page.locator('.kg-page').count() >= before);
  await page.close();
});

test('코글 30쪽 합성: 쪽 수·넘침 없음·표 머리 반복·고아 줄 없음', async () => {
  fs.writeFileSync(ws.file('long', 'kg'), longDoc(6, 5));
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1000, height: 1200 } });
  await page.goto(url + '/?doc=long&print=1&check=1');
  await page.waitForSelector('.kg-page', { timeout: 60000 });
  await page.waitForTimeout(1500);
  const rep = await page.evaluate(() => window.__kgReport);
  assert.ok(rep.pages >= 25, '쪽 수 ' + rep.pages);
  assert.deepStrictEqual(rep.issues.filter(i => i.type === 'overflow'), [], JSON.stringify(rep.issues.slice(0, 4)));
  const stats = await page.evaluate(() => {
    const pages = [...document.querySelectorAll('.kg-page')];
    let theadPages = 0, orphan = 0;
    pages.forEach((pg, i) => {
      if (i > 0 && pg.querySelectorAll('.kg-table thead').length) theadPages++;
      const body = pg.querySelector('.kg-page-body');
      const first = body.firstElementChild;
      if (!first) return;
      const lh = parseFloat(getComputedStyle(first).lineHeight) || 20;
      if (first.dataset.kind === 'p' && i > 0) {
        const prev = pages[i - 1].querySelector('.kg-page-body').lastElementChild;
        if (prev && prev.dataset.bi === first.dataset.bi && Math.round(first.getBoundingClientRect().height / lh) < 2) orphan++;
      }
    });
    return { theadPages, orphan, pages: pages.length };
  });
  assert.ok(stats.theadPages > 0, '표 머리 행이 다음 쪽에 반복되어야 합니다: ' + JSON.stringify(stats));
  assert.strictEqual(stats.orphan, 0, '쪽 맨 위 1줄 고아 문단');
  await page.close();
});

test('코글 PDF: 화면 쪽 수와 PDF 쪽 수가 같다', async () => {
  const page = await browser.newPage();
  await page.goto(url + '/?doc=sample-report&print=1');
  await page.waitForSelector('.kg-page', { timeout: 25000 });
  await page.waitForTimeout(1200);
  const rep = await page.evaluate(() => window.__kgReport);
  const buf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const pages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  assert.strictEqual(pages, rep.sheetCount || rep.pages, `PDF ${pages}쪽 / 화면 ${rep.sheetCount}`);
  assert.ok(buf.length > 100000, 'PDF 바이트 ' + buf.length);
  fs.writeFileSync(path.join(ws.root, 'exports', 'sample.pdf'), buf);
  await page.close();
});

test('코글 단일 HTML(file://): 서버 없이 열리고 쪽 수가 같다', async () => {
  const r = E.exportSingleHtml(ws, 'sample-report');
  const file = path.join(ws.root, 'exports', 'sample-single.html');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, r.html);
  assert.deepStrictEqual(r.missing, []);
  assert.ok(r.html.includes('data:image/png;base64,'));
  assert.ok(!/<script[^>]+src=/.test(r.html) && !/<link[^>]+href=/.test(r.html), '외부 참조 없음');
  const ctx = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1000, height: 1200 } });
  const page = await ctx.newPage();
  const errs = []; consoleGuard(page, errs);
  await page.goto('file://' + file);
  await page.waitForSelector('.kg-page', { timeout: 25000 });
  await page.waitForTimeout(1200);
  const n = await page.locator('.kg-page').count();
  assert.ok(n >= 6, '쪽 ' + n);
  assert.ok(/2026년 2분기 사업 보고서/.test(await page.locator('.kg-cover-title').textContent()));
  assert.ok(await page.locator('.kg-table').count() >= 2);
  assert.deepStrictEqual(errs, []);
  await ctx.close();
});


// ═════════════════════ 코셀 (TRAY Sheet) 브라우저 테스트 ═════════════════════
const SO = require(path.join(root, 'server/sheet-ops.js'));
const EXS = require(path.join(root, 'server/export-sheet.js'));
const SHOTS = path.join(root, 'test', 'tmp', 'shots');
const resetGrades = () => SO.writeSheet(ws, 'grades', SO.templateSource('grades'), { force: true });
const resetSurvey = () => SO.writeSheet(ws, 'survey', SO.templateSource('survey'), { force: true });
fs.mkdirSync(SHOTS, { recursive: true });

test('코셀 편집기: 그리드·틀 고정·탭·상태줄·오류 없음', async () => {
  resetGrades();
  const errs = []; const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } }); consoleGuard(page, errs);
  await page.goto(url + '/?sheet=grades'); await page.waitForSelector('.cs-cell', { timeout: 15000 }); await page.waitForTimeout(600);
  assert.strictEqual(await page.locator('.cs-tab').count(), 1);
  assert.ok(/문제 없음/.test(await page.locator('.cs-badge').textContent()));
  assert.strictEqual(await page.locator('.cs-cell[data-r="1"][data-c="1"]').first().textContent(), '이름');
  assert.strictEqual(await page.locator('.cs-cell[data-r="2"][data-c="5"]').first().textContent(), '85.0');
  // 틀 고정: 1행·A열이 스크롤해도 보임
  await page.evaluate(() => { const b = document.querySelector('.cs-body'); b.scrollTop = 300; b.scrollLeft = 200; });
  await page.waitForTimeout(400);
  assert.ok(await page.locator('.cs-ftop .cs-cell[data-r="1"]').count() > 0, '고정 행');
  assert.ok(await page.locator('.cs-fleft .cs-cell[data-c="1"]').count() > 0, '고정 열');
  const st = await page.evaluate(() => window.__csStats);
  assert.ok(st && st.rows >= 20 && st.lastRenderMs < 200, JSON.stringify(st));
  assert.deepStrictEqual(errs, []);
  await page.screenshot({ path: path.join(SHOTS, '10-sheet-editor.png') });
  await page.close();
});

test('코셀 직접 편집: 셀 → 소스 한 줄만 변경·저장·수식 재계산', async () => {
  resetGrades();
  const errs = []; const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } }); consoleGuard(page, errs);
  await page.goto(url + '/?sheet=grades'); await page.waitForSelector('.cs-cell'); await page.waitForTimeout(500);
  const before = await page.locator('.cs-code').inputValue();
  await page.locator('.cs-cell[data-r="2"][data-c="2"]').first().dblclick();
  await page.waitForSelector('.cs-editor');
  await page.locator('.cs-editor').fill('99');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1400);
  const after = await page.locator('.cs-code').inputValue();
  const bl = before.split('\n'), al = after.split('\n');
  assert.strictEqual(al.length, bl.length);
  assert.strictEqual(al.filter((l, i) => l !== bl[i]).length, 1, '바뀐 줄 1개');
  assert.strictEqual(await page.locator('.cs-cell[data-r="2"][data-c="2"]').first().textContent(), '99.0');
  assert.strictEqual(await page.locator('.cs-cell[data-r="2"][data-c="5"]').first().textContent(), '89.7');
  assert.strictEqual(SO.get(ws, 'grades', '성적!B2').rows[0][0], '99.0');
  // 유효성 검사: 0~100 밖의 값은 거부
  const beforeInvalid = await page.locator('.cs-code').inputValue();
  await page.locator('.cs-cell[data-r="2"][data-c="2"]').first().dblclick();
  await page.waitForSelector('.cs-editor');
  await page.locator('.cs-editor').fill('150'); await page.keyboard.press('Enter'); await page.waitForTimeout(700);
  assert.strictEqual(await page.locator('.cs-code').inputValue(), beforeInvalid, '거부되면 소스 그대로');
  assert.ok(/거부/.test(await page.locator('.cs-diag').textContent()), await page.locator('.cs-diag').textContent());
  // 수식 입력줄로 편집
  await page.locator('.cs-cell[data-r="2"][data-c="3"]').first().click();
  assert.strictEqual(await page.locator('.cs-fx-input').inputValue(), '92');
  await page.locator('.cs-fx-input').fill('=B2*2'); await page.locator('.cs-fx-input').press('Enter');
  await page.waitForTimeout(1200);
  assert.strictEqual(await page.locator('.cs-cell[data-r="2"][data-c="3"]').first().textContent(), '198.0');
  assert.deepStrictEqual(errs, []);
  await page.screenshot({ path: path.join(SHOTS, '11-sheet-direct-edit.png') });
  await page.close();
});

test('코셀 복붙(TSV)·채우기 핸들·Delete', async () => {
  resetGrades();
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
  await page.goto(url + '/?sheet=grades'); await page.waitForSelector('.cs-cell'); await page.waitForTimeout(500);
  // B3에 3×1 붙여넣기
  await page.locator('.cs-cell[data-r="3"][data-c="2"]').first().click();
  await page.evaluate(() => {
    const dt = new DataTransfer(); dt.setData('text/plain', '70\t80\t90');
    document.querySelector('.cs-grid-host').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
  });
  await page.waitForTimeout(1200);
  assert.deepStrictEqual(SO.get(ws, 'grades', '성적!B3:D3').rows[0], ['70.0', '80.0', '90.0']);
  // E2 선택 → 채우기 핸들을 E4까지
  await page.locator('.cs-cell[data-r="2"][data-c="5"]').first().click();
  const fill = await page.locator('.cs-fill').boundingBox();
  const target = await page.locator('.cs-cell[data-r="4"][data-c="5"]').first().boundingBox();
  assert.ok(fill && target, '핸들·대상');
  await page.mouse.move(fill.x + 4, fill.y + 4); await page.mouse.down();
  await page.mouse.move(target.x + 10, target.y + 10, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(1300);
  const f = SO.get(ws, 'grades', '성적!E2:E4', { formulas: true }).rows;
  assert.deepStrictEqual(f, [['=AVERAGE(B2:D2)'], ['=AVERAGE(B3:D3)'], ['=AVERAGE(B4:D4)']]);
  assert.deepStrictEqual(SO.get(ws, 'grades', '성적!E3').rows[0], ['80.0']);
  // Delete
  await page.locator('.cs-cell[data-r="2"][data-c="2"]').first().click();
  await page.keyboard.press('Delete'); await page.waitForTimeout(1000);
  assert.strictEqual(SO.get(ws, 'grades', '성적!B2').rows[0][0], '');
  await page.close();
});

test('코셀 SSE: AI(API)가 고치면 화면이 따라온다 · 행 추가 반영', async () => {
  resetGrades();
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
  await page.goto(url + '/?sheet=grades'); await page.waitForSelector('.cs-cell'); await page.waitForTimeout(500);
  SO.setCells(ws, 'grades', '성적!C2', [['33']]);
  await page.waitForTimeout(2000);
  assert.strictEqual(await page.locator('.cs-cell[data-r="2"][data-c="3"]').first().textContent(), '33.0');
  SO.rowAdd(ws, 'grades', '성적', 2, 1);
  await page.waitForTimeout(2200);
  assert.ok((await page.locator('.cs-code').inputValue()).includes('   |    |    |    |    |'));
  assert.ok((await page.locator('.cs-cell[data-r="3"][data-c="5"]').first().textContent()).indexOf('.') > 0, '행 이동 후 수식 결과');
  await page.close();
});

test('코셀 시트 탭 전환', async () => {
  resetSurvey();
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
  await page.goto(url + '/?sheet=survey'); await page.waitForSelector('.cs-cell'); await page.waitForTimeout(600);
  assert.strictEqual(await page.locator('.cs-tab').count(), 2);
  assert.strictEqual(await page.locator('.cs-cell[data-r="2"][data-c="1"]').first().textContent(), '만족합니다');
  await page.locator('.cs-tab[data-sheet="원자료"]').click(); await page.waitForTimeout(400);
  assert.strictEqual(await page.locator('.cs-cell[data-r="2"][data-c="1"]').first().textContent(), '1');
  assert.ok(/원자료/.test(await page.locator('.cs-tab.on').textContent()));
  await page.close();
});

test('코셀 1만 행 가상 스크롤: DOM 크기·렌더 시간 측정', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1400, height: 900 } });
  const errs = []; consoleGuard(page, errs);
  const t0 = Date.now();
  await page.goto(url + '/?sheet=big'); await page.waitForSelector('.cs-cell[data-r="1"]', { timeout: 40000 }); await page.waitForTimeout(400);
  const loadMs = Date.now() - t0;
  const dom = await page.locator('.cs-cell').count();
  assert.ok(dom < 900, '보이는 셀만 DOM: ' + dom);
  const s1 = await page.evaluate(() => window.__csStats);
  let max = 0, last = 0;
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => { const b = document.querySelector('.cs-body'); b.scrollTop += 500; });
    await page.waitForTimeout(20);
    const st = await page.evaluate(() => window.__csStats);
    last = st.lastRenderMs; max = Math.max(max, last);
  }
  const s2 = await page.evaluate(() => window.__csStats);
  console.log(`      · 1만행 로드 ${loadMs}ms · 첫 렌더 ${s1.lastRenderMs}ms · 스크롤 렌더 최대 ${max}ms · DOM ${dom}개`);
  assert.ok(s2.renders >= 20, '스크롤마다 렌더 ' + s2.renders);
  assert.ok(max < 60, '스크롤 렌더 최대 ' + max);
  await page.screenshot({ path: path.join(SHOTS, '12-sheet-10000.png') });
  assert.deepStrictEqual(errs, []);
  await page.close();
});

test('코셀 인쇄/PDF: 값·서식이 표로 나오고 쪽이 생성된다', async () => {
  resetGrades();
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1200, height: 900 } });
  await page.goto(url + '/?sheet=grades&print=1'); await page.waitForSelector('.cs-print-table', { timeout: 15000 }); await page.waitForTimeout(700);
  const rep = await page.evaluate(() => window.__csReport);
  assert.ok(rep.rows >= 8 && rep.cols >= 5, JSON.stringify(rep));
  assert.ok((await page.locator('.cs-print-table').textContent()).includes('김민수'));
  const buf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const pages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  assert.ok(pages >= 1, 'PDF 쪽 ' + pages);
  fs.mkdirSync(path.join(ws.root, 'exports'), { recursive: true });
  fs.writeFileSync(path.join(ws.root, 'exports', 'sheet-print.pdf'), buf);
  await page.screenshot({ path: path.join(SHOTS, '13-sheet-print.png'), fullPage: true });
  await page.close();
});

test('코셀 단일 HTML(file://): 인터넷 없이 값이 보인다', async () => {
  resetGrades();
  const r = EXS.exportSingleHtml(ws, 'grades', path.join(ws.root, 'exports', 'sheet-single.html'));
  assert.deepStrictEqual(r.missing, []);
  const ctx = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage(); const errs = []; consoleGuard(page, errs);
  await page.goto('file://' + r.file); await page.waitForSelector('.cs-print-table', { timeout: 15000 }); await page.waitForTimeout(500);
  const text = await page.locator('.cs-print-table').textContent();
  assert.ok(/김민수/.test(text) && /85/.test(text), text.slice(0, 100));
  const v = await page.evaluate(() => window.__csView);
  assert.ok(v && v.cells > 20, JSON.stringify(v));
  assert.deepStrictEqual(errs, []);
  await ctx.close();
});

test('연동: 코글 <sheet src> 표 · 코드포인트 <chart src> 막대', async () => {
  resetGrades();
  fs.writeFileSync(ws.file('link-doc', 'kg'), '<doc title="연동" mode="flow"><section><h1>성적</h1><p>아래 표는 코셀에서 계산됩니다.</p><sheet src="grades.cs.html" range="성적!A1:D4" caption="표 1"/></section></doc>');
  fs.writeFileSync(ws.file('link-deck', 'tp'), '<deck title="차트" theme="tray-white"><slide layout="content"><h2>평균</h2><chart type="bar" title="과목별" src="grades.cs.html" data="성적!B1:D1,성적!B5:D5"/></slide></deck>');
  const pd = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1200, height: 900 } });
  await pd.goto(url + '/?doc=link-doc'); await pd.waitForSelector('.kg-page,.kg-flow', { timeout: 20000 }); await pd.waitForTimeout(900);
  const tableText = await pd.locator('.kg-table').first().textContent();
  assert.ok(/김민수/.test(tableText) && /85/.test(tableText), tableText.slice(0, 80));
  assert.ok(await pd.locator('.kg-table thead th').count() >= 4);
  await pd.screenshot({ path: path.join(SHOTS, '14-doc-sheet.png') });
  await pd.close();
  const pc = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1400, height: 900 } });
  await pc.goto(url + '/?deck=link-deck'); await pc.waitForTimeout(2500);
  const svgText = await pc.evaluate(() => [...document.querySelectorAll('svg')].map(s => s.textContent).join(' '));
  assert.ok(/80|85/.test(svgText) && /국어/.test(svgText), svgText.slice(0, 100));
  await pc.screenshot({ path: path.join(SHOTS, '15-deck-chart.png') });
  await pc.close();
});


test('코셀 PDF 내보내기(서버 인쇄 경로): 비어 있지 않은 PDF', async () => {
  resetGrades();
  const st = require(path.join(root, 'server/sheet-tools.js'));
  const out = path.join(ws.root, 'exports', 'sheet-cli.pdf');
  const r = await st.printPdf(ws, 'grades', { out });
  assert.strictEqual(r.ok, true);
  assert.ok(r.bytes > 20000, 'PDF 바이트 ' + r.bytes);
  assert.ok(r.pages >= 1, 'PDF 쪽 ' + r.pages);
  assert.ok(fs.existsSync(out));
});

test('코셀 열 너비 드래그·행/열 버튼·편집기 undo/redo·오류 설명', async () => {
  resetGrades();
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
  await page.goto(url + '/?sheet=grades'); await page.waitForSelector('.cs-cell'); await page.waitForTimeout(500);
  // 열 너비: B 열 헤더 오른쪽 경계를 +40px
  const handle = page.locator('.cs-ch[data-c="2"] .cs-col-resize').first();
  const hb = await handle.boundingBox();
  const beforeW = 80;
  await page.mouse.move(hb.x + 2, hb.y + 8); await page.mouse.down();
  await page.mouse.move(hb.x + 42, hb.y + 8, { steps: 5 }); await page.mouse.up();
  await page.waitForTimeout(1000);
  const src = await page.locator('.cs-code').inputValue();
  assert.ok(/<cols>[^<]*B:\d+/.test(src), src.slice(0, 300));
  const m = SO.build(SO.load(ws, 'grades').source, 'grades');
  assert.ok(m.book.sheets[0].colWidths[2] > beforeW + 10, 'B 너비 ' + m.book.sheets[0].colWidths[2]);
  // 행 추가 버튼 → 수식 참조 이동 → 편집기 undo/redo
  await page.locator('.cs-cell[data-r="3"][data-c="2"]').first().click();
  const rowsBefore = SO.outline(ws, 'grades').sheets[0].cells;
  await page.locator('.cs-btn', { hasText: '행+' }).first().click();
  await page.waitForTimeout(1200);
  assert.ok((await page.locator('.cs-code').inputValue()).split('\n').length > 28, '행 삽입');
  await page.keyboard.press('Control+z'); await page.waitForTimeout(1200);
  assert.ok(Math.abs((await page.locator('.cs-code').inputValue()).split('\n').length - 28) <= 1, 'undo');
  await page.keyboard.press('Control+y'); await page.waitForTimeout(1200);
  assert.ok((await page.locator('.cs-code').inputValue()).split('\n').length > 28, 'redo');
  // 오류 셀 설명
  SO.setCells(ws, 'grades', '성적!C2', [['=1/0']], { force: true });
  await page.waitForTimeout(2000);
  await page.locator('.cs-cell[data-r="2"][data-c="3"]').first().click();
  await page.waitForTimeout(400);
  assert.ok(/#DIV\/0!/.test(await page.locator('.cs-diag').textContent()), await page.locator('.cs-diag').textContent());
  await page.close();
});

// ═════════════════════ 발표자 뷰 · 발표 화면 깜빡임 · AI 대화창 ═════════════════════
const FLICK = `<deck title="깜빡임" theme="tray-white" transition="fade">
  <slide layout="title"><h1>1</h1><notes>첫 노트</notes></slide>
  <slide layout="title"><h1>2</h1><notes>둘째 노트</notes></slide>
  <slide layout="title"><h1>3</h1></slide>
  <slide layout="title"><h1>4</h1></slide>
</deck>`;
const ensureFlick = () => { const f = path.join(ws.root, 'flick.tp.html'); if (!fs.existsSync(f)) fs.writeFileSync(f, FLICK); };

// 스크린샷 픽셀 평균 밝기 (PNG 디코딩 라이브러리 없이 페이지 안에서 계산)
async function meanLuma(buf) {
  const page = await browser.newPage();
  try {
    const b64 = buf.toString('base64');
    const v = await page.evaluate(async (b64) => {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = 'data:image/png;base64,' + b64; });
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      return sum / (d.length / 4);
    }, b64);
    return v;
  } finally { await page.close(); }
}

test('발표 중: 슬라이드를 넘겨도 검은 프레임이 없다(픽셀 밝기)', async () => {
  ensureFlick();
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1280, height: 760 } });
  await page.goto(url + '/?deck=flick'); await page.waitForSelector('.thumb');
  await page.locator('button.primary', { hasText: '발표' }).first().click();
  await page.waitForSelector('.present-layer .tp-stage'); await page.waitForTimeout(700);
  const before = await meanLuma(await page.screenshot());
  assert.ok(before > 150, '시작 화면이 밝아야 함: ' + before.toFixed(1));
  // 전환 중 프레임을 여러 장 샘플링해 가장 어두운 순간을 본다
  let min = 255;
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('ArrowRight');
    for (let k = 0; k < 6; k++) { const l = await meanLuma(await page.screenshot()); if (l < min) min = l; }
  }
  assert.ok(min > 150, '전환 중 검은 프레임: min=' + min.toFixed(1));
  assert.strictEqual(await page.locator('.present-layer .slide.active').count(), 1);
  await page.close();
});

test('발표 중: AI/파일 갱신으로 모델이 다시 그려져도 화면이 꺼지지 않는다(더블 버퍼링)', async () => {
  ensureFlick();
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1280, height: 760 } });
  await page.goto(url + '/?deck=flick'); await page.waitForSelector('.thumb');
  await page.locator('button.primary', { hasText: '발표' }).first().click();
  await page.waitForSelector('.present-layer .tp-stage'); await page.waitForTimeout(600);
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(500);
  // 매 프레임 "화면에 켜져 있는 슬라이드 수" 를 기록
  await page.evaluate(() => {
    window.__frames = [];
    const tick = () => {
      const layer = document.querySelector('.present-layer');
      const c = layer && layer.querySelector('.tp-canvas');
      const n = c ? c.querySelectorAll(':scope > .slide.active').length : 0;
      window.__frames.push(n);
      if (window.__frames.length < 300) setTimeout(tick, 12);
    };
    tick();
  });
  const src = ops.readDeck(ws, 'flick').source;
  // 발표 도중 외부(AI)가 파일을 고친 상황: 내용이 바뀐 모델로 다시 그려진다
  ops.writeDeck(ws, 'flick', src.replace('<h1>2</h1>', '<h1>2 (AI 수정)</h1>'), { force: true });
  await page.waitForTimeout(1400);
  ops.writeDeck(ws, 'flick', src, { force: true });
  await page.waitForTimeout(1400);
  const frames = await page.evaluate(() => window.__frames);
  const dark = frames.filter(n => n === 0).length;
  assert.ok(frames.length > 30, '프레임 기록 ' + frames.length);
  assert.strictEqual(dark, 0, '슬라이드가 하나도 없는 프레임: ' + dark + ' / ' + frames.length);
  const l = await meanLuma(await page.screenshot());
  assert.ok(l > 150, '갱신 후 화면 밝기 ' + l.toFixed(1));
  await page.close();
});

test('발표자 뷰: 버튼 노출 · 새 창 · 현재/다음·노트·타이머·블랙/화이트·발표 화면과 동기화', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
  await page.goto(url + '/?deck=steps'); await page.waitForSelector('.thumb');
  assert.strictEqual(await page.locator('button.presenter-btn').count(), 1, '편집기 상단 발표자 뷰 버튼');
  await page.locator('button.primary', { hasText: '발표' }).first().click();
  await page.waitForSelector('.present-layer .tp-stage'); await page.waitForTimeout(500);
  // 발표 화면 툴바에도 발표자 뷰 버튼(monitor)
  assert.ok(await page.locator('.present-layer .tp-ui button[title*="발표자 뷰"]').count() >= 1);
  const [pop] = await Promise.all([page.context().waitForEvent('page', { timeout: 10000 }), page.keyboard.press('p')]);
  await pop.waitForSelector('.pv-notes', { timeout: 10000 });
  await pop.waitForFunction(() => /1\s*\/\s*3/.test(document.querySelector('.pv-info').textContent), null, { timeout: 8000 });
  await pop.waitForFunction(() => /노트 하나/.test(document.querySelector('.pv-notes').textContent), null, { timeout: 8000 });
  assert.ok(/노트 하나/.test(await pop.locator('.pv-notes').textContent()), '현재 슬라이드 노트');
  assert.ok((await pop.locator('.pv-next .slide').count()) >= 1, '다음 슬라이드 미리보기');
  assert.ok(/^\d\d:\d\d$/.test((await pop.locator('.pv-time').textContent()).trim()), '경과 타이머');
  assert.ok(/현재/.test(await pop.locator('.pv-clock').textContent()), '시계');
  // 블랙 / 화이트
  await pop.locator('.pv-ctl .btn', { hasText: '블랙' }).click(); await pop.waitForTimeout(350);
  assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.present-layer .tp-blackout')).display), 'block', '발표 화면 블랙아웃(동기화)');
  await pop.locator('.pv-ctl .btn', { hasText: '화이트' }).click(); await pop.waitForTimeout(350);
  assert.ok(await page.evaluate(() => document.querySelector('.present-layer .tp-blackout').classList.contains('white')), '화이트아웃');
  await pop.locator('.pv-ctl .btn', { hasText: '화이트' }).click(); await pop.waitForTimeout(250);
  // 다음 슬라이드 → 발표 화면이 따라온다(동기화). 이 덱은 클릭 단계가 3개라 4번 넘겨야 2장으로 간다.
  for (let i = 0; i < 4; i++) { await pop.locator('.pv-ctl .btn', { hasText: '다음' }).click(); await pop.waitForTimeout(350); }
  await pop.waitForTimeout(900);
  const activeIdx = await page.evaluate(() => {
    const s = [...document.querySelectorAll('.present-layer .tp-canvas > .slide')];
    const on = s.map((x, i) => x.classList.contains('active') ? i : -1).filter(i => i >= 0);
    return on[on.length - 1];
  });
  assert.strictEqual(activeIdx, 1, '발표 화면 슬라이드 인덱스 ' + activeIdx);
  await pop.waitForFunction(() => /2\s*\/\s*3/.test(document.querySelector('.pv-info').textContent), null, { timeout: 6000 });
  await pop.screenshot({ path: path.join(os.tmpdir(), 'presenter.png') });
  await pop.close(); await page.close();
});

test('AI 대화창: 상태 배지 · 자동 연결 · 대화 · 문서 자동 반영', async () => {
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-stub-'));
  const stub = path.join(stubDir, 'claude-stub.js');
  fs.writeFileSync(stub, `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
fs.writeFileSync('prompt.txt', argv.find(a => a.length > 40) || '');
console.log('완료: 슬라이드를 고쳤습니다.');
`, 'utf8'); fs.chmodSync(stub, 0o755);
  const old = process.env.TRAY_CLI_BIN_CLAUDE;
  process.env.TRAY_CLI_BIN_CLAUDE = stub;
  try {
    const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
    await page.goto(url + '/?deck=steps'); await page.waitForSelector('.thumb');
    assert.strictEqual(await page.locator('.tray-chat-fab').count(), 1, '대화창 열기 버튼');
    await page.locator('.tray-chat-fab').click();
    await page.waitForSelector('.tray-chat.open');
    await page.waitForFunction(() => /연결|감지|준비/.test(document.querySelector('.tc-badge').textContent), null, { timeout: 8000 });
    assert.ok(/연결|감지|준비/.test(await page.locator('.tc-badge').textContent()), await page.locator('.tc-badge').textContent());
    // 선택 목록: 공식 CLI 가 첫 번째(선택됨)이고, 무료 로컬·API 키 AI 도 함께 보인다
    const firstOpt = await page.locator('.tc-sel option').first().textContent();
    assert.match(firstOpt, /CLI/, 'CLI 가 기본 선택: ' + firstOpt);
    assert.ok(await page.locator('.tc-sel option').count() >= 6, '무료 AI·API 키 AI 선택지');
    await page.locator('.tc-input').fill('2번 슬라이드를 더 임팩트 있게 고쳐 줘');
    await page.locator('.tc-btn.primary').click();
    await page.waitForFunction(() => /완료/.test(document.querySelector('.tc-list').textContent), null, { timeout: 20000 });
    assert.ok(/완료/.test(await page.locator('.tc-list').textContent()));
    assert.ok(fs.existsSync(path.join(ws.root, 'prompt.txt')), '작업 폴더에서 실행');
    const prompt = fs.readFileSync(path.join(ws.root, 'prompt.txt'), 'utf8');
    assert.ok(prompt.includes('steps.tp.html'), '현재 파일 컨텍스트');
    await page.screenshot({ path: path.join(os.tmpdir(), 'chat.png') });
    await page.close();
  } finally {
    if (old == null) delete process.env.TRAY_CLI_BIN_CLAUDE; else process.env.TRAY_CLI_BIN_CLAUDE = old;
    for (const f of ['prompt.txt', 'ai-touched.txt']) { try { fs.unlinkSync(path.join(ws.root, f)); } catch (e) {} }
  }
});

test('AI 대화창: AI 가 없어도 깨지지 않고 연결 가이드로 안내한다', async () => {
  const saved = {};
  for (const k of ['TRAY_CLI_BIN_CLAUDE', 'TRAY_CLI_BIN_CODEX', 'TRAY_CLI_BIN_GEMINI']) { saved[k] = process.env[k]; delete process.env[k]; }
  const oldPath = process.env.PATH;
  process.env.PATH = '';   // CLI 도, 로컬 AI 도 없는 상황
  try {
    const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1200, height: 800 } });
    await page.goto(url + '/?doc=sample-report'); await page.waitForSelector('.tray-chat-fab', { timeout: 8000 });
    await page.locator('.tray-chat-fab').click();
    await page.waitForFunction(() => /AI 연결 필요|연결/.test(document.querySelector('.tc-badge').textContent), null, { timeout: 8000 });
    assert.match(await page.locator('.tc-hint').textContent(), /AI 연결 가이드|연결되지 않았습니다/);
    // 연결이 없어도 보내기는 안내 카드로 이어진다
    await page.locator('.tc-input').fill('안녕');
    await page.locator('.tc-input').press('Enter');
    await page.waitForTimeout(600);
    assert.match(await page.locator('.tc-list').textContent(), /AI 를 먼저 연결해 주세요|연결/);
    // 안내 카드의 버튼 → AI 연결 가이드(무료 로컬 + API 키 제공자 카드)
    await page.locator('.tc-list .tc-btn.primary').click();
    await page.waitForSelector('#tray-ai-guide', { timeout: 8000 });
    assert.ok(await page.locator('#tray-ai-guide .ag-card').count() >= 6, '제공자 카드');
    assert.ok(await page.locator('#tray-ai-guide [data-provider="ollama"]').count() === 1, '무료 로컬 AI');
    assert.ok(await page.locator('#tray-ai-guide [data-provider="openai"]').count() === 1, 'API 키 AI');
    await page.close();
  } finally {
    process.env.PATH = oldPath;
    for (const k in saved) if (saved[k] != null) process.env[k] = saved[k];
  }
});

// ───────────────── 영상: TRAY Cut 통합 ─────────────────
const SHOT_DIR = process.env.TRAY_SHOT_DIR || os.tmpdir();
const waitFrame = async (page, re, ms) => {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 20000)) {
    const f = page.frames().find(x => re.test(x.url()));
    if (f) return f;
    await sleep(120);
  }
  throw new Error('iframe 을 찾지 못했습니다: ' + page.frames().map(f => f.url()).join(' | '));
};

test('영상: 시작 화면 카드 → 앱 안 TRAY Cut 편집기가 실제로 뜬다(iframe)', async () => {
  const mk = await fetch(url + '/api/cut/new', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '브라우저 영상' }) });
  assert.strictEqual(mk.status, 200, await mk.text());
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1500, height: 900 } });
  const errs = []; consoleGuard(page, errs);
  await page.goto(url + '/');
  await page.waitForSelector('.home-card');
  assert.strictEqual(await page.locator('.home-card').count(), 4, '시작 화면 카드 4개');
  assert.ok((await page.locator('.home-card h2').allTextContents()).some(t => /영상/.test(t)), '영상 카드');
  await page.locator('.home-card[data-kind="cut"]').click();
  await page.waitForURL(/\?cut=/, { timeout: 10000 });
  // Office 화면 안의 Cut iframe
  const frame = await waitFrame(page, /\/cut\//);
  await frame.waitForSelector('#project', { timeout: 20000 });
  assert.strictEqual(await frame.locator('#project').inputValue(), '브라우저 영상');
  // v2 는 코드가 접이식 서랍(#code-drawer)이다 — 열어서 프로젝트 소스를 확인한다
  await frame.locator('#btn-code').click();
  await frame.waitForFunction(() => { const el = document.getElementById('code'); return el && el.textContent.includes('<cut'); }, null, { timeout: 10000 });
  await frame.locator('#code-close').click(); await sleep(200);
  // 편집기 상단: 영상 로고·선택·상태·ffmpeg 표시
  assert.strictEqual(await page.locator('.cut-editor .logo').textContent(), '영상');
  assert.match(await page.locator('.cut-editor .pill').first().textContent(), /ffmpeg|없음/);
  await page.screenshot({ path: path.join(SHOT_DIR, 'office-cut-editor.png') });
  assert.deepStrictEqual(errs, []);
  await page.close();
});

test('영상: 프로젝트가 없으면 빈 화면 안내가 보인다(iframe 에 가리지 않음)', async () => {
  // 앞 테스트가 만든 프로젝트를 지우고 확인
  const d = await fetch(url + '/api/cut/list').then(r => r.json());
  for (const v of d.videos) await fetch(url + '/api/cut/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: v.name }) });
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1280, height: 840 } });
  await page.goto(url + '/?cut=');
  const empty = page.locator('.cut-empty');
  await empty.waitFor({ state: 'visible', timeout: 8000 });
  assert.ok((await empty.textContent()).includes('영상 프로젝트가 없습니다'));
  assert.strictEqual(await page.locator('.cut-frame').isVisible(), false, '빈 화면에서는 iframe 이 가리지 않는다');
  assert.strictEqual(await page.locator('.cut-loading').isVisible(), false);
  await page.close();
});

test('영상: /cut/ 화면은 Office 출처이고, 새 프로젝트 만들 수 있다(모달)', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1400, height: 900 } });
  const errs = []; consoleGuard(page, errs);
  await page.goto(url + '/?cut=');
  await page.waitForSelector('.cut-editor');
  await page.locator('.cut-editor .btn.icon').first().click(); // ＋
  await page.waitForSelector('.cut-dialog .ce-input');
  await page.locator('.cut-dialog .ce-input').fill('새로 만든 영상');
  await page.locator('.cut-dialog .btn.primary').click();
  await page.waitForFunction(() => /[?&]cut=..+/.test(location.search), null, { timeout: 10000 });
  assert.ok(decodeURIComponent(page.url()).includes('새로 만든 영상'));
  const frame = await waitFrame(page, /\/cut\/\?p=/);
  await frame.waitForSelector('#project', { timeout: 20000 });
  assert.strictEqual(await frame.locator('#project').inputValue(), '새로 만든 영상');
  assert.deepStrictEqual(errs, []);
  await page.close();
});

// ───────────────── 접근(빈 작업 폴더) · AI 연결 가이드 · 튜토리얼 ─────────────────
test('접근: 문서·시트가 없어도 시작 화면 카드로 들어가 템플릿으로 새로 만든다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-empty-'));
  const s2 = createServer({ workspace: new ops.Workspace(dir) });
  const u2 = (await s2.listen(0)).url;
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1400, height: 900 } });
  const errs = []; consoleGuard(page, errs);
  try {
    await page.goto(u2 + '/?tour=0');
    await page.waitForSelector('.home-card');
    // 목록이 비어 있어도 카드는 새로 만들 수 있는 화면으로 연결된다(예전에는 href="#" 라 아무 일도 없었다)
    assert.deepStrictEqual(await page.$$eval('.home-card', els => els.map(e => e.getAttribute('href'))),
      ['/?deck=', '/?doc=', '/?sheet=', '/?cut='], '카드 링크');

    // 코글
    await page.locator('.home-card').nth(1).click();
    await page.waitForURL(/\?doc=/); await page.waitForSelector('.ou-empty');
    assert.match(await page.locator('.ou-empty h2').textContent(), /문서가 없습니다/);
    await page.locator('.ou-empty-card').first().click();
    await page.waitForSelector('.kg-page', { timeout: 20000 });
    assert.ok(fs.existsSync(path.join(dir, '보고서.kg.html')), '보고서.kg.html 생성');

    // 코셀
    await page.goto(u2 + '/?tour=0'); await page.waitForSelector('.home-card');
    await page.locator('.home-card').nth(2).click();
    await page.waitForURL(/\?sheet=/); await page.waitForSelector('.ou-empty');
    await page.locator('.ou-empty-card').first().click();
    await page.waitForSelector('.cs-cell', { timeout: 20000 });
    assert.ok(fs.existsSync(path.join(dir, '예산.cs.html')), '예산.cs.html 생성');

    // 코드포인트 — /?deck= 은 시작 화면이 아니라 편집기를 연다
    await page.goto(u2 + '/?deck=&tour=0');
    await page.waitForSelector('.editor .ou-empty', { timeout: 10000 });
    await page.locator('.ou-empty-card').first().click();
    await page.waitForSelector('.thumb', { timeout: 15000 });
    assert.strictEqual(fs.readdirSync(dir).filter(f => f.endsWith('.tp.html')).length, 1, '발표 파일 1개');
    assert.deepStrictEqual(errs, []);
  } finally { await page.close(); await s2.close(); }
});

test('AI 연결 가이드: 무료 로컬·API 키 카드 · 연결 테스트 안내 · ?ai=1 로 바로 열기', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1280, height: 900 } });
  const errs = []; consoleGuard(page, errs);
  try {
    await page.goto(url + '/?ai=1&tour=0');
    await page.waitForSelector('#tray-ai-guide', { timeout: 10000 });
    assert.ok(await page.locator('#tray-ai-guide .ag-card').count() >= 6, '제공자 카드 6종 이상');
    for (const id of ['ollama', 'lmstudio', 'openai', 'anthropic', 'gemini']) {
      assert.strictEqual(await page.locator(`#tray-ai-guide [data-provider="${id}"]`).count(), 1, id + ' 카드');
    }
    // 꺼져 있는 로컬 서버는 이유와 해결책을 보여 준다
    await page.locator('#tray-ai-guide [data-provider="ollama"] .ag-btn').first().click();
    await page.waitForFunction(() => /연결 실패|연결됨|실행|ECONNREFUSED|응답/.test(document.querySelector('#tray-ai-guide [data-provider="ollama"] .ag-result').textContent), null, { timeout: 15000 });
    const res = await page.locator('#tray-ai-guide [data-provider="ollama"] .ag-result').textContent();
    assert.match(res, /연결|실행|응답|ECONNREFUSED/, res);
    await page.locator('#tray-ai-guide .ag-x').click();
    assert.strictEqual(await page.locator('#tray-ai-guide').count(), 0, '닫기');
    assert.deepStrictEqual(errs, []);
  } finally { await page.close(); }
});

test('튜토리얼: 첫 실행에 뜨고, 건너뛰기 뒤 도움말 버튼으로 다시 시작된다', async () => {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1280, height: 860 } });
  const errs = []; consoleGuard(page, errs);
  try {
    await page.goto(url + '/');
    await page.waitForSelector('.tour-card', { timeout: 10000 });
    assert.strictEqual(await page.locator('.tour-root').isVisible(), true);
    const first = await page.locator('.tour-card h3').textContent();
    assert.ok(first.length > 0);
    await page.locator('.tour-btn.primary').click();          // 다음
    await page.waitForTimeout(400);
    assert.match(await page.locator('.tour-step').textContent(), /^2 \/ /);
    await page.keyboard.press('Escape');                       // 건너뛰기
    await page.waitForTimeout(300);
    assert.strictEqual(await page.locator('.tour-root').isVisible(), false);
    // 도움말 버튼 → 튜토리얼 목록 → 다시 시작
    await page.locator('.tour-help').click();
    await page.waitForSelector('.tour-menu:not([hidden])');
    assert.ok(await page.locator('.tour-mi').count() >= 6, '화면별 튜토리얼 + AI 연결 가이드');
    await page.locator('.tour-mi').first().click();
    await page.waitForTimeout(600);
    assert.strictEqual(await page.locator('.tour-root').isVisible(), true);
    assert.deepStrictEqual(errs, []);
  } finally { await page.close(); }
});

(async () => {
  ws = new ops.Workspace(fs.mkdtempSync(path.join(os.tmpdir(), 'tray-bt-'))); fs.writeFileSync(path.join(ws.root, 'steps.tp.html'), STEPS);
  fs.copyFileSync(path.join(root, 'workspace-template/sample-report.kg.html'), path.join(ws.root, 'sample-report.kg.html'));
  fs.cpSync(path.join(root, 'workspace-template/images'), path.join(ws.root, 'images'), { recursive: true });
  fs.mkdirSync(path.join(ws.root, 'exports'), { recursive: true });
  // 코셀 테스트 자료
  SO.newSheet(ws, 'grades', { template: 'grades' });
  SO.newSheet(ws, 'survey', { template: 'survey' });
  const bigRows = [];
  for (let i = 1; i <= 10000; i++) bigRows.push(i === 1 ? 'h1 | h2 | h3 | h4 | h5 | h6 | h7 | h8 | h9 | h10' : `${i} | ${i * 2} | ${i * 3} | 4 | 5 | 6 | 7 | 8 | 9 | 10`);
  SO.newSheet(ws, 'big', { source: `<book title="1만행"><sheet name="big"><grid at="A1" sep="|">\n${bigRows.join('\n')}\n</grid></sheet></book>` });
  srv = createServer({ workspace: ws }); url = (await srv.listen(0)).url;
  browser = await chromium.launch();
  let pass = 0, fail = 0;
  const only = process.env.TRAY_TEST ? new RegExp(process.env.TRAY_TEST) : null;
  for (const t of queue) {
    if (only && !only.test(t.n)) continue;
    try { await t.f(); pass++; console.log('  ✓ ' + t.n); } catch (e) { fail++; console.log('  ✗ ' + t.n + '\n      ' + String(e && e.message || e).split('\n').join('\n      ')); }
  }
  await browser.close(); await srv.close();
  console.log(`\n${pass}개 통과, ${fail}개 실패`); process.exit(fail ? 1 : 0);
})();
