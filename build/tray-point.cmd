@echo off
rem TRAY Point CLI 실행기 (설치 폴더에 함께 복사됩니다)
rem  예)  tray-point list    tray-point slide add demo --json "{...}"
set ELECTRON_RUN_AS_NODE=1
"%~dp0TRAY Office.exe" "%~dp0resources\app\bin\tray-point.js" %*
