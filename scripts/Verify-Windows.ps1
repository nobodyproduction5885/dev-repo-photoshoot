[CmdletBinding()]
param(
    [switch]$IncludeIntegration
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Commands = @(
    @{
        Name = "PowerShell syntax"
        Command = {
            $ParseErrors = @()
            Get-ChildItem -LiteralPath (Join-Path $Root 'scripts') -Filter '*.ps1' -File |
                ForEach-Object {
                    $Tokens = $null
                    $Errors = $null
                    [System.Management.Automation.Language.Parser]::ParseFile(
                        $_.FullName,
                        [ref]$Tokens,
                        [ref]$Errors
                    ) | Out-Null
                    foreach ($ParseError in @($Errors)) {
                        $ParseErrors += [pscustomobject]@{
                            File = $_.Name
                            Line = $ParseError.Extent.StartLineNumber
                            Column = $ParseError.Extent.StartColumnNumber
                            Message = $ParseError.Message
                        }
                    }
                }
            if ($ParseErrors.Count -ne 0) {
                $ParseErrors | Format-Table -AutoSize
                throw "PowerShell syntax validation failed."
            }
            $global:LASTEXITCODE = 0
        }
    },
    @{ Name = "TypeScript"; Command = { npm run typecheck } },
    @{ Name = "Unit and API tests"; Command = { npm test } },
    @{ Name = "Production build"; Command = { npm run build } }
)

if ($IncludeIntegration) {
    $Commands += @{ Name = "Real Chromium capture"; Command = { npm run test:integration } }
}

$Started = Get-Date
$Results = @()

foreach ($Step in $Commands) {
    Write-Host "`n==> $($Step.Name)" -ForegroundColor Cyan
    $StepStarted = Get-Date
    & $Step.Command
    $Code = $LASTEXITCODE
    $Results += [pscustomobject]@{
        Step = $Step.Name
        ExitCode = $Code
        DurationSeconds = [math]::Round(((Get-Date) - $StepStarted).TotalSeconds, 2)
    }
    if ($Code -ne 0) {
        $Results | Format-Table -AutoSize
        throw "$($Step.Name) failed with exit code $Code."
    }
}

$Report = [pscustomobject]@{
    VerifiedAt = (Get-Date).ToString("o")
    Platform = [System.Environment]::OSVersion.VersionString
    Node = (& node -p "process.version").Trim()
    DurationSeconds = [math]::Round(((Get-Date) - $Started).TotalSeconds, 2)
    IntegrationIncluded = [bool]$IncludeIntegration
    Results = $Results
}

$ReportPath = Join-Path $Root "WINDOWS-VALIDATION-REPORT.json"
$Report | ConvertTo-Json -Depth 6 | Set-Content -Path $ReportPath -Encoding utf8
$Results | Format-Table -AutoSize
Write-Host "`nPASS — report written to $ReportPath" -ForegroundColor Green
