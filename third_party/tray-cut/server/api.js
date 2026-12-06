'use strict';
/**
 * 명령 레지스트리 — CLI · HTTP(/api/cmd/*) · MCP 가 같은 정의를 공유한다.
 * run(ctx, a): ctx = {ws, progress(p), signal, log(msg)}, a = 정규화된 인자 객체.
 */
const fs = require('fs');
const path = require('path');
const F = require('./ffmpeg');
const A = require('./analyze');
const PL = require('./pipeline');
const Tx = require('./transcribe');
const N = require('./nodeops');
const { review } = require('./reviewer');
const { auto } = require('./auto');
const SP = require('./speakers');
const SL = require('./slides');
const CAPS = require('./caps');
const { CutError } = require('../engine/errors');
const S = require('../engine/schema');
const T = require('../engine/time');
const R = require('../engine/resolve');
const { applyReplace } = require('../engine/transcript');
const { buildModel } = require('../engine/model');
const { summarize } = require('../engine/compile');
const { toSrt } = require('../engine/captions');

const C = {};
const def = (name, spec) => { C[name] = { name, flags: {}, pos: [], ...spec }; };
const need = (a, k, hint) => { if (a[k] === undefined || a[k] === null || a[k] === '') throw new CutError(`필수 인자 "${k}" 가 없습니다.${hint ? ' ' + hint : ''}`, { code: 'ARGS' }); return a[k]; };
const num = (v, d) => (v === undefined || v === true ? d : Number(v));
const isAudioFile = f => /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i.test(f);

/** 수정 후 상태 요약을 돌려주는 공통 편집 래퍼 */
function edit(ctx, name, fn, reason, force) {
  const src = ctx.ws.read(name);
  const out = fn(src);
  const next = typeof out === 'string' ? out : out.src;
  const extra = typeof out === 'string' ? {} : out;
  delete extra.src;
  const w = ctx.ws.write(name, next, { reason, force });
  return { ok: true, changed: next !== src, errors: w.errors.length, warnings: w.warnings.length, problems: w.errors.slice(0, 5).map(e => `줄 ${e.line}: ${e.message}`), ...extra };
}
function mediaDur(ctx, name) {
  return id => { const f = path.join(ctx.ws.stateRoot, name, 'analysis', id, 'probe.json'); const j = PL.readJson(f); return j ? j.duration : undefined; };
}

/* ====================== 점검 · 프로젝트 ====================== */
def('doctor', {
  desc: '바이너리·인코더·필터·음성 인식 준비 상태 점검', run: async () => {
    const checks = []; const add = (name, ok, detail, hint, level) => checks.push({ name, ok, detail, hint, level: level || (ok ? 'ok' : 'error') });
    const ff = await F.version('ffmpeg'), fp = await F.version('ffprobe');
    add('ffmpeg', !!ff, ff ? `${ff.version} (${ff.path})` : '없음', '`vendor/` 에 ffmpeg 를 넣거나 PATH 에 설치하세요 (GPL 빌드: libx264 포함).');
    add('ffprobe', !!fp, fp ? `${fp.version} (${fp.path})` : '없음', 'ffmpeg 와 같은 곳에 두세요.');
    if (ff) {
      const enc = (await F.run(ff.path, ['-hide_banner', '-encoders'])).stdout, fl = (await F.run(ff.path, ['-hide_banner', '-filters'])).stdout;
      const ver = (await F.run(ff.path, ['-hide_banner', '-version'])).stdout;
      for (const e of ['libx264', 'aac']) add(`인코더 ${e}`, new RegExp(`\\b${e}\\b`).test(enc), '', `${e} 가 없는 빌드입니다.`);
      for (const f of ['ass', 'xfade', 'acrossfade', 'sidechaincompress', 'loudnorm', 'lut3d', 'zoompan', 'hqdn3d', 'afftdn', 'blackdetect', 'freezedetect', 'silencedetect', 'ebur128', 'volumedetect', 'colortemperature', 'deshake', 'chromakey', 'xstack']) add(`필터 ${f}`, new RegExp(` ${f} `).test(fl), '', `이 ffmpeg 빌드에 ${f} 필터가 없습니다. 관련 기능이 동작하지 않습니다.`, new RegExp(` ${f} `).test(fl) ? 'ok' : 'warning');
      add('drawtext(컨택트 시트 시각 표시)', / drawtext /.test(fl), '', '없으면 컨택트 시트에 시각 표시가 빠집니다.', / drawtext /.test(fl) ? 'ok' : 'warning');
      const gpl = /--enable-gpl/.test(ver), lib = /--enable-libx264/.test(ver);
      add('ffmpeg 라이선스', true, gpl ? 'GPL 빌드(--enable-gpl' + (lib ? ', libx264' : '') + ')' : 'LGPL/기타 빌드', gpl ? 'GPL 빌드를 배포(EXE에 동봉)하면 GPL 의무가 생길 수 있습니다: 라이선스 파일·소스 제공 방법 동봉 필요. 법률 판단은 사용자가 확인하세요.' : 'x264 없이는 H.264 인코딩이 불가능할 수 있습니다.', 'info');
    }
    const asr = Tx.asrStatus(Tx.DEFAULT_MODEL);
    const asrSmall = Tx.asrStatus('small');
    add('whisper-cli', !!asr.binary, asr.binary || '없음', '받아쓰기(say, 자막)에 필요합니다. whisper.cpp 의 whisper-cli 를 vendor/ 에 두세요.', asr.binary ? 'ok' : 'warning');
    add(`whisper 모델(${Tx.DEFAULT_MODEL})`, !!asr.model, asr.model || '없음', '`tray-cut models pull ' + Tx.DEFAULT_MODEL + '` (약 148MB) 또는 수동 설치. 한국어 정확도를 더 원하면 small(약 466MB).', asr.model ? 'ok' : 'warning');
    if (asr.binary) {
      const v = await Tx.whisperVersion(asr.binary);
      add('whisper 버전', !!v, v ? `whisper.cpp ${v} (${asr.binary})` : '버전 확인 실패', '`whisper-cli --version` 이 동작하는 바이너리인지 확인하세요.', v ? 'ok' : 'warning');
      add('whisper 모델(small, 선택)', !!asrSmall.model, asrSmall.model || '없음', '한국어 정확도가 더 필요할 때만 받으세요(약 466MB).', asrSmall.model ? 'ok' : 'info');
    }
    const br = PL.findBrowser(); add('브라우저(HTML 장면용)', !!br, br || '없음', 'Chromium/Edge/Chrome 이 있으면 <scene src="….html"> 을 그릴 수 있습니다.', br ? 'ok' : 'warning');
    return { ok: checks.every(c => c.level !== 'error'), node: process.version, platform: process.platform, checks };
  },
  fmt: r => `${r.ok ? '✅ 필수 항목 통과' : '❌ 필수 항목 실패'}  (Node ${r.node}, ${r.platform})\n` + r.checks.map(c => ` ${c.level === 'ok' ? '✔' : c.level === 'info' ? 'ℹ' : c.level === 'warning' ? '△' : '✘'} ${c.name}${c.detail ? ' — ' + c.detail : ''}${c.level !== 'ok' && c.hint ? '\n     → ' + c.hint : ''}`).join('\n')
});

def('list', { desc: '프로젝트 목록', run: (ctx) => ({ projects: ctx.ws.list().map(p => ({ ...p, mtime: new Date(p.mtime).toISOString() })) }), fmt: r => r.projects.length ? r.projects.map(p => ` ${p.name}  (${p.size}B, ${p.mtime})`).join('\n') : '프로젝트가 없습니다. `tray-cut new <이름>` 으로 만드세요.' });
def('cat', { desc: '프로젝트 소스 출력', pos: ['project'], run: (ctx, a) => ({ source: ctx.ws.read(need(a, 'project')) }), fmt: r => r.source });
def('write', {
  desc: '프로젝트 소스 전체 저장(stdin 또는 --file). 오류가 늘어나면 거부', pos: ['project'], flags: { file: 'str', force: 'bool', content: 'str' },
  run: (ctx, a) => {
    const name = need(a, 'project');
    let content = a.content;
    if (content === undefined && a.file) content = fs.readFileSync(ctx.ws.safePath(a.file, { mustExist: true }), 'utf8');
    if (content === undefined && a.stdin !== undefined) content = a.stdin;
    if (content === undefined) throw new CutError('저장할 내용이 없습니다. (stdin 으로 넘기거나 --file 지정)', { code: 'ARGS' });
    const w = ctx.ws.write(name, content, { force: a.force, create: true, reason: 'write' });
    return { ok: true, errors: w.errors.length, warnings: w.warnings.length, problems: w.errors.slice(0, 5).map(e => `줄 ${e.line}: ${e.message}`) };
  }
});

const TEMPLATES = path.join(F.ROOT, 'templates');
def('new', {
  desc: '새 프로젝트 생성 (--template vlog|shorts|lecture|cardnews|data-explainer|interview|blank)', pos: ['project'], flags: { preset: 'str', media: 'list', template: 'str', size: 'str', fps: 'num', force: 'bool' },
  run: (ctx, a) => {
    const name = need(a, 'project');
    if (ctx.ws.exists(name) && !a.force) throw new CutError(`이미 있는 프로젝트입니다: ${name} (덮어쓰려면 --force)`, { code: 'EXISTS' });
    const preset = a.preset || (a.template === 'shorts' ? 'shorts-9x16' : 'youtube-1080p');
    if (!S.PRESET_NAMES.includes(preset)) throw new CutError(`알 수 없는 프리셋 "${preset}". 사용 가능: ${S.PRESET_NAMES.join(', ')}`, { code: 'PRESET' });
    const medias = [].concat(a.media || []);
    const ids = []; const used = new Set();
    const mediaTags = medias.map(m => {
      ctx.ws.safePath(m);
      let id = path.basename(m, path.extname(m)).replace(/[^\w-]/g, '').slice(0, 24) || 'm';
      if (/^\d/.test(id)) id = 'm' + id;
      while (used.has(id)) id += '2'; used.add(id); ids.push({ id, m });
      return `  <media id="${id}" src="${m.replace(/\\/g, '/')}"/>`;
    });
    const mainMedia = (ids.find(x => !isAudioFile(x.m)) || {}).id;
    const tplName = a.template || 'blank';
    let src;
    if (tplName !== 'blank') {
      const tf = path.join(TEMPLATES, tplName + '.cut.html');
      if (!/^[\w-]+$/.test(tplName) || !fs.existsSync(tf)) throw new CutError(`알 수 없는 템플릿 "${tplName}". 사용 가능: ${fs.readdirSync(TEMPLATES).map(f => f.replace('.cut.html', '')).join(', ')}, blank`, { code: 'TEMPLATE' });
      src = fs.readFileSync(tf, 'utf8').replace(/\{\{title\}\}/g, name).replace(/\{\{preset\}\}/g, preset).replace(/\{\{name\}\}/g, name)
        .replace(/\{\{media\}\}/g, mediaTags.join('\n') || '  <!-- <media id="main" src="raw/영상.mp4"/> -->').replace(/\{\{main\}\}/g, mainMedia || 'main');
    } else {
      const p = S.presets[preset];
      src = `<cut title="${name}" size="${a.size || (p.width ? p.width + 'x' + p.height : '1920x1080')}" fps="${a.fps || 30}" preset="${preset}">\n${mediaTags.join('\n') || '  <!-- <media id="main" src="raw/영상.mp4"/> -->'}\n  <timeline>\n    <track id="V1" type="video">\n${mainMedia ? `      <clip src="${mainMedia}"/>\n` : ''}    </track>\n  </timeline>\n  <output id="main" file="out/${name}.mp4" preset="${preset}"/>\n</cut>\n`;
    }
    const w = ctx.ws.write(name, src, { create: true, force: true, reason: 'new' });
    return { ok: true, name, file: name + '.cut.html', errors: w.errors.length, warnings: w.warnings.length, problems: w.errors.slice(0, 5).map(e => e.message) };
  }
});

def('schema', { desc: '태그·속성·프리셋 문서(JSON). AI가 추측하지 않도록', pos: ['topic'], run: (ctx, a) => S.describe(a.topic), fmt: r => JSON.stringify(r, null, 2) });

def('validate', {
  desc: '문법·참조·시간 범위·미디어 존재 검사 (오류가 있으면 종료코드 2)', pos: ['project'],
  run: async (ctx, a) => {
    const name = need(a, 'project'); const src = ctx.ws.read(name);
    let probes;
    try { const m = buildModel(src); probes = {}; for (const mm of Object.values(m.media)) { const j = PL.readJson(path.join(ctx.ws.stateRoot, name, 'analysis', mm.id, 'probe.json')); if (j) probes[mm.id] = j; } } catch (_) { /* 문법 오류는 아래에서 보고 */ }
    const v = S.validate(src, { fileCheck: p => ctx.ws.fileCheck(p), probes });
    return { ok: !v.errors.length, errors: v.errors, warnings: v.warnings, exitCode: v.errors.length ? 2 : 0 };
  },
  fmt: r => r.ok ? `✅ 오류 없음${r.warnings.length ? ` (경고 ${r.warnings.length}개)\n` + r.warnings.map(w => ` △ 줄 ${w.line}: ${w.message}`).join('\n') : ''}` : `❌ 오류 ${r.errors.length}개\n` + r.errors.map(e => ` ✘ 줄 ${e.line}: ${e.message}${e.hint ? '\n     → ' + e.hint : ''}`).join('\n') + (r.warnings.length ? '\n' + r.warnings.map(w => ` △ 줄 ${w.line}: ${w.message}`).join('\n') : '')
});

def('status', {
  desc: '프로젝트 현황(검증·분석·최근 렌더·검수·열린 메모)', pos: ['project'],
  run: async (ctx, a) => {
    const name = need(a, 'project'); const src = ctx.ws.read(name); const sd = ctx.ws.sub(name);
    const v = S.validate(src, { fileCheck: p => ctx.ws.fileCheck(p) });
    const out = { project: name, errors: v.errors.length, warnings: v.warnings.length };
    try {
      const m = buildModel(src); out.media = {};
      for (const mm of Object.values(m.media)) {
        const d = path.join(sd, 'analysis', mm.id); const has = f => fs.existsSync(path.join(d, f));
        out.media[mm.id] = { src: mm.src, analyzed: has('probe.json'), silences: has('silences.json'), scenes: has('scenes.json'), transcript: has('transcript.json'), frames: has('frames.json') };
      }
      out.openNotes = N.notesOf(src, true);
    } catch (e) { out.parseError = e.message; }
    for (const k of ['proxy', 'final']) { const j = PL.readJson(path.join(sd, `last-${k}.json`)); if (j) out['last' + k[0].toUpperCase() + k.slice(1)] = { at: j.at, file: path.relative(ctx.ws.root, j.file), duration: j.durationSec }; }
    const rv = PL.readJson(path.join(sd, 'review.json')); if (rv) out.review = { at: rv.at, errors: rv.errors, warnings: rv.warnings };
    return out;
  }
});

/* ====================== 분석 · 받아쓰기 · 찾기 ====================== */
def('analyze', {
  desc: '소리·구조·장면·프레임·(옵션)받아쓰기 분석(결과는 .tray-cut/ 에 캐시)', pos: ['project'], flags: { media: 'str', asr: 'str', model: 'str', frames: 'str', force: 'bool' }, long: true,
  run: async (ctx, a) => PL.analyze(ctx.ws, need(a, 'project'), { media: a.media, asr: a.asr, model: a.model, frames: a.frames, force: a.force, signal: ctx.signal, progress: ctx.progress }),
  fmt: r => Object.entries(r).map(([id, x]) => `■ ${id}: ` + Object.entries(x.steps).map(([k, v]) => `${k}=${v}`).join(' ') + (x.contactSheet ? `\n   컨택트 시트: ${x.contactSheet}` : '') + (x.asrError ? `\n   ⚠ ${x.asrError}\n   → ${x.asrHint}` : '')).join('\n')
});

def('transcript', {
  desc: '받아쓰기 조회/검색/교정 (--grep 단어, --replace "오인식=>정정", --srt)', pos: ['project'], flags: { media: 'str', grep: 'str', replace: 'str', srt: 'bool' },
  run: (ctx, a) => {
    const name = need(a, 'project'); const m = buildModel(ctx.ws.read(name));
    const ids = a.media ? [a.media] : Object.keys(m.media);
    const out = {};
    for (const id of ids) {
      if (!m.media[id]) throw new CutError(`media "${id}" 가 없습니다.`, { code: 'MEDIA_REF' });
      const f = path.join(ctx.ws.stateRoot, name, 'analysis', id, 'transcript.json'); let tr = PL.readJson(f);
      if (!tr) { out[id] = { available: false, hint: `\`tray-cut analyze ${name} --media ${id} --asr ko\` 로 받아쓰기를 만드세요.` }; continue; }
      if (a.replace) {
        const [from, to] = String(a.replace).split('=>');
        if (to === undefined) throw new CutError('--replace 형식은 "오인식=>정정" 입니다.', { code: 'ARGS' });
        const r = applyReplace(tr, from.trim(), to.trim());
        if (!r.replaced) throw new CutError(`"${from}" 와 일치하는 말이 없습니다.`, { code: 'NOT_FOUND', candidates: R.suggest(R.buildWordIndex(tr), from) });
        PL.writeJson(f, r.transcript); tr = r.transcript; out[id] = { replaced: r.replaced };
        fs.writeFileSync(path.join(path.dirname(f), 'transcript.srt'), Tx.transcriptToSrt(tr));
        continue;
      }
      if (a.grep) {
        const idx = R.buildWordIndex(tr);
        out[id] = { matches: R.findOccurrences(idx, a.grep).map(o => ({ time: o.start, at: T.fmtSec(o.start), end: o.end, text: o.text })) };
      } else out[id] = { available: true, language: tr.language, words: tr.words.length, segments: (tr.segments && tr.segments.length ? tr.segments : require('../engine/transcript').deriveSegments(tr.words)).map(s => ({ at: T.fmtSec(s.s), s: s.s, e: s.e, text: s.text })) };
      if (a.srt) out[id].srt = Tx.transcriptToSrt(tr);
    }
    return out;
  },
  fmt: r => Object.entries(r).map(([id, x]) => `■ ${id}\n` + (x.available === false ? `  ${x.hint}` : x.replaced !== undefined ? `  교정 ${x.replaced}곳 적용` : x.matches ? (x.matches.length ? x.matches.map(m => `  [${m.at}] ${m.text}`).join('\n') : '  일치 없음') : x.segments.map(s => `  [${s.at}] ${s.text}`).join('\n') + (x.srt ? '\n' + x.srt : ''))).join('\n')
});

def('find', {
  desc: '구간 후보 조회: --say "문장" | --silence [최소초] | --scene | --loud [개수]. 시간을 직접 계산하지 말고 이 결과를 쓰세요', pos: ['project'], flags: { media: 'str', say: 'str', silence: 'any', scene: 'bool', loud: 'any' },
  run: async (ctx, a) => {
    const name = need(a, 'project'); const m = buildModel(ctx.ws.read(name));
    const id = a.media || Object.keys(m.media)[0]; if (!m.media[id]) throw new CutError(`media "${id}" 가 없습니다.`, { code: 'MEDIA_REF' });
    const d = path.join(ctx.ws.stateRoot, name, 'analysis', id);
    if (a.say !== undefined) {
      const tr = PL.readJson(path.join(d, 'transcript.json'));
      if (!tr) throw new CutError(`받아쓰기가 없습니다. \`tray-cut analyze ${name} --media ${id} --asr ko\` 를 먼저 실행하세요.`, { code: 'NEED_TRANSCRIPT' });
      const idx = R.buildWordIndex(tr); const occ = R.findOccurrences(idx, String(a.say));
      return { media: id, query: a.say, count: occ.length, ambiguous: occ.length > 1, matches: occ.map((o, i) => ({ nth: i + 1, time: o.start, at: T.fmtSec(o.start), end: o.end, text: o.text })), suggestions: occ.length ? [] : R.suggest(idx, String(a.say)), tip: occ.length > 1 ? '모호합니다: <clip say="…" nth="N"> 또는 near="시간" 으로 지정하세요.' : undefined };
    }
    if (a.silence !== undefined) {
      const j = PL.readJson(path.join(d, 'silences.json')); if (!j) throw new CutError(`무음 분석이 없습니다. \`tray-cut analyze ${name}\` 을 먼저 실행하세요.`, { code: 'NEED_ANALYSIS' });
      const min = a.silence === true ? 0 : Number(a.silence);
      return { media: id, silences: j.silences.filter(s => s.duration >= min).map(s => ({ ...s, at: T.fmtSec(s.start) })) };
    }
    if (a.scene) {
      const j = PL.readJson(path.join(d, 'scenes.json')); if (!j) throw new CutError(`장면 분석이 없습니다. \`tray-cut analyze ${name}\` 을 먼저 실행하세요.`, { code: 'NEED_ANALYSIS' });
      return { media: id, scenes: j.times.map(t => ({ time: t, at: T.fmtSec(t) })) };
    }
    if (a.loud !== undefined) {
      const abs = ctx.ws.safePath(m.media[id].src, { mustExist: true }); const n = a.loud === true ? 5 : Number(a.loud);
      const ser = await A.loudnessSeries(abs, { signal: ctx.signal }); const b = new Map();
      for (const r of ser) { const k = Math.floor(r.t); const o = b.get(k) || { s: 0, n: 0 }; o.s += r.m; o.n++; b.set(k, o); }
      const top = [...b.entries()].map(([k, o]) => ({ time: k, at: T.fmtSec(k), loudness: Number((o.s / o.n).toFixed(1)) })).sort((x, y) => y.loudness - x.loudness).slice(0, n);
      return { media: id, loudest: top };
    }
    throw new CutError('find 에는 --say / --silence / --scene / --loud 중 하나가 필요합니다.', { code: 'ARGS' });
  },
  fmt: r => r.matches ? `"${r.query}" — ${r.count}곳${r.ambiguous ? ' (모호)' : ''}\n` + (r.matches.map(m => `  #${m.nth} [${m.at}] ${m.text}`).join('\n') || '  없음') + (r.suggestions.length ? '\n  비슷한 후보:\n' + r.suggestions.map(s => `    [${T.fmtSec(s.time)}] ${s.text} (${s.similarity})`).join('\n') : '') + (r.tip ? '\n  ' + r.tip : '')
    : r.silences ? r.silences.map(s => `  [${s.at}] ${s.duration.toFixed(2)}초`).join('\n') || '  없음' : r.scenes ? r.scenes.map(s => `  [${s.at}]`).join('\n') || '  없음' : r.loudest.map(s => `  [${s.at}] ${s.loudness} LUFS`).join('\n')
});

def('resolve', {
  desc: 'say/auto 해석 결과(세그먼트·lock) 출력·갱신', pos: ['project'], flags: { dry: 'bool' },
  run: async (ctx, a) => {
    const { model, resolved } = await PL.resolveProject(ctx.ws, need(a, 'project'), { save: !a.dry, signal: ctx.signal });
    return { duration: resolved.durationF / model.fps, segments: resolved.segments.map(s => ({ kind: s.kind, src: s.src, start: s.startF / model.fps, dur: s.durF / model.fps, srcIn: s.inF !== undefined ? s.inF / model.fps : undefined, srcOut: s.outF !== undefined ? s.outF / model.fps : undefined, say: s.say, line: s.line })), changes: resolved.changes, warnings: resolved.warnings };
  },
  fmt: r => `총 ${T.fmtSec(r.duration)}\n` + r.segments.map((s, i) => ` ${String(i + 1).padStart(2)}. [${T.fmtSec(s.start)}+${s.dur.toFixed(2)}s] ${s.kind === 'gap' ? '(빈 구간)' : `${s.src} ${T.fmtSec(s.srcIn)}~${T.fmtSec(s.srcOut)}${s.say ? `  ← say "${s.say}"` : ''}`}`).join('\n') + (r.changes.length ? '\n⚠ 이전 해석에서 바뀐 구간:\n' + r.changes.map(c => `  ${c.key} "${c.say}" ${c.before.map(x => T.fmtSec(x)).join('~')} → ${c.after.map(x => T.fmtSec(x)).join('~')}`).join('\n') : '') + (r.warnings.length ? '\n' + r.warnings.join('\n') : '')
});

def('plan', {
  desc: '렌더 전 최종 타임라인·ffmpeg 계획 확인', pos: ['project'], flags: { output: 'str', graph: 'bool', proxy: 'bool' },
  run: async (ctx, a) => {
    const p = await PL.plan(ctx.ws, need(a, 'project'), { output: a.output, mode: a.proxy ? 'proxy' : 'final' });
    return { ...p.summary, notes: p.compiled.notes, output: { width: p.compiled.width, height: p.compiled.height, fps: p.compiled.fps, preset: p.compiled.preset, durationSec: p.compiled.outDurationF / p.model.fps }, ffmpegArgs: p.compiled.args, filterGraph: a.graph ? p.compiled.filterComplex : undefined };
  },
  fmt: r => `${r.title} — ${r.width}x${r.height}@${r.fps}, 길이 ${T.fmtSec(r.duration)} → 출력 ${r.output.width}x${r.output.height}@${r.output.fps} (${r.output.preset})\n` + r.tracks.map(t => ` [${t.id}/${t.type}]\n` + t.items.map(i => `   ${T.fmtSec(i.start)} +${(i.dur ?? 0).toFixed(2)}s  ${i.kind}${i.src ? ' ' + i.src : ''}${i.text ? ' "' + i.text + '"' : ''}${i.say ? ' ←say' : ''}`).join('\n')).join('\n') + (r.notes.length ? '\n' + r.notes.map(n => 'ℹ ' + n).join('\n') : '') + (r.filterGraph ? '\n--- filter_complex ---\n' + r.filterGraph : '')
});

/* ====================== 렌더 · 프레임 · 검수 ====================== */
const renderFmt = r => `✅ ${r.mode === 'proxy' ? '미리보기' : '최종'} 렌더 완료: ${r.relFile}\n   ${r.width}x${r.height} ${r.fps}fps, ${r.durationSec.toFixed(2)}초, ${(r.bytes / 1e6).toFixed(1)}MB` + (r.notes && r.notes.length ? '\n   ' + r.notes.join(' / ') : '') + (r.changes && r.changes.length ? '\n   ⚠ say 해석이 바뀐 구간 ' + r.changes.length + '곳 (`resolve` 로 확인)' : '');
def('preview', {
  desc: '저화질 프록시 렌더(최종과 같은 컴파일 경로). --range 1:00-1:30', pos: ['project'], flags: { range: 'str', output: 'str' }, long: true,
  run: async (ctx, a) => {
    const name = need(a, 'project'); let range;
    if (a.range) { const m = buildModel(ctx.ws.read(name)); const [x, y] = T.parseRange(a.range, m.fps); range = [Math.round(x * m.fps), Math.round(y * m.fps)]; }
    return PL.render(ctx.ws, name, { mode: 'proxy', range, output: a.output, signal: ctx.signal, progress: ctx.progress });
  }, fmt: renderFmt
});
def('render', {
  desc: '최종 렌더 (출력은 작업폴더 안만, 덮어쓰기는 --force)', pos: ['project'], flags: { output: 'str', force: 'bool' }, long: true,
  run: async (ctx, a) => PL.render(ctx.ws, need(a, 'project'), { mode: 'final', output: a.output, force: a.force, signal: ctx.signal, progress: ctx.progress }), fmt: renderFmt
});
def('frame', {
  desc: '편집 결과의 해당 시점 프레임 PNG (AI가 이미지를 보고 확인)', pos: ['project'], flags: { at: 'str', count: 'num', step: 'num', small: 'bool', output: 'str' }, long: true,
  run: async (ctx, a) => {
    const name = need(a, 'project'); const m = buildModel(ctx.ws.read(name));
    const at = T.parseSeconds(need(a, 'at', '예: --at 3:20'), m.fps);
    return PL.frames(ctx.ws, name, { at, count: num(a.count, 1), step: num(a.step, 1), small: a.small, output: a.output, signal: ctx.signal });
  }, fmt: r => r.files.map(f => f).join('\n')
});
def('review', {
  desc: '렌더 결과 자동 검수 → review.json (규칙 기반; 주관 품질은 판단 못 함)', pos: ['project'], flags: { which: 'str' }, long: true,
  run: async (ctx, a) => review(ctx.ws, need(a, 'project'), { which: a.which || 'latest', signal: ctx.signal, progress: ctx.progress }), fmt: r => r.summary + (r.openNotes.length ? `\n열린 메모 ${r.openNotes.length}개: ` + r.openNotes.map(n => `[${n.at || '-'}] ${n.text}`).join(' / ') : '') + '\n※ ' + r.limits
});
def('auto', {
  desc: '검증→해석→프록시→검수 자동 루프(최대 N회). 오류가 남으면 "완료"라고 하지 않음', pos: ['project'], flags: { 'max-rounds': 'num', range: 'str' }, long: true,
  run: async (ctx, a) => auto(ctx.ws, need(a, 'project'), { maxRounds: num(a['max-rounds'], 3), signal: ctx.signal, progress: ctx.progress, log: ctx.log }),
  fmt: r => `${r.status === 'ok' ? '✅ 완료' : r.status === 'needs-attention' ? '⚠ 조치 필요(완료 아님)' : '❌ 실패'}\n${r.message}` + (r.appliedFixes.length ? '\n자동 수정: ' + r.appliedFixes.join(', ') : '') + (r.openNotes.length ? `\n처리할 열린 메모 ${r.openNotes.length}개` : '')
});

/* ====================== 편집 명령 ====================== */
def('undo', { desc: '직전 수정 되돌리기', pos: ['project'], run: (ctx, a) => ctx.ws.undo(need(a, 'project')), fmt: r => `되돌렸습니다 (남은 이력 ${r.remaining}개)` });
def('history', { desc: '수정 이력', pos: ['project'], run: (ctx, a) => ({ history: ctx.ws.history(need(a, 'project')) }), fmt: r => r.history.map((h, i) => ` ${i + 1}. ${h.file}`).join('\n') || '이력 없음' });

const editFlags = { force: 'bool' };
def('clip add', { desc: '클립 추가 --src <mediaId> [--in --out | --say --to-say] [--track V1] [--index N] [--speed --fx --auto --id]', pos: ['project'], flags: { src: 'str', in: 'str', out: 'str', say: 'str', 'to-say': 'str', nth: 'str', near: 'str', track: 'str', index: 'num', speed: 'str', fx: 'str', auto: 'str', id: 'str', volume: 'str', at: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.clipAdd(s, a), 'clip-add', a.force) });
def('clip set', { desc: '요소 속성 변경: clip set <프로젝트> <선택자> key=value … (빈 값 = 속성 삭제). 선택자 예: V1:3, c1', pos: ['project', 'selector'], kv: true, flags: editFlags, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.nodeSet(s, need(a, 'selector'), a.kv || {}), 'set', a.force) });
def('clip rm', { desc: '요소 삭제(타임라인은 순차 배치라 뒤 클립이 자동으로 당겨짐 = ripple)', pos: ['project', 'selector'], flags: editFlags, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.nodeRm(s, need(a, 'selector')), 'rm', a.force) });
def('clip ripple', { desc: 'clip rm 과 같음(순차 타임라인이라 삭제가 곧 리플)', pos: ['project', 'selector'], flags: editFlags, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.nodeRm(s, need(a, 'selector')), 'ripple', a.force) });
def('clip mv', { desc: '요소를 N번째 위치로 이동: clip mv <프로젝트> <선택자> <위치>', pos: ['project', 'selector', 'to'], flags: editFlags, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.clipMv(s, need(a, 'selector'), need(a, 'to')), 'mv', a.force) });
def('clip split', { desc: '원본 시간 기준으로 클립 분할: clip split <프로젝트> <선택자> <시간>', pos: ['project', 'selector', 'at'], flags: editFlags, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.clipSplit(s, need(a, 'selector'), need(a, 'at'), mediaDur(ctx, a.project)), 'split', a.force) });
def('node add', { desc: '임의 태그 추가: node add <프로젝트> <부모선택자> <태그> [key=value …] [--text 내용] [--index N]', pos: ['project', 'parent', 'tag'], kv: true, flags: { text: 'str', index: 'num', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.nodeAdd(s, need(a, 'parent'), need(a, 'tag'), a.kv || {}, a.text, a.index !== undefined ? a.index - 1 : undefined), 'node-add', a.force) });
def('node set', { desc: '요소 속성/텍스트 변경', pos: ['project', 'selector'], kv: true, flags: { text: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.nodeSet(s, need(a, 'selector'), a.kv || {}, a.text), 'node-set', a.force) });
def('node rm', { desc: '요소 삭제', pos: ['project', 'selector'], flags: editFlags, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.nodeRm(s, need(a, 'selector')), 'node-rm', a.force) });
def('title add', { desc: '제목/하단자막 추가 --at --dur --text [--style title|lower-third|plain --anim fade|up|pop|none]', pos: ['project'], flags: { at: 'str', dur: 'str', text: 'str', style: 'str', anim: 'str', track: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.titleAdd(s, a), 'title-add', a.force) });
def('audio add', { desc: '배경음/효과음 추가 --src [--volume --duck main:-12dB --fade-in --fade-out --loop --at --sfx]', pos: ['project'], flags: { src: 'str', volume: 'str', duck: 'str', 'fade-in': 'str', 'fade-out': 'str', loop: 'bool', at: 'str', sfx: 'bool', track: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.audioAdd(s, a), 'audio-add', a.force) });
def('fx set', { desc: '효과 설정: fx set <프로젝트> <color|denoise|loudnorm|eq|compress|stabilize|chromakey> key=value …', pos: ['project', 'tag'], kv: true, flags: editFlags, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.fxSet(s, need(a, 'tag'), a.kv || {}), 'fx-set', a.force) });
def('captions set', { desc: '자막 설정: captions set <프로젝트> from=main style=youtube-bold highlight=word max-chars=18 …', pos: ['project'], kv: true, flags: editFlags, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.captionsSet(s, a.kv || {}), 'captions-set', a.force) });
def('transition add', { desc: '지정 요소 뒤에 전환 추가: transition add <프로젝트> <선택자> [--type dissolve --dur 0.5]', pos: ['project', 'after'], flags: { type: 'str', dur: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.transitionAdd(s, need(a, 'after'), a.type, a.dur), 'transition-add', a.force) });
def('track add', { desc: '트랙 추가: track add <프로젝트> --id V2 --type overlay|video|audio', pos: ['project'], flags: { id: 'str', type: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.trackAdd(s, need(a, 'id'), need(a, 'type')), 'track-add', a.force) });
def('output add', { desc: '출력 추가: output add <프로젝트> --file out/x.mp4 [--preset shorts-9x16 --reframe center|blur-bg --range "say:문장"|1:00-1:30 --id]', pos: ['project'], flags: { file: 'str', preset: 'str', reframe: 'str', range: 'str', id: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.outputAdd(s, a), 'output-add', a.force) });
def('chart add', { desc: '차트 장면 추가: chart add <프로젝트> --type bar|line|pie|donut|progress (--data "CSV/JSON" | --src data.csv) --title --unit --at --dur [--track V2]', pos: ['project'], flags: { type: 'str', data: 'str', src: 'str', title: 'str', subtitle: 'str', unit: 'str', color: 'str', at: 'str', dur: 'str', track: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.chartAdd(s, a), 'chart-add', a.force) });
def('slides add', { desc: '슬라이드 자동 구성: slides add <프로젝트> --src slides.json [--at --dur --transition fade] — 이미지/제목 목록으로 장면 시퀀스를 만든다', pos: ['project'], flags: { src: 'str', data: 'str', at: 'str', dur: 'str', transition: 'str', captions: 'str', track: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.slidesAdd(s, a), 'slides-add', a.force) });
def('slides plan', {
  desc: '슬라이드 목록의 시간표 미리보기(파일을 고치지 않음): slides plan <프로젝트> --src slides.json [--at 0 --dur 12]', pos: ['project'], flags: { src: 'str', data: 'str', at: 'str', dur: 'str' },
  run: (ctx, a) => {
    const name = need(a, 'project'); const m = buildModel(ctx.ws.read(name));
    let text = a.data;
    if (text === undefined && a.src) text = fs.readFileSync(ctx.ws.safePath(a.src, { mustExist: true }), 'utf8');
    if (text === undefined) throw new CutError('slides plan 에는 --src 또는 --data 가 필요합니다.', { code: 'ARGS' });
    const entries = SL.parseSlides(text);
    const at = a.at ? T.parseSeconds(a.at, m.fps) : 0; const dur = a.dur ? T.parseSeconds(a.dur, m.fps) : null;
    const times = SL.schedule(entries, { at, totalDur: dur });
    return { count: entries.length, slides: entries.map((e, i) => ({ index: i + 1, title: e.title, hasImage: !!e.image, at: T.fmtSec(times[i].at), atSec: times[i].at, dur: +times[i].dur.toFixed(2) })) };
  },
  fmt: r => `${r.count}장\n` + r.slides.map(s => ` ${String(s.index).padStart(2)}. [${s.at} +${s.dur}s] ${s.title || '(제목 없음)'}${s.hasImage ? ' (이미지)' : ' (카드 생성)'}`).join('\n')
});
def('speakers', {
  desc: '화자 A/B 후보(휴리스틱: 무음 분할 + 음높이/음량 2무리) — ML 아님, 정확도 한계 있음', pos: ['project'], flags: { media: 'str', 'min-pause': 'str' }, long: true,
  run: (ctx, a) => SP.speakers(ctx.ws, need(a, 'project'), buildModel(ctx.ws.read(need(a, 'project'))), { media: a.media, minPause: a['min-pause'] ? Number(a['min-pause']) : 0.35, signal: ctx.signal }),
  fmt: r => `화자 후보 ${r.segments.length}구간 (A ${r.counts ? r.counts.A : 0} / B ${r.counts ? r.counts.B : 0})\n` + (r.segments || []).map(s => `  ${s.speaker} [${s.at} +${s.dur}s] ~${s.f0HzEstimate || '-'}Hz ${s.text ? '“' + s.text + '”' : ''}`).join('\n') + `\n※ ${r.limit}`
});
def('faces', {
  desc: '얼굴 추적 지원 여부(현재 미지원)와 대안 안내',
  run: () => ({ supported: false, reason: '얼굴 검출 모델(OpenCV/ML)을 넣지 않았습니다. 외부 ML 없이 "얼굴 위치"를 정확히 찾는 것은 불가능합니다.', alternatives: ['출력 reframe="center" 또는 "blur-bg" 로 구도를 잡으세요.', '얼굴이 움직이면 <clip at pos scale> 로 B-roll/화면 배치를 직접 지정하세요.', '정확한 얼굴 추적이 필요하면 OpenCV/MediaPipe 를 설치하고 이 명령을 확장하세요.'] }),
  fmt: r => `얼굴 추적: 미지원\n  ${r.reason}\n` + r.alternatives.map(x => '  · ' + x).join('\n')
});
def('caps', {
  desc: 'ffmpeg/인코더/필터/브라우저 가용성(JSON)', run: async () => { const c = await CAPS.ffmpegCaps(); const asr = Tx.asrStatus('small'); return { ffmpeg: { path: c.path, version: c.version, filterScript: c.filterScript, filters: { vidstab: !!(c.filters.vidstabdetect && c.filters.vidstabtransform), libass: !!c.filters.ass, drawtext: !!c.filters.drawtext }, encoders: { libx264: !!c.encoders.libx264, libx265: !!c.encoders.libx265, nvenc: !!c.encoders.h264_nvenc, qsv: !!c.encoders.h264_qsv, videotoolbox: !!c.encoders.h264_videotoolbox } }, whisper: { available: !!asr.binary, model: asr.model || null }, chrome: { available: !!require('./pipeline').findBrowser() } }; }, fmt: r => JSON.stringify(r, null, 2)
});

/* ====================== 받아쓰기 (whisper.cpp) ====================== */
/** 자막 SRT 저장 경로(작업폴더 기준). 프로젝트·미디어·언어별로 하나씩. */
function captionsRel(name, media, lang) {
  const safe = s => String(s || 'ko').replace(/[^\w.-]+/g, '_');
  return `captions/${name}.${safe(media)}.${safe(lang)}.srt`;
}
function writeSrtFile(ctx, rel, srt) {
  const abs = ctx.ws.safePath(rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const text = /\n$/.test(srt) ? srt : srt + '\n';
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, abs);
  return rel;
}
/** .cut.html 의 <captions> 를 srt 파일 참조로 바꿔 프로젝트에 자막을 붙인다 */
function applyCaptions(ctx, name, rel, style) {
  const src = ctx.ws.read(name);
  const out = N.captionsSet(src, { srt: rel, from: '', ...(style ? { style } : {}) });
  const w = ctx.ws.write(name, out, { reason: 'transcribe-apply' });
  return { errors: w.errors.length, warnings: w.warnings.length, changed: out !== src };
}
function readTranscript(ctx, name, media) {
  const m = buildModel(ctx.ws.read(name));
  const id = media || Object.keys(m.media)[0];
  if (!m.media[id]) throw new CutError(`media "${id}" 가 없습니다. (있는 것: ${Object.keys(m.media).join(', ')})`, { code: 'MEDIA_REF' });
  const f = path.join(ctx.ws.stateRoot, name, 'analysis', id, 'transcript.json');
  const tr = PL.readJson(f);
  return { id, tr, rel: tr ? captionsRel(name, id, tr.language || 'ko') : null };
}

def('transcribe', {
  desc: '받아쓰기(로컬 whisper.cpp): 16kHz WAV → whisper-cli(-osrt/-ovtt) → 자막. --media main --lang ko|auto --model base|small --chunk 60 [--apply]',
  pos: ['project'], flags: { media: 'str', lang: 'str', model: 'str', chunk: 'num', apply: 'bool', style: 'str', 'max-chars': 'num', 'max-lines': 'num' }, long: true,
  run: async (ctx, a) => {
    const name = need(a, 'project'); const m = buildModel(ctx.ws.read(name));
    const id = a.media || Object.keys(m.media)[0];
    if (!m.media[id]) throw new CutError(`media "${id}" 가 없습니다. (있는 것: ${Object.keys(m.media).join(', ')})`, { code: 'MEDIA_REF' });
    const abs = ctx.ws.safePath(m.media[id].src, { mustExist: true });
    const dir = ctx.ws.sub(name, 'analysis', id);
    const lang = a.lang || Tx.DEFAULT_LANG;
    const model = a.model || Tx.DEFAULT_MODEL;
    const tr = await Tx.transcribe(abs, dir, {
      lang, model, chunkSec: a.chunk, signal: ctx.signal, onProgress: ctx.progress,
      maxChars: a['max-chars'], maxLines: a['max-lines']
    });
    PL.writeJson(path.join(dir, 'transcript.json'), tr);
    fs.writeFileSync(path.join(dir, 'transcript.srt'), tr.srt);
    fs.writeFileSync(path.join(dir, 'transcript.vtt'), tr.vtt);
    const rel = captionsRel(name, id, tr.language || lang);
    writeSrtFile(ctx, rel, tr.srt);
    let applied = null;
    if (a.apply) applied = applyCaptions(ctx, name, rel, a.style || 'youtube-bold');
    return {
      media: id, language: tr.language, model, engineVersion: tr.engineVersion, cues: tr.cues.length, words: tr.words.length,
      chunks: tr.chunks.length, durationSec: Number(tr.duration.toFixed(2)), srtFile: rel, applied,
      timing: tr.timing, cueList: tr.cues, srt: tr.srt
    };
  },
  fmt: r => `✅ 받아쓰기 완료 — ${r.media} (${r.language}, ${r.model}${r.engineVersion ? ' v' + r.engineVersion : ''})\n   자막 ${r.cues}개 · 단어 ${r.words}개 · 구간 ${r.chunks}개 · ${r.durationSec}초 (${(r.timing.totalMs / 1000).toFixed(1)}초 소요)\n   SRT: ${r.srtFile}${r.applied ? '\n   프로젝트에 자막 적용됨(<captions srt>)' : ''}\n\n` + r.cueList.slice(0, 8).map((c, i) => ` ${String(i + 1).padStart(2)}. [${T.fmtSec(c.start)}~${T.fmtSec(c.end)}] ${c.text}`).join('\n') + (r.cueList.length > 8 ? `\n   … ${r.cueList.length - 8}개 더` : '')
});
def('transcribe get', {
  desc: '받아쓰기 결과·자막 큐 조회 (편집된 SRT 가 있으면 그것을 우선)', pos: ['project'], flags: { media: 'str' },
  run: (ctx, a) => {
    const name = need(a, 'project');
    const { id, tr, rel } = readTranscript(ctx, name, a.media);
    if (!tr) return { media: id, available: false, status: Tx.asrStatus(Tx.DEFAULT_MODEL), hint: `\`tray-cut transcribe ${name} --media ${id} --lang ko\` 로 받아쓰기를 만드세요.` };
    const abs = ctx.ws.safePath(rel);
    const edited = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    const cues = edited ? require('../engine/captions').parseSrt(edited).map(c => ({ start: c.start, end: c.end, text: c.lines.join(' ').trim(), lines: c.lines })) : tr.cues;
    return { media: id, available: true, language: tr.language, model: tr.model, engineVersion: tr.engineVersion, chunks: (tr.chunks || []).length, timing: tr.timing, srtFile: rel, edited: !!edited, cues, srt: edited || tr.srt, status: Tx.asrStatus(tr.model || Tx.DEFAULT_MODEL) };
  },
  fmt: r => r.available === false ? `받아쓰기 없음 — ${r.hint}` : `■ ${r.media} (${r.language}, ${r.model}) 자막 ${r.cues.length}개 · SRT ${r.srtFile}${r.edited ? ' (편집본)' : ''}\n` + r.cues.slice(0, 40).map((c, i) => ` ${String(i + 1).padStart(2)}. [${T.fmtSec(c.start)}~${T.fmtSec(c.end)}] ${c.text}`).join('\n') + (r.cues.length > 40 ? `\n … ${r.cues.length - 40}개 더` : '')
});

def('transcribe save', {
  desc: '자막 저장: 수정한 큐(JSON) 또는 SRT 를 저장하고 --apply 로 프로젝트에 반영 (편집 UI 가 사용)',
  pos: ['project'], flags: { media: 'str', lang: 'str', cues: 'str', srt: 'str', file: 'str', apply: 'bool', style: 'str', 'max-chars': 'num', 'max-lines': 'num' },
  run: (ctx, a) => {
    const name = need(a, 'project');
    const { id, tr, rel: prevRel } = readTranscript(ctx, name, a.media);
    if (!tr && !a.srt && a.file === undefined) throw new CutError('받아쓰기 결과가 없습니다. 먼저 transcribe 를 실행하세요.', { code: 'NEED_TRANSCRIPT' });
    const lang = a.lang || (tr && tr.language) || 'ko';
    let srt = a.srt;
    let cues = null;
    if (a.file !== undefined) srt = fs.readFileSync(ctx.ws.safePath(a.file, { mustExist: true }), 'utf8');
    if (a.cues !== undefined) {
      let parsed; try { parsed = typeof a.cues === 'string' ? JSON.parse(a.cues) : a.cues; } catch (e) { throw new CutError('--cues 는 JSON 배열 문자열이어야 합니다.', { code: 'ARGS' }); }
      if (!Array.isArray(parsed)) throw new CutError('--cues 는 [{start,end,text}] 배열이어야 합니다.', { code: 'ARGS' });
      const clean = parsed.map(c => ({ start: Math.max(0, Number(c.start) || 0), end: Math.max(Number(c.start) || 0, Number(c.end) || Number(c.start) || 0), text: String(c.text || '').replace(/\s+/g, ' ').trim() })).filter(c => c.text);
      cues = clean.map(c => ({ ...c, lines: require('../engine/captions').wrapWords(c.text.split(' '), Number(a['max-chars'] || 18)) }));
      srt = toSrt(cues);
    }
    if (srt === undefined) throw new CutError('저장할 자막이 없습니다. --cues 또는 --srt/--file 이 필요합니다.', { code: 'ARGS' });
    const rel = captionsRel(name, id, lang);
    writeSrtFile(ctx, rel, srt);
    let applied = null;
    if (a.apply) applied = applyCaptions(ctx, name, rel, a.style || 'youtube-bold');
    return { media: id, srtFile: rel, previous: prevRel, cues: cues ? cues.length : require('../engine/captions').parseSrt(srt).length, applied };
  },
  fmt: r => `저장: ${r.srtFile} (자막 ${r.cues}개)${r.applied ? ' · 프로젝트에 적용(<captions srt>)' : ''}`
});

/* ====================== 메모 ====================== */
def('note add', { desc: '구간 메모 추가: note add <프로젝트> --at 3:20 --text "…" [--by human|ai]', pos: ['project'], flags: { at: 'str', text: 'str', by: 'str', ...editFlags }, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.noteAdd(s, { at: a.at, text: need(a, 'text'), by: a.by }), 'note-add', a.force) });
def('note list', { desc: '메모 목록 (--open: 열린 것만)', pos: ['project'], flags: { open: 'bool' }, run: (ctx, a) => ({ notes: N.notesOf(ctx.ws.read(need(a, 'project')), a.open) }), fmt: r => r.notes.length ? r.notes.map(n => ` ${n.id} [${n.at || '-'}] (${n.by}, ${n.status}) ${n.text}`).join('\n') : '메모 없음' });
def('note done', { desc: '메모 처리 완료: note done <프로젝트> <id>', pos: ['project', 'id'], flags: editFlags, run: (ctx, a) => edit(ctx, need(a, 'project'), s => N.noteDone(s, need(a, 'id')), 'note-done', a.force) });
C['notes'] = { ...C['note list'], name: 'notes' };

/* ====================== batch · models ====================== */
def('batch', {
  desc: '템플릿 프로젝트를 여러 영상에 적용: batch <템플릿프로젝트> --media "raw/*.mp4" [--render]  (템플릿의 {{media}} {{name}} 치환)', pos: ['template'], flags: { media: 'str', render: 'bool', force: 'bool' }, long: true,
  run: async (ctx, a) => {
    const tpl = need(a, 'template'); const src = ctx.ws.read(tpl); const pat = need(a, 'media');
    const dir = path.dirname(pat); const re = new RegExp('^' + path.basename(pat).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    const absDir = ctx.ws.safePath(dir === '.' ? '.' : dir, { mustExist: true });
    const files = fs.readdirSync(absDir).filter(f => re.test(f)).sort();
    if (!files.length) throw new CutError(`"${pat}" 와 일치하는 파일이 없습니다.`, { code: 'NOT_FOUND' });
    const results = [];
    for (const [i, f] of files.entries()) {
      const rel = (dir === '.' ? f : dir.replace(/\\/g, '/') + '/' + f); const base = path.basename(f, path.extname(f)).replace(/[^\p{L}\p{N}_-]/gu, '');
      const name = `${tpl}-${base}`.slice(0, 60);
      const out = src.replace(/\{\{media\}\}/g, rel).replace(/\{\{name\}\}/g, base);
      ctx.ws.write(name, out, { create: true, force: true, reason: 'batch' });
      const r = { project: name, media: rel };
      if (a.render) { ctx.progress({ percent: Math.floor(i / files.length * 100), message: `${name} 렌더` }); r.render = await PL.render(ctx.ws, name, { mode: 'final', force: a.force, signal: ctx.signal }); }
      results.push(r);
    }
    return { projects: results };
  }, fmt: r => r.projects.map(p => ` ${p.project} ← ${p.media}${p.render ? ' → ' + p.render.relFile : ''}`).join('\n')
});
def('models list', { desc: '음성 인식 모델 상태', run: () => ({ models: Tx.MODELS.map(m => ({ name: m, path: Tx.findModel(m) })), dirs: Tx.modelDirs(), whisper: Tx.findWhisper() }), fmt: r => r.models.map(m => ` ${m.path ? '✔' : '·'} ${m.name}${m.path ? ' → ' + m.path : ''}`).join('\n') + '\n검색 위치: ' + r.dirs.join(', ') });
def('models pull', {
  desc: '모델 다운로드(공식 호스팅). 무료이지만 용량이 큽니다. 받은 파일의 sha256 을 출력하니 공식 값과 대조하세요', pos: ['model'], long: true,
  run: async (ctx, a) => Tx.pullModel(need(a, 'model'), { onProgress: ctx.progress }), fmt: r => `저장: ${r.path} (${(r.bytes / 1e6).toFixed(0)}MB)\nsha256: ${r.sha256}\n※ 공식 페이지의 해시와 대조해 무결성을 확인하세요(자동 대조는 하지 않음).`
});

module.exports = { COMMANDS: C, TEMPLATES };
