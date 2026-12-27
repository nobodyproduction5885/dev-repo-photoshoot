#Requires -Version 7.4
param(
    [Parameter(Mandatory)]
    [string]$EvidencePath,
    [ValidateRange(1, 480000)]
    [int]$TimeoutMs = 480000
)

# Observe one already-owned Studio; never launch or terminate it.
# stdin: one JSON row { ProcessId, ParentProcessId, ExecutablePath, CreationDate }
# stdout and a no-clobber JSONL receipt: ready, then exit; or one classified error.
# The receipt is flushed before stdout, retaining late exits if the driver ends.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$handle = $null
$reader = $null
$document = $null
$evidenceStream = $null
$evidenceWriter = $null
$evidenceWriteFailed = $false
$resultCode = 1
$classification = 'NATIVE_STUDIO_MONITOR_FAILED'
$watch = [Diagnostics.Stopwatch]::StartNew()
function Write-Transport([string]$Json) {
    # stdout is transport only. A closed parent pipe cannot erase the receipt.
    try { [Console]::Out.WriteLine($Json); [Console]::Out.Flush() }
    catch { }
}
function Write-Observation([Collections.IDictionary]$Value) {
    $Value['observedAtUtc'] = [DateTime]::UtcNow.ToString('o')
    $Value['elapsedMs'] = $script:watch.ElapsedMilliseconds
    $json = $Value | ConvertTo-Json -Depth 5 -Compress
    try {
        $script:evidenceWriter.WriteLine($json)
        $script:evidenceWriter.Flush()
        $script:evidenceStream.Flush($true)
    } catch {
        $script:evidenceWriteFailed = $true
        Stop-Observation 'NATIVE_STUDIO_OBSERVER_WRITE_FAILED'
    }
    # A disconnected parent must not discard an independently observed exit.
    # The durable receipt remains authoritative; no target action is performed.
    Write-Transport $json
}
function Stop-Observation([string]$Code) {
    $script:classification = $Code
    throw [InvalidOperationException]::new($Code)
}
function Get-CanonicalCreation([string]$Value) {
    if ($Value -notmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$') {
        Stop-Observation 'NATIVE_STUDIO_CREATION_MALFORMED'
    }
    $parsed = [DateTimeOffset]::MinValue
    if (-not [DateTimeOffset]::TryParse($Value, [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsed)) {
        Stop-Observation 'NATIVE_STUDIO_CREATION_MALFORMED'
    }
    return $parsed.UtcDateTime
}
try {
    if (-not $IsWindows -or [Environment]::Is64BitProcess -ne $true -or $PSVersionTable.PSVersion.Major -lt 7) {
        Stop-Observation 'NATIVE_STUDIO_WINDOWS_X64_PWSH7_REQUIRED'
    }
    if ([string]::IsNullOrWhiteSpace($EvidencePath) -or $EvidencePath.Contains([char]0) -or
        -not [IO.Path]::IsPathFullyQualified($EvidencePath)) {
        Stop-Observation 'NATIVE_STUDIO_OBSERVER_PATH_INVALID'
    }
    $classification = 'NATIVE_STUDIO_OBSERVER_WRITE_FAILED'
    $evidenceStream = [IO.FileStream]::new([IO.Path]::GetFullPath($EvidencePath),
        [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    $evidenceWriter = [IO.StreamWriter]::new($evidenceStream, [Text.UTF8Encoding]::new($false), 1024, $true)
    $classification = 'NATIVE_STUDIO_MONITOR_FAILED'
    $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.UTF8Encoding]::new($false))
    $inputTask = $reader.ReadLineAsync()
    if (-not $inputTask.Wait([Math]::Min($TimeoutMs, 15000))) {
        Stop-Observation 'NATIVE_STUDIO_IDENTITY_INPUT_TIMEOUT'
    }
    $line = $inputTask.GetAwaiter().GetResult()
    if ($null -eq $line -or $line.Length -gt 8192) { Stop-Observation 'NATIVE_STUDIO_IDENTITY_INPUT_INVALID' }
    $classification = 'NATIVE_STUDIO_IDENTITY_INPUT_INVALID'
    $document = [Text.Json.JsonDocument]::Parse([string]$line)
    $request = $document.RootElement
    if ($request.ValueKind -ne [Text.Json.JsonValueKind]::Object) { Stop-Observation 'NATIVE_STUDIO_IDENTITY_INPUT_INVALID' }
    $properties = @($request.EnumerateObject())
    $propertyNames = @($properties | ForEach-Object Name)
    if ($properties.Count -ne 4 -or @($propertyNames | Select-Object -Unique).Count -ne 4 -or
        @('ProcessId', 'ParentProcessId', 'ExecutablePath', 'CreationDate').Where({ $propertyNames -cnotcontains $_ }).Count -ne 0) {
        Stop-Observation 'NATIVE_STUDIO_IDENTITY_INPUT_INVALID'
    }
    $identity = @{
        ProcessId = $request.GetProperty('ProcessId').GetInt64()
        ParentProcessId = $request.GetProperty('ParentProcessId').GetInt64()
        ExecutablePath = $request.GetProperty('ExecutablePath').GetString()
        CreationDate = $request.GetProperty('CreationDate').GetString()
    }
    if ($identity.ProcessId -le 0 -or $identity.ProcessId -gt [uint32]::MaxValue -or
        $identity.ParentProcessId -le 0 -or $identity.ParentProcessId -gt [uint32]::MaxValue -or
        $identity.ExecutablePath -isnot [string] -or $identity.CreationDate -isnot [string] -or
        $identity.ExecutablePath.Contains([char]0) -or -not [IO.Path]::IsPathFullyQualified($identity.ExecutablePath)) {
        Stop-Observation 'NATIVE_STUDIO_IDENTITY_INPUT_INVALID'
    }
    $expectedCreated = Get-CanonicalCreation $identity.CreationDate
    $expectedPath = [IO.Path]::GetFullPath($identity.ExecutablePath)
    $classification = 'NATIVE_STUDIO_MONITOR_COMPILE_FAILED'
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
namespace PhotoshootQa {
    public sealed class NativeStudioHandle : SafeHandleZeroOrMinusOneIsInvalid {
        public NativeStudioHandle() : base(true) { }
        protected override bool ReleaseHandle() { return NativeStudioApi.CloseHandle(handle); }
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct NativeFileTime {
        public UInt32 Low;
        public UInt32 High;
        public long Value { get { return ((long)High << 32) | Low; } }
    }
    public static class NativeStudioApi {
        [DllImport("kernel32.dll", SetLastError=true)]
        public static extern NativeStudioHandle OpenProcess(UInt32 access, bool inherit, UInt32 processId);
        [DllImport("kernel32.dll", SetLastError=true)]
        public static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", SetLastError=true)]
        public static extern UInt32 GetProcessId(NativeStudioHandle handle);
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
        public static extern bool QueryFullProcessImageNameW(NativeStudioHandle handle, UInt32 flags, StringBuilder imageName, ref UInt32 size);
        [DllImport("kernel32.dll", SetLastError=true)]
        public static extern bool GetProcessTimes(NativeStudioHandle handle, out NativeFileTime created, out NativeFileTime exited, out NativeFileTime kernel, out NativeFileTime user);
        [DllImport("kernel32.dll", SetLastError=true)]
        public static extern UInt32 WaitForSingleObject(NativeStudioHandle handle, UInt32 milliseconds);
        [DllImport("kernel32.dll", SetLastError=true)]
        public static extern bool GetExitCodeProcess(NativeStudioHandle handle, out UInt32 exitCode);
    }
}
'@
    $classification = 'NATIVE_STUDIO_MONITOR_FAILED'
    # QUERY_LIMITED_INFORMATION | SYNCHRONIZE. No terminate, write, inject or debug rights.
    $handle = [PhotoshootQa.NativeStudioApi]::OpenProcess(0x00101000, $false, [uint32]$identity.ProcessId)
    if ($null -eq $handle -or $handle.IsInvalid) { Stop-Observation 'NATIVE_STUDIO_HANDLE_INACCESSIBLE' }
    if ([PhotoshootQa.NativeStudioApi]::GetProcessId($handle) -ne $identity.ProcessId) { Stop-Observation 'NATIVE_STUDIO_HANDLE_PID_MISMATCH' }
    $image = [Text.StringBuilder]::new(32768)
    $imageLength = [uint32]$image.Capacity
    if (-not [PhotoshootQa.NativeStudioApi]::QueryFullProcessImageNameW($handle, 0, $image, [ref]$imageLength)) {
        Stop-Observation 'NATIVE_STUDIO_HANDLE_PATH_UNAVAILABLE'
    }
    $nativePath = $image.ToString()
    if (-not [string]::Equals([IO.Path]::GetFullPath($nativePath), $expectedPath, [StringComparison]::OrdinalIgnoreCase)) {
        Stop-Observation 'NATIVE_STUDIO_HANDLE_PATH_MISMATCH'
    }
    $created = [PhotoshootQa.NativeFileTime]::new()
    $exited = [PhotoshootQa.NativeFileTime]::new()
    $kernel = [PhotoshootQa.NativeFileTime]::new()
    $user = [PhotoshootQa.NativeFileTime]::new()
    if (-not [PhotoshootQa.NativeStudioApi]::GetProcessTimes($handle, [ref]$created, [ref]$exited, [ref]$kernel, [ref]$user)) {
        Stop-Observation 'NATIVE_STUDIO_HANDLE_TIMES_UNAVAILABLE'
    }
    $nativeCreated = [DateTime]::FromFileTimeUtc($created.Value)
    # Win32_Process CreationDate retains microseconds; the native handle retains 100ns ticks.
    $expectedMicros = $expectedCreated.Ticks - ($expectedCreated.Ticks % 10)
    $nativeMicros = $nativeCreated.Ticks - ($nativeCreated.Ticks % 10)
    if ($nativeMicros -ne $expectedMicros) { Stop-Observation 'NATIVE_STUDIO_HANDLE_CREATION_MISMATCH' }
    $liveRows = @(Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = {0}' -f $identity.ProcessId) -OperationTimeoutSec 10 -ErrorAction Stop)
    if ($liveRows.Count -ne 1) { Stop-Observation 'NATIVE_STUDIO_LIVE_IDENTITY_UNAVAILABLE' }
    $row = $liveRows[0]
    if ($null -eq $row.CreationDate -or [string]::IsNullOrWhiteSpace($row.ExecutablePath)) {
        Stop-Observation 'NATIVE_STUDIO_LIVE_IDENTITY_UNAVAILABLE'
    }
    $cimCreated = $row.CreationDate.ToUniversalTime()
    $cimMicros = $cimCreated.Ticks - ($cimCreated.Ticks % 10)
    if ($row.ProcessId -ne $identity.ProcessId -or $row.ParentProcessId -ne $identity.ParentProcessId -or
        $cimMicros -ne $nativeMicros -or
        -not [string]::Equals([IO.Path]::GetFullPath($row.ExecutablePath), $expectedPath, [StringComparison]::OrdinalIgnoreCase)) {
        Stop-Observation 'NATIVE_STUDIO_LIVE_IDENTITY_CHANGED'
    }
    if ([PhotoshootQa.NativeStudioApi]::WaitForSingleObject($handle, 0) -ne 258) {
        Stop-Observation 'NATIVE_STUDIO_NOT_ALIVE_AT_ACQUISITION'
    }
    if ($watch.ElapsedMilliseconds -ge $TimeoutMs) { Stop-Observation 'NATIVE_STUDIO_EXIT_TIMEOUT' }
    Write-Observation @{
        event = 'ready'; processId = [uint32]$identity.ProcessId; parentProcessId = [uint32]$identity.ParentProcessId
        executable = $nativePath; creationDate = $cimCreated.ToString('o')
        creationFileTime = $created.Value.ToString([Globalization.CultureInfo]::InvariantCulture)
        accessMask = 0x00101000; alive = $true
    }
    while ($true) {
        $remaining = $TimeoutMs - $watch.ElapsedMilliseconds
        if ($remaining -le 0) { Stop-Observation 'NATIVE_STUDIO_EXIT_TIMEOUT' }
        $waitResult = [PhotoshootQa.NativeStudioApi]::WaitForSingleObject($handle, [uint32][Math]::Min(100, $remaining))
        if ($waitResult -eq 258) { continue }
        if ($waitResult -ne 0) { Stop-Observation 'NATIVE_STUDIO_WAIT_FAILED' }
        if ($watch.ElapsedMilliseconds -gt $TimeoutMs) { Stop-Observation 'NATIVE_STUDIO_EXIT_TIMEOUT' }
        $nativeExitCode = [uint32]0
        if (-not [PhotoshootQa.NativeStudioApi]::GetExitCodeProcess($handle, [ref]$nativeExitCode)) {
            Stop-Observation 'NATIVE_STUDIO_EXIT_CODE_UNAVAILABLE'
        }
        if (-not [PhotoshootQa.NativeStudioApi]::GetProcessTimes($handle, [ref]$created, [ref]$exited, [ref]$kernel, [ref]$user)) {
            Stop-Observation 'NATIVE_STUDIO_EXIT_TIMES_UNAVAILABLE'
        }
        Write-Observation @{
            event = 'exit'; processId = [uint32]$identity.ProcessId
            creationFileTime = $created.Value.ToString([Globalization.CultureInfo]::InvariantCulture)
            exitFileTime = $exited.Value.ToString([Globalization.CultureInfo]::InvariantCulture)
            exitCode = $nativeExitCode; signaled = $true
        }
        $resultCode = 0
        break
    }
} catch {
    $errorObservation = @{ event = 'error'; code = $classification }
    if ($null -ne $evidenceWriter -and -not $evidenceWriteFailed) {
        try { Write-Observation $errorObservation }
        catch { $evidenceWriteFailed = $true }
    }
    if ($null -eq $evidenceWriter -or $evidenceWriteFailed) {
        # A failed CreateNew/write must never overwrite a previous receipt or
        # turn into apparent success because stdout is still available.
        if ($evidenceWriteFailed) { $errorObservation.code = 'NATIVE_STUDIO_OBSERVER_WRITE_FAILED' }
        Write-Transport ($errorObservation | ConvertTo-Json -Compress)
    }
} finally {
    if ($null -ne $handle) { $handle.Dispose() }
    if ($null -ne $reader) { $reader.Dispose() }
    if ($null -ne $document) { $document.Dispose() }
    try {
        if ($null -ne $evidenceWriter) { $evidenceWriter.Dispose() }
        if ($null -ne $evidenceStream) { $evidenceStream.Dispose() }
    } catch {
        $resultCode = 1
        Write-Transport (@{ event = 'error'; code = 'NATIVE_STUDIO_OBSERVER_WRITE_FAILED' } | ConvertTo-Json -Compress)
    }
}
exit $resultCode
