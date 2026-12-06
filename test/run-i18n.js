#!/usr/bin/env node
/*
 * i18n tests — language detection, the settings switch, persistence, and a clean English UI.
 * Run: NODE_PATH=$(npm root -g) node test/run-i18n.js
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');
const { createServer } = require(path.join(__dirname, '../server/server.js'));
const ops = require(path.join(__dirname, '../server/ops.js'));

let failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + e.message); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-i18n-test-'));
  for (const f of ['welcome-en.tp.html', 'sample-report-en.kg.html']) fs.copyFileSync(path.join(__dirname, '../workspace-template', f), path.join(dir, f));
  const srv = createServer({ workspace: new ops.Workspace(dir) });
  const { url } = await srv.listen(0);
  const browser = await chromium.launch();

  const open = async (locale, href) => {
    const ctx = await browser.newContext({ locale, viewport: { width: 1400, height: 860 } });
    const page = await ctx.newPage();
    await page.goto(url + (href || '/'), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);
    return { ctx, page };
  };

  await test('영어 로케일: 시작 화면이 영어로 나온다', async () => {
    const { ctx, page } = await open('en-US');
    assert.strictEqual(await page.evaluate(() => window.TRAY_I18N.lang), 'en');
    const body = await page.locator('body').innerText();
    assert.ok(/Slides \(\.tp\)/.test(body), body.slice(0, 120));
    assert.ok(/AI writes the code/.test(body));
    assert.deepStrictEqual(await page.evaluate(() => window.TRAY_I18N.scan(document.body)), []);
    await ctx.close();
  });

  await test('영어 UI: 편집기·발표자 뷰 툴바가 영어이고 미번역 문자열이 없다', async () => {
    const { ctx, page } = await open('en-US', '/?deck=welcome-en');
    assert.ok(/No problems/.test(await page.locator('.badge-ok').first().textContent()));
    assert.ok(/Presenter view/.test(await page.locator('.presenter-btn').textContent()));
    assert.deepStrictEqual(await page.evaluate(() => window.TRAY_I18N.scan(document.body)), []);
    const pv = await ctx.newPage();
    await pv.goto(url + '/?view=presenter&deck=welcome-en');
    await pv.waitForTimeout(1200);
    assert.ok(/Presenter notes/.test(await pv.locator('.pv-nh').textContent()));
    assert.deepStrictEqual(await pv.evaluate(() => window.TRAY_I18N.scan(document.body)), []);
    await ctx.close();
  });

  await test('한국어 로케일: 기본이 한국어다', async () => {
    const { ctx, page } = await open('ko-KR');
    assert.strictEqual(await page.evaluate(() => window.TRAY_I18N.lang), 'ko');
    assert.ok(/발표 \(\.tp\)/.test(await page.locator('body').innerText()));
    await ctx.close();
  });

  await test('그 밖의 로케일(일본어)은 영어로 떨어진다', async () => {
    const { ctx, page } = await open('ja-JP');
    assert.strictEqual(await page.evaluate(() => window.TRAY_I18N.lang), 'en');
    await ctx.close();
  });

  await test('설정에서 한국어를 고르면 저장되고 새로 고침 뒤에도 유지된다', async () => {
    const { ctx, page } = await open('en-US');
    await page.locator('.i18n-gear').first().click();
    await page.waitForSelector('.i18n-opt');
    await page.locator('.i18n-opt', { hasText: '한국어' }).click();
    await page.waitForTimeout(900);
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('tray-office.lang')), 'ko');
    assert.ok(/발표 \(\.tp\)/.test(await page.locator('body').innerText()));
    await page.reload(); await page.waitForTimeout(800);
    assert.strictEqual(await page.evaluate(() => window.TRAY_I18N.lang), 'ko');
    // and back to English
    await page.locator('.i18n-gear').first().click();
    await page.locator('.i18n-opt', { hasText: 'English' }).click();
    await page.waitForTimeout(900);
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('tray-office.lang')), 'en');
    await ctx.close();
  });

  await test('영어 문서: 자동 목차·표지 라벨이 문서 언어(en)를 따른다', async () => {
    const { ctx, page } = await open('en-US', '/?doc=sample-report-en');
    await page.waitForTimeout(1200);
    const pages = await page.locator('.kg-preview').innerText();
    assert.ok(/Contents/.test(pages), 'TOC title');
    assert.ok(/Author/.test(pages) && /Date/.test(pages), 'cover labels');
    assert.ok(!/목차|작성자|날짜/.test(pages), 'no Korean generated labels');
    await ctx.close();
  });

  await browser.close();
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `\n${failed}개 실패` : '\n6개 통과, 0개 실패');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
