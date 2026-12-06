'use strict';
const { CutError } = require('./errors');

/**
 * 위치 보존 파서. 모든 노드가 원본 문자열의 [start,end) 오프셋을 가진다.
 * 편집은 오프셋 기반 splice 로만 하므로 AI가 손으로 쓴 공백·주석·순서가 그대로 유지된다.
 */
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'" };
const decode = s => s.replace(/&(?:amp|lt|gt|quot|apos|#39);/g, m => ENT[m]);
const encodeAttr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/\r?\n/g, ' ');
const encodeText = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function lineOf(src, pos) { let n = 1; for (let i = 0; i < pos && i < src.length; i++) if (src.charCodeAt(i) === 10) n++; return n; }

function parse(src) {
  let i = 0;
  const n = src.length;
  const root = { type: 'root', name: '#root', attrs: [], children: [], start: 0, end: n, parent: null };
  const stack = [root];
  const err = (msg, pos, hint) => new CutError(`${msg} (줄 ${lineOf(src, pos)})`, { code: 'PARSE', line: lineOf(src, pos), hint });

  while (i < n) {
    const lt = src.indexOf('<', i);
    const cur = stack[stack.length - 1];
    if (lt === -1) { pushText(cur, i, n); i = n; break; }
    if (lt > i) pushText(cur, i, lt);
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4);
      if (e === -1) throw err('주석이 닫히지 않았습니다', lt, '-->로 닫아 주세요');
      cur.children.push({ type: 'comment', start: lt, end: e + 3, parent: cur });
      i = e + 3; continue;
    }
    if (src.startsWith('<!', lt) || src.startsWith('<?', lt)) {
      const e = src.indexOf('>', lt);
      if (e === -1) throw err('선언이 닫히지 않았습니다', lt);
      cur.children.push({ type: 'comment', start: lt, end: e + 1, parent: cur });
      i = e + 1; continue;
    }
    if (src[lt + 1] === '/') {
      const e = src.indexOf('>', lt);
      if (e === -1) throw err('닫는 태그가 완성되지 않았습니다', lt);
      const name = src.slice(lt + 2, e).trim().toLowerCase();
      if (cur.type === 'root' || cur.name !== name) {
        const want = cur.type === 'root' ? '(열린 태그 없음)' : `</${cur.name}>`;
        throw err(`닫는 태그 </${name}> 가 맞지 않습니다. 기대: ${want}`, lt, '태그 짝을 확인하세요');
      }
      cur.closeStart = lt; cur.end = e + 1;
      stack.pop(); i = e + 1; continue;
    }
    // 여는 태그
    const m = /^<([A-Za-z][\w:-]*)/.exec(src.slice(lt, lt + 80));
    if (!m) { pushText(cur, lt, lt + 1); i = lt + 1; continue; } // 단독 '<' 는 글자로 취급
    const node = { type: 'element', name: m[1].toLowerCase(), attrs: [], children: [], start: lt, parent: cur };
    let p = lt + m[0].length;
    for (;;) {
      while (p < n && /\s/.test(src[p])) p++;
      if (p >= n) throw err(`<${node.name}> 태그가 닫히지 않았습니다`, lt, '>로 닫아 주세요');
      if (src[p] === '>') { node.openEnd = p + 1; node.selfClosing = false; break; }
      if (src[p] === '/' && src[p + 1] === '>') { node.openEnd = p + 2; node.selfClosing = true; break; }
      const am = /^([^\s=\/>"']+)/.exec(src.slice(p, p + 200));
      if (!am) throw err(`<${node.name}> 속성을 읽을 수 없습니다`, p);
      const attr = { name: am[1], start: p, value: '' };
      p += am[1].length;
      let q = p; while (q < n && /\s/.test(src[q])) q++;
      if (src[q] === '=') {
        q++; while (q < n && /\s/.test(src[q])) q++;
        const quote = src[q];
        if (quote === '"' || quote === "'") {
          const e = src.indexOf(quote, q + 1);
          if (e === -1) throw err(`속성 ${attr.name} 의 따옴표가 닫히지 않았습니다`, q);
          attr.value = decode(src.slice(q + 1, e)); attr.valStart = q + 1; attr.valEnd = e; attr.end = e + 1; p = e + 1;
        } else {
          const bm = /^[^\s>]+/.exec(src.slice(q, q + 500));
          if (!bm) throw err(`속성 ${attr.name} 의 값이 없습니다`, q);
          const bare = bm[0].replace(/\/$/, '');
          attr.value = decode(bare); attr.valStart = q; attr.valEnd = q + bare.length; attr.end = attr.valEnd; p = attr.end;
        }
      } else { attr.end = p; attr.bool = true; attr.value = 'true'; }
      node.attrs.push(attr);
    }
    node.line = lineOf(src, lt);
    cur.children.push(node);
    i = node.openEnd;
    if (node.selfClosing) { node.end = node.openEnd; node.closeStart = node.openEnd; }
    else stack.push(node);
  }
  if (stack.length > 1) {
    const t = stack[stack.length - 1];
    throw err(`<${t.name}> 태그가 닫히지 않았습니다`, t.start, `</${t.name}> 를 추가하세요`);
  }
  function pushText(parent, a, b) { parent.children.push({ type: 'text', value: decode(src.slice(a, b)), start: a, end: b, parent }); }
  return root;
}

// ---- 조회 헬퍼 ----
const elements = node => node.children.filter(c => c.type === 'element');
const attr = (node, name) => { const a = node.attrs.find(x => x.name === name); return a ? a.value : undefined; };
const text = node => node.children.filter(c => c.type === 'text').map(c => c.value).join('').trim();
function walk(node, fn) { for (const c of node.children || []) { if (c.type === 'element') { fn(c); walk(c, fn); } } }
function find(node, name) { const out = []; walk(node, n => { if (n.name === name) out.push(n); }); return out; }
function attrObj(node) { const o = {}; for (const a of node.attrs) o[a.name] = a.value; return o; }

// ---- 소스 최소 수정 (모두 새 문자열을 돌려준다) ----
function splice(src, start, end, repl) { return src.slice(0, start) + repl + src.slice(end); }

function setAttr(src, node, name, value) {
  const a = node.attrs.find(x => x.name === name);
  const v = encodeAttr(value);
  if (a) {
    if (a.valStart !== undefined) return fixQuote(src, a, v);
    return splice(src, a.start, a.end, `${name}="${v}"`);
  }
  // 열린 태그 끝(> 또는 />) 앞에 삽입
  const closeLen = node.selfClosing ? 2 : 1;
  let at = node.openEnd - closeLen;
  while (at > node.start && /\s/.test(src[at - 1])) at--;
  return splice(src, at, at, ` ${name}="${v}"`);
}
function fixQuote(src, a, v) {
  // 값 안에 따옴표 종류가 충돌하지 않도록: 원래 작은따옴표 속성이면 큰따옴표 형태로 정규화
  const open = src[a.valStart - 1];
  if (open === '"' || open === "'") {
    const esc = open === "'" ? v.replace(/'/g, '&#39;') : v;
    return splice(src, a.valStart, a.valEnd, esc);
  }
  return splice(src, a.valStart, a.valEnd, `"${v}"`);
}
function removeAttr(src, node, name) {
  const a = node.attrs.find(x => x.name === name);
  if (!a) return src;
  let s = a.start; while (s > node.start && /[ \t]/.test(src[s - 1])) s--;
  return splice(src, s, a.end, '');
}

/** 노드를 지우고, 그 줄에 다른 내용이 없으면 줄 전체를 지운다 */
function removeNode(src, node) {
  let s = node.start, e = node.end;
  let ls = s; while (ls > 0 && (src[ls - 1] === ' ' || src[ls - 1] === '\t')) ls--;
  let le = e; while (le < src.length && (src[le] === ' ' || src[le] === '\t')) le++;
  const lineStart = ls === 0 || src[ls - 1] === '\n';
  const lineEnd = le >= src.length || src[le] === '\n' || src[le] === '\r';
  if (lineStart && lineEnd) {
    if (src[le] === '\r') le++;
    if (src[le] === '\n') le++;
    return splice(src, ls, le, '');
  }
  return splice(src, s, e, '');
}

function indentOf(src, pos) {
  let ls = pos; while (ls > 0 && src[ls - 1] !== '\n') ls--;
  const m = /^[ \t]*/.exec(src.slice(ls, pos)); return m[0];
}

/** parent 의 index 번째 자식 요소 앞(또는 index 생략 시 닫는 태그 앞)에 xml 조각을 삽입 */
function insertChild(src, parent, xml, index) {
  const els = elements(parent);
  if (index !== undefined && index < els.length) {
    const ref = els[index];
    const ind = indentOf(src, ref.start);
    const lineStartOnly = /^[ \t]*$/.test(src.slice(src.lastIndexOf('\n', ref.start - 1) + 1, ref.start));
    return lineStartOnly
      ? splice(src, ref.start, ref.start, xml + '\n' + ind)
      : splice(src, ref.start, ref.start, xml);
  }
  if (parent.selfClosing) throw new CutError(`<${parent.name}> 는 자식을 가질 수 없는 단일 태그입니다.`, { code: 'NOT_CONTAINER' });
  const base = indentOf(src, parent.start);
  const close = parent.closeStart;
  let ls = close; while (ls > parent.openEnd && /[ \t]/.test(src[ls - 1])) ls--;
  const onOwnLine = src[ls - 1] === '\n';
  const childInd = els.length ? indentOf(src, els[els.length - 1].start) : base + '  ';
  if (onOwnLine) return splice(src, ls, ls, childInd + xml + '\n');
  return splice(src, close, close, '\n' + childInd + xml + '\n' + base);
}

function buildTag(name, attrs, content) {
  const a = Object.entries(attrs || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}="${encodeAttr(v)}"`).join(' ');
  if (content !== undefined && content !== null && content !== '') return `<${name}${a ? ' ' + a : ''}>${encodeText(content)}</${name}>`;
  return `<${name}${a ? ' ' + a : ''}/>`;
}

function setText(src, node, value) {
  if (node.selfClosing) {
    const tag = src.slice(node.start, node.openEnd).replace(/\s*\/>$/, '>');
    return splice(src, node.start, node.end, `${tag}${encodeText(value)}</${node.name}>`);
  }
  return splice(src, node.openEnd, node.closeStart, encodeText(value));
}

module.exports = { parse, elements, attr, attrObj, text, walk, find, splice, setAttr, removeAttr, removeNode, insertChild, buildTag, setText, lineOf, encodeAttr, encodeText };
