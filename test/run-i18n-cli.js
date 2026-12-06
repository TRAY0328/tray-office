#!/usr/bin/env node
/*
 * i18n tests — the terminal and MCP layer.
 *   Run: node test/run-i18n-cli.js          (no browser needed; this is the CI gate)
 *
 * Checks the language switch, the message layer, and that the whole CLI + MCP surface
 * prints no Korean in English mode (scripts/i18n-cli-scan.js does the running).
 */
'use strict';
const assert = require('assert');
const path = require('path');
const root = path.resolve(__dirname, '..');
const I = require(path.join(root, 'engine/i18n-messages.js'));
const scan = require(path.join(root, 'scripts/i18n-cli-scan.js'));

let failed = 0;
const test = async (name, fn) => {
  try { const note = await fn(); console.log('  ✓ ' + name + (note ? '  ' + note : '')); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
};
const HANGUL = /[\uAC00-\uD7A3]/;

(async () => {
  await test('언어 결정: --lang → 환경변수 → OS 로캘 → 영어', () => {
    assert.strictEqual(I.resolve('ko', { LANG: 'en_US.UTF-8' }), 'ko');
    assert.strictEqual(I.resolve('en', { LANG: 'ko_KR.UTF-8' }), 'en');
    assert.strictEqual(I.resolve(null, { LANG: 'ko_KR.UTF-8' }), 'ko');
    assert.strictEqual(I.resolve(null, { TRAY_LANG: 'en', LANG: 'ko_KR.UTF-8' }), 'en');
    assert.strictEqual(I.resolve(null, { LC_ALL: 'ko_KR.UTF-8' }), 'ko');
    assert.strictEqual(I.resolve(null, { LANG: 'C' }), 'en', 'C/unknown falls back to English');
  });

  await test('기본 상태는 한국어 (라이브러리 호출자·기존 동작 보존)', () => {
    I.setLang('ko');
    assert.strictEqual(I.t('문제 없음'), '문제 없음');
    assert.strictEqual(I.tr('문제 없음'), '문제 없음');
    I.setLang('en');
  });

  await test('t(): 자리표시자 치환과 영어 사전', () => {
    const out = I.t('슬라이드 {n}번이 없습니다. (전체 {total}장)', { n: 3, total: 12 });
    assert.strictEqual(out, 'There is no slide 3. (the deck has 12 slides)');
    const typed = I.t('{n:number}장', { n: 13 });
    assert.strictEqual(typed, '13 slides');
  });

  await test('tr(): 이미 만들어진 한국어 오류 문장을 영어로', () => {
    assert.strictEqual(I.tr('덱 "report"이(가) 없습니다. (list 명령으로 확인)'), 'No presentation named "report". (check the `list` output)');
    const multi = I.tr('저장하지 않았습니다: 코드에 오류 1개가 있습니다. 먼저 고쳐 주세요.\n  줄 7: 알 수 없는 태그 <foo>. (일반 요소처럼 표시됩니다)');
    assert.deepStrictEqual(multi.split('\n'), [
      'Not saved: the code has 1 error. Fix them first.',
      '  line 7: Unknown tag <foo>. (shown as a plain element)',
    ]);
    assert.ok(!HANGUL.test(multi), multi);
  });

  await test('tr(): 사용자 이름·제목은 건드리지 않는다', () => {
    assert.strictEqual(I.tr('덱 "닫기"이(가) 없습니다. (list 명령으로 확인)'), 'No presentation named "닫기". (check the `list` output)');
    assert.strictEqual(I.tr('문제 없음'), 'no problems', 'the dictionary still covers a bare UI word');
    assert.strictEqual(I.tr('사업 계획서 2026'), '사업 계획서 2026', 'user content is left alone');
  });

  await test('브라우저가 있어야 나오는 진단도 사전에 있다 (레이아웃 검사 문구)', () => {
    // These only appear when Chrome/Edge renders the page; the CI here cannot open one,
    // so they are checked directly against the dictionary.
    const hints = [
      '슬라이드 내용이 아래로 넘칩니다.',
      '푸터 영역(약 1010px 아래)에 닿습니다. 내용을 줄이거나 나누세요.',
      '쪽 3: 내용이 본문 높이를 42px 넘칩니다.',
      '쪽 2: 제목("Results")이 쪽 맨 아래에 홀로 남았습니다.',
      '쪽 4: 그림을 불러오지 못했습니다 (missing.png)',
      'Chrome 또는 Edge를 찾지 못했습니다. 설치하거나 환경변수 TRAY_BROWSER에 실행 파일 경로를 지정하세요. (스크린샷·PDF·레이아웃 검사에 필요)',
      '브라우저 실행 실패: 시간 초과',
    ];
    for (const h of hints) {
      const en = I.tr(h);
      assert.ok(!HANGUL.test(en), h + '  →  ' + en);
    }
  });

  await test('MCP: 도구 설명·지침이 영어이고 남은 한국어가 없다', () => {
    const mcp = require(path.join(root, 'server/mcp.js'));
    const tools = mcp.localizedTools();
    assert.strictEqual(tools.length, mcp.TOOLS.length);
    const bad = [];
    JSON.stringify(tools, (k, v) => { if (typeof v === 'string' && HANGUL.test(v)) bad.push(k + ': ' + v); return v; }, 2);
    assert.deepStrictEqual(bad, []);
    assert.ok(!HANGUL.test(mcp.instructions()));
    assert.ok(/TRAY Point builds presentations from code/.test(mcp.instructions()));
    // names and schema keywords stay as they are
    assert.strictEqual(tools[0].name, 'list_decks');
    assert.strictEqual(tools[0].inputSchema.type, 'object');
  });

  const report = await scan.scan();
  await test('CLI + MCP: 영어 모드에서 한국어 0건', () => {
    const bad = [];
    for (const c of report.cases) {
      if (c.left.length) bad.push(c.label + '  ' + c.left.slice(0, 3).join(' / '));
      if (c.notKorean) bad.push(c.label + '  (TRAY_LANG=ko 인데 한국어가 없다)');
    }
    if (report.mcp && report.mcp.left.length) bad.push('MCP  ' + report.mcp.left.slice(0, 3).join(' / '));
    assert.deepStrictEqual(bad, []);
    return report.cases.length + ' CLI 명령 + MCP 16 호출';
  });

  await test('CLI + MCP: 한국어 모드도 그대로 동작한다 (TRAY_LANG=ko)', () => {
    const ko = report.cases.find(c => c.expect === 'ko');
    assert.ok(ko, 'TRAY_LANG=ko 케이스가 있다');
    assert.ok(!ko.notKorean, 'TRAY_LANG=ko 인데 한국어 출력이 없다');
  });

  console.log(failed ? '\n' + failed + '개 실패' : '\n모두 통과');
  process.exit(failed ? 1 : 0);
})();
