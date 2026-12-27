import path from "node:path";
import { outstandingOwnedProcesses } from "./qa-owned-shutdown.mjs";

function processId(value, allowZero = false) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= (allowZero ? 0 : 1) ? number : null;
}

function observedProcess(row) {
  if (!row || typeof row !== "object") return null;
  // Explicit allowlist: a census row must never bring command lines, environment,
  // authentication material or other process details into a diagnostic receipt.
  return {
    ProcessId: processId(row.ProcessId),
    ParentProcessId: processId(row.ParentProcessId, true),
    ExecutablePath: typeof row.ExecutablePath === "string" ? row.ExecutablePath : null,
    CreationDate: typeof row.CreationDate === "string" ? row.CreationDate : null
  };
}

function normalizedExecutable(value) {
  if (typeof value !== "string" || !value || value.includes("\0") ||
      !path.win32.isAbsolute(value) || path.win32.parse(value).root.length < 2) return null;
  // Lexical Windows normalization only. Never equate short names, links or
  // device-prefix aliases without independent file-identity evidence.
  return path.win32.normalize(value).toLowerCase();
}

/** Inspect one directly launched Studio process without acting on it.
 * Every failure returns the same token-free evidence shape for retention before
 * throwing. A pre-close inspection must match the original launch census row.
 */
export function inspectStudioProcessIdentity(options = {}) {
  const { child, executable, rows, previous } = options ?? {};
  const observation = {
    passed: false, classification: "malformed",
    child: {
      pid: processId(child?.pid),
      exitCode: Number.isInteger(child?.exitCode) ? child.exitCode : null,
      signalCode: typeof child?.signalCode === "string" ? child.signalCode : null
    },
    expectedExecutable: typeof executable === "string" ? executable : null,
    normalizedExpectedExecutable: normalizedExecutable(executable),
    observed: null, normalizedObservedExecutable: null,
    previous: observedProcess(previous), matchingPidCount: 0
  };
  const result = classification => ({ ...observation, classification, passed: classification === "matched" });
  if (!Array.isArray(rows) || !observation.normalizedExpectedExecutable) return result("malformed");
  if (!child || observation.child.pid === null) return result("child-unavailable");
  if ((child.exitCode !== null && !Number.isInteger(child.exitCode)) ||
      (child.signalCode !== null && typeof child.signalCode !== "string")) return result("malformed");
  const matches = rows.filter(row => processId(row?.ProcessId) === observation.child.pid);
  observation.matchingPidCount = matches.length;
  observation.observed = matches.length === 1 ? observedProcess(matches[0]) : null;
  observation.normalizedObservedExecutable = normalizedExecutable(observation.observed?.ExecutablePath);
  if (child.exitCode !== null || child.signalCode !== null) return result("unexpected-exit");
  if (matches.length === 0) return result("pid-missing");
  if (matches.length !== 1) return result("pid-ambiguous");
  if (!observation.observed.ExecutablePath) return result("executable-path-missing");
  if (observation.normalizedObservedExecutable !== observation.normalizedExpectedExecutable)
    return result("executable-mismatch");
  if (!observation.observed.CreationDate?.trim()) return result("creation-time-missing");
  if (observation.observed.ParentProcessId === null) return result("malformed");
  if (previous !== undefined) {
    const prior = observation.previous;
    if (!prior || !prior.ProcessId || prior.ParentProcessId === null || !prior.CreationDate?.trim() ||
        normalizedExecutable(prior.ExecutablePath) !== observation.normalizedExpectedExecutable)
      return result("malformed");
    if (prior.ProcessId !== observation.observed.ProcessId ||
        prior.CreationDate !== observation.observed.CreationDate) return result("pid-reused");
    if (prior.ParentProcessId !== observation.observed.ParentProcessId) return result("parent-mismatch");
  }
  return result("matched");
}

/** Finite waits for dedicated package QA. A deadline never kills a target,
 * Studio, child process, or authority: it only fails the current QA operation.
 */
export async function withinQaDeadline(label, operation, timeoutMs) {
  if (typeof label !== "string" || !label || typeof operation !== "function" ||
      !Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600000) {
    throw new Error("Invalid bounded QA operation.");
  }
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(
        "QA_STEP_TIMEOUT: " + label + " exceeded " + timeoutMs + "ms; inspect retained QA state."
      ), { code: "QA_STEP_TIMEOUT" })), timeoutMs);
    });
    return await Promise.race([Promise.resolve().then(operation), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Single-flight request for one owned process lifecycle operation.
 * A caller timeout never cancels the original promise. Cleanup joins the
 * same operation instead of sending a second close to that process.
 * Rejection is retained too: no implicit restart after a failed request.
 */
export function onceAsync(operation) {
  if (typeof operation !== "function") throw new Error("Invalid single-flight QA operation.");
  let task;
  return () => {
    if (!task) task = Promise.resolve().then(operation);
    return task;
  };
}

/** Retain preparation and close state for exactly one launched Studio.
 * Cleanup observes the same attempt; it cannot retry a failed identity guard or
 * issue another native close. Diagnostics deliberately contain no error message.
 */
export function createStudioCloseSession({ child, prepare, requestClose, census, writeDiagnostic, exitFailure = () => null, now = Date.now }) {
  if (typeof prepare !== "function" || typeof requestClose !== "function" ||
      typeof census !== "function" || typeof writeDiagnostic !== "function" || typeof exitFailure !== "function" || typeof now !== "function")
    throw Error("Invalid Studio close session.");
  const state = {
    child, owned: [], prepareFailure: null, closeError: null,
    invocations: 0, startedAt: null, settledAt: null, outcome: "not-requested",
    observations: [], diagnosticWriteFailed: false
  };
  let preparationFailed = false;
  const prepareOnce = onceAsync(async () => {
    try {
      const owned = await prepare();
      if (!Array.isArray(owned) || owned.length === 0 ||
          !owned.some(row => Number(row.ProcessId) === child?.pid))
        throw Error("STUDIO_OWNERSHIP_UNAVAILABLE: Owned launched process required.");
      state.owned = owned;
    } catch (error) {
      preparationFailed = true;
      state.prepareFailure = error;
      throw error;
    }
  });
  const requestOnce = onceAsync(async () => {
    state.invocations++;
    state.startedAt = now();
    state.outcome = "pending";
    try {
      await requestClose();
      state.outcome = "resolved";
    } catch (error) {
      state.outcome = "rejected";
      state.closeError = error instanceof Error ? error : Error("Studio close request rejected.");
      throw state.closeError;
    } finally {
      state.settledAt = now();
    }
  });
  return {
    state,
    async close({ stage = "studio-close", timeoutMs = 15000 } = {}) {
      const reusedPreparationFailure = preparationFailed;
      try {
        await prepareOnce();
        void requestOnce().catch(() => undefined);
        return await waitForStudioProcessExit({
          child, owned: state.owned, census, label: stage, timeoutMs,
          closeFailure: () => state.closeError ?? exitFailure(), now
        });
      } catch (error) {
        let remainingOwned = null;
        let censusFailed = false;
        if (state.owned.length > 0) {
          try {
            const active = await withinQaDeadline("studio-close-error-census", census, 15000);
            remainingOwned = outstandingOwnedProcesses(state.owned, active).length;
          } catch { censusFailed = true; }
        }
        state.observations.push({
          stage, atUtc: new Date(now()).toISOString(),
          classification: typeof error?.code === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(error.code)
            ? error.code : "STUDIO_CLOSE_FAILED",
          reusedPreparationFailure, censusFailed,
          closeInvocations: state.invocations, closeOutcome: state.outcome,
          processId: processId(child?.pid),
          processExitObserved: child && (child.exitCode === null || Number.isInteger(child.exitCode)) &&
            (child.signalCode === null || typeof child.signalCode === "string")
            ? child.exitCode !== null || child.signalCode !== null : null,
          processExitCode: Number.isInteger(child?.exitCode) ? child.exitCode : null,
          signalCode: typeof child?.signalCode === "string" ? child.signalCode : null,
          ownedBefore: state.owned.length, remainingOwned,
          elapsedMs: state.startedAt === null ? null : now() - state.startedAt
        });
        try {
          await writeDiagnostic({
            invocations: state.invocations, startedAt: state.startedAt, settledAt: state.settledAt,
            outcome: state.outcome, ownedBefore: state.owned.length,
            preparationFailed, closeFailed: state.closeError !== null,
            diagnosticWriteFailed: state.diagnosticWriteFailed,
            observations: state.observations.map(observation => ({ ...observation }))
          });
        }
        catch { state.diagnosticWriteFailed = true; }
        throw error;
      }
    }
  };
}

/** Native exit witness; pending Playwright close completion is not evidence.
 * The exact previously-owned non-authority process tree must disappear, with
 * the independently observed process exit code zero and no signal, before the
 * finite deadline. A portable wrapper is observed separately from Studio.
 */
export async function waitForStudioProcessExit({
  child, owned, census, label = "studio-close", timeoutMs = 15000,
  pollMs = 150, closeFailure = () => null,
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
}) {
  if (!child || !Number.isSafeInteger(child.pid) || child.pid <= 0 ||
      !Array.isArray(owned) || owned.length === 0 ||
      !owned.some(row => Number(row.ProcessId) === child.pid) ||
      typeof census !== "function" || typeof closeFailure !== "function" ||
      typeof label !== "string" || !label ||
      !Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600000 ||
      !Number.isInteger(pollMs) || pollMs <= 0 ||
      typeof now !== "function" || typeof sleep !== "function") {
    throw new Error("Invalid owned Studio process-exit witness.");
  }
  const started = now();
  let censusSamples = 0;
  while (true) {
    const failure = closeFailure();
    if (failure) throw failure instanceof Error ? failure : Error("Studio close request rejected.");
    if (child.exitCode !== null || child.signalCode !== null) {
      if (child.exitCode !== 0 || child.signalCode !== null)
        throw Object.assign(Error("STUDIO_EXIT_NOT_CLEAN: Natural code-zero exit without signal required."), { code: "STUDIO_EXIT_NOT_CLEAN" });
      const processes = await census();
      if (!Array.isArray(processes)) throw Error("Invalid owned Studio census.");
      censusSamples++;
      const remaining = outstandingOwnedProcesses(owned, processes);
      const elapsedMs = now() - started;
      if (remaining.length === 0 && elapsedMs <= timeoutMs)
        return { passed: true, processId: child.pid, exitCode: 0, signalCode: null,
          ownedBefore: owned.length, remainingOwned: 0, censusSamples, elapsedMs };
    }
    const rest = timeoutMs - (now() - started);
    if (rest <= 0)
      throw Object.assign(Error("QA_STEP_TIMEOUT: " + label + " exceeded " + timeoutMs +
        "ms; inspect retained owned Studio process state."), { code: "QA_STEP_TIMEOUT" });
    await sleep(Math.min(pollMs, rest));
  }
}
