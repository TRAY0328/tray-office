'use strict';
/** 테스트용 합성 미디어 생성 (외부 파일 없이 lavfi 만 사용). 영상: testsrc, 오디오: 사인파 + 무음 구간. */
const fs = require('fs');
const path = require('path');
const { run, requireBinary } = require('./ffmpeg');

/**
 * opts: {file, dur, w,h,fps, tones:[[a,b,hz],...] (이 구간에만 소리), amp, audio:true, black:[[a,b]], freeze:[[a,b]] }
 */
async function makeVideo(opts) {
  const { file, dur = 12, w = 640, h = 360, fps = 30, audio = true, amp = 0.5 } = opts;
  const tones = opts.tones || [[0, 3, 440], [5.5, 9, 660], [10, dur, 440]];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const args = ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', `testsrc=s=${w}x${h}:r=${fps}:d=${dur}`];
  let vf = 'format=yuv420p';
  for (const [a, b] of opts.black || []) vf += `,drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='between(t,${a},${b})'`;
  const maps = ['-map', '0:v'];
  if (audio) {
    // 구간별 사인파: 합성 후 구간 밖은 0
    const gate = tones.map(([a, b]) => `between(t,${a},${b})`).join('+');
    const freqExpr = tones.map(([a, b, hz]) => `${hz}*between(t,${a},${b})`).join('+');
    void freqExpr;
    args.push('-f', 'lavfi', '-i', `sine=f=440:r=48000:d=${dur}`);
    args.push('-af', `volume='${amp}*(${gate})':eval=frame`);
    maps.push('-map', '1:a');
  }
  args.push('-vf', vf, ...maps, '-c:v', 'libx264', '-preset', 'veryfast', '-g', String(fps), '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2');
  args.push('-t', String(dur), file);
  const r = await run(requireBinary('ffmpeg'), args);
  if (r.code !== 0) throw new Error('합성 미디어 생성 실패: ' + r.stderr.slice(-400));
  return file;
}
async function makeTone(file, { dur = 20, hz = 220, amp = 0.4 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const r = await run(requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:r=48000:d=${dur}`, '-af', `volume=${amp}`, '-c:a', 'libmp3lame', '-b:a', '128k', file]);
  if (r.code !== 0) throw new Error('합성 오디오 생성 실패: ' + r.stderr.slice(-400));
  return file;
}
async function makeImage(file, { w = 640, h = 360, color = '0x2255aa' } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const r = await run(requireBinary('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}`, '-frames:v', '1', file]);
  if (r.code !== 0) throw new Error('합성 이미지 생성 실패');
  return file;
}
module.exports = { makeVideo, makeTone, makeImage };
