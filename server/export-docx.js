/*
 * TRAY Office · .docx 내보내기 (무의존성: zip.js + OOXML 직접 작성)
 *   - 제목 → Heading1.., 목록 → numbering, 표 → w:tbl(병합), 그림 → w:drawing
 *   - 목차 → TOC 필드(워드에서 F9 로 갱신), 쪽번호 → PAGE/NUMPAGES 필드
 *   - 차트·다이어그램 → PNG 이미지(캡처가 있으면) 또는 같은 데이터의 표로 대체 + 경고
 *   - 수식 → 텍스트 + 경고 (OMML 변환은 2차)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../engine/parser.js');
const DR = require('../engine/doc-render.js');
const docOps = require('./doc-ops.js');
const { zip } = require('./zip.js');
const ops = require('./ops.js');

const MM = 56.6929;                        // 1mm = 56.6929 twips
const tw = mm => Math.round(mm * MM);
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

// ───── 그림 크기 ─────
function imageSize(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2;
    while (p < buf.length - 9) {
      if (buf[p] !== 0xff) { p++; continue; }
      const m = buf[p + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { h: buf.readUInt16BE(p + 5), w: buf.readUInt16BE(p + 7) };
      }
      const len = buf.readUInt16BE(p + 2);
      p += 2 + len;
    }
  }
  return { w: 600, h: 400 };
}

// ───── 인라인 → runs ─────
function runsOf(node, ctx, rpr) {
  const out = [];
  const push = (text, props) => {
    if (text === '' || text == null) return;
    out.push({ t: String(text), r: Object.assign({}, rpr, props || {}) });
  };
  const walk = (n, props) => {
    if (n == null) return;
    if (n.type === 'text') return push(n.text.replace(/\s+/g, ' '), props);
    if (n.type !== 'el') return;
    const a = n.attrs || {};
    const kids = () => (n.children || []).forEach(c => walk(c, props));
    const kidsWith = st => (n.children || []).forEach(c => walk(c, st));
    switch (n.tag) {
      case 'b': case 'strong': return kidsWith(Object.assign({}, props, { b: true }));
      case 'i': case 'em': return kidsWith(Object.assign({}, props, { i: true }));
      case 'u': return kidsWith(Object.assign({}, props, { u: true }));
      case 's': return kidsWith(Object.assign({}, props, { strike: true }));
      case 'mark': return kidsWith(Object.assign({}, props, { highlight: 'yellow' }));
      case 'sup': return kidsWith(Object.assign({}, props, { vert: 'superscript' }));
      case 'sub': return kidsWith(Object.assign({}, props, { vert: 'subscript' }));
      case 'a': return kidsWith(Object.assign({}, props, { underlineLink: true }));
      case 'br': return push('\n', props);
      case 'span': return kids();
      case 'ins': return kidsWith(Object.assign({}, props, { color: '047857' }));
      case 'del': return kidsWith(Object.assign({}, props, { strike: true, color: 'B91C1C' }));
      case 'code': return push(P.textOf(n), Object.assign({}, props, { mono: true }));
      case 'math': return push(P.textOf(n).trim(), Object.assign({}, props, { i: true }));
      case 'fn': {
        const id = n._fn || ctx.nextFn();
        ctx.footnotes.push({ id, text: clean(P.textOf(n)) });
        out.push({ footnote: id });
        return;
      }
      case 'cite': { const i = ctx.analysis.byId.get(a.ref); return push(i && i.entry ? `[${i.entry.num}]` : '[?]', Object.assign({}, props, { color: '4F46E5' })); }
      case 'xref': { const i = ctx.analysis.byId.get(a.to); return push(i ? (i.num || i.label || a.to) : a.to, Object.assign({}, props, { b: true, color: '4F46E5' })); }
      case 'field': return push(a.value || (a.type === 'check' ? '☐' : '________'), props);
      case 'badge': return kids();
      case 'img': return push(`[그림: ${a.alt || a.src}]`, props);
      case 'v': return push(a['default'] || '', props);
      default: return kids();
    }
  };
  walk(node, {});
  return out;
}

function rPrXml(r) {
  if (!r) return '';
  const x = [];
  x.push('<w:rFonts w:ascii="' + (r.mono ? 'Consolas' : 'Malgun Gothic') + '" w:hAnsi="' + (r.mono ? 'Consolas' : 'Malgun Gothic') + '" w:eastAsia="맑은 고딕"/>');
  if (r.b) x.push('<w:b/><w:bCs/>');
  if (r.i) x.push('<w:i/><w:iCs/>');
  if (r.u) x.push('<w:u w:val="single"/>');
  if (r.strike) x.push('<w:strike/>');
  if (r.highlight) x.push(`<w:highlight w:val="${r.highlight}"/>`);
  if (r.vert) x.push(`<w:vertAlign w:val="${r.vert}"/>`);
  if (r.color) x.push(`<w:color w:val="${r.color}"/>`);
  if (r.size) x.push(`<w:sz w:val="${r.size}"/><w:szCs w:val="${r.size}"/>`);
  if (r.style) x.push(`<w:rStyle w:val="${r.style}"/>`);
  return x.length ? `<w:rPr>${x.join('')}</w:rPr>` : '';
}

function runsXml(runs, ctx) {
  let xml = '';
  for (const r of runs) {
    if (r.footnote != null) {
      xml += `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${r.footnote}"/></w:r>`;
      continue;
    }
    const parts = String(r.t).split('\n');
    parts.forEach((p, i) => {
      xml += `<w:r>${rPrXml(r.r)}` + (i ? '<w:br/>' : '') + `<w:t xml:space="preserve">${esc(p)}</w:t></w:r>`;
    });
  }
  return xml;
}

// ───── 문단 ─────
function pPrXml(o) {
  o = o || {};
  const x = [];
  if (o.style) x.push(`<w:pStyle w:val="${o.style}"/>`);
  if (o.keepNext) x.push('<w:keepNext/>');
  if (o.keepLines) x.push('<w:keepLines/>');
  if (o.pageBreakBefore) x.push('<w:pageBreakBefore/>');
  if (o.numId) x.push(`<w:numPr><w:ilvl w:val="${o.ilvl || 0}"/><w:numId w:val="${o.numId}"/></w:numPr>`);
  if (o.spacing) x.push(`<w:spacing w:before="${o.spacing[0]}" w:after="${o.spacing[1]}" w:line="${o.spacing[2]}" w:lineRule="auto"/>`);
  if (o.indentLeft) x.push(`<w:ind w:left="${o.indentLeft}" w:firstLine="${o.indentFirst || 0}"/>`);
  if (o.jc) x.push(`<w:jc w:val="${o.jc}"/>`);
  if (o.outline) x.push(`<w:outlineLvl w:val="${o.outline}"/>`);
  if (o.borders) x.push(o.borders);
  return x.length ? `<w:pPr>${x.join('')}</w:pPr>` : '';
}
function paraXml(runs, o, ctx) {
  return `<w:p>${pPrXml(o)}${runsXml(runs, ctx)}</w:p>`;
}

// ───── 표 ─────
function tableXml(node, ctx, contentTw) {
  const a = node.attrs || {};
  const rows = P.descendants(node, 'tr');
  if (!rows.length) return '';
  const first = rows[0];
  const ncols = Math.max(1, P.els(first, 'th').length + P.els(first, 'td').length);
  const widths = a.widths ? String(a.widths).split(',').map(x => parseFloat(x) || 0) : null;
  const total = contentTw;
  const colW = widths && widths.length === ncols
    ? widths.map(w => Math.max(600, Math.round(total * w / widths.reduce((s, x) => s + x, 0))))
    : Array(ncols).fill(Math.round(total / ncols));

  let xml = '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/>'
    + '<w:tblBorders>'
    + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join('')
    + '</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>';
  xml += '<w:tblGrid>' + colW.map(w => `<w:gridCol w:w="${w}"/>`).join('') + '</w:tblGrid>';
  let heading = a.head !== 'false';
  rows.forEach((tr, ri) => {
    const cells = P.els(tr, 'th').concat(P.els(tr, 'td'));
    const isHead = cells.length && cells.every(c => c.tag === 'th') && heading;
    xml += '<w:tr>' + (isHead ? '<w:trPr><w:tblHeader/></w:trPr>' : '');
    cells.forEach((c, ci) => {
      const span = parseInt(c.attrs.colspan) || 1;
      const vmerge = parseInt(c.attrs.rowspan) || 1;
      const w = colW.slice(ci, ci + span).reduce((s, x) => s + x, 0) || colW[0];
      xml += '<w:tc><w:tcPr>' + `<w:tcW w:w="${w}" w:type="dxa"/>`
        + (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '')
        + (vmerge > 1 ? '<w:vMerge w:val="restart"/>' : '')
        + (isHead ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F7"/>' : '')
        + '</w:tcPr>';
      const runs = runsOf(c, ctx, { b: isHead || undefined, jcCenter: isHead });
      const txt = runs.length ? runs : [{ t: '', r: {} }];
      xml += `<w:p>${pPrXml({ jc: isHead ? 'center' : (c.attrs.align === 'right' ? 'right' : undefined), spacing: [0, 0, 288] })}${runsXml(txt, ctx)}</w:p>`;
      xml += '</w:tc>';
    });
    xml += '</w:tr>';
    if (isHead) heading = false;
  });
  xml += '</w:tbl>';
  // 표는 문단 사이가 벌어지지 않도록 뒤에 빈 문단
  xml += '<w:p>' + pPrXml({ spacing: [0, 120, 240] }) + '</w:p>';
  return xml;
}

// ───── 그림 ─────
function drawingXml(rid, id, cx, cy, name) {
  return `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="80" w:after="80" w:line="240" w:lineRule="auto"/></w:pPr>`
    + '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
    + `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="${esc(name)}"/>`
    + '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>'
    + '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${esc(name)}"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
    + '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}

// ───── 본문 ─────
function buildDocument(model, opts) {
  const ctx = {
    analysis: model.analysis, footnotes: [], nextFn: (() => { let n = 0; return () => ++n; })(),
    media: [], rels: [], nextRid: 10, images: opts.images || {}, warnings: opts.warnings,
  };
  const settings = model.settings;
  const paperW = settings.paper.w, paperH = settings.paper.h;
  const contentWmm = (settings.orient === 'landscape' ? paperH : paperW) - settings.margin.left - settings.margin.right;
  const contentTw = tw(contentWmm);
  const out = [];
  const blocks = DR.collectBlocks(model).filter(b => b.kind !== 'pagebreak');
  let started = false;

  const addImage = (srcOrKey, blockIndex) => {
    // 1) 캡처된 PNG (차트·다이어그램), 2) 파일 이미지
    const cap = ctx.images[blockIndex];
    let buf = null, ext = 'png', name = `image${ctx.media.length + 1}.png`;
    if (cap && cap.buffer) { buf = cap.buffer; ext = cap.ext || 'png'; name = `image${ctx.media.length + 1}.${ext}`; }
    else if (srcOrKey) {
      const p = opts.resolveFile ? opts.resolveFile(srcOrKey) : null;
      if (p && fs.existsSync(p)) {
        buf = fs.readFileSync(p);
        ext = (path.extname(p).slice(1) || 'png').toLowerCase().replace('jpeg', 'jpg');
        name = `image${ctx.media.length + 1}.${ext}`;
      }
    }
    if (!buf) return null;
    const rid = 'rId' + ctx.nextRid++;
    ctx.media.push({ name, buf, ext });
    ctx.rels.push({ id: rid, type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', target: 'media/' + name });
    const size = imageSize(buf);
    const maxW = contentWmm * 3.78;                       // px 기준
    let wpx = size.w, hpx = size.h;
    if (wpx > maxW) { hpx = hpx * maxW / wpx; wpx = maxW; }
    const cx = Math.round(wpx * 9525), cy = Math.round(hpx * 9525);   // px → EMU
    return drawingXml(rid, ctx.media.length, cx, cy, name);
  };

  blocks.forEach((b) => {
    const bi = (b.index != null ? b.index : blocks.indexOf(b));
    const n = b.node, a = (n && n.attrs) || {};
    const pageBreak = (kind) => { if (started) out.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'); started = true; };
    switch (b.kind) {
      case 'cover': {
        out.push(`<w:p>${pPrXml({ spacing: [0, 480, 360] })}<w:r>${rPrXml({ size: 56, b: true })}<w:t>${esc(a.title || settings.title || '')}</w:t></w:r></w:p>`);
        if (a.subtitle || settings.subtitle) out.push(`<w:p>${pPrXml({ spacing: [0, 240, 360] })}<w:r>${rPrXml({ size: 30, color: '666677' })}<w:t>${esc(a.subtitle || settings.subtitle)}</w:t></w:r></w:p>`);
        if (a.org) out.push(`<w:p>${pPrXml({ spacing: [0, 120, 360] })}<w:r>${rPrXml({ size: 24, color: '666677' })}<w:t>${esc(a.org)}</w:t></w:r></w:p>`);
        const meta = [];
        if (a.author || settings.author) meta.push('작성자: ' + (a.author || settings.author));
        if (a.date || settings.date) meta.push('날짜: ' + (a.date || settings.date));
        if (meta.length) out.push(`<w:p>${pPrXml({ spacing: [240, 0, 300] })}<w:r>${rPrXml({ size: 21, color: '666677' })}<w:t>${esc(meta.join('   '))}</w:t></w:r></w:p>`);
        started = true;
        pageBreak();
        break;
      }
      case 'toc-title': {
        out.push(`<w:p>${pPrXml({ style: 'Heading1', pageBreakBefore: started ? true : undefined, keepNext: true })}<w:r><w:t>${esc(a.title || '목차')}</w:t></w:r></w:p>`);
        out.push('<w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r>'
          + '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r>'
          + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
          + '<w:r><w:rPr><w:color w:val="888888"/></w:rPr><w:t>목차는 Word에서 열고 F9(업데이트)를 누르면 채워집니다.</w:t></w:r>'
          + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>');
        started = true;
        break;
      }
      case 'toc-entry': break;
      case 'h': {
        const lv = +(/^h([1-6])$/.exec(n.tag) || [0, 1])[1];
        const style = lv <= 3 ? 'Heading' + lv : 'Heading3';
        const runs = [];
        if (n._num) runs.push({ t: n._num + ' ', r: { color: '4F46E5', b: true } });
        runs.push(...runsOf(n, ctx, {}));
        out.push(paraXml(runs, { style, keepNext: true, outline: lv - 1 }, ctx));
        started = true;
        break;
      }
      case 'appendix-head': {
        const e = model.analysis.headings.find(x => x.node === n);
        out.push(paraXml([{ t: (e ? e.num + ' ' : '') + (e ? e.title : (a.title || '부록')), r: {} }], { style: 'Heading1', keepNext: true }, ctx));
        break;
      }
      case 'p': {
        const runs = n.type === 'text' ? [{ t: clean(n.text), r: {} }] : runsOf(n, ctx, {});
        if (!runs.length) break;
        out.push(paraXml(runs, { style: 'BodyText', jc: 'both', spacing: [0, 120, 360], indentLeft: a.indent ? tw(parseFloat(a.indent) || 0) : undefined }, ctx));
        started = true;
        break;
      }
      case 'list': {
        const numId = n.tag === 'ol' ? 2 : 1;
        const walk = (ln, lvl) => {
          P.els(ln, 'li').forEach(li => {
            const kids = (li.children || []).filter(c => !(c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol')));
            const runs = [];
            kids.forEach(c => runs.push(...runsOf(c, ctx, {})));
            out.push(paraXml(runs.length ? runs : [{ t: '', r: {} }], { style: 'ListParagraph', numId, ilvl: Math.min(2, lvl), spacing: [0, 60, 336] }, ctx));
            (li.children || []).forEach(c => { if (c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol')) walk(c, lvl + 1); });
          });
        };
        walk(n, 0);
        started = true;
        break;
      }
      case 'quote': {
        const runs = runsOf(n, ctx, { i: true, color: '555566' });
        if (a.by) runs.push({ t: '  — ' + a.by, r: { i: true, color: '777788' } });
        out.push(paraXml(runs, { style: 'BodyText', indentLeft: 480, borders: '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="4F46E5"/></w:pBdr>' }, ctx));
        break;
      }
      case 'img': {
        const x = addImage(a.src, bi);
        if (x) out.push(x);
        else if (ctx.warnings) ctx.warnings.push(`그림 파일을 찾지 못했습니다: ${a.src}`);
        if (a.caption) out.push(paraXml([{ t: (n._num ? n._num + '. ' : '') + a.caption, r: { size: 18, color: '666677' } }], { jc: 'center', spacing: [0, 160, 240] }, ctx));
        break;
      }
      case 'figure': {
        const img = P.els(n, 'img')[0];
        const x = img ? addImage(img.attrs.src, bi) : null;
        if (img && !x && ctx.warnings) ctx.warnings.push(`그림 파일을 찾지 못했습니다: ${img.attrs.src}`);
        if (x) out.push(x);
        const cap = a.caption || clean(P.textOf(P.els(n, 'figcaption')[0] || {}));
        if (cap) out.push(paraXml([{ t: (n._num ? n._num + '. ' : '') + cap, r: { size: 18, color: '666677' } }], { jc: 'center', spacing: [0, 160, 240] }, ctx));
        break;
      }
      case 'table': {
        if (a.caption) out.push(paraXml([{ t: (n._num ? n._num + '. ' : '') + a.caption, r: { b: true, size: 19 } }], { spacing: [120, 60, 276] }, ctx));
        out.push(tableXml(n, ctx, contentTw));
        started = true;
        break;
      }
      case 'chart': {
        const x = addImage(null, bi);
        if (x) out.push(x);
        else {
          if (ctx.warnings) ctx.warnings.push(`차트(${a.title || '제목 없음'})는 docx에서 그림으로 변환하지 못해 데이터 표로 대체했습니다. PDF로 내보내면 그림 그대로 남습니다.`);
          const labels = (a.labels || '').split(',').map(s => s.trim()).filter(Boolean);
          const vals = (a.values || '').split(',').map(s => s.trim()).filter(Boolean);
          out.push('<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>'
            + `<w:gridCol w:w="${Math.round(contentTw / Math.max(2, labels.length + 1))}"/><w:gridCol w:w="${Math.round(contentTw / Math.max(2, labels.length + 1)) * Math.max(1, labels.length)}"/></w:tblGrid>`
            + '<w:tr><w:tc><w:p><w:r><w:t>구분</w:t></w:r></w:p></w:tc>' + labels.map(l => `<w:tc><w:p><w:r><w:t>${esc(l)}</w:t></w:r></w:p></w:tc>`).join('') + '</w:tr>'
            + `<w:tr><w:tc><w:p><w:r><w:t>${esc(a.name || '값')}</w:t></w:r></w:p></w:tc>` + vals.map(v => `<w:tc><w:p><w:r><w:t>${esc(v)}</w:t></w:r></w:p></w:tc>`).join('') + '</w:tr></w:tbl><w:p/>');
        }
        if (a.caption) out.push(paraXml([{ t: (n._num ? n._num + '. ' : '') + a.caption, r: { size: 18, color: '666677' } }], { jc: 'center', spacing: [0, 160, 240] }, ctx));
        break;
      }
      case 'diagram': {
        const x = addImage(null, bi);
        if (x) out.push(x);
        else {
          if (ctx.warnings) ctx.warnings.push(`다이어그램(${a.caption || '제목 없음'})은 docx에서 그림으로 변환하지 못해 텍스트로 대체했습니다.`);
          const lines = a.flow ? [String(a.flow)] : P.descendants(n).filter(x2 => ['node', 'event', 'person'].includes(x2.tag)).map(x2 => x2.attrs.title || x2.attrs.name || x2.attrs.label || clean(P.textOf(x2)));
          lines.forEach(l => out.push(paraXml([{ t: '• ' + l, r: {} }], { style: 'BodyText', indentLeft: 300, spacing: [0, 40, 300] }, ctx)));
        }
        if (a.caption) out.push(paraXml([{ t: (n._num ? n._num + '. ' : '') + a.caption, r: { size: 18, color: '666677' } }], { jc: 'center', spacing: [0, 160, 240] }, ctx));
        break;
      }
      case 'math': {
        const tex = P.textOf(n).trim();
        out.push(paraXml([{ t: tex, r: { i: true, mono: true, size: 20 } }], { jc: 'center', spacing: [120, 120, 300] }, ctx));
        if (ctx.warnings) ctx.warnings.push('수식은 docx에서 OMML이 아니라 TeX 텍스트로 들어갔습니다. (2차 개선 예정)');
        break;
      }
      case 'code': {
        if (a.caption) out.push(paraXml([{ t: (n._num ? n._num + '. ' : '') + a.caption, r: { b: true, size: 19 } }], { spacing: [120, 60, 276] }, ctx));
        const lines = String(P.textOf(n)).replace(/^\n+|\s+$/g, '').split('\n');
        lines.forEach(l => out.push(paraXml([{ t: l || ' ', r: { mono: true, size: 18 } }], { style: 'CodeBlock', spacing: [0, 0, 240] }, ctx)));
        break;
      }
      case 'callout': {
        const t = { info: '안내', warn: '주의', tip: '팁', danger: '위험', success: '확인' }[a.type || 'info'];
        out.push(paraXml([{ t: '[' + (a.title || t) + '] ', r: { b: true, color: { info: '1D4ED8', warn: 'B45309', tip: '047857', danger: 'B91C1C', success: '047857' }[a.type || 'info'] } }, ...runsOf(n, ctx, {})], { style: 'BodyText', indentLeft: 240, spacing: [80, 160, 336], borders: '<w:pBdr><w:left w:val="single" w:sz="18" w:space="6" w:color="D0D0DA"/></w:pBdr>' }, ctx));
        break;
      }
      case 'stat': out.push(paraXml([{ t: `${a.prefix || ''}${a.value}${a.unit || ''} ${a.label || ''}`, r: { b: true, size: 28, color: '4F46E5' } }], { spacing: [60, 120, 300] }, ctx)); break;
      case 'keywords': out.push(paraXml([{ t: '주제어: ', r: { b: true } }, ...runsOf(n, ctx, {})], { style: 'BodyText', spacing: [0, 160, 300] }, ctx)); break;
      case 'abstract-head': {
        out.push(paraXml([{ t: (a.title || '초록'), r: {} }], { style: 'Heading2', keepNext: true }, ctx));
        break;
      }
      case 'bibliography': {
        out.push(paraXml([{ t: a.title || '참고문헌', r: {} }], { style: 'Heading1', keepNext: true }, ctx));
        model.analysis.refs.forEach(r => out.push(paraXml([{ t: `[${r.num}] ${r.text}`, r: { size: 19 } }], { style: 'BodyText', indentLeft: 400, spacing: [0, 60, 300] }, ctx)));
        break;
      }
      case 'sheet': {
        out.push(paraXml([{ t: '(코셀 미구현: 표로 직접 작성하세요.)', r: { color: 'B45309' } }], { style: 'BodyText' }, ctx));
        if (ctx.warnings) ctx.warnings.push('<sheet>(코셀 연동)은 아직 구현되지 않아 docx에서 빈 안내문으로 들어갔습니다.');
        break;
      }
      case 'field': out.push(paraXml([{ t: a.label ? a.label + ': ' : '', r: {} }, { t: a.value || '________', r: {} }], { style: 'BodyText' }, ctx)); break;
      case 'hr': out.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr></w:pPr></w:p>'); break;
      case 'spacer': out.push(paraXml([{ t: ' ', r: {} }], { spacing: [0, 0, 240] }, ctx)); break;
      case 'columns': {
        P.els(n, 'col').forEach(col => {
          col.children.forEach(c => { if (c.type === 'el') out.push(paraXml(runsOf(c, ctx, {}), { style: 'BodyText' }, ctx)); });
        });
        break;
      }
      default: {
        const runs = n ? runsOf(n, ctx, {}) : [];
        if (runs.length) out.push(paraXml(runs, { style: 'BodyText' }, ctx));
      }
    }
  });

  // 각주 정의를 본문 순서에 맞춰 id 재부여
  // (runsOf 가 ctx.nextFn 으로 번호를 매기고, analyze 의 _fn 과 다를 수 있어 매핑합니다)
  const fnById = new Map();
  ctx.footnotes.forEach(f => fnById.set(f.id, f));

  const orient = settings.orient === 'landscape';
  const pw = orient ? paperH : paperW, ph = orient ? paperW : paperH;
  const sectPr = '<w:sectPr>'
    + (opts.header ? '<w:headerReference w:type="default" r:id="rIdHeader1"/>' : '')
    + (opts.footer ? '<w:footerReference w:type="default" r:id="rIdFooter1"/>' : '')
    + `<w:pgSz w:w="${tw(pw)}" w:h="${tw(ph)}"/>`
    + `<w:pgMar w:top="${tw(settings.margin.top)}" w:right="${tw(settings.margin.right)}" w:bottom="${tw(settings.margin.bottom)}" w:left="${tw(settings.margin.left)}" w:header="720" w:footer="720" w:gutter="0"/>`
    + '<w:cols w:space="425"/><w:docGrid w:linePitch="360"/></w:sectPr>';
  return { body: out.join(''), sectPr, ctx, fnById };
}

// ───── 고정 파트 ─────
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';

function stylesXml() {
  const h = (id, size, before, after, outline) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:qFormat/>`
    + `<w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="${after}" w:line="300" w:lineRule="auto"/><w:outlineLvl w:val="${outline}"/></w:pPr>`
    + `<w:rPr><w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/><w:color w:val="111122"/></w:rPr></w:style>`;
  return XML_DECL + `<w:styles ${NS}>`
    + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Malgun Gothic" w:hAnsi="Malgun Gothic" w:eastAsia="맑은 고딕" w:cs="Malgun Gothic"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="ko-KR" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault>'
    + '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr>'
    + '<w:rPr><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="BodyText"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F4F5F9"/><w:spacing w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="맑은 고딕"/><w:sz w:val="18"/></w:rPr></w:style>'
    + h('Heading1', 36, 320, 200, 0) + h('Heading2', 28, 240, 140, 1) + h('Heading3', 24, 200, 120, 2)
    + '<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="18"/></w:rPr></w:style>'
    + '<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>'
    + '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>'
    + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join('')
    + '</w:tblBorders></w:tblPr></w:style>'
    + '</w:styles>';
}

function numberingXml() {
  const bullets = ['•', '◦', '▪'];
  const abs = (id, ordered) => `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>`
    + [0, 1, 2].map(l => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? (l === 0 ? 'decimal' : l === 1 ? 'lowerLetter' : 'decimal') : 'bullet'}"/>`
      + `<w:lvlText w:val="${ordered ? (l === 0 ? '%1.' : l === 1 ? '%2)' : '%3)') : bullets[l]}"/><w:lvlJc w:val="left"/>`
      + `<w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')
    + '</w:abstractNum>';
  return XML_DECL + `<w:numbering ${NS}>`
    + '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>'
    + [0, 1, 2].map(l => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${bullets[l]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')
    + '</w:abstractNum>'
    + abs(1, true)
    + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
    + '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>'
    + '</w:numbering>';
}

function footnotesXml(footnotes) {
  return XML_DECL + `<w:footnotes ${NS}>`
    + '<w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote>'
    + '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
    + footnotes.map(f => `<w:footnote w:id="${f.id}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr>`
      + '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>'
      + `<w:r><w:t xml:space="preserve"> ${esc(f.text)}</w:t></w:r></w:p></w:footnote>`).join('')
    + '</w:footnotes>';
}

function headerXml(text) {
  return XML_DECL + `<w:hdr ${NS}><w:p><w:pPr><w:jc w:val="right"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="DADAE2"/></w:pBdr></w:pPr>`
    + `<w:r><w:rPr><w:sz w:val="17"/><w:color w:val="777788"/></w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p></w:hdr>`;
}
function footerXml(text) {
  const hasPage = /\{page\}|\{pages\}/.test(text || '');
  const content = (text || '').replace(/\{page\}/g, '\u0001').replace(/\{pages\}/g, '\u0002');
  const runs = [];
  content.split(/(\u0001|\u0002)/).forEach(part => {
    if (part === '\u0001') runs.push('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>');
    else if (part === '\u0002') runs.push('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>');
    else if (part) runs.push(`<w:r><w:rPr><w:sz w:val="17"/><w:color w:val="777788"/></w:rPr><w:t xml:space="preserve">${esc(part)}</w:t></w:r>`);
  });
  return XML_DECL + `<w:ftr ${NS}><w:p><w:pPr><w:jc w:val="center"/><w:pBdr><w:top w:val="single" w:sz="4" w:space="1" w:color="DADAE2"/></w:pBdr></w:pPr>${runs.join('')}</w:p></w:ftr>`;
}

// ───── 내보내기 ─────
function exportDocx(ws, name, out, opts) {
  opts = opts || {};
  const d = docOps.readDoc(ws, name);
  const model = docOps.buildModel(ws, d.source);
  const warnings = [];
  const hfText = w => { const node = model.hf[w]; return node ? clean(P.textOf(node)) : ''; };
  const headerText = hfText('header'), footerText = hfText('footer');
  const built = buildDocument(model, {
    images: opts.images || {},
    warnings,
    resolveFile: rel => { const p = ws.resolveInside(rel); return p && fs.existsSync(p) ? p : null; },
    header: !!headerText, footer: !!footerText,
  });
  const ctx = built.ctx;

  const parts = [];
  parts.push({ name: '[Content_Types].xml', data: XML_DECL + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
    + '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
    + '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>'
    + (headerText ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : '')
    + (footerText ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : '')
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '</Types>' });
  parts.push({ name: '_rels/.rels', data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
    + '</Relationships>' });
  parts.push({ name: 'docProps/core.xml', data: XML_DECL + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + `<dc:title>${esc(model.settings.title || d.name)}</dc:title><dc:creator>${esc(model.settings.author || '')}</dc:creator>`
    + `<cp:lastModifiedBy>${esc(model.settings.author || '')}</cp:lastModifiedBy>`
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString()}</dcterms:created>`
    + `<dcterms:modified xsi:type="dcterms:W3CDTF">${new Date().toISOString()}</dcterms:modified>`
    + '</cp:coreProperties>' });
  parts.push({ name: 'docProps/app.xml', data: XML_DECL + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>TRAY Office 코글</Application><AppVersion>1.0</AppVersion></Properties>' });
  parts.push({ name: 'word/settings.xml', data: XML_DECL + `<w:settings ${NS}><w:zoom w:percent="100"/><w:updateFields w:val="true"/><w:defaultTabStop w:val="720"/></w:settings>` });
  parts.push({ name: 'word/styles.xml', data: stylesXml() });
  parts.push({ name: 'word/numbering.xml', data: numberingXml() });
  parts.push({ name: 'word/footnotes.xml', data: footnotesXml(ctx.footnotes) });

  const rels = [
    { id: 'rId1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', target: 'styles.xml' },
    { id: 'rId2', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering', target: 'numbering.xml' },
    { id: 'rId3', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings', target: 'settings.xml' },
    { id: 'rId4', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes', target: 'footnotes.xml' },
  ];
  if (headerText) {
    parts.push({ name: 'word/header1.xml', data: headerXml(headerText.replace(/\{title\}/g, model.settings.title || '').replace(/\{author\}/g, model.settings.author || '')) });
    rels.push({ id: 'rIdHeader1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header', target: 'header1.xml' });
  }
  if (footerText) {
    parts.push({ name: 'word/footer1.xml', data: footerXml(footerText) });
    rels.push({ id: 'rIdFooter1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer', target: 'footer1.xml' });
  }
  ctx.rels.forEach(r => rels.push({ id: r.id, type: r.type, target: r.target, external: false }));
  parts.push({ name: 'word/_rels/document.xml.rels', data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + rels.map(r => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"/>`).join('') + '</Relationships>' });
  ctx.media.forEach(m => parts.push({ name: 'word/media/' + m.name, data: m.buf }));

  const docXml = XML_DECL + `<w:document ${NS}><w:body>${built.body}${built.sectPr}</w:body></w:document>`;
  parts.push({ name: 'word/document.xml', data: docXml });

  const buf = zip(parts);
  const file = out ? path.resolve(String(out)) : path.join(exportDir(ws), d.name + '.docx');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return {
    ok: true, format: 'docx', file, bytes: buf.length,
    parts: parts.map(p => p.name), media: ctx.media.length, footnotes: ctx.footnotes.length,
    warnings: [...warnings, ...model.diagnostics.filter(x => x.level === 'error').map(x => `줄 ${x.line}: ${x.message}`)],
  };
}

function exportDir(ws) {
  const dir = path.join(ws.root, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = { exportDocx };
