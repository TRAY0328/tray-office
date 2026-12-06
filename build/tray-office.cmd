@echo off
rem TRAY Office 앱 실행기 — 설치 폴더에 함께 복사됩니다
if not exist "%~dp0TRAY Office.exe" (
  echo TRAY Office.exe 를 찾을 수 없습니다: %~dp0
  exit /b 1
)
start "" "%~dp0TRAY Office.exe" %*
