/*
 * TRAY Office · 영상(TRAY Cut, .cut.html) 프로젝트 조작
 *
 *  - 문법 검증·백업·원자적 저장은 vendor(third_party/tray-cut)의 Workspace 를 그대로 씁니다.
 *    (Cut 과 Office 가 같은 폴더·같은 규칙을 쓰도록 — 검증 규칙을 두 벌로 만들지 않습니다.)
 *  - 편집 화면은 server/cut-bridge.js 가 띄우는 Cut 서버를 /cut/ 으로 중계해 보여 줍니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ops = require('./ops.js');
const K = require('./kinds.js');

const CUT_DIR = path.resolve(__dirname, '..', 'third_party', 'tray-cut');
const CUT_BIN = path.join(CUT_DIR, 'bin', 'tray-cut.js');

function vendor(mod) {
  try { return require(path.join(CUT_DIR, mod)); }
  catch (e) {
    const err = new ops.OpError(`TRAY Cut 부품을 읽지 못했습니다 (${mod}). third_party/tray-cut 폴더가 있는지 확인하세요. — ${e.message}`);
    err.hint = '`third_party/tray-cut` 는 TRAY Cut 원본 사본입니다. 폴더째 다시 복사하면 됩니다.';
    throw err;
  }
}
const CutError = () => vendor('engine/errors.js').CutError;
function toOp(e) {
  const CE = CutError();
  if (e instanceof CE) {
    const oe = new ops.OpError(e.message, { hint: e.hint, cutCode: e.code, candidates: e.candidates });
    oe.cutCode = e.code;
    oe.hint = e.hint;
    return oe;
  }
  return e;
}
const cutWsCache = new Map();
function cutWs(ws) {
  const root = ws.root;
  if (!cutWsCache.has(root)) {
    const CutWorkspace = vendor('server/workspace.js').Workspace;
    cutWsCache.set(root, new CutWorkspace(root));
  }
  return cutWsCache.get(root);
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 새 프로젝트 기본 코드 — 미디어 없이도 검증 0오류, 타임라인·출력 골격 포함. */
function skeleton(name, opts) {
  opts = opts || {};
  const title = esc(opts.title || name);
  const preset = opts.preset || 'youtube-1080p';
  const size = opts.size || (preset === 'shorts-9x16' ? '1080x1920' : '1920x1080');
  const outFile = `out/${String(name).replace(/["\\]/g, '')}.mp4`;
  return `<cut title="${title}" size="${size}" fps="30" preset="${preset}" lang="ko">

  <!-- 원본 영상을 raw/ 폴더에 넣고 아래 주석을 풀어 연결하세요. (원본은 절대 수정되지 않습니다)
  <media id="main" src="raw/영상.mp4"/>
  -->

  <timeline>
    <track id="V1" type="video">
      <!-- 새 프로젝트는 3초 빈 화면으로 시작합니다. 실제 영상을 넣을 때 이 <gap/> 을 지우고 <clip/> 을 넣으세요.
           구간 지정: <clip src="main" in="0" out="10"/> · 말로 지정: <clip src="main" say="시작" to-say="끝"/> -->
      <gap dur="3"/>
    </track>
  </timeline>

  <!-- 음량 정규화: <fx target="V1"><loudnorm target="-14 LUFS" peak="-1.5"/></fx> -->

  <output id="main" file="${outFile}" preset="${preset}"/>
</cut>
`;
}

function listCuts(ws) {
  const S = vendor('engine/schema.js');
  let files = [];
  try { files = fs.readdirSync(ws.root).filter(f => K.kindOfFile(f) === 'cut'); } catch (e) { return []; }
  return files.sort().map(f => {
    const name = K.stripExt(f);
    const full = path.join(ws.root, f);
    let st; try { st = fs.statSync(full); } catch (e) { return null; }
    let title = '', clips = 0, errors = null, warnings = null;
    try {
      const src = fs.readFileSync(full, 'utf8');
      const m = /<cut\b[^>]*\btitle\s*=\s*"([^"]*)"/.exec(src);
      title = m ? m[1] : '';
      clips = (src.replace(/<!--[\s\S]*?-->/g, '').match(/<clip\b/g) || []).length;
      const v = S.validate(src);
      errors = v.errors.length; warnings = v.warnings.length;
    } catch (e) { errors = errors == null ? 1 : errors; }
    return { name, title, clips, errors, warnings, mtime: st.mtimeMs, size: st.size };
  }).filter(Boolean);
}

function newCut(ws, name, opts) {
  opts = opts || {};
  const w = cutWs(ws);
  // 이름 규칙은 Office(ops.Workspace.safeName)와 Cut 양쪽을 통과해야 합니다.
  const clean = ws.safeName(name, 'cut');
  if (w.exists(clean)) throw new ops.OpError(`영상 "${clean}"이(가) 이미 있습니다.`);
  const src = opts.source ? ops.normalize(opts.source) : skeleton(clean, opts);
  try {
    const r = w.write(clean, src, { create: true, reason: 'office-new' });
    return { ok: true, name: clean, file: clean + K.extOf('cut'), clips: (src.replace(/<!--[\s\S]*?-->/g, '').match(/<clip\b/g) || []).length, errors: r.errors.length, warnings: r.warnings.length, source: src };
  } catch (e) { throw toOp(e); }
}

function readCut(ws, name) {
  const w = cutWs(ws);
  const clean = ws.safeName(name, 'cut');
  if (!w.exists(clean)) throw new ops.OpError(`영상 "${clean}"이(가) 없습니다. (\`video list\` 로 확인)`);
  const source = ops.normalize(fs.readFileSync(w.file(clean), 'utf8'));
  return { name: clean, source, hash: require('../engine/parser.js').hash(source), path: w.file(clean) };
}

function writeCut(ws, name, source, opts) {
  opts = opts || {};
  const w = cutWs(ws);
  const clean = ws.safeName(name, 'cut');
  try {
    const r = w.write(clean, ops.normalize(source), { create: !!opts.create, force: !!opts.force, reason: 'office-write' });
    return { ok: true, name: clean, errors: r.errors.length, warnings: r.warnings.length, beforeErrors: r.beforeErrors };
  } catch (e) { throw toOp(e); }
}

function validateCut(ws, name) {
  const d = readCut(ws, name);
  const S = vendor('engine/schema.js');
  const w = cutWs(ws);
  const v = S.validate(d.source, { fileCheck: p => w.fileCheck(p) });
  return {
    name: d.name, ok: v.errors.length === 0, errors: v.errors.length, warnings: v.warnings.length,
    diagnostics: v.errors.map(x => ({ level: 'error', line: x.line, message: x.message, hint: x.hint }))
      .concat(v.warnings.map(x => ({ level: 'warn', line: x.line, message: x.message, hint: x.hint }))),
  };
}

/** ffmpeg 준비 상태 — TRAY Cut 과 같은 탐색 순서(vendor → 환경변수 → PATH). */
let ffCache = { at: 0, value: null };
async function ffmpegInfo(refresh) {
  if (!refresh && ffCache.value && Date.now() - ffCache.at < 60000) return ffCache.value;
  const F = vendor('server/ffmpeg.js');
  const bin = F.findBinary('ffmpeg'), probe = F.findBinary('ffprobe');
  let version = null;
  if (bin) { try { const v = await F.version('ffmpeg'); version = v && v.version; } catch (e) { /* */ } }
  const value = { ffmpeg: !!bin, ffprobe: !!probe, path: bin || null, version };
  ffCache = { at: Date.now(), value };
  return value;
}

function schema(topic) { return vendor('engine/schema.js').describe(topic || undefined); }

function deleteCut(ws, name) {
  const w = cutWs(ws);
  const clean = ws.safeName(name, 'cut');
  const f = w.file(clean);
  if (!fs.existsSync(f)) throw new ops.OpError(`영상 "${clean}"이(가) 없습니다.`);
  fs.unlinkSync(f); // Cut 과 같은 폴더의 .tray-cut 상태는 남겨 둡니다(되살릴 여지 보존)
  return { ok: true, name: clean, deleted: path.basename(f) };
}

module.exports = { CUT_DIR, CUT_BIN, skeleton, listCuts, newCut, readCut, writeCut, validateCut, ffmpegInfo, schema, deleteCut, cutWs };
