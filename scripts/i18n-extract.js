#!/usr/bin/env node
/*
 * i18n extract — lists Korean UI strings that the English dictionary does not cover yet.
 * Usage: NODE_PATH=<playwright node_modules> node scripts/i18n-extract.js [--out file.json]
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { chromium } = require('playwright');
const { createServer } = require(path.join(ROOT, 'server/server.js'));
const ops = require(path.join(ROOT, 'server/ops.js'));
const cutOps = require(path.join(ROOT, 'server/cut-ops.js'));

const OUT = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : '/tmp/i18n-strings.json';

function makeWorkspace() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-i18n-'));
  for (const f of fs.readdirSync(path.join(ROOT, 'workspace-template'))) {
    const s = path.join(ROOT, 'workspace-template', f);
    if (fs.statSync(s).isDirectory()) { fs.cpSync(s, path.join(d, f), { recursive: true }); continue; }
    fs.copyFileSync(s, path.join(d, f));
  }
  return d;
}

(async () => {
  const dir = makeWorkspace();
  const ws = new ops.Workspace(dir);
  try { cutOps.newCut(ws, 'Sample video', {}); } catch (e) { /* exists */ }
  const srv = createServer({ workspace: ws });
  const { url } = await srv.listen(0);
  const browser = await chromium.launch();
  const seen = new Map(); // string -> screens

  async function withPage(label, href, fn) {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 940 }, locale: 'en-US' });
    const page = await ctx.newPage();
    page.on('pageerror', e => console.log('  pageerror[' + label + ']', e.message));
    try {
      await page.goto(url + href, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(800);
      const list = await page.evaluate(() => (window.TRAY_I18N ? window.TRAY_I18N.scan(document.body) : null));
      const deepList = await page.evaluate(() => (window.TRAY_I18N ? window.TRAY_I18N.deep() : []));
      for (const d of deepList) { if (!seen.has('\u0000' + d.s)) seen.set('\u0000' + d.s, d.p); }
      if (list === null) console.log('  no i18n on', label);
      const add = (arr, at) => { for (const s of arr || []) { if (!seen.has(s)) seen.set(s, []); if (!seen.get(s).includes(at)) seen.get(s).push(at); } };
      add(list, label);
      if (fn) {
        const more = await fn(page);
        for (const [k, v] of Object.entries(more || {})) add(v, label + ':' + k);
      }
      console.log(label, (list || []).length);
    } catch (e) {
      console.log('  fail[' + label + ']', e.message.split('\n')[0]);
    } finally {
      await ctx.close().catch(() => {});
    }
  }
  const scan = page => page.evaluate(() => window.TRAY_I18N.scan(document.body));
  const deep = page => page.evaluate(() => {
    const SKIP = window.TRAY_I18N.skipSelector;
    const out = new Map();
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const s = n.nodeValue.trim();
      if (!/[가-힣]/.test(s) || (n.parentElement && n.parentElement.closest(SKIP))) continue;
      let el = n.parentElement, chain = [];
      for (let i = 0; i < 3 && el; i++) { chain.push(el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '')); el = el.parentElement; }
      out.set(s, chain.join(' < '));
    }
    return [...out.entries()].map(([s, p]) => ({ s, p }));
  });
  const scanWin = win => win.page ? win.page.evaluate(() => window.TRAY_I18N.scan(document.body)) : [];

  await withPage('home', '/', async page => {
    await page.locator('.i18n-gear').first().click().catch(() => {});
    await page.waitForTimeout(250);
    return { settings: await scan(page) };
  });

  await withPage('deck', '/?deck=demo', async page => {
    const out = {};
    await page.locator('button.btn', { hasText: 'AI 연결' }).first().click().catch(() => {});
    await page.waitForTimeout(300); out.ai = await scan(page);
    await page.keyboard.press('Escape'); await page.waitForTimeout(150);
    await page.locator('button.btn', { hasText: '내보내기' }).first().click().catch(() => {});
    await page.waitForTimeout(250); out.menu = await scan(page);
    await page.mouse.click(4, 4); await page.waitForTimeout(150);
    await page.locator('.chat-fab, .chat-toggle, .chat-btn, #chat-toggle').first().click().catch(() => {});
    await page.waitForTimeout(400); out.chat = await scan(page);
    await page.keyboard.press('Escape'); await page.waitForTimeout(150);
    await page.locator('button.btn.primary', { hasText: '발표' }).first().click().catch(() => {});
    await page.waitForTimeout(900); out.present = await scan(page);
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    // presenter view in a popup
    const [pop] = await Promise.all([
      page.context().waitForEvent('page', { timeout: 3000 }).catch(() => null),
      page.locator('button.presenter-btn').first().click().catch(() => {}),
    ]);
    if (pop) { await pop.waitForTimeout(1000); out.presenter = await pop.evaluate(() => window.TRAY_I18N.scan(document.body)); await pop.close().catch(() => {}); }
    return out;
  });

  await withPage('doc', '/?doc=sample-report', async page => {
    const out = {};
    await page.locator('button.btn', { hasText: 'AI 연결' }).first().click().catch(() => {});
    await page.waitForTimeout(300); out.ai = await scan(page);
    await page.keyboard.press('Escape'); await page.waitForTimeout(150);
    await page.locator('button.btn', { hasText: '내보내기' }).first().click().catch(() => {});
    await page.waitForTimeout(250); out.menu = await scan(page);
    await page.mouse.click(4, 4); await page.waitForTimeout(150);
    await page.locator('.topbar .btn.icon').first().click().catch(() => {});
    await page.waitForTimeout(500); out.newDoc = await scan(page);
    return out;
  });

  await withPage('sheet', '/?sheet=sample-sheet', async page => {
    const out = {};
    await page.locator('button.btn', { hasText: 'AI 연결' }).first().click().catch(() => {});
    await page.waitForTimeout(300); out.ai = await scan(page);
    await page.keyboard.press('Escape'); await page.waitForTimeout(150);
    await page.locator('button.btn', { hasText: '내보내기' }).first().click().catch(() => {});
    await page.waitForTimeout(250); out.menu = await scan(page);
    await page.mouse.click(4, 4); await page.waitForTimeout(150);
    await page.locator('.cs-tab-add').first().click().catch(() => {});
    await page.waitForTimeout(400); out.addSheet = await scan(page);
    return out;
  });

  await withPage('cut', '/?cut=Sample%20video', async page => {
    await page.waitForTimeout(2500);
    const out = {};
    await page.locator('.cut-editor .btn.icon').first().click().catch(() => {});
    await page.waitForTimeout(500); out.newProject = await scan(page);
    return out;
  });

  await browser.close();
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });

  const out = [...seen.entries()].filter(([s]) => !s.startsWith('\u0000')).map(([s, screens]) => ({ s, screens })).sort((a, b) => a.s.localeCompare(b.s));
  const paths = Object.fromEntries([...seen.entries()].filter(([s]) => s.startsWith('\u0000')).map(([s, p]) => [s.slice(1), p]));
  fs.writeFileSync(OUT, JSON.stringify({ strings: out, paths }, null, 1));
  console.log('\n' + out.length + ' unique strings → ' + OUT);
  for (const o of out) console.log(JSON.stringify(o.s) + '   [' + o.screens.join(',') + ']');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
