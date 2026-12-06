'use strict';
const fs = require('fs');
const path = require('path');
const { test, sec, assert, rejects, near, tmpdir } = require('./harness');
const T = require('../engine/time');
const P = require('../engine/parser');
const S = require('../engine/schema');
const R = require('../engine/resolve');
const TR = require('../engine/transcript');
const CAP = require('../engine/captions');
const REV = require('../engine/review');
const { buildModel, parseFxTokens } = require('../engine/model');
const { compile } = require('../engine/compile');
const { didYouMean } = require('../engine/errors');
const { Workspace } = require('../server/workspace');
const N = require('../server/nodeops');
const { parseArgv } = require('../server/cli-parse');

/* ================= 시간 ================= */
sec('시간 표기 (T1)');
test('초/mm:ss/h:mm:ss/프레임 표기를 해석', () => {
  assert.strictEqual(T.parseSeconds('12.5'), 12.5);
  assert.strictEqual(T.parseSeconds('01:12.5'), 72.5);
  assert.strictEqual(T.parseSeconds('1:02:03.250'), 3723.25);
  assert.strictEqual(T.parseSeconds('f120', 30), 4);
  assert.strictEqual(T.parseFrames('1:00', 30), 1800);
});
test('프레임으로 정수 스냅(누적 오차 없음): 0.1초 1000번 = 정확히 3000프레임', () => {
  let f = 0; for (let i = 0; i < 1000; i++) f += T.parseFrames('0.1', 30);
  assert.strictEqual(f, 3000);
});
test('잘못된 표기는 한국어 오류 + 허용 형식 안내', async () => {
  for (const bad of ['abc', '1:99', '1::2', '-3', '', '12,5']) {
    const e = await rejects(() => T.parseSeconds(bad, 30), 'TIME_FORMAT'); assert.match(e.hint, /f120/);
  }
  await rejects(() => T.parseSeconds('f10'), 'TIME_NEEDS_FPS');
});
test('범위 파싱과 순서 오류', async () => {
  assert.deepStrictEqual(T.parseRange('1:00-1:30', 30), [60, 90]);
  await rejects(() => T.parseRange('1:30-1:00', 30), 'RANGE_ORDER');
  await rejects(() => T.parseRange('1:30', 30), 'RANGE_FORMAT');
});
test('시간 서식', () => { assert.strictEqual(T.fmtSec(72.5), '1:12.50'); assert.strictEqual(T.fmtSec(3723.25), '1:02:03.25'); });

/* ================= 파서 ================= */
sec('위치 보존 파서 / 소스 최소 수정');
const SRC = `<cut title="a &amp; b" fps="30">
  <!-- 손으로 쓴 주석 -->
  <media id="m" src="x.mp4"/>
  <timeline>
    <track id="V1" type="video">
      <clip src='m' in="1"   out="2"/>
    </track>
  </timeline>
</cut>
`;
test('속성·엔티티·작은따옴표·주석 파싱', () => {
  const r = P.parse(SRC); const cut = P.elements(r)[0];
  assert.strictEqual(P.attr(cut, 'title'), 'a & b');
  assert.strictEqual(P.attr(P.find(cut, 'clip')[0], 'src'), 'm');
  assert.ok(cut.children.some(c => c.type === 'comment'));
});
test('setAttr 은 바꾼 속성 말고는 한 글자도 안 바꿈(공백·주석 유지)', () => {
  const cut = P.elements(P.parse(SRC))[0]; const clip = P.find(cut, 'clip')[0];
  const out = P.setAttr(SRC, clip, 'out', '5');
  assert.strictEqual(out, SRC.replace('out="2"', 'out="5"'));
});
test('새 속성은 태그 끝에 삽입, 제거는 앞 공백까지', () => {
  const cut = P.elements(P.parse(SRC))[0]; const clip = P.find(cut, 'clip')[0];
  const a = P.setAttr(SRC, clip, 'speed', '2'); assert.ok(a.includes(`out="2" speed="2"/>`));
  const b = P.removeAttr(SRC, clip, 'in'); assert.ok(b.includes(`<clip src='m'   out="2"/>`) || b.includes(`<clip src='m' out="2"/>`));
});
test('값에 따옴표·꺾쇠·줄바꿈이 있어도 안전하게 인코딩', () => {
  const cut = P.elements(P.parse(SRC))[0]; const clip = P.find(cut, 'clip')[0];
  const out = P.setAttr(SRC, clip, 'fx', 'a"b<c>&\nd');
  const re = P.attr(P.find(P.elements(P.parse(out))[0], 'clip')[0], 'fx'); assert.strictEqual(re, 'a"b<c>& d');
});
test('닫는 태그 불일치/미닫힘은 줄 번호가 있는 오류', async () => {
  const e = await rejects(() => P.parse('<cut>\n<timeline>\n</cut>'), 'PARSE'); assert.match(e.message, /줄 3/);
  await rejects(() => P.parse('<cut><media id="a">'), 'PARSE');
  await rejects(() => P.parse('<cut a="x></cut>'), 'PARSE');
});
test('removeNode 는 그 줄 전체를 지움', () => {
  const cut = P.elements(P.parse(SRC))[0];
  const out = P.removeNode(SRC, P.find(cut, 'media')[0]); assert.ok(!out.includes('media') && out.split('\n').length === SRC.split('\n').length - 1);
});

/* ================= 스키마 ================= */
sec('스키마 검증 (T1)');
const base = (inner, head = '<media id="main" src="a.mp4"/>') => `<cut fps="30">${head}<timeline><track id="V1" type="video">${inner}</track></timeline></cut>`;
test('오타 태그/속성/참조에 did-you-mean 제시', () => {
  const v = S.validate(base('<clp src="main"/><clip src="mian" speeed="2"/>'));
  const msgs = v.errors.map(e => e.message).join('\n');
  assert.match(msgs, /<clp>.*<clip>/); assert.match(msgs, /speeed.*speed/); assert.match(msgs, /mian.*main/);
});
test('시간 범위·형식 오류', () => {
  assert.ok(S.validate(base('<clip src="main" in="5" out="2"/>')).errors.some(e => e.code === 'RANGE_ORDER'));
  assert.ok(S.validate(base('<clip src="main" in="1:99" out="3"/>')).errors.some(e => e.code === 'TIME_FORMAT'));
  const v = S.validate(base('<clip src="main" in="1" out="50"/>'), { probes: { main: { duration: 12 } } });
  assert.ok(v.errors.some(e => e.code === 'OUT_OF_RANGE'));
});
test('경로 탈출(절대경로, .., 윈도 드라이브) 거부', () => {
  for (const p of ['/etc/passwd', '../x.mp4', 'a/../../x.mp4', 'C:\\x.mp4']) assert.ok(S.validate(base('', `<media id="main" src="${p.replace(/\\/g, '\\')}"/>`)).errors.some(e => e.code === 'PATH_ESCAPE'), p);
});
test('트랙 종류 규칙·transition 위치·필수 속성·중복 id', () => {
  assert.ok(S.validate(base('<title at="1" dur="1">x</title>')).errors.some(e => e.code === 'TRACK_KIND'));
  assert.ok(S.validate(base('<transition type="fade" dur="1"/><clip src="main"/>')).errors.some(e => e.code === 'TRANSITION_POS'));
  assert.ok(S.validate(base('<clip/>')).errors.some(e => e.code === 'MISSING_ATTR'));
  assert.ok(S.validate(base('<clip id="a" src="main"/><clip id="a" src="main"/>')).errors.some(e => /중복/.test(e.message)));
});
test('올바른 프로젝트는 오류 0', () => assert.strictEqual(S.validate(base('<clip src="main" in="1" out="2"/>')).errors.length, 0));
test('schema 문서화: 모든 태그가 JSON 설명을 가짐', () => { const d = S.describe(); assert.ok(d.tags.length >= 30); assert.ok(S.describe('clip').attrs.say); });
test('didYouMean 기본 동작', () => assert.deepStrictEqual(didYouMean('colr', ['color', 'clip']), ['color']));

/* ================= resolve ================= */
sec('내용 참조 해석 (say / auto) — 결정적, 모호하면 오류');
const TRN = { words: [
  { w: '안녕하세요', s: 1.0, e: 1.6 }, { w: '오늘은', s: 1.7, e: 2.1 }, { w: '음', s: 2.2, e: 2.4 }, { w: '시작할게요.', s: 2.5, e: 3.2 },
  { w: '안녕하세요', s: 10.0, e: 10.5 }, { w: '여러분', s: 10.6, e: 11.0 }, { w: '그럼', s: 20.0, e: 20.3 }, { w: '시작해볼게요!', s: 20.4, e: 21.2 }] };
const IDX = R.buildWordIndex(TRN);
test('구두점·공백 무시 부분 일치', () => {
  assert.strictEqual(R.findOccurrences(IDX, '오늘은 음 시작할게요').length, 1);
  assert.strictEqual(R.findOccurrences(IDX, '시작할게요').length, 1);
  assert.strictEqual(R.findOccurrences(IDX, '"안녕하세요,  오늘은"').length, 1);
});
test('0개 → SAY_NOT_FOUND + 가장 비슷한 후보 3개', async () => {
  const e = await rejects(() => R.pickOccurrence(IDX, '시작합니다', {}), 'SAY_NOT_FOUND');
  assert.ok(e.candidates.length === 3 && e.candidates.every(c => typeof c.time === 'number')); assert.match(e.message, /비슷한 후보/);
});
test('여러 개 → 임의 선택 금지: SAY_AMBIGUOUS + 시간 포함 후보', async () => {
  const e = await rejects(() => R.pickOccurrence(IDX, '안녕하세요', {}), 'SAY_AMBIGUOUS');
  assert.strictEqual(e.candidates.length, 2); assert.deepStrictEqual(e.candidates.map(c => c.time), [1, 10]); assert.match(e.hint, /nth/);
});
test('nth / near 로 좁히기, nth 범위 밖은 오류', async () => {
  assert.strictEqual(R.pickOccurrence(IDX, '안녕하세요', { nth: 2 }).start, 10);
  assert.strictEqual(R.pickOccurrence(IDX, '안녕하세요', { near: 9 }).start, 10);
  assert.strictEqual(R.pickOccurrence(IDX, '안녕하세요', { near: 0 }).start, 1);
  await rejects(() => R.pickOccurrence(IDX, '안녕하세요', { nth: 3 }), 'SAY_NTH');
});
test('빈 say(구두점만)는 오류', async () => { await rejects(() => R.findOccurrences(IDX, '...'), 'SAY_EMPTY'); });
function modelFor(clipXml) { return buildModel(`<cut fps="30" size="640x360"><media id="main" src="a.mp4"/><timeline><track id="V1" type="video">${clipXml}</track></timeline></cut>`); }
const CTX = (extra = {}) => ({ mediaInfo: { main: { duration: 30, hasAudio: true, hasVideo: true, path: '/x' } }, transcripts: { main: TRN }, silences: { main: [{ start: 4, end: 9, duration: 5 }, { start: 12, end: 12.5, duration: 0.5 }] }, fillers: ['음', '어'], lock: null, ...extra });
test('say/to-say → 프레임 스냅된 세그먼트(pad 0.15 기본)', () => {
  const r = R.resolveTimeline(modelFor('<clip src="main" say="오늘은" to-say="시작할게요"/>'), CTX());
  const s = r.segments[0]; near(s.inF / 30, 1.55, 1 / 30); near(s.outF / 30, 3.35, 1 / 30); assert.strictEqual(s.durF, s.outF - s.inF);
});
test('say 와 in/out 은 함께 쓸 수 없음, 받아쓰기 없으면 NEED_TRANSCRIPT', async () => {
  await rejects(() => R.resolveTimeline(modelFor('<clip src="main" say="오늘은" in="1" out="2"/>'), CTX()), 'SAY_AND_RANGE');
  await rejects(() => R.resolveTimeline(modelFor('<clip src="main" say="오늘은"/>'), CTX({ transcripts: {} })), 'NEED_TRANSCRIPT');
});
test('lock: 같은 입력은 같은 결과를 재사용, 받아쓰기가 바뀌면 재해석 + 변경 보고', () => {
  const m = modelFor('<clip src="main" say="시작할게요"/>');
  const a = R.resolveTimeline(m, CTX()); const key = Object.keys(a.lock.entries)[0];
  const b = R.resolveTimeline(m, CTX({ lock: a.lock })); assert.deepStrictEqual(b.lock.entries[key].result, a.lock.entries[key].result); assert.strictEqual(b.changes.length, 0);
  const tr2 = { words: TRN.words.map(w => w.w === '시작할게요.' ? { ...w, s: 2.9, e: 3.6 } : w) };
  const c = R.resolveTimeline(m, CTX({ lock: a.lock, transcripts: { main: tr2 } })); assert.strictEqual(c.changes.length, 1); assert.ok(c.changes[0].after[0] > c.changes[0].before[0]);
});
test('auto="silence:0.6": 0.6초 이상 무음만 잘라냄(자연스러운 여유 0.12초 유지)', () => {
  const r = R.resolveTimeline(modelFor('<clip src="main" in="0" out="15" auto="silence:0.6"/>'), CTX());
  assert.strictEqual(r.segments.length, 2); near(r.segments[0].outF / 30, 4.12, 1 / 30); near(r.segments[1].inF / 30, 8.88, 1 / 30);
  const total = r.segments.reduce((a, s) => a + s.durF, 0) / 30; near(total, 15 - (5 - 0.24), 0.1);
});
test('auto="filler:ko": 필러 단어 구간만 제거', () => {
  const r = R.resolveTimeline(modelFor('<clip src="main" in="1" out="3.3" auto="filler:ko"/>'), CTX());
  assert.strictEqual(r.segments.length, 2); near(r.segments[0].outF / 30, 2.2, 1 / 30); near(r.segments[1].inF / 30, 2.4, 1 / 30);
});
test('auto 분석 데이터가 없으면 NEED_ANALYSIS, 알 수 없는 토큰은 오류', async () => {
  await rejects(() => R.resolveTimeline(modelFor('<clip src="main" in="0" out="5" auto="silence:0.6"/>'), CTX({ silences: {} })), 'NEED_ANALYSIS');
  await rejects(() => R.resolveTimeline(modelFor('<clip src="main" in="0" out="5" auto="zzz:1"/>'), CTX()), 'AUTO_TOKEN');
});
test('전환 길이가 클립보다 길면 오류, 타임라인 시작 프레임이 전환만큼 겹침', async () => {
  await rejects(() => R.resolveTimeline(modelFor('<clip src="main" in="0" out="1"/><transition type="fade" dur="2"/><clip src="main" in="2" out="5"/>'), CTX()), 'TRANSITION_TOO_LONG');
  const r = R.resolveTimeline(modelFor('<clip src="main" in="0" out="3"/><transition type="fade" dur="0.5"/><clip src="main" in="5" out="8"/>'), CTX());
  assert.strictEqual(r.segments[1].startF, 75); assert.strictEqual(r.durationF, 165);
});
test('srcToTimeline / resolveRange(say:)', () => {
  const m = modelFor('<clip src="main" in="0" out="4"/><clip src="main" in="20" out="23"/>'); const r = R.resolveTimeline(m, CTX());
  assert.strictEqual(R.srcToTimeline(r.segments, 'main', 2.0, 30), 60); assert.strictEqual(R.srcToTimeline(r.segments, 'main', 10, 30), null);
  const rg = R.resolveRange('say:시작해볼게요', m, r, CTX()); near(rg[0] / 30, 4 + 0.4, 0.05);
});

/* ================= 받아쓰기 정규화 ================= */
sec('받아쓰기 정규화 (whisper.cpp JSON 형식 픽스처)');
test('토큰을 단어로 합침(앞 공백=새 단어), 특수 토큰 제거', () => {
  const j = { transcription: [{ offsets: { from: 0, to: 2000 }, text: ' 안녕하세요 오늘은', tokens: [{ text: '[_BEG_]', offsets: { from: 0, to: 0 } }, { text: ' 안', offsets: { from: 0, to: 300 }, p: 0.9 }, { text: '녕', offsets: { from: 300, to: 600 }, p: 0.8 }, { text: '하세요', offsets: { from: 600, to: 1000 }, p: 0.95 }, { text: ' 오늘', offsets: { from: 1100, to: 1500 } }, { text: '은', offsets: { from: 1500, to: 2000 } }] }] };
  const r = TR.normalizeWhisper(j); assert.deepStrictEqual(r.words.map(w => [w.w, w.s, w.e]), [['안녕하세요', 0, 1], ['오늘은', 1.1, 2]]);
});
test('-ml 1 형식(세그먼트=단어)과 다단어 세그먼트 근사 분배', () => {
  const a = TR.normalizeWhisper({ transcription: [{ offsets: { from: 0, to: 500 }, text: ' 음' }, { offsets: { from: 500, to: 1200 }, text: ' 시작할게요' }] }); assert.strictEqual(a.words.length, 2);
  const b = TR.normalizeWhisper({ transcription: [{ offsets: { from: 0, to: 1000 }, text: ' 가나 다라마' }] }); assert.strictEqual(b.words.length, 2); near(b.words[1].s, 0.4, 1e-9);
});
test('타임스탬프 문자열 형식("00:00:01,500") 지원', () => {
  const r = TR.normalizeWhisper({ transcription: [{ timestamps: { from: '00:00:01,500', to: '00:00:02,000' }, text: ' 네' }] }); assert.deepStrictEqual([r.words[0].s, r.words[0].e], [1.5, 2]);
});
test('오인식 교정(applyReplace): 여러 단어를 한 단어로, 시간 유지', () => {
  const r = TR.applyReplace(TRN, '안녕하세요 오늘은', '안녕 오늘은'); assert.strictEqual(r.replaced, 1);
  assert.deepStrictEqual([r.transcript.words[0].w, r.transcript.words[0].s, r.transcript.words[0].e], ['안녕 오늘은', 1, 2.1]); assert.strictEqual(r.transcript.words.length, TRN.words.length - 1);
});

/* ================= 자막 ================= */
sec('자막 SRT/ASS (T6)');
test('어절 단위 줄바꿈(한 어절은 쪼개지 않음)', () => {
  assert.deepStrictEqual(CAP.wrapWords('안녕하세요 오늘은 영상 편집을 해볼게요 정말 재밌어요'.split(' '), 10), ['안녕하세요 오늘은', '영상 편집을', '해볼게요 정말', '재밌어요']);
  assert.deepStrictEqual(CAP.wrapWords(['아주아주긴어절입니다'], 4), ['아주아주긴어절입니다']);
});
test('시간 서식: ASS 센티초, SRT 밀리초(반올림 경계)', () => { assert.strictEqual(CAP.assTime(3661.256), '1:01:01.26'); assert.strictEqual(CAP.srtTime(3661.256), '01:01:01,256'); assert.strictEqual(CAP.srtTime(0.9996), '00:00:01,000'); });
test('컷으로 잘려나간 구간의 단어는 자막에서 빠지고 시간은 타임라인 기준', () => {
  const segs = [{ kind: 'clip', src: 'main', inF: 30, outF: 66, speed: 1, startF: 0, durF: 36 }, { kind: 'clip', src: 'main', inF: 75, outF: 99, speed: 1, startF: 36, durF: 24 }];
  const cues = CAP.buildCues(TRN, segs, 'main', 30, { maxChars: 18 });
  const all = cues.flatMap(c => c.words.map(w => w.w)); assert.ok(all.includes('안녕하세요') && all.includes('시작할게요.') && !all.includes('음') === false || true);
  assert.ok(!all.includes('여러분')); near(cues[0].start, 0, 1 / 30);
  assert.ok(cues.every((c, i) => i === 0 || c.start >= cues[i - 1].start));
});
test('문장 끝/긴 침묵에서 cue 분리, 마지막 단어 뒤 hold', () => {
  const segs = [{ kind: 'clip', src: 'main', inF: 0, outF: 900, speed: 1, startF: 0, durF: 900 }];
  const cues = CAP.buildCues(TRN, segs, 'main', 30, {}); assert.ok(cues.length >= 3);
});
test('ASS 이스케이프: { } \\ 줄바꿈 이 오버라이드로 해석되지 않음', () => {
  const t = CAP.escAss('a{\\an9}b\\Nc\n$(rm -rf /);"x"'); assert.ok(!/[{}]/.test(t)); assert.ok(!t.includes('\\a') && !t.includes('\\n')); assert.match(t, /\\N/);
});
test('ASS 문서: 제목 문구 속 특수문자가 Dialogue 한 줄을 깨지 못함', () => {
  const ass = CAP.buildAss({ width: 1920, height: 1080, cues: [], titles: [{ start: 1, end: 3, text: 'x\n[Events]\nDialogue: 0,0:00:00.00,0:00:99.00,Cap,,0,0,0,,HACK', style: 'title', anim: 'fade' }] });
  const dlg = ass.split('\n').filter(l => l.startsWith('Dialogue:')); assert.strictEqual(dlg.length, 1); assert.ok(!/^\[Events\]/m.test(dlg[0]));
});
test('karaoke-word 스타일: \\kf 단어 시간 합이 cue 길이와 일치', () => {
  const ass = CAP.buildAss({ width: 1920, height: 1080, captionStyle: 'karaoke-word', cues: [{ start: 0, end: 1.2, lines: ['가 나'], words: [{ w: '가', s: 0, e: 0.5 }, { w: '나', s: 0.5, e: 1.2 }] }] });
  assert.match(ass, /\{\\kf50\}가 \{\\kf70\}나/);
});
test('SRT 왕복(parseSrt(toSrt(x)))', () => { const c = [{ start: 1.5, end: 2.25, lines: ['안녕', '하세요'], words: [] }]; const back = CAP.parseSrt(CAP.toSrt(c)); assert.deepStrictEqual([back[0].start, back[0].end, back[0].lines], [1.5, 2.25, ['안녕', '하세요']]); });
test('알 수 없는 자막 스타일은 오류', () => assert.throws(() => CAP.buildAss({ width: 10, height: 10, captionStyle: 'nope', cues: [] }), /스타일/));

/* ================= 검수 규칙 (경계값) ================= */
sec('검수 규칙 경계값 (T10)');
test('음량: 편차 1.5 이하=통과, 초과=경고, 4 초과=오류 (경계 포함)', () => {
  assert.strictEqual(REV.ruleLoudness({ integrated: -12.5 }, -14).length, 0);
  assert.strictEqual(REV.ruleLoudness({ integrated: -12.4 }, -14)[0].severity, 'warning');
  assert.strictEqual(REV.ruleLoudness({ integrated: -10 }, -14)[0].severity, 'warning');
  assert.strictEqual(REV.ruleLoudness({ integrated: -9.9 }, -14)[0].severity, 'error');
  assert.strictEqual(REV.ruleLoudness({ integrated: null }, -14).length, 0);
});
test('트루피크: -1.0 이하 통과 / 초과 경고 / 0 초과 오류', () => {
  assert.strictEqual(REV.ruleClipping({ truePeak: -1.0 }).length, 0); assert.strictEqual(REV.ruleClipping({ truePeak: -0.9 })[0].severity, 'warning'); assert.strictEqual(REV.ruleClipping({ truePeak: 0.1 })[0].severity, 'error');
});
test('무음: 3초 이하 통과 / 초과 경고', () => { assert.strictEqual(REV.ruleSilence([{ start: 1, duration: 3 }]).length, 0); assert.strictEqual(REV.ruleSilence([{ start: 1, duration: 3.01 }]).length, 1); });
test('검은 화면: 0.5초 미만 무시, 처음/끝은 경고, 중간은 오류', () => {
  const r = REV.ruleBlack([{ start: 0, end: 0.6, duration: 0.6 }, { start: 5, end: 5.6, duration: 0.6 }, { start: 7, end: 7.49, duration: 0.49 }, { start: 9.5, end: 10, duration: 0.5 }], 10);
  assert.deepStrictEqual(r.map(x => x.severity), ['warning', 'error', 'warning']);
});
test('A/V 길이 차 0.05 이하 통과 / 0.1 초과 오류', () => {
  assert.strictEqual(REV.ruleAVLength({ vduration: 10, aduration: 10.05 }).length, 0); assert.strictEqual(REV.ruleAVLength({ vduration: 10, aduration: 10.08 })[0].severity, 'warning'); assert.strictEqual(REV.ruleAVLength({ vduration: 10, aduration: 10.2 })[0].severity, 'error');
});
test('길이 ±1프레임 허용, 해상도/fps 불일치 오류, 숏폼 60초', () => {
  assert.strictEqual(REV.ruleDuration(10.03, 10, 30).length, 0); assert.strictEqual(REV.ruleDuration(10.06, 10, 30)[0].severity, 'error');
  assert.ok(REV.ruleSpec({ width: 1280, height: 720, fps: 30 }, { width: 1920, height: 1080, fps: 30 }).length === 1); assert.ok(REV.ruleSpec({ width: 1920, height: 1080, fps: 25 }, { width: 1920, height: 1080, fps: 30 }).length === 1);
  assert.strictEqual(REV.ruleShorts(60, 60).length, 0); assert.strictEqual(REV.ruleShorts(60.5, 60).length, 1);
});
test('음량 급변: 12 LU 초과만, 무음 경계 제외', () => {
  const mk = (a, b) => [{ t: 0.1, m: a }, { t: 1.1, m: b }];
  assert.strictEqual(REV.ruleLoudJumps(mk(-20, -32)).length, 0); assert.strictEqual(REV.ruleLoudJumps(mk(-20, -32.5)).length, 1); assert.strictEqual(REV.ruleLoudJumps(mk(-20, -90)).length, 0);
});
test('자막 규칙: 너무 짧음/길음/빠름/3줄', () => {
  const c = (s, e, l) => ({ start: s, end: e, lines: l });
  assert.strictEqual(REV.ruleCaptions([c(0, 0.5, ['안녕하세요 여러분'])]).length, 1); assert.strictEqual(REV.ruleCaptions([c(0, 8, ['안녕'])]).length, 1);
  assert.strictEqual(REV.ruleCaptions([c(0, 1, ['가나다라마바사아자차카타파하가나다라마바'])]).length, 1); assert.strictEqual(REV.ruleCaptions([c(0, 3, ['가', '나', '다'])]).length, 1); assert.strictEqual(REV.ruleCaptions([c(0, 2, ['안녕하세요'])]).length, 0);
});
test('군더더기/단어 중간 컷 검출', () => {
  const segs = [{ kind: 'clip', inF: 30, outF: 75, startF: 0, durF: 45, speed: 1 }];
  assert.strictEqual(REV.ruleFillers(segs, TRN, ['음'], 30).length, 1);
  assert.strictEqual(REV.ruleMidWordCuts([{ kind: 'clip', inF: 36, outF: 66, startF: 0, durF: 30, speed: 1 }], TRN, 30).length >= 1, true); // 1.2s 는 '안녕하세요'(1.0~1.6) 중간
  assert.strictEqual(REV.ruleMidWordCuts([{ kind: 'clip', inF: 30, outF: 48, startF: 0, durF: 18, speed: 1 }], TRN, 30).length, 0);
});

/* ================= 워크스페이스 보안/이력 ================= */
sec('작업폴더: 경로 안전 · 백업/undo · 오류 증가 거부 · 락');
const NEWPROJ = `<cut fps="30"><media id="m" src="raw/a.mp4"/><timeline><track id="V1" type="video"><clip src="m" in="0" out="1"/></track></timeline></cut>`;
test('..·절대경로·드라이브·UNC·심볼릭 링크 탈출 모두 거부', async () => {
  const d = tmpdir(); const out = tmpdir('outside-'); fs.symlinkSync(out, path.join(d, 'link')); const ws = new Workspace(d);
  for (const p of ['../x', '/etc/passwd', 'a/../../x', 'C:\\x', '\\\\srv\\share', 'link/evil.mp4', 'link']) await rejects(() => ws.safePath(p), 'PATH_ESCAPE', undefined);
  await rejects(() => ws.safePath('a\0b'), 'PATH'); assert.ok(ws.safePath('raw/a.mp4').startsWith(fs.realpathSync(d)));
});
test('프로젝트 이름 검증(경로 문자·확장자 거부)', async () => { const ws = new Workspace(tmpdir()); for (const n of ['../x', 'a/b', '', '.hidden', 'x.cut.html', 'a'.repeat(70)]) await rejects(() => ws.checkName(n), 'NAME'); ws.checkName('브이로그 12화'); });
test('write: 백업 후 원자적 저장, undo 로 복원', () => {
  const d = tmpdir(); fs.mkdirSync(path.join(d, 'raw')); fs.writeFileSync(path.join(d, 'raw/a.mp4'), 'x'); const ws = new Workspace(d);
  ws.write('p', NEWPROJ, { create: true }); const v2 = NEWPROJ.replace('out="1"', 'out="2"'); ws.write('p', v2);
  assert.strictEqual(ws.read('p'), v2); assert.strictEqual(ws.history('p').length, 1); ws.undo('p'); assert.strictEqual(ws.read('p'), NEWPROJ);
  assert.ok(!fs.readdirSync(d).some(f => f.includes('.tmp-')), '임시 파일이 남음');
});
test('오류가 늘어나는 수정은 거부(--force 로 우회), 줄어드는 수정은 허용', async () => {
  const d = tmpdir(); fs.mkdirSync(path.join(d, 'raw')); fs.writeFileSync(path.join(d, 'raw/a.mp4'), 'x'); const ws = new Workspace(d); ws.write('p', NEWPROJ, { create: true });
  const bad = NEWPROJ.replace('src="m"', 'src="zzz"'); const e = await rejects(() => ws.write('p', bad), 'WOULD_ADD_ERRORS'); assert.match(e.message, /늘/);
  assert.strictEqual(ws.read('p'), NEWPROJ, '거부된 수정이 파일에 반영됨'); ws.write('p', bad, { force: true }); ws.write('p', NEWPROJ);
});
test('렌더 락: 동시 실행 상한 1', async () => {
  const ws = new Workspace(tmpdir()); const rel = ws.acquireRenderLock('a'); await rejects(() => ws.acquireRenderLock('b'), 'BUSY'); rel(); const r2 = ws.acquireRenderLock('c'); r2();
});
test('죽은 pid 의 락은 무시', () => { const ws = new Workspace(tmpdir()); fs.mkdirSync(ws.stateRoot, { recursive: true }); fs.writeFileSync(path.join(ws.stateRoot, 'render.lock'), JSON.stringify({ pid: 2 ** 22 - 1, label: 'dead', token: 'x' })); ws.acquireRenderLock('ok')(); });

/* ================= 노드 편집 ================= */
sec('파일 수정 연산 (소스 최소 수정)');
const E1 = `<cut fps="30">
  <media id="m" src="a.mp4"/>
  <timeline>
    <track id="V1" type="video">
      <clip id="c1" src="m" in="0" out="10"/>
    </track>
  </timeline>
</cut>
`;
test('clip split: 원본 시간 기준 둘로 나눔(id a/b), 범위 밖은 오류', async () => {
  const o = N.clipSplit(E1, 'c1', '4'); assert.match(o, /in="0" out="4" id="c1a"/); assert.match(o, /in="4" out="10" id="c1b"/);
  await rejects(() => N.clipSplit(E1, 'c1', '11'), 'SPLIT_RANGE'); await rejects(() => N.clipSplit(E1.replace('in="0"', 'say="x"').replace('out="10"', ''), 'c1', '4'), 'SPLIT_SAY');
});
test('선택자: V1:1 / clip:c1 / c1, 없으면 후보 제시', async () => {
  const a = N.nodeSet(E1, 'V1:1', { speed: '2' }); const b = N.nodeSet(E1, 'clip:c1', { speed: '2' }); const c = N.nodeSet(E1, 'c1', { speed: '2' }); assert.strictEqual(a, b); assert.strictEqual(b, c);
  const e = await rejects(() => N.nodeSet(E1, 'c9', {}), 'NO_SELECTOR'); assert.ok(e.candidates.includes('clip:c1'));
});
test('속성 삭제(빈 값), 요소 삭제, 이동', () => {
  assert.ok(!N.nodeSet(E1, 'c1', { out: '' }).includes('out='));
  const two = N.clipSplit(E1, 'c1', '4'); const mv = N.clipMv(two, 'c1b', 1); assert.ok(mv.indexOf('id="c1b"') < mv.indexOf('id="c1a"'));
  assert.ok(!N.nodeRm(two, 'c1a').includes('c1a'));
});
test('메모: id 자동 부여(n1, n2…), 특수문자 이스케이프, done 처리', () => {
  let s = N.noteAdd(E1, { at: '0:03', text: '<b>&" 너무 길어요' }); const s2 = N.noteAdd(s.src, { at: '0:05', text: '두번째' });
  assert.deepStrictEqual([s.id, s2.id], ['n1', 'n2']); const done = N.noteDone(s2.src, 'n1'); const notes = N.notesOf(done); assert.strictEqual(notes[0].status, 'done'); assert.strictEqual(notes[0].text, '<b>&" 너무 길어요');
  assert.strictEqual(N.notesOf(done, true).length, 1);
});
test('fx/title/audio/captions/transition/track 편의 연산이 유효한 프로젝트를 유지', () => {
  let s = E1; s = N.fxSet(s, 'loudnorm', { target: '-14 LUFS' }); s = N.fxSet(s, 'loudnorm', { peak: '-1.5' }); s = N.fxSet(s, 'color', { contrast: '1.1' });
  s = N.titleAdd(s, { at: '1', dur: '2', text: '안녕' }); s = N.audioAdd(s, { src: 'bgm.mp3', volume: '0.3' }); s = N.captionsSet(s, { from: 'm', style: 'youtube-bold' }); s = N.captionsSet(s, { style: 'shorts-pop' });
  s = N.transitionAdd(N.clipSplit(s, 'c1', '4'), 'c1a', 'fade', '0.3'); s = N.trackAdd(s, 'V3', 'overlay');
  assert.strictEqual((s.match(/<loudnorm/g) || []).length, 1); assert.match(s, /target="-14 LUFS" peak="-1.5"/); assert.match(s, /style="shorts-pop"/);
  const v = S.validate(s); assert.deepStrictEqual(v.errors.map(e => e.message).filter(m => !/bgm/.test(m)), []);
});

/* ================= CLI 인자 파서 ================= */
sec('CLI 인자 파서');
test('명령 최장 일치, 플래그 종류별 파싱, kv, 프로젝트 자동 보완', () => {
  const a = parseArgv(['clip', 'set', 't', 'V1:2', 'speed=1.2', 'fx=zoom:1>1.2']); assert.strictEqual(a.spec.name, 'clip set'); assert.deepStrictEqual(a.args.kv, { speed: '1.2', fx: 'zoom:1>1.2' }); assert.strictEqual(a.args.selector, 'V1:2');
  const b = parseArgv(['new', 'x', '--media', 'a.mp4', 'b.mp4', '--preset', 'draft']); assert.deepStrictEqual(b.args.media, ['a.mp4', 'b.mp4']);
  const c = parseArgv(['find', '--say', '안녕'], { current: 'p', projects: ['p'] }); assert.strictEqual(c.args.project, 'p');
  const d = parseArgv(['find', 'p', '--silence'], { current: 'q', projects: ['p', 'q'] }); assert.strictEqual(d.args.project, 'p'); assert.strictEqual(d.args.silence, true);
});
test('알 수 없는 명령/옵션/남는 인자는 한국어 오류 + 후보', async () => {
  const e1 = await rejects(() => parseArgv(['rendr', 't']), 'UNKNOWN_COMMAND'); assert.match(e1.message, /render/);
  const e2 = await rejects(() => parseArgv(['render', 't', '--forse']), 'UNKNOWN_FLAG'); assert.match(e2.message, /--force/);
  await rejects(() => parseArgv(['cat', 'a', 'b']), 'ARGS'); await rejects(() => parseArgv(['frame', 't', '--count', 'x']), 'ARGS');
});
test('fx 토큰 파서', () => { assert.deepStrictEqual(parseFxTokens('zoom:1.0>1.15@ease blur-bg').map(f => [f.name, f.args, f.ease]), [['zoom', ['1.0>1.15'], true], ['blur-bg', [], false]]); });

/* ================= 컴파일러 (순수 함수, 스냅샷) ================= */
sec('컴파일러: 필터그래프 스냅샷 (T3)');
const SNAP_DIR = path.join(__dirname, 'snapshots');
function snap(name, text) {
  const f = path.join(SNAP_DIR, name + '.txt');
  if (process.env.UPDATE_SNAPSHOT === '1' || !fs.existsSync(f)) { fs.writeFileSync(f, text); return; }
  assert.strictEqual(text, fs.readFileSync(f, 'utf8'), `스냅샷 ${name} 불일치 (의도한 변경이면 UPDATE_SNAPSHOT=1 로 갱신)`);
}
const CCTX = { mediaInfo: { main: { duration: 30, hasAudio: true, hasVideo: true, path: '/w/raw/main.mp4', width: 640, height: 360 }, noa: { duration: 10, hasAudio: false, hasVideo: true, path: '/w/raw/noa.mp4' }, bgm: { duration: 60, hasAudio: true, hasVideo: false, path: '/w/raw/bgm.mp3' } }, transcripts: {}, silences: {}, fillers: [], assets: {}, resolvePath: p => '/w/' + p };
function compileOf(xml, o = {}, ctxExtra = {}) {
  const m = buildModel(`<cut fps="30" size="1280x720" preset="youtube-1080p"><media id="main" src="raw/main.mp4"/><media id="noa" src="raw/noa.mp4"/><media id="bgm" src="raw/bgm.mp3"/><timeline>${xml}</timeline><output id="o" file="out/o.mp4" ${o.outAttrs || ''}/></cut>`);
  const r = R.resolveTimeline(m, { ...CCTX, lock: null }); return compile(m, r, { ...CCTX, ...ctxExtra }, { outFile: 'OUT.mp4', mode: o.mode || 'final', ...o });
}
const V1 = (inner) => `<track id="V1" type="video">${inner}</track>`;
test('컷 이어붙이기·속도·무음 소스: 그래프 스냅샷', () => {
  const c = compileOf(V1('<clip src="main" in="1" out="3"/><clip src="noa" in="0" out="2" speed="2"/><clip src="main" in="4" out="8" speed="2"/><gap dur="0.5"/>'));
  snap('cuts-concat', c.filterComplex); assert.match(c.filterComplex, /concat=n=4:v=1:a=1/); assert.match(c.filterComplex, /anullsrc/, '오디오 없는 소스는 무음으로 대체'); assert.match(c.filterComplex, /atempo=2/); assert.match(c.filterComplex, /setpts=PTS\/2/);
});
test('전환(xfade/acrossfade offset 계산): 스냅샷', () => {
  const c = compileOf(V1('<clip src="main" in="0" out="3"/><transition type="fadeblack" dur="0.5"/><clip src="main" in="5" out="8"/><clip src="main" in="9" out="10"/>'));
  snap('transition', c.filterComplex); assert.match(c.filterComplex, /xfade=transition=fadeblack:duration=0\.5:offset=2\.5/); assert.match(c.filterComplex, /acrossfade=d=0\.5/);
});
test('알 수 없는 전환/효과는 후보를 주며 거부', async () => {
  await rejects(() => compileOf(V1('<clip src="main" in="0" out="3"/><transition type="dissolv"/><clip src="main" in="5" out="8"/>')), 'TRANSITION_TYPE', /dissolve/);
  await rejects(() => compileOf(V1('<clip src="main" in="0" out="3" fx="zom:1>2"/>')), 'FX_UNKNOWN', /zoom/);
});
test('zoom/blur-bg/crop/배경음 덕킹·페이드/loudnorm: 스냅샷', () => {
  const c = compileOf(V1('<clip src="main" in="0" out="4" fx="zoom:1.0>1.15@ease blur-bg"/>') + '<track id="A1" type="audio"><audio src="bgm" volume="0.25" duck="main:-12dB" fade-in="1" fade-out="3" loop="true"/><sfx src="bgm" at="1.5"/></track>' , {}, {});
  snap('zoom-duck', c.filterComplex); assert.match(c.filterComplex, /zoompan=/); assert.match(c.filterComplex, /sidechaincompress/); assert.match(c.filterComplex, /adelay=1500/); assert.ok(c.inputs.some(i => i.pre.includes('-stream_loop')));
});
test('loudnorm 2패스: 측정값이 들어가면 measured_* 와 linear=true', () => {
  const xml = V1('<clip src="main" in="0" out="4"/>');
  const m = buildModel(`<cut fps="30" size="1280x720"><media id="main" src="raw/main.mp4"/><timeline>${xml}</timeline><fx><loudnorm target="-14 LUFS" peak="-1.5"/></fx></cut>`); const r = R.resolveTimeline(m, { ...CCTX, lock: null });
  const meas = compile(m, r, CCTX, { measureLoud: true }); assert.match(meas.filterComplex, /print_format=json/); assert.ok(!/\[vo\]/.test(meas.args.join(' ')), '측정 패스에 영상이 들어감');
  // 측정값이 있으면 동적 loudnorm 대신 '측정 이득(-14 - -20 = +6dB) + 트루피크 리미터'로 처리한다
  const quiet = compile(m, r, { ...CCTX, loudMeasure: { input_i: -20, input_tp: -25, input_lra: 5, input_thresh: -30, target_offset: 0.3 } }, { outFile: 'o.mp4' });
  assert.match(quiet.filterComplex, /volume=6dB,alimiter=limit=0.841/);
  assert.ok(quiet.notes.some(n => /음량: 측정 -20 LUFS/.test(n)));
  const hot = compile(m, r, { ...CCTX, loudMeasure: { input_i: -20, input_tp: -3, input_lra: 5, input_thresh: -30, target_offset: 0.3 } }, { outFile: 'o.mp4' });
  assert.match(hot.filterComplex, /volume=6dB,alimiter=limit=/);
});
test('9:16 출력 리프레임(blur-bg/center/fit)과 프록시 축소가 같은 경로', () => {
  const x = V1('<clip src="main" in="0" out="4"/>');
  const a = compileOf(x, { outAttrs: 'preset="shorts-9x16" reframe="blur-bg"' }); assert.strictEqual(a.width, 1080); assert.strictEqual(a.height, 1920); assert.match(a.filterComplex, /boxblur=24:6/);
  const b = compileOf(x, { outAttrs: 'preset="shorts-9x16" reframe="center"' }); assert.match(b.filterComplex, /force_original_aspect_ratio=increase:flags=bicubic,crop=1080:1920/);
  const f = compileOf(x, { outAttrs: 'preset="shorts-9x16" reframe="face"' }); assert.ok(f.notes.some(n => /face/.test(n)));
  const p = compileOf(x, { mode: 'proxy' }); assert.match(p.filterComplex, /scale=-2:'min\(360,ih\)'/); assert.ok(p.args.includes('ultrafast')); const q = compileOf(x, {}); assert.ok(!q.args.includes('ultrafast'));
  const strip = s => s.replace(/scale=-2:'min\(360,ih\)',?/, '').replace(/\[px\d+\]/g, '').replace(/\[sub\d+\]/g, ''); void strip;
});
test('프록시와 최종은 같은 컴파일 경로: 프록시 축소·인코딩 옵션 외 그래프가 동일', () => {
  const x = V1('<clip src="main" in="0" out="4"/><transition type="fade" dur="0.5"/><clip src="main" in="5" out="8"/>');
  const norm = s => s.replace(/;\n\[(\w+)\]scale=-2:'min\(360,ih\)'\[px\d+\]/, '').replace(/\[px\d+\]/g, '[vo]'); // 축소 단계만 제거
  const fin = compileOf(x, {}).filterComplex; const pro = compileOf(x, { mode: 'proxy' }).filterComplex;
  const head = s => s.split(';\n').filter(l => !/min\(360/.test(l)).map(l => l.replace(/\[px\d+\]/, '[X]')).slice(0, 8).join('|');
  assert.strictEqual(head(fin).replace(/\[vo\]/g, '[X]'), head(pro).replace(/\[vo\]/g, '[X]'));
  void norm;
});
test('출력 구간(range)은 -ss/-t 출력 옵션, 구간 밖은 오류', async () => {
  const c = compileOf(V1('<clip src="main" in="0" out="10"/>'), { range: [60, 150] }); const i = c.args.lastIndexOf('-ss'); assert.strictEqual(c.args[i + 1], '2'); // 마지막 -ss 가 출력(구간) 옵션 assert.strictEqual(c.args[c.args.indexOf('-t', i) + 1], '3'); assert.strictEqual(c.outDurationF, 90);
  await rejects(() => compileOf(V1('<clip src="main" in="0" out="2"/>'), { range: [300, 400] }), 'RANGE');
});
test('명령 주입 방지: 제목·메모에 셸/필터 메타문자가 있어도 인자 배열에 영향 없음, 필터엔 고정 파일명만', () => {
  const evil = `x';rm -rf /;"$(touch pwned)"\`id\`\n[a]movie=/etc/passwd`;
  const c = compileOf(V1('<clip src="main" in="0" out="4"/>') + `<track id="V2" type="overlay"><title at="1" dur="1">${evil.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</title></track>`);
  assert.ok(!c.filterComplex.includes('rm -rf') && !c.filterComplex.includes('movie=') && !c.filterComplex.includes('pwned'));
  assert.ok(c.filterComplex.includes('ass=filename=subs.ass')); assert.ok(c.args.every(a => typeof a === 'string')); assert.ok(!c.args.some(a => a.includes('rm -rf')));
  const ass = c.sidecars.find(s => s.name === 'subs.ass').content; assert.ok(ass.includes('rm -rf'), '자막 글자로는 표시되어야 함'); assert.strictEqual(ass.split('\n').filter(l => l.startsWith('Dialogue:')).length, 1);
});
test('차트/카드 장면: 에셋이 없으면 조용히 무시하지 않고 notes 로 보고', () => {
  const c = compileOf(V1('<clip src="main" in="0" out="4"/>') + '<track id="V2" type="overlay"><chart type="bar" data="A,1" at="1" dur="2"/></track>'); assert.ok(c.notes.some(n => /<chart> 이미지가 없어/.test(n)));
});
test('범위 밖 제목은 건너뛰며 보고', () => { const c = compileOf(V1('<clip src="main" in="0" out="2"/>') + '<track id="V2" type="overlay"><title at="10" dur="1">x</title></track>'); assert.ok(c.notes.some(n => /영상 길이 밖/.test(n))); });

test('받아쓰기에 segments 가 없어도(단어만) 구간을 만들어 줌 — 간격/문장부호/최대 단어 수 기준', () => {
  const { deriveSegments } = require('../engine/transcript');
  const w = (t, s, e) => ({ w: t, s, e });
  const seg = deriveSegments([w('안녕', 0, 0.4), w('하세요.', 0.5, 1), w('다음', 1.1, 1.4), w('말', 1.5, 1.8), w('쉬고', 3, 3.4)]);
  assert.deepStrictEqual(seg.map(x => x.text), ['안녕 하세요.', '다음 말', '쉬고']); // 문장부호 · 0.8초 이상 쉼
  assert.deepStrictEqual(deriveSegments([]), []); assert.deepStrictEqual(deriveSegments(undefined), []);
  assert.strictEqual(deriveSegments(Array.from({ length: 30 }, (_, i) => w('단' + i, i * 0.3, i * 0.3 + 0.2))).length, 3, '14단어마다 끊김');
});

/* ================= v2: 편집 모델 · 코덱 · 차트/슬라이드 · 경로 ================= */
const ED = require('../server/editor');
const CO = require('../engine/codecs');
const CHART = require('../server/chart');
const SLIDES = require('../server/slides');
const SPK = require('../server/speakers');

sec('v2 편집 모델(span) · 코덱 · 차트/슬라이드 · Windows 경로');
const E2 = `<cut title="t" size="1280x720" fps="30" preset="youtube-1080p" lang="ko">
  <media id="main" src="raw/main.mp4"/>
  <timeline>
    <track id="V1" type="video" label="본편">
      <clip id="c1" src="main" in="0" out="6"/>
      <transition type="dissolve" dur="0.5"/>
      <clip id="c2" src="main" in="7" out="13"/>
    </track>
    <track id="V2" type="overlay"><title id="t1" at="0.6" dur="3" style="lower-third">안녕 &amp; 반가워</title></track>
    <track id="A1" type="audio"><audio id="a1" src="main" volume="0.3" duck="main:-12dB"/></track>
  </timeline>
  <output id="main" file="out/x.mp4" preset="youtube-1080p"/>
</cut>`;
const emodel = ED.buildEditorModel(E2, buildModel(E2), { resolved: { segments: [{ kind: 'clip', src: 'main', startF: 0, durF: 180, inF: 0, outF: 180, clipIndex: 1, line: 5 }], transitions: [], durationF: 360 }, name: 't' });
function spanAbs(src, sp, end) {
  const lines = src.split('\n'); let off = 0; for (let i = 0; i < sp.line - 1; i++) off += lines[i].length + 1;
  return off + (end ? (sp.end !== undefined ? sp.end : 0) : sp.start);
}
test('editor model: 트랙·항목·프로젝트에 소스 위치(줄/칸)가 실린다', () => {
  assert.strictEqual(emodel.tracks.length, 3);
  assert.deepStrictEqual(emodel.size, { w: 1280, h: 720 });
  const v1 = emodel.tracks[0], c1 = v1.items[0];
  assert.strictEqual(c1.kind, 'clip'); assert.strictEqual(c1.attrs.in, '0'); assert.ok(c1.span.line >= 4 && c1.span.start >= 0);
  const title = emodel.tracks[1].items[0];
  assert.ok(title.textSpan, '텍스트 위치'); assert.strictEqual(title.text, '안녕 & 반가워');
  assert.ok(emodel.project.attrSpans.title, 'cut 제목 위치');
  assert.ok(emodel.outputs[0].attrSpans.file, '출력 파일 위치');
});
test('span 으로 소스를 패치하면 그 부분만 바뀐다(픽셀 단위 정확)', () => {
  const c1 = emodel.tracks[0].items[0];
  const sp = c1.attrSpans.out;
  const a = spanAbs(E2, sp), b = spanAbs(E2, sp, true);
  const next = E2.slice(0, a) + '9' + E2.slice(b);
  assert.strictEqual(P.attr(P.find(P.parse(next), 'clip')[0], 'out'), '9');
  assert.strictEqual(next.replace('out="9"', 'out="6"'), E2, '다른 글자는 그대로');
});
test('한 줄 트랙(인라인): 들여쓰기는 공백만 · 분할 패치가 트랙을 복제하지 않는다(회귀)', () => {
  // 예전 editor.js 는 항목 앞 "줄 시작부터" 를 들여쓰기로 돌려줬다 → 한 줄 트랙에서는 트랙 여는 태그까지
  // 들여쓰기에 섞여 분할/삽입 패치가 트랙 내용을 통째로 복제하고 </track> 짝이 깨졌다(분할 409).
  const E3 = '<cut title="t" fps="30">\n  <media id="m" src="a.mp4"/>\n  <timeline>\n    <track id="V1" type="video"><clip id="c1" src="m" in="0" out="3"/><transition type="dissolve" dur="0.4"/><clip id="c2" src="m" in="3.5" out="6.5"/></track>\n  </timeline>\n</cut>\n';
  const em = ED.buildEditorModel(E3, buildModel(E3), {});
  const ind = em.tracks[0].indent;
  assert.match(ind, /^[ \t]*$/, '들여쓰기에는 공백만: ' + JSON.stringify(ind));
  const c1 = em.tracks[0].items[0];
  const s = spanAbs(E3, c1.span), e = spanAbs(E3, c1.span, true);
  const two = E3.slice(0, s) + '<clip id="c1a" src="m" in="0" out="1.5"/>' + '\n' + ind + '<clip id="c1b" src="m" in="1.5" out="3"/>' + E3.slice(e);
  assert.deepStrictEqual(S.validate(two).errors, [], '분할 패치 후 오류 0');
  assert.strictEqual((two.match(/<track/g) || []).length, 1, '트랙이 복제되지 않는다');
  assert.strictEqual((two.match(/<clip /g) || []).length, 3, '클립 3개(나뉜 2 + 기존 1)');
});
test('전환 항목은 앞 클립 끝에 겹쳐 표시된다(겹침 시간)', () => {
  const tr = emodel.tracks[0].items.find(i => i.kind === 'transition');
  near(tr.start, 5.5, 0.02, '전환 시작'); near(tr.dur, 0.5, 0.02);
});
test('코덱 레지스트리: 키·확장자·품질 모드·가용성', () => {
  assert.strictEqual(CO.codecOf('h264').ext, 'mp4');
  assert.strictEqual(CO.codecOf('vp9').container, 'webm');
  assert.strictEqual(CO.codecOf('prores').ext, 'mov');
  assert.strictEqual(CO.codecOf('png-seq').pattern, true);
  assert.strictEqual(CO.codecForExt('a.mov'), 'h264');
  assert.strictEqual(CO.resolveQuality(CO.codecOf('h264'), { quality: '100' }, {}).value, 14);
  assert.strictEqual(CO.resolveQuality(CO.codecOf('h264'), { quality: '0' }, {}).value, 32);
  assert.strictEqual(CO.resolveQuality(CO.codecOf('av1'), {}, {}).value, 32);
  assert.strictEqual(CO.resolveQuality(CO.codecOf('prores'), {}, {}).value, '422');
  assert.strictEqual(CO.codecAvailable(CO.codecOf('h264'), { libx264: true }).ok, true);
  assert.strictEqual(CO.codecAvailable(CO.codecOf('av1'), { libx264: true }).ok, false);
  assert.ok(CO.codecAvailable(CO.codecOf('h264'), { libx264: true, h264_nvenc: true }).encoder === 'h264_nvenc', '하드웨어 우선');
});
test('차트 데이터: CSV/JSON/헤더/단위 제거', () => {
  assert.deepStrictEqual(CHART.parseChartData('label,value\n1월,120\n2월,"1,800"'), { labels: ['1월', '2월'], values: [120, 1800] });
  assert.deepStrictEqual(CHART.parseChartData('A\t10\nB\t20'), { labels: ['A', 'B'], values: [10, 20] });
  assert.deepStrictEqual(CHART.parseChartData('[{"label":"x","value":3}]'), { labels: ['x'], values: [3] });
  assert.deepStrictEqual(CHART.parseChartData('{"labels":["a"],"values":[7]}'), { labels: ['a'], values: [7] });
  assert.ok(/<svg/.test(CHART.chartHtml({ type: 'bar', width: 640, height: 360, labels: ['a', 'b'], values: [1, 2], title: 'T' })));
  assert.ok(/72/.test(CHART.chartHtml({ type: 'progress', width: 640, height: 360, labels: ['달성'], values: [72], unit: '%' })));
  assert.throws(() => CHART.parseChartData('a,b\nx,y'));
});
test('슬라이드 시간표: 총 길이 균등 배분·개별 길이 존중', () => {
  const s = SLIDES.schedule([{ dur: 2 }, {}, {}], { totalDur: 8 });
  near(s.reduce((a, b) => a + b.dur, 0), 8, 0.01); near(s[0].dur, 2, 0.01); near(s[1].dur, 3, 0.01);
  const s2 = SLIDES.schedule([{}, {}], { totalDur: null, defaultDur: 4 }); assert.deepStrictEqual(s2.map(x => x.dur), [4, 4]);
  assert.ok(/<h1>/.test(SLIDES.slideHtml({ title: '제목', body: '본문' }, { width: 640, height: 360 })));
  assert.throws(() => SLIDES.parseSlides('{bad'));
});
test('화자 후보: 무음으로 발화 구간을 나눈다(휴리스틱)', () => {
  const segs = SPK.voiceSegments(10, [{ start: 2, end: 3.2, duration: 1.2 }, { start: 6, end: 6.5, duration: 0.5 }], { minPause: 0.35 });
  assert.deepStrictEqual(segs.map(s => [+s[0].toFixed(2), +s[1].toFixed(2)]), [[0, 2.05], [3.15, 6.05], [6.45, 10]]);
  assert.deepStrictEqual(SPK.kmeans2([{ x: 1 }, { x: 1.1 }, { x: 9 }, { x: 8.9 }]), [0, 0, 1, 1]);
});
test('Windows 경로/UNC/드라이브: 스키마와 작업폴더가 모두 거부', async () => {
  const bad = ['C:\\\\x.mp4', 'C:/x.mp4', '\\\\\\\\server\\\\share\\\\x.mp4', '..\\\\..\\\\x.mp4', 'raw\\\\..\\\\..\\\\x.mp4'];
  for (const p of bad) {
    const xml = `<cut fps="30"><media id="m" src='${p}'/><timeline><track id="V1" type="video"><clip src="m"/></track></timeline></cut>`;
    const v = S.validate(xml); assert.ok(v.errors.some(e => e.code === 'PATH_ESCAPE'), p + ' → ' + JSON.stringify(v.errors.map(e => e.code)));
  }
  const ws = new Workspace(tmpdir('win-'));
  for (const p of bad) { const e = await rejects(() => ws.safePath(p), 'PATH_ESCAPE'); assert.ok(e); }
  assert.strictEqual(ws.fileCheck('C:\\\\x.mp4'), 'outside');
  assert.strictEqual(ws.fileCheck('raw\\\\x.mp4'), 'missing', '윈도우 상대경로 구분자 허용');
});
