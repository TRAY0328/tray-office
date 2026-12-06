/*
 * TRAY Office · 코드포인트 문법 스키마 + 검증기 (브라우저 + Node 겸용)
 * - AI가 `tray-point schema`로 문법을 조회하고, `tray-point validate`로 자기 코드를 점검합니다.
 * - 알 수 없는 태그/속성, 잘못된 값, 끊어진 참조(edge → node 등)를 줄 번호와 함께 알려줍니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'));
  else root.TraySchema = factory(root.TrayParser);
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';

  const THEMES = ['tray-white', 'tray-dark', 'tray-ocean', 'tray-sunset'];
  const LAYOUTS = ['content', 'title', 'section', 'two-col', 'three-col', 'image-left', 'image-right', 'quote', 'big', 'center', 'blank'];
  const TRANSITIONS = ['none', 'fade', 'slide', 'zoom', 'cube', 'flip', 'rise'];
  const ANIMS = ['none', 'fade', 'up', 'down', 'left', 'right', 'zoom', 'pop', 'blur'];
  const SHAPES = ['rect', 'round', 'pill', 'circle', 'triangle', 'diamond', 'hexagon', 'star', 'line', 'arrow'];
  const ICONS = ['check', 'x', 'star', 'heart', 'bolt', 'code', 'rocket', 'chart', 'user', 'users', 'lock', 'globe', 'mail', 'clock', 'info', 'warn', 'play', 'pause', 'arrow-right', 'arrow-up', 'lightbulb', 'gear', 'cloud', 'database', 'cpu', 'search', 'book', 'flag', 'sparkles', 'plus'];

  const A = (type, desc, extra) => Object.assign({ type, desc }, extra || {});
  // 거의 모든 요소에 쓸 수 있는 공통 속성
  const COMMON = {
    id: A('text', '요소 id'), class: A('text', 'CSS 클래스'), style: A('text', '추가 CSS (직접 지정)'),
    x: A('number', '절대 위치 X(px, 1920×1080 기준). x 또는 y가 있으면 자유 배치'), y: A('number', '절대 위치 Y(px)'),
    w: A('text', '너비 (숫자=px, 또는 50% 등)'), h: A('text', '높이'),
    anim: A('enum', '등장 애니메이션', { values: ANIMS }),
    step: A('number', '클릭 단계. 이 번호의 클릭에서 나타남(1부터)'),
    delay: A('number', '애니메이션 지연(ms)'), dur: A('number', '애니메이션 시간(ms)'),
    animate: A('enum', '자식 요소 일괄 애니메이션: stagger=차례로 / steps=클릭할 때마다 하나씩', { values: ['stagger', 'steps'] }),
    align: A('enum', '글자 정렬', { values: ['left', 'center', 'right'] }),
    color: A('text', '글자색'), size: A('number', '글자 크기(px)'), bg: A('text', '배경(색/그라데이션)'),
    gap: A('number', '자식 간격(px)'), pad: A('text', '안쪽 여백'), radius: A('number', '모서리 둥글기(px)'),
    shadow: A('bool', '그림자'), rotate: A('number', '회전(도)'), weight: A('number', '글자 굵기'),
  };

  const TAGS = {
    deck: { desc: '문서 전체. 파일의 최상위 요소 (필수).', attrs: {
      theme: A('text', '테마 이름: ' + THEMES.join(', ') + ' 또는 <theme>로 만든 이름'),
      title: A('text', '발표 제목'), author: A('text', '발표자'), ratio: A('enum', '화면 비율', { values: ['16:9', '4:3', '16:10'] }),
      transition: A('enum', '기본 전환 효과', { values: TRANSITIONS }), footer: A('text', '모든 슬라이드 하단 문구'),
      numbers: A('bool', '슬라이드 번호 표시'), progress: A('bool', '진행 바 표시'),
      duration: A('number', '발표 목표 시간(분) — 발표자 뷰 타이머'), lang: A('text', '언어 코드'),
    }, example: '<deck theme="tray-white" title="발표 제목" transition="fade" numbers="true" progress="true">…</deck>' },
    theme: { desc: '사용자 정의 테마. deck 안에 두고 deck theme="이름"으로 사용.', attrs: {
      name: A('text', '테마 이름(필수)', { required: true }), base: A('enum', '바탕이 될 내장 테마', { values: THEMES }),
      accent: A('text', '강조색'), accent2: A('text', '보조 강조색'), bg: A('text', '배경색/그라데이션'), fg: A('text', '글자색'),
      font: A('text', '글꼴'), 'font-display': A('text', '제목 글꼴'), radius: A('number', '둥글기'),
      c1: A('text', '차트 색1'), c2: A('text', '차트 색2'), c3: A('text', '차트 색3'), c4: A('text', '차트 색4'), c5: A('text', '차트 색5'), c6: A('text', '차트 색6'),
    }, example: '<theme name="tray-violet" base="tray-dark" accent="#a78bfa" accent2="#38bdf8" font="Pretendard"/>' },
    master: { desc: '모든 슬라이드에 깔리는 공통 요소(로고, 워터마크 등). deck 안에 둠. 자식은 x,y로 배치.', attrs: {}, example: '<master><img src="logo.png" x="1700" y="40" w="120"/></master>' },
    slide: { desc: '슬라이드 한 장.', attrs: {
      layout: A('enum', '레이아웃', { values: LAYOUTS }), transition: A('enum', '이 슬라이드로 들어올 때의 전환', { values: TRANSITIONS }),
      bg: A('text', '배경(색/그라데이션/url())'), 'bg-image': A('text', '배경 이미지 경로'), chrome: A('enum', 'off면 푸터·번호·진행바 숨김', { values: ['on', 'off'] }),
      id: A('text', '슬라이드 id'), theme: A('text', '이 슬라이드만 다른 테마'), title: A('text', '개요/목차용 제목(화면엔 안 보임)'),
      class: A('text', 'CSS 클래스'), style: A('text', '추가 CSS'), valign: A('enum', '세로 정렬', { values: ['top', 'center', 'bottom'] }),
      animate: A('enum', '직속 자식 일괄 애니메이션: stagger / steps', { values: ['stagger', 'steps'] }), master: A('enum', 'none이면 마스터 요소 숨김', { values: ['none'] }),
    }, example: '<slide layout="two-col"><h2>제목</h2><ul animate="steps"><li>하나</li></ul></slide>' },
    notes: { desc: '발표자 노트. 슬라이드 안에 두며 청중 화면에는 보이지 않음.', attrs: {}, example: '<notes>여기서 사례를 이야기한다.</notes>' },
    h1: { desc: '가장 큰 제목', attrs: {} }, h2: { desc: '제목', attrs: {} }, h3: { desc: '소제목', attrs: {} },
    p: { desc: '문단. class="sub"=부제목, class="lead"=큰 본문, class="small"=작은 글씨', attrs: {} },
    ul: { desc: '글머리 목록', attrs: {} }, ol: { desc: '번호 목록', attrs: {} }, li: { desc: '목록 항목', attrs: {} },
    b: { desc: '굵게', attrs: {} }, i: { desc: '기울임', attrs: {} }, em: { desc: '강조', attrs: {} }, strong: { desc: '강조(굵게)', attrs: {} },
    u: { desc: '밑줄', attrs: {} }, s: { desc: '취소선', attrs: {} }, mark: { desc: '형광펜', attrs: {} }, small: { desc: '작은 글씨', attrs: {} },
    sup: { desc: '위첨자', attrs: {} }, sub: { desc: '아래첨자', attrs: {} }, br: { desc: '줄바꿈', attrs: {} }, hr: { desc: '구분선', attrs: {} },
    a: { desc: '링크', attrs: { href: A('text', '주소') } }, span: { desc: '인라인 묶음', attrs: {} }, div: { desc: '일반 묶음 상자', attrs: {} },
    img: { desc: '이미지. 상대 경로는 작업폴더 기준.', attrs: { src: A('text', '이미지 경로/URL', { required: true }), alt: A('text', '대체 텍스트'), fit: A('enum', '채우기 방식', { values: ['cover', 'contain'] }) }, example: '<img src="images/a.png" w="600" radius="24"/>' },
    video: { desc: '동영상', attrs: { src: A('text', '경로', { required: true }), autoplay: A('bool', '슬라이드가 나타나면 재생'), loop: A('bool', '반복'), muted: A('bool', '음소거'), controls: A('bool', '컨트롤 표시'), poster: A('text', '썸네일') } },
    audio: { desc: '오디오(작은 재생 버튼으로 표시)', attrs: { src: A('text', '경로', { required: true }), autoplay: A('bool', '자동 재생'), loop: A('bool', '반복'), title: A('text', '표시 이름') } },
    shape: { desc: '도형. 안에 글자를 넣을 수 있음.', attrs: { type: A('enum', '도형 종류', { values: SHAPES }), fill: A('text', '채우기 색'), stroke: A('text', '테두리 색'), 'stroke-width': A('number', '테두리 두께') }, example: '<shape type="pill" x="200" y="300" w="300" h="80" fill="var(--accent)">라벨</shape>' },
    box: { desc: '카드 상자.', attrs: { variant: A('enum', '모양', { values: ['card', 'glass', 'outline', 'solid', 'accent'] }), tilt: A('bool', '마우스를 따라 3D로 기울어짐'), title: A('text', '상단 작은 제목') }, example: '<box variant="glass" tilt="true"><h3>제목</h3><p>내용</p></box>' },
    grid: { desc: '격자 배치.', attrs: { cols: A('number', '열 개수(기본 2)') }, example: '<grid cols="3" gap="32"><box>…</box><box>…</box><box>…</box></grid>' },
    row: { desc: '가로 배치(flex).', attrs: { justify: A('enum', '가로 정렬', { values: ['start', 'center', 'end', 'between', 'around'] }), valign: A('enum', '세로 정렬', { values: ['start', 'center', 'end', 'stretch'] }), wrap: A('bool', '줄바꿈') } },
    col: { desc: '세로 배치(flex).', attrs: { justify: A('enum', '세로 정렬', { values: ['start', 'center', 'end', 'between', 'around'] }), valign: A('enum', '가로 정렬', { values: ['start', 'center', 'end', 'stretch'] }), flex: A('number', '남는 공간 비율') } },
    spacer: { desc: '빈 공간', attrs: {} }, divider: { desc: '구분선', attrs: {} },
    stat: { desc: '큰 숫자 지표. count="true"면 0에서 올라가는 애니메이션.', attrs: { value: A('number', '숫자(필수)', { required: true }), label: A('text', '설명'), unit: A('text', '단위(%, 명 …)'), prefix: A('text', '앞 기호(+ 등)'), count: A('bool', '카운트업'), decimals: A('number', '소수 자릿수') }, example: '<stat value="32" unit="%" prefix="+" label="매출 증가" count="true"/>' },
    quote: { desc: '인용문.', attrs: { by: A('text', '출처') }, example: '<quote by="스티브 잡스">Stay hungry.</quote>' },
    callout: { desc: '강조 상자.', attrs: { type: A('enum', '종류', { values: ['info', 'warn', 'success', 'tip'] }), title: A('text', '제목') } },
    badge: { desc: '작은 알약 라벨.', attrs: {} },
    bar: { desc: '진행 막대.', attrs: { value: A('number', '값', { required: true }), max: A('number', '최대(기본 100)'), label: A('text', '라벨') } },
    code: { desc: '코드 블록(문법 강조). 내용은 그대로 읽히므로 < > 를 그냥 써도 됩니다.', attrs: { lang: A('enum', '언어', { values: ['js', 'ts', 'python', 'py', 'html', 'css', 'json', 'bash', 'sh', 'c', 'cpp', 'java', 'text'] }), title: A('text', '파일명 표시'), lines: A('text', '강조할 줄 예: 2,4-6') }, example: '<code lang="python" title="main.py">print("안녕")</code>' },
    table: { desc: '표. <tr><th>/<td> 사용, 또는 data="머리1,머리2|값,값|값,값".', attrs: { data: A('text', '간단 표 데이터. 줄은 |, 칸은 ,'), head: A('bool', 'data의 첫 줄을 머리글로(기본 true)') } },
    tr: { desc: '표의 행', attrs: {} }, th: { desc: '표 머리칸', attrs: {} }, td: { desc: '표 칸', attrs: {} },
    thead: { desc: '표 머리', attrs: {} }, tbody: { desc: '표 본문', attrs: {} },
    chart: { desc: '차트 (막대/선/영역/원/도넛). 데이터는 속성이나 <series>/<d> 자식으로.', attrs: {
      type: A('enum', '종류', { values: ['bar', 'line', 'area', 'pie', 'donut'] }), labels: A('text', '가로축 라벨(쉼표 구분)'),
      values: A('text', '값(쉼표 구분, 한 계열일 때)'), name: A('text', '계열 이름'), title: A('text', '차트 제목'),
      unit: A('text', '값 단위'), legend: A('bool', '범례 표시'), src: A('text', '코셀 파일(.cs.html) — 시트 데이터에 연결'), data: A('text', '코셀 범위: 성적!B1:D1,성적!B4:D4'), center: A('text', '도넛 가운데 글자'),
    }, example: '<chart type="bar" title="월별 매출" labels="1월,2월,3월" values="120,150,210" unit="만원"/>' },
    series: { desc: '차트의 데이터 계열.', attrs: { name: A('text', '계열 이름'), values: A('text', '쉼표 구분 값', { required: true }), color: A('text', '색') } },
    d: { desc: '차트의 데이터 한 점(원/도넛/단일 계열).', attrs: { label: A('text', '이름', { required: true }), v: A('number', '값', { required: true }), color: A('text', '색') } },
    diagram: { desc: '다이어그램을 코드로. 자동 배치됨. flow=흐름도, timeline=타임라인, org=조직도.', attrs: {
      type: A('enum', '종류', { values: ['flow', 'timeline', 'org'] }), dir: A('enum', 'flow 방향', { values: ['LR', 'TB'] }),
      flow: A('text', 'flow 한 줄 문법: "A -> B -> C; B -> D"'),
    }, example: '<diagram type="flow" flow="입력 -> 처리 -> 출력; 처리 -> 로그"/>' },
    node: { desc: 'flow 다이어그램의 상자.', attrs: { id: A('text', '식별자(edge에서 참조)'), shape: A('enum', '모양', { values: ['rect', 'round', 'pill', 'diamond', 'circle'] }), color: A('text', '색(숫자 1~6=팔레트 / 또는 색상값)'), label: A('text', '글자(없으면 태그 안 텍스트)') } },
    edge: { desc: 'flow 다이어그램의 화살표.', attrs: { from: A('text', '시작 node id', { required: true }), to: A('text', '도착 node id', { required: true }), label: A('text', '화살표 글자'), dashed: A('bool', '점선') } },
    event: { desc: 'timeline의 사건.', attrs: { date: A('text', '날짜/시점'), title: A('text', '제목', { required: true }) } },
    person: { desc: 'org 조직도의 사람/조직. 중첩하면 하위 조직.', attrs: { name: A('text', '이름', { required: true }), role: A('text', '직책') } },
    icon: { desc: '아이콘.', attrs: { name: A('enum', '이름', { values: ICONS, required: true }), size: A('number', '크기(px)'), color: A('text', '색') }, example: '<icon name="rocket" size="64"/>' },
    math: { desc: 'TeX 수식 (\\frac \\sqrt \\sum \\int ^ _ 그리스 문자 등).', attrs: { size: A('number', '크기') }, example: '<math>E = mc^2</math>' },
    particles: { desc: '슬라이드 배경 파티클 효과. 저사양에서는 자동으로 줄거나 꺼짐.', attrs: { type: A('enum', '종류', { values: ['stars', 'network', 'snow', 'bubbles', 'glow'] }), count: A('number', '개수'), color: A('text', '색') }, example: '<particles type="network" count="70"/>' },
    reveal: { desc: '클릭하면 펼쳐지는 카드 묶음(아코디언).', attrs: {} },
    card: { desc: 'reveal 안의 카드.', attrs: { title: A('text', '제목(필수)', { required: true }), open: A('bool', '처음부터 펼침') } },
    quiz: { desc: '퀴즈. <opt>를 자식으로, answer는 정답 번호(1부터).', attrs: { question: A('text', '질문', { required: true }), answer: A('number', '정답 번호', { required: true }) } },
    poll: { desc: '현장 투표(이 화면 안에서만 집계). <opt>를 자식으로.', attrs: { question: A('text', '질문', { required: true }) } },
    opt: { desc: 'quiz/poll의 선택지.', attrs: {} },
    tabs: { desc: '탭 전환 영역. <tab title="..."> 자식.', attrs: {} },
    tab: { desc: 'tabs 안의 탭.', attrs: { title: A('text', '탭 이름(필수)', { required: true }) } },
  };

  // 공통 속성이 적용되지 않는 태그
  const NO_COMMON = new Set(['deck', 'theme', 'slide', 'notes', 'series', 'd', 'edge', 'node', 'event', 'person', 'opt', 'master']);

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
    for (const w of list) { const d = lev(word, w); if (d < bd) { bd = d; best = w; } }
    return bd <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
  }

  const isNum = v => v !== '' && !isNaN(Number(v));
  const isBool = v => v === '' || v === 'true' || v === 'false';

  /**
   * 파싱된 문서를 점검해 진단 목록을 돌려줍니다.
   * @returns {Array<{level:'error'|'warn'|'info', line:number, col?:number, message:string}>}
   */
  function validate(parsed, opts) {
    opts = opts || {};
    const out = parsed.diagnostics.slice();
    const add = (level, node, message) => out.push({ level, line: node.line || 1, message });
    const deck = P.findDeck(parsed);
    if (!deck) {
      out.push({ level: 'error', line: 1, message: '최상위에 <deck> 요소가 없습니다. 파일 전체를 <deck theme="tray-white"> … </deck> 로 감싸세요.' });
      return out;
    }
    // 최상위에는 deck 하나만
    P.els(parsed.root).forEach(e => { if (e !== deck) add('warn', e, `<deck> 밖에 있는 <${e.tag}> 는 무시됩니다.`); });

    const themeNames = new Set(THEMES);
    P.els(deck, 'theme').forEach(t => { if (t.attrs.name) themeNames.add(t.attrs.name); });
    if (deck.attrs.theme && !themeNames.has(deck.attrs.theme)) {
      const s = suggest(deck.attrs.theme, [...themeNames]);
      add('error', deck, `알 수 없는 테마 "${deck.attrs.theme}". 사용 가능: ${[...themeNames].join(', ')}${s ? ` (혹시 "${s}"?)` : ''}`);
    }
    const slides = P.els(deck, 'slide');
    if (!slides.length) add('warn', deck, '<slide>가 하나도 없습니다.');
    const seenIds = new Set();

    P.walk(deck, (node, depth) => {
      if (node.type !== 'el' || node === deck) return;
      const tag = node.tag;
      const def = TAGS[tag];
      if (!def) {
        const s = suggest(tag, Object.keys(TAGS));
        add('warn', node, `알 수 없는 태그 <${tag}>.${s ? ` 혹시 <${s}> 인가요?` : ''} (일반 요소처럼 표시됩니다)`);
        return;
      }
      const allowed = allowedAttrs(tag);
      for (const [k, v] of Object.entries(node.attrs)) {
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
        if (spec.required && node.attrs[k] === undefined) add('error', node, `<${tag}>에 필수 속성 "${k}"이(가) 없습니다.`);
      }
      if (tag === 'slide') {
        if (node.attrs.id) { if (seenIds.has(node.attrs.id)) add('warn', node, `슬라이드 id "${node.attrs.id}"가 중복되었습니다.`); seenIds.add(node.attrs.id); }
        if (node.attrs.theme && !themeNames.has(node.attrs.theme)) add('error', node, `알 수 없는 테마 "${node.attrs.theme}".`);
      }
      if (tag === 'chart') {
        if (node.attrs.src && !node.attrs.data) add('error', node, '<chart src> 에는 data="시트!B1:D1,시트!B4:D4" 범위가 필요합니다.');
        const kids = P.els(node);
        const hasData = node.attrs.values || kids.some(k => k.tag === 'series' || k.tag === 'd');
        if (!hasData && !node.attrs.src) add('error', node, '<chart>에 데이터가 없습니다. values="1,2,3" 또는 <series>/<d> 자식을 넣으세요.');
        const nums = [];
        if (node.attrs.values) nums.push(...node.attrs.values.split(','));
        kids.forEach(k => { if (k.tag === 'series' && k.attrs.values) nums.push(...k.attrs.values.split(',')); if (k.tag === 'd' && k.attrs.v !== undefined) nums.push(k.attrs.v); });
        if (nums.some(x => !isNum(x.trim()))) add('error', node, '<chart> 값에 숫자가 아닌 항목이 있습니다.');
        const type = node.attrs.type || 'bar';
        if ((type === 'bar' || type === 'line' || type === 'area') && node.attrs.labels) {
          const nl = node.attrs.labels.split(',').length;
          const lens = [];
          if (node.attrs.values) lens.push(node.attrs.values.split(',').length);
          kids.filter(k => k.tag === 'series').forEach(k => lens.push((k.attrs.values || '').split(',').length));
          if (lens.some(l => l !== nl)) add('warn', node, `labels(${nl}개)와 값의 개수가 다릅니다.`);
        }
      }
      if (tag === 'diagram') {
        const type = node.attrs.type || 'flow';
        if (type === 'flow' && !node.attrs.flow) {
          const ids = new Set(P.els(node, 'node').map((n, i) => n.attrs.id || P.textOf(n).trim()));
          if (!ids.size) add('warn', node, 'flow 다이어그램에 <node>가 없습니다. flow="A -> B" 속성을 쓰거나 <node>/<edge>를 넣으세요.');
          P.els(node, 'edge').forEach(e => {
            if (e.attrs.from && !ids.has(e.attrs.from)) add('error', e, `edge from="${e.attrs.from}" 에 해당하는 node가 없습니다.`);
            if (e.attrs.to && !ids.has(e.attrs.to)) add('error', e, `edge to="${e.attrs.to}" 에 해당하는 node가 없습니다.`);
          });
        }
        if (type === 'timeline' && !P.els(node, 'event').length) add('warn', node, 'timeline에 <event>가 없습니다.');
        if (type === 'org' && !P.els(node, 'person').length) add('warn', node, 'org에 <person>이 없습니다.');
      }
      if (tag === 'quiz') {
        const n = P.els(node, 'opt').length;
        if (n < 2) add('error', node, '<quiz>에는 <opt>가 2개 이상 필요합니다.');
        if (isNum(node.attrs.answer || '') && (Number(node.attrs.answer) < 1 || Number(node.attrs.answer) > n)) add('error', node, `quiz answer="${node.attrs.answer}"가 선택지 개수(${n}) 범위를 벗어났습니다.`);
      }
      if (tag === 'poll' && P.els(node, 'opt').length < 2) add('error', node, '<poll>에는 <opt>가 2개 이상 필요합니다.');
      if (tag === 'reveal' && !P.els(node, 'card').length) add('warn', node, '<reveal>에 <card>가 없습니다.');
      if (opts.checkFile && (tag === 'img' || tag === 'video' || tag === 'audio') && node.attrs.src && !/^(https?:|data:|blob:)/.test(node.attrs.src)) {
        if (!opts.checkFile(node.attrs.src)) add('error', node, `<${tag} src="${node.attrs.src}"> 파일을 찾을 수 없습니다.`);
      }
    });

    // 클릭 단계 점검: step이 1부터 빈틈없이 이어지는지
    slides.forEach(sl => {
      const steps = new Set();
      P.walk(sl, nd => { if (nd.type === 'el' && nd.attrs && isNum(nd.attrs.step || '')) steps.add(Number(nd.attrs.step)); });
      if (steps.size) {
        const mx = Math.max(...steps);
        for (let k = 1; k <= mx; k++) if (!steps.has(k)) { add('info', sl, `step ${k}번이 비어 있습니다 (클릭 한 번이 아무 효과 없이 지나갑니다).`); break; }
      }
      const kids = P.els(sl).filter(k => k.tag !== 'notes' && k.tag !== 'particles');
      if (!kids.length) add('warn', sl, '비어 있는 슬라이드입니다.');
    });
    return out;
  }

  /** AI가 읽기 좋게 문법 전체(또는 특정 태그)를 문서로 돌려줌 */
  function describe(tag) {
    const mk = (t) => {
      const d = TAGS[t];
      const attrs = Object.assign({}, NO_COMMON.has(t) ? {} : { '(공통 속성)': 'x y w h anim step delay dur animate align color size bg gap pad radius shadow rotate weight class style id' }, {});
      const own = {};
      for (const [k, v] of Object.entries(d.attrs || {})) {
        own[k] = (v.type === 'enum' ? `enum[${v.values.join('|')}]` : v.type) + (v.required ? ' (필수)' : '') + ' — ' + v.desc;
      }
      return { tag: t, desc: d.desc, attrs: own, common: NO_COMMON.has(t) ? false : true, example: d.example || null };
    };
    if (tag) { if (!TAGS[tag]) return null; return mk(tag); }
    return {
      themes: THEMES, layouts: LAYOUTS, transitions: TRANSITIONS, animations: ANIMS, icons: ICONS,
      commonAttrs: Object.fromEntries(Object.entries(COMMON).map(([k, v]) => [k, (v.type === 'enum' ? `enum[${v.values.join('|')}]` : v.type) + ' — ' + v.desc])),
      tags: Object.keys(TAGS).map(mk),
    };
  }

  return { THEMES, LAYOUTS, TRANSITIONS, ANIMS, SHAPES, ICONS, TAGS, COMMON, validate, describe, allowedAttrs };
});
