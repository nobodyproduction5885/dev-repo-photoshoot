@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File ".\scripts\Bootstrap-Windows.ps1"
if errorlevel 1 (
  echo.
  echo Bootstrap failed.
  pause
  exit /b 1
)
echo.
pause
