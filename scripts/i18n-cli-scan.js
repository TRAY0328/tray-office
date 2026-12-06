#!/usr/bin/env node
/*
 * i18n scan — terminal and MCP layer.
 *
 * Runs the CLI and the MCP server in English mode against a workspace that holds only
 * English sample documents, and reports every line of output that still contains Korean.
 * A Korean line here is a string the English dictionary (ui/i18n/cli.en.json) does not cover.
 *
 * Usage:
 *   node scripts/i18n-cli-scan.js          # human summary, exit 1 when Korean is left
 *   require('./scripts/i18n-cli-scan').scan()   # { total, cases: [...] } for the report JSON
 *
 * Two cases prove the language switch itself:
 *   TRAY_LANG=ko   → the output must be Korean (the source language still works)
 *   --lang en      → wins over TRAY_LANG=ko (explicit beats environment)
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin/tray-point.js');
const HANGUL = /[\uAC00-\uD7A3]/;

const ENV_EN = { LANG: 'en_US.UTF-8', LC_ALL: '', LANGUAGE: '', TRAY_LANG: '', TRAY_OFFICE_LANG: '' };
const ENV_KO = { LANG: 'ko_KR.UTF-8', TRAY_LANG: 'ko' };

function hangulLines(text) {
  return String(text || '').split('\n').filter(line => HANGUL.test(line)).map(line => line.trim());
}

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-i18n-cli-'));
  const tpl = path.join(ROOT, 'workspace-template');
  for (const f of fs.readdirSync(tpl)) if (/-en\.(tp|kg|cs)\.html$/.test(f)) fs.copyFileSync(path.join(tpl, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'broken.tp.html'), [
    '<deck theme="nope" title="Broken deck">',
    '  <slide layout="zzz" anim="bounce">',
    '    <h1>Broken slide</h1>',
    '    <foo bar="1">text</foo>',
    '    <img src="missing.png"/>',
    '    <chart values="1,x,3"/>',
    '    <quiz><opt>only one</opt></quiz>',
    '  </slide>',
    '  <slide>',
    '</deck>',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'broken.kg.html'), [
    '<doc title="Broken document" numbering="chapter">',
    '  <cover><title>Broken document</title></cover>',
    '  <section><h1>Intro</h1>',
    '    <p>Spotted {{missingvar}} here.</p>',
    '    <img src="missing.png"/>',
    '    <unknown>tag</unknown>',
    '    <table><td>cell without a row</td></table>',
    '    <xref to="nowhere"/>',
    '  </section>',
    '</doc>',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'broken.cs.html'), [
    '<book title="Broken sheet">',
    '  <sheet name="Ledger 2026">',
    '    <grid at="A1" sep="|">',
    '      Item|Amount',
    '      Coffee|3',
    '      Tea|',
    '    </grid>',
    '    <format range="D1:D4" type="nope"/>',
    '    <chart data="Ledger 2026!Z1:Z2"/>',
    '    <name id="total!" ref="B2"/>',
    '  </sheet>',
    '  <sheet name="Ledger 2026"><grid at="A1" sep="|">again</grid></sheet>',
    '</book>',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'english.kg.html'), [
    '<doc title="Design notes" numbering="decimal" lang="en">',
    '  <cover><title>Design notes</title><author>Team</author></cover>',
    '  <section id="s1">',
    '    <h1>Background</h1>',
    '    <p>This document collects the decisions made during the quarter.</p>',
    '  </section>',
    '  <section id="s2">',
    '    <h1>Results</h1>',
    '    <h2>Numbers</h2>',
    '    <table><tr><th>Item</th><th>Value</th></tr><tr><td>Coffee</td><td>3</td></tr></table>',
    '    <p>See <xref to="s1">the background</xref> for context.</p>',
    '  </section>',
    '</doc>',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'broken.cut.html'), [
    '<cut title="Broken video" size="1920x1080" fps="30">',
    '  <timeline>',
    '    <track id="V1" type="video">',
    '      <clip src="zzz"/>',
    '      <title at="1" dur="2">Title on a video track</title>',
    '    </track>',
    '  </timeline>',
    '  <output file="out/broken.mp4"/>',
    '</cut>',
  ].join('\n'));
  // A slide that really overflows, so the layout hints (rendered by a browser) are reached too.
  const items = Array.from({ length: 60 }, (_, i) => '    <li>Item ' + i + ' with a fairly long line of text that keeps going to fill space</li>').join('\n');
  fs.writeFileSync(path.join(dir, 'overflow.tp.html'), [
    '<deck title="Overflow test" theme="tray-white">',
    '  <slide layout="content"><h2>Too much</h2>',
    '    <ul>',
    items,
    '    </ul>',
    '    <p>Tail paragraph that ends up in the footer area</p>',
    '  </slide>',
    '</deck>',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'data.csv'), 'Item,Amount\nCoffee,3\nTea,4\n');
  return dir;
}

function runCli(dir, args, env, input) {
  // A copy of the environment with the language variables we set, and nothing inherited
  // that could flip the language behind the test.
  const e = Object.assign({}, process.env);
  for (const k of ['LANG', 'LC_ALL', 'LANGUAGE', 'TRAY_LANG', 'TRAY_OFFICE_LANG']) delete e[k];
  const r = spawnSync(process.execPath, [CLI, ...args, '--root', dir], {
    encoding: 'utf8', input: input || undefined, env: Object.assign(e, env || {}), timeout: 120000,
  });
  return { out: (r.stdout || '') + (r.stderr || ''), status: r.status };
}

// ─────────────────────────────── MCP ───────────────────────────────
function runMcp(dir, extraEnv) {
  return new Promise(resolve => {
    const e = Object.assign({}, process.env);
    for (const k of ['LANG', 'LC_ALL', 'LANGUAGE', 'TRAY_LANG', 'TRAY_OFFICE_LANG']) delete e[k];
    const child = spawn(process.execPath, [CLI, 'mcp', '--root', dir], { stdio: ['pipe', 'pipe', 'pipe'], env: Object.assign(e, ENV_EN, extraEnv || {}) });
    let buf = '', err = '';
    const waiters = new Map();
    child.stderr.on('data', d => { err += d; });
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let msg; try { msg = JSON.parse(line); } catch (e2) { continue; }
        if (waiters.has(msg.id)) { waiters.get(msg.id)(msg); waiters.delete(msg.id); }
      }
    });
    let id = 0;
    const rpc = (method, params) => new Promise(res => { const n = ++id; waiters.set(n, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
    const parts = [];
    (async () => {
      const init = await rpc('initialize', { protocolVersion: '2024-11-05' });
      parts.push(JSON.stringify(init.result));
      const tools = await rpc('tools/list', {});
      parts.push(JSON.stringify(tools.result));
      const call = async (name, args) => {
        const r = await rpc('tools/call', { name, arguments: args });
        parts.push(JSON.stringify(r.result));
      };
      for (const [name, args] of [
        ['list_decks', {}], ['outline', { deck: 'welcome-en' }], ['validate_deck', { deck: 'broken' }],
        ['validate_deck', { deck: 'nope' }], ['doc_outline', { name: 'sample-report-en' }],
        ['doc_validate', { name: 'broken-doc' }], ['doc_list', {}],
        ['sheet_outline', { name: 'sample-budget-en' }], ['sheet_validate', { name: 'broken-sheet' }],
        ['sheet_check', { name: 'broken-sheet' }], ['sheet_get', { name: 'sample-budget-en', ref: 'Budget!A1:C3' }],
        ['sheet_validate', { name: 'nope' }], ['video_list', {}], ['video_validate', { name: 'broken-video' }],
        ['get_schema', { tag: 'no-such-tag' }], ['write_deck', { deck: 'welcome-en', source: '<deck><slide><h1>x</slide></deck>' }],
      ]) await call(name, args).catch(e2 => parts.push(String(e2 && e2.message)));
      child.stdin.end();
      resolve({ out: parts.join('\n') + '\n' + err, status: 0 });
    })().catch(e2 => { child.stdin.end(); resolve({ out: parts.join('\n') + '\n' + err + '\n' + e2, status: 1 }); });
    setTimeout(() => { try { child.kill(); } catch (e2) {} }, 120000);
  });
}

// ─────────────────────────────── cases ───────────────────────────────
function cases() {
  return [
    { label: 'help (--help)', args: ['--help'] },
    { label: 'help (no command)', args: [] },
    { label: 'list', args: ['list'] },
    { label: 'outline', args: ['outline', 'welcome-en'] },
    { label: 'validate (clean)', args: ['validate', 'welcome-en'] },
    { label: 'validate (broken)', args: ['validate', 'broken'] },
    { label: 'new deck', args: ['new', 'quarterly', '--title', 'Quarterly report'] },
    { label: 'new deck (already exists)', args: ['new', 'quarterly', '--title', 'Quarterly report'] },
    { label: 'outline (new deck)', args: ['outline', 'quarterly'] },
    { label: 'slide add', args: ['slide', 'add', 'quarterly', '--json', '{"layout":"center","title":"Added from the CLI"}'] },
    { label: 'slide set (missing)', args: ['slide', 'set', 'quarterly', '99', '--json', '{"title":"x"}'] },
    { label: 'slide rm (missing)', args: ['slide', 'rm', 'quarterly', '99'] },
    { label: 'theme (unknown)', args: ['theme', 'quarterly', 'nope'] },
    { label: 'cat (missing deck)', args: ['cat', 'nope'] },
    { label: 'write (errors refused)', args: ['write', 'quarterly', '--file', 'broken.tp.html'] },
    { label: 'slide add (bad json)', args: ['slide', 'add', 'quarterly', '--json', '{oops'] },
    { label: 'undo', args: ['undo', 'quarterly'] },
    { label: 'history', args: ['history', 'quarterly'] },
    { label: 'export html', args: ['export', 'welcome-en', '--format', 'html', '--out', 'out/welcome.html'] },
    { label: 'export (bad format)', args: ['export', 'welcome-en', '--format', 'nope'] },
    { label: 'info', args: ['info'] },
    { label: 'check (clean deck)', args: ['check', 'welcome-en'] },
    { label: 'check (layout problems)', args: ['check', 'overflow'] },
    { label: 'goto (no server)', args: ['goto', 'welcome-en', '2'] },
    { label: 'unknown command', args: ['bogus'] },
    { label: 'doc list', args: ['doc', 'list'] },
    { label: 'doc outline', args: ['doc', 'outline', 'sample-report-en'] },
    { label: 'doc outline (english source)', args: ['doc', 'outline', 'english'] },
    { label: 'doc blocks (english source)', args: ['doc', 'blocks', 'english'] },
    { label: 'doc validate (english source)', args: ['doc', 'validate', 'english'] },
    { label: 'doc validate (clean)', args: ['doc', 'validate', 'sample-report-en'] },
    { label: 'doc validate (broken)', args: ['doc', 'validate', 'broken-doc'] },
    { label: 'doc new', args: ['doc', 'new', 'guide', '--template', 'report', '--title', 'Team guide'] },
    { label: 'doc blocks', args: ['doc', 'blocks', 'english'] },
    { label: 'doc block add', args: ['doc', 'block', 'add', 'guide', '--at', '2'], input: '<p>A paragraph added from the CLI</p>\n' },
    { label: 'doc block set (missing)', args: ['doc', 'block', 'set', 'guide', '999', '--json', '{}'], input: '<p>x</p>\n' },
    { label: 'doc vars', args: ['doc', 'vars', 'guide', '--set', 'school=Traygo'] },
    { label: 'doc export md', args: ['doc', 'export', 'guide', '--format', 'md', '--out', 'out/guide.md'] },
    { label: 'doc export (bad format)', args: ['doc', 'export', 'guide', '--format', 'nope'] },
    { label: 'doc undo', args: ['doc', 'undo', 'guide'] },
    { label: 'doc history', args: ['doc', 'history', 'guide'] },
    { label: 'doc templates', args: ['doc', 'templates'] },
    { label: 'doc check (needs a browser)', args: ['doc', 'check', 'sample-report-en'] },
    { label: 'doc (missing name)', args: ['doc', 'outline'] },
    { label: 'sheet list', args: ['sheet', 'list'] },
    { label: 'sheet outline', args: ['sheet', 'outline', 'sample-budget-en'] },
    { label: 'sheet get', args: ['sheet', 'get', 'sample-budget-en', 'Budget!A1:C3'] },
    { label: 'sheet calc', args: ['sheet', 'calc', 'sample-budget-en', '--expr', '=SUM(Budget!B2:B3)'] },
    { label: 'sheet validate (clean)', args: ['sheet', 'validate', 'sample-budget-en'] },
    { label: 'sheet check (clean)', args: ['sheet', 'check', 'sample-budget-en'] },
    { label: 'sheet validate (broken)', args: ['sheet', 'validate', 'broken-sheet'] },
    { label: 'sheet check (broken)', args: ['sheet', 'check', 'broken-sheet'] },
    { label: 'sheet new', args: ['sheet', 'new', 'ledger', '--template', 'blank'] },
    { label: 'sheet set', args: ['sheet', 'set', 'ledger', 'Sheet1!A1', 'Revenue'] },
    { label: 'sheet outline (new)', args: ['sheet', 'outline', 'ledger'] },
    { label: 'sheet import csv', args: ['sheet', 'import', 'data.csv', '--as', 'imported'] },
    { label: 'sheet import (missing file)', args: ['sheet', 'import', 'missing.csv', '--as', 'x'] },
    { label: 'sheet export csv', args: ['sheet', 'export', 'ledger', '--format', 'csv', '--out', 'out/ledger.csv'] },
    { label: 'sheet history', args: ['sheet', 'history', 'ledger'] },
    { label: 'sheet get (missing)', args: ['sheet', 'get', 'nope', 'A1:B2'] },
    { label: 'sheet (missing name)', args: ['sheet', 'outline'] },
    { label: 'video list', args: ['video', 'list'] },
    { label: 'video new', args: ['video', 'new', 'vlog', '--title', 'Autumn vlog'] },
    { label: 'video validate (clean)', args: ['video', 'validate', 'vlog'] },
    { label: 'video validate (broken)', args: ['video', 'validate', 'broken-video'] },
    { label: 'video info', args: ['video', 'info'] },
    { label: 'video cat (missing)', args: ['video', 'cat', 'nope'] },
    { label: 'video write (errors refused)', args: ['video', 'write', 'vlog', '--file', 'broken.cut.html'] },
    { label: 'video delete', args: ['video', 'delete', 'vlog'] },
    { label: 'video (missing name)', args: ['video', 'validate'] },
    // the switch itself
    { label: 'TRAY_LANG=ko keeps the source language', args: ['list'], env: ENV_KO, expect: 'ko' },
    { label: '--lang en beats TRAY_LANG=ko', args: ['list', '--lang', 'en'], env: ENV_KO, expect: 'en' },
    { label: 'OS locale (en_US.UTF-8) picks English', args: ['list'], env: ENV_EN, expect: 'en' },
  ];
}

async function scan() {
  const dir = makeWorkspace();
  const report = { total: 0, cases: [], mcp: null };
  try {
    for (const c of cases()) {
      const expect = c.expect || 'en';
      const r = runCli(dir, c.args, c.env || ENV_EN, c.input);
      const lines = expect === 'en' ? hangulLines(r.out) : [];
      const missingKorean = expect === 'ko' && !HANGUL.test(r.out);
      if (lines.length) report.total += lines.length;
      report.cases.push({ label: c.label, args: c.args, expect, status: r.status, left: lines.slice(0, 20), notKorean: missingKorean });
    }
    const mcpDir = makeWorkspace();
    try {
      const m = await runMcp(mcpDir);
      const lines = hangulLines(m.out);
      report.total += lines.length;
      report.mcp = { status: m.status, left: lines.slice(0, 20) };
    } finally {
      fs.rmSync(mcpDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return report;
}

module.exports = { scan, hangulLines, HANGUL, makeWorkspace, runCli, runMcp };

if (require.main === module) {
  scan().then(report => {
    for (const c of report.cases) {
      const bad = c.left.length || c.notKorean;
      console.log((bad ? 'FAIL ' : 'ok   ') + c.label + (c.left.length ? '  ' + c.left.length : '') + (c.notKorean ? '  (expected Korean, got none)' : ''));
      for (const line of c.left.slice(0, 10)) console.log('      ' + line);
    }
    const m = report.mcp || { left: [] };
    console.log((m.left.length ? 'FAIL ' : 'ok   ') + 'MCP: initialize · tools/list · 16 tool calls' + (m.left.length ? '  ' + m.left.length : ''));
    for (const line of m.left.slice(0, 10)) console.log('      ' + line);
    console.log('\ntotal untranslated CLI/MCP lines: ' + report.total);
    process.exit(report.total === 0 ? 0 : 1);
  }).catch(e => { console.error('FAIL', e); process.exit(1); });
}
