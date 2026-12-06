'use strict';
const path = require('path');
const { CutError, didYouMean } = require('./errors');
const P = require('./parser');
const T = require('./time');
const presets = require('./presets.json');

const PRESET_NAMES = Object.keys(presets).filter(k => !k.startsWith('_'));
const SPEC = { /* 아래에서 채움 */ };
const time = { type: 'time' };
const num = { type: 'number' };
const str = { type: 'string' };
const bool = { type: 'bool' };

SPEC.cut = { parents: [null, '#root'], attrs: { title: str, size: str, fps: num, theme: str, preset: { type: 'enum', values: PRESET_NAMES }, lang: str, 'target-duration': time }, doc: '프로젝트 루트' };
SPEC.media = { parents: ['cut'], attrs: { id: { type: 'id', required: true }, src: { type: 'path', required: true } }, doc: '원본 미디어(읽기 전용)' };
SPEC.analyze = { parents: ['cut'], attrs: { media: { required: true }, asr: str, model: str, frames: str, 'silence-db': num, 'silence-min': num }, doc: '분석 지시(분석 결과는 .tray-cut/ 에 저장)' };
SPEC.vars = { parents: ['cut'], attrs: {}, doc: '변수 묶음 (미구현: 파서만 허용)' };
SPEC.v = { parents: ['vars'], attrs: { name: { required: true }, value: str }, doc: '변수 (미구현)' };
SPEC.include = { parents: ['cut', 'timeline'], attrs: { src: { required: true } }, doc: '다른 프로젝트 포함 (미구현)' };
SPEC.timeline = { parents: ['cut'], attrs: {}, doc: '타임라인' };
SPEC.track = { parents: ['timeline'], attrs: { id: { type: 'id', required: true }, type: { type: 'enum', values: ['video', 'overlay', 'audio'], required: true }, label: str, muted: bool, locked: bool, hidden: bool }, doc: '트랙. video=본편(순차 이어붙이기), overlay=제목·장면·워터마크·B-롤·차트, audio=배경음·효과음' };
SPEC.clip = {
  parents: ['track'],
  attrs: {
    id: { type: 'id' }, src: { required: true }, in: time, out: time, from: time, to: time, say: str, 'to-say': str, nth: num, near: time, pad: num,
    auto: str, speed: num, fx: str, volume: num, mute: bool, reverse: bool, at: time, pos: str, scale: num, 'fade-in': num, 'fade-out': num
  },
  doc: '클립. in/out(=from/to) 은 원본 시간, say/to-say 는 받아쓰기 내용으로 구간 지정. overlay 트랙에서는 at(타임라인 시작)로 B-roll 겹치기'
};
SPEC.gap = { parents: ['track'], attrs: { id: { type: 'id' },  dur: { type: 'time', required: true } }, doc: '검은 화면 + 무음 간격' };
SPEC.transition = { parents: ['track'], attrs: { id: { type: 'id' },  type: { type: 'string' }, dur: time }, doc: '앞뒤 클립 사이 전환(xfade 이름: dissolve=fade, fadeblack, wipeleft, slideleft …)' };
SPEC.captions = { parents: ['timeline'], attrs: { from: str, style: str, highlight: { type: 'enum', values: ['none', 'word'] }, lang: str, 'max-chars': num, 'max-lines': num, srt: { type: 'path' }, font: str, size: num }, doc: '자막. from=받아쓰기 미디어 id, srt=외부(번역) SRT 파일' };
SPEC.title = { parents: ['track'], attrs: { id: { type: 'id' },  at: { type: 'time', required: true }, dur: { type: 'time', required: true }, style: { type: 'enum', values: ['title', 'lower-third', 'plain'] }, anim: { type: 'enum', values: ['none', 'fade', 'up', 'pop'] }, pos: str, font: str, size: num, color: str }, text: true, doc: '제목/하단 자막(텍스트 내용이 표시 문구)' };
SPEC.scene = { parents: ['track'], attrs: { id: { type: 'id' },  src: { type: 'path', required: true }, slide: num, at: { type: 'time', required: true }, dur: { type: 'time', required: true } }, doc: '이미지/HTML 장면(HTML은 헤드리스 브라우저로 1장 캡처). slide 선택은 코드포인트 연동 필요(미구현)' };
SPEC.chart = { parents: ['track'], attrs: { id: { type: 'id' },  type: { type: 'enum', values: ['bar', 'line', 'pie', 'donut', 'progress'] }, data: str, src: { type: 'path' }, title: str, subtitle: str, unit: str, color: str, min: num, max: num, at: { type: 'time', required: true }, dur: { type: 'time', required: true } }, doc: '데이터 차트 장면. type=bar|line|pie|donut|progress, data="CSV 또는 JSON 문자열" 또는 src="data.csv|.json". 렌더·미리보기 때 실제 이미지로 그려집니다' };
SPEC.slides = { parents: ['track'], attrs: { id: { type: 'id' },  src: { type: 'path' }, data: str, at: time, dur: time, transition: str, captions: { type: 'enum', values: ['on', 'off', 'true', 'false'] } }, doc: '슬라이드/카드뉴스 자동 구성. src=JSON [{image?,title?,body?,dur?}] 또는 data 인라인. 이미지가 없으면 제목·본문으로 카드 이미지를 그려 순서대로 배치합니다' };
SPEC.card = { parents: ['track'], attrs: { id: { type: 'id' },  src: { type: 'path' }, at: time, dur: time }, doc: '카드뉴스 장면 (미구현)' };
SPEC.watermark = { parents: ['track'], attrs: { id: { type: 'id' },  src: { type: 'path', required: true }, pos: str, opacity: num, scale: num, at: time, dur: time }, doc: '워터마크 이미지' };
SPEC['progress-bar'] = { parents: ['track'], attrs: { color: str, height: num }, doc: '진행 막대 (미구현)' };
SPEC.audio = { parents: ['track'], attrs: { id: { type: 'id' },  src: { required: true }, at: time, in: time, out: time, volume: num, duck: str, 'fade-in': num, 'fade-out': num, loop: bool }, doc: '배경음/보이스오버. duck="main:-12dB" 는 말소리가 있을 때 배경음을 줄임' };
SPEC.sfx = { parents: ['track'], attrs: { id: { type: 'id' },  src: { required: true }, at: { type: 'time', required: true }, volume: num }, doc: '효과음' };
SPEC.fx = { parents: ['cut'], attrs: { target: str }, doc: '효과 묶음(본편 트랙에 적용)' };
SPEC.color = { parents: ['fx'], attrs: { brightness: num, contrast: num, saturation: num, gamma: num, temperature: num, lut: { type: 'path' } }, doc: '색 보정' };
SPEC.denoise = { parents: ['fx'], attrs: { audio: bool, video: { type: 'enum', values: ['off', 'light', 'strong', 'true', 'false'] } }, doc: '노이즈 제거' };
SPEC.loudnorm = { parents: ['fx'], attrs: { target: str, peak: str }, doc: '최종 음량 정규화(예: target="-14 LUFS" peak="-1.5")' };
SPEC.eq = { parents: ['fx'], attrs: { highpass: num, lowpass: num, bass: num, treble: num }, doc: '간단한 EQ' };
SPEC.compress = { parents: ['fx'], attrs: { threshold: str, ratio: num, attack: num, release: num }, doc: '음성 컴프레서' };
SPEC.stabilize = { parents: ['fx'], attrs: { strength: num }, doc: '흔들림 보정(vidstab 2패스)' };
SPEC.chromakey = { parents: ['fx'], attrs: { color: str, similarity: num, blend: num, bg: { type: 'path' } }, doc: '크로마키' };
SPEC.output = { parents: ['cut'], attrs: { file: { type: 'path', required: true }, preset: { type: 'enum', values: PRESET_NAMES }, reframe: { type: 'enum', values: ['center', 'face', 'blur-bg', 'fit'] }, range: str, id: { type: 'id' }, codec: { type: 'enum', values: ['h264', 'h265', 'av1', 'vp9', 'vp8', 'prores', 'dnxhd', 'ffv1', 'gif', 'webp', 'png-seq', 'mp3', 'wav', 'flac', 'opus'] }, crf: { type: 'number' }, bitrate: str, quality: { type: 'number' }, profile: str }, doc: '출력. codec=h264|h265|av1|vp9|vp8|prores|dnxhd|ffv1|gif|webp|png-seq|mp3|wav|flac|opus, crf/bitrate/quality(0~100) 로 품질 지정. range="say:문장" 또는 "1:00-1:30"' };
SPEC.note = { parents: ['cut', 'timeline'], attrs: { id: { type: 'id' }, at: time, by: str, status: { type: 'enum', values: ['open', 'done'] } }, text: true, doc: '구간 메모(AI에게 전달)' };

const TAGS = Object.keys(SPEC);

function structure(src) {
  const root = P.parse(src);
  const cut = P.elements(root).find(e => e.name === 'cut');
  return { root, cut };
}

/**
 * 문법 검증. 반환: { errors:[{message,line,hint,code,severity}], warnings:[...] }
 * mediaProbe 가 있으면 시간 범위도 검사한다.
 */
function validate(src, opts = {}) {
  const issues = [];
  const add = (severity, message, node, extra = {}) => issues.push({ severity, message, line: node && node.line, code: extra.code || 'SCHEMA', hint: extra.hint, ...extra });
  let root, cut;
  try { ({ root, cut } = structure(src)); } catch (e) {
    if (e instanceof CutError) return { errors: [{ severity: 'error', message: e.message, line: e.line, code: e.code, hint: e.hint }], warnings: [] };
    throw e;
  }
  if (!cut) return { errors: [{ severity: 'error', message: '루트 태그 <cut> 이 없습니다.', code: 'NO_ROOT', hint: '<cut title="…" size="1920x1080" fps="30"> … </cut>' }], warnings: [] };

  const fpsAttr = P.attr(cut, 'fps');
  const fps = fpsAttr ? Number(fpsAttr) : 30;
  if (fpsAttr && !(fps > 0 && fps <= 240)) add('error', `fps 값이 올바르지 않습니다: "${fpsAttr}"`, cut);
  const size = P.attr(cut, 'size');
  if (size && !/^\d{2,5}x\d{2,5}$/.test(size)) add('error', `size 는 "1920x1080" 형식이어야 합니다: "${size}"`, cut);

  const mediaIds = new Map();
  const ids = new Set();
  P.walk(cut, n => {
    const spec = SPEC[n.name];
    if (!spec) {
      const dm = didYouMean(n.name, TAGS);
      add('error', `알 수 없는 태그 <${n.name}>${dm.length ? ` — 혹시 <${dm.join('> / <')}> ?` : ''}`, n, { code: 'UNKNOWN_TAG' });
      return;
    }
    const parent = n.parent.type === 'root' ? '#root' : n.parent.name;
    if (!spec.parents.includes(parent)) add('error', `<${n.name}> 는 <${parent}> 안에 둘 수 없습니다. 허용 위치: ${spec.parents.filter(Boolean).map(x => `<${x}>`).join(', ')}`, n, { code: 'BAD_PARENT' });
    for (const a of n.attrs) {
      const as = spec.attrs[a.name];
      if (as === undefined && !(a.name in spec.attrs)) {
        const dm = didYouMean(a.name, Object.keys(spec.attrs));
        add('error', `<${n.name}> 에 알 수 없는 속성 "${a.name}"${dm.length ? ` — 혹시 "${dm.join('" / "')}" ?` : ''}`, n, { code: 'UNKNOWN_ATTR' });
        continue;
      }
      checkValue(n, a, as || {});
    }
    for (const [k, def] of Object.entries(spec.attrs)) {
      if (def && def.required && !n.attrs.some(a => a.name === k)) add('error', `<${n.name}> 에 필수 속성 "${k}" 가 없습니다.`, n, { code: 'MISSING_ATTR' });
    }
    if (n.name === 'media') {
      const id = P.attr(n, 'id');
      if (id) { if (mediaIds.has(id)) add('error', `media id "${id}" 가 중복되었습니다.`, n); mediaIds.set(id, n); }
    }
    if (n.name === 'track') {
      const id = P.attr(n, 'id');
      if (id) { if (ids.has('track:' + id)) add('error', `track id "${id}" 가 중복되었습니다.`, n); ids.add('track:' + id); }
    }
    if (['clip', 'note', 'output'].includes(n.name)) {
      const id = P.attr(n, 'id');
      if (id) { if (ids.has(n.name + ':' + id)) add('error', `${n.name} id "${id}" 가 중복되었습니다.`, n); ids.add(n.name + ':' + id); }
    }
    if (!spec.text && n.children.some(c => c.type === 'text' && c.value.trim())) add('warning', `<${n.name}> 안에 쓸모없는 글자가 있습니다.`, n);
  });

  function checkValue(n, a, def) {
    const v = a.value;
    if (def.type === 'time') {
      try { T.parseSeconds(v, fps); } catch (e) { add('error', `<${n.name} ${a.name}="${v}"> ${e.message}`, n, { code: 'TIME_FORMAT', hint: e.hint }); }
    } else if (def.type === 'number') {
      if (!Number.isFinite(Number(v)) || v === '') add('error', `<${n.name} ${a.name}="${v}"> 숫자가 아닙니다.`, n, { code: 'NUMBER' });
    } else if (def.type === 'enum') {
      if (!def.values.includes(v)) {
        const dm = didYouMean(v, def.values);
        add('error', `<${n.name} ${a.name}="${v}"> 허용 값: ${def.values.join(' | ')}${dm.length ? ` (혹시 "${dm[0]}"?)` : ''}`, n, { code: 'ENUM' });
      }
    } else if (def.type === 'path') {
      if (path.isAbsolute(v) || /^[a-zA-Z]:[\\/]/.test(v) || v.startsWith('\\\\') || v.split(/[\\/]/).includes('..') || v.includes('\0'))
        add('error', `<${n.name} ${a.name}="${v}"> 경로는 작업폴더 안의 상대 경로여야 합니다 (절대경로·.. 금지).`, n, { code: 'PATH_ESCAPE' });
    }
  }

  // 참조 검사
  P.walk(cut, n => {
    if (['clip', 'audio', 'sfx'].includes(n.name)) {
      const s = P.attr(n, 'src');
      if (s && n.name === 'clip' && !mediaIds.has(s)) {
        const dm = didYouMean(s, [...mediaIds.keys()]);
        add('error', `<clip src="${s}"> 에 해당하는 <media id="${s}"> 가 없습니다${dm.length ? ` — 혹시 "${dm[0]}"?` : ''}.`, n, { code: 'MEDIA_REF' });
      }
      if (s && n.name !== 'clip' && !mediaIds.has(s) && !/[\\/.]/.test(s)) add('error', `<${n.name} src="${s}"> 에 해당하는 <media> 가 없고 파일 경로도 아닙니다.`, n, { code: 'MEDIA_REF' });
    }
    if (n.name === 'analyze' || n.name === 'captions') {
      const m = P.attr(n, n.name === 'analyze' ? 'media' : 'from');
      if (m && !mediaIds.has(m)) add('error', `<${n.name}> 가 가리키는 media "${m}" 가 없습니다.`, n, { code: 'MEDIA_REF' });
    }
    if (n.name === 'clip') {
      const a = P.attr(n, 'in') ?? P.attr(n, 'from'), b = P.attr(n, 'out') ?? P.attr(n, 'to');
      if (a !== undefined && b !== undefined) {
        try { if (T.parseSeconds(b, fps) <= T.parseSeconds(a, fps)) add('error', `<clip> 의 끝(${b})이 시작(${a})보다 같거나 앞입니다.`, n, { code: 'RANGE_ORDER' }); } catch (_) { /* 위에서 보고됨 */ }
      }
      if (P.attr(n, 'speed') !== undefined && !(Number(P.attr(n, 'speed')) > 0)) add('error', '<clip speed> 는 0보다 커야 합니다.', n, { code: 'SPEED' });
      const hasSel = ['in', 'from', 'say'].some(k => P.attr(n, k) !== undefined);
      if (!hasSel && n.parent.name === 'track' && P.attr(n.parent, 'type') !== 'audio') { /* 전체 사용: 허용 */ }
    }
    if (n.name === 'track') {
      const type = P.attr(n, 'type');
      for (const c of P.elements(n)) {
        if (type === 'video' && ['title', 'scene', 'watermark', 'audio', 'sfx', 'chart', 'slides', 'card', 'progress-bar'].includes(c.name)) add('error', `video 트랙에는 <${c.name}> 를 둘 수 없습니다. overlay/audio 트랙을 쓰세요.`, c, { code: 'TRACK_KIND' });
        if (type === 'audio' && ['clip', 'title', 'scene', 'watermark', 'transition', 'gap'].includes(c.name)) add('error', `audio 트랙에는 <${c.name}> 를 둘 수 없습니다.`, c, { code: 'TRACK_KIND' });
        if (type === 'overlay' && ['audio', 'sfx', 'transition', 'gap'].includes(c.name)) add('error', `overlay 트랙에는 <${c.name}> 를 둘 수 없습니다.`, c, { code: 'TRACK_KIND' });
      }
    }
    if (n.name === 'captions' && P.attr(n, 'from') === undefined && P.attr(n, 'srt') === undefined) add('error', '<captions> 에는 from="미디어id"(받아쓰기) 또는 srt="파일.srt" 중 하나가 필요합니다.', n, { code: 'MISSING_ATTR' });
    if (n.name === 'chart' && P.attr(n, 'data') === undefined && P.attr(n, 'src') === undefined) add('error', '<chart> 에는 data="CSV/JSON" 또는 src="파일" 중 하나가 필요합니다.', n, { code: 'MISSING_ATTR' });
    if (n.name === 'slides' && P.attr(n, 'data') === undefined && P.attr(n, 'src') === undefined) add('error', '<slides> 에는 data="JSON" 또는 src="slides.json" 중 하나가 필요합니다.', n, { code: 'MISSING_ATTR' });
    if (n.name === 'transition') {
      const sibs = P.elements(n.parent); const i = sibs.indexOf(n);
      const isMedia = x => x && (x.name === 'clip' || x.name === 'gap');
      if (!isMedia(sibs[i - 1]) || !isMedia(sibs[i + 1])) add('error', '<transition> 은 앞뒤 모두 <clip> 이어야 합니다.', n, { code: 'TRANSITION_POS' });
    }
  });

  const tl = P.find(cut, 'timeline');
  if (!tl.length) add('error', '<timeline> 이 없습니다.', cut, { code: 'NO_TIMELINE' });
  else if (!P.find(cut, 'track').some(t => P.attr(t, 'type') === 'video' && P.find(t, 'clip').length)) add('warning', 'video 트랙에 <clip> 이 하나도 없습니다.', cut, { code: 'EMPTY_VIDEO' });

  // 미디어 파일 존재/범위 (선택)
  if (opts.fileCheck || opts.fileExists) {
    const chk = opts.fileCheck || (p => (opts.fileExists(p) ? 'ok' : 'missing'));
    for (const [id, n] of mediaIds) {
      const s = P.attr(n, 'src'); if (!s) continue;
      const st = chk(s);
      if (st === 'outside') add('error', `<media id="${id}" src="${s}"> 작업폴더 밖을 가리킵니다(심볼릭 링크 포함). 작업폴더 안으로 옮겨 주세요.`, n, { code: 'PATH_ESCAPE' });
      else if (st !== 'ok') add('error', `<media id="${id}" src="${s}"> 파일을 찾을 수 없습니다.`, n, { code: 'MEDIA_MISSING' });
    }
  }
  if (opts.probes) {
    P.walk(cut, n => {
      if (n.name !== 'clip') return;
      const p = opts.probes[P.attr(n, 'src')];
      const b = P.attr(n, 'out') ?? P.attr(n, 'to');
      const a = P.attr(n, 'in') ?? P.attr(n, 'from');
      if (!p || !p.duration) return;
      try {
        if (b !== undefined && T.parseSeconds(b, fps) > p.duration + 0.5 / fps) add('error', `<clip> 끝 ${b} 가 원본 길이(${T.fmtSec(p.duration)})를 넘습니다.`, n, { code: 'OUT_OF_RANGE' });
        if (a !== undefined && T.parseSeconds(a, fps) >= p.duration) add('error', `<clip> 시작 ${a} 가 원본 길이(${T.fmtSec(p.duration)}) 밖입니다.`, n, { code: 'OUT_OF_RANGE' });
      } catch (_) { /* */ }
    });
  }

  return { errors: issues.filter(i => i.severity === 'error'), warnings: issues.filter(i => i.severity === 'warning') };
}

/** `cut schema` 출력용 JSON */
function describe(topic) {
  const conv = (name) => ({ tag: name, doc: SPEC[name].doc, parents: SPEC[name].parents.filter(Boolean), text: !!SPEC[name].text,
    attrs: Object.fromEntries(Object.entries(SPEC[name].attrs).map(([k, d]) => [k, { type: (d && d.type) || 'string', required: !!(d && d.required), values: d && d.values }])) });
  if (!topic) return { tags: TAGS.map(conv), presets: PRESET_NAMES, time: '12.5 | 01:12.5 | 1:02:03.250 | f120', clipFx: CLIP_FX_DOC };
  if (SPEC[topic]) return conv(topic);
  if (topic === 'presets') return presets;
  if (topic === 'fx') return CLIP_FX_DOC;
  const dm = didYouMean(topic, [...TAGS, 'presets', 'fx']);
  throw new CutError(`알 수 없는 항목 "${topic}"${dm.length ? ` — 혹시 "${dm[0]}"?` : ''}`, { code: 'SCHEMA_TOPIC' });
}
const CLIP_FX_DOC = {
  syntax: '공백으로 구분한 토큰. 예: fx="zoom:1.0>1.15 blur-bg"',
  tokens: {
    'zoom:A>B': '클립 길이 동안 A배→B배 확대(펀치인). 예: zoom:1.0>1.15',
    'blur-bg': '출력 비율이 다를 때 배경을 블러로 채움(세로 변환)',
    'crop:W:H:X:Y': '원본 픽셀 기준 크롭',
    'rotate:DEG': '회전(도)',
    'shake:N': '흔들림(픽셀)',
    'hflip / vflip': '좌우/상하 반전',
    'bw': '흑백'
  }
};

module.exports = { SPEC, TAGS, PRESET_NAMES, presets, validate, describe, structure };
