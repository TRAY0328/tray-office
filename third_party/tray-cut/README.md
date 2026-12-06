# TRAY Cut — 코드로 편집하는 영상 편집기

영상 편집 결과를 **사람이 읽을 수 있는 텍스트 파일(`.cut.html`)** 로 표현하고, AI(Claude Code 등)가 CLI/HTTP/MCP 로 그 파일을 고쳐서 편집합니다.
사람은 **읽기 전용 확인 화면**(브라우저)에서 코드·타임라인·미리보기·검수 결과를 보고, **메모와 채팅**으로 수정 요청을 남깁니다.

- 런타임 npm 의존성 **0개** (Node 20+). 외부 프로그램은 `ffmpeg`/`ffprobe`(필수), `whisper-cli`(받아쓰기, 선택)뿐입니다 — 둘 다 로컬 실행이고, 모델 파일만 받으면 됩니다(`models/`, gitignore).
- **원본 미디어는 절대 수정/삭제하지 않습니다.** 모든 경로는 작업폴더 안으로 제한됩니다.
- 유료 API·클라우드 업로드 없음. 전부 로컬 실행.

## 빠른 시작

```bash
node bin/tray-cut.js doctor                 # 환경 점검 (ffmpeg, whisper, 폴더 권한)
node bin/tray-cut.js new demo --template vlog --media raw/main.mp4
node bin/tray-cut.js analyze demo --asr ko  # 무음·장면·프레임·받아쓰기 (결과는 .tray-cut/ 에 캐시)
node bin/tray-cut.js validate demo          # 문법/오타(did-you-mean) 검사
node bin/tray-cut.js preview demo           # 저화질 미리보기 (최종과 같은 컴파일 경로)
node bin/tray-cut.js review demo            # 렌더 결과 자동 검수 (음량·무음·검은화면·자막 등)
node bin/tray-cut.js render demo            # 최종 렌더
node bin/tray-cut.js serve --open           # 브라우저 확인 화면
```

> ⚠ `vlog`·`shorts`·`interview` 템플릿은 군더더기 컷·자막에 **받아쓰기(whisper)** 가 필요합니다. whisper 가 없으면 `plan`/`preview` 가 "받아쓰기가 필요합니다" 오류로 멈춥니다(실제 동작 확인함). 그럴 땐 `--template blank` 로 시작하거나 아래 "받아쓰기 설치"를 먼저 하세요.

Windows 에서는 `node bin\tray-cut.js ...` 로 똑같이 쓰면 됩니다.

## 실시간 채팅 (CLI 자동 연결)

| 누가 | 명령 | 하는 일 |
|---|---|---|
| 사람 | `tray-cut chat [프로젝트]` | 서버를 **자동으로** 띄우거나 기존 서버에 연결 → 입력=AI 에게 메시지, `/명령`=편집 도구 직접 실행 |
| 사람 | `tray-cut chat --agent "claude -p"` | 메시지를 지정한 명령(인자 배열로 spawn, 셸 해석 없음)에 stdin 으로 넘기고 응답을 AI 답변으로 기록 |
| AI | `tray-cut chat listen` | 사람 메시지를 한 줄 JSON 으로 계속 출력 (Claude Code 의 Monitor 도구로 스트리밍) |
| AI | `tray-cut chat send "내용"` / `chat wait` / `chat log` | 답변 전송 / 다음 메시지까지 대기 / 기록 |
| AI(MCP) | `chat_send`, `chat_wait`, `chat_log` 도구 | 같은 기능 |

브라우저 화면의 채팅 탭에도 같은 대화가 실시간(SSE)으로 보입니다. 메모를 추가하거나 렌더가 끝나면 시스템 메시지가 채팅에 남습니다.

### Claude Code 에 연결
```bash
claude mcp add tray-cut -- node /경로/tray-cut/bin/tray-cut.js --dir /작업폴더 mcp
```
또는 Claude Code 에게 “`tray-cut chat listen` 을 Monitor 로 켜고 사람 메시지에 답해 줘”라고 시키면 됩니다.

## `.cut.html` 맛보기

```html
<cut title="브이로그" size="1920x1080" fps="30" preset="youtube-1080p" lang="ko">
  <media id="main" src="raw/main.mp4"/>
  <timeline>
    <track id="V1" type="video">
      <clip src="main" auto="silence:0.6 filler:ko"/>            <!-- 무음·군더더기 자동 컷 -->
      <clip src="main" say="오늘은" to-say="시작할게요"/>          <!-- 내용(말) 기준 구간: 시간 숫자 계산 불필요 -->
    </track>
    <captions from="main" style="youtube-bold"/>
  </timeline>
  <fx target="V1"><loudnorm target="-14 LUFS" peak="-1.5"/></fx>
  <output id="main" file="out/vlog.mp4" preset="youtube-1080p"/>
</cut>
```

- 시간 표기: `12.5`, `01:12.5`, `1:02:03.250`, `f120`(프레임). 내부는 정수 프레임.
- `say` 가 **여러 곳에 일치하면 임의로 고르지 않고** 후보 목록과 함께 거부합니다(`nth`/`near` 로 지정).
- 해석 결과는 `resolved.lock.json` 에 고정되고, 이전과 달라지면 알려 줍니다.
- `tray-cut schema` 로 전체 태그/속성 목록, `tray-cut --help` 로 전체 명령(43개)을 볼 수 있습니다.

## 작업 흐름 (AI 용)
`doctor → new → analyze → transcript/find → clip 편집 → validate → plan → preview → frame/review → render`
`tray-cut auto` 는 검증→해석→프록시→검수→(결정적) 수정을 최대 N회 반복하고, **오류가 남으면 완료라고 하지 않습니다.**

## 받아쓰기(ASR) — 로컬 whisper.cpp (실제 연동·검증됨)
`whisper-cli`(whisper.cpp)와 ggml 모델만 있으면 **전부 로컬**에서 자막을 만듭니다(클라우드·유료 API 없음).

```bash
sh scripts/fetch-whisper.sh base            # 리눅스 x64: 프리빌드 + 모델(148MB)
node bin/tray-cut.js doctor                 # whisper-cli / 모델 / 버전 확인
node bin/tray-cut.js transcribe demo --media main --lang ko --apply
```
Windows 는 `whisper-cli.exe` 를 `vendor\` 에, 모델은 `models\` 에 두면 됩니다. 설치는 **[docs/transcribe.md](docs/transcribe.md)**.

검증: whisper.cpp **v1.9.6**(b5907) + `ggml-base` 기준 한국어 짧은 클립 유사도 0.9333(같은 문장 `small` 0.9778), 영어 1.0, 무음 3초는 자막 0개, 130초 파일 60초 구간 분할에서도 문장 누락 없음(`test/transcribe.js`).

## 테스트
```bash
npm test                      # node 테스트 (단위 + 실제 ffmpeg 렌더 + 서버/CLI/MCP + 받아쓰기 실연동)
node test/run-browser.js      # 브라우저 E2E + docs/screenshots/*.png 생성 (Playwright 필요)
node test/run-browser-captions.js   # 받아쓰기 UI 만 빠르게 (Playwright + whisper 필요)
```
측정 환경과 수치는 `test/perf-last.json`, 브라우저 결과는 `test/browser-last.json` 에 기록됩니다.

## 라이선스 주의
이 프로젝트는 ffmpeg 를 **외부 프로그램으로 실행**만 합니다(링크/동봉 없음). 배포판에 ffmpeg 를 함께 넣을 때는 해당 빌드의 라이선스(GPL 빌드는 GPL)를 확인하세요.

## 알려진 한계 (정직하게)
- `stabilize` 는 vidstab 2패스가 아니라 1패스 `deshake` 입니다.
- 덕킹 감쇠량은 합성 사인파로 보정했습니다. 실제 목소리에서는 몇 dB 차이가 날 수 있습니다.
- 화자 분리, 얼굴 추적, `<chart>` 직접 연결은 미구현입니다.
- 받아쓰기 정확도는 모델에 달렸습니다(`base` 148MB / `small` 466MiB). 기본 `base`, 중요 영상은 `small` 또는 사람 검수 권장.
- Electron/Windows EXE 패키징, NVENC 가속은 이 환경(Linux, GPU 없음)에서 검증하지 못했습니다.
