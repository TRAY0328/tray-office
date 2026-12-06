/*
 * TRAY Office · 코글 목차·번호·상호참조·각주 수집기 (순수 함수, DOM 불필요)
 *   - numbering: korean(1. → 가. → 1) → 가) → (1) → (가)) / decimal(1 → 1.1 → 1.1.1) / none
 *   - 그림·표 번호, 각주 번호, 참고문헌 번호, xref/cite 연결
 *   - 쪽 번호는 쪽 나누기(doc-paginate) 뒤에 채웁니다 (2패스).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'));
  else root.TrayDocToc = factory(root.TrayParser);
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';

  const KO = ('가 나 다 라 마 바 사 아 자 차 카 타 파 하 ' +
    '거 너 더 러 머 버 서 어 저 처 커 터 퍼 허 ' +
    '고 노 도 로 모 보 소 오 조 초 코 토 포 호 ' +
    '구 누 두 루 무 부 수 우 주 추 쿠 투 푸 후 ' +
    '그 느 드 르 므 브 스 으 즈 츠 크 트 프 흐 ' +
    '기 니 디 리 미 비 시 이 지 치 키 티 피 히').split(' ');

  function koLetter(n) { return n >= 1 && n <= KO.length ? KO[n - 1] : String(n); }

  /** 번호 문자열 만들기 */
  function formatNumber(counts, numbering) {
    if (!counts.length) return '';
    if (numbering === 'none') return '';
    if (numbering === 'decimal') return counts.join('.');
    const n = counts[counts.length - 1];
    const lvl = counts.length;
    switch (lvl) {
      case 1: return `${n}.`;
      case 2: return `${koLetter(n)}.`;
      case 3: return `${n})`;
      case 4: return `${koLetter(n)})`;
      case 5: return `(${n})`;
      default: return `(${koLetter(n)})`;
    }
  }
  /** 목록(ol) 번호 — 같은 korean 규칙, 단 시작 단계가 다릅니다 */
  function listNumber(depth, n, numbering) {
    if (numbering === 'decimal') return `${n}.`;
    const d = ((depth - 1) % 3) + 1;
    if (d === 1) return `${n})`;
    if (d === 2) return `${koLetter(n)})`;
    return `(${n})`;
  }

  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const isTrue = v => v != null && v !== 'false';

  /**
   * 문서 트리를 훑어 번호·목차·각주·참조 정보를 만듭니다.
   * @param docNode  전개된 <doc> 노드
   * @param settings docSettings()
   */
  function analyze(docNode, settings, opts) {
    opts = opts || {};
    const numbering = (settings && settings.numbering) || 'korean';
    const headings = [], figures = [], tables = [], footnotes = [], refs = [];
    const byId = new Map();
    const counters = [0, 0, 0, 0, 0, 0];
    let figN = 0, tblN = 0, fnN = 0;
    let numberingStack = [numbering];

    function bump(level) {
      counters[level - 1]++;
      for (let i = level; i < 6; i++) counters[i] = 0;
    }
    function walkBlocks(nodes, sectionCtx) {
      for (const node of nodes || []) {
        if (node.type !== 'el') continue;
        const tag = node.tag;
        if (tag === 'vars' || tag === 'theme' || tag === 'meta' || tag === 'header' || tag === 'footer') continue;
        if (tag === 'section' || tag === 'appendix' || tag === 'abstract') {
          const num = tag === 'appendix' ? (sectionCtx.appendix = (sectionCtx.appendix || 0) + 1) : null;
          if (tag === 'section' && node.attrs && node.attrs.numbering) numberingStack.push(node.attrs.numbering);
          // section 자체가 xref 대상이면 장 번호로
          if (node.attrs && node.attrs.id) {
            const firstH = P.descendants(node, 'h1')[0];
            byId.set(node.attrs.id, { kind: 'section', node, label: () => (firstH && firstH._num) || '', title: clean(P.textOf(firstH || node)).slice(0, 80) });
          }
          if (tag === 'appendix') {
            const titleEl = P.descendants(node, 'h1')[0];
            let t = clean(node.attrs.title || (titleEl ? P.textOf(titleEl) : '부록'));
            t = t.replace(/^부록\s*[A-Za-z0-9가-힣]*\.?\s*/, '');
            const aid = (node.attrs && node.attrs.id) || ('_apx' + num);
            const entry = { node, level: 1, num: `부록 ${num}`, title: t, id: aid, tid: aid, page: null, appendix: true };
            headings.push(entry);
            byId.set(aid, { kind: 'section', node, num: entry.num, label: entry.num, title: t, entry });
          }
          walkBlocks(node.children, sectionCtx);
          if (tag === 'section' && node.attrs && node.attrs.numbering) numberingStack.pop();
          continue;
        }
        const m = /^h([1-6])$/.exec(tag);
        if (m) {
          const level = +m[1];
          const numOn = numberingStack[numberingStack.length - 1];
          let text = '';
          if (node.attrs && node.attrs.value != null && node.attrs.value !== '') {
            text = String(node.attrs.value);
            // 사용자 지정 값이면 그 단계 카운터를 그 값으로
            const v = parseInt(text, 10);
            if (!isNaN(v)) { counters[level - 1] = v; for (let i = level; i < 6; i++) counters[i] = 0; }
          } else {
            bump(level);
            text = formatNumber(counters.slice(0, level), numOn);
          }
          node._num = text;
          node._level = level;
          const title = clean(P.textOf(node));
          const id = (node.attrs && node.attrs.id) || ('_h' + (headings.length + 1));
          const entry = { node, level, num: text, title, id, tid: id, page: null, appendix: false };
          headings.push(entry);
          byId.set(id, { kind: 'heading', node, num: text, title, entry });
          continue;
        }
        if (tag === 'figure' || tag === 'img' || tag === 'chart' || tag === 'diagram' || tag === 'math' || tag === 'code' || tag === 'table') {
          const captionOf = (n) => {
            if (n.attrs && n.attrs.caption) return String(n.attrs.caption);
            const c = P.els(n, 'figcaption')[0] || P.els(n, 'caption')[0];
            return c ? clean(P.textOf(c)) : '';
          };
          if (tag === 'table') {
            const cap = captionOf(node);
            if (cap) {
              tblN++;
              node._num = (settings.lang === 'en' ? 'Table ' : '표 ') + tblN;
              const id = (node.attrs && node.attrs.id) || '';
              const entry = { node, n: tblN, num: node._num, caption: cap, id, page: null };
              tables.push(entry);
              if (id) byId.set(id, { kind: 'table', node, num: node._num, label: node._num, title: cap, entry });
            }
            // 표 안 각주
            P.walk(node, x => { if (x.type === 'el' && x.tag === 'fn') { fnN++; x._fn = fnN; footnotes.push({ n: fnN, node: x, text: clean(P.textOf(x)) }); } });
          } else {
            const cap = captionOf(node);
            if (cap) {
              figN++;
              node._num = (settings.lang === 'en' ? 'Figure ' : '그림 ') + figN;
              const id = (node.attrs && node.attrs.id) || '';
              const entry = { node, n: figN, num: node._num, caption: cap, id, page: null };
              figures.push(entry);
              if (id) byId.set(id, { kind: 'figure', node, num: node._num, label: node._num, title: cap, entry });
            } else {
              const id = (node.attrs && node.attrs.id) || '';
              if (id) byId.set(id, { kind: 'block', node, num: '', label: '', title: clean(P.textOf(node)).slice(0, 60), entry: null });
            }
          }
          continue;
        }
        // 각주 (문단·목록·인용 등 어디에 있든)
        P.walk(node, x => {
          if (x.type === 'el' && x.tag === 'fn') { fnN++; x._fn = fnN; footnotes.push({ n: fnN, node: x, text: clean(P.textOf(x)) }); }
        });
      }
    }
    const children = (docNode.children || []).filter(n => n.type === 'el');
    walkBlocks(children, {});
    // 문서 자체 id
    if (docNode.attrs && docNode.attrs.id) byId.set(docNode.attrs.id, { kind: 'doc', node: docNode, num: '', title: docNode.attrs.title || '' });

    // 참고문헌: APA 정렬(저자 문자열 → 연도 → 제목)
    const bib = P.els(docNode, 'bibliography')[0];
    if (bib) {
      const list = P.els(bib, 'ref').map(node => {
        const sort = String(node.attrs.sort || P.textOf(node) || '').trim();
        return { node, id: node.attrs.id || '', sort, year: String(node.attrs.year || ''), text: clean(P.textOf(node)) };
      });
      list.sort((a, b) => a.sort.localeCompare(b.sort, 'ko') || a.year.localeCompare(b.year));
      list.forEach((r, i) => { r.num = i + 1; r.node._refNum = i + 1; refs.push(r); if (r.id) byId.set(r.id, { kind: 'ref', node: r.node, num: `[${r.num}]`, label: `[${r.num}]`, title: r.text, entry: r }); });
    }

    // xref 대상이 그림/표가 아니고 제목도 없는 id → 그래도 연결
    return { headings, figures, tables, footnotes, refs, byId, numbering, counts: { headings: headings.length, figures: figures.length, tables: tables.length, footnotes: footnotes.length, refs: refs.length } };
  }

  /** 목차 항목 만들기 (depth 까지) */
  function tocEntries(analysis, depth) {
    const d = Math.max(1, Math.min(6, depth || 3));
    return analysis.headings.filter(h => h.level <= d);
  }

  return { analyze, tocEntries, formatNumber, listNumber, koLetter, clean };
});
