@echo off
rem TRAY Doc(코글) CLI 실행기 — 설치 폴더에 함께 복사됩니다
rem  예)  tray-doc list    tray-doc new my-report --template report
set ELECTRON_RUN_AS_NODE=1
"%~dp0TRAY Office.exe" "%~dp0resources\app\bin\tray-doc.js" %*
