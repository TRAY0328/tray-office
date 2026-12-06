'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const results = { pass: 0, fail: 0, skip: 0, failures: [] };
const queue = [];
let section = '';
function sec(name) { queue.push({ sec: name }); }
function test(name, fn, opts = {}) { queue.push({ name, fn, ...opts }); }
async function runAll(title) {
  const t0 = Date.now();
  for (const q of queue) {
    if (q.sec) { section = q.sec; console.log(`\n■ ${q.sec}`); continue; }
    if (q.skip) { results.skip++; console.log(`  - SKIP ${q.name} (${q.skip})`); continue; }
    const t = Date.now();
    try { await q.fn(); results.pass++; console.log(`  ✓ ${q.name}  ${Date.now() - t > 1500 ? '(' + ((Date.now() - t) / 1000).toFixed(1) + 's)' : ''}`); }
    catch (e) { results.fail++; results.failures.push(`[${section}] ${q.name}: ${e.message}`); console.log(`  ✗ ${q.name}\n      ${String(e.stack || e).split('\n').slice(0, 4).join('\n      ')}`); }
  }
  console.log(`\n${title}: 통과 ${results.pass} · 실패 ${results.fail} · 건너뜀 ${results.skip}  (${((Date.now() - t0) / 1000).toFixed(1)}초)`);
  if (results.fail) { console.log('\n실패 목록:\n' + results.failures.map(f => ' - ' + f).join('\n')); process.exitCode = 1; }
}
function tmpdir(prefix = 'traycut-test-') { return fs.mkdtempSync(path.join(process.env.TRAY_TEST_TMP || os.tmpdir(), prefix)); }
async function rejects(fn, code, msgRe) {
  try { await fn(); } catch (e) {
    if (code) assert.strictEqual(e.code, code, `오류 코드 기대 ${code}, 실제 ${e.code}: ${e.message}`);
    if (msgRe) assert.match(e.message, msgRe);
    return e;
  }
  assert.fail(`오류가 나야 하는데 나지 않음 (기대 코드 ${code || '-'})`);
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} 기대 ${b} ±${tol}, 실제 ${a}`);
module.exports = { test, sec, runAll, tmpdir, rejects, near, assert, results };
