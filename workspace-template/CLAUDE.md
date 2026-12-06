# TRAY Point 작업 폴더 — AI 작업 지침

이 폴더의 `*.tp.html` 은 **슬라이드 덱**입니다. 순수 텍스트(HTML 비슷한 태그)이고, 사람은 TRAY Point 화면으로 보고 발표합니다.
당신(AI)은 코드만 고칩니다. 파일을 저장하면 열려 있는 화면이 실시간으로 바뀝니다.

## 작업 순서 (꼭 이 순서)
1. `tray-point schema` — 쓸 수 있는 태그·속성·테마·레이아웃 확인 (추측 금지)
2. `tray-point new <이름> --title "제목" --theme tray-white` — 새 덱
3. `tray-point slide add <덱> --json '{"layout":"content","title":"…","bullets":["…"]}'` 또는 `--source`/stdin 으로 `<slide>…</slide>` 직접 입력
4. `tray-point validate <덱>` — 오류 0개가 될 때까지 (줄 번호와 "혹시 이거?" 힌트가 나옵니다)
5. `tray-point check <덱>` — 넘치는 글자/잘린 요소 탐지
6. `tray-point shot <덱> --slide N` — PNG를 만들고 **직접 열어서 눈으로 확인** 후 고치기
7. 마음에 안 들면 `tray-point undo <덱>` (자동 백업 최대 60개)

MCP 도구로도 같은 일을 할 수 있습니다 (`tray-point mcp`). 슬라이드 번호는 **1부터**입니다.

## 디자인 원칙
- 슬라이드 한 장에 메시지 하나. 제목은 결론 문장으로.
- 글 덩어리 대신 `stat`, `chart`, `diagram`, `timeline`, `callout`, 카드(`box`)를 쓰세요.
- 본문 최소 28px 상당. 한 슬라이드에 불릿 5개 이하.
- 클릭 단계(`animate="steps"`)는 발표 흐름이 있을 때만. 발표자 노트는 `<notes>`에.
- 숫자 데이터는 출처를 적고, 지어낸 수치는 "예시"라고 표시하세요.
- 테마는 `<deck theme="…">` 한 곳에서 바꿉니다 (tray-white / tray-dark / tray-ocean / tray-sunset).
- 이미지·영상은 작업 폴더 안의 상대 경로만 (`images/a.png`). 폴더 밖은 막혀 있습니다.
- `<code>`, `<style>`, `<script>` 안은 글자 그대로 읽습니다 (`<` 를 `&lt;` 로 바꾸지 마세요).

## 하지 말 것
- 존재하지 않는 태그·속성 만들기 (validate 가 막습니다)
- 검증(validate/check/shot) 없이 "완료"라고 말하기
- 사용자가 요청하지 않은 슬라이드 삭제·순서 변경

---

# 코글(TRAY Doc) — `*.kg.html` 작업 지침

이 폴더의 `*.kg.html` 은 **A4 문서(코글)** 입니다. 발표(`.tp.html`)와 같은 방식(순수 텍스트)이고, 사람은 코글 화면에서 쪽 단위로 봅니다.
구형 `.hwp` 는 만들지 않습니다. 필요하면 `hwpx` 나 `pdf` 로 내보내고, 사용자가 한글에서 저장하게 하세요.

## 작업 순서 (꼭 이 순서)
1. `tray-point doc schema` — 태그·속성·번호 체계·템플릿 확인 (추측 금지)
2. `tray-point doc new <이름> --template report --title "제목"` — 템플릿으로 시작 (report|official|paper|resume|plan|letter)
3. `tray-point doc blocks <이름>` — 블록 번호 확인 (1부터), `doc block add <이름> --at N` 으로 `<p>…</p>` 같은 조각 추가
4. `tray-point doc validate <이름>` — 오류 0개까지 (줄 번호 + "혹시 이거?" 힌트)
5. `tray-point doc check <이름>` — 쪽 넘침·고아 제목·깨진 그림 검사
6. `tray-point doc shot <이름> --page N` — PNG를 **직접 열어 눈으로 확인**
7. `tray-point doc export <이름> --format pdf|html|docx|hwpx|md|txt`
8. 되돌리기: `tray-point doc undo <이름>`

## 코글 규칙
- 번호는 자동입니다. 제목에 "1." 을 직접 쓰지 마세요 (`numbering` 이 붙입니다). 예외는 `<h2 value="가.">` 처럼 `value` 로 덮어쓸 때뿐입니다.
- 그림·표 번호도 자동입니다. 캡션에는 번호를 빼고 내용만 쓰세요. 참조는 `<xref to="id"/>`.
- 각주는 본문 안에 `<fn>내용</fn>` — 그 쪽 아래로 모입니다.
- 표는 `<thead>` 로 머리 행을 감싸야 쪽이 넘어갈 때 머리가 반복됩니다.
- 참고문헌은 `<bibliography><ref id="…">…</ref></bibliography>` 에 두고, 본문에서는 `<cite ref="…"/>`.
- 긴 문서는 장 단위로 `<section id="ch1" break="page">` 로 나누세요. 첫 장만 `break` 를 빼도 됩니다.
- 반복되는 부분은 `include`, 값이 바뀌는 부분은 `<vars>`+`{{변수}}` 로 분리하세요.
- 작업 폴더 밖 경로(`../`)는 include·이미지 모두 막혀 있습니다. `images/…` 처럼 상대 경로만 쓰세요.
- 직접 편집(화면 클릭)은 사람이 하는 일입니다. 당신은 코드를 고치세요.

## 하지 말 것
- 없는 태그·속성 만들기, `.hwp`(구형 바이너리) 생성 시도
- validate/check 없이 "완료" 보고, 확인하지 않은 "한글에서 열림" 주장
- 사용자가 요청하지 않은 장·절 삭제나 순서 변경

---

# 코셀(TRAY Sheet) — `*.cs.html` 작업 지침

이 폴더의 `*.cs.html` 은 **계산되는 표(코셀)** 입니다. 데이터는 `<grid>` 텍스트 표로, 서식·차트는 범위 태그로 씁니다.
사람은 코셀 화면에서 셀을 직접 고치고, AI는 코드를 고칩니다. 파일을 저장하면 화면이 즉시 바뀝니다.

## 작업 순서 (꼭 이 순서)
1. `tray-point sheet schema` — 태그·값 규칙·함수 123개 확인 (추측 금지)
2. `tray-point sheet new <이름> --template budget|grades|inventory|survey|schedule|blank`
3. `tray-point sheet set <이름> "시트!B2:D3" --json '[[..],[..]]'` — 값·수식 입력. 수식은 `"=SUM(B2:B3)"` 처럼 **= 로 시작**
4. `tray-point sheet row|col add|rm|mv ...` — 행·열을 넣고 빼면 수식 참조가 자동으로 갱신됩니다
5. `tray-point sheet validate <이름>` — 문법·수식·순환·깨진 참조 (오류 0이 될 때까지, 종료코드 2)
6. `tray-point sheet check <이름>` — 숫자가 문자열로 저장됨·빈 머리글·중복 키·범위 불일치
7. `tray-point sheet shot <이름> --range A1:H20` — PNG를 **직접 열어 눈으로 확인**
8. `tray-point sheet export <이름> --format xlsx|csv|tsv|md|html|pdf`
9. 되돌리기 `tray-point sheet undo <이름>`

MCP 도구: `sheet_schema → sheet_new → sheet_set → sheet_validate → sheet_check → sheet_screenshot → sheet_export`.
행 번호는 **1부터**, 열은 **A부터**입니다.

## 원칙
- **계산은 직접 하지 말고 반드시 수식으로** 쓰세요. 합계·평균·비율·순위를 값으로 하드코딩하면 안 됩니다. (`=SUM()`, `=AVERAGE()`, `=ROUND()`, `=COUNTIF()`, `=RANK()` …)
- 예시 데이터에는 "예시"를 적고, 모든 합계 행은 수식이어야 합니다.
- 숫자는 숫자로 (쉼표·% 허용), 문자열 강제는 앞에 `'` (예: `'007`), 날짜는 `2026-12-06`.
- 셀에 `|` 가 필요하면 `\|` 로 이스케이프. 탭 구분은 `sep="tab"`.
- 서식은 `<style range="A1:E1" bold="true" bg="accent"/>`, `<format range="B2:E4" type="number" decimals="1"/>`, 조건부 `<cond rule="lt" value="60" .../>`, 유효성 `<validate type="number" min="0" max="100" .../>`.
- 표 크기는 100,000셀 이하 권장. 그 이상은 경고가 납니다.
- 폴더 밖 경로(`../`)는 읽지 않습니다. 매크로(VBA)는 지원하지 않습니다 — 대신 수식과 코드로 처리하세요.
- xlsx 는 OOXML 구조·왕복(우리 가져오기)까지 검증하지만, 엑셀 실제 열림은 확인하지 못했습니다. 차트는 xlsx 에 들어가지 않습니다.


---

# 영상(TRAY Cut) — `*.cut.html` 작업 지침

이 폴더의 `*.cut.html` 은 **영상 프로젝트(TRAY Cut)** 입니다. 타임라인·클립·자막·효과를 텍스트로 표현합니다.
사람은 TRAY Office 의 영상 화면(또는 TRAY Cut 확인 화면)에서 **읽기 전용**으로 보고, AI 가 코드를 고칩니다.
원본 영상은 `raw/` 에 있고 **절대 수정·삭제하지 않습니다**.

## 작업 순서 (꼭 이 순서)
1. `tray-point video schema` (또는 `node third_party/tray-cut/bin/tray-cut.js --dir . schema`) — 태그·속성·프리셋 확인 (추측 금지)
2. `tray-point video list` / `tray-point video new <이름>` — 있으면 쓰고, 없으면 만듭니다
3. 원본 연결: `<media id="main" src="raw/영상.mp4"/>` (작업 폴더 안 상대경로만)
4. 구간은 **숫자를 직접 계산하지 말고** `analyze`/`find`/`transcript` 결과로: `<clip src="main" say="시작 문장" to-say="끝 문장"/>`
5. `tray-point video validate <이름>` — 오류 0이 될 때까지 (종료코드 2)
6. `node third_party/tray-cut/bin/tray-cut.js --dir . preview <이름>` — 저화질 미리보기 (최종과 같은 경로)
7. `... review <이름>` — 음량·검은화면·자막 안전영역 자동 검수
8. `... render <이름>` — 최종 렌더 (ffmpeg 필요)
9. 되돌리기: `tray-point video write <이름> --file 이전코드 --force` 또는 Cut 의 `undo`

MCP 도구: `video_schema → video_new → video_write → video_validate` (렌더·분석은 CLI).

## 원칙
- **오류가 늘어나는 수정은 거부됩니다** — 고친 뒤 `validate` 로 확인하세요.
- `raw/` 원본과 `out/` 결과물은 건드리지 말고, 편집은 `.cut.html` 만.
- 시간 표기: `12.5`(초) · `01:12.5`(분:초) · `1:02:03.250` · `f120`(프레임).
- 받아쓰기(`say`/자막)는 whisper-cli 가 필요합니다. 없으면 시간(`in`/`out`)으로 지정하세요.
- 렌더 전에 `preview` 로 실제 결과를 AI 가 열어보고(프레임 `frame`) 확인한 뒤 완료라고 말하세요.
- 세로 영상은 `preset="shorts-9x16"` + `reframe="blur-bg"`, 출력은 `<output file="out/이름.mp4"/>`.
