# TRAY Office

**AI가 코드로 쓰고, 사람은 결과를 보는 오피스 제품군. 발표·문서·시트·영상을 한 앱에서.**

<p>
  <a href="https://github.com/TRAY0328/tray-office/releases"><img alt="Release" src="https://img.shields.io/github/v/release/TRAY0328/tray-office?color=4f46e5"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-4f46e5"></a>
  <a href="https://github.com/TRAY0328/tray-office/actions/workflows/build-win.yml"><img alt="build-win" src="https://github.com/TRAY0328/tray-office/actions/workflows/build-win.yml/badge.svg"></a>
  <img alt="Windows" src="https://img.shields.io/badge/platform-Windows%2010%2F11-4f46e5">
</p>

<p>
  <a href="docs/screenshots/ko-slides.png"><img src="docs/screenshots/ko-slides.png" alt="TRAY Office 발표 편집기: 왼쪽 코드, 오른쪽 실시간 슬라이드"></a>
</p>

TRAY Office는 **문서 자체가 소스 파일**인 데스크톱 오피스입니다. 발표 자료, 보고서, 예산표,
영상 편집본이 모두 HTML을 닮은 텍스트 코드이므로, AI가 쓰고 고치고 검사할 수 있고 사람은 실제
쪽·슬라이드·타임라인으로 결과를 봅니다. 런타임 npm 의존성은 **0개**입니다. Node 내장 모듈과
DOM만 쓰고, 외부 CDN·폰트·API 호출 없이 오프라인에서 그대로 동작합니다.

| 종류 | 확장자 | 무엇 | 보는 방법 |
|---|---|---|---|
| **코드포인트 (CodePoint)** | `.tp.html` | 슬라이드 발표 자료 | 발표 화면 · 발표자 뷰 · 단일 HTML · PDF |
| **코글 (Cogle)** | `.kg.html` | A4 문서 (보고서·공문·논문·이력서·계획서·편지) | 쪽/흐름 보기 · PDF · docx · hwpx · md · txt |
| **코셀 (Cosel)** | `.cs.html` | 계산되는 표 (성적·가계부·재고·설문·일정) | 그리드 편집 · xlsx · csv · tsv · PDF |
| **TRAY Cut** | `.cut.html` | AI가 코드로 편집하는 영상 | 확인 화면(타임라인·플레이어) · ffmpeg 렌더 |

<p>
  <img src="docs/screenshots/ko-presenter.png" alt="발표자 뷰: 현재·다음 슬라이드, 노트, 타이머" width="49%">
  <img src="docs/screenshots/ko-document.png" alt="코글 편집기: 코드와 A4 쪽 미리보기" width="49%">
  <img src="docs/screenshots/ko-sheet.png" alt="코셀 편집기: 수식 입력줄과 계산된 표" width="49%">
  <img src="docs/screenshots/ko-video.png" alt="영상 편집 화면: 미디어, 플레이어, 타임라인" width="49%">
</p>

## 왜 텍스트인가

| | 바이너리 오피스 파일 | TRAY Office |
|---|---|---|
| 변경 검토 | 파일을 열어 눈으로 비교 | `git diff` 한 번 |
| AI가 쓰기 | 플러그인이나 별도 API 필요 | 파일을 쓰면 화면이 바로 갱신 |
| 병합 충돌 | 대개 복구 불가 | 평범한 텍스트 충돌 |
| 보존성 | 벤더에 의존 | 아무 편집기로나 열림 |
| 오프라인 | 라이선스에 의존 | 완전 로컬, CDN·텔레메트리 없음 |

## 설치

**Windows 10/11, 계정 필요 없음**

- 설치본: [TRAY-Office-Setup-0.3.2.exe](https://github.com/TRAY0328/tray-office/releases/download/v0.3.2/TRAY-Office-Setup-0.3.2.exe) (82.8 MB)
- 포터블: [TRAY-Office-Portable-0.3.2.exe](https://github.com/TRAY0328/tray-office/releases/download/v0.3.2/TRAY-Office-Portable-0.3.2.exe) (82.6 MB)

서명이 없어 첫 실행 때 SmartScreen 경고가 뜹니다. **추가 정보 → 실행**을 누르면 됩니다.

0.3.2 빌드는 발표·문서·시트·영상을 담고 있고, 한국어 시스템에서는 한국어로, 그 밖에서는
영어로 동작합니다. 빈 작업 폴더에서도 모든 편집기가 바로 열리고, 편집기마다 템플릿을 골라
시작할 수 있으며, 대화창의 **AI 연결 가이드**에서 무료 로컬 AI(Ollama·LM Studio), API 키
(OpenAI·Anthropic·Gemini), OpenAI 호환 서버를 연결합니다. 첫 실행에는 실제 화면을 짚어 주는
인터랙티브 튜토리얼이 뜨고, 영상 편집기의 **자막** 탭은 인식 모델과 whisper 바이너리가 설치되어 있으면
whisper.cpp로 로컬에서 받아쓰기를 합니다(둘 다 동봉되지 않고, 탭이 무엇이 없는지 그대로 알려 줍니다).
영상 미리보기·렌더에는 `ffmpeg`가 `PATH`에 있어야 합니다. 언어 규칙은
[docs/i18n.md](docs/i18n.md), 받아쓰기 준비 절차와 아직 번역하지 않은 부분은
[릴리스 노트](https://github.com/TRAY0328/tray-office/releases/tag/v0.3.2)에 정리해 두었습니다.

**소스에서 실행**

```bash
git clone https://github.com/TRAY0328/tray-office.git
cd tray-office
npm install                                 # electron·electron-builder(개발용)만 받습니다
node bin/tray-point.js serve --open         # http://127.0.0.1:8765
npm run app                                 # 같은 화면을 Electron 안에서
npm run dist                                # Windows 설치본·포터블 빌드
```

영상 미리보기·렌더에는 `ffmpeg`·`ffprobe`가 필요합니다(`libx264`·`libass`·`xfade`가 들어간
GPL 빌드 권장). 나머지 기능은 없어도 동작합니다.

## 빠른 시작

```bash
node bin/tray-point.js serve --open       # 앱 열기 (127.0.0.1)
node test/run-node.js                     # 단위 테스트 73개
NODE_PATH=$(npm root -g) node test/run-browser.js   # 브라우저 테스트 34개
NODE_PATH=$(npm root -g) node test/run-i18n.js      # 언어 테스트 6개
npm install && npm run dist               # Windows .exe (electron-builder, asar:false)
```

시작 화면에서 `발표(.tp)` / `문서(.kg)` / `시트(.cs)` / `영상(.cut)` 중 하나를 고릅니다.
`?deck=이름`·`?doc=이름`·`?sheet=이름`·`?cut=이름` 으로 바로 들어갑니다.

예제 문서는 [`workspace-template/`](workspace-template)에 있습니다: `welcome-en.tp.html`,
`sample-report-en.kg.html`, `sample-budget-en.cs.html`(영어판)과 `demo.tp.html`,
`sample-report.kg.html`, `sample-sheet.cs.html`(한국어판). `CLAUDE.md`·`AGENTS.md`는 AI가
폴더에서 가장 먼저 읽는 작업 지침입니다.

## 코글 — 무엇을 할 수 있나

- **왼쪽 코드 + 오른쪽 실시간 미리보기**, 미리보기 글자를 클릭해 그 자리만 고치는 직접 편집
- **쪽(A4)/흐름(웹) 전환**, 테마 4종 + 사용자 `<theme>`
- **번호 체계**: `korean` = `1. → 가. → 1) → 가) → (1) → (가)` / `decimal` = `1 → 1.1 → 1.1.1` / `none`
- **자동 목차**(쪽 번호 2패스), **각주**, **그림·표 번호 + `xref` 상호참조**, **참고문헌 APA 정렬**
- **쪽 나누기**: 문단은 줄 단위(고아/과부 최소 2줄), 표는 행 단위(머리 행 반복), 코드는 줄 단위, 제목은 다음 내용과 붙임
- **고급**: `include`(조각 재사용), 변수 `{{이름}}`/`<v>`, `repeat`+`<data>`, 양식 칸 `field`, 변경 이력 `ins`/`del`, 코셀 `<sheet src>` 연동
- **내보내기 6종**: PDF(쪽 수 동일), 단일 HTML(인터넷 없이 열림), `.docx`, `.hwpx`, `.md`, `.txt`

### 문서 문법 (요약)

```html
<doc title="Field report" author="TRAY" date="2026-12-06" lang="en"
     doctype="report" numbering="decimal" mode="page" size="A4" margin="25 20 25 20">
  <vars><v name="org">TRAY Studio</v></vars>
  <cover org="{{org}}" subtitle="A sample" author="TRAY" date="2026. 12. 06."/>
  <toc depth="3"/>
  <header align="right">{title}</header>
  <footer align="center">{page} / {pages}</footer>
  <section id="intro" break="page">
    <h1>Introduction</h1>
    <p>Text with a footnote<fn>Source.</fn> and <xref to="t1"/>.</p>
    <table id="t1" caption="Results" widths="40,30,30">
      <thead><tr><th>Item</th><th>Before</th><th>After</th></tr></thead>
      <tbody><tr><td>A</td><td>10</td><td>6</td></tr></tbody>
    </table>
  </section>
  <bibliography><ref id="r1" sort="Tray" year="2026">TRAY. (2026). <i>Title</i>.</ref></bibliography>
</doc>
```

`doctype`은 템플릿 기본값(여백·번호·글꼴)을 정합니다: `report | official | paper | resume | plan | letter`.
문법 전체는 `node bin/tray-point.js doc schema`(MCP `doc_schema`)로 조회합니다.
`lang="en"`이면 자동 목차가 *Contents*, 그림/표 번호가 *Figure 1·Table 1*, 표지 라벨이
*Author·Date*, 참고문헌이 *References*로 생성됩니다.

## 코셀 — 무엇을 할 수 있나

- **수식 엔진**: `=SUM(B2:B3)` 같은 엑셀 문법을 **AST 인터프리터**로 계산합니다(`eval`/`new Function` 없음). 함수 123개, 오류값 8종.
- **의존성 그래프**: 셀이 바뀌면 영향받는 수식만 위상 정렬 순서로 재계산합니다(1000셀 체인에서 999개만).
- **가상 스크롤 그리드**: 1만 행에서도 보이는 셀만 DOM(약 400개). 틀 고정, 시트 탭, 수식 입력줄, 상태줄.
- **직접 편집**: 셀을 고치면 **소스의 그 칸만** 바뀝니다. TSV 붙여넣기, 채우기 핸들, 행·열 삽입/삭제(참조 자동 갱신), 실행 취소 60단계.
- **서식**: 숫자·퍼센트·통화(ISO 코드 지원: `USD` → `$`)·날짜·사용자 패턴, 조건부 서식, 유효성 검사.
- **가져오기/내보내기**: csv·tsv(양방향, RFC 4180·BOM·CP949), md, 단일 HTML, PDF, **xlsx 양방향**.

### 시트 문법 (요약)

```html
<book title="Q4 budget" theme="tray-white" locale="en-US" currency="USD">
  <sheet name="Budget" freeze="1,1" zoom="100">
    <cols>A:170 B:110 C:110 D:110</cols>
    <grid at="A1" sep="|">
      Item | Planned | Actual | Variance
      Salaries | 48000 | 47200 | =C2-B2
      Total | =SUM(B2:B2) | =SUM(C2:C2) | =C3-B3
    </grid>
    <style range="A1:D1" bold="true" bg="accent" color="#ffffff" align="center"/>
    <format range="B2:C3" type="currency" decimals="0"/>
    <cond range="D2:D2" rule="lt" value="0" bg="danger-soft" color="danger"/>
    <chart type="bar" title="Planned vs actual" data="Budget!A1:C3" at="F2" size="480 300"/>
  </sheet>
  <names><name id="cap" ref="Budget!$B$4">70000</name></names>
</book>
```

값 규칙: 숫자(`1,234`·`12%`) → number / `TRUE`·`FALSE` → 논리값 / `2026-12-06` → 날짜 /
`=` → 수식 / `'` → 문자열 / 빈칸 → 빈 셀. 문법 전체는 `tray-point sheet schema`.

## TRAY Cut — 무엇을 할 수 있나

- **시작 화면 4번째 카드 `영상(.cut)`** → 프로젝트 목록 · `＋` 새 영상 · 새 창 · ffmpeg 상태
- **앱 안 편집 화면**(`/?cut=이름`, 실제 화면은 `/cut/`): 미디어 · 플레이어 · 타임라인 · 인스펙터 · 색보정 · 오디오 · 출력 · AI
- **쓰기는 AI가 코드로**: `<cut><media/><timeline><track><clip/>…` 를 고치면 화면이 실시간으로 바뀝니다.
- **원본 미디어는 절대 수정되지 않습니다.** 모든 경로는 작업 폴더 안으로 제한됩니다.
- 받아쓰기 분석·최종 렌더는 TRAY Cut CLI로 실행합니다.

```html
<cut title="Autumn vlog" size="1920x1080" fps="30" preset="youtube-1080p" lang="en">
  <media id="main" src="raw/autumn.mp4"/>
  <timeline>
    <track id="V1" type="video"><clip src="main" in="0" out="5.5"/></track>
    <track id="T1" type="overlay"><title at="0.3" dur="2.4">Autumn walk</title></track>
    <captions from="main" style="youtube-bold"/>
  </timeline>
  <output id="main" file="out/autumn.mp4" preset="youtube-1080p"/>
</cut>
```

## 언어 (English / 한국어)

인터페이스는 **영어**와 **한국어**를 지원합니다. 첫 실행 때 운영체제 언어를 따르고(한국어
로케일이면 한국어, 그 밖에는 영어), 오른쪽 위 톱니바퀴(**설정 → 언어**)에서 바꿀 수 있습니다.
선택은 이 기기에 저장되어 다시 켜도 유지됩니다. 문서 자체의 언어는 문서의 `lang`을 따릅니다.

터미널(CLI)과 MCP 서버도 같은 규칙을 따릅니다. `tray-point`는 한국어 로케일이면 한국어, 그
밖이면 영어로 출력하고 `--lang en|ko`(또는 `TRAY_LANG`)로 직접 고를 수 있습니다.

<p>
  <img src="docs/screenshots/ko-home.png" alt="한국어 시작 화면" width="49%">
  <img src="docs/screenshots/en-home.png" alt="영어 시작 화면" width="49%">
</p>

자세한 구조와 문자열 추가 방법, 미번역 문자열 검사는 [`docs/i18n.md`](docs/i18n.md)에 있습니다.

## AI 연결 (무료 로컬 · API 키 · CLI · MCP)

앱 안 AI 대화창은 **① 무료 로컬 AI ② API 키 ③ 공식 CLI** 중 연결된 것과 대화합니다.
어떤 방법이든 AI가 파일을 고치면 화면이 즉시 갱신됩니다. 오른쪽 아래 **AI 대화** 버튼을 누르고
**AI 연결**을 누르면 「AI 연결 가이드」가 열립니다 — 각 줄에서 **연결 테스트**를 눌러 상태를 바로 확인할 수 있습니다.

| 방법 | 준비물 | 비용 |
| --- | --- | --- |
| **Ollama · LM Studio** | 프로그램 설치 + 모델 1개 | 무료 (내 컴퓨터에서 실행) |
| **OpenAI · Anthropic · Gemini** | API 키 | 사용한 만큼 과금 |
| **OpenAI 호환 서버** | 서버 주소 (+키는 선택) | 서버에 따름 |
| **Claude Code · Codex · Gemini CLI** | 터미널 CLI 설치 | 각 도구의 요금제 |

키는 작업 폴더의 `.tray/ai.json`에만 저장되고(그 파일 권한 600), 화면에는 가린 값만 보입니다.
같은 가이드에서 CLI의 MCP·PATH도 한 번에 등록합니다. AI는 세 가지 방법 중 편한 것으로 이 앱을 조종합니다.

1. **파일 직접 편집**: 작업 폴더의 `.tp.html`·`.kg.html`·`.cs.html`·`.cut.html`을 고치면 끝.
2. **CLI**: `tray-point`가 검사·백업·스크린샷을 거쳐 씁니다. 오류가 늘어나는 수정은 거부합니다.
3. **MCP**: `tray-point mcp --root <작업폴더>`를 AI 도구로 등록합니다. 앱의 **AI 연결** 버튼으로 한 번에 등록할 수 있습니다.

> 처음 실행하면 화면 위에서 하나씩 짚어 주는 **인터랙티브 튜토리얼**이 한 번 뜹니다.
> 왼쪽 아래 **?** 버튼(또는 각 화면의 **?** )에서 코드포인트·코글·코셀·TRAY Cut·AI 대화별로 다시 볼 수 있고,
> 건너뛰기·다시 보기가 되며 한국어/영어를 모두 지원합니다.

```json
{ "mcpServers": { "tray-point": { "command": "node", "args": ["bin/tray-point.js", "mcp", "--root", "작업폴더"] } } }
```

명령·도구·HTTP API 전체는 [`docs/ai-cli.md`](docs/ai-cli.md)에 있습니다.

## 폴더 구조

```
engine/      parser, schema, doc-*, sheet-*, render, present, app, chat, i18n
engine/formula/  tokenizer, parser, evaluator, functions(123개), depgraph, refs
server/      ops(발표), doc-ops, sheet-ops, cut-ops, cut-bridge, server, mcp, export-*
bin/         tray-point(CLI), tray-doc, tray-video (별칭)
third_party/tray-cut/  TRAY Cut 사본(0.1.0, 수정 금지)
electron/    Windows 앱 껍데기 (같은 서버 사용)
ui/i18n/     en.json, ko.json
test/        run-node.js, run-browser.js, run-i18n.js
workspace-template/  예제 문서·발표·AI 작업 지침
```

## 측정한 성능

1만 행 × 10열(100,000셀·수식 19,998개): 모델 107ms + 계산 1.18s, 브라우저 첫 렌더 76ms,
스크롤 렌더 최대 4.9ms, DOM 396개. 1,000셀 체인 증분 재계산은 영향 셀 999개만.
자세한 수치는 [`PERFORMANCE.md`](PERFORMANCE.md).

## 알려진 한계

- 설치본이 서명되지 않아 SmartScreen 경고가 나옵니다.
- **hwpx·docx 실제 열림은 릴리스마다 수동 확인**이 필요합니다. 구조(XML·관계 ID)만 자동 검증합니다.
- 차트·다이어그램은 docx/hwpx에 **PNG로 캡처**되어 들어갑니다(헤드리스 Chrome/Edge 필요). 수식은 OMML이 아니라 TeX 텍스트입니다.
- 코셀 수식은 엑셀 100% 호환이 아닙니다: 피벗 미구현, 매크로 미지원, 1900 윤년 버그는 재현하지 않습니다.
- 영상 렌더·미리보기는 ffmpeg에 달려 있습니다. `libx264`가 없는 최소 빌드는 렌더이 실패합니다.
- 받아쓰기(자막)는 whisper 바이너리와 모델을 동봉하지 않아 따로 받아야 합니다(`third_party/tray-cut/scripts/fetch-whisper.sh`, Windows는 whisper-cli.exe를 `vendor\`에, 모델은 `models\`에).
- 폰트는 번들하지 않고 시스템 글꼴 fallback을 씁니다(Pretendard → Noto Sans KR → 맑은 고딕).
- 패키징 대상은 Windows입니다. macOS·Linux는 소스로 실행합니다.

## 기여 · 보안 · 라이선스

기여는 [`CONTRIBUTING.md`](CONTRIBUTING.md), 보안 제보는 [`SECURITY.md`](SECURITY.md)를 봐 주세요.
라이선스는 MIT입니다([`LICENSE`](LICENSE)).

English documentation: [`README.md`](README.md).
