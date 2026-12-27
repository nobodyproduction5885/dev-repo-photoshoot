#Requires -Version 7.4
# NW-ScriptId: ps-20261007-photoshoot-roadmap-qualification
# NW-Revision: 1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{40}$')][string]$ExpectedHead,
    [ValidateSet('Source', 'Package')][string]$Mode = 'Source',
    [string]$ExecutablePath,
    [ValidateSet('unpacked', 'portable', 'installed')][string]$PackageForm = 'unpacked'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$RepoPath = Split-Path -Parent $PSScriptRoot
if (-not $IsWindows -or [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne [System.Runtime.InteropServices.Architecture]::X64) {
    throw 'Roadmap qualification requires Windows x64.'
}
foreach ($Required in @('Assert-NwRepoState', 'Invoke-NwCli', 'Test-NwScript', 'Test-NwToolchain')) {
    if (-not (Get-Command $Required -ErrorAction SilentlyContinue)) { throw 'Launch this procedure through the reviewed Toolkit bootstrap, not an unverified same-named module.' }
}
$Assertion = @{ Path = $RepoPath; ExpectedBranch = 'main'; ExpectedHead = $ExpectedHead; RequireRepository = $true; RequireClean = $true; ForbidDetachedHead = $true; ForbidConflicts = $true; ThrowOnFailure = $true }
$null = Assert-NwRepoState @Assertion
$Node = Test-NwToolchain -Name Node -ResolveOnly
$Npm = Test-NwToolchain -Name Npm -ResolveOnly
if (-not $Node.Path -or -not $Npm.Path) { throw 'Node and npm must already be installed.' }
if ($Mode -eq 'Package' -and (-not $ExecutablePath -or -not (Test-Path -LiteralPath $ExecutablePath -PathType Leaf))) { throw 'Package mode requires the exact already-built or isolated-installed executable path.' }
$RunId = 'roadmap-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '-' + [guid]::NewGuid().ToString('N')
$EvidenceRoot = Join-Path $RepoPath ('.validation\' + $RunId)
New-Item -ItemType Directory -Path $EvidenceRoot -Force | Out-Null
$Steps = [System.Collections.Generic.List[object]]::new()
$Failures = [System.Collections.Generic.List[string]]::new()
$PrimaryError = $null

try {
    # Parse repository-owned PowerShell before executing any product stage.
    foreach ($File in @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1' -File)) {
        $Syntax = Test-NwScript -Path $File.FullName
        if (-not $Syntax.IsValid) { $Syntax | Format-List; throw "PowerShell syntax failed: $($File.Name)" }
    }
    $Commands = [System.Collections.Generic.List[object]]::new()
    if ($Mode -eq 'Source') {
        foreach ($Name in @('typecheck', 'test', 'build', 'test:integration')) {
            $Commands.Add(@{ Name = $Name; Tool = $Npm.Path; Arguments = @('run', $Name); Timeout = 600 })
        }
        $Commands.Add(@{ Name = 'production dependency audit'; Tool = $Npm.Path; Arguments = @('audit', '--omit=dev'); Timeout = 180 })
        $Commands.Add(@{ Name = 'shared authority and visual asset qualification'; Tool = $Node.Path; Arguments = @((Join-Path $RepoPath 'scripts\qa-roadmap-platform.mjs'), '--expected-head', $ExpectedHead); Timeout = 600 })
        $Commands.Add(@{ Name = 'authenticated native checkpoint qualification'; Tool = $Node.Path; Arguments = @((Join-Path $RepoPath 'scripts\qa-roadmap-native.mjs'), '--expected-head', $ExpectedHead); Timeout = 600 })
    }
    else {
        # The packaged native witness uses the current QA fixture, never a
        # fixture left behind by a different source revision or machine.
        $Commands.Add(@{ Name = 'native QA fixture-only build'; Tool = $Node.Path; Arguments = @((Join-Path $RepoPath 'scripts\build-native-fixture.mjs')); Timeout = 240 })
        $Commands.Add(@{ Name = "shared authority package qualification ($PackageForm)"; Tool = $Node.Path; Arguments = @((Join-Path $RepoPath 'scripts\qa-roadmap-package.mjs'), '--expected-head', $ExpectedHead, '--executable', $ExecutablePath, '--form', $PackageForm); Timeout = 600 })
    }
    foreach ($Command in $Commands) {
        Write-Host "==> $($Command.Name)" -ForegroundColor Cyan
        $Result = Invoke-NwCli -FilePath $Command.Tool -ArgumentList $Command.Arguments -WorkingDirectory $RepoPath -TimeoutSeconds $Command.Timeout
        $Steps.Add([pscustomobject]@{ Name = $Command.Name; Result = $Result })
        if ($Result.StandardOutput) { Write-Host $Result.StandardOutput }
        if ($Result.StandardError) { Write-Host $Result.StandardError }
        if (-not $Result.Succeeded -or $Result.TimedOut -or $Result.OutputCaptureIncomplete) {
            throw "Qualification failed or evidence capture was incomplete: $($Command.Name). Inspect exact retained output; do not replay uncertain work."
        }
        $null = Assert-NwRepoState @Assertion
    }
}
catch {
    $PrimaryError = $_
    $Failures.Add($_.Exception.Message)
}
finally {
    try { $null = Assert-NwRepoState @Assertion }
    catch { $Failures.Add('Final repository identity: ' + $_.Exception.Message) }
    $Summary = [ordered]@{
        SchemaVersion = 1
        Kind = 'repo-photoshoot.roadmap-qualification'
        ScriptRef = 'ps-20261007-photoshoot-roadmap-qualification-r1'
        ExpectedHead = $ExpectedHead
        Mode = $Mode
        Passed = $Failures.Count -eq 0
        Steps = $Steps.ToArray()
        Errors = $Failures.ToArray()
        CompletedAtUtc = [DateTime]::UtcNow.ToString('o')
    }
    $ResultPath = Join-Path $EvidenceRoot 'qualification.json'
    $Summary | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $ResultPath -Encoding utf8
    Write-Host "Qualification evidence: $ResultPath" -ForegroundColor Cyan
}
if ($PrimaryError) { $PSCmdlet.ThrowTerminatingError($PrimaryError) }
if ($Failures.Count -gt 0) { throw ($Failures -join [Environment]::NewLine) }
[pscustomobject]@{ Passed = $true; ExpectedHead = $ExpectedHead; Mode = $Mode; EvidencePath = $ResultPath }
