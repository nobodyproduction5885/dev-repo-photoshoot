[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9a-fA-F]{40}$')]
    [string]$ExpectedHead,

    [ValidatePattern('^[A-Za-z0-9._/-]+$')]
    [string]$ExpectedBranch = 'main'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows -or [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne [System.Runtime.InteropServices.Architecture]::X64) {
    throw 'Windows candidate acceptance requires Windows x64.'
}

$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

$Git = (Get-Command git.exe -ErrorAction Stop).Source
$Node = (Get-Command node.exe -ErrorAction Stop).Source
$Pwsh = (Get-Command pwsh.exe -ErrorAction Stop).Source

$ExpectedHead = $ExpectedHead.ToLowerInvariant()
$ValidationRoot = Join-Path $Root '.validation'
$RunId = 'windows-candidate-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '-' + [guid]::NewGuid().ToString('N')
$EvidenceRoot = Join-Path $ValidationRoot $RunId
New-Item -ItemType Directory -Path $EvidenceRoot -Force | Out-Null

$Steps = [System.Collections.Generic.List[object]]::new()
$Errors = [System.Collections.Generic.List[string]]::new()
$Candidate = $null
$InstallRoot = Join-Path $env:TEMP ('repo-photoshoot-installed-' + [guid]::NewGuid().ToString('N'))
$InstallAttempted = $false

function Add-Step {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][double]$DurationSeconds
    )
    $Steps.Add([ordered]@{
        name = $Name
        status = 'PASS'
        durationSeconds = [math]::Round($DurationSeconds, 2)
    })
}

function Invoke-External {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$ArgumentList,
        [Parameter(Mandatory = $true)][string]$Name
    )

    Write-Host ""
    Write-Host "==> $Name" -ForegroundColor Cyan
    $Started = Get-Date
    & $FilePath @ArgumentList
    $Code = $LASTEXITCODE
    if ($Code -ne 0) {
        throw "$Name failed with exit code $Code."
    }
    Add-Step -Name $Name -DurationSeconds ((Get-Date) - $Started).TotalSeconds
}

function Get-RepoValue {
    param([Parameter(Mandatory = $true)][string[]]$Arguments)
    $Value = (& $Git @Arguments)
    if ($LASTEXITCODE -ne 0) {
        throw "git $($Arguments -join ' ') failed."
    }
    return (($Value | Out-String).Trim())
}

function Assert-RepoIdentity {
    param([Parameter(Mandatory = $true)][string]$Stage)

    $Branch = Get-RepoValue -Arguments @('-C', $Root, 'branch', '--show-current')
    if ($Branch -ne $ExpectedBranch) {
        throw "${Stage}: unexpected branch '$Branch' (expected '$ExpectedBranch')."
    }

    $Head = (Get-RepoValue -Arguments @('-C', $Root, 'rev-parse', 'HEAD')).ToLowerInvariant()
    if ($Head -ne $ExpectedHead) {
        throw "${Stage}: unexpected HEAD '$Head' (expected '$ExpectedHead')."
    }

    $Dirty = @(& $Git -C $Root status --porcelain)
    if ($LASTEXITCODE -ne 0) {
        throw "${Stage}: could not inspect worktree state."
    }
    if ($Dirty.Count -ne 0) {
        throw "${Stage}: source worktree is not clean."
    }

    $Conflicts = @(& $Git -C $Root diff --name-only --diff-filter=U)
    if ($LASTEXITCODE -ne 0) {
        throw "${Stage}: could not inspect conflict state."
    }
    if ($Conflicts.Count -ne 0) {
        throw "${Stage}: unresolved Git conflicts exist."
    }
}

function Get-OptionalPropertyValue {
    param(
        [Parameter(Mandatory = $true)][object]$InputObject,
        [Parameter(Mandatory = $true)][string]$Name
    )

    $Property = $InputObject.PSObject.Properties[$Name]
    if ($null -eq $Property) {
        return $null
    }
    return $Property.Value
}

function Get-RepoPhotoshootInstallEntries {
    $Roots = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )

    $Results = @()
    foreach ($RegistryRoot in $Roots) {
        if (-not (Test-Path -LiteralPath $RegistryRoot)) {
            continue
        }
        foreach ($Key in @(Get-ChildItem -LiteralPath $RegistryRoot -ErrorAction SilentlyContinue)) {
            $Properties = Get-ItemProperty -LiteralPath $Key.PSPath -ErrorAction SilentlyContinue
            if ($null -eq $Properties) {
                continue
            }

            $DisplayName = [string](Get-OptionalPropertyValue -InputObject $Properties -Name 'DisplayName')
            if ($DisplayName -eq 'Repo Photoshoot') {
                $Results += [pscustomobject]@{
                    path = $Key.PSPath
                    displayName = $DisplayName
                    installLocation = [string](Get-OptionalPropertyValue -InputObject $Properties -Name 'InstallLocation')
                    uninstallString = [string](Get-OptionalPropertyValue -InputObject $Properties -Name 'UninstallString')
                }
            }
        }
    }
    return @($Results)
}

function Get-RepoPhotoshootShortcuts {
    $Folders = @(
        [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory),
        [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonDesktopDirectory),
        [Environment]::GetFolderPath([Environment+SpecialFolder]::StartMenu),
        [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonStartMenu)
    ) | Where-Object { $_ } | Select-Object -Unique

    $Paths = @()
    foreach ($Folder in $Folders) {
        if (-not (Test-Path -LiteralPath $Folder)) {
            continue
        }
        $Paths += @(
            Get-ChildItem -LiteralPath $Folder -Filter 'Repo Photoshoot*.lnk' -File -Recurse -ErrorAction SilentlyContinue |
                ForEach-Object { $_.FullName }
        )
    }
    return @($Paths | Sort-Object -Unique)
}

function Assert-NoNewShortcuts {
    param([string[]]$Before)
    $After = @(Get-RepoPhotoshootShortcuts)
    $New = @(
        Compare-Object -ReferenceObject @($Before) -DifferenceObject $After |
            Where-Object SideIndicator -eq '=>' |
            ForEach-Object InputObject
    )
    if ($New.Count -ne 0) {
        throw "Uninstall left new Repo Photoshoot shortcut(s): $($New -join '; ')"
    }
}

function Assert-NoOwnedInstalledProcesses {
    $Residuals = @(
        Get-CimInstance Win32_Process -ErrorAction Stop |
            Where-Object {
                $_.ExecutablePath -and
                $_.ExecutablePath.StartsWith($InstallRoot, [System.StringComparison]::OrdinalIgnoreCase)
            }
    )
    if ($Residuals.Count -ne 0) {
        $Residuals |
            Select-Object ProcessId, ParentProcessId, ExecutablePath |
            Format-Table -AutoSize
        throw 'Acceptance-installed Repo Photoshoot process residue remains.'
    }
}

function Stop-OwnedInstalledProcesses {
    $Owned = @(
        Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
            Where-Object {
                $_.ExecutablePath -and
                $_.ExecutablePath.StartsWith($InstallRoot, [System.StringComparison]::OrdinalIgnoreCase)
            }
    )
    foreach ($Process in $Owned) {
        Stop-Process -Id $Process.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

function Test-CandidateArtifact {
    param(
        [Parameter(Mandatory = $true)][object]$Artifact,
        [Parameter(Mandatory = $true)][string]$Path
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Candidate artifact is missing: $Path"
    }

    $Item = Get-Item -LiteralPath $Path
    $Hash = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ([int64]$Artifact.bytes -ne [int64]$Item.Length) {
        throw "Candidate byte-size mismatch for $Path."
    }
    if ([string]$Artifact.sha256 -ne $Hash) {
        throw "Candidate SHA-256 mismatch for $Path."
    }
}

$ShortcutsBefore = @(Get-RepoPhotoshootShortcuts)

try {
    Write-Host 'Repo Photoshoot Windows candidate acceptance' -ForegroundColor Cyan
    Write-Host "Repository: $Root"
    Write-Host "Expected branch: $ExpectedBranch"
    Write-Host "Expected HEAD: $ExpectedHead"
    Write-Host "Evidence: $EvidenceRoot"

    Assert-RepoIdentity -Stage 'Preflight'

    Invoke-External -FilePath $Git -ArgumentList @('-C', $Root, 'fetch', '--prune', 'origin') -Name 'Fetch origin'
    $OriginHead = (Get-RepoValue -Arguments @('-C', $Root, 'rev-parse', "origin/$ExpectedBranch")).ToLowerInvariant()
    if ($OriginHead -ne $ExpectedHead) {
        throw "origin/$ExpectedBranch is '$OriginHead', expected '$ExpectedHead'."
    }
    Assert-RepoIdentity -Stage 'Post-fetch preflight'

    Invoke-External -FilePath $Pwsh -ArgumentList @(
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-File', (Join-Path $Root 'scripts\Verify-Windows.ps1'),
        '-IncludeIntegration'
    ) -Name 'Windows source verifier'

    Invoke-External -FilePath $Node -ArgumentList @(
        (Join-Path $Root 'scripts\qa-native-source.mjs'),
        '--expected-branch', $ExpectedBranch,
        '--expected-head', $ExpectedHead
    ) -Name 'Source native acceptance'

    Assert-RepoIdentity -Stage 'Post-source acceptance'

    Invoke-External -FilePath $Pwsh -ArgumentList @(
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-File', (Join-Path $Root 'scripts\Build-Windows-Installer.ps1'),
        '-ExpectedHead', $ExpectedHead,
        '-RequireClean'
    ) -Name 'Windows candidate package build'

    $CandidatePath = Join-Path $Root 'release\CANDIDATE-BUILD.json'
    if (-not (Test-Path -LiteralPath $CandidatePath -PathType Leaf)) {
        throw 'Package build did not produce release\CANDIDATE-BUILD.json.'
    }
    $Candidate = Get-Content -LiteralPath $CandidatePath -Raw | ConvertFrom-Json
    if ($Candidate.kind -ne 'repo-photoshoot.windows-package-candidate') {
        throw "Unexpected package candidate kind '$($Candidate.kind)'."
    }
    if ([string]$Candidate.sourceHead -ne $ExpectedHead) {
        throw "Package candidate source HEAD '$($Candidate.sourceHead)' does not match '$ExpectedHead'."
    }
    if ([string]$Candidate.sourceBranch -ne $ExpectedBranch) {
        throw "Package candidate source branch '$($Candidate.sourceBranch)' does not match '$ExpectedBranch'."
    }
    if ($Candidate.worktreeClean -ne $true) {
        throw 'Package candidate was not built from a clean worktree.'
    }

    $ReleaseRoot = Join-Path $Root 'release'
    $Unpacked = Join-Path $ReleaseRoot 'win-unpacked\Repo Photoshoot.exe'
    $PortableRecord = @($Candidate.artifacts | Where-Object kind -eq 'portable')
    $SetupRecord = @($Candidate.artifacts | Where-Object kind -eq 'setup')
    $UnpackedRecord = @($Candidate.artifacts | Where-Object kind -eq 'unpacked')
    if ($PortableRecord.Count -ne 1 -or $SetupRecord.Count -ne 1 -or $UnpackedRecord.Count -ne 1) {
        throw 'Package candidate must contain exactly one unpacked, portable, and setup artifact.'
    }

    $Portable = Join-Path $ReleaseRoot ([string]$PortableRecord[0].fileName)
    $Setup = Join-Path $ReleaseRoot ([string]$SetupRecord[0].fileName)
    Test-CandidateArtifact -Artifact $UnpackedRecord[0] -Path $Unpacked
    Test-CandidateArtifact -Artifact $PortableRecord[0] -Path $Portable
    Test-CandidateArtifact -Artifact $SetupRecord[0] -Path $Setup

    Invoke-External -FilePath $Node -ArgumentList @(
        (Join-Path $Root 'scripts\qa-package-recorder.mjs'),
        $Unpacked,
        '--native'
    ) -Name 'Unpacked native package acceptance'

    Invoke-External -FilePath $Node -ArgumentList @(
        (Join-Path $Root 'scripts\qa-package-recorder.mjs'),
        $Portable,
        '--native'
    ) -Name 'Portable native package acceptance'

    $ExistingInstall = @(Get-RepoPhotoshootInstallEntries)
    if ($ExistingInstall.Count -ne 0) {
        $ExistingInstall | Format-Table -AutoSize
        throw 'An existing registered Repo Photoshoot installation is present. Installed acceptance refuses to replace it; use an isolated Windows account/host.'
    }

    $ExistingProcess = @(
        Get-CimInstance Win32_Process -ErrorAction Stop |
            Where-Object {
                $_.ExecutablePath -and
                $_.ExecutablePath.EndsWith('\Repo Photoshoot.exe', [System.StringComparison]::OrdinalIgnoreCase)
            }
    )
    if ($ExistingProcess.Count -ne 0) {
        $ExistingProcess | Select-Object ProcessId, ExecutablePath | Format-Table -AutoSize
        throw 'A Repo Photoshoot process is already running. Installed acceptance stopped before installation.'
    }

    if (Test-Path -LiteralPath $InstallRoot) {
        throw "Acceptance installation root already exists: $InstallRoot"
    }

    Write-Host ""
    Write-Host "==> Isolated NSIS installation" -ForegroundColor Cyan
    $InstallStarted = Get-Date
    $InstallAttempted = $true
    # electron-builder/NSIS accepts /S for silent mode and /D= for the custom
    # install directory. /D= must remain the final installer argument.
    $Installer = Start-Process -FilePath $Setup -ArgumentList @('/S', "/D=$InstallRoot") -Wait -PassThru
    if ($Installer.ExitCode -ne 0) {
        throw "NSIS installer failed with exit code $($Installer.ExitCode)."
    }

    $InstallDeadline = (Get-Date).AddSeconds(30)
    $InstalledExe = $null
    while ((Get-Date) -lt $InstallDeadline) {
        $Candidates = @(
            Get-ChildItem -LiteralPath $InstallRoot -Filter 'Repo Photoshoot.exe' -File -Recurse -ErrorAction SilentlyContinue
        )
        if ($Candidates.Count -eq 1) {
            $InstalledExe = $Candidates[0].FullName
            break
        }
        if ($Candidates.Count -gt 1) {
            throw 'Installed acceptance found multiple Repo Photoshoot executables.'
        }
        Start-Sleep -Milliseconds 250
    }
    if (-not $InstalledExe) {
        throw "Installed Repo Photoshoot executable did not appear under $InstallRoot."
    }
    Add-Step -Name 'Isolated NSIS installation' -DurationSeconds ((Get-Date) - $InstallStarted).TotalSeconds

    Invoke-External -FilePath $Node -ArgumentList @(
        (Join-Path $Root 'scripts\qa-package-recorder.mjs'),
        $InstalledExe,
        '--native'
    ) -Name 'Installed native package acceptance'

    Assert-NoOwnedInstalledProcesses
    Assert-RepoIdentity -Stage 'Post-package acceptance'
}
catch {
    $Errors.Add($_.Exception.Message)
}
finally {
    if ($InstallAttempted) {
        try {
            if (Test-Path -LiteralPath $InstallRoot) {
                Stop-OwnedInstalledProcesses

                $Uninstallers = @(
                    Get-ChildItem -LiteralPath $InstallRoot -Filter 'Uninstall*.exe' -File -Recurse -ErrorAction SilentlyContinue
                )
                if ($Uninstallers.Count -ne 1) {
                    throw "Expected exactly one uninstaller under '$InstallRoot'; found $($Uninstallers.Count)."
                }

                Write-Host ""
                Write-Host "==> Isolated NSIS uninstall" -ForegroundColor Cyan
                $UninstallStarted = Get-Date
                $Uninstaller = Start-Process -FilePath $Uninstallers[0].FullName -ArgumentList @('/S') -Wait -PassThru
                if ($Uninstaller.ExitCode -ne 0) {
                    throw "NSIS uninstaller failed with exit code $($Uninstaller.ExitCode)."
                }

                $CleanupDeadline = (Get-Date).AddSeconds(30)
                while ((Test-Path -LiteralPath $InstallRoot) -and (Get-Date) -lt $CleanupDeadline) {
                    Start-Sleep -Milliseconds 250
                }
                if (Test-Path -LiteralPath $InstallRoot) {
                    throw "Installed acceptance root remains after uninstall: $InstallRoot"
                }
                Add-Step -Name 'Isolated NSIS uninstall and cleanup' -DurationSeconds ((Get-Date) - $UninstallStarted).TotalSeconds
            }

            if (@(Get-RepoPhotoshootInstallEntries).Count -ne 0) {
                throw 'Repo Photoshoot uninstall registration remains after isolated acceptance cleanup.'
            }
            Assert-NoNewShortcuts -Before $ShortcutsBefore
        }
        catch {
            $Errors.Add('Installed cleanup: ' + $_.Exception.Message)
        }
    }

    try {
        Assert-RepoIdentity -Stage 'Final'
    }
    catch {
        $Errors.Add('Final repository identity: ' + $_.Exception.Message)
    }

    $Summary = [ordered]@{
        schemaVersion = 1
        kind = 'repo-photoshoot.windows-candidate-acceptance'
        passed = $Errors.Count -eq 0
        expectedBranch = $ExpectedBranch
        expectedHead = $ExpectedHead
        evidenceRoot = $EvidenceRoot
        packageCandidate = $Candidate
        installedRoot = $InstallRoot
        steps = @($Steps)
        errors = @($Errors)
        completedAtUtc = [DateTime]::UtcNow.ToString('o')
    }

    $SummaryPath = Join-Path $EvidenceRoot 'windows-candidate-acceptance.json'
    $Summary |
        ConvertTo-Json -Depth 12 |
        Set-Content -LiteralPath $SummaryPath -Encoding utf8

    Write-Host ""
    Write-Host "Acceptance summary: $SummaryPath" -ForegroundColor Cyan
    $Summary | ConvertTo-Json -Depth 12

    if ($Errors.Count -ne 0) {
        throw ($Errors -join [Environment]::NewLine)
    }
}

Write-Host ""
Write-Host "PASS — complete Windows source + unpacked + portable + installed candidate acceptance" -ForegroundColor Green
