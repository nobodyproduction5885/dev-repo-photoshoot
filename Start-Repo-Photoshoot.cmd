@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File ".\scripts\Launch-Windows.ps1"
if errorlevel 1 (
  echo.
  echo Repo Photoshoot exited with an error.
  pause
  exit /b 1
)
