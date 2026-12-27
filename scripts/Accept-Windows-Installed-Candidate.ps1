[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9a-fA-F]{40}$')]
    [string]$ExpectedHead,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9a-fA-F]{40}$')]
    [string]$CandidateHead,

    [ValidatePattern('^[A-Za-z0-9._/-]+$')]
    [string]$ExpectedBranch = 'main'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows -or [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne [System.Runtime.InteropServices.Architecture]::X64) {
    throw 'Installed candidate resume requires Windows x64.'
}

$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root
$Git = (Get-Command git.exe -ErrorAction Stop).Source
$Node = (Get-Command node.exe -ErrorAction Stop).Source
$ExpectedHead = $ExpectedHead.ToLowerInvariant()
$CandidateHead = $CandidateHead.ToLowerInvariant()
$EvidenceRoot = Join-Path $Root ('.validation\installed-resume-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '-' + [guid]::NewGuid().ToString('N'))
$InstallRoot = Join-Path $env:TEMP ('repo-photoshoot-installed-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $EvidenceRoot -Force | Out-Null

$Errors = [System.Collections.Generic.List[string]]::new()
$Steps = [System.Collections.Generic.List[object]]::new()
$Candidate = $null
$InstallAttempted = $false
$Changed = @()

function Add-Step {
    param([string]$Name, [double]$Seconds)
    $Steps.Add([ordered]@{ name = $Name; status = 'PASS'; durationSeconds = [math]::Round($Seconds, 2) })
}

function Get-GitValue {
    param([string[]]$Arguments)
    $Value = (& $Git @Arguments)
    if ($LASTEXITCODE -ne 0) { throw "git $($Arguments -join ' ') failed." }
    return (($Value | Out-String).Trim())
}

function Assert-CurrentIdentity {
    param([string]$Stage)
    $Branch = Get-GitValue -Arguments @('-C', $Root, 'branch', '--show-current')
    if ($Branch -ne $ExpectedBranch) { throw "$($Stage): unexpected branch '$Branch'." }
    $Head = (Get-GitValue -Arguments @('-C', $Root, 'rev-parse', 'HEAD')).ToLowerInvariant()
    if ($Head -ne $ExpectedHead) { throw "$($Stage): unexpected HEAD '$Head'." }
    $Dirty = @(& $Git -C $Root status --porcelain)
    if ($LASTEXITCODE -ne 0 -or $Dirty.Count -ne 0) { throw "$($Stage): worktree is not clean." }
}

function Get-OptionalPropertyValue {
    param([object]$InputObject, [string]$Name)
    $Property = $InputObject.PSObject.Properties[$Name]
    if ($null -eq $Property) { return $null }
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
        if (-not (Test-Path -LiteralPath $RegistryRoot)) { continue }
        foreach ($Key in @(Get-ChildItem -LiteralPath $RegistryRoot -ErrorAction SilentlyContinue)) {
            $Properties = Get-ItemProperty -LiteralPath $Key.PSPath -ErrorAction SilentlyContinue
            if ($null -eq $Properties) { continue }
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
        if (-not (Test-Path -LiteralPath $Folder)) { continue }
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
    if ($New.Count -ne 0) { throw "Uninstall left new Repo Photoshoot shortcut(s): $($New -join '; ')" }
}

function Stop-OwnedInstalledProcesses {
    $Owned = @(
        Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
            Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($InstallRoot, [System.StringComparison]::OrdinalIgnoreCase) }
    )
    foreach ($Process in $Owned) { Stop-Process -Id $Process.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Assert-NoOwnedInstalledProcesses {
    $Owned = @(
        Get-CimInstance Win32_Process -ErrorAction Stop |
            Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($InstallRoot, [System.StringComparison]::OrdinalIgnoreCase) }
    )
    if ($Owned.Count -ne 0) {
        $Owned | Select-Object ProcessId, ParentProcessId, ExecutablePath | Format-Table -AutoSize
        throw 'Acceptance-installed Repo Photoshoot process residue remains.'
    }
}

function Assert-Artifact {
    param([object]$Artifact, [string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Candidate artifact is missing: $Path" }
    $Item = Get-Item -LiteralPath $Path
    $Hash = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ([int64]$Artifact.bytes -ne [int64]$Item.Length) { throw "Candidate byte-size mismatch for $Path." }
    if ([string]$Artifact.sha256 -ne $Hash) { throw "Candidate SHA-256 mismatch for $Path." }
}

$ShortcutsBefore = @(Get-RepoPhotoshootShortcuts)

try {
    Write-Host 'Repo Photoshoot installed-candidate resume acceptance' -ForegroundColor Cyan
    Write-Host "Harness HEAD: $ExpectedHead"
    Write-Host "Package source HEAD: $CandidateHead"
    Write-Host "Evidence: $EvidenceRoot"

    Assert-CurrentIdentity -Stage 'Preflight'
    & $Git -C $Root fetch --prune origin
    if ($LASTEXITCODE -ne 0) { throw 'Fetch failed.' }

    $OriginHead = (Get-GitValue -Arguments @('-C', $Root, 'rev-parse', "origin/$ExpectedBranch")).ToLowerInvariant()
    if ($OriginHead -ne $ExpectedHead) { throw "origin/$ExpectedBranch does not match the expected harness HEAD." }

    & $Git -C $Root cat-file -e "$CandidateHead^{commit}"
    if ($LASTEXITCODE -ne 0) { throw "Package source commit is unavailable: $CandidateHead" }

    $Changed = @(& $Git -C $Root diff --name-only "$CandidateHead..$ExpectedHead")
    if ($LASTEXITCODE -ne 0) { throw 'Could not compare package source and harness revisions.' }

    $Allowed = @(
        '^AGENTS\.md$',
        '^docs/',
        '^tests/',
        '^scripts/qa-native-windows\.mjs$',
        '^scripts/qa-package-recorder\.mjs$',
        '^scripts/qa-owned-shutdown\.mjs$',
        '^scripts/qa-owned-shutdown\.d\.mts$',
        '^scripts/build-native-fixture\.mjs$',
        '^scripts/Accept-Windows-Candidate\.ps1$',
        '^scripts/Accept-Windows-Installed-Candidate\.ps1$',
        '^scripts/Verify-Windows\.ps1$',
        '^native/windows/README\.md$'
    )
    $Disallowed = @(
        $Changed | Where-Object {
            $Path = $_
            -not ($Allowed | Where-Object { $Path -match $_ })
        }
    )
    if ($Disallowed.Count -ne 0) { throw "Shipping/build inputs changed after the package candidate: $($Disallowed -join ', ')" }

    $CandidatePath = Join-Path $Root 'release\CANDIDATE-BUILD.json'
    if (-not (Test-Path -LiteralPath $CandidatePath -PathType Leaf)) { throw 'release\CANDIDATE-BUILD.json is missing; cannot resume installed acceptance.' }

    $Candidate = Get-Content -LiteralPath $CandidatePath -Raw | ConvertFrom-Json
    if ($Candidate.kind -ne 'repo-photoshoot.windows-package-candidate') { throw "Unexpected candidate kind '$($Candidate.kind)'." }
    if ([string]$Candidate.sourceHead -ne $CandidateHead) { throw "Candidate receipt source HEAD '$($Candidate.sourceHead)' does not match '$CandidateHead'." }
    if ([string]$Candidate.sourceBranch -ne $ExpectedBranch -or $Candidate.worktreeClean -ne $true) { throw 'Candidate receipt is not from the expected clean main branch.' }

    $ReleaseRoot = Join-Path $Root 'release'
    $SetupRecord = @($Candidate.artifacts | Where-Object kind -eq 'setup')
    $PortableRecord = @($Candidate.artifacts | Where-Object kind -eq 'portable')
    $UnpackedRecord = @($Candidate.artifacts | Where-Object kind -eq 'unpacked')
    if ($SetupRecord.Count -ne 1 -or $PortableRecord.Count -ne 1 -or $UnpackedRecord.Count -ne 1) { throw 'Candidate receipt must contain exactly one setup, portable, and unpacked artifact.' }

    $Setup = Join-Path $ReleaseRoot ([string]$SetupRecord[0].fileName)
    $Portable = Join-Path $ReleaseRoot ([string]$PortableRecord[0].fileName)
    $Unpacked = Join-Path $ReleaseRoot 'win-unpacked\Repo Photoshoot.exe'
    Assert-Artifact -Artifact $SetupRecord[0] -Path $Setup
    Assert-Artifact -Artifact $PortableRecord[0] -Path $Portable
    Assert-Artifact -Artifact $UnpackedRecord[0] -Path $Unpacked

    # Catch non-shipping QA syntax/type regressions before any installation.
    $Started = Get-Date
    foreach ($QaScript in @(
        'scripts\qa-owned-shutdown.mjs',
        'scripts\qa-package-recorder.mjs',
        'scripts\qa-native-windows.mjs',
        'scripts\build-native-fixture.mjs'
    )) {
        & $Node '--check' (Join-Path $Root $QaScript)
        if ($LASTEXITCODE -ne 0) {
            throw "QA script syntax check failed: $QaScript"
        }
    }
    Add-Step -Name 'Current QA JavaScript syntax' -Seconds ((Get-Date) - $Started).TotalSeconds

    $Started = Get-Date
    & (Join-Path $Root 'node_modules\.bin\tsc.cmd') '--noEmit'
    if ($LASTEXITCODE -ne 0) {
        throw 'Current QA TypeScript verification failed.'
    }
    Add-Step -Name 'Current QA TypeScript' -Seconds ((Get-Date) - $Started).TotalSeconds

    $Started = Get-Date
    & (Join-Path $Root 'node_modules\.bin\vitest.cmd') 'run' 'tests/qa-owned-shutdown.test.ts' 'tests/windows-installed-resume.test.ts'
    if ($LASTEXITCODE -ne 0) {
        throw 'Current QA shutdown/resume unit tests failed.'
    }
    Add-Step -Name 'Current QA shutdown/resume unit tests' -Seconds ((Get-Date) - $Started).TotalSeconds

    $Started = Get-Date
    & $Node (Join-Path $Root 'scripts\build-native-fixture.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Current QA fixture-only build failed.' }
    Add-Step -Name 'Current QA fixture-only build' -Seconds ((Get-Date) - $Started).TotalSeconds

    $ExistingInstall = @(Get-RepoPhotoshootInstallEntries)
    if ($ExistingInstall.Count -ne 0) {
        $ExistingInstall | Format-Table -AutoSize
        throw 'An existing registered Repo Photoshoot installation is present. Resume acceptance refuses to replace it.'
    }

    $ExistingProcess = @(
        Get-CimInstance Win32_Process -ErrorAction Stop |
            Where-Object { $_.ExecutablePath -and $_.ExecutablePath.EndsWith('\Repo Photoshoot.exe', [System.StringComparison]::OrdinalIgnoreCase) }
    )
    if ($ExistingProcess.Count -ne 0) {
        $ExistingProcess | Select-Object ProcessId, ExecutablePath | Format-Table -AutoSize
        throw 'A Repo Photoshoot process is already running.'
    }

    if (Test-Path -LiteralPath $InstallRoot) { throw "Install root already exists: $InstallRoot" }

    Write-Host ''
    Write-Host '==> Isolated NSIS installation' -ForegroundColor Cyan
    $Started = Get-Date
    $InstallAttempted = $true
    $Installer = Start-Process -FilePath $Setup -ArgumentList @('/S', "/D=$InstallRoot") -Wait -PassThru
    if ($Installer.ExitCode -ne 0) { throw "NSIS installer failed with exit code $($Installer.ExitCode)." }

    $Deadline = (Get-Date).AddSeconds(30)
    $InstalledExe = $null
    while ((Get-Date) -lt $Deadline) {
        $Candidates = @(Get-ChildItem -LiteralPath $InstallRoot -Filter 'Repo Photoshoot.exe' -File -Recurse -ErrorAction SilentlyContinue)
        if ($Candidates.Count -eq 1) { $InstalledExe = $Candidates[0].FullName; break }
        if ($Candidates.Count -gt 1) { throw 'Installed acceptance found multiple Repo Photoshoot executables.' }
        Start-Sleep -Milliseconds 250
    }
    if (-not $InstalledExe) { throw "Installed executable did not appear under $InstallRoot." }
    Add-Step -Name 'Isolated NSIS installation' -Seconds ((Get-Date) - $Started).TotalSeconds

    Write-Host ''
    Write-Host '==> Installed native package acceptance' -ForegroundColor Cyan
    $Started = Get-Date
    & $Node (Join-Path $Root 'scripts\qa-package-recorder.mjs') $InstalledExe --native
    if ($LASTEXITCODE -ne 0) { throw "Installed native package acceptance failed with exit code $LASTEXITCODE." }
    Add-Step -Name 'Installed native package acceptance' -Seconds ((Get-Date) - $Started).TotalSeconds

    Assert-NoOwnedInstalledProcesses
}
catch {
    $Errors.Add($_.Exception.Message)
}
finally {
    if ($InstallAttempted) {
        try {
            if (Test-Path -LiteralPath $InstallRoot) {
                Stop-OwnedInstalledProcesses
                $Uninstallers = @(Get-ChildItem -LiteralPath $InstallRoot -Filter 'Uninstall*.exe' -File -Recurse -ErrorAction SilentlyContinue)
                if ($Uninstallers.Count -ne 1) { throw "Expected exactly one uninstaller; found $($Uninstallers.Count)." }

                Write-Host ''
                Write-Host '==> Isolated NSIS uninstall' -ForegroundColor Cyan
                $Started = Get-Date
                $Uninstaller = Start-Process -FilePath $Uninstallers[0].FullName -ArgumentList @('/S') -Wait -PassThru
                if ($Uninstaller.ExitCode -ne 0) { throw "NSIS uninstaller failed with exit code $($Uninstaller.ExitCode)." }

                $Deadline = (Get-Date).AddSeconds(30)
                while ((Test-Path -LiteralPath $InstallRoot) -and (Get-Date) -lt $Deadline) { Start-Sleep -Milliseconds 250 }
                if (Test-Path -LiteralPath $InstallRoot) { throw "Install root remains after uninstall: $InstallRoot" }
                Add-Step -Name 'Isolated NSIS uninstall' -Seconds ((Get-Date) - $Started).TotalSeconds
            }

            if (@(Get-RepoPhotoshootInstallEntries).Count -ne 0) { throw 'Repo Photoshoot uninstall registration remains.' }
            Assert-NoNewShortcuts -Before $ShortcutsBefore
            Assert-NoOwnedInstalledProcesses
        }
        catch {
            $Errors.Add('Installed cleanup: ' + $_.Exception.Message)
        }
    }

    try { Assert-CurrentIdentity -Stage 'Final' }
    catch { $Errors.Add('Final repository identity: ' + $_.Exception.Message) }

    $Summary = [ordered]@{
        schemaVersion = 1
        kind = 'repo-photoshoot.installed-candidate-resume'
        passed = $Errors.Count -eq 0
        harnessHead = $ExpectedHead
        candidateHead = $CandidateHead
        evidenceRoot = $EvidenceRoot
        packageCandidate = $Candidate
        changedSinceCandidate = @($Changed)
        steps = @($Steps)
        errors = @($Errors)
        completedAtUtc = [DateTime]::UtcNow.ToString('o')
    }

    $SummaryPath = Join-Path $EvidenceRoot 'installed-candidate-acceptance.json'
    $Summary | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $SummaryPath -Encoding utf8
    Write-Host ''
    Write-Host "Installed acceptance summary: $SummaryPath" -ForegroundColor Cyan
    $Summary | ConvertTo-Json -Depth 12

    if ($Errors.Count -ne 0) { throw ($Errors -join [Environment]::NewLine) }
}

Write-Host ''
Write-Host 'PASS — installed candidate acceptance and cleanup' -ForegroundColor Green
