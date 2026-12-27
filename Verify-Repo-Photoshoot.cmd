@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File ".\scripts\Verify-Windows.ps1" -IncludeIntegration
if errorlevel 1 (
  echo.
  echo Verification failed.
  pause
  exit /b 1
)
echo.
pause
