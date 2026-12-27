import path from "node:path";
import { inspectStudioProcessIdentity } from "./qa-package-lifecycle.mjs";

function pid(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/** Select the NSIS portable wrapper's actual Studio, without acting on it.
 * The loopback CDP owner must be its unique direct child. This establishes only
 * process identity: the caller must independently verify extracted file bytes
 * and acquire a live native handle before any close request.
 */
export function inspectPortableStudioIdentity(options = {}) {
  const { wrapper, executable, rows, listeners, previousWrapper, previousStudio } = options ?? {};
  const wrapperIdentity = inspectStudioProcessIdentity({
    child: wrapper, executable, rows, previous: previousWrapper
  });
  const observation = {
    passed: false, classification: "malformed", wrapperIdentity,
    studio: null, studioIdentity: null, ancestry: [], listeners: []
  };
  const result = classification => ({ ...observation, classification, passed: classification === "matched" });
  if (!wrapperIdentity.passed) return result("wrapper-" + wrapperIdentity.classification);
  if (!Array.isArray(listeners) || listeners.length > 16) return result("listener-malformed");
  // Explicit fields only. Never persist command lines, token-bearing endpoint
  // URLs, environment values or arbitrary fields attached to process rows.
  observation.listeners = listeners.map(row => ({
    LocalAddress: typeof row?.LocalAddress === "string" ? row.LocalAddress : null,
    OwningProcess: pid(row?.OwningProcess)
  }));
  if (!listeners.length) return result("listener-missing");
  if (observation.listeners.some(row => !["127.0.0.1", "::1"].includes(row.LocalAddress)))
    return result("listener-nonloopback");
  if (observation.listeners.some(row => row.OwningProcess === null)) return result("listener-malformed");
  const owners = new Set(observation.listeners.map(row => row.OwningProcess));
  if (owners.size !== 1) return result("listener-ambiguous");
  const owner = [...owners][0];
  if (owner === wrapperIdentity.child.pid) return result("listener-is-wrapper");
  const candidates = rows.filter(row => pid(row?.ProcessId) === owner);
  if (!candidates.length) return result("studio-pid-missing");
  if (candidates.length !== 1) return result("studio-pid-ambiguous");
  const selected = candidates[0];
  const expectedExecutable = previousStudio?.ExecutablePath ?? selected?.ExecutablePath;
  observation.studioIdentity = inspectStudioProcessIdentity({
    child: { pid: owner, exitCode: null, signalCode: null },
    executable: expectedExecutable, rows, previous: previousStudio
  });
  observation.studio = observation.studioIdentity.observed;
  if (!observation.studioIdentity.passed)
    return result("studio-" + observation.studioIdentity.classification);
  if (path.win32.basename(observation.studio.ExecutablePath).toLowerCase() !== "repo photoshoot.exe")
    return result("studio-executable-mismatch");
  if (observation.studio.ParentProcessId !== wrapperIdentity.child.pid)
    return result("studio-parent-mismatch");
  const directStudios = rows.filter(row => pid(row?.ParentProcessId) === wrapperIdentity.child.pid &&
    typeof row?.ExecutablePath === "string" &&
    path.win32.basename(row.ExecutablePath).toLowerCase() === "repo photoshoot.exe");
  if (directStudios.length !== 1) return result("studio-child-ambiguous");
  observation.ancestry = [wrapperIdentity.observed, observation.studio];
  return result("matched");
}
