[CmdletBinding()]
param(
    [switch]$BrowserOnly
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if (-not (Test-Path (Join-Path $Root "node_modules"))) {
    throw "Dependencies are not installed. Run .\scripts\Bootstrap-Windows.ps1 first."
}

if ($BrowserOnly) {
    npm run dev
} else {
    npm run desktop
}

if ($LASTEXITCODE -ne 0) {
    throw "Repo Photoshoot exited with code $LASTEXITCODE."
}
