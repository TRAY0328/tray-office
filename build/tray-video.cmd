@echo off
rem TRAY Video(TRAY Cut) CLI 실행기 — 설치 폴더에 함께 복사됩니다
rem  예)  tray-video list    tray-video new "가을 브이로그"
set ELECTRON_RUN_AS_NODE=1
"%~dp0TRAY Office.exe" "%~dp0resources\app\bin\tray-video.js" %*
