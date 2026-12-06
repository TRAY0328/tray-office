# 이 폴더는 TRAY Cut 원본 사본입니다 (vendor)

- 원본: `work/tray-cut-src/tray-cut` (읽기 전용 원본)
- **복사 시각: 2026-12-07 07:09 (v2 + 분할 수정 + 받아쓰기 연동 기준 재복사)** — 이전 사본은 같은 날 01:20의 v2(받아쓰기 이전)였습니다.
- 복사 시점: 원본 `REPORT.md` 의 "TRAY Cut v2 — 엔진 강화 + 프로 편집 UI (2026-12-07)" 상태
  (`package.json` version 은 원본 그대로 **0.1.0**)
- `docs/` (스크린샷 2.6MB)는 필요 없어 제외했습니다. 나머지는 그대로입니다.
  (`test/*-last.json` 같은 테스트 산출물도 제외)
- **`models/`(607MB)와 `vendor/`(whisper.cpp 리눅스 바이너리 24MB)는 넣지 않았습니다.** 받아쓰기는 모델이 없으면
  동작하지 않고(원본도 .gitignore), 리눅스 전용 바이너리를 제품 사본에 섞으면 Windows 쪽에서 오해를 부릅니다.
  필요하면 원본과 같은 방식으로 `models pull`·`scripts/fetch-whisper.sh` 를 실행하면 됩니다. 이 사본에서는
  받아쓰기 탭이 "준비 안 됨(바이너리·모델 없음)"을 정직하게 표시합니다.
- **이 사본은 수정하지 않습니다.** Office 통합은 `server/cut-bridge.js`(프로세스 기동 + `/cut/` 리버스 프록시)와
  `server/cut-ops.js`(목록·생성·검증)로만 이루어집니다.

## 2026-12-07 07:09 재복사에서 늘어난 것 (받아쓰기)

- `server/transcribe.js` 재작성(프리빌드 탐색·구간 계획·SRT/VTT·무음 스킵·진행률·모델 해시),
  `engine/captions.js` 의 `toVtt`/`parseVtt`/`reflowCues`
- 새 라우트: `POST /api/transcribe`, `GET /api/transcribe`, `POST /api/transcribe/save`,
  `GET /api/transcribe/status` — 모두 `/api/` 아래라 프록시 규칙 변경 없음
- `ui/captions.js` + 편집 화면 오른쪽 **자막 탭**(받아쓰기 실행·진행률·큐 수정·저장)
- 테스트: `test/transcribe.js`, `test/server-asr.js`, `test/run-browser-captions.js`(이 사본에도 포함)
- `scripts/`·`tools/` 도 이번에 함께 복사했습니다(원본 파일 목록과 동일).

실제 확인(이번 사본): `node test/cut-v2-integration.js` → caps·썸네일·파형·저장 200·UI 분할 2→3,
스크린샷 `screenshots/cut-integration/v2-editor.png`(자막 탭이 보이는 v2 화면).

## v1 → v2 에서 늘어난 것 (2026-12-07 01:20 사본)

- `server/`: `caps.js`(능력 감지) · `chart.js` · `slides.js` · `speakers.js` · `editor.js`·`thumbs.js`(편집 모델·파형/프레임)
- `engine/`: `codecs.js`(코덱 15종·품질)
- `ui/`: `audio.js` · `color.js` · `deliver.js` · `inspector.js` · `monitor.js` · `patch.js` · `timeline.js`
  (`app.js` 는 이제 껍데기 + 워크스페이스 전환만)
- 새 라우트: `GET /api/capabilities`, `GET /api/waveform/<이름>`, `GET /api/frames/<이름>`,
  `POST /api/cut/<이름>/save`, `POST /api/cmd/<이름>`
- UI 의 프로젝트 코드 창은 접이식 서랍(`#code-drawer`, `#btn-code`)이 되었습니다.

## 프록시 규칙 확인 (v2 에서도 그대로 동작)

`server/cut-bridge.js` 의 재작성 규칙은 여전히 **`/ui/` `/api/` `/media/` 절대경로 → `/cut/` 아래** 하나로 충분합니다.
v2 의 새 경로(`/api/capabilities`·`/api/waveform`·`/api/frames`·`/api/cut/<이름>/save`)는 모두 `/api/` 아래이고,
플레이어/결과 미디어는 `/media/` 아래입니다. HTML/CSP(frame-ancestors 'self') 재작성도 그대로입니다.

실제 확인: `node test/cut-v2-integration.js` (Playwright 필요, 임시 작업폴더에 영상을 만들어 Office 안에서 편집기를 연다)

- iframe 안 `TC.S.caps` 로드(ffmpeg 7.0.2 · 필터 3 · 인코더 7 · 코덱 15)
- 타임라인 썸네일 4장 로드(`/cut/api/frames/...` → image/png)
- 파형 24 peaks(`/cut/api/waveform/...`)
- 저장 200(`/cut/api/cut/<이름>/save`, 검증 오류 0)
- UI 로 클립 분할 → 2→3 클립 · 토스트 "분할 · 저장됨"
- 스크린샷: `screenshots/cut-integration/v2-editor.png`

## v2 재복사 절차 (다음에 또 할 때)

```bash
# 1) 원본을 통째로 다시 복사 (docs·테스트 산출물 제외)
cd work/tray-office/third_party/tray-cut
find . -mindepth 1 -maxdepth 1 ! -name VENDORED.md -exec rm -rf {} +
cd /workspace/work
tar -C tray-cut-src/tray-cut --exclude=./docs --exclude=./VENDORED.md --exclude=./test/browser-last.json -cf - . \
  | tar -C tray-office/third_party/tray-cut -xf -

# 2) Office 테스트 (환경: PATH 에 node, TRAY_CUT_FFMPEG=/workspace/bin/ffmpeg,
#    장면 캡처용 TRAY_CUT_CHROME + LD_LIBRARY_PATH 는 샌드박스 사정)
cd work/tray-office
node test/run-node.js && node test/run-browser.js && node test/run-cli.js

# 3) 프록시가 새 경로를 감당하는지 눈으로 확인
node test/cut-v2-integration.js
```

v2 에서 UI 가 파일로 더 쪼개졌으니(플레이어 `monitor.js`, 결과 재생 `deliver.js`),
프록시 규칙을 넓힐 필요가 생기면 그때 `rewriteBody` 를 손보면 됩니다.
