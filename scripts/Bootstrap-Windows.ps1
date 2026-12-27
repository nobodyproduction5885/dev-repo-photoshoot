[CmdletBinding()]
param(
    [switch]$SkipBrowser,
    [switch]$SkipVerify
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Invoke-Step {
    param([string]$Label, [scriptblock]$Action)
    Write-Host "`n==> $Label" -ForegroundColor Cyan
    & $Action
    if ($LASTEXITCODE -ne 0) {
        throw "$Label failed with exit code $LASTEXITCODE."
    }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js was not found. Install Node.js 20.19 or newer and rerun this script."
}

$NodeVersion = (& node -p "process.versions.node").Trim()
$Parts = $NodeVersion.Split(".")
if ([int]$Parts[0] -lt 20 -or ([int]$Parts[0] -eq 20 -and [int]$Parts[1] -lt 19)) {
    throw "Node.js $NodeVersion is too old. Node.js 20.19 or newer is required."
}

Write-Host "Repo Photoshoot bootstrap" -ForegroundColor Green
Write-Host "Root: $Root"
Write-Host "Node: $NodeVersion"

Invoke-Step "Install locked JavaScript dependencies" { npm install }

if (-not $SkipBrowser) {
    Invoke-Step "Install Playwright Chromium" { npx playwright install chromium }
}

if (-not $SkipVerify) {
    Invoke-Step "Typecheck, test, and build" { npm run verify }
}

Write-Host "`nBootstrap complete." -ForegroundColor Green
Write-Host "Launch with: .\scripts\Launch-Windows.ps1"
