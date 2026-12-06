/*
 * TRAY Point · MCP 서버 (stdio, JSON-RPC 2.0, 외부 라이브러리 없음)
 *   Claude Code 같은 AI 도구가 이 프로그램의 기능을 "도구"로 자동 인식해서 직접 호출합니다.
 *   등록: claude mcp add tray-point -- node <경로>/bin/tray-point.js mcp --root <작업폴더>
 */
'use strict';
const fs = require('fs');
const ops = require('./ops.js');
const tools = require('./tools.js');
const docOps = require('./doc-ops.js');
const docTools = require('./doc-tools.js');
const sheetOps = require('./sheet-ops.js');
const sheetTools = require('./sheet-tools.js');
const S = require('../engine/schema.js');
const I = require('../engine/i18n-messages.js');
const t = I.t, tr = I.tr;
const videoOps = () => require('./cut-ops.js');

// One paragraph per subject; translated as a whole so the MCP client gets one language.
const INSTRUCTIONS_PARAGRAPHS = [`TRAY Point: 코드(HTML 비슷한 <deck><slide> 마크업)로 발표 자료를 만드는 도구입니다.
권장 작업 순서: get_schema(문법 확인) → new_deck → add_slide(spec 또는 source)로 슬라이드를 하나씩 추가 → validate_deck(문법 검사) → check_layout(넘침 검사) → screenshot(이미지를 직접 보고 디자인 점검) → 필요하면 update_slide로 수정.
슬라이드 번호는 1부터 시작합니다. 실수하면 undo로 되돌릴 수 있습니다. 사용자는 화면에서 실시간으로 결과를 보고 그대로 발표합니다.`, `코셀(시트, .cs.html)도 같은 프로그램에서 다룹니다. 권장 순서: sheet_schema(문법·함수) → sheet_new(template: budget|grades|inventory|survey|schedule|blank) → sheet_set/sheet_get → sheet_validate → sheet_check → sheet_screenshot → sheet_export(xlsx|csv|tsv|md|html|pdf). 계산은 직접 하지 말고 반드시 수식을 쓰세요(값 하드코딩 금지). 합계·평균·비율은 =SUM()/=AVERAGE()/=ROUND() 같은 수식으로 넣고, sheet_get --values 로 계산 결과를 확인합니다. 행·열 번호는 1부터, 열은 A부터입니다. 행·열을 넣고 빼면 수식 참조는 자동으로 갱신됩니다. sheet_undo 로 되돌립니다.`, `코글(문서, .kg.html)도 같은 프로그램에서 다룹니다. 권장 순서: doc_schema(문법) → doc_new(template: report|official|paper|resume|plan|letter) → doc_block_add/set/rm/mv 로 블록을 추가·수정 → doc_validate(오류) → doc_check_layout(쪽 넘침·고아 제목·깨진 그림) → doc_screenshot(이미지를 직접 확인) → doc_export(pdf/docx/hwpx/md/txt). 블록 번호는 1부터입니다. 문서도 doc_undo 로 되돌립니다.`, `영상(TRAY Cut, .cut.html)은 같은 폴더에서 video_list/video_new/video_read/video_write/video_validate 로 다룹니다. 문법은 video_schema 로 확인하고(태그·속성·프리셋), 편집은 프로젝트 코드(<cut><timeline><track><clip>…)를 video_write 로 덮어쓰는 방식입니다. 미리보기·렌더·받아쓰기 분석 같은 깊은 기능은 TRAY Cut CLI 를 쓰세요: \`node "<설치폴더>/third_party/tray-cut/bin/tray-cut.js" --dir "<작업폴더>" preview|render|analyze <이름>\`. 렌더에는 ffmpeg 가 필요합니다. 원본 영상(raw/)은 절대 고치지 마세요.`];
const INSTRUCTIONS = INSTRUCTIONS_PARAGRAPHS.join('\n\n');
const instructions = () => INSTRUCTIONS_PARAGRAPHS.map(p => t(p)).join('\n\n');

const D = { type: 'string', description: '덱 이름 (확장자 .tp.html 제외)' };
const DK = { type: 'string', description: '문서 이름 (확장자 .kg.html 제외)' };
const TOOLS = [
  { name: 'list_decks', description: '작업 폴더의 모든 덱 목록(제목·슬라이드 수·테마)을 봅니다.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_schema', description: '코드포인트 문법(태그·속성·값·예시)을 조회합니다. tag를 주면 그 태그만. 코드를 쓰기 전에 먼저 호출하세요.', inputSchema: { type: 'object', properties: { tag: { type: 'string', description: '예: chart, diagram, slide' } } } },
  { name: 'new_deck', description: '새 덱을 만듭니다.', inputSchema: { type: 'object', properties: { deck: D, title: { type: 'string' }, theme: { type: 'string', enum: S.THEMES } }, required: ['deck'] } },
  { name: 'read_deck', description: '덱의 전체 코드를 읽습니다.', inputSchema: { type: 'object', properties: { deck: D }, required: ['deck'] } },
  { name: 'write_deck', description: '덱 전체 코드를 통째로 덮어씁니다(자동 백업됨). 오류가 있으면 거부합니다. 부분 수정은 add_slide/update_slide를 쓰세요.', inputSchema: { type: 'object', properties: { deck: D, source: { type: 'string', description: '<deck>…</deck> 전체 코드' } }, required: ['deck', 'source'] } },
  { name: 'outline', description: '슬라이드 목록(번호·레이아웃·제목·요소·클릭 단계·노트)을 봅니다.', inputSchema: { type: 'object', properties: { deck: D }, required: ['deck'] } },
  { name: 'get_slide', description: '슬라이드 하나의 코드를 읽습니다.', inputSchema: { type: 'object', properties: { deck: D, n: { type: 'integer', minimum: 1 } }, required: ['deck', 'n'] } },
  { name: 'add_slide', description: '슬라이드를 추가합니다. source(<slide>…</slide> 코드) 또는 spec(JSON: layout,title,subtitle,text,bullets,steps,image,body,notes,transition,bg,particles)로 지정. at이 없으면 맨 뒤.', inputSchema: { type: 'object', properties: { deck: D, at: { type: 'integer', minimum: 1, description: '새 슬라이드가 갖게 될 번호' }, source: { type: 'string' }, spec: { type: 'object' } }, required: ['deck'] } },
  { name: 'update_slide', description: '슬라이드 하나를 새 코드/spec으로 교체합니다.', inputSchema: { type: 'object', properties: { deck: D, n: { type: 'integer', minimum: 1 }, source: { type: 'string' }, spec: { type: 'object' } }, required: ['deck', 'n'] } },
  { name: 'remove_slide', description: '슬라이드를 삭제합니다.', inputSchema: { type: 'object', properties: { deck: D, n: { type: 'integer', minimum: 1 } }, required: ['deck', 'n'] } },
  { name: 'move_slide', description: '슬라이드 순서를 바꿉니다.', inputSchema: { type: 'object', properties: { deck: D, from: { type: 'integer', minimum: 1 }, to: { type: 'integer', minimum: 1 } }, required: ['deck', 'from', 'to'] } },
  { name: 'duplicate_slide', description: '슬라이드를 복제합니다(바로 뒤에 삽입).', inputSchema: { type: 'object', properties: { deck: D, n: { type: 'integer', minimum: 1 } }, required: ['deck', 'n'] } },
  { name: 'set_theme', description: '덱 전체 테마를 바꿉니다.', inputSchema: { type: 'object', properties: { deck: D, theme: { type: 'string' } }, required: ['deck', 'theme'] } },
  { name: 'validate_deck', description: '문법 검사: 알 수 없는 태그/속성, 잘못된 값, 끊어진 참조, 없는 이미지 파일 등을 줄 번호와 함께 알려줍니다.', inputSchema: { type: 'object', properties: { deck: D }, required: ['deck'] } },
  { name: 'check_layout', description: '실제 브라우저로 렌더링해서 슬라이드 넘침·화면 밖 요소·깨진 이미지를 검사합니다.', inputSchema: { type: 'object', properties: { deck: D }, required: ['deck'] } },
  { name: 'screenshot', description: '슬라이드를 PNG 이미지로 렌더링해서 돌려줍니다. 이미지를 직접 보고 디자인을 점검하세요.', inputSchema: { type: 'object', properties: { deck: D, slide: { type: 'integer', minimum: 1, default: 1 }, theme: { type: 'string' } }, required: ['deck'] } },
  { name: 'export_deck', description: '발표용 파일로 내보냅니다. html=인터넷 없이 열리는 단일 파일, pdf=PDF.', inputSchema: { type: 'object', properties: { deck: D, format: { type: 'string', enum: ['html', 'pdf'] }, out: { type: 'string' } }, required: ['deck', 'format'] } },
  { name: 'undo', description: '마지막 변경 이전 버전으로 되돌립니다.', inputSchema: { type: 'object', properties: { deck: D } , required: ['deck'] } },

  // ───── 코글(문서) ─────
  { name: 'doc_list', description: '코글 문서(.kg.html) 목록을 봅니다.', inputSchema: { type: 'object', properties: {} } },
  { name: 'doc_schema', description: '코글 문법(태그·속성·템플릿·번호 체계)을 조회합니다. 문서 코드를 쓰기 전에 먼저 호출하세요.', inputSchema: { type: 'object', properties: { tag: { type: 'string', description: '예: p, table, fn, xref, chart' } } } },
  { name: 'doc_new', description: '템플릿으로 새 문서를 만듭니다.', inputSchema: { type: 'object', properties: { name: DK, template: { type: 'string', enum: ['report', 'official', 'paper', 'resume', 'plan', 'letter'] }, title: { type: 'string' }, author: { type: 'string' } }, required: ['name'] } },
  { name: 'doc_read', description: '문서의 전체 코드를 읽습니다.', inputSchema: { type: 'object', properties: { name: DK }, required: ['name'] } },
  { name: 'doc_write', description: '문서 전체 코드를 덮어씁니다(자동 백업). 오류가 있으면 거부합니다.', inputSchema: { type: 'object', properties: { name: DK, source: { type: 'string' } }, required: ['name', 'source'] } },
  { name: 'doc_outline', description: '장/절 구조·번호·그림·표·각주·참고문헌 개수를 봅니다.', inputSchema: { type: 'object', properties: { name: DK }, required: ['name'] } },
  { name: 'doc_blocks', description: '블록 목록(번호·종류·앞부분)을 봅니다. 블록 번호는 1부터입니다.', inputSchema: { type: 'object', properties: { name: DK }, required: ['name'] } },
  { name: 'doc_block_add', description: '블록을 추가합니다. at 이 없으면 맨 뒤. source 는 <p>…</p> 같은 코드 조각.', inputSchema: { type: 'object', properties: { name: DK, at: { type: 'integer', minimum: 1 }, source: { type: 'string' } }, required: ['name', 'source'] } },
  { name: 'doc_block_update', description: 'n번 블록을 새 코드로 교체합니다.', inputSchema: { type: 'object', properties: { name: DK, n: { type: 'integer', minimum: 1 }, source: { type: 'string' } }, required: ['name', 'n', 'source'] } },
  { name: 'doc_block_remove', description: 'n번 블록을 삭제합니다.', inputSchema: { type: 'object', properties: { name: DK, n: { type: 'integer', minimum: 1 } }, required: ['name', 'n'] } },
  { name: 'doc_block_move', description: '블록 순서를 바꿉니다.', inputSchema: { type: 'object', properties: { name: DK, from: { type: 'integer', minimum: 1 }, to: { type: 'integer', minimum: 1 } }, required: ['name', 'from', 'to'] } },
  { name: 'doc_set_vars', description: '<vars> 변수 값을 바꿉니다(없으면 추가).', inputSchema: { type: 'object', properties: { name: DK, vars: { type: 'object', description: '{ "학교명": "트레이고" } 형식' } }, required: ['name', 'vars'] } },
  { name: 'doc_validate', description: '문법 검사: 태그·속성 오타, 끊어진 참조, 변수 미정의, 없는 그림 파일을 줄 번호와 함께 알려줍니다.', inputSchema: { type: 'object', properties: { name: DK }, required: ['name'] } },
  { name: 'doc_check_layout', description: '실제로 렌더링해서 쪽 넘침·고아 제목·깨진 그림을 검사합니다. (Chrome/Edge 필요)', inputSchema: { type: 'object', properties: { name: DK }, required: ['name'] } },
  { name: 'doc_screenshot', description: '문서 한 쪽을 PNG 로 돌려줍니다. 이미지를 직접 보고 조판을 점검하세요.', inputSchema: { type: 'object', properties: { name: DK, page: { type: 'integer', minimum: 1, default: 1 } }, required: ['name'] } },
  { name: 'doc_export', description: 'PDF·단일 HTML·docx·hwpx·md·txt 로 내보냅니다.', inputSchema: { type: 'object', properties: { name: DK, format: { type: 'string', enum: ['pdf', 'html', 'docx', 'hwpx', 'md', 'txt'] }, out: { type: 'string' } }, required: ['name', 'format'] } },
  { name: 'doc_undo', description: '문서를 마지막 변경 이전으로 되돌립니다.', inputSchema: { type: 'object', properties: { name: DK }, required: ['name'] } },
  // ───── 코셀(시트) ─────
  { name: 'sheet_list', description: '코셀 시트(.cs.html) 목록을 봅니다.', inputSchema: { type: 'object', properties: {} } },
  { name: 'sheet_schema', description: '코셀 문법(태그·속성·값 규칙)과 함수 목록(약 120개)을 조회합니다. 코드를 쓰기 전에 먼저 호출하세요.', inputSchema: { type: 'object', properties: { tag: { type: 'string', description: '예: grid, chart, SUM' } } } },
  { name: 'sheet_new', description: '템플릿으로 새 시트를 만듭니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, template: { type: 'string', enum: ['budget', 'grades', 'inventory', 'survey', 'schedule', 'blank'] } }, required: ['name'] } },
  { name: 'sheet_read', description: '시트 전체 코드를 읽습니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'sheet_write', description: '시트 전체 코드를 덮어씁니다(자동 백업). 오류가 있으면 거부합니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, source: { type: 'string' } }, required: ['name', 'source'] } },
  { name: 'sheet_outline', description: '시트 목록·사용 범위·수식 수·오류 수·이름 정의를 봅니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'sheet_get', description: '범위의 값/수식을 읽습니다. mode=values(기본)|formulas|json', inputSchema: { type: 'object', properties: { name: { type: 'string' }, ref: { type: 'string', description: '예: 성적!A1:E4' }, mode: { type: 'string', enum: ['values', 'formulas', 'json'] } }, required: ['name', 'ref'] } },
  { name: 'sheet_set', description: '셀/범위에 값을 넣습니다. values 는 2차원 배열. 수식은 "=SUM(B2:B3)" 처럼 = 로 시작합니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, ref: { type: 'string', description: '예: 성적!B2 또는 성적!B2:D3' }, values: { type: 'array', items: { type: 'array', items: {} } } }, required: ['name', 'ref', 'values'] } },
  { name: 'sheet_insert_rows_cols', description: '행/열을 삽입합니다. 수식 참조가 자동 갱신됩니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, sheet: { type: 'string' }, kind: { type: 'string', enum: ['row', 'col'] }, at: { type: ['integer', 'string'] }, count: { type: 'integer', default: 1 } }, required: ['name', 'sheet', 'kind', 'at'] } },
  { name: 'sheet_delete_rows_cols', description: '행/열을 삭제합니다. 범위가 지워지면 #REF! 가 됩니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, sheet: { type: 'string' }, kind: { type: 'string', enum: ['row', 'col'] }, at: { type: ['integer', 'string'] }, count: { type: 'integer', default: 1 } }, required: ['name', 'sheet', 'kind', 'at'] } },
  { name: 'sheet_add_sheet', description: '시트를 추가합니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, sheet: { type: 'string' } }, required: ['name', 'sheet'] } },
  { name: 'sheet_rename_sheet', description: '시트 이름을 바꿉니다(수식 참조도 갱신).', inputSchema: { type: 'object', properties: { name: { type: 'string' }, sheet: { type: 'string' }, to: { type: 'string' } }, required: ['name', 'sheet', 'to'] } },
  { name: 'sheet_remove_sheet', description: '시트를 삭제합니다(마지막 시트는 불가).', inputSchema: { type: 'object', properties: { name: { type: 'string' }, sheet: { type: 'string' } }, required: ['name', 'sheet'] } },
  { name: 'sheet_format', description: '서식 태그를 추가합니다: kind=style|format|cond|validate|chart, attrs 는 해당 태그 속성(JSON). 예: {range:"B2:D4",type:"number",decimals:1}', inputSchema: { type: 'object', properties: { name: { type: 'string' }, sheet: { type: 'string' }, kind: { type: 'string', enum: ['style', 'format', 'cond', 'validate', 'chart'] }, attrs: { type: 'object' } }, required: ['name', 'kind', 'attrs'] } },
  { name: 'sheet_calc', description: '저장하지 않고 수식을 계산합니다(예: =SUM(성적!B2:B3)).', inputSchema: { type: 'object', properties: { name: { type: 'string' }, expr: { type: 'string' }, sheet: { type: 'string' } }, required: ['name', 'expr'] } },
  { name: 'sheet_validate', description: '문법·수식 오류·순환·깨진 참조를 검사합니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'sheet_check', description: '품질 점검: 숫자가 문자열로 저장됨, 빈 머리글, 중복 키, 범위 불일치.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'sheet_screenshot', description: '시트를 PNG 로 렌더링해 돌려줍니다. 이미지를 직접 보고 확인하세요.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, sheet: { type: 'string' }, range: { type: 'string' } }, required: ['name'] } },
  { name: 'sheet_import', description: 'csv/tsv/xlsx 를 가져옵니다. warnings 를 반드시 읽으세요.', inputSchema: { type: 'object', properties: { file: { type: 'string' }, name: { type: 'string' }, encoding: { type: 'string' } }, required: ['file', 'name'] } },
  { name: 'sheet_export', description: 'xlsx/csv/tsv/md/html/pdf 로 내보냅니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, format: { type: 'string', enum: ['xlsx', 'csv', 'tsv', 'md', 'html', 'pdf'] }, out: { type: 'string' } }, required: ['name', 'format'] } },
  { name: 'sheet_undo', description: '시트를 마지막 변경 이전으로 되돌립니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  // ───── 영상(TRAY Cut) ─────
  { name: 'video_list', description: '영상 프로젝트(.cut.html) 목록(클립 수·오류 수·제목)을 봅니다.', inputSchema: { type: 'object', properties: {} } },
  { name: 'video_schema', description: 'TRAY Cut 문법(<cut> 태그·속성·프리셋·fx)을 조회합니다. 영상 코드를 쓰기 전에 먼저 호출하세요.', inputSchema: { type: 'object', properties: { tag: { type: 'string', description: '예: cut, timeline, track, clip, output, transitions' } } } },
  { name: 'video_new', description: '새 영상 프로젝트를 만듭니다(미디어 없는 3초 검은 화면 골격).', inputSchema: { type: 'object', properties: { name: { type: 'string' }, title: { type: 'string' }, preset: { type: 'string', enum: ['youtube-1080p', 'youtube-4k', 'shorts-9x16', 'draft'] } }, required: ['name'] } },
  { name: 'video_read', description: '영상 프로젝트의 전체 코드를 읽습니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'video_write', description: '영상 프로젝트 코드 전체를 덮어씁니다(백업됨). 오류가 늘어나는 수정은 거부합니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, source: { type: 'string', description: '<cut>…</cut> 전체 코드' }, force: { type: 'boolean' } }, required: ['name', 'source'] } },
  { name: 'video_validate', description: '영상 프로젝트의 문법·참조·미디어 존재를 검사합니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'video_delete', description: '영상 프로젝트 파일을 삭제합니다.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
];

async function callTool(ws, name, a) {
  a = a || {};
  // Only message-shaped fields are translated: names, titles, cell values and source code
  // are the user's own words and must come back exactly as they went in.
  const MESSAGE_KEYS = ['message', 'hint', 'note', 'warnings'];
  const localize = (value, key) => {
    if (Array.isArray(value)) return value.map(x => localize(x, key));
    if (value && typeof value === 'object') {
      const out = {};
      for (const k of Object.keys(value)) out[k] = localize(value[k], k);
      return out;
    }
    if (typeof value === 'string' && MESSAGE_KEYS.includes(key)) return tr(value);
    return value;
  };
  const text = o => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(localize(o), null, 2) }] });
  switch (name) {
    case 'list_decks': return text(ops.listDecks(ws));
    case 'get_schema': { const r = S.describe(a.tag || undefined); if (!r) throw new ops.OpError(t('알 수 없는 태그 "{tag}"', { tag: a.tag })); return text(r); }
    case 'new_deck': return text(ops.newDeck(ws, a.deck, { title: a.title, theme: a.theme }));
    case 'read_deck': return text(ops.readDeck(ws, a.deck).source);
    case 'write_deck': return text(ops.writeDeck(ws, a.deck, a.source));
    case 'outline': return text(ops.outline(ws, a.deck));
    case 'get_slide': return text(ops.getSlide(ws, a.deck, a.n).source);
    case 'add_slide': return text(ops.addSlide(ws, a.deck, a));
    case 'update_slide': return text(ops.updateSlide(ws, a.deck, a.n, a));
    case 'remove_slide': return text(ops.removeSlide(ws, a.deck, a.n));
    case 'move_slide': return text(ops.moveSlide(ws, a.deck, a.from, a.to));
    case 'duplicate_slide': return text(ops.duplicateSlide(ws, a.deck, a.n));
    case 'set_theme': return text(ops.setTheme(ws, a.deck, a.theme));
    case 'validate_deck': return text(ops.validate(ws, a.deck));
    case 'check_layout': return text(await tools.check(ws, a.deck));
    case 'export_deck': return text(await tools.exportDeck(ws, a.deck, a.format, a.out));
    case 'undo': return text(ops.undo(ws, a.deck));
    case 'screenshot': {
      const r = await tools.shot(ws, a.deck, { slide: a.slide, theme: a.theme });
      const data = fs.readFileSync(r.files[0]).toString('base64');
      return { content: [{ type: 'image', data, mimeType: 'image/png' }, { type: 'text', text: t('슬라이드 {n} 스크린샷 ({file})', { n: r.slides[0], file: r.files[0] }) }] };
    }
    // ── 코글(문서) ──
    case 'doc_list': return text(docOps.listDocs(ws));
    case 'doc_schema': { const DS = require('../engine/doc-schema.js'); const r = DS.describe(a.tag || undefined); if (!r) throw new ops.OpError(t('알 수 없는 태그 "{tag}"', { tag: a.tag })); return text(r); }
    case 'doc_new': return text(docOps.newDoc(ws, a.name, { template: a.template, title: a.title, author: a.author }));
    case 'doc_read': return text(docOps.readDoc(ws, a.name).source);
    case 'doc_write': return text(docOps.writeDoc(ws, a.name, a.source));
    case 'doc_outline': return text(docOps.outline(ws, a.name));
    case 'doc_blocks': { const d = docOps.readDoc(ws, a.name); return text(docOps.blockList(docOps.buildModel(ws, d.source))); }
    case 'doc_block_add': return text(docOps.insertSource(ws, a.name, { at: a.at, source: a.source }));
    case 'doc_block_update': return text(docOps.updateBlock(ws, a.name, a.n, { source: a.source }));
    case 'doc_block_remove': return text(docOps.removeBlock(ws, a.name, a.n));
    case 'doc_block_move': return text(docOps.moveBlock(ws, a.name, a.from, a.to));
    case 'doc_set_vars': return text(docOps.setVars(ws, a.name, a.vars || {}));
    case 'doc_validate': return text(docOps.validate(ws, a.name));
    case 'doc_check_layout': return text(await docTools.check(ws, a.name));
    case 'doc_export': return text(await docTools.exportDoc(ws, a.name, a.format, a.out));
    case 'doc_undo': return text(docOps.undo(ws, a.name));
    case 'doc_screenshot': {
      const r = await docTools.shot(ws, a.name, { page: a.page || 1 });
      const data = fs.readFileSync(r.file).toString('base64');
      return { content: [{ type: 'image', data, mimeType: 'image/png' }, { type: 'text', text: t('문서 {name} {page}쪽 스크린샷 ({file})', { name: a.name, page: r.page, file: r.file }) }] };
    }
    // ── 코셀(시트) ──
    case 'sheet_list': return text(sheetOps.listSheets(ws));
    case 'sheet_schema': { const SS = require('../engine/sheet-schema.js'); const r = SS.describe(a.tag || undefined); if (!r) throw new ops.OpError(t('알 수 없는 태그/함수 "{tag}"', { tag: a.tag })); return text(r); }
    case 'sheet_new': return text(sheetOps.newSheet(ws, a.name, { template: a.template }));
    case 'sheet_read': return text(sheetOps.load(ws, a.name).source);
    case 'sheet_write': return text(sheetOps.writeSheet(ws, a.name, a.source));
    case 'sheet_outline': return text(sheetOps.outline(ws, a.name));
    case 'sheet_get': return text(sheetOps.get(ws, a.name, a.ref, { formulas: a.mode === 'formulas', json: a.mode === 'json' }));
    case 'sheet_set': return text(sheetOps.setCells(ws, a.name, a.ref, a.values));
    case 'sheet_insert_rows_cols': return text(a.kind === 'col' ? sheetOps.colAdd(ws, a.name, a.sheet, a.at, a.count) : sheetOps.rowAdd(ws, a.name, a.sheet, a.at, a.count));
    case 'sheet_delete_rows_cols': return text(a.kind === 'col' ? sheetOps.colRm(ws, a.name, a.sheet, a.at, a.count) : sheetOps.rowRm(ws, a.name, a.sheet, a.at, a.count));
    case 'sheet_add_sheet': return text(sheetOps.addSheet(ws, a.name, a.sheet));
    case 'sheet_rename_sheet': return text(sheetOps.renameSheet(ws, a.name, a.sheet, a.to));
    case 'sheet_remove_sheet': return text(sheetOps.removeSheet(ws, a.name, a.sheet));
    case 'sheet_format': {
      const attrs = Object.entries(a.attrs || {}).map(([k, v]) => `${k}="${String(v).replace(/"/g, '&quot;')}"`).join(' ');
      if (!a.attrs || !a.attrs.range) throw new ops.OpError(t('attrs.range 가 필요합니다.'));
      return text(sheetOps.addTag(ws, a.name, a.sheet, `<${a.kind} ${attrs}/>`));
    }
    case 'sheet_calc': return text(sheetOps.calc(ws, a.name, a.expr, a.sheet));
    case 'sheet_validate': return text(sheetOps.validate(ws, a.name));
    case 'sheet_check': return text(sheetOps.check(ws, a.name));
    case 'sheet_import': return text(require('./import-sheet.js').importFile(ws, a.name, a.file, { encoding: a.encoding }));
    case 'sheet_export': return text(await sheetTools.exportSheet(ws, a.name, a.format, a.out));
    case 'sheet_undo': return text(sheetOps.undo(ws, a.name));
    // ── 영상(TRAY Cut) ──
    case 'video_list': return text(videoOps().listCuts(ws));
    case 'video_schema': { try { return text(videoOps().schema(a.tag || undefined)); } catch (e) { throw new ops.OpError(e.message); } }
    case 'video_new': return text(videoOps().newCut(ws, a.name, { title: a.title, preset: a.preset }));
    case 'video_read': return text(videoOps().readCut(ws, a.name).source);
    case 'video_write': return text(videoOps().writeCut(ws, a.name, a.source, { force: !!a.force }));
    case 'video_validate': return text(videoOps().validateCut(ws, a.name));
    case 'video_delete': return text(videoOps().deleteCut(ws, a.name));
    case 'sheet_screenshot': {
      const r = await sheetTools.shot(ws, a.name, { sheetName: a.sheet, range: a.range });
      const data = fs.readFileSync(r.file).toString('base64');
      return { content: [{ type: 'image', data, mimeType: 'image/png' }, { type: 'text', text: t('시트 {name} 스크린샷 ({file})', { name: a.name, file: r.file }) }] };
    }
    default: throw new ops.OpError(t('알 수 없는 도구: {name}', { name }));
  }
}

// The tool table above is written in Korean (the source language). A tools/list response
// is translated here, descriptions only — tool names and JSON schema stay as they are.
function localizeDescriptions(node, key) {
  if (Array.isArray(node)) return node.map(x => localizeDescriptions(x, key));
  if (node && typeof node === 'object') {
    const out = {};
    for (const k of Object.keys(node)) out[k] = localizeDescriptions(node[k], k);
    return out;
  }
  if (typeof node === 'string' && (key === 'description' || key === 'title')) return tr(node);
  return node;
}
const localizedTools = () => TOOLS.map(tool => localizeDescriptions(tool));

function serve(ws, io) {
  io = io || { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
  const version = require('../package.json').version;
  const write = obj => io.stdout.write(JSON.stringify(obj) + '\n');
  const ok = (id, result) => write({ jsonrpc: '2.0', id, result });
  const err = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });
  async function handle(msg) {
    const { id, method, params } = msg;
    const isReq = id !== undefined && id !== null;
    try {
      switch (method) {
        case 'initialize': return ok(id, { protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'tray-point', version }, instructions: instructions() });
        case 'ping': return ok(id, {});
        case 'tools/list': return ok(id, { tools: localizedTools() });
        case 'tools/call': {
          try { return ok(id, await callTool(ws, params.name, params.arguments)); }
          catch (e) {
            const extra = e.extra && e.extra.diagnostics ? '\n' + JSON.stringify(e.extra.diagnostics.slice(0, 12).map(d => Object.assign({}, d, { message: tr(d.message) })), null, 2) : '';
            return ok(id, { isError: true, content: [{ type: 'text', text: tr(e.message || String(e)) + extra }] });
          }
        }
        case 'resources/list': return ok(id, { resources: [] });
        case 'prompts/list': return ok(id, { prompts: [] });
        default: if (isReq) return err(id, -32601, `Method not found: ${method}`);
      }
    } catch (e) { if (isReq) err(id, -32603, e.message); }
  }
  let buf = '';
  io.stdin.setEncoding('utf8');
  io.stdin.on('data', chunk => {
    buf += chunk; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch (e) { err(null, -32700, 'Parse error'); continue; }
      if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
    }
  });
  io.stdin.on('end', () => process.exit(0));
  io.stderr.write(t('[tray-point mcp] 준비됨 · 작업 폴더: {root}', { root: ws.root }) + '\n');
}

module.exports = { serve, callTool, TOOLS, INSTRUCTIONS, instructions, localizedTools };
