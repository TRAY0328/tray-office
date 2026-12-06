'use strict';
// 통합음량(LUFS)과 sidechaincompress 검출 레벨의 보정값(dB). 사인파 픽스처를 누설 없는 3중 밴드패스로 측정해 0 으로 확인(실제 음성은 ±수 dB 차이 가능)
const DUCK_CAL_DB = () => Number(process.env.TRAY_CUT_DUCK_CAL_DB || 2.4);
const { CutError, didYouMean } = require('./errors');
const T = require('./time');
const { presets } = require('./schema');
const { buildCues, buildAss, parseSrt } = require('./captions');
const { parseFxTokens } = require('./model');
const { codecOf, codecForExt, resolveQuality, codecAvailable, buildArgs } = require('./codecs');

const XFADE = ['fade', 'dissolve', 'fadeblack', 'fadewhite', 'distance', 'wipeleft', 'wiperight', 'wipeup', 'wipedown', 'slideleft', 'slideright', 'slideup', 'slidedown', 'circlecrop', 'rectcrop', 'circleopen', 'circleclose', 'radial', 'smoothleft', 'smoothright', 'pixelize', 'hlslice', 'vlslice', 'zoomin'];
const AR = 48000;
const nf = x => { const v = Number(x); if (!Number.isFinite(v)) throw new CutError(`숫자가 필요한 곳에 "${x}" 가 있습니다.`, { code: 'NUMBER' }); return String(Number(v.toFixed(6))); };
const fsec = (fr, fps) => nf(fr / fps);

class Graph {
  constructor() { this.parts = []; this.n = 0; }
  label(prefix = 'l') { return `${prefix}${this.n++}`; }
  add(inputs, filter, outs) {
    const i = inputs.map(x => `[${x}]`).join(''), o = outs.map(x => `[${x}]`).join('');
    this.parts.push(`${i}${filter}${o}`);
  }
  /** 입력 없이 소스 필터 */
  src(filter, out) { this.parts.push(`${filter}[${out}]`); }
  toString() { return this.parts.join(';\n'); }
}

function atempoChain(speed) {
  const out = []; let s = speed;
  while (s > 2.0 + 1e-9) { out.push('atempo=2'); s /= 2; }
  while (s < 0.5 - 1e-9) { out.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-9) out.push(`atempo=${nf(s)}`);
  return out;
}

const HW_ENCODERS = ['h264_nvenc', 'h264_qsv', 'h264_videotoolbox', 'h264_vaapi'];
/** opts.encoder/ opts.encoders(감지 결과)로 실제 인코더를 고른다. 감지가 없으면 libx264. */
function pickEncoderName(opts = {}) {
  const have = opts.encoders || {};
  const want = opts.encoder || 'auto';
  if (want !== 'auto') {
    if (want === 'libx264' || have[want]) return { name: want };
    return { name: 'libx264', reason: `${want} 인코더가 감지되지 않아 libx264 로 대체했습니다.` };
  }
  if (process.env.TRAY_CUT_ENCODER && (process.env.TRAY_CUT_ENCODER === 'libx264' || have[process.env.TRAY_CUT_ENCODER])) return { name: process.env.TRAY_CUT_ENCODER };
  for (const n of HW_ENCODERS) if (have[n]) return { name: n };
  return { name: 'libx264' };
}
/** libx264 가 아니면 하드웨어 인코더 인자, libx264 면 null(기존 비트레이트/CRF 경로) */
function encoderArgsFor(name, spec = {}) {
  switch (name) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', spec.nvencPreset || 'p5', '-rc', 'vbr', '-cq', String(spec.cq ?? 21), '-b:v', spec.videoBitrate || '10M', '-maxrate', spec.maxrate || '12M', '-bufsize', spec.bufsize || '20M', '-pix_fmt', 'yuv420p'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', spec.qsvPreset || 'medium', '-global_quality', String(spec.cq ?? 21), '-pix_fmt', 'nv12'];
    case 'h264_videotoolbox': return ['-c:v', 'h264_videotoolbox', '-q:v', String(spec.cq ?? 55), '-pix_fmt', 'yuv420p'];
    case 'h264_vaapi': return ['-c:v', 'h264_vaapi', '-qp', String(spec.cq ?? 22), '-pix_fmt', 'vaapi'];
    default: return null;
  }
}

function resolveOutputSpec(model, output, opts) {
  const base = presets[output.preset];
  if (!base) throw new CutError(`알 수 없는 프리셋 "${output.preset}". 사용 가능: ${Object.keys(presets).filter(k => !k.startsWith('_')).join(', ')}`, { code: 'PRESET' });
  let { width: W, height: H, fps } = base;
  const draft = opts.mode === 'proxy' || opts.mode === 'frame-proxy' ? presets.draft : null;
  if (!W) { W = model.width; H = model.height; }
  if (!fps) fps = model.fps;
  // 프로젝트 fps 와 출력 fps 가 다르면 프로젝트 편집 fps 로 만든 뒤 출력에서 fps 변환
  return { W, H, fps, base, draft };
}

/**
 * 순수 함수: 모델 + 해석된 타임라인 + 컨텍스트 → ffmpeg 인자.
 * ctx: {mediaInfo:{id:{path,duration,hasAudio,hasVideo,width,height}}, transcripts, resolvePath(rel)->abs,
 *       assets:{ 'scene:<track>:<idx>': abs png }, loudMeasure?:{input_i,input_tp,input_lra,input_thresh,target_offset}}
 * opts: {outputIndex, mode:'final'|'proxy'|'frame', range:[a,b](frames), outFile, audio:true, frame:{atSec,count,stepSec}, measureLoud:boolean}
 */
function compile(model, resolved, ctx, opts = {}) {
  const mode = opts.mode || 'final';
  const output = model.outputs[opts.outputIndex || 0];
  if (!output) throw new CutError('출력(<output>) 이 없습니다.', { code: 'NO_OUTPUT' });
  const fps = model.fps;               // 편집 fps (타임라인 프레임 단위)
  const CW = model.width, CH = model.height;       // 캔버스
  const proxyMode = mode === 'proxy' || mode === 'frame-proxy';
  const base = presets[output.preset] || presets['youtube-1080p'];
  const codecDef = proxyMode ? codecOf('h264') : codecOf(output.codec || base.codec || codecForExt(output.file));
  if (!codecDef) throw new CutError(`알 수 없는 codec "${output.codec}". 사용 가능: ${require('./codecs').codecNames().join(', ')}`, { code: 'CODEC' });
  const quality = resolveQuality(codecDef, output, base);
  const audioOnly = codecDef.kind === 'audio';
  const spec = resolveOutputSpec(model, output, opts);
  const OW = spec.W, OH = spec.H, OFPS = codecDef.quality.mode === 'fps' ? (Number(quality.value) || spec.fps) : spec.fps;
  const isFrame = mode === 'frame' || mode === 'frame-proxy';
  const wantAudio = opts.audio !== false && !isFrame && !!codecDef.acodec;
  const wantVideo = !opts.measureLoud && !audioOnly;
  const g = new Graph();
  const inputs = []; const notes = []; const sidecars = [];
  const addInput = (pre, path) => { inputs.push({ pre, path }); return inputs.length - 1; };
  if (codecDef.note) notes.push(`codec ${codecDef.key}: ${codecDef.note}`);

  const segs = resolved.segments;
  if (!segs.length) throw new CutError('편집할 클립이 없습니다. video 트랙에 <clip> 을 추가하세요.', { code: 'NO_CLIPS' });
  const durF = resolved.durationF;
  const totalSec = durF / fps;

  /* ---- 1. 세그먼트별 체인 ---- */
  const V = [], A = [];
  segs.forEach((s, i) => {
    const D = nf(s.durF / fps);
    const vl = `v${i}`, al = `a${i}`;
    if (s.kind === 'gap') {
      if (wantVideo) g.src(`color=c=black:s=${CW}x${CH}:r=${nf(fps)}:d=${D},format=yuv420p,setsar=1`, vl);
      if (wantAudio) g.src(`anullsrc=r=${AR}:cl=stereo,atrim=end=${D},asetpts=PTS-STARTPTS`, al);
      V.push(vl); A.push(al); return;
    }
    const mi = ctx.mediaInfo[s.src];
    const S = s.inF / fps, E = s.outF / fps;
    const seek = Math.max(0, S - 1);
    const idx = addInput(['-ss', nf(seek), '-t', nf(E - seek + 0.5)], mi.path);
    const rel = (S - seek);
    if (wantVideo) {
      if (!mi.hasVideo) throw new CutError(`줄 ${s.line}: media "${s.src}" 에 영상 스트림이 없습니다.`, { code: 'NO_VIDEO', line: s.line });
      const f = [`trim=start=${nf(rel)}:end=${nf(rel + (E - S))}`, 'setpts=PTS-STARTPTS'];
      if (s.reverse) f.push('reverse', 'setpts=PTS-STARTPTS');
      if (s.speed !== 1) f.push(`setpts=PTS/${nf(s.speed)}`);
      f.push(`fps=${nf(fps)}`);
      if (s.stabTrf) {
        const nm = `stab-${i}.trf`;
        sidecars.push({ name: nm, copyFrom: s.stabTrf });
        f.push(`vidstabtransform=input=${nm}:smoothing=${nf(s.stabSmoothing ?? 15)}:optzoom=1:interpol=bicubic`);
        f.push(`scale=${CW}:${CH}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${CW}:${CH}:(ow-iw)/2:(oh-ih)/2:color=black`);
        notes.push(`줄 ${s.line}: stabilize 를 vidstab 2패스로 적용했습니다(${nm}).`);
      }
      const fxs = s.fx || [];
      for (const fx of fxs) {
        switch (fx.name) {
          case 'crop': { const a = fx.args.map(Number); if (a.length < 2 || a.some(x => !Number.isFinite(x))) throw new CutError(`줄 ${s.line}: crop:W:H[:X:Y] 형식`, { code: 'FX_ARGS', line: s.line }); f.push(`crop=${a.slice(0, 4).map(nf).join(':')}`); break; }
          case 'rotate': f.push(`rotate=${nf(Number(fx.args[0]) * Math.PI / 180)}:ow=rotw(iw):oh=roth(ih):c=black`); break;
          case 'hflip': f.push('hflip'); break;
          case 'vflip': f.push('vflip'); break;
          case 'bw': f.push('hue=s=0'); break;
          case 'shake': { const a = nf(fx.args[0] ?? 6); f.push(`crop=iw-2*${a}:ih-2*${a}:x='${a}+${a}*sin(t*23)':y='${a}+${a}*cos(t*31)'`); break; }
          case 'zoom': case 'blur-bg': break; // 아래에서 처리
          default: { const dm = didYouMean(fx.name, ['zoom', 'blur-bg', 'crop', 'rotate', 'shake', 'hflip', 'vflip', 'bw']); throw new CutError(`줄 ${s.line}: 알 수 없는 효과 "${fx.name}"${dm.length ? ` — 혹시 "${dm[0]}"?` : ''}`, { code: 'FX_UNKNOWN', line: s.line }); }
        }
      }
      const blurBg = fxs.some(x => x.name === 'blur-bg');
      const pre = `${vl}p`;
      g.add([`${idx}:v`], f.join(','), [pre]);
      let cur = pre;
      if (blurBg) {
        const a1 = g.label('bga'), a2 = g.label('bgb'), bg = g.label('bgc'), fg = g.label('bgd');
        g.add([cur], 'split', [a1, a2]);
        g.add([a1], `scale=${CW}:${CH}:force_original_aspect_ratio=increase,crop=${CW}:${CH},boxblur=20:5`, [bg]);
        g.add([a2], `scale=${CW}:${CH}:force_original_aspect_ratio=decrease`, [fg]);
        const o = g.label('bge'); g.add([bg, fg], 'overlay=(W-w)/2:(H-h)/2:shortest=1', [o]); cur = o;
      } else {
        const o = g.label('fit');
        g.add([cur], `scale=${CW}:${CH}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${CW}:${CH}:(ow-iw)/2:(oh-ih)/2:color=black`, [o]); cur = o;
      }
      const z = fxs.find(x => x.name === 'zoom');
      const tail = [];
      if (z) {
        const m = /^(-?[\d.]+)>(-?[\d.]+)$/.exec(z.args.join(':'));
        if (!m) throw new CutError(`줄 ${s.line}: zoom 형식은 zoom:1.0>1.15 입니다.`, { code: 'FX_ARGS', line: s.line });
        const a = Number(m[1]), b = Number(m[2]); const N = Math.max(1, s.durF - 1);
        const prog = z.ease ? `(1-cos(PI*on/${N}))/2` : `on/${N}`;
        tail.push(`zoompan=z='${nf(a)}+(${nf(b)}-${nf(a)})*${prog}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${CW}x${CH}:fps=${nf(fps)}`);
      }
      tail.push(`setsar=1`, `format=yuv420p`, `tpad=stop_mode=clone:stop=2`, `trim=end_frame=${s.durF}`, 'setpts=PTS-STARTPTS');
      // ffmpeg 7+/9: trim 뒤 frame_rate 가 1/0 이 되어 xfade 가 거부한다 → CFR 을 다시 못박는다
      tail.push(`fps=${nf(fps)}`);
      g.add([cur], tail.join(','), [vl]);
    }
    if (wantAudio) {
      if (mi.hasAudio && !s.mute) {
        const f = [`atrim=start=${nf(rel)}:end=${nf(rel + (E - S))}`, 'asetpts=PTS-STARTPTS'];
        if (s.reverse) f.push('areverse');
        f.push(...atempoChain(s.speed));
        if (s.volume !== 1) f.push(`volume=${nf(s.volume)}`);
        f.push(`aresample=${AR}`, 'aformat=sample_fmts=fltp:channel_layouts=stereo');
        if (s.autoCut) f.push('afade=t=in:d=0.006', `afade=t=out:st=${nf(Math.max(0, s.durF / fps - 0.006))}:d=0.006`);
        if (s.fadeIn) f.push(`afade=t=in:d=${nf(s.fadeIn)}`);
        if (s.fadeOut) f.push(`afade=t=out:st=${nf(Math.max(0, s.durF / fps - s.fadeOut))}:d=${nf(s.fadeOut)}`);
        f.push(`apad=whole_dur=${D}`, `atrim=end=${D}`, 'asetpts=PTS-STARTPTS');
        g.add([`${idx}:a`], f.join(','), [al]);
      } else g.src(`anullsrc=r=${AR}:cl=stereo,atrim=end=${D},asetpts=PTS-STARTPTS`, al);
    }
    V.push(vl); A.push(al);
  });

  /* ---- 2. 이어붙이기 ---- */
  const anyTrans = resolved.transitions.some(Boolean);
  let vm = 'vm', am = 'am';
  if (!anyTrans) {
    const ins = []; segs.forEach((_, i) => { if (wantVideo) ins.push(V[i]); if (wantAudio) ins.push(A[i]); });
    if (segs.length === 1) {
      if (wantVideo) g.add([V[0]], 'null', [vm]);
      if (wantAudio) g.add([A[0]], 'anull', [am]);
    } else g.add(ins, `concat=n=${segs.length}:v=${wantVideo ? 1 : 0}:a=${wantAudio ? 1 : 0}`, [wantVideo ? vm : null, wantAudio ? am : null].filter(Boolean));
  } else {
    let cv = V[0], ca = A[0], curDur = segs[0].durF / fps;
    for (let i = 1; i < segs.length; i++) {
      const t = resolved.transitions[i - 1];
      const nv = i === segs.length - 1 ? vm : `xv${i}`, na = i === segs.length - 1 ? am : `xa${i}`;
      const di = segs[i].durF / fps;
      if (t) {
        const td = t.durF / fps;
        const type = t.type === 'dissolve' ? 'dissolve' : t.type;
        if (!XFADE.includes(type)) { const dm = didYouMean(type, XFADE); throw new CutError(`줄 ${t.line}: 알 수 없는 전환 "${type}"${dm.length ? ` — 혹시 "${dm[0]}"?` : ''}. 사용 가능: ${XFADE.join(', ')}`, { code: 'TRANSITION_TYPE', line: t.line }); }
        if (wantVideo) {
          // 앞 구간이 concat(전환 없는 이어붙이기)을 거쳤으면 timebase 가 1/1000000 이라
          // 클립(1/fps)과 맞지 않아 xfade 가 거부한다 → 양쪽을 같은 timebase 로 맞춘 뒤 전환한다.
          // (분할 직후처럼 클립이 늘어나면 concat 이 생기므로 실제로 자주 걸린다)
          const xa = g.label('xt'), xb = g.label('xt');
          g.add([cv], `fps=${nf(fps)},settb=AVTB`, [xa]);
          g.add([V[i]], `fps=${nf(fps)},settb=AVTB`, [xb]);
          g.add([xa, xb], `xfade=transition=${type}:duration=${nf(td)}:offset=${nf(curDur - td)}`, [nv]);
        }
        if (wantAudio) g.add([ca, A[i]], `acrossfade=d=${nf(td)}:c1=tri:c2=tri`, [na]);
        curDur += di - td;
      } else {
        const ins = []; if (wantVideo) ins.push(cv); if (wantAudio) ins.push(ca); if (wantVideo) ins.push(V[i]); if (wantAudio) ins.push(A[i]);
        // concat 입력 순서: 세그먼트별 (v,a) 쌍
        const ordered = []; if (wantVideo) ordered.push(cv); if (wantAudio) ordered.push(ca); if (wantVideo) ordered.push(V[i]); if (wantAudio) ordered.push(A[i]);
        g.add(ordered, `concat=n=2:v=${wantVideo ? 1 : 0}:a=${wantAudio ? 1 : 0}`, [wantVideo ? nv : null, wantAudio ? na : null].filter(Boolean));
        curDur += di;
      }
      cv = nv; ca = na;
    }
  }

  /* ---- 3. 본편 효과 ---- */
  let vcur = vm, acur = am;
  const fx = model.fx || {};
  if (wantVideo) {
    const vf = [];
    if (fx.denoise && ['light', 'strong'].includes(fx.denoise.video)) vf.push(fx.denoise.video === 'light' ? 'hqdn3d=1.5:1.5:4:4' : 'hqdn3d=4:3:6:4.5');
    if (fx.stabilize && !segs.some(x => x.stabTrf)) { const st = Math.min(1, Math.max(0, Number(fx.stabilize.strength ?? 0.5))); const r = 16 * Math.max(1, Math.min(4, Math.round(1 + 3 * st))); vf.push(`deshake=rx=${r}:ry=${r}`); notes.push(ctx.stabFallbackReason || 'stabilize 는 vidstab 2패스를 준비하지 못해 1패스 deshake 로 처리했습니다(품질 한계).'); } // deshake 의 rx/ry 는 16 의 배수
    if (fx.color) {
      const c = fx.color; const eq = [];
      if (c.brightness !== undefined) eq.push(`brightness=${nf(c.brightness)}`);
      if (c.contrast !== undefined) eq.push(`contrast=${nf(c.contrast)}`);
      if (c.saturation !== undefined) eq.push(`saturation=${nf(c.saturation)}`);
      if (c.gamma !== undefined) eq.push(`gamma=${nf(c.gamma)}`);
      if (eq.length) vf.push(`eq=${eq.join(':')}`);
      if (c.temperature !== undefined) vf.push(`colortemperature=temperature=${nf(c.temperature)}`);
      if (c.lut) { const nm = 'lut0.cube'; sidecars.push({ name: nm, copyFrom: ctx.resolvePath(c.lut) }); vf.push(`lut3d=file=${nm}`); }
    }
    if (vf.length) { const o = g.label('fx'); g.add([vcur], vf.join(','), [o]); vcur = o; }
    if (fx.chromakey && fx.chromakey.bg) {
      const bi = addInput(['-loop', '1', '-framerate', nf(fps), '-t', nf(totalSec)], ctx.resolvePath(fx.chromakey.bg));
      const col = /^#?[0-9a-fA-F]{6}$/.test(fx.chromakey.color || '') ? '0x' + fx.chromakey.color.replace('#', '') : '0x00ff00';
      const k = g.label('ck'), b = g.label('ckb'), o = g.label('cko');
      g.add([vcur], `chromakey=${col}:${nf(fx.chromakey.similarity ?? 0.12)}:${nf(fx.chromakey.blend ?? 0.1)}`, [k]);
      g.add([`${bi}:v`], `scale=${CW}:${CH}:force_original_aspect_ratio=increase,crop=${CW}:${CH},setsar=1,format=yuv420p`, [b]);
      g.add([b, k], 'overlay=shortest=1', [o]); vcur = o;
    }
  }
  if (wantAudio) {
    const af = [];
    if (fx.denoise && (fx.denoise.audio === 'true' || fx.denoise.audio === true || fx.denoise.audio === '')) af.push('afftdn=nf=-25');
    if (fx.eq) {
      const e = fx.eq;
      if (e.highpass !== undefined) af.push(`highpass=f=${nf(e.highpass)}`);
      if (e.lowpass !== undefined) af.push(`lowpass=f=${nf(e.lowpass)}`);
      if (e.bass !== undefined) af.push(`bass=g=${nf(e.bass)}`);
      if (e.treble !== undefined) af.push(`treble=g=${nf(e.treble)}`);
    }
    if (fx.compress) {
      const c = fx.compress; const thr = String(c.threshold ?? '-18dB').replace(/[^0-9.\-dB]/g, '');
      af.push(`acompressor=threshold=${/dB$/.test(thr) ? thr : thr + 'dB'}:ratio=${nf(c.ratio ?? 3)}:attack=${nf(c.attack ?? 20)}:release=${nf(c.release ?? 250)}`);
    }
    if (af.length) { const o = g.label('afx'); g.add([acur], af.join(','), [o]); acur = o; }
  }

  /* ---- 4. 출력 캔버스로 리프레임 ---- */
  if (wantVideo) {
    let mode_ = output.reframe;
    const sameAspect = Math.abs(CW / CH - OW / OH) < 0.01;
    if (!mode_) mode_ = sameAspect ? 'fit' : 'blur-bg';
    if (mode_ === 'face') { notes.push('reframe="face" 는 얼굴 추적이 구현되지 않아 center 로 처리했습니다.'); mode_ = 'center'; }
    if (CW === OW && CH === OH) { /* 그대로 */ } else if (mode_ === 'center') {
      const o = g.label('rf'); g.add([vcur], `scale=${OW}:${OH}:force_original_aspect_ratio=increase:flags=bicubic,crop=${OW}:${OH}`, [o]); vcur = o;
    } else if (mode_ === 'blur-bg' && !sameAspect) {
      const a1 = g.label('rfa'), a2 = g.label('rfb'), bg = g.label('rfc'), fgl = g.label('rfd'), o = g.label('rfe');
      g.add([vcur], 'split', [a1, a2]);
      g.add([a1], `scale=${OW}:${OH}:force_original_aspect_ratio=increase,crop=${OW}:${OH},boxblur=24:6`, [bg]);
      g.add([a2], `scale=${OW}:${OH}:force_original_aspect_ratio=decrease:flags=bicubic`, [fgl]);
      g.add([bg, fgl], 'overlay=(W-w)/2:(H-h)/2:shortest=1', [o]); vcur = o;
    } else {
      const o = g.label('rf'); g.add([vcur], `scale=${OW}:${OH}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${OW}:${OH}:(ow-iw)/2:(oh-ih)/2:color=black`, [o]); vcur = o;
    }
  }

  /* ---- 5. 오버레이 트랙 (장면·워터마크·B-roll) + 제목/자막(ASS) ---- */
  const titles = [];
  if (wantVideo) {
    for (const tr of model.tracks.filter(t => t.type === 'overlay')) {
      for (const it of tr.items) {
        if (['card', 'progress-bar'].includes(it.kind)) { notes.push(`<${it.kind}> 를 <chart type="…"> 로 바꾸면 그려집니다 (줄 ${it.line}).`); }
        if (it.kind === 'chart' || it.kind === 'card') {
          const key = `${it.kind}:${tr.id}:${it.index}`;
          const img = ctx.assets && ctx.assets[key];
          if (!img) { notes.push(`줄 ${it.line}: <${it.kind}> 이미지가 없어 건너뜁니다(렌더/미리보기 단계에서는 차트 PNG 를 만들어 씁니다).`); continue; }
          const at = (it.atF ?? 0) / fps, end = it.durF ? Math.min(durF, (it.atF ?? 0) + it.durF) / fps : totalSec;
          const ii = addInput(['-loop', '1', '-framerate', nf(fps), '-t', nf(end - at + 0.1)], img);
          const l1 = g.label('ch'), o = g.label('cho');
          g.add([`${ii}:v`], `scale=${OW}:${OH}:force_original_aspect_ratio=decrease,pad=${OW}:${OH}:(ow-iw)/2:(oh-ih)/2:color=black,format=yuva420p,setpts=PTS-STARTPTS+${nf(at)}/TB`, [l1]);
          g.add([vcur, l1], `overlay=0:0:eof_action=pass:enable='between(t,${nf(at)},${nf(end)})'`, [o]);
          vcur = o;
        } else if (it.kind === 'slides') {
          const key = `slides:${tr.id}:${it.index}`;
          const list = ctx.slides && ctx.slides[key];
          if (!list || !list.length) throw new CutError(`줄 ${it.line}: <slides> 목록을 준비하지 못했습니다(src 파일을 확인하세요).`, { code: 'NO_ASSET', line: it.line });
          for (const sl of list) {
            const at = sl.at / fps, end = Math.min(durF, (sl.at + sl.dur) / fps);
            if (end <= at) continue;
            const fade = Math.min(0.4, (end - at) / 3);
            const ii = addInput(['-loop', '1', '-framerate', nf(fps), '-t', nf(end - at + 0.1)], sl.png);
            const l1 = g.label('sl'), o = g.label('slo');
            g.add([`${ii}:v`], `scale=${OW}:${OH}:force_original_aspect_ratio=decrease,pad=${OW}:${OH}:(ow-iw)/2:(oh-ih)/2:color=black,format=yuva420p,setpts=PTS-STARTPTS+${nf(at)}/TB,fade=t=in:st=${nf(at)}:d=${nf(fade)}:alpha=1,fade=t=out:st=${nf(Math.max(at, end - fade))}:d=${nf(fade)}:alpha=1`, [l1]);
            g.add([vcur, l1], `overlay=0:0:eof_action=pass:enable='between(t,${nf(at)},${nf(end)})'`, [o]);
            vcur = o;
          }
          notes.push(`줄 ${it.line}: <slides> ${list.length}장을 장면으로 펼쳤습니다.`);
        } else if (it.kind === 'title') {
          if (it.atF >= durF) { notes.push(`제목 "${it.text.slice(0, 12)}" 이(가) 영상 길이 밖(${T.fmtFrames(it.atF, fps)})이라 건너뜁니다.`); continue; }
          titles.push({ start: it.atF / fps, end: Math.min(durF, it.atF + it.durF) / fps, text: it.text, style: it.attrs.style, anim: it.attrs.anim, size: it.attrs.size, color: it.attrs.color, pos: it.attrs.pos });
        } else if (it.kind === 'scene' || it.kind === 'watermark') {
          const key = `${it.kind}:${tr.id}:${it.index}`;
          const img = it.kind === 'scene' ? ctx.assets && ctx.assets[key] : (ctx.mediaInfo && ctx.mediaInfo[it.attrs.src] ? ctx.mediaInfo[it.attrs.src].path : ctx.resolvePath(it.attrs.src));
          if (!img) throw new CutError(`줄 ${it.line}: <${it.kind}> 이미지를 준비하지 못했습니다(렌더 단계에서 생성 필요).`, { code: 'NO_ASSET', line: it.line });
          const at = (it.atF ?? 0) / fps, end = it.durF ? Math.min(durF, (it.atF ?? 0) + it.durF) / fps : totalSec;
          const ii = addInput(['-loop', '1', '-framerate', nf(fps), '-t', nf(end - at + 0.1)], img);
          const l1 = g.label('ov'), o = g.label('ovo');
          if (it.kind === 'scene') {
            g.add([`${ii}:v`], `scale=${OW}:${OH}:force_original_aspect_ratio=decrease,pad=${OW}:${OH}:(ow-iw)/2:(oh-ih)/2:color=black,format=yuva420p,setpts=PTS-STARTPTS+${nf(at)}/TB`, [l1]);
            g.add([vcur, l1], `overlay=0:0:eof_action=pass:enable='between(t,${nf(at)},${nf(end)})'`, [o]);
          } else {
            const op = it.attrs.opacity !== undefined ? Number(it.attrs.opacity) : 0.7, sc = it.attrs.scale ? Number(it.attrs.scale) : 0.15;
            const pos = { 'top-left': '24:24', 'top-right': 'W-w-24:24', 'bottom-left': '24:H-h-24', 'bottom-right': 'W-w-24:H-h-24', center: '(W-w)/2:(H-h)/2' }[it.attrs.pos || 'bottom-right'];
            if (!pos) throw new CutError(`줄 ${it.line}: watermark pos 는 top-left|top-right|bottom-left|bottom-right|center`, { code: 'ENUM', line: it.line });
            g.add([`${ii}:v`], `scale=${nf(OW * sc)}:-2,format=rgba,colorchannelmixer=aa=${nf(op)},setpts=PTS-STARTPTS+${nf(at)}/TB`, [l1]);
            g.add([vcur, l1], `overlay=${pos}:eof_action=pass:enable='between(t,${nf(at)},${nf(end)})'`, [o]);
          }
          vcur = o;
        } else if (it.kind === 'clip') {
          const mi = ctx.mediaInfo[it.src]; if (!mi) throw new CutError(`줄 ${it.line}: media "${it.src}" 정보 없음`, { code: 'NO_MEDIA_INFO' });
          const S = it.inF !== undefined ? it.inF / fps : 0, E = it.outF !== undefined ? it.outF / fps : mi.duration; const at = (it.atF ?? 0) / fps;
          const ii = addInput(['-ss', nf(S), '-t', nf(E - S + 0.1)], mi.path);
          const l1 = g.label('bro'), o = g.label('bror');
          const sp = it.speed;
          const sc = it.scale || 1;
          const w = Math.round(OW * sc / 2) * 2;
          g.add([`${ii}:v`], `setpts=(PTS-STARTPTS)/${nf(sp)},fps=${nf(fps)},scale=${w}:-2,setsar=1,format=yuva420p,setpts=PTS-STARTPTS+${nf(at)}/TB`, [l1]);
          const posMap = { 'top-left': '24:24', 'top-right': 'W-w-24:24', 'bottom-left': '24:H-h-24', 'bottom-right': 'W-w-24:H-h-24', center: '(W-w)/2:(H-h)/2' };
          const pos = posMap[it.pos || 'center'] || posMap.center;
          g.add([vcur, l1], `overlay=${pos}:eof_action=pass:enable='between(t,${nf(at)},${nf(at + (E - S) / sp)})'`, [o]);
          vcur = o;
        }
      }
    }
    // 자막
    let cues = [];
    const capDef = model.captions;
    if (capDef) {
      if (capDef.srt) {
        const p = ctx.resolvePath(capDef.srt);
        const text = ctx.readText ? ctx.readText(p) : null;
        if (text === null) throw new CutError(`captions srt="${capDef.srt}" 파일을 읽을 수 없습니다.`, { code: 'SRT_MISSING' });
        cues = parseSrt(text);
      } else {
        const tr = ctx.transcripts[capDef.from];
        if (!tr) throw new CutError(`captions from="${capDef.from}" 는 받아쓰기가 필요합니다. 먼저 \`cut analyze\` 로 받아쓰기를 만드세요. (자막 없이 렌더하려면 <captions> 를 제거)`, { code: 'NEED_TRANSCRIPT' });
        cues = buildCues(tr, segs, capDef.from, fps, { maxChars: Number(capDef['max-chars'] || 18), maxLines: Number(capDef['max-lines'] || 2) });
      }
    }
    if (cues.length || titles.length) {
      const ass = buildAss({ width: OW, height: OH, cues, titles, captionStyle: capDef && capDef.style, highlight: capDef && capDef.highlight, font: (capDef && capDef.font) || ctx.font, captionSize: capDef && capDef.size });
      sidecars.push({ name: 'subs.ass', content: ass });
      const o = g.label('sub'); g.add([vcur], 'ass=filename=subs.ass', [o]); vcur = o;
      notes.push(`자막 ${cues.length}개, 제목 ${titles.length}개`);
    }
    /* 프록시 축소 */
    if (spec.draft && spec.draft.maxShortSide) {
      const s = spec.draft.maxShortSide;
      const o = g.label('px');
      g.add([vcur], OW >= OH ? `scale=-2:'min(${s},ih)'` : `scale='min(${s},iw)':-2`, [o]); vcur = o;
    }
    // 출력 fps
    const mid = (codecDef.key === 'gif' || codecDef.key === 'webp') ? 'vfmt' : 'vo';
    g.add([vcur], `fps=${nf(OFPS)},format=yuv420p${opts.frame && opts.frame.count > 1 ? `,fps=1/${nf(opts.frame.stepSec || 1)}` : ''}`, [mid]);
    if (codecDef.key === 'gif') {
      const a = g.label('gp'), b = g.label('gp'), pal = g.label('pal');
      g.add([mid], 'split', [a, b]);
      g.add([a], 'palettegen=stats_mode=diff', [pal]);
      g.add([b, pal], 'paletteuse=dither=bayer:bayer_scale=3', ['vo']);
    } else if (codecDef.key === 'webp') {
      g.add([mid], 'format=yuva420p', ['vo']);
    }
    vcur = 'vo';
  }

  /* ---- 6. 오디오 믹스 ---- */
  if (wantAudio) {
    const mixIns = [acur];
    const audioItems = [];
    for (const tr of model.tracks.filter(t => t.type === 'audio')) for (const it of tr.items) if (it.kind === 'audio' || it.kind === 'sfx') audioItems.push(it);
    const needDuck = audioItems.some(it => it.duck);
    let voice = acur;
    if (needDuck) {
      const a = g.label('vs'), b = g.label('vm');
      g.add([acur], 'asplit', [a, b]); voice = a; mixIns[0] = b;
    }
    let scUsed = false;
    audioItems.forEach((it, k) => {
      const mi = ctx.mediaInfo[it.src];
      const path = mi ? mi.path : ctx.resolvePath(it.src);
      const hasAudio = mi ? mi.hasAudio : true;
      if (!hasAudio) throw new CutError(`줄 ${it.line}: "${it.src}" 에 오디오 스트림이 없습니다.`, { code: 'NO_AUDIO', line: it.line });
      const at = (it.atF || 0) / fps;
      const pre = [];
      if (it.loop) pre.push('-stream_loop', '-1');
      if (it.inF !== undefined) pre.push('-ss', nf(it.inF / fps));
      const avail = Math.max(0.05, totalSec - at);
      const len = it.outF !== undefined && it.inF !== undefined && !it.loop ? Math.min(avail, (it.outF - it.inF) / fps) : (it.outF !== undefined && !it.loop ? Math.min(avail, it.outF / fps) : avail);
      pre.push('-t', nf(len + 0.1));
      const ii = addInput(pre, path);
      const f = ['asetpts=PTS-STARTPTS', `aresample=${AR}`, 'aformat=sample_fmts=fltp:channel_layouts=stereo', `atrim=end=${nf(len)}`, 'asetpts=PTS-STARTPTS'];
      if (it.volume !== 1) f.push(`volume=${nf(it.volume)}`);
      if (it.fadeIn) f.push(`afade=t=in:d=${nf(it.fadeIn)}`);
      if (it.fadeOut) f.push(`afade=t=out:st=${nf(Math.max(0, len - it.fadeOut))}:d=${nf(it.fadeOut)}`);
      const l1 = g.label('au');
      g.add([`${ii}:a`], f.join(','), [l1]);
      let cur = l1;
      if (it.duck) {
        const m = /^([\w-]+):\s*(-?\d+(?:\.\d+)?)\s*dB$/i.exec(it.duck);
        if (!m) throw new CutError(`줄 ${it.line}: duck 형식은 "main:-12dB" 입니다.`, { code: 'DUCK_FORMAT', line: it.line });
        const D = Math.abs(Number(m[2]));
        // 정상상태 감쇠량 ≈ (음성레벨 - 임계값) × (1 - 1/비율). 비율을 20 으로 고정하고 임계값을 "음성레벨 - D/0.95" 로 잡아 목표 D dB 에 맞춘다.
        // 음성레벨은 분석(loudness)의 통합 음량(LUFS)을 쓴다. 분석이 없으면 -23 으로 가정하고 알린다.
        const L = Number.isFinite(ctx.voiceLevelDb) ? ctx.voiceLevelDb : (notes.push('duck: 분석이 없어 음성 레벨을 -23 LUFS 로 가정했습니다. `analyze` 후 다시 렌더하면 감쇠량이 정확해집니다.'), -23);
        // sidechaincompress 는 LUFS 가 아니라 RMS 로 레벨을 본다. 음성 구간 RMS(ctx.voiceRmsDb)가 있으면 그 값을 쓴다.
        const sideL = Number.isFinite(ctx.voiceRmsDb) ? ctx.voiceRmsDb : L;
        const thr = Math.min(1, Math.max(0.000977, 10 ** ((sideL - D / 0.95 + DUCK_CAL_DB()) / 20))); const ratio = 20;
        const sc = g.label('sc'), o = g.label('dk');
        if (scUsed) { const a = g.label('vs2'), b = g.label('vs3'); g.add([voice], 'asplit', [a, b]); voice = b; g.add([cur, a], `sidechaincompress=threshold=${nf(thr)}:ratio=${ratio}:attack=20:release=300:knee=1:makeup=1`, [o]); }
        else { g.add([cur, voice], `sidechaincompress=threshold=${nf(thr)}:ratio=${ratio}:attack=20:release=300:knee=1:makeup=1`, [o]); scUsed = true; }
        void sc; cur = o;
      }
      if (at > 0) { const o = g.label('ad'); g.add([cur], `adelay=${Math.round(at * 1000)}:all=1`, [o]); cur = o; }
      mixIns.push(cur);
    });
    let mixed = acur;
    if (mixIns.length > 1) { mixed = g.label('mix'); g.add(mixIns, `amix=inputs=${mixIns.length}:duration=first:normalize=0:dropout_transition=0`, [mixed]); }
    else if (needDuck) mixed = mixIns[0];
    // 마스터 음량
    const ln = fx.loudnorm;
    let master = mixed;
    if (ln) {
      const I = parseFloat(String(ln.target ?? '-14').replace(/[^\d.\-]/g, '')), TP = parseFloat(String(ln.peak ?? '-1.5'));
      if (!Number.isFinite(I) || !Number.isFinite(TP)) throw new CutError('loudnorm target/peak 숫자를 읽을 수 없습니다. 예: target="-14 LUFS" peak="-1.5"', { code: 'LOUDNORM' });
      const lm = ctx.loudMeasure;
      let f;
      const gain = lm ? (I - lm.input_i) : 0;
      // loudnorm 의 '동적' 모드는 긴 1080p 그래프에서 메모리를 크게 써 실패할 수 있다.
      // 측정값이 있으면 항상 '측정 이득 + 트루피크 리미터'로 처리해 목표 LUFS 를 맞춘다.
      if (opts.measureLoud) f = `loudnorm=I=${nf(I)}:TP=${nf(TP)}:LRA=11:print_format=json`;
      else if (lm) {
        if (Math.abs(gain) > 0.05) notes.push(`음량: 측정 ${nf(lm.input_i)} LUFS → 목표 ${nf(I)} LUFS (${nf(gain)}dB 적용, 리미터 ${nf(TP)}dB)`);
        f = `volume=${nf(gain)}dB,alimiter=limit=${nf(Math.pow(10, TP / 20))}:level=0:attack=5:release=50`;
      } else f = `loudnorm=I=${nf(I)}:TP=${nf(TP)}:LRA=11:print_format=summary`;
      f += `,aresample=${AR}`;
      const o = g.label('ln'); g.add([mixed], f, [o]); master = o;
    }
    const ao = 'ao';
    g.add([master], `atrim=end=${nf(totalSec)},aformat=sample_fmts=fltp:channel_layouts=stereo`, [ao]);
    am = ao;
  }

  /* ---- 7. 인자 조립 ---- */
  const args = ['-hide_banner', '-nostdin'];
  for (const inp of inputs) args.push('-thread_queue_size', '8', '-threads', '1', ...inp.pre, '-i', inp.path);
  const graphText0 = g.toString();
  const inline = opts.filterScript === false;
  args.push(...(inline ? ['-filter_complex', graphText0] : ['-filter_complex_script', 'graph.txt']));
  // 메모리 사용을 묶어 둔다(작은 서버·노트북에서도 1080p 렌더가 되도록)
  args.push('-filter_complex_threads', '1', '-threads', opts.measureLoud ? '1' : '2');
  const base2 = spec.base; const enc = spec.draft || base2;
  const picked = pickEncoderName({ ...opts, encoders: opts.encoders, encoder: opts.encoder });
  // codec 이 정해지면 그 코덱의 하드웨어 후보 중 "실제 동작"하는 것을 고른다.
  let hwEnc = null;
  if (codecDef.hw && opts.encoders) {
    const want = opts.encoder && opts.encoder !== 'auto' ? opts.encoder : null;
    if (want && codecDef.hw.includes(want) && opts.encoders[want]) hwEnc = want;
    else hwEnc = codecDef.hw.find(h => opts.encoders[h]) || null;
    if (want && !hwEnc) notes.push(`${want} 인코더를 쓸 수 없어 소프트웨어(${codecDef.vcodec})로 자동 폴백했습니다.`);
  }
  const avail = codecAvailable(codecDef, opts.encoders);
  if (!avail.ok && !isFrame) throw new CutError(avail.reason + ` → 다른 codec 로 바꾸거나 해당 인코더가 든 ffmpeg 를 쓰세요.`, { code: 'CODEC_UNAVAILABLE' });
  if (codecDef.ext) {
    const ext = String(output.file || '').toLowerCase().split('.').pop();
    if (!proxyMode && ext !== codecDef.ext) throw new CutError(`<output file="${output.file}"> 의 확장자는 .${codecDef.ext} 이어야 합니다(codec="${codecDef.key}").`, { code: 'OUTPUT_EXT' });
    if (!proxyMode && codecDef.pattern && !/%\d*d/.test(output.file)) throw new CutError(`이미지 시퀀스 출력은 파일명에 %04d 같은 번호가 필요합니다: 예 out/frame-%04d.png`, { code: 'OUTPUT_PATTERN' });
  }
  let range = opts.range;
  if (wantVideo) args.push('-map', `[vo]`);
  if (wantAudio) args.push('-map', `[ao]`);
  if (audioOnly && wantVideo) args.push('-vn');
  const selectedEncoder = hwEnc || (codecDef.vcodec || null);
  if (isFrame) {
    const f = opts.frame || { atSec: 0, count: 1 };
    args.push('-an', '-ss', nf(f.atSec), '-frames:v', String(f.count || 1), '-fps_mode', 'vfr');
  } else if (opts.measureLoud) {
    args.push('-vn', '-f', 'null');
  } else {
    if (wantVideo) {
      args.push(...buildArgs(codecDef, quality, { hwEncoder: hwEnc, audioBitrate: enc.audioBitrate, audioRate: AR, ofps: OFPS, keyint: enc.keyintSeconds || 2, x264Preset: enc.x264preset }));
    }
    if (wantAudio) {
      if (!wantVideo) args.push(...buildArgs(codecDef, quality, { audioBitrate: enc.audioBitrate, audioRate: AR }));
    }
    if (codecDef.ext === 'mp4' || codecDef.ext === 'mov') args.push('-movflags', '+faststart');
    if (codecDef.pattern) args.push('-f', 'image2');
    if (codecDef.container === 'gif' || codecDef.container === 'webp') args.push('-f', codecDef.container);
    if (range) {
      const a = Math.max(0, range[0]), b = Math.min(durF, range[1]);
      if (b <= a) throw new CutError(`렌더 구간이 영상 길이(${T.fmtFrames(durF, fps)}) 밖입니다.`, { code: 'RANGE' });
      args.push('-ss', nf(a / fps), '-t', nf((b - a) / fps));
    } else args.push('-t', nf(totalSec));
  }
  args.push('-y', opts.outFile || 'out.mp4');
  // measureLoud 일 때 출력은 null 이므로 outFile 이 필요 없음
  if (opts.measureLoud) { args.pop(); args.push('-'); }

  const outDurF = range ? Math.min(durF, range[1]) - Math.max(0, range[0]) : durF;
  const graphText = graphText0;
  if (!inline) sidecars.push({ name: 'graph.txt', content: graphText });
  return { args, filterComplex: graphText, inputs, sidecars, durationF: durF, outDurationF: outDurF, width: OW, height: OH, fps: OFPS, editFps: fps, notes, preset: output.preset, output, encoder: selectedEncoder, codec: codecDef.key, container: codecDef.container, quality, filterScript: !inline };
}

/** 확인 화면/plan 용 요약 (렌더 없이) */
function summarize(model, resolved) {
  const fps = model.fps;
  const tracks = [];
  const v = model.tracks.find(t => t.type === 'video');
  if (v) tracks.push({ id: v.id, type: 'video', items: resolved.segments.map((s, i) => ({ kind: s.kind, src: s.src, startF: s.startF, durF: s.durF, start: s.startF / fps, dur: s.durF / fps, srcIn: s.inF !== undefined ? s.inF / fps : undefined, srcOut: s.outF !== undefined ? s.outF / fps : undefined, speed: s.speed, say: s.say, line: s.line, transitionAfter: resolved.transitions[i] ? { type: resolved.transitions[i].type, dur: resolved.transitions[i].durF / fps } : null })) });
  for (const t of model.tracks) {
    if (t.type === 'video') continue;
    tracks.push({ id: t.id, type: t.type, items: t.items.filter(i => i.kind !== 'transition').map(i => ({ kind: i.kind, src: i.src || i.attrs.src, start: (i.atF || 0) / fps, dur: i.durF !== undefined ? i.durF / fps : (i.outF !== undefined && i.inF !== undefined ? (i.outF - i.inF) / fps : undefined), text: i.text, line: i.line })) });
  }
  return { title: model.title, width: model.width, height: model.height, fps, duration: resolved.durationF / fps, durationF: resolved.durationF, tracks, notes: model.notes.map(n => ({ id: n.id, at: n.atF !== undefined ? n.atF / fps : undefined, status: n.status, by: n.by, text: n.text, line: n.line })), captions: model.captions ? { from: model.captions.from, style: model.captions.style } : null, outputs: model.outputs.map(o => ({ id: o.id, file: o.file, preset: o.preset, range: o.range, reframe: o.reframe, codec: o.codec })) };
}

module.exports = { compile, summarize, XFADE, atempoChain, resolveOutputSpec, pickEncoderName, encoderArgsFor };
