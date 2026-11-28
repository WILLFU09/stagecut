@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo [StageCut] Checking Node.js runtime...
where node >nul 2>nul
if errorlevel 1 (
  echo [StageCut] ERROR: Node.js is not installed or not in PATH.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [StageCut] Installing dependencies on first run...
  call npm.cmd install
  if errorlevel 1 (
    echo [StageCut] ERROR: npm install failed.
    pause
    exit /b 1
  )
)

echo [StageCut] Starting StageCut studio server on http://127.0.0.1:3210 ...
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:3210"
call npm.cmd run dev
endlocal
