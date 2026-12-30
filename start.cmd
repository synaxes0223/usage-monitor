@echo off
setlocal
rem AI Usage Monitor launcher.
rem First run installs dependencies; the app then registers itself to start with Windows
rem (turn that off in the widget's settings).

cd /d "%~dp0"

set "ELECTRON=%~dp0node_modules\electron\dist\electron.exe"

if not exist "%ELECTRON%" (
  where npm >nul 2>nul
  if errorlevel 1 (
    echo Node.js is required. Install it from https://nodejs.org and run this file again.
    pause
    exit /b 1
  )
  echo Installing dependencies, one-time setup...
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
  rem npm install no longer downloads the Electron binary, so fetch it explicitly.
  call npx --no-install install-electron
  if errorlevel 1 (
    echo Electron download failed.
    pause
    exit /b 1
  )
)

rem electron.exe is a GUI app, so this returns at once and the console closes.
start "" "%ELECTRON%" "%~dp0."
