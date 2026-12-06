'use strict';
const P = require('./parser');
const T = require('./time');
const { CutError } = require('./errors');
const { presets } = require('./schema');

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const bool = v => v === true || v === 'true' || v === '';

/** "zoom:1.0>1.15@ease blur-bg" → [{name:'zoom', args:['1.0>1.15'], ease:true}, ...] */
function parseFxTokens(s) {
  if (!s) return [];
  return String(s).trim().split(/\s+/).filter(Boolean).map(tok => {
    let ease = false;
    if (tok.endsWith('@ease')) { ease = true; tok = tok.slice(0, -5); }
    const [name, ...args] = tok.split(':');
    return { name, args, ease, raw: tok };
  });
}

/** 프로젝트 소스 → 모델. 시간은 모두 정수 프레임. say/auto 는 resolve 단계에서 풀린다. */
function buildModel(src, opts = {}) {
  const root = P.parse(src);
  const cut = P.elements(root).find(e => e.name === 'cut');
  if (!cut) throw new CutError('루트 태그 <cut> 이 없습니다.', { code: 'NO_ROOT' });
  const fps = num(P.attr(cut, 'fps'), 30);
  const [w, h] = (P.attr(cut, 'size') || '1920x1080').split('x').map(Number);
  const tf = (v, who) => { try { return v === undefined ? undefined : T.parseFrames(v, fps); } catch (e) { e.line = who.line; throw e; } };

  const m = {
    title: P.attr(cut, 'title') || '', width: w, height: h, fps, preset: P.attr(cut, 'preset') || 'youtube-1080p', lang: P.attr(cut, 'lang') || 'ko',
    targetDurationF: tf(P.attr(cut, 'target-duration'), cut),
    media: {}, analyze: [], tracks: [], fx: {}, captions: null, outputs: [], notes: [], node: cut
  };
  for (const n of P.elements(cut)) {
    if (n.name === 'media') m.media[P.attr(n, 'id')] = { id: P.attr(n, 'id'), src: P.attr(n, 'src'), line: n.line };
    else if (n.name === 'analyze') m.analyze.push(P.attrObj(n));
    else if (n.name === 'fx') {
      for (const f of P.elements(n)) m.fx[f.name] = { ...P.attrObj(f), _fxTarget: P.attr(n, 'target') }; // <fx target> 은 효과 자체의 target 속성(loudnorm target)과 구분해 보관
    } else if (n.name === 'output') {
      m.outputs.push({ id: P.attr(n, 'id'), file: P.attr(n, 'file'), preset: P.attr(n, 'preset') || m.preset, reframe: P.attr(n, 'reframe'), range: P.attr(n, 'range'), line: n.line, codec: P.attr(n, 'codec'), crf: P.attr(n, 'crf'), bitrate: P.attr(n, 'bitrate'), quality: P.attr(n, 'quality'), profile: P.attr(n, 'profile') });
    } else if (n.name === 'note') m.notes.push(noteOf(n, fps));
    else if (n.name === 'timeline') {
      for (const c of P.elements(n)) {
        if (c.name === 'captions') m.captions = { ...P.attrObj(c), line: c.line };
        else if (c.name === 'note') m.notes.push(noteOf(c, fps));
        else if (c.name === 'track') m.tracks.push(trackOf(c));
      }
    }
  }
  if (!m.outputs.length) m.outputs.push({ id: 'main', file: `out/${(opts.name || 'output')}.mp4`, preset: m.preset, line: cut.line });

  function noteOf(n, fps_) {
    return { id: P.attr(n, 'id'), at: P.attr(n, 'at'), atF: P.attr(n, 'at') !== undefined ? tf(P.attr(n, 'at'), n) : undefined, by: P.attr(n, 'by') || 'human', status: P.attr(n, 'status') || 'open', text: P.text(n), line: n.line };
  }
  function trackOf(tn) {
    const t = { id: P.attr(tn, 'id'), type: P.attr(tn, 'type'), items: [], line: tn.line, label: P.attr(tn, 'label'), muted: bool(P.attr(tn, 'muted')), locked: bool(P.attr(tn, 'locked')), hidden: bool(P.attr(tn, 'hidden')) };
    let ci = 0;
    for (const c of P.elements(tn)) {
      const a = P.attrObj(c);
      const it = { kind: c.name, attrs: a, line: c.line, index: t.items.length, src: a.src };
      if (c.name === 'clip') {
        it.clipIndex = ++ci;
        it.src = a.src; it.id = a.id;
        it.inF = tf(a.in ?? a.from, c); it.outF = tf(a.out ?? a.to, c);
        it.say = a.say; it.toSay = a['to-say']; it.nth = a.nth ? Number(a.nth) : undefined; it.near = a.near !== undefined ? T.parseSeconds(a.near, fps) : undefined;
        it.pad = num(a.pad, 0.15);
        it.auto = a.auto; it.speed = num(a.speed, 1); it.volume = num(a.volume, 1);
        it.fx = parseFxTokens(a.fx); it.mute = bool(a.mute); it.reverse = bool(a.reverse);
        it.atF = tf(a.at, c); it.pos = a.pos; it.scale = num(a.scale, undefined);
        it.fadeIn = num(a['fade-in'], 0); it.fadeOut = num(a['fade-out'], 0);
      } else if (c.name === 'gap') it.durF = tf(a.dur, c);
      else if (c.name === 'transition') { it.ttype = a.type || 'dissolve'; it.durF = tf(a.dur || '0.5', c); }
      else if (c.name === 'title') { it.atF = tf(a.at, c); it.durF = tf(a.dur, c); it.text = P.text(c); }
      else if (['scene', 'chart', 'card', 'watermark'].includes(c.name)) { it.atF = tf(a.at, c); it.durF = tf(a.dur, c); }
      else if (c.name === 'slides') { it.atF = tf(a.at, c) || 0; it.durF = tf(a.dur, c); }
      else if (c.name === 'progress-bar') { it.atF = tf(a.at, c); it.durF = tf(a.dur, c); }
      else if (c.name === 'audio') { it.atF = tf(a.at, c) || 0; it.inF = tf(a.in, c); it.outF = tf(a.out, c); it.volume = num(a.volume, 1); it.fadeIn = num(a['fade-in'], 0); it.fadeOut = num(a['fade-out'], 0); it.loop = bool(a.loop); it.duck = a.duck; }
      else if (c.name === 'sfx') { it.atF = tf(a.at, c); it.volume = num(a.volume, 1); }
      t.items.push(it);
    }
    return t;
  }
  return m;
}

module.exports = { buildModel, parseFxTokens };
