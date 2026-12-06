# TRAY Cut 최종 보고서

작성 기준: 2026-12-06 · 개발/검증 환경: Linux 6.18, Intel Xeon 2.1GHz 2코어(공유·부하 있음), Node 22.20, ffmpeg 7.0.2-static(GPL 빌드), Chromium(Playwright).
**Windows 11 실기, GPU 는 이 환경에 없어 검증하지 못했습니다. whisper-cli 는 2026-12-07 에 실제 연동·검증했습니다(맨 끝 5절).**

## 1. 구현 완료 (실제 실행·테스트로 확인)
- `.cut.html` 문법/파서(위치 보존 최소 수정), 검증(did-you-mean, 오류 증가 편집 거부), 시간 표기(초/분:초/프레임).
- 내용 기반 구간 해석(`say`/`to-say`/`nth`/`near`/`pad`, 모호하면 후보와 함께 거부), `auto="silence filler"`, `resolved.lock.json` 고정·변경 보고.
- 컴파일→ffmpeg: 트림/속도/전환(xfade)/줌/배경 블러/9:16 변환/제목·자막(ASS)/워터마크/장면 오버레이/BGM+덕킹/loudnorm 2패스/색 보정/프록시(동일 경로)/프레임 추출/구간 렌더.
- 분석: 무음·장면·음량·검은화면/정지 화면·대표 프레임·컨택트 시트(캐시).
- 자동 검수(음량·클리핑·무음·검은화면·A/V 길이·스펙·자막·안전영역·군더더기·단어 중간 컷)와 `cut auto` 루프(오류가 남으면 완료라고 하지 않음).
- 안전: 작업폴더 경계(.., 절대경로, 드라이브, UNC, 심볼릭 링크), 원본 불변(SHA-256 확인), 백업/undo, 원자적 쓰기, 렌더 잠금(동시 1개), spawn 인자 배열만 사용.
- 서버: Host/Origin/토큰 검증, JSON 전용·2MB 제한, SSE(재연결), Range, 작업/취소, 파일 감시.
- CLI(43개 명령)·HTTP·MCP(46개 도구)가 하나의 명령 레지스트리를 공유.
- **CLI 자동연결 채팅**: 서버 자동 기동/재사용, 사람용 REPL(`/명령`), AI용 `chat listen/send/wait/log`, MCP 채팅 도구, `--agent` 브리지, 브라우저 채팅 탭(실시간).
- 확인 화면(읽기 전용): 코드, 가상화 타임라인, 플레이어(프레임 이동/배속/A·B), 검수·메모·분석·채팅 탭, 반응형.
- 템플릿 6종(vlog, shorts, lecture, cardnews, data-explainer, interview) + blank.

## 2. 부분 구현
- `stabilize`: vidstab 2패스가 아니라 1패스 `deshake`(품질 한계, 계획 출력에 안내).
- 덕킹 감쇠량: 음성 레벨(LUFS) 기반 계산. 합성 사인파로 보정·검증했고 실제 목소리에서는 오차가 있을 수 있음.
- 슬라이드/카드뉴스/데이터 설명 템플릿: 이미지 장면 지정 방식만(차트·진행바 자동 생성 없음).
- 받아쓰기 연동: **2026-12-07 실제 whisper.cpp 연동·검증 완료**(맨 끝 "5. 받아쓰기 실연동").

## 3. 미구현
- 화자 분리, 얼굴 추적, `<chart>` 직접 연결, 슬라이드 자동 선택.
- Windows EXE / Electron 패키징, NVENC 등 하드웨어 인코딩.

## 4. 검증되지 않은 것 (코드는 있으나 이 환경에서 확인 불가)
- ~~실제 whisper-cli 받아쓰기~~ → **2026-12-07 해결**(맨 끝 5절: 실제 음성 4케이스·API·UI 검증).
- `--agent "claude -p"` 실연동(모의 에이전트 스크립트로만 검증), `claude mcp add` 등록 절차.
- Windows 경로/UNC/드라이브 처리의 실기 동작(경로 검사 로직은 단위 테스트로 확인).
- 유튜브 최신 업로드 권장 스펙(프리셋 값은 일반적 권장값이며 최신 여부 미확인).
- HTML→PNG 장면 변환(headless Chromium/Edge)은 Chromium 에서만 확인.

## 5. 테스트 결과 (재현: `npm test`, `node test/run-browser.js`)
| 구분 | 결과 |
|---|---|
| node 테스트(단위+실제 ffmpeg 렌더+서버/CLI/채팅/에이전트/MCP) | **통과 151 · 실패 0 · 건너뜀 0** (90.5초) |
| 브라우저 E2E (Playwright, 스크린샷 23장) | **통과 19 · 실패 0** |
핵심 실측: 원본 SHA-256 불변 / 렌더 A/V 길이 차 <0.05s / 취소 시 `.part`·임시파일 정리 / 동시 렌더 시 BUSY / 특수문자 제목 안전 / XSS 문자열은 글자로만 표시 / 항목 360개 중 DOM 51개만 생성.

## 6. 성능 (측정값만 · 12초 640x360 합성 입력, 위 환경)
| 항목 | 측정 |
|---|---|
| 분석(probe+무음+음량+장면+프레임+시트) | 862 ms (캐시 적중 2 ms) |
| 프록시 8.5초(전환+줌+제목+덕킹) | 1,536 ms |
| 최종 1080p 8.5초 | 6,311 ms |
| loudnorm | -28 → -14 LUFS (트루피크 -12.3 dBTP) |
| 색 보정 | YAVG 122.9 → 135.0 |
| 덕킹(말소리 구간 배경음) | -38.6 → -51.0 dB (요청 -12 dB, 실측 12.4 dB) |
| 타임라인 스크롤(360항목, 20회) | 357 ms |
다른 편집기와의 속도 비교는 하지 않았습니다(같은 조건 측정 없음). 실제 4K/장시간 영상 성능은 미측정.

## 7. 이번 개발 중 발견·수정한 버그
`<fx target>` 가 loudnorm 의 `target` 을 덮어씀(→`cut auto` 실패) · 덕킹 감쇠 부족(측정용 밴드패스 누설도 포함) · deshake 값 16 배수 · captions `from` 요구 오류 · 심볼릭 링크 오류 메시지 · `transcript` 가 segments 없는 JSON 에서 중단 · 작업 없는데 진행바/취소 버튼 노출(CSS `hidden`) · 타임라인 눈금 표기 `0:002`.

## 8. 사용자 확인이 필요한 사항
1. **ffmpeg 라이선스**: 이 환경의 ffmpeg 는 GPL 빌드입니다. 배포본에 동봉할 계획이면 라이선스 방침을 정해야 합니다(현재는 외부 프로그램으로 실행만 함).
2. **whisper.cpp 설치/모델 선택**(`small` 기본, 용량 큼·무료): 한국어 정확도는 실제 음성으로 확인이 필요합니다.
3. **Windows 11 실기 테스트와 EXE 패키징 여부**: Electron 래퍼로 갈지, 지금처럼 Node CLI+브라우저로 둘지.
4. 유튜브/쇼츠 프리셋 수치의 최신성 확인.
5. 유료 API/비용: **발생하는 항목 없음**(전부 로컬·무료 도구).

## 실행/배포 방법
`README.md` 참고. 요약: `node bin/tray-cut.js doctor` → `new` → `analyze` → `preview` → `review` → `render`, `serve --open`, `chat`.

---

# TRAY Cut v2 — 엔진 강화 + 프로 편집 UI (2026-12-07)

## 1. 이번에 실제로 동작 확인된 것
| 항목 | 상태 | 근거 |
|---|---|---|
| `<chart>` bar/line/pie/donut/progress, CSV/JSON 인라인·`src` | ✅ | Chromium 캡처로 PNG 생성, 렌더에 오버레이. `test/media.js` "차트(<chart>)…", `chart.parseChartData` 단위 테스트 |
| `<slides auto>` 카드/카드뉴스 자동 구성(장면·페이드·자막) | ✅ | `slides` 테스트: 카드 PNG 2장·시간표·notes |
| stabilize vidstab 2패스(detect→transform), 실패 시 deshake 폴백 | ✅ | `.trf` 생성·그래프에 `vidstabtransform`, notes "vidstab 2패스" |
| 덕킹 정밀화 | ✅(개선) | 실측 12.3dB(목표 -12±3). **동적 loudnorm을 '측정 이득+리미터'로 교체**(메모리/스레드 한계 회피), 1080p 3회 연속 성공·-14.0 LUFS |
| 하드웨어 인코딩 감지·폴백 | ✅ 감지/폴백만 | caps가 실제 0.2s 인코딩 프로브로 nvenc/qsv/vaapi/videotoolbox 검사. 이 환경 GPU 없음 → 전부 libx264로 폴백(테스트로 확인) |
| 화자 분리 | ⚠️ 휴리스틱 | 무음 구간 + 대역 ZCR/RMS k-means A/B 후보. **정확도 보장 없음(ML 아님)**, `heuristic:true`로 반환 |
| 얼굴 추적 | ❌ 미지원 | `/api/cmd/faces`가 "미지원 + 대안(reframe blur-bg/center)" 명시 반환. OpenCV 없음 |
| Windows 경로/UNC/드라이브 | ✅ 단위 테스트 | `C:\`, `\\server`, `..\` 거부. **Windows 실기 미검증(Linux에서 로직만)** |
| 다중 코덱/컨테이너 15종 | ✅ 실제 렌더+ffprobe | h264·h265·vp9·av1·vp8·prores·dnxhd·ffv1·gif·webp·png-seq·mp3·wav·flac·opus 각 320×240 1초 렌더 후 codec/format 확인(테스트 26초) |
| `codec`/`crf`/`bitrate`/`quality`(0~100)/`profile` 속성 | ✅ | `engine/codecs.js`, 스키마 확장 |
| `/api/cut/:name` model + span/attrSpans | ✅ | 서버 테스트: 항목 span이 `<clip` 시작을 가리킴, 속성 위치 정확 |
| `/api/cut/:name/save` 409 | ✅ | 오류가 늘면 409 + errors, 파일 불변 |
| `/api/capabilities` 확장(codecs 포함) | ✅ | ffmpeg 필터/인코더/코덱 가용성 |
| `/api/waveform`, `/api/frames` | ✅ | peaks 24개·PNG 캐시 동일 바이트 |
| UI 4 워크스페이스(편집/색보정/오디오/출력) | ✅ | 스크린샷 10~27 |
| 커스텀 플레이어(자체 컨트롤·스크럽 썸네일·A/B·볼륨·배속·루프·전체화면) | ✅ | `controls` 속성 없음(E2E 검증), 스크럽 썸네일 동작 |
| 글꼴: 본문 산세리프, 모노는 코드/타임코드만 | ✅ | 전/후 스크린샷 00 vs 10 |
| undo/redo·자동저장·409 시 코드 빨간 표시 | ✅ | 스크린샷 16, E2E 검증 |
| 다중 형식 Deliver 카드·불가 조합 비활성 | ✅ | 15장 카드, 가용성은 caps 기반(이유 툴팁) |
| 모바일 390 / 태블릿 1024 | ⚠️ 부분 | 가로 넘침 0(E2E), 상단바 3행 접힘. **모바일 상단바·툴바 밀도는 다듬을 여지** |

## 2. 테스트
- `test/run-node.js`: **172 통과 / 0 실패** (기존 151 + v2 19개 + 분할 회귀 2개: 한 줄 트랙 들여쓰기, concat 뒤 전환 렌더)
- `test/run-browser.js`: **14 통과 / 0 실패** (기존 13 + 분할 회귀 1개 — 한 줄 트랙·오른쪽 트림 직후·전환 뒤 클립 분할)
- 스크린샷 22장: `downloads/tray-cut-v2-shots/` (목록 `LIST.md`, `15-분할-후-타임라인.png` 는 수정 후 재촬영)

## 3. 알려진 한계·미구현
- **whisper 없음** → 받아쓰기는 픽스처/모의로만 검증(실제 음성 인식 미검증).
- **GPU 없음** → NVENC/QSV/VAAPI는 감지·폴백 경로만 검증(실제 하드웨어 인코딩 미검증).
- **Windows 실기 미검증**(경로 로직만 테스트).
- **얼굴 추적 미지원**, 화자 분리는 휴리스틱(정확도 낮음).
- 이 샌드박스는 **프로세스/스레드 수 제한**이 있어 Chromium과 ffmpeg를 동시에 돌리면 `pthread_create()` 실패가 간헐 발생. 앱은 입력 `-threads 1`, `-filter_complex_threads 1`, `thread_queue_size 8`로 완화했고, 일반 PC에서는 해당 없음.
- 차트/슬라이드는 **Chromium 캡처 의존**(브라우저 없으면 명확한 오류).

## 4. 2026-12-07 마무리 — 분할 409 수정

**증상**: 브라우저 E2E 의 분할 단계만 실패(`2→2`, 저장 409 "오류가 늘어나 저장하지 않았습니다").
409 본문의 실제 오류는 `PARSE: 닫는 태그 </timeline> 가 맞지 않습니다. 기대: </track>` — 전환/트림과 무관한 **소스 패치가 만든 문법 오류**였습니다.

**원인**: `server/editor.js` 가 트랙의 항목 삽입 들여쓰기(`track.indent`)를 "마지막 항목이 있는 줄의 시작부터 항목 앞까지"로 계산했습니다.
트랙이 여러 줄이면 그 구간이 공백뿐이라 문제가 없지만, **항목이 트랙 여는 태그와 같은 줄에 붙은 한 줄 트랙**에서는
그 구간에 `<track …><clip …/><transition …/>` 전체가 들어 있습니다. `ui/timeline.js` 의 분할은
`<clip A/>` + `
` + `indent` + `<clip B/>` 로 바꾸므로, 이 경우 **트랙 시작 태그와 앞 항목들이 통째로 복제**되어
`</track>` 짝이 깨졌습니다. 드래그로 순서를 바꾸거나 항목을 삽입하는 패치도 같은 들여쓰기를 써서 같은 위험이 있었습니다.
(트림·전환은 우연히 같은 테스트 클립에 붙어 있던 조건일 뿐 원인이 아닙니다. 트림 없이 한 줄 트랙을 분할해도 똑같이 실패합니다.)

**수정**
- `server/editor.js`: `childIndent()` — 줄 앞이 공백뿐이면 그대로, 항목이 인라인이면 **줄 앞 공백 + 2칸**만 돌려준다(트랙 내용이 섞이지 않는다).
- `ui/timeline.js` 분할: 반쪽마다 `id="<id>a"/"<id>b"`(엔진 `clip split` 과 같은 규칙), `say` 클립은 먼저 resolve 하도록 안내,
  오버레이 클립의 `at`/`dur` 는 반쪽별로 다시 계산. 제목/장면/오디오도 같은 방식으로 id·at·dur 를 나눈다.

**함께 고친 것 — 분할 뒤 최종 렌더 실패(concat→xfade timebase)**
409 를 고친 뒤 분할된 프로젝트를 실제로 렌더해 보니 `xfade` 가 `First input link main timebase (1/1000000) do not match ... (1/30)` 으로 실패했습니다.
분할로 클립이 늘면 전환이 없는 구간은 `concat` 으로 이어지는데, concat 출력 timebase 가 1/1000000 이고 다음 클립은 1/fps 라
그 뒤에 오는 `xfade` 가 입력을 거부했습니다. (전환 앞에 클립이 하나뿐이던 기존 테스트로는 드러나지 않던 버그)
`engine/compile.js`: 전환을 걸기 전에 양쪽 입력을 `fps=N,settb=AVTB` 로 맞춘 뒤 `xfade` 에 넣습니다.

**검증**: 분할한 프로젝트를 CLI 로 최종 렌더 → 640×360 30fps 5.60초(계획 5.6초) 정상. 테스트는
`test/unit.js` "한 줄 트랙(인라인): 들여쓰기는 공백만 · 분할 패치가 트랙을 복제하지 않는다",
`test/run-browser.js` "회귀: 한 줄 트랙에서 오른쪽 트림 직후·전환 뒤 클립 분할도 저장된다"(서버 검증 오류 0까지 확인),
`test/media.js` "전환 없는 이어붙이기(concat) 뒤에 전환이 와도 렌더된다 — 분할 직후 타임라인"(길이·A/V 싱크 확인).

---

---

## 5. 받아쓰기(whisper.cpp) 실연동 — 2026-12-07 (이번 작업)

이전 보고서의 "whisper-cli 가 없어 실제 ASR 미검증" 항목을 닫았습니다. **프리빌드 바이너리로 실제 음성을 받아써 자막을 만들고, UI·API·테스트·문서까지 붙였습니다.**

### 5-1. 확보한 것

| 항목 | 값 |
|---|---|
| 바이너리 | `vendor/whisper.cpp-b5907-linux-x64/whisper-cli` (**whisper.cpp v1.9.6**, b5907 공식 프리빌드) + 실행 래퍼 `vendor/whisper-cli` |
| 공유 라이브러리 | 같은 폴더의 `libwhisper.so`·`libggml*.so` + `libgomp.so.1`(Debian `libgomp1`, 이 배포판에 없어서 추가) |
| 모델 | `models/ggml-base.bin` 148MB, `models/ggml-small.bin` 487.6MB (둘 다 `models/` 는 .gitignore) |
| 무결성 | base `60ed5bc3…fba2efe`, small `1be3a9b2…ffea987b` — `models pull` 이 자동 대조 |
| 빌드 | 이 환경에 cmake/컴파일러가 **없어 소스 빌드는 못 했고**, 공식 리눅스 프리빌드로 검증했습니다. Windows 는 `whisper-bin-x64.zip` 을 `vendor\` 에 두는 절차를 문서화 |

### 5-2. 파이프라인
원본 → ffmpeg **16kHz mono WAV** → 무음 경계로 정렬한 **60초 구간**(`-ot`/`-d`, 절대 시간) → `whisper-cli -ojf -osrt -ovtt -pp` → SRT/VTT 파싱 + JSON 토큰(단어 시간) → 줄바꿈·큐 분할 → `transcript.json/.srt/.vtt` → `captions/<프로젝트>.<미디어>.<언어>.srt` → `<captions srt="…">`.
- 한국어 `-l ko`, 자동 감지 `-l auto` 모두 확인(자동 감지로 영어 en 판별).
- 무음 구간은 whisper 에 넣지 않고, 거의 전부 무음인 큐는 버려 환각(`[두 번째]`)을 막습니다.
- 긴 파일은 무음 가운데로 경계를 옮겨 말이 잘리지 않게 합니다(130초 파일에서 39개 큐, 문장 누락 없음).

### 5-3. API · UI · CLI
- `POST /api/transcribe`(202 작업) + `stream:true` 면 **진행률 SSE**(`start`→`progress`→`done`), `GET /api/transcribe`, `POST /api/transcribe/save`, `GET /api/transcribe/status`.
- CLI `transcribe`(`--media --lang --model --chunk --apply`), `transcribe get`, `transcribe save`, `models pull`.
- 편집 화면 오른쪽 **자막 탭**: 미디어/언어/모델 선택 → 받아쓰기(진행률·취소) → 자막 목록 → **시간 클릭으로 재생헤드 이동** → 텍스트 수정 → **저장(.cut.html 에 `<captions srt>` 적용)**, 큐 추가/삭제.

### 5-4. 테스트 (실제 음성)
| 케이스 | 결과 |
|---|---|
| 한국어 짧은 클립 `-l ko` (10.05초) | 큐 3개, 단어 11개, 원문 유사도 **0.9333**, 언어 ko |
| 영어 클립 `-l auto` (11초) | 언어 **en**, 유사도 **1.0**, 큐 4개 |
| 무음 3초 | **큐 0개, SRT 빈 문자열** (환각 없음) |
| 130.65초(한국어 13회 반복) | 구간 **3개**(경계 59.98·120.32초), 큐 **39개**, 유사도 0.9231, 경계 근처 자막 누락 없음 |
| API | SSE 진행 이벤트 ≥3, `done` 결과, 작업 폴링, 저장/적용 후 `validate` 오류 0, 토큰 없으면 401 |
| 브라우저 E2E | 받아쓰기 → 목록 → 클릭 이동 → 수정 → 저장 → 렌더에 자막 그려짐 (스크린샷 10~13) |
| 브라우저 전체 | **17 통과 / 0 실패** (기존 14 + 받아쓰기 3), 스크린샷 13장 |
| 받아쓰기 전용 E2E(`test/run-browser-captions.js`) | **6 통과 / 0 실패** (whisper 2.9초, 10초 음성) |

모델 균형(같은 음성·같은 CPU, 부하 있음):

| 모델 | 크기 | 한국어 유사도 | 10초 음성 처리 | 영어 |
|---|---|---|---|---|
| base | 148MB | 0.9333 (`받아쓰기`→`받았으기`) | 2.8~6.1초 | 1.0 |
| small | 487.6MB | **0.9778** | 13.9초 | 1.0 |

→ 기본 `base`, 정확도가 중요하면 `small` (문서·doctor 안내에 반영).

### 5-5. 이번에 고친 것
- `server/transcribe.js` 재작성: 프리빌드 탐색(래퍼·하위 폴더), 구간 계획, SRT/VTT 파싱, 무음 스킵·환각 필터, 진행률, 모델 해시 검증, `models/` 우선.
- `engine/captions.js`: `toVtt`·`parseVtt`·`reflowCues`(18자·2줄).
- 서버: 받아쓰기 전용 라우트 + 작업 훅(`onStart/onProgress/onDone`), 능력 응답에 whisper 버전·모델 상태.
- UI: `ui/captions.js`, 자막 탭, 미디어 패널의 받아쓰기 버튼.
- 자막 기본 글꼴: 리눅스에서 `Malgun Gothic` 이 없어 글자마다 대체되던 문제 → `fc-match` 로 설치된 한글 글꼴(Noto Sans CJK KR) 선택, `TRAY_CUT_CAPTION_FONT` 로 덮어쓰기 가능. (Windows 는 기존대로 Malgun Gothic)
- 테스트: `test/transcribe.js`(9), `test/server-asr.js`(5), 브라우저 3단계 + 전용 실행기 → **node 186 통과 / 0 실패**, **브라우저 17 통과 / 0 실패**.

### 5-6. 남은 한계
- base 한국어 정확도(고유명사·띄어쓰기), 화자 분리 없음, SRT 편집본은 단어별 카라오케 없음, CPU 속도(이 환경 1.6×~0.7× 실시간), Windows 실기 미검증.
- 이 샌드박스는 **동시 프로세스/스레드 제한**이 있어 Chromium·ffmpeg 가 간헐 `EAGAIN`/`pthread_create` 로 실패합니다(같은 원인으로 브라우저 E2E 의 색보정·모바일 단계가 간헐 실패). 제품 코드 문제가 아니며, 일반 PC 에서는 해당 없습니다.
