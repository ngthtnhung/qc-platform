@echo off
chcp 65001 >nul
cd /d "%~dp0..\..\apps\runner-agent"
if not exist dist\index.js (
  echo [QC Chrome Hien Thi] Dang bien dich runner-agent...
  call npm run build
)
set QC_SERVER_URL=http://localhost:8000
set RUNNER_ALLOW_HTTP=1
set RUNNER_HEADLESS=0
set RUNNER_TYPE=host
set RUNNER_NAME=windows-chrome
if exist "..\..\.env" (
  for /f "usebackq tokens=1,* delims==" %%A in ("..\..\.env") do (
    if "%%A"=="RUNNER_BOOTSTRAP_SECRET" set "RUNNER_BOOTSTRAP_SECRET=%%B"
  )
)
echo [QC Chrome Hien Thi] Dang ket noi trinh duyet Chrome tren Windows toi QC Platform (khong can nhap token)...
node dist\index.js
pause
