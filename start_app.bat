@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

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

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3210/api/health' -TimeoutSec 1; exit 0 } catch { exit 1 }" >nul 2>nul
if errorlevel 1 (
  echo [StageCut] Launching background StageCut server...
  start "StageCut Studio Server" /min cmd /c "cd /d ""%~dp0"" && npm.cmd run dev"
)

echo [StageCut] Waiting for http://127.0.0.1:3210/api/health ...
set /a TRIES=0
:WAIT_LOOP
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3210/api/health' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>nul
if not errorlevel 1 goto SERVER_READY
set /a TRIES+=1
if %TRIES% GEQ 30 (
  echo [StageCut] Server startup timed out. Check the minimized server window for logs.
  pause
  exit /b 1
)
timeout /t 1 /nobreak >nul
goto WAIT_LOOP

:SERVER_READY
set "APP_BROWSER="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "APP_BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined APP_BROWSER if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "APP_BROWSER=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined APP_BROWSER if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "APP_BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined APP_BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "APP_BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

if defined APP_BROWSER (
  echo [StageCut] Opening frameless standalone studio window...
  start "" "%APP_BROWSER%" --app=http://127.0.0.1:3210 --window-size=1560,940
) else (
  echo [StageCut] Opening default browser...
  start "" http://127.0.0.1:3210
)
endlocal
