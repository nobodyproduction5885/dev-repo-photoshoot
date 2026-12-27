function identityMatches(before, after) {
  if (Number(before.ProcessId) !== Number(after.ProcessId)) return false;
  // A reused PID with a different recorded start time is not the old process.
  // Initial ownership requires exact executable identity elsewhere. Once owned,
  // a missing or changed path is uncertainty, not proof of disappearance. Only
  // two recorded creation times can establish that this PID has been reused.
  if (before.CreationDate && after.CreationDate &&
      String(before.CreationDate) !== String(after.CreationDate)) return false;
  return true;
}

export function outstandingOwnedProcesses(owned, current) {
  if (!Array.isArray(owned) || !Array.isArray(current)) {
    throw new Error("Owned process census must be an array.");
  }
  return current.filter(active => owned.some(previous => identityMatches(previous, active)));
}

/**
 * Observe natural teardown of previously identified processes and the exact API
 * listener. No forced termination, PID-only shortcuts, or masking of leftovers.
 * Every sample inspects both process state and TCP-port state.
 */
export async function waitForOwnedShutdown({
  owned, census, isApiPortOpen, timeoutMs = 12000, pollMs = 250,
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
}) {
  if (!Array.isArray(owned) || owned.length === 0) {
    throw new Error("No owned processes were observed before application shutdown.");
  }
  if (timeoutMs <= 0 || pollMs <= 0) throw new Error("Shutdown witness deadline must be positive.");

  const began = now();
  let attempts = 0;
  while (true) {
    const current = await census();
    const remaining = outstandingOwnedProcesses(owned, current);
    const apiPortOpen = await isApiPortOpen();
    attempts++;
    const elapsedMs = now() - began;

    if (remaining.length === 0 && !apiPortOpen) {
      return { passed: true, attempts, elapsedMs, remaining: [], apiPortOpen: false };
    }
    if (elapsedMs >= timeoutMs) {
      return { passed: false, attempts, elapsedMs, remaining, apiPortOpen };
    }
    await sleep(Math.min(pollMs, timeoutMs - elapsedMs));
  }
}
