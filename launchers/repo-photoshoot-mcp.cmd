@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
set "PHOTOSHOOT_APP_ROOT=%~dp0resources\app.asar.unpacked"
set "PHOTOSHOOT_DEMO_ROOT=%~dp0resources\app.asar.unpacked\examples\demo-repo"
set "PHOTOSHOOT_STATIC_DIR=%~dp0resources\app.asar\dist"
set "PHOTOSHOOT_NATIVE_HELPER=%~dp0resources\native\x64\photoshoot-wgc.exe"
"%~dp0Repo Photoshoot.exe" "%~dp0resources\app.asar\dist-node\mcp.js" %*
exit /b %errorlevel%
