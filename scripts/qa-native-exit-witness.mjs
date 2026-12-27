import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { withinQaDeadline } from "./qa-package-lifecycle.mjs";

const processId = value => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff;
const absolutePath = value => typeof value === "string" && value.length <= 4096 &&
  !/[\0\r\n]/.test(value) && path.win32.isAbsolute(value) && path.win32.parse(value).root.length > 1;
const creationDate = value => typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(value) && Number.isFinite(Date.parse(value));
// Fixed monitor classifications only: an arbitrary error string must never be
// copied into a durable QA receipt merely because it resembles an error code.
const monitorFailures = new Set([
  "NATIVE_STUDIO_WINDOWS_X64_PWSH7_REQUIRED", "NATIVE_STUDIO_CREATION_MALFORMED",
  "NATIVE_STUDIO_IDENTITY_INPUT_TIMEOUT", "NATIVE_STUDIO_IDENTITY_INPUT_INVALID",
  "NATIVE_STUDIO_MONITOR_COMPILE_FAILED", "NATIVE_STUDIO_MONITOR_FAILED",
  "NATIVE_STUDIO_HANDLE_INACCESSIBLE", "NATIVE_STUDIO_HANDLE_PID_MISMATCH",
  "NATIVE_STUDIO_HANDLE_PATH_UNAVAILABLE", "NATIVE_STUDIO_HANDLE_PATH_MISMATCH",
  "NATIVE_STUDIO_HANDLE_TIMES_UNAVAILABLE", "NATIVE_STUDIO_HANDLE_CREATION_MISMATCH",
  "NATIVE_STUDIO_NOT_ALIVE_AT_ACQUISITION", "NATIVE_STUDIO_LIVE_IDENTITY_UNAVAILABLE",
  "NATIVE_STUDIO_LIVE_IDENTITY_CHANGED", "NATIVE_STUDIO_EXIT_TIMEOUT", "NATIVE_STUDIO_WAIT_FAILED",
  "NATIVE_STUDIO_EXIT_CODE_UNAVAILABLE", "NATIVE_STUDIO_EXIT_TIMES_UNAVAILABLE",
  "NATIVE_STUDIO_OBSERVER_PATH_INVALID", "NATIVE_STUDIO_OBSERVER_WRITE_FAILED"
]);

/** Acquire a read-only Windows handle witness while the independently owned
 * Studio is alive. The monitor's exit code is never Studio's exit code, and no
 * monitor failure permits terminating either Studio or its portable wrapper.
 */
export async function acquireNativeStudioWitness(options = {}) {
  const { identity, powershell, evidencePath, timeoutMs = 450000, spawnMonitor = spawn } = options ?? {};
  const child = { pid: processId(identity?.ProcessId) ? identity.ProcessId : null, exitCode: null, signalCode: null };
  const evidence = { mechanism: "windows-process-handle", monitorPid: null, evidencePath: null,
    ready: null, exit: null, monitorExit: null, failureCode: null };
  let failure, readyResolve, readyReject;
  const fail = code => {
    failure ??= Object.assign(Error(code), { code, witnessEvidence: evidence });
    evidence.failureCode = failure.code;
    child.exitCode = null;
    readyReject?.(failure);
    return failure;
  };
  if (!identity || !processId(identity.ProcessId) || !processId(identity.ParentProcessId) ||
      identity.ProcessId === identity.ParentProcessId || !absolutePath(identity.ExecutablePath) ||
      !creationDate(identity.CreationDate) || !absolutePath(powershell) || !absolutePath(evidencePath) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 480000 || typeof spawnMonitor !== "function") {
    throw fail("NATIVE_WITNESS_INPUT_INVALID");
  }
  // Copy only the reviewed identity fields. Never send or retain command lines,
  // environments, credentials, raw monitor errors, or arbitrary event fields.
  const input = { ProcessId: identity.ProcessId, ParentProcessId: identity.ParentProcessId,
    ExecutablePath: identity.ExecutablePath, CreationDate: identity.CreationDate };
  evidence.evidencePath = evidencePath;
  const script = fileURLToPath(new URL("./Watch-NativeStudioExit.ps1", import.meta.url));
  let monitor;
  try {
    monitor = spawnMonitor(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", script,
      "-TimeoutMs", String(timeoutMs), "-EvidencePath", evidencePath],
    { windowsHide: true, shell: false, stdio: ["pipe", "pipe", "ignore"] });
  } catch {
    throw fail("NATIVE_WITNESS_START_FAILED");
  }
  if (!monitor?.stdout || !monitor.stdin || typeof monitor.once !== "function" ||
      typeof monitor.stdout.on !== "function" || typeof monitor.stdin.on !== "function" ||
      typeof monitor.stdin.end !== "function") {
    throw fail("NATIVE_WITNESS_START_FAILED");
  }
  evidence.monitorPid = processId(monitor.pid) ? monitor.pid : null;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const lines = readline.createInterface({ input: monitor.stdout });
  lines.on("error", () => fail("NATIVE_WITNESS_OUTPUT_FAILED"));
  lines.on("line", line => {
    if (failure) return; // A late event cannot undo an acquisition or protocol refusal.
    try {
      if (line.length > 8192) throw Error();
      const value = JSON.parse(line);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw Error();
      if (value.event === "error") {
        fail(monitorFailures.has(value.code) ? value.code : "NATIVE_WITNESS_FAILED");
      } else if (value.event === "ready" && !evidence.ready && !evidence.exit && !evidence.monitorExit) {
        if (value.processId !== input.ProcessId || value.parentProcessId !== input.ParentProcessId ||
            typeof value.executable !== "string" || value.executable.toLowerCase() !== input.ExecutablePath.toLowerCase() ||
            value.creationDate !== input.CreationDate || typeof value.creationFileTime !== "string" ||
            !/^\d{17,20}$/.test(value.creationFileTime) || value.accessMask !== 0x101000 || value.alive !== true) {
          fail("NATIVE_WITNESS_IDENTITY_MISMATCH");
          return;
        }
        evidence.ready = { processId: value.processId, parentProcessId: value.parentProcessId,
          executable: value.executable, creationDate: value.creationDate, creationFileTime: value.creationFileTime,
          accessMask: value.accessMask, alive: true };
        readyResolve();
      } else if (value.event === "exit" && evidence.ready && !evidence.exit && !evidence.monitorExit) {
        if (value.processId !== input.ProcessId || value.creationFileTime !== evidence.ready.creationFileTime ||
            value.signaled !== true || !Number.isInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 0xffffffff) {
          fail("NATIVE_WITNESS_IDENTITY_MISMATCH");
          return;
        }
        evidence.exit = { processId: value.processId, creationFileTime: value.creationFileTime, exitCode: value.exitCode, signaled: true };
      } else fail("NATIVE_WITNESS_PROTOCOL_INVALID");
    } catch {
      fail("NATIVE_WITNESS_PROTOCOL_INVALID");
    }
  });
  monitor.once("error", () => fail("NATIVE_WITNESS_START_FAILED"));
  monitor.stdout.on("error", () => fail("NATIVE_WITNESS_OUTPUT_FAILED"));
  monitor.stdin.on("error", () => fail("NATIVE_WITNESS_INPUT_FAILED"));
  monitor.once("close", (code, signal) => {
    evidence.monitorExit = { exitCode: Number.isInteger(code) ? code : null,
      signalCode: signal === null ? null : typeof signal === "string" && /^SIG[A-Z0-9]{1,20}$/.test(signal) ? signal : "UNKNOWN_SIGNAL" };
    if (code !== 0 || signal !== null || !evidence.ready || !evidence.exit) fail("NATIVE_WITNESS_INCOMPLETE");
    // Publish native status only after the complete monitor succeeds. This
    // preserves nonzero native exits for the existing lifecycle's refusal.
    if (!failure) child.exitCode = evidence.exit.exitCode;
    lines.close();
  });
  try {
    monitor.stdin.end(JSON.stringify(input) + "\n");
  } catch {
    fail("NATIVE_WITNESS_INPUT_FAILED");
  }
  try {
    await withinQaDeadline("native-process-handle-acquisition", () => ready, Math.min(timeoutMs, 15000));
  } catch {
    throw fail(failure?.code ?? "NATIVE_WITNESS_ACQUISITION_TIMEOUT");
  }
  // The monitor can emit ready and a failure within the same stream chunk.
  if (failure) throw failure;
  return { child, evidence, failure: () => failure };
}
