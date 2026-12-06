/*
 * TRAY Office · 코글(TRAY Doc) 문법 스키마 + 검증기 (브라우저 + Node 겸용)
 *  - AI는 `tray-point doc schema` 로 문법을 읽고, `tray-point doc validate` 로 자기 코드를 점검합니다.
 *  - 오류는 항상 한국어 + 줄 번호 + "혹시 이거?" 힌트로 돌려줍니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'));
  else root.TrayDocSchema = factory(root.TrayParser);
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';

  const THEMES = ['tray-white', 'tray-dark', 'tray-ocean', 'tray-sunset'];
  const SIZES = ['A4', 'A5', 'B5', 'Letter'];
  const ORIENTS = ['portrait', 'landscape'];
  const MODES = ['page', 'flow'];
  const NUMBERINGS = ['korean', 'decimal', 'none'];
  const FONTS = ['body', 'serif'];
  const DOCTYPES = ['report', 'official', 'paper', 'resume', 'plan', 'letter'];
  const CALLOUTS = ['info', 'warn', 'tip', 'danger', 'success'];
  const FIELDS = ['text', 'check', 'sign', 'date'];
  const LANGS = ['js', 'ts', 'python', 'py', 'html', 'css', 'json', 'bash', 'sh', 'c', 'cpp', 'java', 'text'];
  const ALIGNS = ['left', 'center', 'right', 'justify'];
  const BREAKS = ['page', 'section', 'auto', 'avoid'];
  const SCOPES = ['all', 'page'];

  // 종이 크기 (mm)
  const PAPER = {
    A4: { w: 210, h: 297 },
    A5: { w: 148, h: 210 },
    B5: { w: 176, h: 250 },
    Letter: { w: 215.9, h: 279.4 },
  };

  // 문서 종류별 기본값 (doctype)
  const DOC_TYPE_DEFAULTS = {
    report: { margin: '25 20 25 20', numbering: 'korean', font: 'body', size: 'A4' },
    official: { margin: '20 20 20 20', numbering: 'korean', font: 'body', size: 'A4' },
    paper: { margin: '30 25 30 25', numbering: 'decimal', font: 'serif', size: 'A4' },
    resume: { margin: '20 18 20 18', numbering: 'none', font: 'body', size: 'A4' },
    plan: { margin: '22 20 22 20', numbering: 'korean', font: 'body', size: 'A4' },
    letter: { margin: '30 25 30 25', numbering: 'none', font: 'serif', size: 'A4' },
  };

  const A = (type, desc, extra) => Object.assign({ type, desc }, extra || {});
  // 거의 모든 요소에 쓸 수 있는 공통 속성 (문서용)
  const COMMON = {
    id: A('text', '앵커 id. xref to·cite ref 가 이 이름을 가리킵니다.'),
    class: A('text', 'CSS 클래스 (doc.css 의 미리 정의된 것: note, small, lead, center 등)'),
    align: A('enum', '정렬', { values: ALIGNS }),
    color: A('text', '글자색 (#333 또는 이름)'),
    size: A('number', '글자 크기(pt). 본문을 기준으로 한 상대 크기'),
    bg: A('text', '배경색'),
    w: A('text', '너비 (예: 60%, 80mm)'),
    h: A('text', '높이 (예: 40mm)'),
    pad: A('text', '안쪽 여백 (mm)'),
    radius: A('text', '모서리 둥글기'),
    keep: A('bool', 'keep="true" 면 쪽을 넘겨서라도 이 블록은 쪼개지 않습니다'),
    break: A('enum', '이 블록 앞에서 쪽 나눔', { values: BREAKS }),
    indent: A('text', '왼쪽 들여쓰기 (mm)'),
  };

  const TAGS = {
    doc: {
      desc: '문서 전체 (최상위 요소, 필수). 여기서 쪽 여백·번호·글꼴을 정합니다.',
      attrs: {
        title: A('text', '문서 제목'),
        subtitle: A('text', '부제'),
        author: A('text', '지은이/작성자'),
        date: A('text', '날짜 (예: 2026-12-06)'),
        theme: A('text', '테마: ' + THEMES.join(', ') + ' 또는 <theme>로 만든 이름'),
        size: A('enum', '종이 크기', { values: SIZES }),
        orient: A('enum', '방향', { values: ORIENTS }),
        mode: A('enum', 'page=A4 쪽 문서(기본), flow=폭 가변 웹 문서', { values: MODES }),
        lang: A('text', '언어 (기본 ko)'),
        margin: A('text', '여백 mm "위 오른쪽 아래 왼쪽" (기본 25 20 25 20)'),
        font: A('enum', '본문 글꼴 계열', { values: FONTS }),
        numbering: A('enum', '제목 번호 체계: korean=1.→가.→1)→가)→(1)→(가) / decimal=1→1.1→1.1.1 / none', { values: NUMBERINGS }),
        doctype: A('enum', '문서 종류 → 템플릿 기본값(여백·번호·글꼴)을 적용', { values: DOCTYPES }),
        header: A('text', '모든 쪽 머리말 문구 (또는 <header> 요소)'),
        footer: A('text', '모든 쪽 꼬리말 문구 (또는 <footer> 요소)'),
        startpage: A('number', '쪽 번호 시작 (기본 1)'),
      },
      example: '<doc title="보고서 제목" author="홍길동" date="2026-12-06" size="A4" mode="page" numbering="korean" doctype="report">…</doc>',
    },
    theme: {
      desc: '사용자 정의 테마. <doc> 안에 두고 doc theme="이름" 으로 씁니다.',
      attrs: {
        name: A('text', '테마 이름 (필수)', { required: true }),
        base: A('enum', '바탕 테마', { values: THEMES }),
        accent: A('text', '강조색'), accent2: A('text', '보조 강조색'),
        bg: A('text', '쪽 배경색'), fg: A('text', '본문 글자색'),
        font: A('text', '본문 글꼴'), 'font-heading': A('text', '제목 글꼴'),
        c1: A('text', '차트 색1'), c2: A('text', '차트 색2'), c3: A('text', '차트 색3'),
        c4: A('text', '차트 색4'), c5: A('text', '차트 색5'), c6: A('text', '차트 색6'),
      },
      example: '<theme name="tray-navy" base="tray-white" accent="#1d4ed8" font="Pretendard"/>',
    },
    meta: {
      desc: '머리 정보(키/값). 키워드·학교·과목·학번 등. 본문에는 보이지 않고 export 메타데이터로 쓰입니다.',
      attrs: {
        name: A('text', '키 이름 (name 또는 key)'),
        key: A('text', '키 이름 (name과 같음)'),
        content: A('text', '값 (content 또는 value)'),
        value: A('text', '값 (content와 같음)'),
        label: A('text', '표에 표시할 한국어 이름'),
      },
      example: '<meta name="school" content="Springfield High School"/>',
    },
    vars: { desc: '변수 묶음. 자식으로 <v>를 둡니다.', attrs: {}, example: '<vars><v name="학교명">트레이고</v></vars>' },
    v: {
      desc: '변수. <vars> 안에서는 값을 담고, 본문에서는 <v name="…"/> 로 그 값을 찍습니다. {{이름}} 도 같습니다.',
      attrs: { name: A('text', '변수 이름 (필수)', { required: true }), default: A('text', '본문용 기본값') },
      example: '<p>안녕하세요, <v name="학교명"/>입니다.</p>',
    },
    cover: {
      desc: '표지. 첫 쪽에 그려지며 쪽 번호를 세지 않습니다.',
      attrs: { title: A('text', '표지 제목(없으면 doc title)'), subtitle: A('text', '부제'), org: A('text', '기관명'), date: A('text', '날짜'), author: A('text', '이름') },
      example: '<cover org="트레이고" title="2026 사업 계획서" author="홍길동" date="2026-12-06"/>',
    },
    toc: {
      desc: '목차(자동 생성). depth 만큼 제목을 모으고 쪽 번호를 채웁니다.',
      attrs: { depth: A('number', '몇 단계 제목까지 (1~6, 기본 3)'), title: A('text', '목차 제목 (기본 "목차")'), pagebreak: A('bool', '뒤에서 쪽 나눔') },
      example: '<toc depth="3"/>',
    },
    header: { desc: '머리말(모든 쪽). {page} {pages} {title} {author} 를 쓸 수 있습니다.', attrs: { align: A('enum', '정렬', { values: ALIGNS }), rule: A('bool', '아래 구분선') }, example: '<header align="right">{title}</header>' },
    footer: { desc: '꼬리말(모든 쪽). {page} {pages} 를 쓸 수 있습니다.', attrs: { align: A('enum', '정렬', { values: ALIGNS }), rule: A('bool', '위 구분선') }, example: '<footer align="center">{page} / {pages}</footer>' },
    section: {
      desc: '장/절 묶음. break="page" 면 새 쪽에서 시작합니다.',
      attrs: { id: A('text', '장 id (xref 대상)'), title: A('text', '장 제목(없으면 첫 h1)'), break: A('enum', '쪽 나눔', { values: BREAKS }), orient: A('enum', '이 구간만 방향 바꾸기(2차 목표)', { values: ORIENTS }), numbering: A('enum', '이 구간 번호 체계', { values: NUMBERINGS }) },
      example: '<section id="ch1" break="page"><h1>서론</h1><p>…</p></section>',
    },
    h1: { desc: '1단계 제목 (장). numbering 에 따라 "1." / "1." / 번호 없음.', attrs: {} },
    h2: { desc: '2단계 제목 (절). korean 은 "가."', attrs: {} },
    h3: { desc: '3단계 제목. korean 은 "1)"', attrs: {} },
    h4: { desc: '4단계 제목. korean 은 "가)"', attrs: {} },
    h5: { desc: '5단계 제목. korean 은 "(1)"', attrs: {} },
    h6: { desc: '6단계 제목. korean 은 "(가)"', attrs: {} },
    p: { desc: '문단. 쪽이 넘치면 줄 단위로 나뉘고 고아/과부(2줄)를 막습니다.', attrs: {} },
    b: { desc: '굵게', attrs: {} }, i: { desc: '기울임', attrs: {} }, u: { desc: '밑줄', attrs: {} },
    s: { desc: '취소선', attrs: {} }, mark: { desc: '형광펜', attrs: {} },
    sup: { desc: '위첨자', attrs: {} }, sub: { desc: '아래첨자', attrs: {} },
    a: { desc: '링크', attrs: { href: A('text', '주소') } },
    br: { desc: '줄바꿈', attrs: {} }, hr: { desc: '가로 구분선', attrs: {} },
    span: { desc: '인라인 묶음. style 은 쓰지 말고 color/size/weight 를 쓰세요.', attrs: { weight: A('number', '글자 굵기'), small: A('bool', '작은 글씨') } },
    small: { desc: '작은 글씨', attrs: {} },
    ul: { desc: '글머리 목록 (중첩 가능)', attrs: {} },
    ol: { desc: '번호 목록 (중첩 가능). start 로 시작 번호를 정합니다.', attrs: { start: A('number', '시작 번호'), type: A('text', '번호 모양 (1, a, A, i)') } },
    li: { desc: '목록 항목. 안에 <p>나 <ul>을 넣을 수 있습니다.', attrs: { value: A('text', '이 항목의 번호/기호를 직접 지정') } },
    quote: { desc: '인용문', attrs: { by: A('text', '출처') } },
    img: { desc: '그림. 상대 경로는 작업 폴더 기준.', attrs: { src: A('text', '경로 (필수)', { required: true }), alt: A('text', '대체 텍스트'), caption: A('text', '캡션'), w: A('text', '너비 (mm 또는 %)'), align: A('enum', '정렬', { values: ALIGNS }) }, example: '<img src="images/chart.png" caption="그림 1. 매출 추이" w="120"/>' },
    figure: { desc: '그림 묶음 (그림 + 캡션). 쪽을 넘기지 않습니다.', attrs: { caption: A('text', '캡션'), align: A('enum', '정렬', { values: ALIGNS }) }, example: '<figure caption="그림 1. 구조도"><img src="a.png"/></figure>' },
    figcaption: { desc: '그림 캡션 (figure 안)', attrs: {} },
    table: {
      desc: '표. <tr><th>/<td>. 머리 행은 <thead> 로 감싸면 쪽이 넘어갈 때 반복됩니다.',
      attrs: { caption: A('text', '표 제목'), data: A('text', '간단 표 데이터 (줄은 |, 칸은 ,)'), head: A('bool', 'data 첫 줄을 머리글로 (기본 true)'), align: A('enum', '표 정렬', { values: ALIGNS }), widths: A('text', '열 너비 "20,30,50" (%)'), border: A('bool', '테두리 (기본 true)'), size: A('number', '표 글자 크기(pt)') },
      example: '<table caption="표 1. 예산"><thead><tr><th>항목</th><th>금액</th></tr></thead><tbody><tr><td>인건비</td><td>1,000</td></tr></tbody></table>',
    },
    thead: { desc: '표 머리 행 묶음 (쪽 넘김 시 반복)', attrs: {} },
    tbody: { desc: '표 본문 행 묶음', attrs: {} },
    tfoot: { desc: '표 합계 행 묶음', attrs: {} },
    tr: { desc: '표의 행', attrs: {} },
    th: { desc: '표 머리칸', attrs: { colspan: A('number', '가로 병합'), rowspan: A('number', '세로 병합'), align: A('enum', '정렬', { values: ALIGNS }), w: A('text', '칸 너비') } },
    td: { desc: '표 본문칸', attrs: { colspan: A('number', '가로 병합'), rowspan: A('number', '세로 병합'), align: A('enum', '정렬', { values: ALIGNS }), w: A('text', '칸 너비') } },
    caption: { desc: '표 제목 요소 (table 안)', attrs: {} },
    pagebreak: { desc: '강제 쪽 나눔', attrs: {} },
    spacer: { desc: '빈 공간', attrs: { h: A('text', '높이 (mm)') } },
    columns: { desc: '2~3단 조판 구간', attrs: { count: A('number', '단 수 (2~3)'), gap: A('text', '단 사이 간격 (mm)') }, example: '<columns count="2"><col><p>왼쪽</p></col><col><p>오른쪽</p></col></columns>' },
    col: { desc: '단 하나 (columns 안)', attrs: {} },
    fn: { desc: '각주 (본문 안에 인라인으로). 그 쪽 아래에 모입니다.', attrs: {}, example: '<p>이 주장은 검증되었다.<fn>출처: …</fn></p>' },
    cite: { desc: '참고문헌 인용. [1] 처럼 표시되며 bibliography 의 ref 와 연결됩니다.', attrs: { ref: A('text', 'bibliography ref id (필수)', { required: true }) }, example: '<p>선행 연구<cite ref="kim2024"/>와 같다.</p>' },
    bibliography: { desc: '참고문헌 목록 (APA 정렬). 자식 <ref>.', attrs: { title: A('text', '제목 (기본 "참고문헌")') } },
    ref: { desc: '참고문헌 한 항목', attrs: { id: A('text', '인용 id (필수)', { required: true }), sort: A('text', '정렬용 저자 문자열'), year: A('text', '연도') }, example: '<ref id="kim2024" year="2024">김철수. (2024). 제목. 출판사.</ref>' },
    xref: { desc: '그림·표·장 번호 자동 참조', attrs: { to: A('text', '대상 id (필수)', { required: true }), page: A('bool', '쪽 번호도 함께 (예: 그림 1, 12쪽)') }, example: '<p><xref to="fig1"/>에서 보듯이</p>' },
    appendix: { desc: '부록 구간. 자동으로 "부록" 번호를 붙입니다.', attrs: { title: A('text', '부록 제목') }, example: '<appendix title="설문지"><p>…</p></appendix>' },
    abstract: { desc: '초록 (논문)', attrs: { title: A('text', '제목 (기본 "초록")') } },
    keywords: { desc: '키워드 줄', attrs: {} },
    chart: {
      desc: '차트 (막대/선/영역/원/도넛). 문서 폭에 맞춰 그려집니다.',
      attrs: { type: A('enum', '종류', { values: ['bar', 'line', 'area', 'pie', 'donut'] }), labels: A('text', '축 라벨 (쉼표)'), values: A('text', '값 (쉼표)'), name: A('text', '계열 이름'), title: A('text', '차트 제목'), unit: A('text', '단위'), legend: A('bool', '범례'), center: A('text', '도넛 가운데 글자'), caption: A('text', '캡션') },
      example: '<chart type="bar" title="분기 매출" labels="1Q,2Q,3Q" values="120,150,210" unit="만원"/>',
    },
    series: { desc: '차트 계열', attrs: { name: A('text', '이름'), values: A('text', '쉼표 값 (필수)', { required: true }), color: A('text', '색') } },
    d: { desc: '차트 데이터 한 점', attrs: { label: A('text', '이름 (필수)', { required: true }), v: A('number', '값 (필수)', { required: true }), color: A('text', '색') } },
    diagram: { desc: '다이어그램 코드 (flow/timeline/org)', attrs: { type: A('enum', '종류', { values: ['flow', 'timeline', 'org'] }), dir: A('enum', 'flow 방향', { values: ['LR', 'TB'] }), flow: A('text', '한 줄 문법 "A -> B -> C"'), title: A('text', '제목'), caption: A('text', '캡션') }, example: '<diagram type="flow" flow="입력 -> 처리 -> 출력"/>' },
    node: { desc: 'flow 상자', attrs: { id: A('text', 'id'), shape: A('enum', '모양', { values: ['rect', 'round', 'pill', 'diamond', 'circle'] }), color: A('text', '색'), label: A('text', '글자') } },
    edge: { desc: 'flow 화살표', attrs: { from: A('text', '시작 id (필수)', { required: true }), to: A('text', '도착 id (필수)', { required: true }), label: A('text', '글자'), dashed: A('bool', '점선') } },
    event: { desc: 'timeline 사건', attrs: { date: A('text', '시점'), title: A('text', '제목 (필수)', { required: true }) } },
    person: { desc: 'org 조직/사람', attrs: { name: A('text', '이름 (필수)', { required: true }), role: A('text', '직책') } },
    math: { desc: 'TeX 수식 (\\frac \\sqrt \\sum ^ _ 등) → MathML', attrs: { display: A('bool', '한 줄 전체 차지 (기본 true)'), size: A('number', '크기'), caption: A('text', '캡션') }, example: '<math>E = mc^2</math>' },
    code: { desc: '코드 블록. < > 를 그대로 써도 됩니다. 줄 단위로 쪽이 넘어갑니다.', attrs: { lang: A('enum', '언어', { values: LANGS }), title: A('text', '파일명'), lines: A('text', '강조할 줄 (예: 2,4-6)'), caption: A('text', '캡션') }, example: '<code lang="python" title="main.py">print("hi")</code>' },
    callout: { desc: '강조 상자', attrs: { type: A('enum', '종류', { values: CALLOUTS }), title: A('text', '제목') }, example: '<callout type="warn" title="주의">내용</callout>' },
    stat: { desc: '큰 숫자 지표', attrs: { value: A('text', '숫자 (필수)', { required: true }), label: A('text', '설명'), unit: A('text', '단위'), prefix: A('text', '앞 기호') } },
    badge: { desc: '작은 알약 라벨', attrs: {} },
    include: { desc: '다른 .kg.html 파일의 조각을 가져옵니다. 작업 폴더 안만, 순환 금지.', attrs: { src: A('text', '파일 경로 (필수)', { required: true }), part: A('text', '가져올 요소의 id (없으면 파일의 본문 전체)') }, example: '<include src="common/header-part.kg.html" part="intro"/>' },
    repeat: { desc: '데이터만큼 반복. <data> 에 JSON 배열을 넣고 for/as 로 항목 이름을 정합니다.', attrs: { for: A('text', 'data 안의 배열 이름 (필수)', { required: true }), as: A('text', '항목 변수 이름 (기본 item)'), index: A('text', '순번 변수 이름 (기본 i)'), src: A('text', 'JSON 파일 경로(선택)') }, example: '<repeat for="rows" as="r"><data>{"rows":[{"name":"가"},{"name":"나"}]}</data><p><v name="r.name"/></p></repeat>' },
    data: { desc: 'repeat 의 데이터 (JSON). 화면에는 보이지 않습니다.', attrs: { src: A('text', 'JSON 파일 경로') } },
    field: { desc: '양식 칸 (인쇄 시 빈 칸/체크박스/서명란).', attrs: { type: A('enum', '종류', { values: FIELDS }), label: A('text', '라벨'), value: A('text', '미리 채울 값'), width: A('text', '너비 (mm)'), name: A('text', '이름') }, example: '<field type="sign" label="서명"/>' },
    ins: { desc: '추가된 내용 (변경 이력 표시)', attrs: { by: A('text', '누가'), date: A('text', '언제') }, example: '<ins by="AI" date="2026-12-06">새로 넣은 문장</ins>' },
    del: { desc: '삭제된 내용 (취소선으로 표시)', attrs: { by: A('text', '누가'), date: A('text', '언제') } },
    sheet: { desc: '코셀 시트를 계산된 값으로 표로 넣습니다(파일이 바뀌면 문서도 갱신).', attrs: { src: A('text', '코셀 파일 (.cs.html)'), range: A('text', '범위 (성적!A1:E4)'), caption: A('text', '표 제목') }, example: '<sheet src="grades.cs.html" range="성적!A1:E4" caption="표 1"/>' },
  };

  const NO_COMMON = new Set(['doc', 'theme', 'meta', 'vars', 'v', 'series', 'd', 'edge', 'node', 'event', 'person', 'include', 'repeat', 'data', 'doctor']);
  const VOIDISH = new Set(['pagebreak', 'hr', 'img', 'br', 'spacer', 'spacer', 'toc', 'cover', 'header', 'footer', 'include', 'v', 'fn', 'cite', 'xref', 'field', 'sheet', 'meta']);

  function allowedAttrs(tag) {
    const def = TAGS[tag];
    if (!def) return null;
    return Object.assign({}, NO_COMMON.has(tag) ? {} : COMMON, def.attrs || {});
  }

  function lev(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  function suggest(word, list) {
    let best = null, bd = 99;
    for (const w of list) { const d = lev(String(word), w); if (d < bd) { bd = d; best = w; } }
    return bd <= Math.max(2, Math.floor(String(word).length / 3)) ? best : null;
  }

  const isNum = v => v !== '' && !isNaN(Number(v));
  const isBool = v => v === '' || v === 'true' || v === 'false';
  const isTrue = v => v != null && v !== 'false';

  function findDoc(parsed) { return P.findDoc ? P.findDoc(parsed) : P.els(parsed.root, 'doc')[0] || null; }

  /** 문서의 실제 설정(doctype 기본값 → doc 속성 순서로 덮어쓰기) */
  function docSettings(doc) {
    const a = (doc && doc.attrs) || {};
    const dt = DOC_TYPE_DEFAULTS[a.doctype] || {};
    const pick = (k, dflt) => (a[k] != null && a[k] !== '' ? a[k] : (dt[k] != null ? dt[k] : dflt));
    const size = String(pick('size', 'A4'));
    const orient = String(pick('orient', 'portrait'));
    const paper = PAPER[size] || PAPER.A4;
    const mm = String(pick('margin', '25 20 25 20')).trim().split(/[\s,]+/).map(x => parseFloat(x)).filter(x => !isNaN(x));
    const margin = { top: mm[0], right: mm[1] != null ? mm[1] : mm[0], bottom: mm[2] != null ? mm[2] : mm[0], left: mm[3] != null ? mm[3] : (mm[1] != null ? mm[1] : mm[0]) };
    return {
      size, orient, paper, margin,
      mode: String(pick('mode', 'page')),
      theme: a.theme || 'tray-white',
      font: String(pick('font', 'body')),
      numbering: String(pick('numbering', 'korean')),
      doctype: a.doctype || '',
      lang: a.lang || 'ko',
      startpage: Math.max(1, parseInt(a.startpage) || 1),
      title: a.title || '', subtitle: a.subtitle || '', author: a.author || '', date: a.date || '',
      header: a.header || '', footer: a.footer || '',
    };
  }

  /**
   * 파싱된 문서를 점검합니다.
   * @param opts.checkFile(rel) => boolean   작업 폴더 안 파일 존재 확인
   * @param opts.vars  외부에서 주입한 변수(있으면 미정의 경고 판단에 사용)
   */
  function validate(parsed, opts) {
    opts = opts || {};
    const out = parsed.diagnostics.slice();
    const add = (level, node, message) => out.push({ level, line: (node && node.line) || 1, message });
    const doc = findDoc(parsed);
    if (!doc) {
      out.push({ level: 'error', line: 1, message: '최상위에 <doc> 요소가 없습니다. 파일 전체를 <doc title="…"> … </doc> 로 감싸세요.' });
      return out;
    }
    P.els(parsed.root).forEach(e => { if (e !== doc) add('warn', e, `<doc> 밖에 있는 <${e.tag}> 는 무시됩니다.`); });

    const themeNames = new Set(THEMES);
    P.els(doc, 'theme').forEach(t => { if (t.attrs.name) themeNames.add(t.attrs.name); });
    if (doc.attrs.theme && !themeNames.has(doc.attrs.theme)) {
      const s = suggest(doc.attrs.theme, [...themeNames]);
      add('error', doc, `알 수 없는 테마 "${doc.attrs.theme}". 사용 가능: ${[...themeNames].join(', ')}${s ? ` (혹시 "${s}"?)` : ''}`);
    }
    const ids = new Map();       // id -> node
    const refIds = new Set();    // bibliography ref
    const varDefs = new Set();
    const varUses = [];
    const xrefs = [];
    const cites = [];
    const sheets = [];

    // 1단계: id·ref·변수 정의 수집
    P.walk(doc, node => {
      if (node.type !== 'el') return;
      const a = node.attrs || {};
      if (node.tag === 'v' && a.name) {
        // <vars> 안이면 정의, 아니면 사용
        varDefs.add(a.name);
      }
      if (a.id) {
        if (ids.has(a.id)) add('warn', node, `id "${a.id}" 가 중복되었습니다. xref 가 엉뚱한 곳을 가리킬 수 있습니다.`);
        else ids.set(a.id, node);
      }
      if (node.tag === 'ref' && a.id) refIds.add(a.id);
    });

    // 2단계: 본문 점검
    P.walk(doc, (node, depth) => {
      if (node.type !== 'el' || node === doc) return;
      const tag = node.tag;
      const def = TAGS[tag];
      const a = node.attrs || {};
      if (!def) {
        const s = suggest(tag, Object.keys(TAGS));
        add('warn', node, `알 수 없는 태그 <${tag}>.${s ? ` 혹시 <${s}> 인가요?` : ''} (일반 요소처럼 표시됩니다)`);
        return;
      }
      const allowed = allowedAttrs(tag);
      for (const [k, v] of Object.entries(a)) {
        if (k.startsWith('data-') || k.startsWith('aria-')) continue;
        const spec = allowed[k];
        if (!spec) {
          const s = suggest(k, Object.keys(allowed));
          add('warn', node, `<${tag}>에 알 수 없는 속성 "${k}".${s ? ` 혹시 "${s}"?` : ''}`);
          continue;
        }
        if (spec.type === 'enum' && spec.values && !spec.values.includes(v)) {
          const s = suggest(v, spec.values);
          add('error', node, `<${tag} ${k}="${v}"> 값이 올바르지 않습니다. 가능한 값: ${spec.values.join(', ')}${s ? ` (혹시 "${s}"?)` : ''}`);
        } else if (spec.type === 'number' && v !== '' && !isNum(v)) {
          add('error', node, `<${tag} ${k}="${v}"> 은(는) 숫자여야 합니다.`);
        } else if (spec.type === 'bool' && !isBool(v)) {
          add('warn', node, `<${tag} ${k}="${v}"> 은(는) true/false 여야 합니다.`);
        }
      }
      for (const [k, spec] of Object.entries(allowed)) {
        if (spec.required && a[k] === undefined) add('error', node, `<${tag}>에 필수 속성 "${k}"이(가) 없습니다.`);
      }
      // 요소별 추가 점검
      if (tag === 'img' && a.src && !/^(https?:|data:|blob:)/.test(a.src) && opts.checkFile && !opts.checkFile(a.src)) {
        add('error', node, `<img src="${a.src}"> 파일을 찾을 수 없습니다. (작업 폴더 기준 경로)`);
      }
      if (tag === 'xref') { if (a.to) xrefs.push({ node, to: a.to }); }
      if (tag === 'cite') { if (a.ref) cites.push({ node, ref: a.ref }); }
      if (tag === 'sheet') sheets.push({ node });
      if (tag === 'table') {
        const rows = P.descendants(node, 'tr');
        if (!rows.length && !a.data) add('warn', node, '<table> 안에 <tr> 행이 없습니다.');
        const widths = a.widths ? String(a.widths).split(',') : null;
        if (widths && rows[0]) {
          const ncols = P.els(rows[0], 'th').length + P.els(rows[0], 'td').length;
          if (widths.length !== ncols) add('warn', node, `<table widths="${a.widths}"> 의 열 수(${widths.length})가 첫 행 칸 수(${ncols})와 다릅니다.`);
        }
      }
      if (tag === 'tr') {
        if (!node.parent || node.parent.tag !== 'thead' && node.parent.tag !== 'tbody' && node.parent.tag !== 'tfoot' && node.parent.tag !== 'table') {
          add('warn', node, '<tr> 은 <table> 안에 있어야 합니다.');
        }
      }
      if (tag === 'th' || tag === 'td') {
        if (!node.parent || node.parent.tag !== 'tr') add('warn', node, `<${tag}> 은 <tr> 안에 있어야 합니다.`);
      }
      if (tag === 'columns') {
        const n = parseInt(a.count) || 2;
        if (n < 2 || n > 3) add('error', node, `<columns count="${a.count}"> 는 2 또는 3 만 됩니다.`);
        const cols = P.els(node, 'col');
        if (cols.length !== n) add('error', node, `<columns count="${n}"> 인데 <col> 이 ${cols.length}개입니다. 개수를 맞춰 주세요.`);
      }
      if (tag === 'toc') {
        const d = a.depth == null ? 3 : parseInt(a.depth);
        if (isNaN(d) || d < 1 || d > 6) add('error', node, `<toc depth="${a.depth}"> 는 1~6 사이여야 합니다.`);
      }
      if (tag === 'chart') {
        const kids = P.els(node);
        const hasData = a.values || kids.some(k => k.tag === 'series' || k.tag === 'd');
        if (!hasData) add('error', node, '<chart>에 데이터가 없습니다. values="1,2,3" 또는 <series>/<d> 자식을 넣으세요.');
        const nums = [];
        if (a.values) nums.push(...a.values.split(','));
        kids.forEach(k => { if (k.tag === 'series' && k.attrs.values) nums.push(...k.attrs.values.split(',')); if (k.tag === 'd' && k.attrs.v !== undefined) nums.push(k.attrs.v); });
        if (nums.some(x => !isNum(String(x).trim()))) add('error', node, '<chart> 값에 숫자가 아닌 항목이 있습니다.');
      }
      if (tag === 'diagram') {
        const t = a.type || 'flow';
        if (t === 'flow' && !a.flow) {
          const ns = P.els(node, 'node');
          if (!ns.length) add('warn', node, 'flow 다이어그램에 <node>가 없습니다. flow="A -> B" 또는 <node>/<edge>를 쓰세요.');
          const known = new Set(ns.map(n => n.attrs.id || P.textOf(n).trim()));
          P.els(node, 'edge').forEach(e => {
            if (e.attrs.from && !known.has(e.attrs.from)) add('error', e, `edge from="${e.attrs.from}" 에 해당하는 node가 없습니다.`);
            if (e.attrs.to && !known.has(e.attrs.to)) add('error', e, `edge to="${e.attrs.to}" 에 해당하는 node가 없습니다.`);
          });
        }
        if (t === 'timeline' && !P.els(node, 'event').length) add('warn', node, 'timeline에 <event>가 없습니다.');
        if (t === 'org' && !P.els(node, 'person').length) add('warn', node, 'org에 <person>이 없습니다.');
      }
      if (tag === 'repeat') {
        if (!a.for) add('error', node, '<repeat> 에 for="배열이름" 이 필요합니다.');
        const data = P.els(node, 'data')[0];
        if (!data && !a.src) add('warn', node, '<repeat> 에 <data> 가 없습니다. 빈 데이터로 취급합니다.');
        else if (data) {
          let bad = false;
          try { const j = JSON.parse(P.textOf(data) || '{}'); if (a.for && !Array.isArray(j[a.for])) bad = true; } catch (e) { bad = true; }
          if (bad) add('error', data, '<repeat> 의 <data> JSON이 잘못되었거나 for 로 지정한 배열이 없습니다.');
        }
      }
      if (tag === 'field' && a.type && !FIELDS.includes(a.type)) { /* enum 에서 이미 잡힘 */ }
      if (tag === 'fn' && node.parent && /^h[1-6]$/.test(node.parent.tag)) add('warn', node, '제목 안의 각주는 번호가 어색해질 수 있습니다. 본문에 쓰는 것을 권합니다.');
      if (tag === 'v' && node.parent && node.parent.tag !== 'vars') {
        if (a.name) varUses.push({ node, name: a.name });
      }
      if (tag === 'header' || tag === 'footer') {
        const n = P.els(doc, tag).length;
        if (n > 1 && P.els(doc, tag)[0] !== node) add('warn', node, `<${tag}> 가 여러 개입니다. 첫 번째만 씁니다.`);
      }
    });

    // {{변수}} 사용 수집 (텍스트 노드)
    P.walk(doc, node => {
      if (node.type === 'text' && !node.closest && node.text && node.text.indexOf('{{') >= 0) {
        const re = /\{\{\s*([\w.\-가-힣]+)\s*\}\}/g; let m;
        while ((m = re.exec(node.text))) varUses.push({ node, name: m[1] });
      }
    });
    // <v> 정의(값이 있는 것)와 사용 구분: vars 안의 <v>는 정의
    const defines = new Set();
    P.walk(doc, node => { if (node.type === 'el' && node.tag === 'v' && node.parent && node.parent.tag === 'vars' && node.attrs.name) defines.add(node.attrs.name); });
    const knownVars = new Set([...defines, ...(opts.vars ? Object.keys(opts.vars) : [])]);
    const reported = new Set();
    varUses.forEach(u => {
      if (u.node.parent && u.node.parent.tag === 'vars') return;          // 정의
      if (u.name.indexOf('.') >= 0) return;                                // repeat 항목 필드 (r.name)
      if (knownVars.has(u.name) || reported.has(u.name)) return;
      reported.add(u.name);
      add('warn', u.node, `변수 "${u.name}" 이(가) 정의되지 않았습니다. <vars><v name="${u.name}">값</v></vars> 로 추가하거나 빈 값으로 둡니다.`);
    });

    // 참조 점검
    xrefs.forEach(x => {
      if (!ids.has(x.to)) {
        const s = suggest(x.to, [...ids.keys()]);
        add('error', x.node, `<xref to="${x.to}"> 대상 id를 찾을 수 없습니다.${s ? ` 혹시 "${s}"?` : ''} (그림·표·section 에 id="…" 를 넣으세요)`);
      }
    });
    cites.forEach(c => {
      if (!refIds.has(c.ref)) {
        const s = suggest(c.ref, [...refIds]);
        add('error', c.node, `<cite ref="${c.ref}"> 에 해당하는 <ref id> 가 bibliography 에 없습니다.${s ? ` 혹시 "${s}"?` : ''}`);
      }
    });
    if (!P.els(doc, 'ref').length) { /* 참고문헌 없음은 정상 */ }
    sheets.forEach(s => { if (!s.node.attrs.src) add('error', s.node, '<sheet> 에 src(.cs.html) 속성이 필요합니다.'); });

    // 제목 단계 건너뜀 (h1 → h3)
    let prevLevel = 0, prevNode = null;
    P.walk(doc, node => {
      if (node.type !== 'el') return;
      const m = /^h([1-6])$/.exec(node.tag);
      if (!m) return;
      const lv = +m[1];
      if (prevLevel && lv > prevLevel + 1) add('warn', node, `제목 단계를 건너뛰었습니다 (h${prevLevel} 다음에 h${lv}). 목차와 번호가 어색해집니다.`);
      prevLevel = lv; prevNode = node;
    });

    // 내용 없음
    const bodyish = P.els(doc).filter(e => !['theme', 'meta', 'vars', 'header', 'footer'].includes(e.tag));
    if (!bodyish.length) add('warn', doc, '문서에 내용이 없습니다. <cover>/<toc>/<section> 을 넣으세요.');
    if (opts.checkFile) {
      P.walk(doc, node => {
        if (node.type === 'el' && node.tag === 'include' && node.attrs.src && !opts.checkFile(node.attrs.src)) {
          add('error', node, `<include src="${node.attrs.src}"> 파일을 찾을 수 없습니다.`);
        }
      });
    }
    return out;
  }

  /** AI가 읽기 좋은 문법 문서 */
  function describe(tag) {
    const mk = t => {
      const d = TAGS[t];
      const own = {};
      for (const [k, v] of Object.entries(d.attrs || {})) {
        own[k] = (v.type === 'enum' ? `enum[${v.values.join('|')}]` : v.type) + (v.required ? ' (필수)' : '') + ' — ' + v.desc;
      }
      return { tag: t, desc: d.desc, attrs: own, common: !NO_COMMON.has(t), example: d.example || null };
    };
    if (tag) { if (!TAGS[tag]) return null; return mk(tag); }
    return {
      kind: 'kg', name: '코글 (TRAY Doc)', version: 1,
      docTypes: DOCTYPE_DEFAULTS(), themes: THEMES, sizes: SIZES, orients: ORIENTS, modes: MODES, numberings: NUMBERINGS,
      paper: PAPER, templates: DOCTYPES,
      commonAttrs: Object.fromEntries(Object.entries(COMMON).map(([k, v]) => [k, (v.type === 'enum' ? `enum[${v.values.join('|')}]` : v.type) + ' — ' + v.desc])),
      placeholders: { '{page}': '현재 쪽 번호', '{pages}': '전체 쪽 수', '{title}': '문서 제목', '{author}': '지은이', '{{이름}}': '변수 값' },
      tags: Object.keys(TAGS).map(mk),
    };
  }
  function DOCTYPE_DEFAULTS() {
    return Object.fromEntries(Object.entries(DOC_TYPE_DEFAULTS).map(([k, v]) => [k, v]));
  }

  return {
    THEMES, SIZES, ORIENTS, MODES, NUMBERINGS, FONTS, DOCTYPES, CALLOUTS, FIELDS, LANGS, ALIGNS, BREAKS, SCOPES,
    PAPER, DOC_TYPE_DEFAULTS, TAGS, COMMON, NO_COMMON, VOIDISH,
    validate, describe, allowedAttrs, findDoc, docSettings, suggest, isTrue,
  };
});
