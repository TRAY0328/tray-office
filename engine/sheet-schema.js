/*
 * 코셀 · 문법 정의 + 검증 (브라우저 + Node)
 *   sheet schema   → 이 파일의 describe()
 *   sheet validate → 이 파일의 validate()
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'), require('./formula/refs.js'), require('./formula/functions.js'));
  else root.TraySheetSchema = factory(root.TrayParser, root.TrayRefs, root.TrayFunctions);
})(typeof self !== 'undefined' ? self : this, function (P, R, FN) {
  'use strict';

  const TAGS = {
    book: { desc: '시트 문서의 뿌리. 제목·테마·통화 단위.', attrs: { title: 'text', theme: 'theme', locale: 'text', currency: 'text', seed: 'number' }, example: '<book title="2학기 성적표" theme="tray-white" locale="ko-KR" currency="KRW">' },
    sheet: { desc: '시트 하나. 이름·틀 고정·확대.', attrs: { name: 'text!', freeze: 'freeze', zoom: 'number' }, example: '<sheet name="성적" freeze="1,1" zoom="100">' },
    cols: { desc: '열 너비. A:90 B:80 (픽셀)', attrs: {}, body: 'A:90 B:80', example: '<cols>A:90 B:120 C:80</cols>' },
    rows: { desc: '행 높이. 1:32 2:24', attrs: {}, body: '1:32 2:24', example: '<rows>1:32 2:24</rows>' },
    grid: { desc: '텍스트 표. 줄=행, 구분자=열. 여러 개 둘 수 있음.', attrs: { at: 'cell', sep: 'enum:|,tab,,' }, example: '<grid at="A1" sep="|">\n이름|국어|수학\n김민수|85|92\n</grid>' },
    merge: { desc: '셀 병합.', attrs: { range: 'range!' }, example: '<merge range="A1:E1"/>' },
    style: { desc: '범위 서식(굵게·정렬·색·배경·테두리·병합 표시).', attrs: { range: 'range!', bold: 'bool', italic: 'bool', underline: 'bool', strike: 'bool', wrap: 'bool', align: 'enum:left,center,right', valign: 'enum:top,middle,bottom', bg: 'color', color: 'color', border: 'text', font: 'text', size: 'number' }, example: '<style range="A1:E1" bold="true" bg="accent" align="center"/>' },
    format: { desc: '숫자·통화·날짜 서식.', attrs: { range: 'range!', type: 'enum:number,percent,currency,date,time,text,general', decimals: 'number', thousands: 'bool', pattern: 'text', currency: 'text' }, example: '<format range="B2:E4" type="number" decimals="1"/>' },
    cond: { desc: '조건부 서식.', attrs: { range: 'range!', rule: 'enum:lt,gt,le,ge,eq,ne,between,contains,top-n,above-avg,data-bar,color-scale', value: 'text', value2: 'text', bg: 'color', color: 'color', bold: 'bool' }, example: '<cond range="B2:D3" rule="lt" value="60" bg="danger-soft" color="danger"/>' },
    validate: { desc: '입력 값 검사. list 는 드롭다운.', attrs: { range: 'range!', type: 'enum:number,integer,list,date,text-length,custom', min: 'number', max: 'number', list: 'text', formula: 'text', message: 'text' }, example: '<validate range="B2:D3" type="number" min="0" max="100" message="0~100 사이"/>' },
    chart: { desc: '데이터 범위에 연결된 차트.', attrs: { type: 'enum:bar,line,area,pie,donut', title: 'text', data: 'text!', at: 'cell', size: 'text' }, example: '<chart type="bar" title="과목별 평균" data="성적!B1:D1,B4:D4" at="G2" size="480 300"/>' },
    note: { desc: '셀 메모.', attrs: { ref: 'cell!' }, body: '메모 내용', example: '<note ref="E4">반올림 없이 평균</note>' },
    names: { desc: '이름 정의 묶음.', attrs: {}, example: '<names><name id="합격선" ref="성적!$F$1">60</name></names>' },
    name: { desc: '이름 하나. 수식에서 이름으로 참조.', attrs: { id: 'text!', ref: 'ref' }, body: '상수(선택)', example: '<name id="합격선" ref="성적!$F$1">60</name>' },
    freeze: { desc: '틀 고정 (freeze 속성 대신 태그로도).', attrs: { value: 'range' }, example: '<freeze value="1,1"/>' },
    filter: { desc: '자동 필터(보기 상태).', attrs: { range: 'range!', by: 'text' }, example: '<filter range="A1:E20" by="B"/>' },
    sort: { desc: '저장된 정렬 규칙(보기 상태).', attrs: { range: 'range!', by: 'text', order: 'enum:asc,desc' }, example: '<sort range="A1:E20" by="D" order="desc"/>' },
    pivot: { desc: '선언형 피벗(2차 — 전개는 보류).', attrs: { src: 'text', rows: 'text', cols: 'text', values: 'text', at: 'cell' }, example: '<pivot src="성적!A1:E100" rows="반" values="SUM:점수" at="H1"/>' },
    import: { desc: '외부 csv 를 읽어 그리드로 전개.', attrs: { src: 'text!' }, example: '<import src="data.csv"/>' },
  };

  const SHEET_CHILD = ['cols', 'rows', 'grid', 'merge', 'style', 'format', 'cond', 'validate', 'chart', 'note', 'names', 'name', 'freeze', 'filter', 'sort', 'pivot', 'import'];
  const BOOK_CHILD = ['sheet', 'names', 'name'];
  const COLORS = ['accent', 'accent-2', 'fg', 'muted', 'line', 'bg', 'soft', 'danger', 'danger-soft', 'warn', 'warn-soft', 'ok', 'ok-soft', 'info', 'info-soft'];

  function validate(model, parsed, opts) {
    opts = opts || {};
    const d = [];
    const src = model.source || (parsed && parsed.source) || '';
    const lineOf = (parsed && parsed.lineOf) || (() => ({ line: 1, col: 1 }));
    const add = (level, node, message, hint) => { const p = node ? lineOf(node.start) : { line: 1, col: 1 }; d.push({ level, line: p.line, col: p.col, message, hint }); };
    const bookEl = model.book.bookEl;
    if (!bookEl || bookEl.tag !== 'book') {
      if (!parsed || !P.els(parsed.root, 'book').length) add('error', bookEl, '<book> 태그가 없습니다. 문서는 <book><sheet>…</sheet></book> 구조여야 합니다.');
    }
    // 알 수 없는 태그
    const scan = (node, allowed) => {
      for (const c of P.els(node)) {
        if (!allowed.includes(c.tag)) { add('error', c, `<${c.tag}> 태그는 여기 올 수 없습니다. (가능: ${allowed.join(', ')})`); continue; }
        if (c.tag === 'sheet') scan(c, SHEET_CHILD);
        else if (c.tag === 'names') scan(c, ['name']);
        else if (c.tag === 'book') scan(c, BOOK_CHILD);
      }
    };
    if (bookEl) scan(bookEl, BOOK_CHILD);
    // 속성 검사
    const checkAttrs = (tag, node) => {
      const spec = TAGS[tag]; if (!spec) return;
      for (const k of Object.keys(node.attrs || {})) {
        if (!spec.attrs[k]) { add('warn', node, `<${tag}> 에서 모르는 속성 "${k}" 입니다.` + (didYouMean(k, Object.keys(spec.attrs)) ? ` 혹시 ${didYouMean(k, Object.keys(spec.attrs))}?` : '')); continue; }
        const t = spec.attrs[k];
        const v = node.attrs[k];
        if (t === 'bool' && !['true', 'false', '1', '0', 'yes', 'no'].includes(String(v).toLowerCase())) add('warn', node, `${tag}.${k} 는 true/false 여야 합니다. ("${v}")`);
        if (t.startsWith('enum:')) { const list = t.slice(5).split(','); if (!list.includes(v)) add('error', node, `${tag}.${k} 값 "${v}" 은(는) 사용할 수 없습니다. (가능: ${list.join(', ')})`); }
        if (t === 'range' || t === 'range!' || t === 'cell' || t === 'cell!') {
          const ok = t.startsWith('cell') ? R.isCellRef(v) : !!R.parseRange(v);
          if (!ok) add('error', node, `${tag}.${k} 의 값 "${v}" 이(가) ${t.startsWith('cell') ? '셀 주소(A1)' : '범위(A1:B5)'} 형식이 아닙니다.`);
        }
        if (t === 'freeze' && !/^\s*\d+\s*(,\s*\d+)?\s*$/.test(String(v))) add('error', node, `${tag}.${k} 는 "행,열" 숫자여야 합니다. ("${v}" — 예: 1,1)`);
        if (t === 'color' && !isColor(v)) add('warn', node, `${tag}.${k} 색 "${v}" — 테마 색(${COLORS.slice(0, 5).join(', ')}) 또는 #rrggbb 를 쓰세요.`);
        if (t === 'number' && isNaN(Number(v))) add('error', node, `${tag}.${k} 는 숫자여야 합니다. ("${v}")`);
      }
      if (spec.attrs.range === 'range!' && !node.attrs.range) add('error', node, `<${tag}> 에 range 속성이 필요합니다.`);
      if (spec.attrs.ref === 'cell!' && !node.attrs.ref) add('error', node, `<${tag}> 에 ref 속성이 필요합니다.`);
      if (spec.attrs.data === 'text!' && !node.attrs.data) add('error', node, `<${tag}> 에 data 속성이 필요합니다.`);
    };
    const walk = (node, allowed) => {
      for (const c of P.els(node)) { checkAttrs(c.tag, c); if (allowed.includes(c.tag)) walk(c, c.tag === 'sheet' ? SHEET_CHILD : c.tag === 'names' ? ['name'] : []); }
    };
    if (bookEl) { checkAttrs('book', bookEl); walk(bookEl, BOOK_CHILD); }

    // 시트 이름 규칙
    for (const sh of model.book.sheets) {
      const name = sh.name;
      if (!/^[\uAC00-\uD7A3A-Za-z0-9 _.-]{1,31}$/.test(name) || /[[\]:*?/\\]/.test(name)) add('error', sh.node, `시트 이름 "${name}"이(가) 올바르지 않습니다. (한글·영문·숫자·공백·밑줄, 31자 이하, []:*?/\\ 금지)`);
      if (!sh.attrs.name) add('error', sh.node, '<sheet> 에 name 속성이 필요합니다.');
      if (sh.duplicate) add('warn', sh.node, `같은 셀이 두 번 이상 겹칩니다 (${sh.duplicate}칸). 나중 <grid> 값이 이깁니다.`);
      for (const g of sh.grids) {
        if (g.origin.row < 1 || g.origin.col < 1) add('error', g.node, '<grid at> 위치가 올바르지 않습니다.');
        if (!g.rowCount || !g.colCount) add('warn', g.node, '<grid> 가 비어 있습니다.');
      }
      for (const cell of sh.cells.values()) {
        if (cell.ambiguous) add('warn', { start: 0, line: 1 }, `${R.a1(cell.r, cell.c)} 값 "${cell.raw}" 이 숫자처럼 보이지만 문자열로 저장되었습니다. 숫자로 쓰려면 ' 를 빼세요.`);
      }
      for (const f of sh.formats) if (!f.fmt.type && !f.fmt.pattern) add('warn', f.node, '<format> 에 type 또는 pattern 이 필요합니다.');
      for (const c of sh.charts) {
        if (!c.data) add('error', c.node, '<chart> 에 data 속성이 필요합니다. 예: 성적!B1:D1,B4:D4');
        else if (!/^[^,]+(,[^,]+)*$/.test(String(c.data)) || !String(c.data).split(',').every(x => R.parseRange(x.split('!').pop()))) add('error', c.node, `<chart data="${c.data}"> 형식이 올바르지 않습니다. "시트!A1:B2,C1:D2" 처럼 범위를 쉼표로 나열하세요.`);
      }
      for (const n of sh.notes) if (n.range && (n.range.r1 < 1 || n.range.c1 < 1)) add('error', n.node, '메모 위치가 올바르지 않습니다.');
      for (const v of sh.validates) {
        if (v.type === 'list' && !v.list) add('error', v.node, '<validate type="list"> 에 list 속성이 필요합니다.');
        if (v.type === 'number' || v.type === 'integer') {
          if (v.min != null && isNaN(Number(v.min))) add('error', v.node, 'validate.min 은 숫자여야 합니다.');
          if (v.max != null && isNaN(Number(v.max))) add('error', v.node, 'validate.max 는 숫자여야 합니다.');
          if (v.min != null && v.max != null && Number(v.min) > Number(v.max)) add('error', v.node, 'validate.min 이 max 보다 큽니다.');
        }
        if (v.type === 'custom' && !v.formula) add('error', v.node, 'validate type="custom" 에 formula 속성이 필요합니다.');
      }
      for (const m of sh.merges) if (m.r1 === m.r2 && m.c1 === m.c2) add('warn', m.node, '한 칸짜리 병합입니다.');
    }
    // 이름 정의
    for (const nm of P.descendants(bookEl || { children: [] }, 'name')) {
      if (!nm.attrs.id) add('error', nm, '<name> 에 id 속성이 필요합니다.');
      else if (!/^[A-Za-z_\uAC00-\uD7A3][A-Za-z0-9_.\uAC00-\uD7A3]*$/.test(nm.attrs.id)) add('warn', nm, `이름 "${nm.attrs.id}" 에 쓸 수 없는 문자가 있습니다.`);
      if (nm.attrs.ref) {
        const ref = String(nm.attrs.ref);
        const body = ref.split('!').pop();
        if (!R.parseRange(body) && !R.isCellRef(body)) add('error', nm, `<name ref="${ref}"> 의 참조가 올바르지 않습니다.`);
        const sheetName = ref.includes('!') ? ref.split('!')[0].replace(/^'|'$/g, '') : null;
        if (sheetName && !model.book.sheetByName[sheetName]) add('error', nm, `<name ref="${ref}"> 의 시트 "${sheetName}"이(가) 없습니다.`);
      }
    }
    // 열/행 높이
    for (const sh of model.book.sheets) {
      for (const [c, w] of Object.entries(sh.colWidths)) if (!(w >= 10 && w <= 800)) add('warn', sh.node, `열 너비 ${R.numToCol(+c)}=${w} 가 권장 범위(10~800)를 벗어났습니다.`);
    }
    return d;
  }

  function isColor(v) {
    return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) || COLORS.includes(v) || /^(transparent|none)$/i.test(v);
  }
  function didYouMean(word, list) {
    let best = null, bd = 99;
    for (const w of list) { const d = FN.editDistance(String(word).toLowerCase(), String(w).toLowerCase()); if (d < bd) { bd = d; best = w; } }
    return bd <= 2 ? best : null;
  }

  function describe(tag) {
    if (tag) {
      const t = TAGS[String(tag).toLowerCase()];
      if (t) return { tag, desc: t.desc, attrs: t.attrs, body: t.body, example: t.example };
      const fn = FN.FUNCS[String(tag).toUpperCase()];
      if (fn) return { function: String(tag).toUpperCase(), signature: (fn.meta && fn.meta.sig) || `${String(tag).toUpperCase()}(…)`, desc: (fn.meta && fn.meta.desc) || '엑셀 호환 함수' };
      return null;
    }
    return {
      title: '코셀(TRAY Sheet) 문법',
      file: '.cs.html',
      structure: '<book title="…" theme="tray-white" locale="ko-KR" currency="KRW"><sheet name="성적" freeze="1,1"><cols>…</cols><grid at="A1" sep="|">…</grid><style/><format/><cond/><validate/><chart/><note/></sheet><names><name id="합격선" ref="성적!$F$1">60</name></names></book>',
      valueRules: [
        '숫자(1,234 · 1234.5 · -3 · 12%) → number',
        'TRUE / FALSE → 논리값',
        '2026-12-06 → 날짜(엑셀 1900 일련번호, 1900-03-01 이후 정확)',
        '= 로 시작 → 수식 (예: =SUM(B2:B3))',
        "' 로 시작 → 문자열 강제 (예: '007)",
        '빈칸 → 빈 셀, 그 외 → 문자열. 모호하면 문자열로 두고 validate/check 가 경고',
      ],
      tags: Object.keys(TAGS).map(t => ({ tag: t, desc: TAGS[t].desc, attrs: TAGS[t].attrs })),
      functions: FN.names().map(n => ({ name: n, signature: (FN.FUNCS[n].meta && FN.FUNCS[n].meta.sig) || `${n}(…)`, desc: (FN.FUNCS[n].meta && FN.FUNCS[n].meta.desc) || '엑셀 호환 함수' })),
      functionCount: FN.names().length,
      errors: ['#DIV/0!', '#N/A', '#NAME?', '#NULL!', '#NUM!', '#REF!', '#VALUE!', '#CIRC!'],
      colors: COLORS,
    };
  }

  return { TAGS, validate, describe, isColor, COLORS };
});
