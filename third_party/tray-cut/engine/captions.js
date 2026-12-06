'use strict';
const { srcToTimeline } = require('./resolve');

/* ---------- 텍스트 안전 처리 ---------- */
/** ASS 이벤트 텍스트 이스케이프: 오버라이드 시작 문자(\ { })를 전각 문자로 바꾸고 줄바꿈은 \N */
function escAss(s) {
  return String(s).replace(/\r\n?|\n/g, '\u0000').replace(/\\/g, '＼').replace(/\{/g, '｛').replace(/\}/g, '｝').replace(/\u0000/g, '\\N');
}

/* ---------- 시간 서식 ---------- */
function assTime(sec) {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}
function srtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000), x = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(x).padStart(3, '0')}`;
}
function parseSrtTime(t) { const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(t); return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + Number(`0.${m[4]}`) : NaN; }

/* ---------- 줄바꿈 ---------- */
/** 어절(공백) 경계에서 줄바꿈. 어절이 maxChars 보다 길면 그대로 둔다(강제 분할 안 함). */
function wrapWords(words, maxChars) {
  const lines = []; let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * 받아쓰기 단어 → 자막 cue(타임라인 시간). 잘려나간 구간의 단어는 빠진다.
 * 반환: [{start,end,lines:[...],words:[{w,s,e}]}]
 */
function buildCues(transcript, segments, mediaId, fps, opts = {}) {
  const maxChars = opts.maxChars || 18, maxLines = opts.maxLines || 2, breakGap = opts.breakGap ?? 0.8, hold = opts.hold ?? 0.15;
  const words = [];
  for (const w of transcript.words || []) {
    if (!String(w.w).trim()) continue;
    const a = srcToTimeline(segments, mediaId, w.s, fps);
    if (a === null) continue;
    let b = srcToTimeline(segments, mediaId, Math.max(w.s, w.e - 1e-3), fps);
    if (b === null) b = a;
    words.push({ w: String(w.w).trim(), s: a / fps, e: Math.max((b + 1) / fps, a / fps + 0.05) });
  }
  const cues = []; let cur = [];
  const flush = () => { if (cur.length) { cues.push(makeCue(cur, maxChars)); cur = []; } };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const lenWith = cur.map(x => x.w).join(' ').length + 1 + w.w.length;
      if (w.s - prev.e > breakGap || lenWith > maxChars * maxLines) flush();
    }
    cur.push(w);
    if (/[.?!…。？！]$/.test(w.w)) flush();
  }
  flush();
  for (let i = 0; i < cues.length; i++) {
    const next = cues[i + 1];
    cues[i].end = Math.min(cues[i].end + hold, next ? next.start : Infinity);
  }
  return cues;
}
function makeCue(ws, maxChars) {
  return { start: ws[0].s, end: ws[ws.length - 1].e, words: ws, lines: wrapWords(ws.map(x => x.w), maxChars) };
}

/* ---------- SRT / VTT ---------- */
function toSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.lines.join('\n')}\n`).join('\n');
}
function vttTime(sec) {
  return srtTime(sec).replace(',', '.');
}
function toVtt(cues) {
  return 'WEBVTT\n\n' + cues.map((c, i) => `${i + 1}\n${vttTime(c.start)} --> ${vttTime(c.end)}\n${c.lines.join('\n')}\n`).join('\n');
}
function parseSrt(text) {
  const cues = [];
  for (const block of String(text).replace(/\r/g, '').split(/\n{2,}/)) {
    const ls = block.split('\n').filter(l => l.trim() !== '');
    const ti = ls.findIndex(l => l.includes('-->'));
    if (ti === -1) continue;
    const [a, b] = ls[ti].split('-->').map(x => parseSrtTime(x.trim()));
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    cues.push({ start: a, end: b, lines: ls.slice(ti + 1), words: [] });
  }
  return cues;
}
/** VTT 파싱(WEBVTT 헤더·큐 식별자·`align:` 같은 설정 무시) */
function parseVtt(text) {
  const body = String(text || '').replace(/^\uFEFF?WEBVTT[^\n]*\n/, '');
  return parseSrt(body).map(c => ({ ...c, lines: c.lines.map(l => l.replace(/<[^>]*>/g, '')) }));
}

/**
 * 자막 큐를 화면에 읽기 좋게 다듬는다.
 * - 텍스트를 maxChars 폭으로 줄바꿈(maxLines 줄까지)
 * - 한 큐가 그보다 길면 어절 경계에서 여러 큐로 나누고, 시간은 글자 수 비례로 배분
 * 반환: [{start, end, text, lines}] (start 오름차순)
 */
function reflowCues(cues, { maxChars = 18, maxLines = 2 } = {}) {
  const out = [];
  const budget = Math.max(4, maxChars * maxLines);
  for (const cue of cues || []) {
    const text = String(cue.text !== undefined ? cue.text : (cue.lines || []).join(' ')).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const start = Math.max(0, Number(cue.start) || 0);
    const end = Math.max(start + 0.05, Number(cue.end) || start + 0.05);
    const words = text.split(' ').filter(Boolean);
    const parts = []; let cur = [], len = 0;
    const flush = () => { if (cur.length) { parts.push(cur); cur = []; len = 0; } };
    for (const w of words) {
      const add = (cur.length ? 1 : 0) + w.length;
      if (cur.length && len + add > budget) flush();
      cur.push(w); len += (cur.length > 1 ? 1 : 0) + w.length;
      if (/[.?!…。？！]$|[.!?]["'”’)]$/.test(w)) flush();
    }
    flush();
    const total = parts.reduce((a, p) => a + p.join(' ').length, 0) || 1;
    let acc = 0;
    for (const p of parts) {
      const t = p.join(' ');
      const s = start + (end - start) * (acc / total);
      acc += t.length;
      const e = start + (end - start) * (acc / total);
      out.push({ start: Number(s.toFixed(3)), end: Number(Math.max(s + 0.2, e).toFixed(3)), text: t, lines: wrapWords(p, maxChars) });
    }
  }
  return out;
}

/* ---------- ASS ---------- */
const abgr = (hex, alpha = 0) => { const h = hex.replace('#', ''); return `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase(); };

function captionStyle(name, H, font) {
  const f = font || 'Malgun Gothic';
  const px = r => Math.round(H * r);
  const base = { fontname: f, bold: 1, primary: abgr('FFFFFF'), secondary: abgr('FFFFFF'), outline: abgr('000000'), back: abgr('000000', 0x80), border: 1, outlineW: Math.max(2, px(0.006)), shadow: 0, align: 2, marginV: px(0.07), size: px(0.058) };
  switch (name || 'youtube-bold') {
    case 'youtube-bold': return base;
    case 'clean-white': return { ...base, bold: 0, outlineW: Math.max(1, px(0.003)), shadow: Math.max(1, px(0.003)), size: px(0.05) };
    case 'karaoke-word': return { ...base, primary: abgr('FFD400'), secondary: abgr('FFFFFF'), size: px(0.06), highlightDefault: true };
    case 'shorts-pop': return { ...base, primary: abgr('FFE600'), secondary: abgr('FFFFFF'), size: px(0.072), marginV: px(0.26), outlineW: Math.max(3, px(0.008)), highlightDefault: true };
    default: return null;
  }
}
const CAPTION_STYLES = ['youtube-bold', 'clean-white', 'karaoke-word', 'shorts-pop'];

function styleLine(name, s) {
  return `Style: ${name},${s.fontname},${s.size},${s.primary},${s.secondary},${s.outline},${s.back},${s.bold},0,0,0,100,100,0,0,${s.border},${s.outlineW},${s.shadow},${s.align},${s.marginL ?? 40},${s.marginR ?? 40},${s.marginV},1`;
}

/**
 * ASS 문서 생성.
 * opts: {width,height,cues,captionStyle,highlight,font,titles:[{start,end,text,style,anim,pos,size,color}]}
 */
function buildAss(opts) {
  const W = opts.width, H = opts.height;
  const cs = captionStyle(opts.captionStyle, H, opts.font);
  if (!cs) throw new Error(`알 수 없는 자막 스타일: ${opts.captionStyle} (허용: ${CAPTION_STYLES.join(', ')})`);
  if (opts.captionSize) cs.size = Math.round(opts.captionSize);
  const px = r => Math.round(H * r);
  const font = opts.font || 'Malgun Gothic';
  const styles = {
    Cap: cs,
    Title: { ...cs, fontname: font, size: px(0.09), align: 5, marginV: 0, outlineW: Math.max(3, px(0.006)) },
    Lower: { ...cs, fontname: font, size: px(0.048), align: 1, border: 3, outline: abgr('000000', 0x40), back: abgr('000000', 0x40), outlineW: px(0.012), shadow: 0, marginL: Math.round(W * 0.06), marginV: px(0.1), primary: abgr('FFFFFF') },
    Plain: { ...cs, fontname: font, size: px(0.05), align: 8, marginV: px(0.06), bold: 0 }
  };
  const out = [];
  out.push('[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', 'YCbCr Matrix: None', '');
  out.push('[V4+ Styles]', 'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding');
  for (const [k, v] of Object.entries(styles)) out.push(styleLine(k, v));
  out.push('', '[Events]', 'Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text');

  const wordMode = opts.highlight === 'word' || (opts.highlight === undefined && cs.highlightDefault);
  for (const c of opts.cues || []) {
    let text;
    if (wordMode && c.words && c.words.length) {
      // 줄바꿈 위치를 유지한 채 단어별 \kf (센티초). 단어 사이 공백은 앞 단어 구간에 포함
      const lines = c.lines.map(l => l.split(' '));
      let wi = 0; const parts = [];
      for (const [li, lw] of lines.entries()) {
        let seg = '';
        for (const [k, tok] of lw.entries()) {
          const w = c.words[wi++]; if (!w) { seg += escAss(tok); continue; }
          const durCs = Math.max(1, Math.round((w.e - w.s) * 100));
          seg += `{\\kf${durCs}}${escAss(tok)}${k < lw.length - 1 ? ' ' : ''}`;
        }
        parts.push(seg);
      }
      text = parts.join('\\N');
    } else text = c.lines.map(escAss).join('\\N');
    out.push(`Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Cap,,0,0,0,,${text}`);
  }
  for (const t of opts.titles || []) {
    const style = t.style === 'lower-third' ? 'Lower' : t.style === 'plain' ? 'Plain' : 'Title';
    const st = styles[style];
    let x, y;
    if (style === 'Title') { x = W / 2; y = H / 2; } else if (style === 'Lower') { x = Math.round(W * 0.06); y = H - Math.round(H * 0.1); } else { x = W / 2; y = Math.round(H * 0.06); }
    let tags = '';
    const anim = t.anim || 'fade';
    if (anim === 'fade') tags = `\\fad(250,250)\\pos(${x},${y})`;
    else if (anim === 'up') tags = `\\fad(250,250)\\move(${x},${y + px(0.04)},${x},${y},0,300)`;
    else if (anim === 'pop') tags = `\\fad(150,150)\\pos(${x},${y})\\fscx60\\fscy60\\t(0,220,\\fscx100\\fscy100)`;
    else tags = `\\pos(${x},${y})`;
    if (t.size) tags += `\\fs${Math.round(Number(t.size))}`;
    if (t.color && /^#?[0-9a-fA-F]{6}$/.test(t.color)) tags += `\\c${abgr(t.color)}`;
    out.push(`Dialogue: 1,${assTime(t.start)},${assTime(t.end)},${style},,0,0,0,,{${tags}}${escAss(t.text)}`);
    void st;
  }
  return out.join('\n') + '\n';
}

module.exports = { escAss, assTime, srtTime, vttTime, parseSrt, parseVtt, toSrt, toVtt, wrapWords, reflowCues, buildCues, buildAss, CAPTION_STYLES, captionStyle };
