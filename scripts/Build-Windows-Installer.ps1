[CmdletBinding()]
param(
    [ValidatePattern('^[0-9a-fA-F]{40}$')]
    [string]$ExpectedHead,
    [switch]$RequireClean
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Git = Get-Command git.exe -ErrorAction SilentlyContinue
$SourceHead = $null
$SourceBranch = $null
$WorktreeClean = $null

if ($Git) {
    $SourceHead = (& $Git.Source -C $Root rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $SourceHead) {
        throw "Could not resolve the source Git HEAD."
    }

    $SourceBranch = (& $Git.Source -C $Root branch --show-current).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw "Could not resolve the source Git branch."
    }

    $Dirty = @(& $Git.Source -C $Root status --porcelain)
    if ($LASTEXITCODE -ne 0) {
        throw "Could not inspect source worktree state."
    }
    $WorktreeClean = $Dirty.Count -eq 0
}

if ($ExpectedHead) {
    if (-not $Git) {
        throw "-ExpectedHead requires git.exe on PATH."
    }
    if ($SourceHead -ne $ExpectedHead.ToLowerInvariant()) {
        throw "Unexpected source HEAD: $SourceHead (expected $($ExpectedHead.ToLowerInvariant()))."
    }
}

if ($RequireClean) {
    if (-not $Git) {
        throw "-RequireClean requires git.exe on PATH."
    }
    if (-not $WorktreeClean) {
        throw "Source worktree is not clean. Stop before an acceptance package build."
    }
}

$Package = Get-Content -LiteralPath (Join-Path $Root "package.json") -Raw | ConvertFrom-Json
$Version = [string]$Package.version
if (-not $Version) {
    throw "package.json does not contain a version."
}

npm run package:win
if ($LASTEXITCODE -ne 0) {
    throw "Windows packaging failed with exit code $LASTEXITCODE."
}

if ($Git) {
    $FinalHead = (& $Git.Source -C $Root rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or $FinalHead -ne $SourceHead) {
        throw "Source HEAD changed during packaging: $SourceHead -> $FinalHead."
    }
    if ($RequireClean) {
        $FinalDirty = @(& $Git.Source -C $Root status --porcelain)
        if ($LASTEXITCODE -ne 0 -or $FinalDirty.Count -ne 0) {
            throw "Packaging changed the tracked source worktree."
        }
    }
}

$ReleaseRoot = Join-Path $Root "release"
$ArtifactSpecs = @(
    [ordered]@{
        kind = "unpacked"
        path = Join-Path $ReleaseRoot "win-unpacked\Repo Photoshoot.exe"
    },
    [ordered]@{
        kind = "portable"
        path = Join-Path $ReleaseRoot "Repo-Photoshoot-Portable-$Version-x64.exe"
    },
    [ordered]@{
        kind = "setup"
        path = Join-Path $ReleaseRoot "Repo-Photoshoot-Setup-$Version-x64.exe"
    }
)

$Artifacts = @(
    foreach ($Spec in $ArtifactSpecs) {
        if (-not (Test-Path -LiteralPath $Spec.path -PathType Leaf)) {
            throw "Expected Windows package artifact is missing: $($Spec.path)"
        }
        $Item = Get-Item -LiteralPath $Spec.path
        $Hash = Get-FileHash -LiteralPath $Spec.path -Algorithm SHA256
        [ordered]@{
            kind = $Spec.kind
            fileName = $Item.Name
            bytes = [int64]$Item.Length
            sha256 = $Hash.Hash.ToLowerInvariant()
        }
    }
)

$Candidate = [ordered]@{
    schemaVersion = 1
    kind = "repo-photoshoot.windows-package-candidate"
    packageVersion = $Version
    sourceHead = $SourceHead
    sourceBranch = $SourceBranch
    worktreeClean = $WorktreeClean
    createdAtUtc = [DateTime]::UtcNow.ToString("o")
    artifacts = $Artifacts
}

$CandidatePath = Join-Path $ReleaseRoot "CANDIDATE-BUILD.json"
$Candidate |
    ConvertTo-Json -Depth 6 |
    Set-Content -LiteralPath $CandidatePath -Encoding utf8

Write-Host "Windows artifacts are under: $ReleaseRoot" -ForegroundColor Green
Write-Host "Candidate identity: $CandidatePath" -ForegroundColor Green
$Candidate | Format-List
