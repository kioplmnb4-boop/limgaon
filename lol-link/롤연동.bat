@echo off
title 롤 연동
cd /d "%~dp0"
py -3 -c "import sys" >nul 2>nul
if not errorlevel 1 (
  py -3 lol_link.py
  goto end
)
python -c "import sys" >nul 2>nul
if not errorlevel 1 (
  python lol_link.py
  goto end
)
echo.
echo 파이썬이 아직 안 깔려 있어요.
echo https://www.python.org/downloads/ 에서 받아 설치한 다음 다시 눌러 주세요.
echo 설치 첫 화면에서 Add python.exe to PATH 를 꼭 체크하세요.
echo.
pause
exit /b
:end
if errorlevel 1 pause
