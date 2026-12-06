/*
 * TRAY Office · .hwpx 내보내기 (OWPML / 개방형 한글 문서)
 *   - mimetype(압축 없이 첫 엔트리) · version.xml · META-INF/container.xml
 *     · Contents/content.hpf · Contents/header.xml · Contents/section0.xml · BinData/*
 *   - 문단 hp:p / run hp:run / 글자 hp:t, 표 hp:tbl, 그림 hp:pic
 *   ※ 이 환경에는 한글 프로그램이 없어 "실제로 열리는지"는 검증할 수 없습니다.
 *     구조(XML·필수 파트·mimetype 규칙)만 검증하고, 사용자 PC에서 확인하도록 안내합니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../engine/parser.js');
const DR = require('../engine/doc-render.js');
const docOps = require('./doc-ops.js');
const { zip } = require('./zip.js');

const HWP = 7200 / 25.4;                     // mm → HWPUNIT
const hu = mm => Math.round(mm * HWP);
const HS = 'http://www.hancom.co.kr/hwpml/2011/section';
const HP = 'http://www.hancom.co.kr/hwpml/2011/paragraph';
const HH = 'http://www.hancom.co.kr/hwpml/2011/head';
const HC = 'http://www.hancom.co.kr/hwpml/2011/core';
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

function imageSize(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2;
    while (p < buf.length - 9) {
      if (buf[p] !== 0xff) { p++; continue; }
      const m = buf[p + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(p + 5), w: buf.readUInt16BE(p + 7) };
      p += 2 + buf.readUInt16BE(p + 2);
    }
  }
  return { w: 600, h: 400 };
}

// charPr: 0 보통, 1 굵게, 2 기울임, 3 굵게+기울임, 4 제목1, 5 제목2, 6 제목3, 7 코드
const CHAR_PROPS = [
  { height: 1050, bold: false, italic: false },
  { height: 1050, bold: true, italic: false },
  { height: 1050, bold: false, italic: true },
  { height: 1050, bold: true, italic: true },
  { height: 1700, bold: true, italic: false },
  { height: 1300, bold: true, italic: false },
  { height: 1150, bold: true, italic: false },
  { height: 860, bold: false, italic: false },
];
function charPrXml(i, c) {
  return `<hh:charPr id="${i}" height="${c.height}" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">`
    + '<hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>'
    + '<hh:ratio hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>'
    + '<hh:spacing hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>'
    + '<hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>'
    + '<hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>'
    + (c.italic ? '<hh:italic/>' : '')
    + (c.bold ? '<hh:bold/>' : '')
    + '</hh:charPr>';
}

const PARA_PROPS = [
  { align: 'JUSTIFY', line: 160, before: 0, after: 6, left: 0 },
  { align: 'LEFT', line: 140, before: 12, after: 6, left: 0 },
  { align: 'LEFT', line: 140, before: 8, after: 4, left: 0 },
  { align: 'LEFT', line: 130, before: 4, after: 4, left: 0 },
  { align: 'CENTER', line: 160, before: 0, after: 6, left: 0 },
  { align: 'JUSTIFY', line: 160, before: 0, after: 6, left: 1200 },
];
function paraPrXml(i, p) {
  return `<hh:paraPr id="${i}" align="${p.align}" vertAlign="BASELINE" headingType="NONE" level="0" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0">`
    + '<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>'
    + '<hh:autoSpacing eol="0" hanging="0" sort="0" math="0" indent="0"/>'
    + `<hh:lineSpacing type="PERCENT" value="${p.line}" unit="HWPUNIT"/>`
    + `<hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="${p.left}" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="${Math.round(p.before * 283.46)}" unit="HWPUNIT"/><hc:next value="${Math.round(p.after * 283.46)}" unit="HWPUNIT"/></hh:margin>`
    + '<hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/>'
    + '</hh:paraPr>';
}

function headerXml() {
  const fonts = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER'];
  return XML_DECL + `<hh:head xmlns:hh="${HH}" xmlns:hc="${HC}" version="1.4" secCnt="1">`
    + '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>'
    + '<hh:refList>'
    + `<hh:fontfaces itemCnt="${fonts.length}">` + fonts.map(l => `<hh:fontface lang="${l}" fontCnt="1"><hh:font id="0" face="맑은 고딕" type="TTF" isEmbedded="0"/></hh:fontface>`).join('') + '</hh:fontfaces>'
    + '<hh:borderFills itemCnt="2">'
    + '<hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">'
    + ['leftBorder', 'rightBorder', 'topBorder', 'bottomBorder', 'diagonal'].map(s => `<hh:${s} type="NONE" width="0.1 mm" color="#000000"/>`).join('')
    + '</hh:borderFill>'
    + '<hh:borderFill id="2" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">'
    + ['leftBorder', 'rightBorder', 'topBorder', 'bottomBorder', 'diagonal'].map(s => `<hh:${s} type="SOLID" width="0.12 mm" color="#BFBFBF"/>`).join('')
    + '</hh:borderFill>'
    + '</hh:borderFills>'
    + `<hh:charProperties itemCnt="${CHAR_PROPS.length}">` + CHAR_PROPS.map((c, i) => charPrXml(i, c)).join('') + '</hh:charProperties>'
    + '<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"><hh:tabItem pos="4000" type="LEFT" leader="NONE" unit="HWPUNIT"/></hh:tabPr></hh:tabProperties>'
    + '<hh:numberings itemCnt="1"><hh:numbering id="1"><hh:paraHead start="1" level="1" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="0" checkable="0" text="^1."></hh:paraHead></hh:numbering></hh:numberings>'
    + `<hh:paraProperties itemCnt="${PARA_PROPS.length}">` + PARA_PROPS.map((p, i) => paraPrXml(i, p)).join('') + '</hh:paraProperties>'
    + '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langIDRef="1042" lockForm="0"/></hh:styles>'
    + '</hh:refList>'
    + '<hh:compatibleDocument targetProgram="HWP201X" layoutCompatibility="1"/>'
    + '<hh:layoutCompatibility/>'
    + '</hh:head>';
}

function secPrXml(settings) {
  const landscape = settings.orient === 'landscape';
  const w = landscape ? settings.paper.h : settings.paper.w;
  const h = landscape ? settings.paper.w : settings.paper.h;
  return '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStopInterval="4000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">'
    + `<hp:pagePr landscape="${landscape ? 'WIDELY' : 'NARROWLY'}" width="${hu(w)}" height="${hu(h)}" gutterType="LEFT_ONLY">`
    + `<hp:margin header="${hu(Math.max(10, settings.margin.top * 0.42))}" footer="${hu(Math.max(10, settings.margin.bottom * 0.42))}" gutter="0" left="${hu(settings.margin.left)}" right="${hu(settings.margin.right)}" top="${hu(settings.margin.top)}" bottom="${hu(settings.margin.bottom)}"/>`
    + '</hp:pagePr>'
    + '<hp:footNotePr numberFormat="DIGIT" userChar="" prefixChar="" suffixChar=")" superscript="0" numbering="CONTINUOUS" placment="EACH_COLUMN" beneathText="0"/>'
    + '<hp:endNotePr numberFormat="DIGIT" userChar="" prefixChar="" suffixChar=")" superscript="0" numbering="CONTINUOUS" placment="END_OF_DOCUMENT" beneathText="0"/>'
    + '<hp:pageBorderFill type="BOTH" borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" textAnchor="PAPER" textOffsetLeft="0" textOffsetRight="0" textOffsetTop="0" textOffsetBottom="0" pageDivide="PAGE" lineDivide="NONE">'
    + '<hp:pageBorderFillRect top="0" bottom="0" left="0" right="0" textTop="0" textBottom="0" textLeft="0" textRight="0"/>'
    + '</hp:pageBorderFill>'
    + '</hp:secPr>';
}

// ───── 글자 모양 결정 ─────
function charFor(style) {
  const size = style.size;
  if (size && size >= 1600) return 4;
  if (size && size >= 1260) return 5;
  if (size && size >= 1100) return 6;
  if (style.code) return 7;
  if (style.bold && style.italic) return 3;
  if (style.bold) return 1;
  if (style.italic) return 2;
  return 0;
}

// ───── 문단 ─────
function runXml(text, style) {
  const id = charFor(style || {});
  const parts = String(text).split('\n');
  return parts.map((t, i) => (i ? '<hp:run charPrIDRef="' + id + '"><hp:t>\n</hp:t></hp:run>' : '')
    + `<hp:run charPrIDRef="${id}"><hp:t>${esc(t)}</hp:t></hp:run>`).join('');
}
function pXml(runs, o) {
  o = o || {};
  const paraPr = o.paraPr == null ? 0 : o.paraPr;
  return `<hp:p id="${o.id || 0}" paraPrIDRef="${paraPr}" styleIDRef="0" pageBreak="${o.pageBreak ? 1 : 0}" columnBreak="0" merged="0">`
    + (o.secPr || '') + runs + '</hp:p>';
}

// 인라인을 [텍스트, 스타일] 조각으로
function inlineChunks(node, base) {
  const out = [];
  const walk = (n, st) => {
    if (n == null) return;
    if (n.type === 'text') { const t = n.text.replace(/\s+/g, ' '); if (t) out.push([t, st]); return; }
    if (n.type !== 'el') return;
    const a = n.attrs || {};
    const styles = {
      b: Object.assign({}, st, { bold: true }), i: Object.assign({}, st, { italic: true }),
      u: Object.assign({}, st, { underline: true }), s: Object.assign({}, st, { strike: true }),
      mark: Object.assign({}, st, { highlight: true }), sup: Object.assign({}, st, { sup: true }),
      sub: Object.assign({}, st, { sub: true }), a: Object.assign({}, st, {}),
      span: st, small: Object.assign({}, st, { size: 900 }), ins: Object.assign({}, st, {}), del: Object.assign({}, st, {}), badge: st,
    };
    const kidsWith = st => (n.children || []).forEach(c => walk(c, st));
    switch (n.tag) {
      case 'b': case 'strong': return kidsWith(styles.b);
      case 'i': case 'em': return kidsWith(styles.i);
      case 'u': return kidsWith(styles.u);
      case 's': return kidsWith(styles.s);
      case 'mark': return kidsWith(styles.mark);
      case 'sup': return kidsWith(styles.sup);
      case 'sub': return kidsWith(styles.sub);
      case 'span': case 'a': case 'ins': case 'del': case 'badge': return (n.children || []).forEach(c => walk(c, styles[n.tag] || st));
      case 'br': return out.push(['\n', st]);
      case 'code': return out.push([P.textOf(n), Object.assign({}, st, { code: true, size: 860 })]);
      case 'math': return out.push([P.textOf(n).trim(), Object.assign({}, st, { italic: true })]);
      case 'fn': out.push([`(${n._fn || ''})`, Object.assign({}, st, { sup: true })]); return;
      case 'cite': { const i = (base.analysis.byId || new Map()).get(a.ref); out.push([i && i.entry ? `[${i.entry.num}]` : '[?]', st]); return; }
      case 'xref': { const i = (base.analysis.byId || new Map()).get(a.to); out.push([i ? (i.num || i.label || a.to) : a.to, st]); return; }
      case 'field': out.push([a.value || '________', st]); return;
      case 'img': out.push([`[그림: ${a.src}]`, st]); return;
      case 'v': out.push([a['default'] || '', st]); return;
      default: return (n.children || []).forEach(c => walk(c, st));
    }
  };
  walk(node, base);
  return out;
}
function runsFromNode(node, ctx, base) {
  const chunks = inlineChunks(node, ctx);
  return chunks.map(([t, st]) => runXml(t, st)).join('');
}

// ───── 표 ─────
function tableXml(node, ctx, contentW) {
  const a = node.attrs || {};
  const rows = P.descendants(node, 'tr');
  if (!rows.length) return '';
  const first = rows[0];
  const ncols = Math.max(1, P.els(first, 'th').length + P.els(first, 'td').length);
  const cw = Math.round(contentW / ncols);
  const tblId = ++ctx.tblSeq;
  let x = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">`
    + `<hp:tbl id="${tblId}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="${rows.length}" colCnt="${ncols}" cellSpacing="0" borderFillIDRef="2" noAdjust="0">`
    + `<hp:sz width="${contentW}" widthRelTo="ABSOLUTE" height="${rows.length * 800}" heightRelTo="ABSOLUTE" protect="0"/>`
    + '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>'
    + '<hp:outMargin left="0" right="0" top="0" bottom="0"/>'
    + '<hp:inMargin left="141" right="141" top="141" bottom="141"/>';
  rows.forEach((tr, ri) => {
    const cells = P.els(tr, 'th').concat(P.els(tr, 'td'));
    const isHead = cells.length && cells.every(c => c.tag === 'th');
    x += '<hp:tr>';
    cells.forEach((c, ci) => {
      const span = parseInt(c.attrs.colspan) || 1;
      const chunks = inlineChunks(c, ctx);
      const runs = chunks.map(([t, st]) => runXml(t, Object.assign({}, st, { bold: isHead || st.bold }))).join('') || runXml('', {});
      x += '<hp:tc name="" header="' + (isHead ? 1 : 0) + '" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2">'
        + '<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">'
        + `<hp:p id="0" paraPrIDRef="${isHead ? 4 : 0}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}</hp:p>`
        + '</hp:subList>'
        + `<hp:cellAddr colAddr="${ci}" rowAddr="${ri}"/>`
        + `<hp:cellSpan colSpan="${span}" rowSpan="1"/>`
        + `<hp:cellSz width="${cw * span}" height="800"/>`
        + '<hp:cellMargin left="141" right="141" top="141" bottom="141"/>'
        + '</hp:tc>';
    });
    x += '</hp:tr>';
  });
  x += '</hp:tbl></hp:run></hp:p>';
  return x;
}

// ───── 그림 ─────
function picXml(ctx, buf, widthMm, blockIdx) {
  const size = imageSize(buf);
  const name = `image${ctx.bin.length + 1}.${buf[0] === 0x89 ? 'png' : 'jpg'}`;
  ctx.bin.push({ name, buf });
  const id = ++ctx.picSeq;
  const maxW = ctx.contentW;
  let wHwp = hu(Math.min(widthMm || 120, maxW));
  let hHwp = Math.round(wHwp * size.h / size.w);
  return `<hp:p id="0" paraPrIDRef="4" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">`
    + `<hp:pic id="${id}" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${1000000 + id}" reverse="0">`
    + '<hp:offset x="0" y="0"/>'
    + `<hp:orgSz width="${wHwp}" height="${hHwp}"/>`
    + `<hp:curSz width="${wHwp}" height="${hHwp}"/>`
    + '<hp:flip horizontal="0" vertical="0"/>'
    + `<hp:rotationInfo angle="0" centerX="${Math.round(wHwp / 2)}" centerY="${Math.round(hHwp / 2)}"/>`
    + '<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>'
    + `<hc:img binaryItemIDRef="${name.replace(/\.(png|jpg)$/, '')}" bright="0" contrast="0" effect="REAL_PICTURE" alpha="0"/>`
    + `<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${wHwp}" y="0"/><hc:pt2 x="${wHwp}" y="${hHwp}"/><hc:pt3 x="0" y="${hHwp}"/></hp:imgRect>`
    + '<hp:imgClip left="0" right="0" top="0" bottom="0"/>'
    + '<hp:inMargin left="0" right="0" top="0" bottom="0"/>'
    + `<hp:imgDim dimwidth="${wHwp}" dimheight="${hHwp}"/>`
    + '</hp:pic></hp:run></hp:p>';
}

// ───── 본문 ─────
function buildSection(model, opts) {
  const settings = model.settings;
  const land = settings.orient === 'landscape';
  const contentW = hu((land ? settings.paper.h : settings.paper.w) - settings.margin.left - settings.margin.right);
  const ctx = { analysis: model.analysis, bin: [], picSeq: 0, tblSeq: 0, contentW, warnings: opts.warnings };
  const out = [];
  let first = true;
  const blocks = DR.collectBlocks(model).filter(b => b.kind !== 'pagebreak');
  const headingPara = (text, level) => pXml(runXml(text, { size: level === 1 ? 1700 : level === 2 ? 1300 : 1150 }), { paraPr: 1 });

  blocks.forEach((b) => {
    const bi = (b.index != null ? b.index : blocks.indexOf(b));
    const n = b.node, a = (n && n.attrs) || {};
    switch (b.kind) {
      case 'cover': {
        out.push(pXml(runXml(' ', { size: 1050 }), { paraPr: 0 }));
        out.push(headingPara(a.title || settings.title || '', 1));
        if (a.subtitle || settings.subtitle) out.push(pXml(runXml(a.subtitle || settings.subtitle, { size: 1300 }), { paraPr: 0 }));
        if (a.org) out.push(pXml(runXml(a.org, { size: 1050 }), { paraPr: 0 }));
        const meta = [];
        if (a.author || settings.author) meta.push('작성자: ' + (a.author || settings.author));
        if (a.date || settings.date) meta.push('날짜: ' + (a.date || settings.date));
        if (meta.length) out.push(pXml(runXml(meta.join('    '), { size: 950 }), { paraPr: 0 }));
        break;
      }
      case 'toc-title': break;
      case 'toc-entry': break;
      case 'h': {
        const lv = +(/^h([1-6])$/.exec(n.tag) || [0, 1])[1];
        const text = (n._num ? n._num + ' ' : '') + clean(P.textOf(n));
        out.push(pXml(runXml(text, { size: lv === 1 ? 1700 : lv === 2 ? 1300 : 1150 }), { paraPr: 1, pageBreak: !first && b.kind === 'h' && lv === 1 && blocks[bi - 1] && blocks[bi - 1].kind === 'pagebreak' }));
        break;
      }
      case 'appendix-head': {
        const e = model.analysis.headings.find(x => x.node === n);
        out.push(headingPara((e ? e.num + ' ' : '') + (e ? e.title : a.title || '부록'), 1));
        break;
      }
      case 'p': {
        const runs = n.type === 'text' ? runXml(clean(n.text), {}) : runsFromNode(n, ctx, {});
        if (!runs) break;
        out.push(pXml(runs, { paraPr: a.indent ? 5 : 0 }));
        break;
      }
      case 'list': {
        const walk = (ln, lvl) => P.els(ln, 'li').forEach(li => {
          const runs = (li.children || []).filter(c => !(c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol')))
            .map(c => runsFromNode(c, ctx, {})).join('') || runXml('', {});
          const bullet = ln.tag === 'ol' ? '1) ' : (lvl === 0 ? '• ' : '◦ ');
          out.push(pXml(runXml(bullet, {}) + runs, { paraPr: 5 }));
          (li.children || []).forEach(c => { if (c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol')) walk(c, lvl + 1); });
        });
        walk(n, 0);
        break;
      }
      case 'quote': {
        out.push(pXml(runXml('“', { italic: true }) + runsFromNode(n, ctx, { italic: true }) + runXml('”', { italic: true }) + (a.by ? runXml(' — ' + a.by, {}) : ''), { paraPr: 5 }));
        break;
      }
      case 'img': {
        const p = opts.resolveFile ? opts.resolveFile(a.src) : null;
        if (p && fs.existsSync(p)) {
          out.push(picXml(ctx, fs.readFileSync(p), parseFloat(a.w) || 120, bi));
          break;
        }
        if (a.src && !/^(https?:|data:)/.test(a.src)) {
          // 캡처된 그림(차트 등)이 있으면 그것을 넣습니다
          const cap = (opts.images || {})[bi];
          if (cap && cap.buffer) { out.push(picXml(ctx, cap.buffer, 140, bi)); break; }
          ctx.warnings.push(`그림 파일을 찾지 못했습니다: ${a.src}`);
        }
        out.push(pXml(runXml('[그림]', {}), { paraPr: 4 }));
        break;
      }
      case 'figure': {
        const img = P.els(n, 'img')[0];
        const p = img && opts.resolveFile ? opts.resolveFile(img.attrs.src) : null;
        const cap = (opts.images || {})[bi];
        if (p && fs.existsSync(p)) out.push(picXml(ctx, fs.readFileSync(p), parseFloat(img.attrs.w) || 130, bi));
        else if (cap && cap.buffer) out.push(picXml(ctx, cap.buffer, 140, bi));
        else if (img) ctx.warnings.push(`그림 파일을 찾지 못했습니다: ${img.attrs.src}`);
        const c = a.caption || clean(P.textOf(P.els(n, 'figcaption')[0] || {}));
        if (c) out.push(pXml(runXml((n._num ? n._num + '. ' : '') + c, { size: 900 }), { paraPr: 4 }));
        break;
      }
      case 'chart': {
        const cap = (opts.images || {})[bi];
        if (cap && cap.buffer) out.push(picXml(ctx, cap.buffer, 150, bi));
        else {
          ctx.warnings.push(`차트(${a.title || '제목 없음'})는 hwpx에서 그림으로 넣지 못해 데이터로 대체했습니다.`);
          if (a.labels) out.push(pXml(runXml(a.labels, { size: 900 }), { paraPr: 4 }));
          if (a.values) out.push(pXml(runXml(a.values, { size: 900 }), { paraPr: 4 }));
        }
        if (a.caption) out.push(pXml(runXml((n._num ? n._num + '. ' : '') + a.caption, { size: 900 }), { paraPr: 4 }));
        break;
      }
      case 'diagram': {
        const cap = (opts.images || {})[bi];
        if (cap && cap.buffer) out.push(picXml(ctx, cap.buffer, 150, bi));
        else {
          const lines = a.flow ? [String(a.flow)] : P.descendants(n).filter(x => ['node', 'event', 'person'].includes(x.tag)).map(x => x.attrs.title || x.attrs.name || x.attrs.label || clean(P.textOf(x)));
          lines.forEach(l => out.push(pXml(runXml('• ' + l, { size: 950 }), { paraPr: 5 })));
          ctx.warnings.push(`다이어그램(${a.caption || '제목 없음'})은 hwpx에서 그림으로 넣지 못해 텍스트로 대체했습니다.`);
        }
        if (a.caption) out.push(pXml(runXml((n._num ? n._num + '. ' : '') + a.caption, { size: 900 }), { paraPr: 4 }));
        break;
      }
      case 'table': {
        if (a.caption) out.push(pXml(runXml((n._num ? n._num + '. ' : '') + a.caption, { size: 950 }), { paraPr: 0 }));
        out.push(tableXml(n, ctx, contentW));
        break;
      }
      case 'code': {
        if (a.caption) out.push(pXml(runXml((n._num ? n._num + '. ' : '') + a.caption, { size: 950 }), { paraPr: 0 }));
        String(P.textOf(n)).replace(/^\n+|\s+$/g, '').split('\n').forEach(l => out.push(pXml(runXml(l || ' ', { code: true }), { paraPr: 3 })));
        break;
      }
      case 'math': out.push(pXml(runXml(P.textOf(n).trim(), { italic: true }), { paraPr: 4 })); break;
      case 'callout': {
        const t = { info: '안내', warn: '주의', tip: '팁', danger: '위험', success: '확인' }[a.type || 'info'];
        out.push(pXml(runXml('[' + (a.title || t) + '] ', { bold: true }) + runsFromNode(n, ctx, {}), { paraPr: 5 }));
        break;
      }
      case 'stat': out.push(pXml(runXml(`${a.prefix || ''}${a.value}${a.unit || ''} ${a.label || ''}`, { size: 1400, bold: true }), { paraPr: 4 })); break;
      case 'keywords': out.push(pXml(runXml('주제어: ', { bold: true }) + runsFromNode(n, ctx, {}), { paraPr: 0 })); break;
      case 'bibliography': {
        out.push(headingPara(a.title || '참고문헌', 1));
        model.analysis.refs.forEach(r => out.push(pXml(runXml(`[${r.num}] ${r.text}`, { size: 950 }), { paraPr: 0 })));
        break;
      }
      case 'sheet': {
        out.push(pXml(runXml('(코셀 미구현: 표로 직접 작성하세요.)', {}), { paraPr: 0 }));
        ctx.warnings.push('<sheet>(코셀 연동)은 아직 구현되지 않아 hwpx에서 안내문으로 들어갔습니다.');
        break;
      }
      case 'field': out.push(pXml(runXml((a.label ? a.label + ': ' : '') + (a.value || '________'), {}), { paraPr: 0 })); break;
      case 'hr': out.push(pXml(runXml('─'.repeat(30), { size: 900 }), { paraPr: 4 })); break;
      case 'spacer': out.push(pXml(runXml(' ', {}), { paraPr: 0 })); break;
      case 'columns': P.els(n, 'col').forEach(col => col.children.forEach(c => { if (c.type === 'el') out.push(pXml(runsFromNode(c, ctx, {}), { paraPr: 0 })); })); break;
      default: { const runs = n ? runsFromNode(n, ctx, {}) : ''; if (runs) out.push(pXml(runs, { paraPr: 0 })); }
    }
    first = false;
  });

  // 첫 문단에 secPr 를 넣습니다
  const firstP = out.find(x => x.startsWith('<hp:p'));
  const sec = secPrXml(settings);
  if (firstP) {
    const idx = out.indexOf(firstP);
    out[idx] = firstP.replace(/(styleIDRef="0"[^>]*>)/, `$1<hp:run charPrIDRef="0">${sec}</hp:run>`);
  } else {
    out.push(`<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${sec}</hp:run></hp:p>`);
  }
  out.forEach((x, i) => { out[i] = x.replace(/<hp:p id="0"/, `<hp:p id="${i + 1}"`); });
  return { xml: XML_DECL + `<hs:sec xmlns:hs="${HS}" xmlns:hp="${HP}" xmlns:hc="${HC}">${out.join('')}</hs:sec>`, ctx };
}

function contentHpf(model) {
  return XML_DECL + '<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id="">'
    + '<opf:metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
    + `<dc:title>${esc(model.settings.title || '')}</dc:title><dc:creator>${esc(model.settings.author || '')}</dc:creator><dc:language>ko</dc:language>`
    + '</opf:metadata>'
    + '<opf:manifest>'
    + '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>'
    + '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>'
    + '<opf:item id="settings" href="settings.xml" media-type="application/xml"/>'
    + '</opf:manifest>'
    + '<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine>'
    + '</opf:package>';
}

function containerXml() {
  return XML_DECL + '<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf">'
    + '<ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles>'
    + '</ocf:container>';
}
function manifestXml(bin) {
  return XML_DECL + '<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">'
    + '<odf:file-entry odf:full-path="/" odf:media-type="application/hwp+zip"/>'
    + '<odf:file-entry odf:full-path="Contents/header.xml" odf:media-type="application/xml"/>'
    + '<odf:file-entry odf:full-path="Contents/section0.xml" odf:media-type="application/xml"/>'
    + '<odf:file-entry odf:full-path="Contents/content.hpf" odf:media-type="application/hwpml-package+xml"/>'
    + '<odf:file-entry odf:full-path="settings.xml" odf:media-type="application/xml"/>'
    + bin.map(b => `<odf:file-entry odf:full-path="BinData/${b.name}" odf:media-type="image/${b.name.endsWith('png') ? 'png' : 'jpeg'}"/>`).join('')
    + '</odf:manifest>';
}
function versionXml() {
  return XML_DECL + '<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="0" os="1" xmlVersion="1.4" application="TRAY Office 코글"/>';
}
function settingsXml() {
  return XML_DECL + '<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app"><ha:ApplicationData><ha:CaretPosition tableIndex="0" listID="0" paraIndex="0" charIndex="0"/></ha:ApplicationData></ha:HWPApplicationSetting>';
}

/** 구조 검증: 필수 파트·mimetype·XML 균형 */
function validateHwpx(buf) {
  const { readZip } = require('./zip.js');
  const parts = readZip(buf);
  const names = parts.map(p => p.name);
  const require_ = ['mimetype', 'version.xml', 'META-INF/container.xml', 'Contents/content.hpf', 'Contents/header.xml', 'Contents/section0.xml'];
  const missing = require_.filter(n => names.indexOf(n) < 0);
  const first = parts[0];
  const mimetypeOk = first && first.name === 'mimetype' && first.data.toString() === 'application/hwp+zip';
  const problems = [];
  if (!mimetypeOk) problems.push('mimetype 이 첫 엔트리(무압축)가 아니거나 값이 다릅니다.');
  parts.filter(p => /\.(xml|hpf)$/.test(p.name)).forEach(p => {
    try { require('./xml-lite.js').parse(p.data.toString('utf8')); }
    catch (e) { problems.push(`${p.name}: XML 오류 — ${e.message}`); }
  });
  return { ok: !missing.length && !problems.length, parts: names, missing, problems, mimetypeOk };
}

function exportHwpx(ws, name, out, opts) {
  opts = opts || {};
  const d = docOps.readDoc(ws, name);
  const model = docOps.buildModel(ws, d.source);
  const warnings = [];
  const built = buildSection(model, {
    warnings,
    images: opts.images || {},
    resolveFile: rel => { const p = ws.resolveInside(rel); return p && fs.existsSync(p) ? p : null; },
  });
  const parts = [];
  parts.push({ name: 'mimetype', data: 'application/hwp+zip', store: true });
  parts.push({ name: 'version.xml', data: versionXml() });
  parts.push({ name: 'META-INF/container.xml', data: containerXml() });
  parts.push({ name: 'META-INF/manifest.xml', data: manifestXml(built.ctx.bin) });
  parts.push({ name: 'Contents/content.hpf', data: contentHpf(model) });
  parts.push({ name: 'Contents/header.xml', data: headerXml() });
  parts.push({ name: 'Contents/section0.xml', data: built.xml });
  parts.push({ name: 'settings.xml', data: settingsXml() });
  built.ctx.bin.forEach(b => parts.push({ name: 'BinData/' + b.name, data: b.buf }));
  const buf = zip(parts);
  const file = out ? path.resolve(String(out)) : path.join(exportDir(ws), d.name + '.hwpx');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  const v = validateHwpx(buf);
  if (!v.ok) warnings.push('hwpx 구조 검증 경고: ' + v.missing.concat(v.problems).join(' / '));
  return {
    ok: true, format: 'hwpx', file, bytes: buf.length, parts: parts.map(p => p.name),
    validation: v, images: built.ctx.bin.length,
    warnings: [...warnings, ...model.diagnostics.filter(x => x.level === 'error').map(x => `줄 ${x.line}: ${x.message}`)],
    note: '이 환경에는 한글 프로그램이 없어 실제 열림은 확인하지 못했습니다. 사용자 PC의 한글에서 열어 주세요.',
  };
}

function exportDir(ws) {
  const dir = path.join(ws.root, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = { exportHwpx, validateHwpx };
