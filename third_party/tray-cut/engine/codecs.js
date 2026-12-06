'use strict';
/**
 * 출력 코덱·컨테이너 레지스트리. <output codec="…"> 로 고른다.
 * 각 항목: {label, kind:'video'|'audio'|'image', vcodec, acodec, ext, container, quality:{mode,default,min,max},
 *           extra:[ffmpeg args], hw:[하드웨어 인코더 후보], pixFmt, note}
 * quality.mode: 'crf' | 'bitrate' | 'profile'
 */
const CODECS = {
  h264: {
    label: 'H.264 / MP4', kind: 'video', vcodec: 'libx264', acodec: 'aac', ext: 'mp4', container: 'mp4',
    quality: { mode: 'crf', def: 20, min: 14, max: 32 }, hw: ['h264_nvenc', 'h264_qsv', 'h264_videotoolbox', 'h264_vaapi'],
    pixFmt: 'yuv420p', note: '가장 널리 호환되는 기본 형식'
  },
  h265: {
    label: 'H.265 / HEVC MP4', kind: 'video', vcodec: 'libx265', acodec: 'aac', ext: 'mp4', container: 'mp4',
    quality: { mode: 'crf', def: 23, min: 16, max: 34 }, hw: ['hevc_nvenc', 'hevc_qsv', 'hevc_videotoolbox'],
    extra: ['-tag:v', 'hvc1'], pixFmt: 'yuv420p', note: '같은 화질에 파일이 작지만 인코딩이 느림'
  },
  av1: {
    label: 'AV1 / WebM', kind: 'video', vcodec: 'libaom-av1', acodec: 'libopus', ext: 'webm', container: 'webm',
    quality: { mode: 'crf', def: 32, min: 18, max: 50 }, extra: ['-b:v', '0', '-row-mt', '1', '-cpu-used', '8', '-deadline', 'realtime'],
    pixFmt: 'yuv420p', note: '압축률 최고, 인코딩이 매우 느림(빠른 설정 사용)'
  },
  vp9: {
    label: 'VP9 / WebM', kind: 'video', vcodec: 'libvpx-vp9', acodec: 'libopus', ext: 'webm', container: 'webm',
    quality: { mode: 'crf', def: 32, min: 16, max: 50 }, extra: ['-b:v', '0', '-row-mt', '1', '-deadline', 'realtime', '-cpu-used', '8'],
    pixFmt: 'yuv420p', note: '웹 표준(YouTube 권장). 브라우저 호환 좋음'
  },
  vp8: {
    label: 'VP8 / WebM', kind: 'video', vcodec: 'libvpx', acodec: 'libvorbis', ext: 'webm', container: 'webm',
    quality: { mode: 'bitrate', def: 4, min: 1, max: 20 }, extra: ['-deadline', 'realtime', '-cpu-used', '8'],
    pixFmt: 'yuv420p', note: '구형 브라우저 호환'
  },
  prores: {
    label: 'ProRes 422 / MOV', kind: 'video', vcodec: 'prores_ks', acodec: 'pcm_s16le', ext: 'mov', container: 'mov',
    quality: { mode: 'profile', def: '422', values: ['proxy', 'lt', '422', '422hq', '4444'] }, pixFmt: 'yuv422p10le',
    note: '편집 프로그램 전달용 중간 코덱(용량 큼)'
  },
  dnxhd: {
    label: 'DNxHD / MOV', kind: 'video', vcodec: 'dnxhd', acodec: 'pcm_s16le', ext: 'mov', container: 'mov',
    quality: { mode: 'bitrate', def: 36, min: 36, max: 220 }, pixFmt: 'yuv422p',
    note: 'Avid 계열 중간 코덱(해상도·비트레이트 조합 제한)'
  },
  ffv1: {
    label: 'FFV1 / MKV (무손실)', kind: 'video', vcodec: 'ffv1', acodec: 'flac', ext: 'mkv', container: 'matroska',
    quality: { mode: 'profile', def: 3, values: [1, 3] }, pixFmt: 'yuv420p', note: '아카이브용 무손실. 용량이 매우 큼'
  },
  gif: {
    label: 'GIF (애니메이션)', kind: 'image', vcodec: 'gif', acodec: null, ext: 'gif', container: 'gif',
    quality: { mode: 'fps', def: 12 }, extra: ['-loop', '0'], pixFmt: 'rgb24', note: '팔레트 256색, 용량·품질 한계'
  },
  webp: {
    label: '애니메이션 WebP', kind: 'image', vcodec: 'libwebp_anim', acodec: null, ext: 'webp', container: 'webp',
    quality: { mode: 'crf', def: 75, min: 0, max: 100 }, extra: ['-loop', '0'], pixFmt: 'yuva420p', note: '움직이는 이미지(투명 가능)'
  },
  'png-seq': {
    label: 'PNG 이미지 시퀀스', kind: 'image', vcodec: 'png', acodec: null, ext: 'png', container: 'image2', pattern: true,
    quality: { mode: 'profile', def: 1 }, pixFmt: 'rgb24', note: '파일명에 %04d 필요(예: out/frame-%04d.png)'
  },
  mp3: { label: 'MP3 (오디오)', kind: 'audio', vcodec: null, acodec: 'libmp3lame', ext: 'mp3', container: 'mp3', quality: { mode: 'bitrate', def: 192, min: 64, max: 320 }, note: '오디오만' },
  wav: { label: 'WAV (PCM)', kind: 'audio', vcodec: null, acodec: 'pcm_s16le', ext: 'wav', container: 'wav', quality: { mode: 'profile', def: 16 }, note: '오디오만, 무압축' },
  flac: { label: 'FLAC (무손실)', kind: 'audio', vcodec: null, acodec: 'flac', ext: 'flac', container: 'flac', quality: { mode: 'profile', def: 5, values: [0, 5, 8] }, note: '오디오만, 무손실 압축' },
  opus: { label: 'Opus / OGG', kind: 'audio', vcodec: null, acodec: 'libopus', ext: 'ogg', container: 'ogg', quality: { mode: 'bitrate', def: 128, min: 48, max: 256 }, note: '오디오만, 작은 용량·높은 품질' }
};

const ALIASES = { ogv: 'vp8', webm: 'vp9', hevc: 'h265', avc: 'h264', mov: 'h264', png: 'png-seq', 'png-seq': 'png-seq', ogg: 'opus', jpg: 'webp' };

function codecOf(name) {
  if (!name) return null;
  const k = ALIASES[name] || name;
  return CODECS[k] ? { key: k, ...CODECS[k] } : null;
}
function codecNames() { return Object.keys(CODECS); }

/** 출력 파일 확장자에 맞는 기본 코덱(모르면 h264) */
function codecForExt(file) {
  const ext = String(file || '').toLowerCase().split('.').pop();
  const map = { mp4: 'h264', mov: 'h264', mkv: 'h264', webm: 'vp9', gif: 'gif', webp: 'webp', png: 'png-seq', mp3: 'mp3', wav: 'wav', flac: 'flac', ogg: 'opus' };
  return map[ext] || 'h264';
}

/**
 * 품질 값 해석: codec.quality.mode 에 맞는 숫자.
 * output.crf / output.bitrate / output.quality(0~100) 중 있으면 우선.
 */
function resolveQuality(codec, output = {}, preset = {}) {
  const q = codec.quality || { mode: 'crf', def: 20 };
  let crf = output.crf !== undefined && output.crf !== '' ? Number(output.crf) : (preset.crf !== undefined ? Number(preset.crf) : undefined);
  let bitrate = output.bitrate || preset.videoBitrate;
  const quality = output.quality !== undefined && output.quality !== '' ? Number(output.quality) : undefined;
  if (quality !== undefined) {
    // 0(작은 파일)~100(최고 화질) → 모드별 값
    if (q.mode === 'crf') crf = Math.round(q.max - (quality / 100) * (q.max - q.min));
    else if (q.mode === 'bitrate') bitrate = `${Math.max(1, Math.round((q.min + (quality / 100) * (q.max - q.min))))}M`;
    else return { mode: q.mode, value: q.values ? q.values[Math.min(q.values.length - 1, Math.round(quality / 100 * (q.values.length - 1)))] : q.def };
  }
  if (q.mode === 'crf') return { mode: 'crf', value: crf !== undefined && Number.isFinite(crf) ? crf : q.def };
  if (q.mode === 'bitrate') return { mode: 'bitrate', value: bitrate || `${q.def}M` };
  if (q.mode === 'profile') {
    const v = output.profile !== undefined && output.profile !== '' ? output.profile : (preset.profile !== undefined ? preset.profile : q.def);
    return { mode: 'profile', value: v };
  }
  if (q.mode === 'fps') return { mode: 'fps', value: output.fps !== undefined && output.fps !== '' ? Number(output.fps) : q.def };
  return { mode: 'crf', value: q.def };
}

const PROFILE_MAP = { proxy: 0, lt: 1, '422': 2, '422hq': 3, '4444': 4 };

/** 이 코덱의 인코더가 인식 가능한지(감지 결과 encoders 맵) */
function codecAvailable(codec, encoders) {
  if (!codec) return { ok: false, reason: '알 수 없는 코덱' };
  if (!encoders) return { ok: true };
  const cands = [...(codec.hw || []), codec.vcodec].filter(Boolean);
  if (!cands.length) return { ok: true };
  const hit = cands.find(c => encoders[c]);
  if (hit) return { ok: true, encoder: hit };
  return { ok: false, reason: `${codec.label}: 이 ffmpeg 에 ${cands.join(' / ')} 인코더가 없습니다.` };
}

/** 비디오/오디오 인자 생성 */
function buildArgs(codec, quality, { hwEncoder, audioBitrate, audioRate = 48000, ofps = 30, keyint = 2, x264Preset } = {}) {
  const args = [];
  const v = codec.vcodec;
  if (v) {
    const enc = hwEncoder || v;
    const hw = enc !== v;
    if (enc === 'libx264' || enc === 'libx265') {
      args.push('-c:v', enc, '-preset', x264Preset || 'medium');
      if (quality.mode === 'crf') args.push('-crf', String(quality.value));
      else args.push('-b:v', String(quality.value));
      if (codec.key === 'h265') args.push('-x265-params', 'log-level=error');
    } else if (enc === 'h264_nvenc' || enc === 'hevc_nvenc') {
      args.push('-c:v', enc, '-preset', 'p5', '-rc', 'vbr');
      if (quality.mode === 'crf') args.push('-cq', String(Math.round(quality.value * 2))); else args.push('-b:v', String(quality.value));
    } else if (enc === 'h264_qsv' || enc === 'hevc_qsv') {
      args.push('-c:v', enc, '-preset', 'medium');
      if (quality.mode === 'crf') args.push('-global_quality', String(quality.value)); else args.push('-b:v', String(quality.value));
    } else if (enc === 'h264_videotoolbox' || enc === 'hevc_videotoolbox') {
      args.push('-c:v', enc, '-q:v', String(Math.max(1, Math.min(100, 100 - Number(quality.value || 20) * 2))));
    } else if (enc === 'libaom-av1') {
      args.push('-c:v', 'libaom-av1', '-crf', String(quality.mode === 'crf' ? quality.value : 32), '-b:v', '0', '-row-mt', '1', '-cpu-used', '8', '-deadline', 'realtime');
    } else if (enc === 'libvpx-vp9') {
      args.push('-c:v', 'libvpx-vp9', ...(quality.mode === 'crf' ? ['-crf', String(quality.value), '-b:v', '0'] : ['-b:v', String(quality.value)]), '-row-mt', '1', '-deadline', 'realtime', '-cpu-used', '8');
    } else if (enc === 'libvpx') {
      args.push('-c:v', 'libvpx', '-b:v', String(quality.mode === 'bitrate' ? quality.value : '4M'), '-deadline', 'realtime', '-cpu-used', '8');
    } else if (enc === 'prores_ks') {
      const prof = PROFILE_MAP[String(quality.value)] ?? PROFILE_MAP['422'];
      args.push('-c:v', 'prores_ks', '-profile:v', String(prof), '-vendor', 'apl0');
    } else if (enc === 'dnxhd') {
      args.push('-c:v', 'dnxhd', '-profile:v', 'dnxhr_sq', '-pix_fmt', 'yuv422p');
    } else if (enc === 'ffv1') {
      args.push('-c:v', 'ffv1', '-level', String(quality.value === 1 ? 1 : 3));
    } else if (enc === 'gif') {
      args.push('-c:v', 'gif', '-loop', '0');
    } else if (enc === 'libwebp_anim') {
      args.push('-c:v', 'libwebp_anim', '-loop', '0', '-q:v', String(Math.max(0, Math.min(100, quality.mode === 'crf' ? quality.value : 75))));
    } else if (enc === 'png') {
      args.push('-c:v', 'png');
    } else {
      args.push('-c:v', enc);
    }
    if (codec.pixFmt) args.push('-pix_fmt', codec.pixFmt);
    if (codec.kind === 'video') args.push('-g', String(Math.round(ofps * keyint)), '-r', String(ofps));
    if (quality.mode === 'fps' && codec.kind === 'image') args.push('-r', String(quality.value));
  }
  if (codec.acodec) {
    args.push('-c:a', codec.acodec);
    if (!/^pcm_|flac/.test(codec.acodec)) args.push('-b:a', audioBitrate || '192k');
    args.push('-ar', String(audioRate), '-ac', '2');
  }
  return args;
}

module.exports = { CODECS, ALIASES, codecOf, codecNames, codecForExt, resolveQuality, codecAvailable, buildArgs, PROFILE_MAP };
