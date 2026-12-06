# TRAY Office

코드포인트(발표 .tp.html) · 코글(문서 .kg.html) · 코셀(시트 .cs.html)을 한 앱에서 다루는 데스크톱 오피스 (Electron, Windows NSIS/포터블).

## Windows 설치 파일

- 통합 Setup: https://github.com/TRAY0328/tray-office/releases/download/v0.2.0/TRAY-Office-Setup-0.2.0.exe
- 포터블(.exe): https://github.com/TRAY0328/tray-office/releases/download/v0.2.0/TRAY-Office-Portable-0.2.0.exe

## 소스

`tray-office-v0.2.0-src.zip` 이 이 릴리스의 전체 소스입니다. `npm install && npm run dist` 로 같은 .exe 를 다시 빌드합니다.
빌드는 `.github/workflows/build-win.yml` (windows-latest) 에서 자동으로 돌고, 결과를 릴리스 자산으로 올립니다.

## 기능 요약

- 코드포인트: 코드로 만드는 발표(발표자 뷰·노트·타이머·블랙/화이트·펜·레이저)
- 코글: A4 문서(쪽/흐름, 목차·각주·상호참조, PDF·docx·hwpx·md·txt)
- 코셀: 계산되는 표(수식 엔진, xlsx·csv·pdf 내보내기)
- 공식 CLI 자동 연결: PATH 등록 + claude·codex·gemini 탐색 + MCP 서버 자동 등록
- 앱 안 AI 대화창: 연결된 공식 CLI와 대화하고, 고친 내용이 화면에 바로 반영
