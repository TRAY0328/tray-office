'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, sec, assert, rejects, near, tmpdir } = require('./harness');
const F = require('../server/ffmpeg');
const A = require('../server/analyze');
const PL = require('../server/pipeline');
const { COMMANDS } = require('../server/api');
const { Workspace } = require('../server/workspace');
const { makeVideo, makeTone, makeImage } = require('../server/synth');
const { review } = require('../server/reviewer');
const { auto } = require('../server/auto');

const HAS_FF = !!(F.findBinary('ffmpeg') && F.findBinary('ffprobe'));
const skip = HAS_FF ? undefined : 'ffmpeg 없음 — 렌더 실검증 불가';
const T = (name, fn) => test(name, fn, { skip });

const W = tmpdir('media-'); const ws = HAS_FF ? new Workspace(W) : null;
const RAW = path.join(W, 'raw');
const perf = { env: { cpu: os.cpus()[0] && os.cpus()[0].model, cores: os.cpus().length, os: `${os.type()} ${os.release()}`, node: process.version, ffmpeg: null }, runs: [] };
const sh = {}; // 원본 해시
const run = async (cmd, args, ctx = {}) => COMMANDS[cmd].run({ ws, progress() {}, log() {}, ...ctx }, args);
const proj = (name, body, head = '') => fs.writeFileSync(path.join(W, name + '.cut.html'), `<cut title="${name}" size="640x360" fps="30" preset="youtube-1080p"><media id="main" src="raw/main.mp4"/><media id="bgm" src="raw/bgm.mp3"/>${head}<timeline>${body}</timeline><output id="main" file="out/${name}.mp4" preset="youtube-1080p"/></cut>`);
const V1 = x => `<track id="V1" type="video">${x}</track>`;
const probe = f => A.probe(f);
async function ff(args) { const r = await F.run(F.requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', ...args]); return r.stderr; }
async function yavg(png) { const e = await ff(['-i', png, '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-f', 'null', '-']); return Number(/YAVG=([\d.]+)/.exec(e)[1]); }
async function bandMean(file, hz, t0, dur) { const e = await ff(['-ss', String(t0), '-t', String(dur), '-i', file, '-vn', '-af', `bandpass=f=${hz}:width_type=h:w=40,bandpass=f=${hz}:width_type=h:w=40,bandpass=f=${hz}:width_type=h:w=40,volumedetect`, '-f', 'null', '-']); return Number(/mean_volume:\s*(-?[\d.]+)/.exec(e)[1]); }
const timed = async (label, fn, info) => { const t = Date.now(); const r = await fn(); perf.runs.push({ label, ms: Date.now() - t, ...info }); return r; };
const fx = f => f && f.files ? f.files[0] : f;

sec('합성 미디어 · 분석 (T2)');
T('합성 영상/오디오/이미지 생성 (lavfi, 외부 파일 불필요)', async () => {
  perf.env.ffmpeg = (await F.version('ffmpeg')).version;
  await makeVideo({ file: path.join(RAW, 'main.mp4'), dur: 12 }); await makeTone(path.join(RAW, 'bgm.mp3'), { dur: 20 });
  await makeImage(path.join(RAW, 'logo.png'), { w: 200, h: 80, color: '0xff3366' }); await makeImage(path.join(RAW, 'bg.png'), { w: 640, h: 360, color: '0x118833' });
  const p = await probe(path.join(RAW, 'main.mp4')); assert.deepStrictEqual([p.width, p.height, p.fps, p.hasAudio], [640, 360, 30, true]); near(p.duration, 12, 0.05);
  for (const f of fs.readdirSync(RAW)) sh[f] = await A.sha256File(path.join(RAW, f));
});
T('분석: 무음 구간이 실제 삽입 위치(3.0~5.5, 9.0~10.0)와 ±0.05초 일치', async () => {
  proj('an', V1('<clip src="main"/>')); const t0 = Date.now();
  const rep = await run('analyze', { project: 'an', media: 'main' }); perf.runs.push({ label: '분석(probe+무음+음량+장면+프레임+시트)', ms: Date.now() - t0, input: '12s 640x360 30fps' });
  const s = JSON.parse(fs.readFileSync(path.join(rep.main.dir, 'silences.json'), 'utf8')).silences;
  assert.strictEqual(s.length, 2); near(s[0].start, 3.0, 0.05); near(s[0].end, 5.5, 0.05); near(s[1].start, 9.0, 0.05); near(s[1].end, 10.0, 0.05);
});
T('분석 산출물: probe/loudness/scenes/frames + 컨택트 시트(JPEG, 비어있지 않음)', async () => {
  const d = path.join(W, '.tray-cut/an/analysis/main');
  const l = JSON.parse(fs.readFileSync(path.join(d, 'loudness.json'), 'utf8')); assert.ok(Number.isFinite(l.integrated) && Number.isFinite(l.truePeak) && l.integrated < 0);
  const fr = JSON.parse(fs.readFileSync(path.join(d, 'frames.json'), 'utf8')); assert.ok(fr.length >= 3, `프레임 ${fr.length}`); near(fr[0].time, 0, 0.1); assert.ok(fr[1].time >= 4.5);
  assert.ok(fs.statSync(path.join(d, 'contact-sheet.jpg')).size > 3000); assert.ok(fs.existsSync(path.join(d, 'scenes.json'))); assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d, 'probe.json'), 'utf8')).hasAudio, true);
});
T('분석 캐시: 같은 입력은 재계산 안 함(cached), --force 는 재계산', async () => {
  const t0 = Date.now(); const rep = await run('analyze', { project: 'an', media: 'main' }); const ms = Date.now() - t0;
  assert.ok(Object.values(rep.main.steps).filter(x => x !== 'off').every(x => x === 'cached'), JSON.stringify(rep.main.steps)); perf.runs.push({ label: '분석 재실행(캐시 적중)', ms });
  const rep2 = await run('analyze', { project: 'an', media: 'main', force: true }); assert.strictEqual(rep2.main.steps.silence, 'done');
});
T('ASR 바이너리/모델이 없으면 크래시 없이 unavailable + 한국어 안내(나머지 분석은 정상)', async () => {
  const rep = await run('analyze', { project: 'an', media: 'main', asr: 'ko', model: 'small' });
  if (F.findBinary('whisper-cli')) return; // 설치된 환경이면 이 검사는 해당 없음
  assert.strictEqual(rep.main.steps.asr, 'unavailable'); assert.match(rep.main.asrError, /whisper/); assert.ok(rep.main.asrHint);
});
T('validate: 분석 후에는 원본 길이를 넘는 클립 범위도 오류로 잡음', async () => {
  proj('rng', V1('<clip src="main" in="0" out="50"/>')); fs.mkdirSync(path.join(W, '.tray-cut/rng/analysis/main'), { recursive: true }); fs.copyFileSync(path.join(W, '.tray-cut/an/analysis/main/probe.json'), path.join(W, '.tray-cut/rng/analysis/main/probe.json'));
  const r = await run('validate', { project: 'rng' }); assert.ok(r.errors.some(e => e.code === 'OUT_OF_RANGE')); assert.strictEqual(r.exitCode, 2);
});

sec('컴파일 + 렌더 (T3·T4): 전환·줌·속도·갭·자막·BGM');
const COMPLEX = V1('<clip src="main" in="0" out="3"/><transition type="dissolve" dur="0.5"/><clip src="main" in="5.5" out="9" speed="1"/><clip src="main" in="10" out="12" fx="zoom:1.0>1.2@ease"/><gap dur="0.5"/>')
  + '<track id="V2" type="overlay"><title at="1" dur="2" style="lower-third" anim="up">안녕하세요; "테스트" $(x) `id`</title></track><track id="A1" type="audio"><audio src="bgm" volume="0.3" duck="main:-12dB" fade-in="1" fade-out="1"/></track>';
T('프록시 렌더: 길이=계획(±1프레임), 영상·오디오 길이 차 < 0.05초, 진행률 콜백 호출', async () => {
  proj('cx', COMPLEX); let ticks = 0;
  const r = await timed('프록시(8.5s, 전환+줌+제목+BGM덕킹)', () => PL.render(ws, 'cx', { mode: 'proxy', progress: p => { if (p.percent !== undefined) ticks++; } }), { input: '8.5s 타임라인 → 640x360 draft' });
  near(r.durationSec, 8.5, 1 / 30 + 0.02); assert.ok(ticks >= 2); const p = await probe(r.file); assert.ok(Math.abs(p.vduration - p.aduration) < 0.05, `A/V 차 ${p.vduration} vs ${p.aduration}`); assert.deepStrictEqual([p.width, p.height], [640, 360]);
});
T('전환 없는 이어붙이기(concat) 뒤에 전환이 와도 렌더된다 — 분할 직후 타임라인', async () => {
  // 클립을 분할하면 앞 구간이 concat 으로 이어지고 그 뒤에 기존 전환이 남는다.
  // concat 출력 timebase(1/1000000)와 클립(1/fps)이 달라 xfade 가 거부하던 버그의 회귀 테스트.
  proj('spx', V1('<clip src="main" in="0" out="1.2"/><clip src="main" in="1.2" out="3"/><transition type="dissolve" dur="0.4"/><clip src="main" in="3.5" out="6.5"/>'));
  const r = await PL.render(ws, 'spx', { mode: 'proxy', force: true });
  near(r.durationSec, 1.2 + (1.8 - 0.4) + 3, 1 / 30 + 0.05);
  const p = await probe(r.file); assert.ok(Math.abs(p.vduration - p.aduration) < 0.05, `A/V 차 ${p.vduration} vs ${p.aduration}`);
});
T('최종 렌더: youtube-1080p 규격(1920x1080·30fps·H.264/AAC 48kHz 스테레오·yuv420p·키프레임 ≤2초)', async () => {
  const r = await timed('최종 1080p(8.5s)', () => PL.render(ws, 'cx', { mode: 'final', force: true }), { input: '8.5s 타임라인 → 1920x1080 30fps medium preset' });
  const p = await probe(r.file); assert.deepStrictEqual([p.width, p.height, p.fps, p.vcodec, p.acodec, p.sampleRate, p.channels, p.pixFmt], [1920, 1080, 30, 'h264', 'aac', 48000, 2, 'yuv420p']);
  near(p.duration, 8.5, 0.07); assert.ok(r.bytes < 20e6);
  // ffmpeg 7+ 일부 빌드는 -skip_frame nokey + showinfo 가 아무것도 출력하지 않는다 → ffprobe 로 프레임 플래그를 읽는다
  const kr = await F.run(F.requireBinary('ffprobe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=key_frame,pts_time', '-of', 'csv=p=0', r.file]);
  const ts = kr.stdout.split('\n').map(l => l.split(',')).filter(x => x[0] === '1').map(x => Number(x[1])).filter(Number.isFinite); assert.ok(ts.length >= 4, `키프레임 ${ts.length}`);
  for (let i = 1; i < ts.length; i++) assert.ok(ts[i] - ts[i - 1] <= 2.05, `키프레임 간격 ${ts[i] - ts[i - 1]}`); assert.ok(8.5 - ts[ts.length - 1] <= 2.05);
});
T('같은 출력에 --force 없이 다시 렌더하면 거부(EXISTS), 출력 경로 탈출 거부', async () => {
  await rejects(() => PL.render(ws, 'cx', { mode: 'final' }), 'EXISTS'); fs.writeFileSync(path.join(W, 'esc.cut.html'), fs.readFileSync(path.join(W, 'cx.cut.html'), 'utf8').replace('out/cx.mp4', '../escape.mp4'));
  const e = await rejects(() => PL.render(ws, 'esc', { mode: 'final' })); assert.ok(/경로|PATH/.test(e.message + e.code)); assert.ok(!fs.existsSync(path.join(W, '..', 'escape.mp4')));
});
T('렌더 후 임시 파일(.part, tmp)이 남지 않음', () => { assert.ok(!fs.readdirSync(path.join(W, 'out')).some(f => f.includes('.part'))); assert.ok(!fs.existsSync(path.join(W, '.tray-cut/cx/tmp')) || fs.readdirSync(path.join(W, '.tray-cut/cx/tmp')).length === 0); });
T('cut frame: 시점 PNG 생성(비어있지 않음), 서로 다른 시점은 다른 이미지', async () => {
  const a = await PL.frames(ws, 'cx', { at: 0.5, small: true }); const b = await PL.frames(ws, 'cx', { at: 4.0, small: true });
  assert.ok(fs.statSync(a.files[0]).size > 2000 && fs.statSync(b.files[0]).size > 2000); assert.notStrictEqual(await A.sha256File(a.files[0]), await A.sha256File(b.files[0]));
  const many = await PL.frames(ws, 'cx', { at: 0, count: 3, step: 1, small: true }); assert.strictEqual(many.files.length, 3);
  await rejects(() => PL.frames(ws, 'cx', { at: 99 }), 'RANGE');
});
T('제목 특수문자(; " $() ` 줄바꿈)가 안전하게 화면에 글자로 표시(명령 실행/렌더 실패 없음)', async () => {
  const withT = (await PL.frames(ws, 'cx', { at: 2.0, small: true })).files[0];
  proj('cx_not', COMPLEX.replace(/<title[\s\S]*?<\/title>/, '')); const without = (await PL.frames(ws, 'cx_not', { at: 2.0, small: true })).files[0];
  assert.notStrictEqual(await A.sha256File(withT), await A.sha256File(without), '제목이 화면에 나타나지 않음'); assert.ok(!fs.existsSync(path.join(W, 'pwned')) && !fs.existsSync('pwned'));
});
T('프록시 재렌더 시 직전본이 .prev.mp4 로 보존(A/B 비교용)', async () => { const r = await PL.render(ws, 'cx', { mode: 'proxy' }); assert.ok(fs.existsSync(r.file.replace(/\.mp4$/, '.prev.mp4'))); });
T('구간 프록시(--range): 해당 길이만 렌더', async () => {
  const r = await PL.render(ws, 'cx', { mode: 'proxy', range: [30, 150] }); near(r.durationSec, 4.0, 0.1);
});

sec('자동 컷 · say 참조 · 자막 (T5·T6·T7)');
T('auto="silence:0.6": 무음 2구간 제거 → 길이 8.98초±0.15, 싱크 유지, 결과의 긴 무음 없음', async () => {
  proj('as', V1('<clip src="main" in="0" out="12" auto="silence:0.6"/>')); await run('analyze', { project: 'as', media: 'main', frames: 'off' });
  const r = await PL.render(ws, 'as', { mode: 'proxy' }); near(r.durationSec, 12 - 2.26 - 0.76, 0.15); const p = await probe(r.file); assert.ok(Math.abs(p.vduration - p.aduration) < 0.05);
  const s = await A.detectSilence(r.file, { minDur: 0.3 }); assert.ok(s.silences.every(x => x.duration < 0.6), '남은 무음: ' + JSON.stringify(s.silences));
});
// ASR 실검증은 불가하므로 받아쓰기 "파일"을 픽스처로 넣고 해석/자막 파이프라인만 검증한다(아래 테스트 이름에 명시).
const FIX = { version: 1, language: 'ko', engine: 'fixture', words: [{ w: '안녕하세요', s: 0.3, e: 0.9 }, { w: '오늘은', s: 1.0, e: 1.5 }, { w: '음', s: 1.6, e: 1.8 }, { w: '시작할게요.', s: 1.9, e: 2.8 }, { w: '안녕하세요', s: 5.6, e: 6.3 }, { w: '여러분', s: 6.4, e: 7.0 }, { w: '마무리합니다', s: 10.2, e: 11.4 }], segments: [{ s: 0.3, e: 2.8, text: '안녕하세요 오늘은 음 시작할게요.' }, { s: 5.6, e: 7.0, text: '안녕하세요 여러분' }, { s: 10.2, e: 11.4, text: '마무리합니다' }] };
function putTranscript(name) { const d = path.join(W, '.tray-cut', name, 'analysis', 'main'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'transcript.json'), JSON.stringify(FIX)); fs.copyFileSync(path.join(W, '.tray-cut/an/analysis/main/probe.json'), path.join(d, 'probe.json')); }
T('[픽스처 받아쓰기] say/to-say → 실제 렌더 길이가 (구간+pad 0.3)와 ±1프레임 일치', async () => {
  proj('sy', V1('<clip src="main" say="오늘은" to-say="시작할게요"/>')); putTranscript('sy');
  const r = await PL.render(ws, 'sy', { mode: 'proxy' }); near(r.durationSec, (2.8 - 1.0) + 0.3, 1 / 30 + 0.03);
  const lock = JSON.parse(fs.readFileSync(path.join(W, '.tray-cut/sy/resolved.lock.json'), 'utf8')); assert.ok(Object.keys(lock.entries).length === 1);
});
T('[픽스처] 모호한 say 는 렌더 전에 후보 목록과 함께 거부, nth 로 해결', async () => {
  proj('sa', V1('<clip src="main" say="안녕하세요"/>')); putTranscript('sa');
  const e = await rejects(() => PL.render(ws, 'sa', { mode: 'proxy' }), 'SAY_AMBIGUOUS'); assert.strictEqual(e.candidates.length, 2); assert.strictEqual(e.line, 1);
  proj('sa', V1('<clip src="main" say="안녕하세요" nth="2"/>')); const r = await PL.render(ws, 'sa', { mode: 'proxy' }); near(r.durationSec, 0.7 + 0.3, 0.1);
});
T('[픽스처] cut find --say: 모호 표시/후보/제안', async () => {
  const r = await run('find', { project: 'sy', say: '안녕하세요' }); assert.strictEqual(r.count, 2); assert.strictEqual(r.ambiguous, true); const n = await run('find', { project: 'sy', say: '시작합니다' }); assert.strictEqual(n.count, 0); assert.ok(n.suggestions.length > 0);
  const s = await run('find', { project: 'an', silence: 1 }); assert.strictEqual(s.silences.length, 2); const sc = await run('find', { project: 'an', scene: true }); assert.ok(Array.isArray(sc.scenes));
});
T('[픽스처] 자막 굽기: 자막 있는 프레임 ≠ 없는 프레임, 컷으로 사라진 말은 자막에 없음', async () => {
  proj('cp', V1('<clip src="main" in="0" out="3"/>') + '<captions from="main" style="youtube-bold" max-chars="12"/>'); putTranscript('cp');
  proj('cn', V1('<clip src="main" in="0" out="3"/>')); putTranscript('cn');
  const a = (await PL.frames(ws, 'cp', { at: 0.6, small: true })).files[0], b = (await PL.frames(ws, 'cn', { at: 0.6, small: true })).files[0]; assert.notStrictEqual(await A.sha256File(a), await A.sha256File(b));
  const pl = await PL.plan(ws, 'cp'); const ass = pl.compiled.sidecars.find(s => s.name === 'subs.ass').content; assert.match(ass, /안녕하세요/); assert.ok(!/마무리/.test(ass), '3초 이후 말이 자막에 남음');
});
T('[픽스처] karaoke-word 단어 강조 자막이 ASS 에 \\kf 로 생성', async () => {
  proj('ck', V1('<clip src="main" in="0" out="3"/>') + '<captions from="main" style="karaoke-word" highlight="word"/>'); putTranscript('ck'); const pl = await PL.plan(ws, 'ck'); assert.match(pl.compiled.sidecars.find(s => s.name === 'subs.ass').content, /\\kf\d+/);
});
T('[픽스처] 외부(번역) SRT 삽입: srt="…" 파일이 그대로 자막으로 들어감', async () => {
  fs.writeFileSync(path.join(W, 'tr.srt'), '1\n00:00:00,500 --> 00:00:02,000\nHello everyone\n\n'); proj('ts', V1('<clip src="main" in="0" out="3"/>') + '<captions srt="tr.srt" style="clean-white"/>');
  const pl = await PL.plan(ws, 'ts'); assert.match(pl.compiled.sidecars.find(s => s.name === 'subs.ass').content, /Hello everyone/);
});
T('[픽스처] output range="say:…" 로 숏폼 구간 추출 → 9:16(1080x1920) 렌더', async () => {
  proj('sh', V1('<clip src="main" in="0" out="12"/>')); putTranscript('sh');
  fs.writeFileSync(path.join(W, 'sh.cut.html'), fs.readFileSync(path.join(W, 'sh.cut.html'), 'utf8').replace(/<output[^>]*\/>/, '<output id="s" file="out/sh-shorts.mp4" preset="shorts-9x16" reframe="blur-bg" range="say:마무리합니다"/>'));
  const r = await PL.render(ws, 'sh', { mode: 'final', force: true }); const p = await probe(r.file); assert.deepStrictEqual([p.width, p.height], [1080, 1920]); near(p.duration, 1.2 /* 마무리합니다 길이 */, 0.15);
});

sec('색·소리 보정 (T9): 처리 전후 측정값');
T('loudnorm(2패스): 목표 -14 LUFS 에 ±1.0 LU, 트루피크 ≤ -1.0 dBTP — 전/후 수치 기록', async () => {
  proj('l0', V1('<clip src="main" in="0" out="9"/>')); proj('l1', V1('<clip src="main" in="0" out="9"/>'), '<fx><loudnorm target="-14 LUFS" peak="-1.5"/></fx>');
  const a = await PL.render(ws, 'l0', { mode: 'proxy' }); const b = await PL.render(ws, 'l1', { mode: 'proxy' });
  const la = await A.measureLoudness(a.file), lb = await A.measureLoudness(b.file); perf.runs.push({ label: 'loudnorm 전후(LUFS)', before: la.integrated, after: lb.integrated, truePeakAfter: lb.truePeak });
  near(lb.integrated, -14, 1.0, `정규화 후 ${lb.integrated} LUFS (전 ${la.integrated})`); assert.ok(lb.truePeak <= -1.0, `TP ${lb.truePeak}`); assert.ok(Math.abs(la.integrated - -14) > Math.abs(lb.integrated - -14), '개선되지 않음');
});
T('덕킹: 요청한 -12dB 에 ±3dB 로 배경음(220Hz 대역) 감쇠, 무음 구간에서는 유지', async () => {
  const body = V1('<clip src="main" in="0" out="9"/>');
  proj('d0', body + '<track id="A1" type="audio"><audio src="bgm" volume="0.5"/></track>'); proj('d1', body + '<track id="A1" type="audio"><audio src="bgm" volume="0.5" duck="main:-12dB"/></track>');
  await run('analyze', { project: 'd1', media: 'main', frames: 'off' }); // 음성 레벨(LUFS)을 알아야 감쇠량이 정확하다
  const a = await PL.render(ws, 'd0', { mode: 'proxy' }), b = await PL.render(ws, 'd1', { mode: 'proxy' });
  const voiceA = await bandMean(a.file, 220, 1.0, 1.5), voiceB = await bandMean(b.file, 220, 1.0, 1.5); const gapA = await bandMean(a.file, 220, 3.8, 1.2), gapB = await bandMean(b.file, 220, 3.8, 1.2);
  perf.runs.push({ label: '덕킹 배경음 레벨(dB)', voiceNoDuck: voiceA, voiceDuck: voiceB, gapNoDuck: gapA, gapDuck: gapB });
  near(voiceA - voiceB, 12, 3, `요청 -12dB 덕킹의 실제 감쇠(말소리 구간) ${(voiceA - voiceB).toFixed(1)} dB:`); assert.ok(Math.abs(gapA - gapB) < 2.5, `무음 구간 변화 ${gapA - gapB} dB`);
});
T('color: brightness 를 올리면 같은 시점 프레임의 평균 밝기(YAVG)가 증가, contrast/saturation 설정도 렌더 성공', async () => {
  proj('c0', V1('<clip src="main" in="0" out="3"/>')); proj('c1', V1('<clip src="main" in="0" out="3"/>'), '<fx><color brightness="0.15" contrast="1.1" saturation="1.2"/></fx>');
  const y0 = await yavg((await PL.frames(ws, 'c0', { at: 1, small: true })).files[0]), y1 = await yavg((await PL.frames(ws, 'c1', { at: 1, small: true })).files[0]); perf.runs.push({ label: 'color 전후 YAVG', before: y0, after: y1 }); assert.ok(y1 - y0 > 10, `YAVG ${y0} → ${y1}`);
});
T('LUT(.cube) 적용: 항등이 아닌 LUT 가 프레임을 바꿈', async () => {
  const lines = ['TITLE "inv"', 'LUT_3D_SIZE 2']; for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) lines.push(`${1 - r} ${1 - g} ${1 - b}`); fs.mkdirSync(path.join(W, 'luts'), { recursive: true }); fs.writeFileSync(path.join(W, 'luts/inv.cube'), lines.join('\n') + '\n');
  proj('lu', V1('<clip src="main" in="0" out="3"/>'), '<fx><color lut="luts/inv.cube"/></fx>'); const a = (await PL.frames(ws, 'lu', { at: 1, small: true })).files[0], b = (await PL.frames(ws, 'c0', { at: 1, small: true })).files[0]; assert.notStrictEqual(await A.sha256File(a), await A.sha256File(b));
});
T('denoise·eq·compress·stabilize·chromakey 효과 체인이 렌더 성공하고 길이 유지', async () => {
  proj('fk', V1('<clip src="main" in="0" out="4"/>'), '<fx><denoise audio="true" video="light"/><eq highpass="80" lowpass="12000" bass="2"/><compress threshold="-20dB" ratio="3"/><stabilize strength="0.5"/><chromakey color="#00ff00" similarity="0.2" bg="raw/bg.png"/></fx>');
  const r = await PL.render(ws, 'fk', { mode: 'proxy' }); near(r.durationSec, 4, 0.1);
});
T('speed 0.5/2, reverse, crop, rotate, hflip/bw/shake 효과: 길이·렌더 성공', async () => {
  proj('sp', V1('<clip src="main" in="0" out="2" speed="0.5"/><clip src="main" in="0" out="4" speed="4"/><clip src="main" in="0" out="1" reverse="true"/><clip src="main" in="0" out="1" fx="crop:320:180:0:0 hflip bw shake:4"/><clip src="main" in="0" out="1" fx="rotate:10 vflip"/>'));
  const r = await PL.render(ws, 'sp', { mode: 'proxy' }); near(r.durationSec, 4 + 1 + 1 + 1 + 1, 0.15); const p = await probe(r.file); assert.ok(Math.abs(p.vduration - p.aduration) < 0.06);
});

sec('그래픽 장면 (T8): 이미지·워터마크·B-roll·HTML');
T('scene(이미지)/watermark/overlay clip(B-roll) 이 프레임을 바꿈', async () => {
  const base = V1('<clip src="main" in="0" out="4"/>'); proj('g0', base);
  proj('g1', base + '<track id="V2" type="overlay"><scene src="raw/bg.png" at="1" dur="2"/><watermark src="raw/logo.png" pos="top-right" opacity="0.8"/></track>'); proj('g2', base + '<track id="V2" type="overlay"><clip src="main" in="5.6" out="8" at="1" pos="top-left" scale="0.3"/></track>');
  const f0 = (await PL.frames(ws, 'g0', { at: 2, small: true })).files[0], f1 = (await PL.frames(ws, 'g1', { at: 2, small: true })).files[0], f2 = (await PL.frames(ws, 'g2', { at: 2, small: true })).files[0];
  const h0 = await A.sha256File(f0); assert.notStrictEqual(await A.sha256File(f1), h0); assert.notStrictEqual(await A.sha256File(f2), h0);
  const before = (await PL.frames(ws, 'g1', { at: 0.5, small: true })).files[0]; const yv = await yavg(f1), yb = await yavg(before); assert.ok(Math.abs(yv - yb) > 5, '장면 구간과 구간 밖이 같은 밝기');
});
const BR = PL.findBrowser();
test('HTML 장면(<scene src="x.html">)을 헤드리스 브라우저로 1장 캡처해 오버레이', async () => {
  fs.writeFileSync(path.join(W, 'slide.html'), '<html><body style="margin:0;background:#c00;color:#fff;font:80px sans-serif">슬라이드 TRAY</body></html>');
  proj('hs', V1('<clip src="main" in="0" out="4"/>') + '<track id="V2" type="overlay"><scene src="slide.html" at="1" dur="2"/></track>');
  const a = (await PL.frames(ws, 'hs', { at: 2, small: true })).files[0]; const b = (await PL.frames(ws, 'g0', { at: 2, small: true })).files[0]; assert.notStrictEqual(await A.sha256File(a), await A.sha256File(b));
  const pngs = fs.readdirSync(path.join(W, '.tray-cut/hs/assets')).filter(f => f.endsWith('.png')); assert.strictEqual(pngs.length, 1); assert.ok((await yavg(a)) > 0);
}, {}); // (브라우저가 없으면 위에서 오류 → 아래 skip 처리)
sec('자동 검수 · cut auto (T10): 의도적 결함 영상');
T('결함 영상(검은 화면 + 긴 무음 + 과대 음량)에서 규칙이 실제로 잡아냄 (양성)', async () => {
  await makeVideo({ file: path.join(RAW, 'bad.mp4'), dur: 14, amp: 12, black: [[4, 5.2]], tones: [[0, 2, 440], [8, 14, 440]] });
  fs.writeFileSync(path.join(W, 'bad.cut.html'), `<cut size="640x360" fps="30"><media id="b" src="raw/bad.mp4"/><timeline>${V1('<clip src="b"/>')}</timeline><output id="o" file="out/bad.mp4" preset="youtube-1080p"/></cut>`);
  await PL.render(ws, 'bad', { mode: 'proxy' }); const rv = await review(ws, 'bad'); const types = rv.issues.map(i => i.type);
  for (const t of ['black', 'silence', 'loudness']) assert.ok(types.includes(t), `${t} 미검출: ${types}`);
  assert.ok(rv.issues.some(i => i.type === 'black' && i.severity === 'error' && Math.abs(i.time - 4) < 0.3)); assert.ok(rv.errors >= 2); assert.match(rv.summary, /오류 \d+개/); assert.ok(rv.limits.includes('주관')); assert.ok(types.includes('clipping') || rv.stats.maxVolume >= -0.5);
});
T('정상 영상(loudnorm 적용)은 오류 0 (음성 케이스)', async () => {
  await PL.render(ws, 'l1', { mode: 'proxy' }); const rv = await review(ws, 'l1'); assert.strictEqual(rv.errors, 0, rv.summary);
});
T('cut auto: 음량 오류를 loudnorm 추가로 자동 수정하고 재검수, 오류가 남으면 완료라고 하지 않음', async () => {
  fs.writeFileSync(path.join(W, 'au.cut.html'), `<cut size="640x360" fps="30"><media id="main" src="raw/main.mp4"/><timeline>${V1('<clip src="main" in="0" out="9"/>')}</timeline><output id="o" file="out/au.mp4" preset="youtube-1080p"/></cut>`);
  await PL.render(ws, 'au', { mode: 'proxy' }); const pre = await review(ws, 'au', { which: 'proxy' }); const hadLoud = pre.issues.some(i => i.type === 'loudness');
  const r = await auto(ws, 'au', { maxRounds: 3 }); perf.runs.push({ label: 'cut auto', hadLoudnessIssueBefore: hadLoud, status: r.status, fixes: r.appliedFixes });
  if (hadLoud) { assert.ok(r.appliedFixes.some(f => /loudnorm/.test(f))); assert.match(ws.read('au'), /<loudnorm/); }
  assert.strictEqual(r.done, r.status === 'ok'); if (r.status !== 'ok') assert.ok(r.remaining.length > 0); else assert.strictEqual((await review(ws, 'au', { which: 'proxy' })).errors, 0);
  const bad = await auto(ws, 'bad', { maxRounds: 1 }); assert.notStrictEqual(bad.status, 'ok', '오류가 있는 영상을 완료로 보고함'); assert.strictEqual(bad.done, false);
});
T('cut auto: 문법 오류/모호한 say 는 실패로 보고하고 렌더하지 않음', async () => {
  fs.writeFileSync(path.join(W, 'ae.cut.html'), `<cut fps="30"><media id="main" src="raw/main.mp4"/><timeline>${V1('<clip src="mian"/>')}</timeline></cut>`); const r = await auto(ws, 'ae'); assert.strictEqual(r.status, 'failed'); assert.match(r.message, /문법 오류/);
  proj('aa', V1('<clip src="main" say="안녕하세요"/>')); putTranscript('aa'); const r2 = await auto(ws, 'aa'); assert.strictEqual(r2.status, 'failed'); assert.match(r2.message, /모호/);
});

sec('오류 처리 · 취소 · 동시 실행 · 보안 (T12)');
T('없는 미디어/손상된 파일/없는 프로젝트는 한국어 오류, 프로세스 유지', async () => {
  fs.writeFileSync(path.join(W, 'mm.cut.html'), `<cut fps="30"><media id="main" src="raw/missing.mp4"/><timeline>${V1('<clip src="main"/>')}</timeline></cut>`); await rejects(() => PL.render(ws, 'mm', { mode: 'proxy' }), 'VALIDATION', /파일을 찾을 수 없습니다/);
  fs.writeFileSync(path.join(RAW, 'corrupt.mp4'), 'this is not a video'); fs.writeFileSync(path.join(W, 'co.cut.html'), `<cut fps="30"><media id="main" src="raw/corrupt.mp4"/><timeline>${V1('<clip src="main"/>')}</timeline></cut>`); const e = await rejects(() => PL.render(ws, 'co', { mode: 'proxy' }), 'PROBE'); assert.match(e.message, /손상|미디어/);
  await rejects(() => PL.render(ws, 'nope', { mode: 'proxy' }), 'NO_PROJECT');
});
T('취소: 실행 중 렌더를 abort 하면 CANCELLED, .part/tmp 정리, 락 해제', async () => {
  await makeVideo({ file: path.join(RAW, 'long.mp4'), dur: 40, w: 1280, h: 720 }); fs.writeFileSync(path.join(W, 'lg.cut.html'), `<cut size="1280x720" fps="30"><media id="main" src="raw/long.mp4"/><timeline>${V1('<clip src="main"/>')}</timeline><output id="o" file="out/lg.mp4" preset="youtube-4k"/></cut>`);
  const ac = new AbortController(); const t0 = Date.now(); setTimeout(() => ac.abort(), 1500);
  const e = await rejects(() => PL.render(ws, 'lg', { mode: 'final', signal: ac.signal, force: true }), 'CANCELLED'); assert.ok(Date.now() - t0 < 12000, '취소가 너무 오래 걸림');
  assert.ok(!fs.existsSync(path.join(W, 'out/lg.mp4'))); assert.ok(!fs.existsSync(path.join(W, 'out/lg.part.mp4'))); const tmp = path.join(W, '.tray-cut/lg/tmp'); assert.ok(!fs.existsSync(tmp) || fs.readdirSync(tmp).length === 0); ws.acquireRenderLock('after')(); void e;
});
T('동시 실행 상한 1: 렌더 중 두 번째 작업은 BUSY', async () => {
  const p1 = PL.render(ws, 'cx', { mode: 'proxy' }); await new Promise(r => setTimeout(r, 150)); await rejects(() => PL.render(ws, 'cx', { mode: 'proxy' }), 'BUSY'); await p1;
});
T('이상한 파일명(공백·따옴표·세미콜론·$())의 미디어도 spawn 인자 배열로 안전하게 처리', async () => {
  const odd = 'my "clip"; $(touch PWNED) `x`.mp4'; fs.copyFileSync(path.join(RAW, 'main.mp4'), path.join(RAW, odd));
  fs.writeFileSync(path.join(W, 'odd.cut.html'), `<cut size="640x360" fps="30"><media id="main" src="raw/my &quot;clip&quot;; $(touch PWNED) \`x\`.mp4"/><timeline>${V1('<clip src="main" in="0" out="2"/>')}</timeline><output id="o" file="out/odd.mp4"/></cut>`);
  const r = await PL.render(ws, 'odd', { mode: 'proxy' }); near(r.durationSec, 2, 0.1); assert.ok(!fs.existsSync(path.join(W, 'PWNED')) && !fs.existsSync(path.join(process.cwd(), 'PWNED')));
  fs.copyFileSync(path.join(RAW, odd), path.join(RAW, 'x.tmp')); fs.rmSync(path.join(RAW, 'x.tmp')); sh[odd] = await A.sha256File(path.join(RAW, odd));
});
T('심볼릭 링크로 작업폴더 밖 미디어를 가리켜도 거부', async () => {
  const out = tmpdir('outside-'); fs.copyFileSync(path.join(RAW, 'main.mp4'), path.join(out, 'o.mp4')); fs.symlinkSync(out, path.join(W, 'lnk'));
  fs.writeFileSync(path.join(W, 'sl.cut.html'), `<cut fps="30"><media id="main" src="lnk/o.mp4"/><timeline>${V1('<clip src="main"/>')}</timeline></cut>`); const e = await rejects(() => PL.render(ws, 'sl', { mode: 'proxy' }), 'VALIDATION'); assert.match(e.message, /작업폴더 밖/);
});
T('디스크/출력 실패 시 ffmpeg 오류를 한국어로 요약(원문 로그 경로 포함)하고 임시 파일 정리', async () => {
  fs.writeFileSync(path.join(W, 'ff.cut.html'), `<cut size="640x360" fps="30"><media id="main" src="raw/main.mp4"/><timeline>${V1('<clip src="main" in="0" out="2"/>')}</timeline><output id="o" file="out/ro/ff.mp4"/></cut>`);
  fs.mkdirSync(path.join(W, 'out/ro'), { recursive: true }); fs.chmodSync(path.join(W, 'out/ro'), 0o555);
  try { if (process.getuid && process.getuid() === 0) return; const e = await rejects(() => PL.render(ws, 'ff', { mode: 'final' }), 'FFMPEG'); assert.match(e.message, /렌더 실패/); assert.match(e.message, /로그/); } finally { fs.chmodSync(path.join(W, 'out/ro'), 0o755); }
});
T('명령 레지스트리 경유 new/batch/템플릿: 생성 프로젝트가 모두 유효', async () => {
  for (const t of ['vlog', 'shorts', 'lecture', 'cardnews', 'data-explainer', 'interview', 'blank']) { const r = await run('new', { project: 'tpl-' + t, template: t, media: ['raw/main.mp4', 'raw/bgm.mp3'], force: true }); assert.strictEqual(r.errors, 0, `${t}: ${r.problems}`); }
  fs.writeFileSync(path.join(W, 'tmpl.cut.html'), `<cut size="640x360" fps="30"><media id="main" src="{{media}}"/><timeline>${V1('<clip src="main" in="0" out="2"/>')}</timeline><output id="o" file="out/{{name}}.mp4"/></cut>`);
  const b = await run('batch', { template: 'tmpl', media: 'raw/main.mp4' }, {}); assert.strictEqual(b.projects.length, 1); assert.strictEqual((await run('validate', { project: b.projects[0].project })).ok, true);
});
T('원본 미디어 SHA-256 이 모든 작업 후에도 불변 (비파괴 편집)', async () => {
  for (const [f, h] of Object.entries(sh)) assert.strictEqual(await A.sha256File(path.join(RAW, f)), h, `${f} 변경됨!`);
  assert.ok(Object.keys(sh).length >= 5);
});
test('성능 측정 기록(측정 환경 포함) → test/perf-last.json', () => {
  fs.writeFileSync(path.join(__dirname, 'perf-last.json'), JSON.stringify(perf, null, 2));
  console.log('      측정 환경:', JSON.stringify(perf.env)); for (const r of perf.runs) console.log('      ·', JSON.stringify(r));
});

/* ================= v2: 차트·슬라이드·손떨림·코덱 ================= */
sec('v2 렌더 기능: 차트 · 슬라이드 · stabilize · 다중 코덱');
T('차트(<chart>)가 실제 PNG 로 그려져 영상에 올라간다(미리보기·최종 공통 경로)', async () => {
  fs.mkdirSync(path.join(W, 'data'), { recursive: true });
  fs.writeFileSync(path.join(W, 'data', 'sales.csv'), 'label,value\n1월,120\n2월,180\n3월,90\n');
  proj('ch', V1('<clip src="main" in="0" out="3"/>') + '<track id="V2" type="overlay"><chart type="bar" src="data/sales.csv" title="월별 매출" unit="만원" at="0.2" dur="2"/></track>');
  const r = await PL.render(ws, 'ch', { mode: 'proxy', force: true });
  const assets = fs.readdirSync(path.join(W, '.tray-cut', 'ch', 'assets'));
  const chart = assets.filter(f => /^chart-.*\.png$/.test(f));
  assert.ok(chart.length >= 1, '차트 PNG: ' + assets.join(','));
  const size = fs.statSync(path.join(W, '.tray-cut', 'ch', 'assets', chart[0])).size; assert.ok(size > 5000, 'PNG 크기 ' + size);
  const f = await PL.frames(ws, 'ch', { at: 1, small: true }); assert.ok(fs.statSync(f.files[0]).size > 1000);
  assert.ok(r.notes.join(' ').includes('codec'), '계획에 코덱 안내');
});
T('슬라이드(<slides>) 자동 구성: 목록 → 카드 PNG + 시간표(페이드)', async () => {
  fs.writeFileSync(path.join(W, 'data', 'slides.json'), JSON.stringify([{ title: '첫 장', body: '설명' }, { title: '둘째 장', bullets: ['A', 'B'] }]));
  proj('sl', V1('<clip src="main" in="0" out="3"/>') + '<track id="V2" type="overlay"><slides src="data/slides.json" at="0" dur="2.4"/></track>');
  const r = await PL.render(ws, 'sl', { mode: 'proxy', force: true });
  const assets = fs.readdirSync(path.join(W, '.tray-cut', 'sl', 'assets'));
  assert.ok(assets.filter(f => /^slide-.*\.png$/.test(f)).length >= 2, assets.join(','));
  assert.ok(r.notes.some(n => /<slides> 2장/.test(n)), r.notes.join(' | '));
});
T('stabilize: vidstab 2패스(.trf 생성 + vidstabtransform 적용, deshake 아님)', async () => {
  proj('st', V1('<clip src="main" in="0" out="2"/>'), '<fx><stabilize strength="0.7"/></fx>');
  const r = await PL.render(ws, 'st', { mode: 'proxy', force: true });
  const trf = fs.readdirSync(path.join(W, '.tray-cut', 'st', 'stab')).filter(f => f.endsWith('.trf'));
  assert.ok(trf.length >= 1, 'trf 없음');
  assert.ok(r.notes.some(n => /vidstab 2패스/.test(n)), r.notes.join(' | '));
  const logs = fs.readdirSync(path.join(W, '.tray-cut', 'st', 'logs')).filter(f => /^proxy-.*\.log$/.test(f)).sort();
  const txt = fs.readFileSync(path.join(W, '.tray-cut', 'st', 'logs', logs[logs.length - 1]), 'utf8');
  assert.ok(/vidstabtransform/.test(txt) && !/deshake/.test(txt), 'vidstabtransform 이 그래프에 있어야 함');
});
T('코덱 15종: 실제 렌더 후 ffprobe 로 codec/컨테이너 확인(h264/h265/vp9/av1/vp8/prores/dnxhd/ffv1/gif/webp/png-seq/mp3/wav/flac/opus)', async () => {
  const CO = require('../engine/codecs');
  const list = [
    ['h264', 'out/k-h264.mp4', 'h264', 'mp4'], ['h265', 'out/k-h265.mp4', 'hevc', 'mp4'],
    ['vp9', 'out/k-vp9.webm', 'vp9', 'webm'], ['av1', 'out/k-av1.webm', 'av1', 'webm'], ['vp8', 'out/k-vp8.webm', 'vp8', 'webm'],
    ['prores', 'out/k-prores.mov', 'prores', 'mov'], ['dnxhd', 'out/k-dnxhd.mov', 'dnxhd', 'mov'], ['ffv1', 'out/k-ffv1.mkv', 'ffv1', 'matroska'],
    ['gif', 'out/k.gif', 'gif', 'gif'], ['webp', 'out/k.webp', 'webp', 'webp'], ['png-seq', 'out/k-%04d.png', 'png', 'image2'],
    ['mp3', 'out/k.mp3', null, 'mp3'], ['wav', 'out/k.wav', null, 'wav'], ['flac', 'out/k.flac', null, 'flac'], ['opus', 'out/k.ogg', null, 'ogg']
  ];
  const presetOf = c => c === 'gif' ? 'gif-small' : c === 'webp' ? 'webp-anim' : c === 'prores' ? 'archive-prores' : c === 'ffv1' ? 'archive-ffv1' : ['mp3', 'wav', 'flac', 'opus'].includes(c) ? 'audio-' + c : 'youtube-1080p';
  const results = [];
  for (const [codec, file, vcodec, fmt] of list) {
    fs.writeFileSync(path.join(W, 'kc.cut.html'), `<cut title="k" size="320x240" fps="30"><media id="main" src="raw/main.mp4"/><timeline><track id="V1" type="video"><clip src="main" in="0" out="1"/></track><track id="A1" type="audio"><audio src="main" volume="1"/></track></timeline><output id="main" file="${file}" preset="${presetOf(codec)}" codec="${codec}"/></cut>`);
    try {
      const r = await PL.render(ws, 'kc', { mode: 'final', force: true, output: 1 });
      const p = await probe(path.join(W, r.relFile));
      const okV = vcodec ? p.vcodec === vcodec : !p.hasVideo;
      const okF = fmt ? String(p.formatName || '').includes(fmt) : true;
      results.push(`${codec}:${okV && okF ? 'ok' : 'bad(' + p.vcodec + '/' + p.formatName + ')'}`);
      assert.ok(okV, `${codec} vcodec ${p.vcodec}`); assert.ok(okF, `${codec} format ${p.formatName}`);
      assert.ok(CO.codecOf(codec));
    } catch (e) { results.push(`${codec}:FAIL ${e.message.slice(0, 80)}`); throw e; }
  }
  perf.runs.push({ label: '코덱 15종 렌더', detail: results.join(' ') });
});
T('출력 확장자와 codec 이 맞지 않으면 명확히 거부', async () => {
  fs.writeFileSync(path.join(W, 'badc.cut.html'), `<cut title="b" size="320x240" fps="30"><media id="main" src="raw/main.mp4"/><timeline><track id="V1" type="video"><clip src="main" in="0" out="1"/></track></timeline><output id="main" file="out/badc.mp4" preset="youtube-1080p" codec="vp9"/></cut>`);
  await rejects(() => PL.render(ws, 'badc', { mode: 'final', force: true }), 'OUTPUT_EXT');
});
T('파형(peaks)과 소스 프레임 PNG 캐시', async () => {
  const TH = require('../server/thumbs');
  const m = (await PL.loadProject(ws, 'd1')).model;
  const wf = await TH.waveform(ws, 'd1', m, { src: 'main', buckets: 32 });
  assert.strictEqual(wf.peaks.length, 32); assert.ok(wf.peaks.some(p => p > 0.01), '무음만 있음');
  const fr = await TH.frameFile(ws, 'd1', m, { src: 'main', at: 1, w: 160 });
  assert.ok(fs.statSync(fr.file).size > 800);
  const again = await TH.frameFile(ws, 'd1', m, { src: 'main', at: 1, w: 160 }); assert.strictEqual(again.file, fr.file);
});
