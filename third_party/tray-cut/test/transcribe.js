'use strict';
/* 받아쓰기(whisper.cpp) 테스트: 구간 계획·자막 다듬기(단위) + 실제 음성 3케이스 + 긴 파일 구간 분할(실연동).
   whisper-cli/모델이 없는 환경에서는 실연동 테스트만 건너뛴다(단위 테스트는 항상 실행). */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { test, sec, assert, near, tmpdir } = require('./harness');
const Tx = require('../server/transcribe');
const F = require('../server/ffmpeg');
const CAP = require('../engine/captions');

const FIX = path.join(__dirname, 'fixtures');
const HAS_FF = !!(F.findBinary('ffmpeg') && F.findBinary('ffprobe'));
const ST = Tx.asrStatus(Tx.DEFAULT_MODEL);
const skipAsr = !HAS_FF ? 'ffmpeg 없음' : !ST.ready ? `whisper 준비 안 됨(${ST.missing.join(', ')})` : undefined;
const OUT = tmpdir('asr-');

/* 글자 단위 유사도(공백·문장부호 제거) — 오인식이 어느 정도인지 수치로 남긴다 */
function norm(s) { return String(s || '').toLowerCase().replace(/[\s.,?!…。？！'"“”‘’()\[\]-]/g, ''); }
function levenshtein(a, b) {
  const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[n];
}
function similarity(a, b) { const x = norm(a), y = norm(b); return x.length + y.length ? 1 - levenshtein(x, y) / Math.max(x.length, y.length) : 1; }
const allText = tr => (tr.cues || []).map(c => c.text).join(' ');

sec('받아쓰기 단위: 구간 계획 · 자막 다듬기 · SRT/VTT');
test('planChunks: 짧은 파일은 1구간, 긴 파일은 무음 가운데로 경계를 옮긴다', () => {
  assert.deepStrictEqual(Tx.planChunks(10, []).length, 1);
  const sil = [{ start: 58.5, end: 61.5, duration: 3 }, { start: 118.0, end: 122.0, duration: 4 }];
  const ch = Tx.planChunks(130, sil, { chunkSec: 60, windowSec: 8 });
  assert.strictEqual(ch.length, 3, JSON.stringify(ch));
  near(ch[0].end, 60, 0.001); near(ch[1].end, 120, 0.001); near(ch[2].end, 130, 0.001);
  assert.strictEqual(ch[0].start, 0); assert.strictEqual(ch[1].start, ch[0].end);
  // 무음이 창 밖이면 고정 경계
  const ch2 = Tx.planChunks(130, [{ start: 20, end: 21, duration: 1 }], { chunkSec: 60, windowSec: 4 });
  near(ch2[0].end, 60, 0.001);
});
test('reflowCues: 긴 큐를 두 줄 이내로 나누고 시간은 글자 비례로 배분', () => {
  const cues = [{ start: 2, end: 8, text: '오늘은 영상 편집기의 받아쓰기 기능을 시험합니다 자막이 정확하게 만들어지는지 확인해 주세요' }];
  const out = CAP.reflowCues(cues, { maxChars: 18, maxLines: 2 });
  assert.ok(out.length >= 2, `나뉜 큐 ${out.length}`);
  for (const c of out) { assert.ok(c.lines.length <= 2, c.lines.join('/')); for (const l of c.lines) assert.ok(l.length <= 18, `줄 ${l.length}자: ${l}`); }
  near(out[0].start, 2, 0.01); near(out[out.length - 1].end, 8, 0.01);
  for (let i = 1; i < out.length; i++) assert.ok(out[i].start >= out[i - 1].start - 1e-9, '시간 역전');
  assert.strictEqual(out.map(c => c.text).join(' '), cues[0].text);
});
test('SRT/VTT: 쓰고 다시 읽으면 같은 큐가 나온다', () => {
  const cues = [{ start: 1.5, end: 3.25, text: '안녕하세요', lines: ['안녕하세요'] }, { start: 3.25, end: 5, text: '반갑습니다', lines: ['반갑습니다'] }];
  const srt = CAP.toSrt(cues); const back = CAP.parseSrt(srt);
  assert.strictEqual(back.length, 2); near(back[0].start, 1.5, 0.001); near(back[1].end, 5, 0.001); assert.deepStrictEqual(back[0].lines, ['안녕하세요']);
  const vtt = CAP.toVtt(cues); assert.match(vtt, /^WEBVTT\n/); const vb = CAP.parseVtt(vtt);
  assert.strictEqual(vb.length, 2); near(vb[0].start, 1.5, 0.001); assert.deepStrictEqual(vb[1].lines, ['반갑습니다']);
});
test('받아쓰기 준비 상태 보고(바이너리·모델 경로·없는 것)', () => {
  const s = Tx.asrStatus('base'); assert.ok('binary' in s && 'model' in s && Array.isArray(s.missing));
  assert.ok(Tx.MODELS.includes('base') && Tx.MODELS.includes('small'));
  assert.ok(Tx.modelDirs().some(d => d.endsWith(path.join('tray-cut', 'models'))), Tx.modelDirs().join(','));
});

sec('받아쓰기 실연동: 실제 음성 3케이스 (whisper.cpp)');
const KO_SCRIPT = '안녕하세요. 오늘은 영상 편집기의 받아쓰기 기능을 시험합니다. 자막이 정확하게 만들어지는지 확인해 주세요.';
const JFK = 'And so my fellow Americans ask not what your country can do for you ask what you can do for your country';
const RESULT = {};

test('한국어 짧은 클립(-l ko): 자막·단어 시간·언어가 맞고 SRT 로 저장된다', async () => {
  const dir = path.join(OUT, 'ko');
  const t0 = Date.now();
  const tr = await Tx.transcribe(path.join(FIX, 'ko-short.wav'), dir, { lang: 'ko' });
  RESULT.ko = { ms: Date.now() - t0, text: allText(tr), cueCount: tr.cues.length, words: tr.words.length };
  assert.strictEqual(tr.language, 'ko');
  assert.strictEqual(tr.engine, 'whisper.cpp');
  assert.ok(tr.cues.length >= 2, `큐 ${tr.cues.length}`);
  const sim = similarity(allText(tr), KO_SCRIPT);
  RESULT.ko.similarity = +sim.toFixed(4);
  assert.ok(sim >= 0.8, `유사도 ${sim.toFixed(3)} (인식: ${allText(tr)})`);
  for (const c of tr.cues) { assert.ok(c.end > c.start); assert.ok(c.text.trim().length > 0); }
  for (let i = 1; i < tr.words.length; i++) assert.ok(tr.words[i].s >= tr.words[i - 1].s - 1e-6, '단어 시간 역전');
  assert.ok(tr.words.every(w => w.s >= 0 && w.e <= tr.duration + 0.05));
  const back = CAP.parseSrt(tr.srt); assert.deepStrictEqual(back.map(c => Math.round(c.start * 100) / 100), tr.cues.map(c => Math.round(c.start * 100) / 100));
  assert.ok(fs.existsSync(path.join(dir, 'transcript.json')) === false); // 함수는 파일을 쓰지 않는다(호출자 저장)
}, { skip: skipAsr });
test('영어 클립(-l auto): 자동 감지로 en 을 찾고 문장이 정확하다', async () => {
  const t0 = Date.now();
  const tr = await Tx.transcribe(path.join(FIX, 'jfk.wav'), path.join(OUT, 'en'), { lang: 'auto' });
  RESULT.en = { ms: Date.now() - t0, language: tr.language, text: allText(tr), similarity: +similarity(allText(tr), JFK).toFixed(4) };
  assert.strictEqual(tr.language, 'en');
  assert.ok(RESULT.en.similarity >= 0.9, `유사도 ${RESULT.en.similarity} (인식: ${allText(tr)})`);
  assert.ok(tr.cues.length >= 2 && tr.cues.length <= 8, `큐 ${tr.cues.length}`);
}, { skip: skipAsr });
test('무음(3초): 환각 없이 자막 0개', async () => {
  const t0 = Date.now();
  const tr = await Tx.transcribe(path.join(FIX, 'silence.wav'), path.join(OUT, 'sil'), { lang: 'ko' });
  RESULT.silence = { ms: Date.now() - t0, cues: tr.cues.length, srt: tr.srt };
  assert.strictEqual(tr.cues.length, 0, `무음인데 자막: ${JSON.stringify(tr.cues)}`);
  assert.strictEqual(tr.srt, '');
}, { skip: skipAsr });
test('긴 파일(130초): 60초 구간으로 나눠도 시간이 이어지고 문장이 빠지지 않는다', async () => {
  const long = path.join(OUT, 'long.wav');
  const r = await F.run(F.requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-stream_loop', '12', '-i', path.join(FIX, 'ko-short.wav'), '-c', 'copy', long]);
  assert.strictEqual(r.code, 0, r.stderr.slice(-200));
  const p = await require('../server/analyze').probe(long); near(p.duration, 130.65, 0.1);
  const t0 = Date.now();
  const tr = await Tx.transcribe(long, path.join(OUT, 'long'), { lang: 'ko', chunkSec: 60 });
  RESULT.long = { ms: Date.now() - t0, chunks: tr.chunks.length, cues: tr.cues.length, boundaries: tr.chunks.map(c => +c.start.toFixed(2)) };
  assert.ok(tr.chunks.length >= 3, `구간 ${tr.chunks.length}`);
  assert.ok(tr.cues.length >= 34 && tr.cues.length <= 44, `큐 ${tr.cues.length} (13회 반복 × 3문장 기대)`);
  assert.ok(tr.cues[0].start < 1.0, `첫 자막 ${tr.cues[0].start}`);
  assert.ok(tr.cues[tr.cues.length - 1].end > p.duration - 2.5, `마지막 자막 ${tr.cues[tr.cues.length - 1].end} / ${p.duration}`);
  for (let i = 1; i < tr.cues.length; i++) {
    assert.ok(tr.cues[i].start >= tr.cues[i - 1].start, '큐 시간 역전');
    assert.ok(tr.cues[i].start - tr.cues[i - 1].end < 4.0, `구간 사이 빈틈 ${tr.cues[i].start - tr.cues[i - 1].end}초 (경계 ${i})`);
  }
  // 반복 경계(약 60.3·120.6초)에 말이 잘려 사라지지 않았는지: 경계 ±3초 안에 자막이 있어야 한다
  for (const b of tr.chunks.slice(1)) assert.ok(tr.cues.some(c => Math.abs(c.start - b.start) < 4), `경계 ${b.start} 근처 자막 없음`);
  const sim = similarity(allText(tr), Array(13).fill(KO_SCRIPT).join(' '));
  RESULT.long.similarity = +sim.toFixed(4);
  assert.ok(sim > 0.8, `전체 유사도 ${sim.toFixed(3)}`);
}, { skip: skipAsr });
test('준비 상태·모델 크기 기록(용량·정확도 균형 보고용)', () => {
  for (const [k, v] of Object.entries(RESULT)) console.log(`      · ${k}: ${JSON.stringify(v)}`);
  const mp = Tx.findModel('base'); assert.ok(mp, 'base 모델');
  const mb = fs.statSync(mp).size;
  assert.ok(mb > 100e6 && mb < 200e6, `base 모델 크기 ${(mb / 1e6).toFixed(0)}MB`);
  const sm = Tx.findModel('small'); if (sm) console.log(`      · small 모델: ${(fs.statSync(sm).size / 1e6).toFixed(0)}MB (${sm})`);
  fs.writeFileSync(path.join(__dirname, 'asr-last.json'), JSON.stringify({ at: new Date().toISOString(), model: Tx.asrStatus('base'), result: RESULT }, null, 2));
});
