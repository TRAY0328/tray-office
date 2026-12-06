'use strict';
// 코덱 전 형식 실제 렌더 → ffprobe 검증
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Workspace } = require('../server/workspace');
const PL = require('../server/pipeline');
const A = require('../server/analyze');
const { makeVideo } = require('../server/synth');

const CODECS = [
  ['h264', 'out/a.mp4', 'h264', 'mp4'],
  ['h265', 'out/a.mp4', 'hevc', 'mp4'],
  ['vp9', 'out/a.webm', 'vp9', 'webm'],
  ['av1', 'out/a-av1.webm', 'av1', 'webm'],
  ['vp8', 'out/a-vp8.webm', 'vp8', 'webm'],
  ['prores', 'out/a.mov', 'prores', 'mov'],
  ['dnxhd', 'out/a.mov', 'dnxhd', 'mov'],
  ['ffv1', 'out/a.mkv', 'ffv1', 'matroska'],
  ['gif', 'out/a.gif', 'gif', 'gif'],
  ['webp', 'out/a.webp', 'webp', 'webp'],
  ['png-seq', 'out/a-%04d.png', 'png', 'image2'],
  ['mp3', 'out/a.mp3', null, 'mp3'],
  ['wav', 'out/a.wav', null, 'wav'],
  ['flac', 'out/a.flac', null, 'flac'],
  ['opus', 'out/a.ogg', null, 'ogg']
];

(async () => {
  const W = fs.mkdtempSync(path.join(os.tmpdir(), 'codec-'));
  await makeVideo({ file: path.join(W, 'raw', 'main.mp4'), dur: 1.2, w: 320, h: 240, fps: 30 });
  const src = `<cut title="c" size="320x240" fps="30"><media id="main" src="raw/main.mp4"/>
<timeline><track id="V1" type="video"><clip src="main" in="0" out="1"/></track><track id="A1" type="audio"><audio src="main" volume="1"/></track></timeline>
<output id="main" file="out/a.mp4" preset="youtube-1080p"/></cut>`;
  fs.writeFileSync(path.join(W, 'p.cut.html'), src);
  const ws = new Workspace(W);
  const out = [];
  for (const [codec, file, vcodec, fmt] of CODECS) {
    const s = `<cut title="c" size="320x240" fps="30"><media id="main" src="raw/main.mp4"/><timeline><track id="V1" type="video"><clip src="main" in="0" out="1"/></track><track id="A1" type="audio"><audio src="main" volume="1"/></track></timeline><output id="main" file="${file}" preset="${fmt === 'gif' ? 'gif-small' : fmt === 'webp' ? 'webp-anim' : codec === 'prores' ? 'archive-prores' : codec === 'ffv1' ? 'archive-ffv1' : codec === 'mp3' || codec === 'wav' || codec === 'flac' || codec === 'opus' ? 'audio-' + codec : 'youtube-1080p'}" codec="${codec}"/></cut>`;
    fs.writeFileSync(path.join(W, 'p.cut.html'), s);
    const t = Date.now();
    try {
      const r = await PL.render(ws, 'p', { mode: 'final', force: true });
      const abs = path.join(W, r.relFile);
      const p = await A.probe(abs);
      const okV = vcodec ? p.vcodec === vcodec : !p.hasVideo;
      const okF = fmt ? String(p.formatName || '').includes(fmt) : true;
      out.push({ codec, ok: okV && okF, ms: Date.now() - t, vcodec: p.vcodec, format: p.formatName, size: p.size, w: p.width, h: p.height });
    } catch (e) {
      out.push({ codec, ok: false, ms: Date.now() - t, error: e.message.split('\n')[0] });
    }
  }
  console.log(out.map(o => `${o.ok ? '✓' : '✗'} ${o.codec.padEnd(8)} ${String(o.ms).padStart(5)}ms ${o.vcodec || ''} ${o.format || ''} ${o.size ? (o.size / 1024).toFixed(0) + 'KB' : ''} ${o.error || ''}`).join('\n'));
  console.log('fail', out.filter(o => !o.ok).length, '/', out.length);
  console.log('W', W);
})();
