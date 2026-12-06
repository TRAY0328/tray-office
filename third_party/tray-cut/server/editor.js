'use strict';
/**
 * 편집 UI 가 쓰는 모델(계약). 각 항목은 소스에서 차지하는 위치(span)와
 * 속성 값 위치(attrSpans)를 함께 준다 → UI 가 정확히 그 부분만 패치하고 /save 로 보낸다.
 *   span: { line(1-based), start(0-based, 줄 안), end }           (여러 줄이면 endLine/endCol 추가)
 *   attrSpans[name]: 속성 "값"의 위치
 */
const path = require('path');
const P = require('../engine/parser');

function lineStarts(src) {
  const s = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) s.push(i + 1);
  return s;
}
function locate(starts, off) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
  return { line: lo + 1, col: off - starts[lo] };
}
function spanOf(starts, start, end) {
  const a = locate(starts, start), b = locate(starts, end);
  const s = { line: a.line, start: a.col, end: a.col + (end - start) };
  if (b.line !== a.line) { s.endLine = b.line; s.endCol = b.col; s.end = undefined; }
  return s;
}

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const baseName = p => String(p || '').split(/[\\/]/).pop();

/**
 * 트랙 안에서 항목 사이에 넣을 들여쓰기.
 * 항목이 자기 줄에서 시작하면 그 줄의 앞 공백 그대로.
 * 트랙 한 줄에 항목이 붙어 있으면(인라인 트랙) 줄 앞 공백 + 2칸 —
 * 예전에는 이 경우 줄 시작부터 항목 앞까지(트랙 여는 태그 포함)를 돌려줘서
 * 분할·삽입 패치가 트랙 내용을 통째로 복제했다(분할 409 의 원인).
 */
function childIndent(src, el) {
  let i = el.start; while (i > 0 && src[i - 1] !== '\n') i--;
  const pre = src.slice(i, el.start);
  if (/^[ \t]*$/.test(pre)) return pre;
  return (/^[ \t]*/.exec(pre)[0]) + '  ';
}

function itemLabel(it) {
  switch (it.kind) {
    case 'clip': return it.say ? `“${it.say}”` : (it.src || 'clip');
    case 'title': return it.text || '제목';
    case 'scene': return baseName(it.src) || '장면';
    case 'chart': return `${it.attrs.type || 'bar'} 차트`;
    case 'slides': return `슬라이드 ${it.attrs.count || ''}`.trim();
    case 'watermark': return baseName(it.src) || '워터마크';
    case 'audio': case 'sfx': return baseName(it.src) || it.kind;
    case 'gap': return '빈 구간';
    case 'transition': return it.ttype || 'transition';
    default: return it.kind;
  }
}

/**
 * src + model(+resolve 결과) → UI 모델
 */
function buildEditorModel(src, model, { resolved, probes, name } = {}) {
  const starts = lineStarts(src);
  const fps = model.fps;
  const root = P.parse(src);
  const cut = P.elements(root).find(e => e.name === 'cut');
  const vTrack = model.tracks.find(t => t.type === 'video');

  // 비디오 트랙: 세그먼트(해석 결과)를 항목에 매단다
  const segByClip = new Map(); // item.index -> [{startF,durF,inF,outF}]
  let transBySeg = new Map();
  if (resolved) {
    const segs = resolved.segments || [];
    model.tracks.filter(t => t.type === 'video').forEach(tr => {
      tr.items.filter(i => i.kind === 'clip').forEach(it => {
        const list = segs.filter(s => s.clipIndex === it.clipIndex && s.src === it.src && s.line === it.line);
        if (list.length) segByClip.set(it.index, list);
      });
    });
    (resolved.transitions || []).forEach((t, i) => { if (t) transBySeg.set(i, t); });
  }

  const tracks = model.tracks.map(tr => {
    const tn = tr.line;
    // 노드 다시 찾기(줄 번호 + 시작 위치는 모델에 없으므로 파서로 재탐색)
    const trackNode = P.find(cut, 'track').find(t => P.attr(t, 'id') === tr.id);
    const items = [];
    let cursorF = 0;
    for (const it of tr.items) {
      const node = P.elements(trackNode)[it.index];
      if (!node) continue;
      const attrs = {};
      const attrSpans = {};
      for (const a of node.attrs) {
        attrs[a.name] = a.value;
        attrSpans[a.name] = spanOf(starts, a.valStart !== undefined ? a.valStart : a.start, a.valEnd !== undefined ? a.valEnd : a.end);
      }
      let startF, durF, srcIn;
      if (it.kind === 'clip' && tr.type === 'video') {
        const segs = segByClip.get(it.index);
        if (segs && segs.length) { startF = segs[0].startF; durF = segs[segs.length - 1].startF + segs[segs.length - 1].durF - startF; srcIn = segs[0].inF; }
        else { startF = cursorF; durF = Math.max(0, (it.outF !== undefined ? it.outF : 0) - (it.inF !== undefined ? it.inF : 0)); srcIn = it.inF || 0; }
        cursorF = startF + durF;
      } else if (it.kind === 'gap') {
        startF = cursorF; durF = it.durF || 0; cursorF += durF;
      } else if (it.kind === 'transition') {
        const prev = items.filter(x => ['clip', 'gap'].includes(x.kind)).pop();
        startF = Math.max(0, Math.round((prev ? prev.start + prev.dur : 0) * fps) - (it.durF || 0));
        durF = it.durF || 0;
      } else {
        startF = it.atF || 0;
        if (it.kind === 'audio' || it.kind === 'sfx' || it.kind === 'clip') {
          if (it.inF !== undefined && it.outF !== undefined) durF = Math.max(0, (it.outF - it.inF) / (it.speed || 1));
          else durF = (it.outF !== undefined ? it.outF : (resolved ? resolved.durationF : 0)) - (it.inF || 0);
          srcIn = it.inF || 0;
        } else if (it.durF !== undefined) durF = it.durF;
        else durF = Math.max(0, (resolved ? resolved.durationF : 0) - startF);
        if (it.kind === 'watermark' && it.durF === undefined) durF = Math.max(0, (resolved ? resolved.durationF : 0) - startF);
      }
      const textKids = node.children.filter(c => c.type === 'text');
      items.push({
        id: it.id || `${tr.id}-${it.index}`,
        uid: `${tr.id}:${it.index}`,
        trackId: tr.id, index: it.index,
        kind: it.kind === 'gap' ? 'gap' : it.kind,
        src: it.src, label: itemLabel(it),
        start: startF / fps, dur: (durF || 0) / fps, srcIn: (srcIn || 0) / fps,
        line: node.line,
        attrs,
        span: spanOf(starts, node.start, node.end),
        openSpan: spanOf(starts, node.openEnd - (node.selfClosing ? 2 : 1), node.openEnd - (node.selfClosing ? 2 : 1)),
        textSpan: textKids.length ? spanOf(starts, textKids[0].start, textKids[textKids.length - 1].end) : null,
        attrSpans,
        text: it.text
      });
    }
    const openTagSpan = spanOf(starts, trackNode.closeStart, trackNode.closeStart);
    const lastEl = P.elements(trackNode).pop();
    return {
      id: tr.id, type: tr.type, label: tr.label || tr.id, muted: !!tr.muted, locked: !!tr.locked, hidden: !!tr.hidden,
      line: tn, items,
      bodySpan: openTagSpan, // 닫는 태그 바로 앞 = 새 항목 삽입 위치
      indent: lastEl ? childIndent(src, lastEl) : '      '
    };
  });

  const markers = [];
  for (const n of model.notes) if (n.atF !== undefined) markers.push({ id: n.id, at: n.atF / fps, text: n.text, status: n.status, by: n.by, line: n.line, span: spanOf(starts, (P.find(cut, 'note').find(x => P.attr(x, 'id') === n.id) || { start: 0, end: 0 }).start, (P.find(cut, 'note').find(x => P.attr(x, 'id') === n.id) || { start: 0, end: 0 }).end) });

  const media = Object.values(model.media).map(m => {
    const pr = probes && probes[m.id];
    return { id: m.id, src: m.src, line: m.line, duration: pr ? pr.duration : null, hasVideo: pr ? !!pr.hasVideo : null, hasAudio: pr ? !!pr.hasAudio : null, width: pr && pr.width, height: pr && pr.height };
  });

  const outputNodes = P.find(cut, 'output');
  const outputs = model.outputs.map((o, i) => {
    const n = outputNodes[i]; const attrSpans = {}; let span = null, openSpan = null;
    if (n) { span = spanOf(starts, n.start, n.end); openSpan = spanOf(starts, n.openEnd - 1, n.openEnd - 1); for (const a of n.attrs) attrSpans[a.name] = spanOf(starts, a.valStart !== undefined ? a.valStart : a.start, a.valEnd !== undefined ? a.valEnd : a.end); }
    return { id: o.id, file: o.file, preset: o.preset, range: o.range, reframe: o.reframe, line: o.line, codec: o.codec, crf: o.crf, bitrate: o.bitrate, quality: o.quality, profile: o.profile, span, openSpan, attrSpans };
  });
  const lang = model.lang;
  const cutSpans = { span: spanOf(starts, cut.start, cut.end), attrSpans: {} };
  for (const a of cut.attrs) cutSpans.attrSpans[a.name] = spanOf(starts, a.valStart !== undefined ? a.valStart : a.start, a.valEnd !== undefined ? a.valEnd : a.end);
  const capNode = P.find(cut, 'captions')[0];
  if (capNode) {
    cutSpans.captions = { span: spanOf(starts, capNode.start, capNode.end), attrSpans: {} };
    for (const a of capNode.attrs) cutSpans.captions.attrSpans[a.name] = spanOf(starts, a.valStart !== undefined ? a.valStart : a.start, a.valEnd !== undefined ? a.valEnd : a.end);
  }
  return {
    name: name || model.title,
    fps, size: { w: model.width, h: model.height },
    duration: resolved ? resolved.durationF / fps : 0,
    durationF: resolved ? resolved.durationF : 0,
    preset: model.preset, lang,
    title: model.title,
    tracks, markers,
    project: cutSpans,
    notes: model.notes.map(n => ({ id: n.id, at: n.atF !== undefined ? n.atF / fps : null, text: n.text, status: n.status, by: n.by, line: n.line })),
    captions: model.captions ? { from: model.captions.from, style: model.captions.style, line: model.captions.line } : null,
    media,
    outputs,
    fx: Object.fromEntries(Object.entries(model.fx).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([kk]) => !kk.startsWith('_')))])),
    hasVideoTrack: !!vTrack
  };
}

module.exports = { buildEditorModel, spanOf, lineStarts, locate, itemLabel };
